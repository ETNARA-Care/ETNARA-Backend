# ETNARA Secure Development Standard (ESDS)

> **ESTADO: PROPUESTA — NO VIGENTE.**
> Este documento no obliga a nadie hasta que Rafa lo apruebe de forma expresa y se publique como versión vigente.
> Mientras tanto, rigen las instrucciones actuales de cada repositorio (`AGENTS.md`, `SECURITY.md`, documentos de
> seguridad) y, en ETNARA Care, el Protocolo obligatorio de seguridad v1 aprobado el 8-dic-2026.

| Campo | Valor |
|---|---|
| Versión | 1.0.0-propuesta |
| Fecha | 2026-12-09 |
| Propietario | Rafa (De La Vega Technology LLC) |
| Fuente canónica | Proyecto «ETNARA Service Agent» en claude.ai: `claude/ESDS/ESDS_v1.0.0-propuesta.md` |
| Copias | `docs/esds/ESDS.md` en ETNARA-Backend, ETNARAMVP, etnara-connect y etnara-service-agent, idénticas byte a byte |
| Integridad | El SHA-256 de este archivo se publica en el `CLAUDE.md` de cada repositorio y en cada PR que lo cambie |

## 0. Fuente única y versiones

1. Hay una sola fuente canónica (tabla anterior). Las copias de los repositorios no se editan a mano: se reemplazan
   enteras por la versión canónica, en un PR propio.
2. Versión `MAYOR.MENOR.PARCHE`. MAYOR: cambia una obligación. MENOR: añade requisitos. PARCHE: redacción.
   El sufijo `-propuesta` indica que no está vigente.
3. Si una copia no coincide con el SHA-256 publicado, prevalece la fuente canónica y se abre un PR de corrección.
4. Cuando Rafa decida dónde vive la fuente canónica definitiva (decisión D2), esta sección se actualiza.

## 1. Alcance

Aplica a ETNARA Care (incluidos Hogares, SmartMatch, Finanzas y Facturación), ETNARA Network (Perfil Profesional,
Wallet de credenciales y Ofertas de trabajo), ETNARA Connect y ETNARA Service Agent (incluido ETNI), y a cualquier
componente nuevo del ecosistema. Aplica a personas y a agentes de IA por igual.

## 2. Relación con otros documentos

| Documento | Relación |
|---|---|
| Protocolo obligatorio de seguridad v1 (Care, 8-dic-2026, `docs/security/PROTOCOLO_SEGURIDAD.md`) | **Anexo normativo de verificación.** Define cómo se prueba y cómo se informa el estado de cada control (niveles 1–6). ESDS no lo sustituye ni lo rebaja. Donde el protocolo sea más estricto, prevalece el protocolo. ESDS propone extenderlo a Connect, Network y Service Agent |
| Protocolo de respaldo por riesgo (Care, 8-dic-2026, `docs/operations/backup-recovery-rollforward.md`) | Anexo normativo de respaldo y despliegue (DEP-1) |
| `AGENTS.md`, `SECURITY.md` y documentos de seguridad de cada repositorio | Reglas propias del repositorio. Se conservan. Si contradicen ESDS, se señala y decide Rafa; mientras tanto se aplica la regla más estricta |

**Dos escalas distintas, no confundir:**

- **Nivel de riesgo R0–R3** (ESDS §4): cuánto control exige un *cambio* antes de darse por terminado.
- **Nivel de verificación 1–6** (Protocolo v1 §2): en qué estado está un *control* de seguridad
  (1 verificado por ejecución … 6 corregido y verificado en producción).

## 3. Principios

1. **Proporcional al riesgo.** Cada cambio declara su nivel R0–R3. La proporcionalidad nunca rebaja el Protocolo v1.
2. **Falla cerrada.** Ante duda, error o dependencia caída, se niega el acceso o se detiene la operación.
3. **El servidor decide.** Organización, rol e identidad salen de la sesión del servidor, nunca del cliente.
4. **Solo cuenta lo ejecutado.** Ningún control se da por bueno sin prueba ejecutada (Protocolo v1, regla 1).
5. **Apagado por defecto.** Lo sensible nace detrás de un interruptor apagado; activar es una decisión aparte.
6. **El propietario autoriza.** Fusión, despliegue, migración en producción, rotación de credenciales, cambio de
   visibilidad y activación requieren autorización expresa de Rafa.

