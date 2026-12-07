# Cartera compartida (192 · PR 3a): privacidad del registro de accesos, invalidación de enlaces y bloqueantes de activación

Fecha: 6-dic-2026. Estado: CAREGIVER_WALLET y CAREGIVER_WALLET_JOB **apagados**; WALLET_SHARING **sin aprobación legal**.
Este documento responde a los puntos 3, 4 y 5 de los ajustes que pidió Rafa el 6-dic-2026 (22:34) y a la aprobación de la opción B del 7-dic-2026 (05:15).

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

Estado (7-dic-2026): Rafa decidió **mantener** la visibilidad del nombre profesional, sujeta a aprobación legal.

Recomendación para la revisión legal: que el texto WALLET_SHARING diga que la cuidadora verá el nombre profesional,
la organización, el rol y la fecha de cada acceso, y que las organizaciones informen a su personal en su política
interna.

## 2. Descarga a través del backend (opción B, aprobada por Rafa el 7-dic-2026)

### Decisión
El 6-dic se evaluaron cuatro opciones: A, bajar la vigencia; B, descarga a través del backend; C, cambiar la clave del
objeto; D, token de un solo uso. Rafa aprobó **B** el 7-dic. Las organizaciones **ya no reciben URLs firmadas ni
claves del almacenamiento**: la ruta `/download-url` desapareció y la única es
`GET /organizations/:orgId/workers/:workerId/shared-credentials/:grantId/download`.
La descarga de la cuidadora sobre sus propios documentos no cambia: sigue con su URL firmada de 60 s.

### Cómo funciona (`walletSharedStream.ts`, `walletStreamGuard.ts`)
1. La base autoriza y audita (`app_wallet_org_issue_download`): cartera encendida, organización operativa, persona
   autorizada con rol de gestión, relación laboral activa, concesión activa con alcance DOCUMENT, tipo habilitado,
   sin cierre pendiente y versión vigente. Aplica además el tope de 60 descargas por persona y hora.
2. El backend lee el objeto de S3 en streaming y lo reenvía. El búfer máximo medido es de 192–256 KiB por
   transmisión, frente a 8 MiB del archivo de prueba: nunca carga el archivo entero.
3. Durante el envío, repite la comprobación completa (`app_wallet_org_download_allowed`) como mucho cada 250 ms.
4. El último fragmento se retiene hasta que el sha256 coincide con el guardado al subir **y** una comprobación final
   confirma que el acceso sigue vigente. Si se revoca durante la descarga, la transmisión se corta y el archivo nunca
   llega completo (el Content-Length no se cumple).
5. Sin caché: `Cache-Control: no-store, no-cache, must-revalidate, private, max-age=0`, `Pragma: no-cache`,
   `Expires: 0`, `Surrogate-Control: no-store`, `X-Content-Type-Options: nosniff`, CSP `default-src 'none'; sandbox`,
   `Referrer-Policy: no-referrer`, attachment con nombre seguro (RFC 6266/5987).
6. Recursos: 2 transmisiones simultáneas por persona y 8 por proceso (si se superan, 429 `WALLET_DOWNLOAD_BUSY` con
   Retry-After). 120 s como máximo por transmisión. Si el cliente se va, se corta también la lectura de S3. Cada corte
   queda en el log solo con el motivo, sin identificadores ni claves.

### Ventana residual
- Antes de la revocación: una descarga ya autorizada que termina antes de que la revocación se confirme se entrega
  (es anterior). Comprobado en X2 con 12 carreras.
- Durante la descarga: se corta en ≤ 250 ms más lo que ya esté en los búferes de red. El último fragmento nunca sale.
  Comprobado en X5.
- Después: toda solicitud se niega antes de transmitir nada (X6).

### Estimación de impacto económico (tarifas de Railway consultadas el 7-dic-2026)
- La salida de un **servicio** hacia internet cuesta **$0.05/GB**. Las operaciones y la salida de los **buckets** de
  Railway son gratuitas. Antes, la organización descargaba directo del bucket con la URL firmada: costo de salida
  cero si el almacenamiento es un bucket de Railway. Con B, cada documento sale por el backend y se cobra como salida
  del servicio. **El costo nuevo es exactamente ese tráfico.**
- Supuesto: 1 MB por documento en promedio (certificados en PDF de 0,2–2 MB; imágenes re-codificadas de hasta
  4000 px). El máximo es 10 MB por archivo.

| Escenario | Descargas/mes | Tráfico | Costo/mes |
|---|---|---|---|
| Piloto: 5 organizaciones, 250 cuidadoras, 3 documentos, 2 descargas/mes | 1.500 | ≈ 1,5 GB | ≈ $0,08 |
| Crecimiento: 50 organizaciones, 5.000 cuidadoras, 3 documentos, 3 descargas/mes | 45.000 | ≈ 45 GB | ≈ $2,25 |
| Crecimiento con todos los archivos en 10 MB (peor caso realista) | 45.000 | ≈ 450 GB | ≈ $22,50 |
| Abuso de una persona autorizada, al tope de 60/h con archivos de 10 MB | 1.440/día | ≈ 14 GB/día | ≈ $0,72/día por persona |

