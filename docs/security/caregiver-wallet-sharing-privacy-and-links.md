# Cartera compartida (192 · PR 3a): privacidad del registro de accesos, invalidación de enlaces y bloqueantes de activación

Fecha: 6-dic-2026. Estado: CAREGIVER_WALLET y CAREGIVER_WALLET_JOB **apagados**; WALLET_SHARING **sin aprobación legal**.
Este documento responde a los puntos 3, 4 y 5 de los ajustes que pidió Rafa el 6-dic-2026 (22:34).

## 1. Quién consultó o descargó mis documentos (punto 3)

### Qué se implementó

- Cuando una ORGANIZATION_ADMIN autoriza a una persona, tiene que escribir su **nombre profesional**: 2 a 120
  caracteres, sin correo, enlaces ni marcado. La base lo exige (`WALLET_VIEWER_NAME_REQUIRED`).
- En cada vista y en cada descarga se guarda una **copia** de ese nombre en `caregiver_wallet_events.actor_name`,
  junto con la organización, el rol y la persona (`actor_user_id`, que solo la base conoce).
- El cuidador ve en `GET /me/wallet/access-log` el **nombre profesional, la organización, el rol, la acción y la
  fecha**. Nunca ve el correo, el teléfono ni el identificador interno de esa persona.
- La persona autorizada recibe un aviso cuando la autorizan. El aviso le dice que cada cuidadora verá su nombre
  profesional, su rol y cada consulta que haga.
- Si la administración corrige el nombre, el cambio queda en la auditoría (`CAREGIVER_WALLET_VIEWER_RENAMED`). Los
  accesos ya registrados conservan el nombre que tenían en su momento; los nuevos usan el corregido.

### Evaluación de privacidad

| Aspecto | Evaluación |
|---|---|
| Finalidad | Transparencia y rendición de cuentas sobre los documentos de la propia cuidadora. Es razonable que la dueña de un documento sepa quién lo vio. |
| Minimización | Solo el nombre profesional, el rol y la organización. No se muestran el correo, el teléfono, el identificador interno, la dirección IP ni el dispositivo. |
| Exactitud | El nombre lo registra la organización, que responde de que sea correcto. Corregirlo queda auditado. |
| Transparencia hacia el personal | La persona autorizada sabe desde el aviso que su nombre será visible. Aceptar la autorización es parte de su función, no una elección privada. |
| Riesgo para el personal | Una cuidadora podría usar el nombre para contactar o presionar a la persona fuera de los canales de la organización. Mitigación: solo el nombre profesional (puede ser «Lcda. M. Rivera» o el título del puesto), sin datos de contacto; la organización decide la forma del nombre. |
| Riesgo para la cuidadora | Ninguno nuevo: es información sobre accesos a sus propios documentos. |
| Conservación | El registro no tiene llaves foráneas y se conserva como evidencia aunque se borren datos. Si la cuidadora cierra su cuenta, el registro sobrevive anonimizado del lado de la cuidadora y los nombres del personal quedan en él. **Pendiente legal:** plazo de conservación del registro. |
| Base legal | Pendiente de revisión legal. Debe cubrir el aviso al personal (contrato o política interna de la organización) y la mención en el texto WALLET_SHARING de que la cuidadora verá quién accede. |
| Alternativa más restrictiva | Mostrar solo el rol (diseño anterior). Se descartó por la decisión de Rafa: con el rol solo, la cuidadora no puede identificar a quien accedió. |

Recomendación para la revisión legal: que el texto WALLET_SHARING diga que la cuidadora verá el nombre profesional,
la organización, el rol y la fecha de cada acceso, y que las organizaciones informen a su personal en su política
interna.

## 2. Invalidar al instante los enlaces de descarga después de revocar (punto 4)

**No se modificó el mecanismo actual.** Estas son las opciones para que Rafa decida.