## 4. Niveles de riesgo

Todo PR declara su nivel con una línea de justificación. Manda el criterio más alto que toque. Ante la duda, se sube
un nivel. El revisor puede reclasificar hacia arriba; hacia abajo solo con acuerdo de Rafa.

| Nivel | Cuándo | Ejemplos |
|---|---|---|
| R0 · Trivial | Sin lógica ni datos: textos, estilos, documentación, pruebas nuevas | Etiqueta, CSS, artículo de ETNI |
| R1 · Bajo | Lógica sin datos sensibles ni permisos; UI sobre endpoints existentes | Filtros, rejilla de disponibilidad |
| R2 · Medio | Datos de una organización, roles, estados, o migración aditiva sin datos personales nuevos | Ofertas de trabajo, informe de turno |
| R3 · Alto | Datos personales o de salud, archivos, credenciales, autenticación, dinero, contratos y firmas, SECURITY DEFINER, RLS, migración destructiva, consentimiento, acceso entre productos | Wallet, identidad verificada, facturación, tokens ETNI–Care, purgas |

Atajo: ¿datos de una organización? → mínimo R2. ¿Identidad, permisos, archivos, dinero, salud, consentimiento o SQL
privilegiado? → R3. ¿Solo cambia cómo se ve? → R0/R1.

Componentes con datos reales aplican ESDS completo a todo cambio nuevo. Componentes que aún usan solo datos ficticios
aplican diseño y pruebas; los requisitos de producción (DEP) son obligatorios antes del primer dato real.

## 5. Prohibiciones absolutas (todos los niveles)

| Código | Prohibición |
|---|---|
| PRO-1 | **Nadie aprueba su propio cambio R3.** Quien escribe un cambio R3 (persona o agente) no emite su revisión independiente, no da su dictamen de cierre y no lo fusiona. La aprobación final es de Rafa |
| PRO-2 | **Prohibido reducir controles para que pasen las pruebas.** No se debilita RLS, autorización, validación, límites ni guardas; no se borran, saltan, marcan como omitidas ni relajan pruebas o aserciones; no se amplía una línea base o lista de excepciones; no se cambia el rol de la app por uno con más privilegios; no se desactiva un paso de CI. Si una prueba falla, se corrige el código o se presenta la decisión a Rafa |
| PRO-3 | **Prohibido activar funcionalidades sensibles sin autorización expresa.** Ningún interruptor, variable, cron, purga, envío real (correo, SMS, push) ni apertura al público de una función R3 se enciende sin autorización escrita de Rafa para esa activación concreta. Fusionar o desplegar no autoriza activar |
| PRO-4 | Ningún secreto, credencial ni dato real en el repositorio, en pruebas, en registros ni en documentos |
| PRO-5 | Ninguna consulta a producción salvo lectura autorizada, en transacción READ ONLY y con resultados agregados (Protocolo v1, regla 11) |
| PRO-6 | Ningún cambio en ramas, archivos o PR que esté trabajando otra sesión sin coordinación expresa |
| PRO-7 | Ningún 5xx se acepta como resultado válido de una prueba (Protocolo v1, regla 6) |

## 6. Requisitos por dominio

«Desde» es el nivel mínimo en que el requisito obliga; por debajo es recomendable. Los códigos son estables para
citarlos en PR, pruebas y revisiones.

### AIS · Aislamiento entre organizaciones

| Código | Requisito | Desde |
|---|---|---|
| AIS-1 | RLS activado y forzado en toda tabla con datos de organización; una prueba de catálogo falla ante una tabla nueva sin política | R2 |
| AIS-2 | La app corre con un rol sin superusuario, sin BYPASSRLS y sin propiedad de objetos; el arranque se niega si no es así | R2 |
| AIS-3 | La organización activa sale de la sesión del servidor y es local a la transacción | R2 |
| AIS-4 | Claves foráneas compuestas (organización, id) donde una fila de una organización referencia otra entidad | R3 |
| AIS-5 | Prueba con al menos dos organizaciones: la ajena recibe 403/404, nunca 2xx ni 5xx, por HTTP y en la base, con cuerpos válidos | R2 |
| AIS-6 | Ningún producto da acceso indirecto a otro (Network ≠ Care; ETNI sin acceso a bases de Care o Connect) | R2 |