- CPU y memoria: ~0,2 MB por transmisión (máx. 8 simultáneas ≈ 2 MB) y un sha256 de 10 MB en decenas de ms.
  Despreciable (< $0,01/mes en estos escenarios).
- Base de datos: una autorización más una comprobación cada 250 ms durante el envío. Despreciable.
- No añade servicios, suscripciones ni cambios en Railway. El consumo cuenta contra el crédito incluido en el plan.
- Limitación: no se verificó en Railway qué almacenamiento usa la cartera (no se leen variables de producción). Si
  no fuera un bucket de Railway, la salida desde ese proveedor ya existía con las URLs firmadas, y B solo añade la
  salida del servicio.
- Precaución: no se puede poner un límite de gasto por descarga. El tope de 60/h por persona acota el abuso y la
  revocación de la autorización lo corta. Recomendado: revisar la métrica de salida de red en Railway el primer
  mes después de encender.

## 3. Bloqueantes para encender CAREGIVER_WALLET (punto 5)

Todos siguen pendientes y son obligatorios antes de activar la cartera o el acceso compartido:

1. **Antivirus o protección dedicada** contra archivos maliciosos: hoy solo hay una heurística, sin antivirus y sin
   contratar (`caregiver-wallet-file-protection.md`).
2. **Aprobación legal** de:
   - el texto WALLET_SHARING (versión, quién lo aprueba y cuándo), incluida la visibilidad del nombre profesional;
   - el alcance METADATA para vinculaciones nuevas;
   - Ley 300 y antecedentes: si se pueden guardar y compartir y con qué retención (hoy siguen apagados en el catálogo);
   - la conservación del registro de accesos y de las concesiones;
   - la visibilidad del nombre profesional (se mantiene, sujeta a aprobación legal, por decisión de Rafa del 7-dic).
3. Respaldo verificado antes de encender, CAREGIVER_WALLET_JOB activado en el backend y cupo de Resend para los avisos.
4. Autorización expresa de Rafa para el merge, el despliegue y cada interruptor.

## 4. Pendientes obligatorios antes de encender la verificación documental (193, PR 3b)

Riesgos residuales de la 193 registrados el 7-dic-2026 a petición de Rafa. Son **bloqueantes de activación** de
`CAREGIVER_WALLET_VERIFICATION` y de `CARTERA_VERIFICACION` en cualquier organización (no del desarrollo ni del merge
con todo apagado). Además siguen vigentes todos los de la §3.

1. **Freno de emergencia, comportamiento distinto en agencias y hogares.** Si se apaga `CAREGIVER_WALLET_VERIFICATION`
   (o `CAREGIVER_WALLET`, o la opción de la organización) con verificaciones en uso, en **agencias** el inicio de los
   turnos ya asignados cuya única base era la cartera se rechaza (la base guardada deja de valer con el interruptor
   apagado); en **hogares** los ponches siguen funcionando, porque solo los frenan fraude confirmado, impedimento legal o
   vencimiento. Decisión pendiente de Rafa: unificar el comportamiento o documentarlo como procedimiento operativo.
2. **El freno de hogares actúa solo en la entrada** (`in`). Salidas, descansos y comidas de una sesión ya abierta no se
   frenan. Decidir si basta (lo esperado) o si hay que cerrar sesiones abiertas al anular por fraude.
3. **Avisos solo dentro de la app.** `WALLET_VERIFICATION_ASSIGNMENTS_AFFECTED` y `WALLET_VERIFICATION_EXISTING_BLOCKED`
   no se envían por push ni por correo. Decidir el canal antes de activar.
4. **Aprobación legal del aviso** «verificación documental ≠ acreditación profesional oficial»
   (`WALLET_VERIFICATION_NOTICE`), de la conservación de las verificaciones y de su historial, y de los motivos de
   rechazo visibles para la cuidadora.
5. **Antivirus** (sin contratar): la organización revisa el documento que abre; sigue siendo bloqueante (§3.1).
6. **Prueba de carga real** con el interruptor encendido en un entorno aislado (medido en local: una consulta extra por
   evaluación solo cuando la cartera hace falta; p50 ≈ 34 ms extremo a extremo frente a ≈ 26 ms apagado).
7. **Prueba de aceptación en la interfaz** (ETNARAMVP) de verificar, anular y del detalle de un aviso, con datos ficticios.
8. **Respaldo verificado** inmediatamente antes de encender y autorización expresa de Rafa para cada interruptor.