Hoy funciona así: tras comprobar todo en la base, la API firma una URL de S3 válida 60 s, en modo attachment. Una
revocación impide emitir URLs nuevas al instante (comprobado en la prueba X2 con 12 carreras revocación ↔
descarga). Pero una URL que ya se emitió sigue sirviendo el archivo hasta que caduca, como máximo 60 s después.
S3 no permite anular una URL firmada concreta.

| Opción | Cómo funciona | Invalida al instante | Costo e infraestructura | Riesgos y trabajo |
|---|---|---|---|---|
| A. Bajar la vigencia (p. ej. 15 s) | Mismo mecanismo, con menos vigencia | No (la ventana baja de 60 a 15 s) | Ninguno | Descargas lentas en móvil podrían fallar si el enlace caduca antes de empezar. Cambio de una línea. |
| B. **Descarga a través del backend** (recomendada) | La organización pide `GET …/download`. El backend comprueba la concesión en la base y transmite el archivo desde S3 en la misma petición. No hay URL firmada para la organización | **Sí**: cada byte pasa por una comprobación que se hizo en esa misma petición. Una revocación posterior corta la siguiente descarga | Sin servicios nuevos. El tráfico pasa por el backend en Railway (archivos ≤ 10 MB). Su costo de salida es marginal con el uso esperado, pero **no es cero**: depende del volumen y hay que confirmarlo con la tarifa vigente de Railway | Hay que cuidar la memoria (transmitir el flujo, sin cargar el archivo entero), los tiempos de espera y las descargas parciales. La cuidadora puede seguir usando su URL firmada. ≈ 1 día con pruebas. |
| C. Cambiar la clave del objeto al revocar | Al revocar con alcance DOCUMENT, se copia el objeto a una clave nueva y se borra la anterior. Las URLs ya emitidas apuntan a una clave que ya no existe y dan 404 | **Sí**, en cuanto termina la copia (segundos) | Sin infraestructura. Una copia y un borrado en S3 por revocación (costo despreciable) | La revocación depende de S3: si S3 falla, queda pendiente y hace falta una cola con reintentos. Afecta también a las URLs vigentes de la propia cuidadora. Requiere concurrencia cuidadosa con subidas y podas. ≈ 1,5 días. |
| D. Token de un solo uso + URL de 5–10 s | La API devuelve un token opaco guardado en la base. Al canjearlo se vuelve a comprobar la concesión y se emite una URL de muy corta vigencia | No (ventana de 5–10 s) | Ninguno | Añade un paso y una tabla. Mejora poco respecto de A. |

Recomendación: **B**, porque es la única que corta al instante sin depender de operaciones en S3 al revocar, y no
añade servicios ni suscripciones. Su único costo variable es el tráfico de salida de Railway, que habría que
confirmar. Si se quiere costo variable cero, la alternativa es **A** (15 s) y documentar la ventana residual en el
texto legal.

## 3. Bloqueantes para encender CAREGIVER_WALLET (punto 5)

Todos siguen pendientes y son obligatorios antes de activar la cartera o el acceso compartido:

1. **Antivirus o protección dedicada** contra archivos maliciosos: hoy solo hay una heurística, sin antivirus y sin
   contratar (`caregiver-wallet-file-protection.md`).
2. **Aprobación legal** de:
   - el texto WALLET_SHARING (versión, quién lo aprueba y cuándo), incluida la visibilidad del nombre profesional;
   - el alcance METADATA para vinculaciones nuevas;
   - Ley 300 y antecedentes: si se pueden guardar y compartir y con qué retención (hoy siguen apagados en el catálogo);
   - la conservación del registro de accesos y de las concesiones;
   - la ventana residual de los enlaces, o la decisión de adoptar la opción B.
3. Respaldo verificado antes de encender, CAREGIVER_WALLET_JOB activado en el backend y cupo de Resend para los avisos.
4. Autorización expresa de Rafa para el merge, el despliegue y cada interruptor.