### AUT · Autorización y mínimo privilegio

| Código | Requisito | Desde |
|---|---|---|
| AUT-1 | Permisos efectivos evaluados en el servidor por rol, modalidad e interruptor; la UI solo oculta | R1 |
| AUT-2 | Matriz de roles probada: cada rol permitido pasa y cada rol no permitido falla | R2 |
| AUT-3 | Rutas normalizadas antes de las guardas; lista cerrada de excepciones públicas probada | R2 |
| AUT-4 | SECURITY DEFINER solo con `search_path` fijo, `REVOKE ALL FROM PUBLIC`, `EXECUTE` explícito y sin depender de objetos que un rol inferior pueda sustituir | R3 |
| AUT-5 | GRANT por columna cuando no hace falta la tabla; manifiesto de privilegios regenerado y revisado en el diff | R3 |
| AUT-6 | Acciones de ETNARA Central auditadas, con motivo, sin lectura de datos clínicos de organizaciones | R2 |

### INT · Integridad transaccional

| Código | Requisito | Desde |
|---|---|---|
| INT-1 | Operaciones de varios pasos en una transacción; efectos externos después de confirmar o mediante bandeja de salida | R2 |
| INT-2 | Invariantes críticas también en la base (CHECK, UNIQUE, disparadores) y escritas (Protocolo v1, regla 2) | R2 |
| INT-3 | Consumos de un solo uso confirmados de forma atómica, sin poder revertirse con la lectura | R3 |
| INT-4 | Operaciones reintentables idempotentes | R2 |

### CAR · Condiciones de carrera

| Código | Requisito | Desde |
|---|---|---|
| CAR-1 | Cupos y contadores con sentencia atómica condicionada, nunca leer y después escribir | R2 |
| CAR-2 | Orden de cerrojos documentado; cálculo costoso y E/S fuera de las transacciones | R3 |
| CAR-3 | Todo «comprobar y después actuar» con prueba de concurrencia en los dos órdenes y en ráfaga (Protocolo v1, regla 4) | R2 |

### EST · Estados y transiciones

| Código | Requisito | Desde |
|---|---|---|
| EST-1 | Estados como lista cerrada en la base; transiciones permitidas definidas en un único lugar | R2 |
| EST-2 | Matriz de estados × acciones probada; transición inválida = 409 sin cambios (Protocolo v1, regla 3) | R2 |
| EST-3 | Estados terminales (firmado, emitido, retirado) inmutables; corregir crea versión nueva | R3 |
| EST-4 | Interruptores nacen apagados y la migración falla si alguno está encendido | R2 |

### EVI · Conservación de evidencia

| Código | Requisito | Desde |
|---|---|---|
| EVI-1 | Auditoría solo de inserción, sin secretos ni contenido sensible | R2 |
| EVI-2 | Documentos firmados o aprobados con hash calculado por la base y versiones inmutables | R3 |
| EVI-3 | Lo que es evidencia no se borra físicamente; se retira con motivo auditado | R3 |
| EVI-4 | Antes de datos reales: copia de auditoría fuera del dominio de restauración de la base principal | R3 |

### ARC · Validación de archivos

| Código | Requisito | Desde |
|---|---|---|
| ARC-1 | Tipo por firma real, coincidente con el declarado; lista cerrada de tipos | R3 |
| ARC-2 | Límite de tamaño antes de leer el cuerpo; tope de descompresión | R3 |
| ARC-3 | Imágenes recodificadas sin metadatos; PDF con contenido activo o cifrado rechazados | R3 |
| ARC-4 | Inspección antes de guardar; nombre saneado; nunca servidos desde el dominio de ETNARA | R3 |
| ARC-5 | Antivirus por firmas con cuarentena y falla cerrada antes de abrir subidas al público | R3 (activación) |
| ARC-6 | Inventario de puntos de subida: una prueba falla si aparece uno nuevo sin inspección (Protocolo v1, regla 8); sin archivos huérfanos | R3 |

