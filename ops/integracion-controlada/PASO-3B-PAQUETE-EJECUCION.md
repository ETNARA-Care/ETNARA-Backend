# Paso 3B · Paquete de ejecución (14-dic-2026)

**Estado: paquete preparado. Nada implementado ni autorizado.** Rafa autorizó preparar el paquete el 14-dic a las
19:46 AST, no implementarlo ni desplegarlo.

Base: `PASO-3B-PROPUESTA.md`. Aquí se concreta en piezas, orden, pruebas, autorizaciones y reversiones, y se añade D-10.
Se mantiene la separación: **3B prepara y permite la inscripción voluntaria con `MFA_ENFORCEMENT=off`. Nadie queda
obligado hasta 3C.**

## 0. Resumen

| # | Pieza | Repositorio | Migración | Variables | Riesgo |
|---|---|---|---|---|---|
| 3B-0 | D-10: inventario, política de retención y liberar espacios | Railway (respaldos) | — | — | Bajo, pero **irreversible** (borrar respaldos) |
| 3B-1 | R-07: correo después del commit y tiempo límite en Resend | ETNARA-Backend | Ninguna | Ninguna | Bajo |
| 3B-2 | Pantalla «Mi cuenta → Verificación en dos pasos» | ETNARAMVP | — | Ninguna | Bajo |
| 3B-3 | Recepción (E1a), proceso completo (E1b), casos negativos (E1c) y proveedor (E2) | — | — | — | Bajo (una cuenta demo) |
| 3B-4 | Respaldo «Antes de activar el segundo factor» | Railway | — | — | Coste incremental |
| 3B-5 | `MFA_ENCRYPTION_KEY` generada y custodiada | Railway | — | **1 variable nueva** | Medio: pérdida = reinscripción |
| 3B-6 | Inscripción voluntaria de Rafa (E3 y E4) con `off` | — | — | — | Bajo, con salida (§6) |

Cada fila necesita su propia autorización. 3B-1 y 3B-2 pasan revisión DUET o GPT antes del merge, como hasta ahora.

## 1. 3B-0 · D-10: inventario y política de retención de respaldos

### 1.1 Inventario individual (14-dic, `list-service-backups`; base `etnara-care-staging-db`)

- **Contexto:** a qué cambio precede cada respaldo se deduce cruzando su hora (UTC) con la de los merges de `main` que
  añadieron migraciones (hora de Puerto Rico, UTC−4). Es **una deducción, no un registro**: los respaldos «Manual» no
  tienen descripción.
- **Datos:** en octubre ETNARA Care no tenía clientes reales; esos respaldos solo contienen datos de demostración y de
  prueba.
- **PITR** cubre unas 4 semanas (≈ desde mediados de noviembre). Los respaldos de octubre son la **única** fuente de esos
  estados.