### CRE · Protección de credenciales

| Código | Requisito | Desde |
|---|---|---|
| CRE-1 | Ningún secreto en el repo; `.env*` en `.gitignore`; escáner de secretos | R0 |
| CRE-2 | argon2id para contraseñas; tokens y sesiones solo como hash; secretos de segundo factor cifrados | R3 |
| CRE-3 | Secretos solo en el gestor del entorno, con responsable y fecha de rotación registrados | R2 |
| CRE-4 | Registros sin cuerpos, cookies, cabeceras de autorización ni tokens | R1 |
| CRE-5 | Repositorios públicos: revisión del historial y de valores de demostración | R0 |
| CRE-6 | Segundo factor obligatorio en cuentas administrativas (ETNARA Central, GitHub, Railway) | R3 |

### LIM · Límites de uso

| Código | Requisito | Desde |
|---|---|---|
| LIM-1 | Límites por cuenta y por dirección en entrada, recuperación, códigos, exportaciones y formularios públicos | R2 |
| LIM-2 | El intento se cuenta antes de evaluarse, de forma atómica; el atacante bloquea su propia fuente | R3 |
| LIM-3 | Con más de una réplica, límites y anti-repetición en almacén compartido; en memoria solo con réplica única documentada | R3 (activación) |
| LIM-4 | Mismas respuestas y tiempos exista o no la cuenta | R3 |

### TRA · Trazabilidad

| Código | Requisito | Desde |
|---|---|---|
| TRA-1 | Cada PR enlaza la decisión que lo autoriza y declara su nivel de riesgo | R1 |
| TRA-2 | Cada despliegue registra commit, migración, respaldo usado y resultado de la verificación | R2 |
| TRA-3 | Riesgos residuales aceptados quedan escritos con su responsable | R2 |

### PRU · Pruebas adversariales y controles negativos

| Código | Requisito | Desde |
|---|---|---|
| PRU-1 | Casos de abuso: id ajeno, rol inferior, token caducado o repetido, carga maliciosa, transición prohibida, con cuerpos válidos | R2 |
| PRU-2 | Control negativo: cada prueba de seguridad nueva demuestra que falla con el código defectuoso (Protocolo v1, regla 7) | R2 |
| PRU-3 | Pruebas con el rol real de la app, nunca solo como superusuario | R2 |
| PRU-4 | Solo datos ficticios y bases desechables | R0 |

### REV · Revisión independiente

| Código | Requisito | Desde |
|---|---|---|
| REV-1 | El revisor no escribió el cambio y no recibe la conversación de desarrollo; trabaja con el diff, el nivel, los requisitos aplicables y un entorno desechable de solo lectura | R2 |
| REV-2 | Ligera (R2): una ronda con la lista del dominio y un intento de acceso cruzado | R2 |
| REV-3 | Completa (R3): intenta romperlo, reproduce cada hallazgo y emite dictamen GO / GO con condiciones / NO-GO con severidades | R3 |
| REV-4 | Críticos y altos bloquean la fusión; medios se corrigen o se aceptan por escrito; tras corregir, nueva ronda sobre lo corregido | R2 |
| REV-5 | Regla de parada: tres rondas seguidas con hallazgos nuevos del mismo tipo en el mismo mecanismo detienen los parches y se presenta una decisión de diseño a Rafa | R2 |

### DEP · Despliegue y verificación posterior

| Código | Requisito | Desde |
|---|---|---|
| DEP-1 | Respaldo según el protocolo por riesgo: bajo = PITR + punto de restauración + rollback probado; medio = + respaldo de volumen verificado; alto = respaldo completo cifrado + restauración aislada | R2 |
| DEP-2 | El commit desplegado es idéntico al auditado (hash comparado y anotado) | R2 |
| DEP-3 | Verificación en ≤ 30 min: salud, migración aplicada, rol de la app restringido, 0 errores 5xx nuevos, latencia normal, interruptores en el estado esperado | R2 |
| DEP-4 | Si DEP-3 falla: se detiene, se informa y se aplica el árbol de recuperación; nada se corrige en caliente sin autorización | R2 |

## 7. Definición de terminado