| # | Id | Nombre | Fecha (UTC) | Tamaño / solo en él | Caduca | Estado que conserva (deducido) | Propuesta | Justificación |
|---|---|---|---|---|---|---|---|---|
| 1 | `123b07ad` | Antes de 211 (#347) limpieza Web Push | 13-dic 17:16 | 1.093 / 155 MB | No | Producción con 197 aplicada, antes de 211 | **Conservar** | Previo a una migración de la integración; respaldo de referencia de los pasos 3A, 4 y 5 |
| 2 | `cbf3105c` | Pre-Security-Patch Backup | 13-dic 04:49 | 1.098 / 157 MB | **12-ene** | Producción el 13-dic de madrugada (el servicio de la base se redesplegó a la misma hora) | **Conservar** (caduca solo) | Lo creó otra sesión; su caducidad libera el hueco sin borrar nada |
| 3 | `8abc02f5` | Antes de 196 (#320) y 197 N0 (#332) | 9-dic 01:15 | 1.046 / 160 MB | No | Producción con 195, antes de 196 y 197 | **Conservar** | Último estado anterior a ETNARA Network y a los documentos legales publicados |
| 4 | `c4557feb` | Manual | 28-oct 12:15 | 517 / 138 MB | No | Antes de 136 (mensajería directa) y de 132/134 (ventana de acceso de cuidadoras). Último de octubre | **Conservar** (prueba histórica) | Estado más antiguo con RLS 130/131 y previo a `app_runtime`; referencia para la investigación histórica #341 (correcciones y evidencia anteriores a #334) |
| 5 | `15e316ec` | Manual | 27-oct 21:10 | 509 / 137 MB | No | Después de 130 y 131 (RLS), antes de 132–136 | **Conservar por ahora** | Primer estado con 130 y 131. Si #341 se ejecuta y no lo necesita, puede borrarse después |
| 6 | `d1f4bde4` | Manual | 25-oct 21:12 | 484 / 140 MB | No | Antes de 124 (borradores de facturación) | **Conservar** (alternativa conservadora) | Estado intermedio del 25-oct; lo recogen el #4 y el #5 |
| 7 | `3a495c4c` | Manual | 25-oct 17:14 | 482 / 139 MB | No | Antes de 125 y 126 (documentos e Informe de Turno F1) | **Conservar** (alternativa conservadora) | Ídem |
| 8 | `1a84b873` | Manual | 25-oct 14:24 | 244 / 134 MB | No | Antes de 122 (ubicación propuesta por familiares) | **Conservar** (alternativa conservadora) | Ídem |
| 9 | `e332ea9c` | Manual | 25-oct 13:24 | 244 / 134 MB | No | Antes de 121 (Finanzas F1.1) | **Conservar** (alternativa conservadora) | Ídem |
| 10 | `1503efd7` | Manual | 25-oct 02:27 | 211 / 140 MB | No | Antes de 119 (Finanzas F1) | Candidato (§1.2) | Ídem |
| 11 | `6bd293e7` | Manual | 24-oct 23:04 | 211 / 140 MB | No | Antes de 118 (Finanzas F0) | Candidato (§1.2) | Ídem; previo a toda la parte financiera |
| 12 | `70f04c86` | Manual | 23-oct 20:35 | 123 / 57 MB | No | Antes de Finanzas, con SmartMatch y el hotfix de seguridad de octubre | Candidato (§1.2) | El más antiguo; demostración previa a todo lo financiero |

### 1.2 Alternativa conservadora (elegida por Rafa el 14-dic): los 3 más antiguos

No se borra nada solo por deducciones sobre el contenido. Lo que sí está **verificado** (Railway) para cada uno es el
nombre, la fecha, el tamaño, la caducidad y que el contenido es de octubre. Lo **deducido** es a qué migración precede,
por la hora. Leer el contenido real exigiría restaurarlo en un servicio aparte, lo que tiene coste y no está autorizado.

| Orden | Id completo | Fecha (UTC) | Tamaño / solo en él | Relevancia histórica | ¿Lo necesita #341? |
|---|---|---|---|---|---|
| 1 | `70f04c86-6914-47e7-8c3d-68135d55dbef` | 23-oct-2026 20:35 | 123 MB / 57 MB | Estado más antiguo que queda. Anterior a Finanzas F0 (118); con datos de demostración y de prueba (sin clientes reales en octubre) | **No.** #341 investiga correcciones de supervisor y evidencia de servicio sin relación válida. Esa evidencia es de solo añadir y está completa en la base actual; para el estado previo a #334 bastan #4 (28-oct) y #5 (27-oct), que se **conservan** |
| 2 | `6bd293e7-f8d8-4fd2-bd91-4236c2c9521b` | 24-oct-2026 23:04 | 211 MB / 140 MB | Inmediatamente anterior a Finanzas F0 (118) | **No**, por lo mismo |
| 3 | `1503efd7-4669-4cef-8085-1905fa393d5e` | 25-oct-2026 02:27 | 211 MB / 140 MB | Inmediatamente anterior a Finanzas F1 (119) | **No**, por lo mismo |

- **Se conservan:** los nueve restantes, incluidos #4 (`c4557feb`, 28-oct) y #5 (`15e316ec`, 27-oct) para #341, y los
  estados intermedios del 25-oct (#6–#9).
- **Capacidad después** de borrar los 3: **9 de 10, con 1 hueco libre.** Se liberan ≈ 337 MB de almacenamiento exclusivo
  (pequeña reducción del coste). Hoy hay 12 de 10: no se puede crear ninguno.
- **Lo que se pierde:** la posibilidad de restaurar los estados del 23, el 24 y la madrugada del 25-oct.

### 1.3 Seguir sin retrasos con 1 hueco libre (sin separar los pasos 4 y 5)

Antes de 3C hacen falta 3 respaldos nuevos: 3B-4 (credenciales), paso 4 (210, cambia datos) y paso 5 (200). Alternativas,
compatibles entre sí:

| # | Alternativa | Hueco | Coste | Autorización | Comentario |
|---|---|---|---|---|---|
| R1 | **Rotación por sucesor verificado:** antes de crear un respaldo previo a una migración, borrar el previo más antiguo cuyo **siguiente despliegue ya está verificado en producción**, sin esperar 7 días | Libera 1 cada vez | Ninguno | Borrado por id, en cada ocasión | Candidatos en orden: #3 «Antes de 196 y 197» (9-dic), cuyo sucesor #1 está verificado, y después #1 «Antes de 211» cuando 3A y la siguiente pieza estén verificadas |
| R2 | **Caducidad automática:** «Pre-Security-Patch» (#2) caduca el **12-ene** | +1 sin borrar nada | Ninguno | Ninguna | Sirve si el paso 5 es después del 12-ene |
| R3 | **Puntos de PITR** en las piezas de riesgo bajo (sin migraciones o con tablas vacías), como la excepción (b) de 3A | 0 | Ninguno | La de cada pieza | Se anota la hora UTC exacta del despliegue como punto de restauración. **No sustituye** al respaldo de 3B-4 ni al de los pasos 4 y 5 (protocolo del 8-dic) |
| R4 | **Volcado lógico cifrado** (`pg_dump`) en el bucket existente `etnara-prod-backups` | No ocupa huecos de volumen | Almacenamiento y una ejecución | Nueva (cuenta como infraestructura y coste) | Es la «copia cifrada fuera del volumen» pendiente desde el 8-dic. Recomendable antes de 3C, no imprescindible para 3B |

**Secuencia sin retrasos** (con R1 + R2 + R3, sin R4):

1. 3B-0: borrar los 3 más antiguos → 9 de 10.
2. 3B-1 y 3B-2: R3, con punto de PITR; no tocan la base.
3. 3B-4: usa el hueco libre → 10 de 10.
4. Paso 4: R1, borrar #3 (sucesor verificado) y crear «Antes de 210» → 10 de 10.
5. Paso 5: R1, borrar #1, o R2 si ya pasó el 12-ene, y crear «Antes de 200» → 10 de 10.

**Riesgo aceptado:** sin hueco de emergencia entre pasos. Lo cubre PITR (≈ 4 semanas). Si se quiere un hueco permanente,
R4 o un 4.º borrado.

### 1.4 Política de retención propuesta (régimen normal, después de los pasos 3B–5)

| Clase | Cuántos | Regla |
|---|---|---|
| A · Antes de cada migración o activación | 3 | Rotación por sucesor verificado (R1); no hay plazo fijo |
| B · Mensual | 2 | `Mensual AAAA-MM` el día 1; se borra el de hace 3 meses |
| C · Prueba histórica | 2 | #4 y #5 mientras siga pendiente #341 o lo pida el asesor legal; después, 1 |
| D · Automáticos de Railway | 0–1 | Caducan en 21 días |
| Libres | ≥ 1 | Si no se puede, R4 |

**Límite:** 3 + 2 + 2 + 1 + 1 = **9 ≤ 10**. ✅

### 1.5 Resultado de 3B-0: CERRADO (14-dic-2026)

- **Autorización:** Rafa, 14-dic, 19:58 AST (GPT: favorable con condiciones). Solo los 3 ids de §1.2.
- **Comprobación previa** (23:58 UTC): los ids, fechas y tamaños coincidían, PITR estaba activo y #4 y #5 estaban
  presentes. Sin discrepancias.
- **Borrado:** lo hizo Rafa en el panel de Railway, porque Railway exige su código de doble factor; la herramienta lo
  rechazó sin borrar nada. Rafa confirmó el borrado a las 20:04 AST.
- **Comprobación posterior** (15-dic, 00:04 UTC):
  - **9 respaldos**, y ya no aparece ninguno de los 3 ids borrados. Los 9 restantes coinciden uno a uno con el
    inventario (ids, fechas y tamaños sin cambios).
  - **PITR activo.** Volumen al 22 % (1,1 de 5 GB), sin cambios pendientes.
  - **#341:** `c4557feb` (28-oct, 517 MB) y `15e316ec` (27-oct, 509 MB) intactos.
- **Capacidad:** **9 de 10 → 1 hueco libre**, aceptado de forma provisional; el objetivo permanente es tener al menos 2.
  Se liberaron unos 337 MB exclusivos.
- **Política vigente:** R1 (rotación por sucesor verificado, con autorización por id), R2 (`cbf3105c` caduca el 12-ene) y
  R3 (puntos de PITR). Sin espera obligatoria de 7 días.
- **Lo siguiente** (3B-1) espera el dictamen de DUET y la autorización de Rafa.

### 1.6 D-10, segunda fase: resultado e incidente (14-dic-2026)

- **Autorización (IC-2):** borrar solo `e332ea9c-c9a0-468f-a617-f1d59e559f78` y `1a84b873-fe4f-4d48-9063-5ba4a4c73990`.
  No consta ninguna obligación legal ni de investigación de conservarlos; #341 usa #4 y #5. El borrado lo hizo Rafa a
  mano.
- **Comprobación posterior** (15-dic, 00:15 UTC): **6 respaldos, no 7.** Además de los 2 autorizados falta
  **`3a495c4c-cd26-4cac-8f29-a987ca2827d0`** (25-oct-2026 17:14 UTC, 482 MB, 139 MB solo en él).
- **Incidente D10-INC-1:** borrado **no contemplado en la autorización.** No se atribuye causa por falta de evidencia. Es
  irreversible: Railway no recupera respaldos borrados y PITR (≈ 4 semanas) no llega a octubre. **No se verificó su
  contenido**, así que no puede afirmarse que fuera solo de demostración ni que no se perdiera información única. Rafa
  aceptó la pérdida el 14-dic a las 20:17 AST.
- **Estado:** PITR activo; los respaldos de #341 (`c4557feb` y `15e316ec`) están intactos; quedan 6 de 10 (4 huecos).
  **Se conservan los 6 y no se borra nada más.**
- **Corrección (según DUET):** la estimación de la propuesta original de 7 borrados era de **884 MB**, no 980 MB. El
  espacio que se recupera de verdad puede variar.
- **3B-0 CERRADO** con esta observación.

### 1.7 Respaldos previstos por etapa (sin espera obligatoria)

| Momento | Respaldos | Huecos | Cómo |
|---|---|---|---|
| Hoy (3B-0 cerrado) | 6 | 4 | — |
| 3B-4 | 7 | 3 | Respaldo nuevo |
| Paso 4 (210) | 8 | 2 | «Antes de 210» |
| Paso 5 (200) | 9 → 8 | 2 | «Antes de 200» precedido de R1 (borrar `8abc02f5`, autorización por id) o R2 (`cbf3105c` caduca el 12-ene) |

Objetivo permanente: **≥ 2 huecos.** Se cumple en todas las etapas.

### 1.8 Inventario de `etnara-tmp-pgdump-respaldo` (solo lectura, 15-dic)

- **Ubicación:** proyecto de producción `hopeful-education`, entorno production. Id `d54232b1-cc7f-42e6-af19-40f9fbcb768b`.
- **Finalidad, deducida de su configuración:** volcado lógico cifrado y único (`pg_dump` + GPG) de la base de producción
  al bucket de respaldos, con verificación previa y posterior. Al arrancar comprueba el SHA-256 de
  `ops/backup/pgdump_cifrado.sh` (`fe2ebf54…84a5`) y de `verificar_respaldos_previos.sh` (`f20456e2…b0b`), que coinciden
  con los del repositorio. Es el mismo procedimiento de backup-recovery-rollforward §8.5–8.7.
- **Estado:**
  - **Nunca se ha desplegado**: sin imagen, sin dominio, reinicio NEVER, 2 vCPU / 2 GB, región `ams`.
  - **2 cambios pendientes**, los dos añadiendo `BACKUP_GPG_PASSPHRASE`.
  - 9 variables definidas (solo nombres; no se leyeron valores).
- **Coste:** ≈ $0, porque no tiene ejecución ni volumen.
- **Documentación:** **ninguna** de esta instancia. Las del 7-dic (`800fd57f`, `27deb519`, `e37ecffc`) constan como
  eliminadas o pendientes de eliminar.
- **Instrucción (GPT):** no aplicar sus cambios pendientes, no desplegarlo, no eliminarlo y no leer sus secretos.
  Abierto como **INV-PGDUMP-1**.

## 2. 3B-1 · R-07 (backend)

**Archivos:**

- `src/modules/auth/mfa.service.ts`: `beginEnrollment` y sus tres llamadores (alta desde el inicio de sesión, alta
  voluntaria y cambio de app);
- `src/modules/email/email.service.ts`: las cuatro llamadas a Resend;
- `GET /me/mfa`: el campo `available`.

### 2.1 Diseño: reservar, enviar y confirmar o liberar

1. **Transacción corta.** La fila de `user_mfa` ya se lee con bloqueo (`ensureMfaRow`, `FOR UPDATE`).
   - Se guarda el secreto pendiente.
   - Si **no** hay un envío vigente (`email_code_sent_at` de hace menos de 60 s), se guarda el hash de un código nuevo y
     se **reserva** el envío con `email_code_sent_at = now()`.
   - Se devuelve el código y el hash al llamador. `COMMIT`.
2. **Fuera de la transacción**, el correo se envía con `AbortSignal.timeout(10_000)`.
3. **Si el envío falla**, se libera la reserva con un `UPDATE` condicional:
   `SET email_code_sent_at = NULL WHERE user_id = $1 AND email_code_hash = $hash`. Respuesta `503 MFA_EMAIL_UNAVAILABLE`.
4. **Si el envío va bien**, no hace falta otra escritura: la reserva ya cuenta como envío.

### 2.2 Controles

| Riesgo | Control | Resultado |
|---|---|---|
| **Consistencia:** transacción abierta durante el envío (R-07) | El envío ocurre después del `COMMIT` | Ninguna fila bloqueada mientras Resend responde |
| **Consistencia:** falla el envío | Se libera la reserva solo si el hash sigue siendo el mismo | Se puede reintentar enseguida; nunca se libera el código de otra petición |
| **Consistencia:** el proceso muere entre el `COMMIT` y el envío | La reserva caduca sola a los 60 s y el código, a los 10 minutos | Reintento en ≤ 60 s; nada queda incoherente |
| **Consistencia:** el proceso muere después de enviar | La reserva ya cuenta como envío | Sin correo duplicado |
| **Concurrencia:** dos «Activar» a la vez de la misma cuenta | `FOR UPDATE` serializa las dos transacciones; la segunda ve la reserva y **no** genera ni envía otro código | **Un solo correo** y un solo código válido |
| **Concurrencia:** confirmar mientras otra petición inicia | `finishEnrollment` también toma `FOR UPDATE` y compara con el hash vigente | Solo vale el código vigente; sin estados mezclados |
| **Duplicados:** reintento del cliente tras un fallo de red con el correo ya enviado | Reserva vigente → no hay correo nuevo y el código anterior sigue valiendo | Ni correos repetidos ni códigos que se invaliden entre sí |
| **Duplicados:** QR distinto en cada reintento | Si hay un secreto pendiente de menos de 10 minutos, se **devuelve el mismo** en vez de generar otro | La app escaneada sigue valiendo tras un reintento |
| **Reintentos:** Resend lento o caído | Tiempo límite de 10 s y respuesta `503` con la reserva liberada | Sin conexiones colgadas; el usuario puede reintentar |
| **Reintentos:** abuso de «Activar» | Límites existentes (bloqueo por intentos fallidos y 1 correo/60 s) | Sin cambios |
| **Privacidad del registro** | Solo `SEND_FAILED` o `EMAIL_NOT_CONFIGURED`, sin direcciones ni códigos | Sin cambios |

### 2.2 bis Respuestas ambiguas del proveedor, duplicados e interrupciones

**Clave de idempotencia de Resend.** Cada envío lleva la cabecera `Idempotency-Key`. Resend comprueba si en las últimas
24 horas ya se envió un correo con la misma clave, y para considerar duplicada una petición compara la clave y el
contenido de la petición. Clave propuesta: `mfa-code/<user_id>/<primeros 16 de email_code_hash>`, sin datos personales.
El cuerpo del reintento es idéntico, porque es el mismo código.

**Clasificación de cada intento:**

| Respuesta de Resend | Significado | Acción |
|---|---|---|
| `2xx` con id | Enviado | Reserva confirmada. `200` |
| `400`, `401`, `403`, `422` | Rechazo definitivo; no se envió | Se libera la reserva (condicional al hash). `503 MFA_EMAIL_UNAVAILABLE`; el registro dice `SEND_REJECTED`, sin dirección |
| `429` | No procesado | Se libera la reserva. `503` con espera |
| `409` | Depende del tipo (ver §2.2 quater) | `concurrent_idempotent_requests` → ambiguo; `invalid_idempotent_request` → error de programación, sin reintento |
| `5xx`, tiempo agotado (10 s), conexión cortada | **Ambiguo:** puede haberse enviado | **No** se libera la reserva. **Un** reintento inmediato con la **misma clave** y el mismo cuerpo. Si responde `2xx`, enviado; si no, `200` con `emailDelivery: "unconfirmed"`, y la pantalla dice «Si no llega en 1 minuto, pide otro código» |

**Recuperación de operaciones pendientes.** No hace falta ningún proceso en segundo plano ni una tabla nueva, así que
tampoco una migración. Lo pendiente se recupera **cuando la persona vuelve a pedir el código**:

- **Reserva vigente (< 60 s)**, con el correo quizá en camino: no se genera otro código. Si el último intento fue
  ambiguo, se repite el envío con la **misma clave**, y Resend no lo duplica si ya salió.
- **Reserva vencida (≥ 60 s)**: código nuevo, clave nueva y envío. Un correo antiguo que llegue tarde trae un código que
  ya no vale; la pantalla pide usar el más reciente.
- **El proceso muere** entre el `COMMIT` y el envío, o durante el envío: la reserva queda en la base y se aplica lo
  anterior. Nunca hay dos códigos válidos a la vez: solo vale el hash vigente.

**Otros correos:**

- **Avisos de activación y cambio** (`notifyMfaChange`): ya se envían después de la transacción. Se añade el tiempo límite
  y la clave `mfa-notice/<user_id>/<tipo>/<marca de tiempo del cambio>`.
- **Recuperación de contraseña e invitaciones:** tiempo límite y clave derivada del hash del token, sin cambiar su lógica.

### 2.2 ter IC-1: los códigos de recuperación no se pierden si falla el correo (obligatorio)

**Regresión detectada por DUET.** Hoy, al **cambiar la aplicación de autenticación**, `startReplacementFromChallenge`
marca el código de recuperación como usado y envía el correo dentro de la misma transacción. Si el correo falla, todo se
revierte y el código sigue valiendo. Con R-07 el envío pasa a hacerse después del `COMMIT`, así que un fallo de Resend
dejaría el código **gastado sin cambio de aplicación**. No se acepta como riesgo residual.

**Corrección, sin migración:**

- **Inicio** (`/auth/mfa/replace/start`): se **comprueba** el código de recuperación (los fallos cuentan para el bloqueo)
  **sin marcarlo usado**. El reto suma un intento, como ahora.
- **Confirmación** (`/auth/mfa/replace/confirm`): pasa a exigir también `recoveryCode`. Dentro de una sola transacción,
  con `FOR UPDATE`:
  - se marca usado de forma condicional (`used_at IS NULL`);
  - después se validan el código del correo y el de la nueva aplicación;
  - después se emiten los códigos nuevos;
  - y se revocan las sesiones.
  
  Si falla cualquier paso, se revierte todo y el código sigue sin usar.
- **Uso único:** dos confirmaciones simultáneas con el mismo código → una gana y la otra recibe `MFA_CODE_INVALID`. Un
  código ya usado nunca sirve para empezar ni para confirmar.
- **Pantalla:** conserva el código introducido al empezar y lo reenvía al confirmar (3B-2). Hoy no hay impacto, porque
  sin `MFA_ENCRYPTION_KEY` el flujo responde `503`.

**Pruebas nuevas (antes de pedir la fusión):**

| Prueba | Qué comprueba |
|---|---|
| M37 | Resend falla de forma definitiva al empezar el cambio → código **sin usar**; un nuevo inicio con el mismo código funciona |
| M38 | Respuesta ambigua al empezar → código sin usar; reintento con la misma clave de idempotencia |
| M39 | Proceso interrumpido después del `COMMIT` del inicio → código sin usar; a los 60 s, reinicio limpio |
| M40 | Dos confirmaciones simultáneas con el mismo código → exactamente 1 éxito, la otra `MFA_CODE_INVALID`; 1 juego nuevo de códigos |
| M41 | Confirmación con código del correo o de la aplicación incorrecto → código de recuperación sigue sin usar |
| M42 | Código ya usado → rechazado al empezar y al confirmar |

**Control negativo:** volver a marcarlo usado al empezar hace fallar M37 y M39.

### 2.2 quater Resend: garantías y límites documentados (comprobado el 14-dic)

Según su documentación:

- **Retención:** las claves se guardan 24 horas.
- **Formato:** de 1 a 256 caracteres; fuera de ese rango responde `400 invalid_idempotency_key`.
- **Misma clave y mismo contenido:** devuelve la respuesta original, con el id del correo, sin reenviar.
- **Ámbito:** sirve en el envío simple y por lotes.

| `409` | Significado | Tratamiento en R-07 |
|---|---|---|
| `concurrent_idempotent_requests` | Hay otra petición con la misma clave en curso | **Ambiguo:** no se libera la reserva; se puede reintentar más tarde |
| `invalid_idempotent_request` | Misma clave con otro contenido | **Error de programación:** no se reintenta; se registra `IDEMPOTENCY_MISMATCH` sin datos; la reserva se trata como «enviada sin confirmar» (el código es el mismo, porque la clave sale de su hash) |

**Límites:**

- No documenta si guarda las respuestas de error, así que **no se da por hecho**: tras un `5xx`, el reintento puede
  enviar.
- Pasadas 24 horas la clave deja de proteger; los códigos caducan antes, a los 10 minutos.
- Ninguna garantía cubre la entrega al buzón, solo la aceptación del envío (por eso existe E2).

### 2.2 quinquies Caducidades alineadas (sin debilitar controles)

Hoy el reto de inicio de sesión dura 5 minutos, el código del correo 10 y la inscripción pendiente 15. Quien espera el
correo puede perder el reto antes de usar un código todavía válido.

| Ventana | Hoy | Propuesta |
|---|---|---|
| Reto de verificación (`verify`, solo código de la aplicación) | 5 min | **5 min**, sin cambio |
| Reto de inscripción o de cambio de aplicación (`enroll` o cambio) | 5 min | **10 min**, con el mismo máximo de 5 intentos |
| Código del correo | 10 min | **10 min** |
| Inscripción pendiente (secreto nuevo) | 15 min | **10 min** |
| Reenvío del correo | 60 s | 60 s |

**Regla:** ninguna ventana dependiente dura más que la que la contiene. **Pruebas:** M43 (reto de inscripción
utilizable a los 9 min y caducado a los 10 min y 1 s) y M44 (secreto pendiente caducado a los 10 min).

### 2.3 Pruebas nuevas en `verifyMfaLogin`, con control negativo

| ID | Caso | Esperado |
|---|---|---|
| M23 | Transporte que tarda 3 s | Desde otra conexión, `pg_locks` no muestra ninguna fila de `user_mfa` bloqueada durante el envío |
| M24 | El transporte falla | `503`; `email_code_sent_at` NULL; un reintento inmediato envía y responde `200` |
| M25 | Envío correcto y reenvío antes de 60 s | 1 solo correo; `email_code_sent_at` fijado |
| M26 | Resend simulado que no responde | Se corta a los 10 s y responde `503`, con la reserva liberada |
| M27 | `GET /me/mfa` sin clave, y con clave y transporte | `available: false` y luego `true` |
| M28 | **10 «Activar» en paralelo** de la misma cuenta | **Exactamente 1 correo** y 1 código válido; las 10 respuestas son `200` con el **mismo** secreto pendiente |
| M29 | Falla el envío **y a la vez** llega otro «Activar» | La liberación es condicional al hash: nunca se libera ni se invalida la reserva de la otra petición |
| M30 | Reintento tras un fallo de red simulado después del envío | Sin correo nuevo; el código del primer correo confirma el alta |
| M31 | Confirmar con el código del correo mientras otra petición inicia | Sin estados mezclados; o vale el código vigente o responde `409`, nunca `500` |
| M32 | Resend simulado responde `500` y el reintento `200` | **1** correo entregado (el simulador deduplica por clave); `200`; reserva confirmada |
| M33 | Tiempo agotado en los dos intentos | `200` con `emailDelivery: "unconfirmed"`; reserva **no** liberada; nueva petición en menos de 60 s → sin código nuevo y mismo envío con la misma clave |
| M34 | `429`, y luego `422` | Reserva liberada; `503`; reintento inmediato permitido |
| M35 | Proceso interrumpido entre el `COMMIT` y el envío (simulado) | La reserva queda; a los 60 s una petición nueva genera código y clave nuevos; solo un hash válido |
| M36 | `409 concurrent_idempotent_requests`, y aparte `409 invalid_idempotent_request` | El primero es ambiguo, sin correo adicional; el segundo no se reintenta y se registra `IDEMPOTENCY_MISMATCH` |

- **Control negativo:** devolver el envío dentro de la transacción hace fallar M23; quitar el `WHERE email_code_hash` de
  la liberación hace fallar M29; quitar la clave de idempotencia hace fallar M32.
- **CI:** la completa en GitHub.
- **Reversión:** Revert del PR. No hay migraciones ni variables. Las columnas existentes no cambian de significado.
- **Volumen estimado:** unas 220 líneas de código y 350 de pruebas.

## 3. 3B-2 · Pantalla de inscripción voluntaria (frontend)

**Archivos:**

- nueva `frontend-v23/src/pages/account/TwoStepVerificationPage.tsx`;
- una ruta y una entrada en el menú de la cuenta;
- textos en `es` y `en`;
- reutiliza `features/auth/MfaStep.tsx` (QR, código y códigos de recuperación) y las funciones de `api/auth.ts`.

**Comportamiento** (sin cambios en el backend):

| Estado (`GET /me/mfa`) | Pantalla |
|---|---|
| `available: false` (o `503 MFA_NOT_CONFIGURED` al activar) | «La verificación en dos pasos todavía no está disponible.» Sin botón «Activar» |
| Inactivo | «Activar» → contraseña → QR y clave → código del correo + código de la app → 10 códigos de recuperación, que se muestran **una vez**, con «Copiar» y «He guardado mis códigos» |
| Activo | Fecha y códigos que quedan. «Generar códigos nuevos» y «Desactivar», ambos con un código de la app. Con `on` y un rol obligado, el backend rechaza la desactivación (`403 MFA_REQUIRED_FOR_ROLE`) y la pantalla lo explica |
| `429` o bloqueo | El tiempo de espera, sin reintentos automáticos |

**Pruebas:**

- estáticas, como en `mfa-login-b004`;
- de interacción con respuestas simuladas para cada estado;
- **sin llamadas** a `/me/mfa/*` hasta que el usuario pulsa «Activar», salvo el `GET` del estado al abrir la página;
- nunca se guardan los códigos de recuperación en `localStorage`.

**CI:** `validate-frontend`.

**Reversión:** Revert del PR (Pages vuelve a publicar).

**Volumen estimado:** unas 300–400 líneas.

## 4. 3B-3 · Entrega real de correos y proceso completo de recuperación

Hasta ahora solo consta que **Resend aceptó** el correo (14-dic 15:13:30 UTC). Se separan tres niveles:

| # | Nivel | Prueba | Criterio de aceptación |
|---|---|---|---|
| **E1a** | **Recepción** | «Olvidé mi contraseña» en una cuenta demo cuyo buzón lea Rafa | El correo llega a la **bandeja de entrada** (no a spam) en menos de 2 minutos; remitente `EMAIL_SENDER_ADDRESS`; asunto y texto correctos; el enlace apunta a `app.etnaracare.com` |
| **E1b** | **Proceso completo** | Seguir el enlace y fijar una contraseña nueva | El cambio se acepta. **La contraseña nueva entra** y **la anterior da `401`**. **El mismo enlace, usado otra vez, se rechaza** (un solo uso). Las sesiones anteriores de la cuenta quedan cerradas si el código lo hace; si no, se anota |
| **E1c** | **Límites y casos negativos** | Un enlace manipulado (un carácter cambiado) y una dirección inexistente | El enlace manipulado se rechaza. Una dirección inexistente recibe la **misma** respuesta `200`, sin revelar si existe, y no envía correo |
| E2 | Proveedor | Panel de Resend → Domains y Emails, desde el teléfono | Dominio remitente **Verified** (SPF y DKIM); el envío de E1a aparece como **Delivered** |

- **REC-PASO2-1 sigue abierto** hasta que E1a, E1b y E2 se superen. E1a sola demuestra la recepción, no el proceso.
- **No se prueba:** la caducidad del enlace (habría que esperar a que caduque) y los límites de 5/10/20 por ventana (están
  en la CI). Se anotan como limitaciones.
- **Escrituras:** un token por solicitud, un cambio de contraseña de una cuenta demo y las sesiones de la prueba. Sin
  costes ni cambios de variables.

## 5. 3B-4 y 3B-5 · Respaldo y clave

- **3B-4:** respaldo de volumen «Antes de 3B segundo factor (#345)», el **primero** del orden definitivo, antes de
  cualquier código o clave. Captura el estado sin ningún secreto de MFA. Como no hay inscripciones ni datos nuevos, se
  aplica el nivel **medio** del protocolo del 8-dic: PITR + respaldo de volumen verificado.
  - **Hueco:** 6 → 7 de 10 (quedan 3 libres).
  - **Coste estimado:** Railway cobra solo el tamaño incremental, a la misma tarifa que los volúmenes, $0,15 por GB y
    mes. Los últimos respaldos ocupan entre 156 y 160 MB exclusivos: unos **$0,02–0,03 al mes**. Peor caso (1,1 GB
    entero): unos **$0,17 al mes**. Mientras se conserve.
  - **Verificación previa** (solo lectura):
    1. 6 respaldos con los mismos ids;
    2. PITR activo;
    3. `c4557feb` y `15e316ec` intactos;
    4. ningún cambio pendiente en la base;
    5. despliegue del backend en `b429367` en estado SUCCESS.
    
    Si algo no coincide, me detengo.
  - **Creación:** la hago yo con un único `create-service-backup` y ese nombre exacto. Sin despliegue, variables ni
    migraciones.
  - **Verificación posterior:**
    1. 7 respaldos;
    2. el nuevo aparece con su nombre, fecha, tamaño y «kept until deleted»;
    3. los 6 anteriores siguen con los mismos ids;
    4. PITR activo;
    5. se anota la hora UTC exacta como punto de restauración alternativo.
    
    No se restaura nada; la restauración aislada queda para el nivel alto, que no aplica.
  - **Fuera de alcance:** volcado lógico cifrado. Usaría `etnara-tmp-pgdump-respaldo`, que no se toca (INV-PGDUMP-1).
- **Resultado de 3B-4: CERRADO (15-dic-2026, 00:21 UTC).** Autorizado por Rafa el 14-dic a las 20:20 AST.
  - **Comprobación previa** (00:20 UTC):
    - 6 respaldos con los mismos ids;
    - PITR activo;
    - `c4557feb` y `15e316ec` intactos;
    - sin cambios pendientes;
    - backend `9d584609` en SUCCESS sobre `b429367`.
  - **Respaldo creado:**

    | Campo | Valor |
    |---|---|
    | Id | `3962244c-6028-4d41-b27f-139b787ad932` |
    | Nombre | «Antes de 3B segundo factor (#345)» |
    | Fecha | 2026-12-15T00:20:15.747Z |
    | Tamaño | 1108 MB (17 MB solo en él) |
    | Estado | Completado: Railway solo lo lista al terminar y aparecía en la lista 45 s después |
    | Retención | «kept until deleted» (se conserva hasta que se borre) |

  - **Coste estimado:** unos 0,017 GB × $0,15 al mes ≈ **$0,003 al mes**. Puede subir hasta unos $0,17 si se borran los
    respaldos con los que comparte datos.
  - **Comprobación posterior** (00:21 UTC):
    - 7 respaldos de 10 (3 huecos);
    - los 6 anteriores sin cambios;
    - PITR activo;
    - sin cambios pendientes.

    **Punto de restauración alternativo:** 2026-12-15T00:20:15Z.
  - **Limitación:** que figure como **disponible para restaurar** no prueba que la restauración funcione. No se ha
    restaurado; una restauración real sustituiría el volumen de producción o necesitaría un servicio aparte, con coste.
  - No se borró nada ni se tocaron variables, despliegues, migraciones, MFA o `etnara-tmp-pgdump-respaldo`.
- **3B-5:** `MFA_ENCRYPTION_KEY`, según PASO-3-PAQUETE §4:
  - se genera en el teléfono con una página local, como las claves VAPID;
  - dos copias: la variable de Railway y el gestor de contraseñas;
  - se anota quién y cuándo, nunca el valor;
  - al definirla, Railway despliega de nuevo.
  - **Comprobación:** `GET /me/mfa` devuelve `available: true`, gracias al campo de 3B-1.
  - **Reversión:** quitar la variable. Solo es posible mientras nadie se haya inscrito; después, perderla obliga a
    reinscribir a todos.

## 6. 3B-6 · Inscripción voluntaria de Rafa (E3 y E4), con `off`

1. Rafa entra con su cuenta de plataforma → Mi cuenta → Verificación en dos pasos → Activar.
2. **E3:**
   - el código de 8 dígitos llega en menos de 2 minutos;
   - la app de autenticación da el primer código;
   - se muestran los 10 códigos de recuperación y se guardan en el gestor;
   - llega el correo de aviso de activación.
3. **E4:**
   - cierre de sesión;
   - nueva entrada con la contraseña y el código de la app;
   - una entrada con un código de recuperación (queda uno menos);
   - generar códigos nuevos.
4. **Consulta de solo lectura**, como la 9.4: `user_mfa` = 1 (activo) y `mfa_challenges` sin filas vigentes.
5. **Salida:** desactivar desde la pantalla con un código de la app; con `off` está permitido. Si no puede entrar, el
   SQL 2 de la guía desde la pestaña Data de Railway, con la identidad confirmada.

Al terminar, ETNARA queda en: segundo factor disponible y voluntario, una sola cuenta inscrita y nadie obligado. **La
puerta a 3C queda abierta, sin cruzarla.**

## 7. Orden definitivo, autorizaciones y dependencias (GPT, 14-dic)

**Orden de ejecución obligatorio:** 3B-0 ✅ → **3B-4** → 3B-1 → 3B-3 → 3B-5 → 3B-2 → 3B-6.

| Etapa | Qué es | Requiere, antes de empezar |
|---|---|---|
| 3B-0 | Respaldos (D-10) | **Cerrado** (con D10-INC-1) |
| 3B-4 | Respaldo de volumen (§5) | Autorización y coste (≈ $0,02–0,17 al mes) |
| 3B-1 | R-07 + IC-1 + IC-3 (backend) + caducidades → revisión → D-11 | 3B-4 verificado |
| 3B-3 | E1a, E1b, E1c y E2 con el backend nuevo | 3B-1 desplegado y verificado |
| 3B-5 | `MFA_ENCRYPTION_KEY` (+ lista de IC-3) | 3B-1 y 3B-3 superados; 3B-4 vigente |
| 3B-2 | Pantalla (frontend), restringida por IC-3 | 3B-5: la pantalla debe ver `available: true` |
| 3B-6 | Inscripción voluntaria de Rafa (E3 y E4) | 3B-2, 3B-3 y 3B-5 |

Las siete autorizaciones son **independientes**: aprobar una no implica las demás. La **ejecución** sí sigue el orden
de la tabla. Después, por separado, 3C: `MFA_ENFORCEMENT=on`, con aviso a las 9 cuentas de K4 y K4b. **B-004 sigue
abierto hasta 3C, y REC-PASO2-1 hasta validar el proceso completo de recuperación.**

### 7.1 IC-3: inscripción limitada a la cuenta de Rafa durante 3B

- **Backend:** nueva variable `MFA_PILOT_USER_IDS` (lista de ids). Vacía o ausente → nadie puede **iniciar** una
  inscripción voluntaria (`403 MFA_ENROLLMENT_NOT_OPEN`), aunque haya clave: falla cerrada. Se comprueba en
  `/me/mfa/enroll/start` y `/confirm`. No afecta a la verificación, la desactivación ni el cambio de aplicación de
  cuentas ya inscritas. Con `MFA_ENFORCEMENT=off`, la inscripción forzada al iniciar sesión no se produce.
- **Frontend:** `GET /me/mfa` añade `enrollmentOpen`. La pantalla solo ofrece «Activar» si es `true`; para el resto,
  incluidas agencias, cuidadores y familiares, no aparece la entrada.
- **Valor:** el id de la cuenta de Rafa, que se define en 3B-5 junto con la clave, en un solo redespliegue. No es un
  secreto, pero no se escribe en el repositorio ni en los registros.
- **Pruebas:**
  - M45: un usuario fuera de la lista recibe `403` y la base no cambia.
  - M46: un usuario de la lista se inscribe.
  - M47: con la lista vacía, nadie puede inscribirse.
  - M48: `enrollmentOpen` refleja la lista.

### 7.2 Observaciones adicionales de DUET incorporadas

| Observación | Dónde se resuelve | Requisito |
|---|---|---|
| Caducidades alineadas | 3B-1 | §2.2 quinquies (M43–M44) |
| Dependencias obligatorias entre etapas | — | Tabla de §7 |
| Regresión de los correos afectados | 3B-1 | Pruebas existentes de restablecimiento de contraseña, invitaciones y avisos de MFA en verde, más tiempo límite e idempotencia por tipo |
| Revocación de sesiones al recuperar la contraseña | 3B-3 (E1b) | Tras restablecerla, las sesiones anteriores devuelven `401`; se comprueba con una sesión abierta en otro dispositivo |
| Entrega en Gmail, Outlook y dominio corporativo | 3B-3 (E1a) | Un envío real a cada tipo de buzón que tengan las 9 cuentas de K4. Se registra recibido, bandeja y tiempo, sin direcciones |
| Recuperar la contraseña no elimina MFA | 3B-6 (E4) | Después de restablecerla, `GET /me/mfa` sigue `enabled: true` y el inicio de sesión pide el código |
| Rol de la consola Data de Railway | Antes de 3B-6 | Una consulta `SELECT current_user, rolsuper, rolbypassrls` revisada; se anota el resultado |
| Recuperación administrativa | 3B-6 | Procedimiento de docs/security/mfa-b004-second-factor.md validado en papel con la cuenta de Rafa. Sin ejecutar nada en producción salvo autorización |
| Custodia separada de los códigos de recuperación | 3B-6 | Los 10 códigos se guardan fuera del teléfono que tiene la aplicación (en el gestor de contraseñas, en otra entrada distinta de la clave) |
| Reversión segura antes de retirar la clave | 3B-5 | Solo se retira la clave si `user_mfa` tiene 0 filas con `enabled_at` (consulta revisada). Si hay alguna, primero se desactiva cada una |
| Commit esperado antes de cada despliegue | 3B-1 y 3B-2 | El merge va fijado al sha aprobado; Railway o Pages deben mostrar ese mismo sha antes de verificar |

## 8. Dictamen de los auditores

- **GPT:** favorable con condiciones (14-dic). Las condiciones 1 a 5 se resuelven en §1.1, §1.2, §2.2–2.3, §4 y §7.
- **GPT sobre este paquete ajustado** (14-dic, 19:55 AST): favorable con condiciones. Resueltas en §1.2–1.4 (alternativa
  conservadora), §2.2 bis (ambigüedad, duplicados e interrupciones) y §4 (REC-PASO2-1 abierto).
- **Auditor B (DUET):** conformidad final del paso 3A **emitida** (PASO-3A-EVIDENCIA §8.6).
- **DUET:** revisión independiente **terminada** (INFORME-PASO-3B-REVISION-CONSOLIDADO, PASO-3B-REVISION-A y
  PASO-3B-REVISION-B). No queda pendiente ninguna otra auditoría documental.
- **GPT (14-dic, 20:14 y 20:17 AST):** FAVORABLE CON CONDICIONES.
  - **IC-1:** obligatorio (§2.2 ter).
  - **IC-2:** borrados y verificación (§1.6–1.7).
  - **IC-3:** §7.1.
  - **Observaciones adicionales:** §7.2.
  - **Orden de ejecución:** §7.
  - **Diseño de IC-1:** favorable, condicionado a mantener la seguridad, el uso único y la coherencia; las pruebas
    van antes de pedir la fusión.
  - **Resend:** §2.2 quater.
  - **Caducidades:** §2.2 quinquies.
  - **D10-INC-1:** aceptado.
  - **INV-PGDUMP-1:** registrar sin tocar.