| Criterio | R0 | R1 | R2 | R3 |
|---|---|---|---|---|
| Nivel declarado y justificado en el PR | ✓ | ✓ | ✓ | ✓ |
| CI en verde (tipos, lint, pruebas, build) y diff revisado sin cambios ajenos ni secretos | ✓ | ✓ | ✓ | ✓ |
| Pruebas de la lógica nueva |  | ✓ | ✓ | ✓ |
| Autorrevisión con la lista ESDS de los dominios tocados |  | ✓ | ✓ | ✓ |
| Aislamiento con dos organizaciones y matriz de roles |  |  | ✓ | ✓ |
| Matriz de estados × acciones, pruebas negativas y control negativo |  |  | ✓ | ✓ |
| Prueba de concurrencia si hay «comprobar y después actuar» |  |  | ✓ | ✓ |
| Migración con rollback probado e idempotente |  |  | ✓ | ✓ |
| Revisión independiente |  |  | Ligera | Completa |
| Pruebas adversariales completas |  |  |  | ✓ |
| Riesgos residuales y bloqueantes de activación escritos |  |  | ✓ | ✓ |
| Respaldo antes de migrar en producción |  |  | Medio | Alto |
| Verificación posterior al despliegue con evidencia |  |  | ✓ | ✓ |
| Registro de estado del repositorio actualizado | ✓ | ✓ | ✓ | ✓ |

«Fusionado» no es «terminado» y «desplegado» no es «activado». La activación de una función R3 exige además
bloqueantes cerrados, respaldo cifrado verificado y autorización expresa (PRO-3).

## 8. Vulnerabilidades críticas

Una vulnerabilidad crítica o alta confirmada (acceso entre organizaciones, exposición de datos personales o de salud,
elusión de autenticación, ejecución de código, credencial expuesta) **se notifica a Rafa de inmediato**, en la misma
sesión en que se confirma, con: qué es, cómo se confirmó (solo lectura o entorno desechable), alcance conocido y
opciones de contención. No espera a ninguna fase del plan de adopción. Nadie la explota más allá de lo necesario para
confirmarla ni aplica una corrección en producción sin autorización.

## 9. Controles automatizables en CI (objetivo, no implementado)

| Código | Control |
|---|---|
| CI-1 | `permissions:` mínimos declarados en cada workflow |
| CI-2 | Acciones fijadas por SHA completo, con lista de acciones permitidas |
| CI-3 | Sin `pull_request_target` ni secretos en trabajos de PR |
| CI-4 | Escáner de secretos en cada PR |
| CI-5 | Auditoría de dependencias con umbral alto |
| CI-6 | Tipos, lint, pruebas y build |
| CI-7 | Aislamiento contra PostgreSQL real con el rol de la app |
| CI-8 | Prueba de catálogo: tabla sin RLS o función DEFINER sin `search_path` / `REVOKE PUBLIC` falla |
| CI-9 | Puerta de número de migración contra la rama principal |
| CI-10 | Rollback de migraciones probado |
| CI-11 | Rechazo de `.env*` y llaves en el diff |
| CI-12 | Nivel de riesgo presente en la descripción del PR |
| CI-13 | Vigilante de la rama principal: todo cambio llega por PR fusionado |
| CI-14 | Regla de rama: PR obligatorio, CI requerido, sin force push |

Cualquier cambio de workflows, reglas de rama o permisos para implementar estos controles requiere autorización aparte.

## 10. Instrucciones de agentes en cada repositorio

Tres capas, sin duplicar:

1. **Este estándar** (`docs/esds/ESDS.md`), copia idéntica de la fuente canónica.
2. **`CLAUDE.md`** corto por repositorio: remite a este estándar y a las reglas propias del repositorio; no las repite.
3. **Plantilla de PR** (`docs/esds/PLANTILLA_PR.md`), que se trasladará a `.github/` solo cuando se autorice.

Los `AGENTS.md` y `SECURITY.md` existentes no se modifican en la fase documental.

## 11. Registro de cambios

| Versión | Fecha | Cambio |
|---|---|---|
| 1.0.0-propuesta | 2026-12-09 | Primera propuesta. Incorpora el Protocolo v1 de Care como anexo de verificación y las prohibiciones PRO-1 a PRO-3 pedidas por Rafa |
