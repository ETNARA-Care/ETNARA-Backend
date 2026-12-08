# ETNARA Care — Respaldo, recuperación y roll-forward (producción)

Estado: preparado el 23-oct-2026; actualizado el 6-dic-2026. El 6-dic-2026 se ejecutaron en producción, con autorización expresa del propietario, un simulacro de recuperación PITR, un respaldo lógico cifrado con restauración verificada y el despliegue de la migración 190 (evidencia en §8). Cada paso que toca producción sigue requiriendo autorización expresa del propietario.

## 1. Inventario de producción (solo lectura, verificado el 23-oct-2026)

| Pieza | Dónde | Cómo se despliega |
|---|---|---|
| API | Railway `hopeful-education` → servicio `etnara-care-backend-staging` | Push a `main` de ETNARA-Backend. `preDeploy`: `npm run bootstrap:staging` (aplica las migraciones pendientes) |
| Base de datos | Railway `hopeful-education` → `etnara-care-staging-db` (PostgreSQL 18; volumen `3cbca1a3-f78f-4226-bb73-e77e40ae2de2` de 5 GB desde el 25-oct-2026) | **Sin endpoint público** (sin proxy TCP): solo es accesible desde la red privada del proyecto |
| PITR | pgBackRest de Railway, bucket `Postgres-PITR` | Completo semanal, diferencial diario, unas 4 semanas de retención. Activo |
| Respaldos de volumen | 11 manuales (23–28-oct-2026); límite de Railway: 10 por volumen | Sin programación automática |
| Respaldos lógicos cifrados | Bucket `etnara-prod-backups`, prefijo `pg_dump/` | Bajo demanda con `ops/backup/pgdump_cifrado.sh` (§8.2) |
| Web | GitHub Pages, desde `main` de ETNARAMVP (`deploy.yml`) | Push a `main` |
| Migración actual | `190_caregiver_professional_profile_identity.sql` (6-dic-2026) | — |

Cómo se aplican las migraciones: `scripts/lib/runMigrations.ts` aplica cada archivo **en su propia transacción**, bajo un advisory lock. Si un archivo falla, ese archivo se revierte completo, `preDeploy` falla, Railway aborta el despliegue y la versión anterior sigue sirviendo. No quedan migraciones a medias.

## 2. Antes de cualquier despliegue a producción

> **Desde el 8-dic-2026 los respaldos previos a cada migración siguen el protocolo proporcional al riesgo de §9.** Los pasos 2–4 de esta sección corresponden al **nivel alto**.

1. **Ventana y aviso.** Elegir un horario de poco uso y avisar a las agencias. Nadie hace cambios manuales en Railway durante la ventana.
2. **Respaldo A: snapshot del volumen.** En Railway, servicio de la base → *Backups* → crear un respaldo manual y anotar fecha y hora. Antes de contar con esta opción, confirmar que el plan la incluye.
3. **Respaldo B: volcado lógico.** Es el que se puede verificar.
   - Como la base no tiene endpoint público, se hace con un servicio temporal dentro de `hopeful-education`. Ese servicio usa la imagen `postgres:18`, sin dominio ni variables extra. Corre `pg_dump --format=custom` con `PGOPTIONS='-c default_transaction_read_only=on'` y sube el archivo cifrado a un almacenamiento acordado con el propietario. El volcado nunca va al repositorio ni a un chat.
   - Crear ese servicio es un cambio de infraestructura en producción y **requiere autorización**. Al terminar, se elimina.
4. **Verificar el respaldo B y ensayar las migraciones en una sola corrida.** Se usa `scripts/rehearsal/rehearseMigrations.ts` (§4) desde el servicio temporal, con un destino aislado. Si el ensayo da PASS, quedan probadas dos cosas: el volcado se puede restaurar y las migraciones pendientes aplican sobre los datos reales.
5. **Plan de vuelta atrás escrito.** Anotar el ID del despliegue actual del backend (Railway → Deployments) y el commit actual de `main` en ambos repositorios.

## 3. Despliegue

Orden recomendado. Cada liberación va separada y se autoriza por separado:

1. **Hotfix de seguridad 088** (PR #203): migración 088 más 4 archivos de código. Es independiente de SmartMatch.
2. **SmartMatch y Gates 6/7** (PR #198 y #216), más adelante, con las funciones piloto apagadas para todas las agencias, salvo la agencia piloto.

En cada despliegue:
- Fusionar el PR a `main`. Railway construye y `preDeploy` aplica las migraciones.
- Seguimiento durante 30 minutos:
  - estado del despliegue y `GET /health`;
  - logs con `error`/`FAILED`;
  - tasa de HTTP 5xx;
  - consultas de solo lectura: `SELECT max(filename) FROM schema_migrations`, y el conteo de políticas en las tablas tocadas.
- Prueba manual con cuentas sintéticas, si existen en producción, o con la cuenta de ETNARA central: iniciar sesión, «Turnos», y comenzar y finalizar un turno de prueba.

## 4. Ensayo de migraciones con copia aislada

Herramienta: `scripts/rehearsal/rehearseMigrations.ts`.

Barreras, probadas una por una; las 9 rechazan la ejecución:

| # | Barrera | Resultado al probarla |
|---|---|---|
| 1 | Exige `REHEARSAL_CONFIRM=TARGET-IS-DISPOSABLE` | rechazado |
| 2 | El destino no puede ser la misma base que el origen | rechazado |
| 3 | El destino debe estar **vacío** (una base nueva en cada corrida) | rechazado |
| 4 | Una copia de ensayo ya usada no se reutiliza | rechazado |
| 5 | Lista de hosts de producción prohibidos como destino (`PRODUCTION_DB_HOSTS`) | rechazado |
| 6 | Host interno de producción incorporado (`etnara-care-staging-db.railway.internal`) | rechazado |
| 7 | El destino no puede estar en el mismo clúster PostgreSQL que el origen (`system_identifier`) | rechazado |
| 8 | El origen no puede ser una copia de ensayo (tabla marcador) | rechazado |
| 9 | No corre con `NODE_ENV=production` | rechazado |

Además:
- La sesión con el origen es de **solo lectura**: se verifica con `SHOW transaction_read_only`, y `pg_dump` corre con `default_transaction_read_only=on`.
- El volcado se borra al terminar.
- El informe JSON contiene solo conteos, nombres de tablas y restricciones, y tiempos. Nunca filas.

Qué comprueba el ensayo:
- migraciones aplicadas y tiempo aproximado de cada una;
- conteos de filas antes y después (no debe perderse ninguna);
- tablas nuevas;
- políticas RLS;
- tablas sin RLS;
- que los datos existentes cumplen todas las restricciones `NOT VALID` (se validan y se revierte).

Prueba local, con una base sustituta de producción en 087 y datos sintéticos de demostración:
- **PASS**: 21 migraciones (088–109) en 0,26 s;
- 0 filas perdidas;
- 5 restricciones `NOT VALID` cumplidas;
- 6 tablas de catálogo sin RLS, igual que hoy;
- **origen sin cambios**: mismos conteos, sigue en 087.

Ejecución contra producción (requiere autorización):
```
# dentro de un servicio temporal en hopeful-education (red privada), imagen con Node 20 + postgresql-client-18
REHEARSAL_SOURCE_URL=<URL de un rol de solo lectura en producción> \
REHEARSAL_TARGET_URL=<base PG18 vacía en un proyecto Railway aislado> \
REHEARSAL_CONFIRM=TARGET-IS-DISPOSABLE \
PRODUCTION_DB_HOSTS=etnara-care-staging-db.railway.internal \
npx tsx scripts/rehearsal/rehearseMigrations.ts
```
Al terminar se elimina la base de destino. Contiene datos reales, así que vive solo el tiempo del ensayo, en un proyecto aislado y sin dominio público.

## 5. Recuperación: árbol de decisión

| Síntoma | Acción | Riesgo |
|---|---|---|
| `preDeploy` falla (una migración falla) | Nada que revertir: el archivo se revirtió y Railway mantiene la versión anterior. Corregir con roll-forward (§6) | Bajo |
| Error de la aplicación con el esquema correcto | **Revertir el código**: Railway → Deployments → *Redeploy* del despliegue anterior, o revertir el commit en `main`. Para el hotfix 088 está **probado**: la UI de producción contra el código de `main` sobre una base con 088 da 5/5 | Bajo |
| 088 bloquea un flujo legítimo que no se detectó | 1) Revertir el código (no basta, porque el bloqueo está en la base). 2) Aplicar el roll-forward con la corrección. 3) Solo como último recurso, `ops/088_production_security_hotfix.rollback.sql` (probado: deja políticas, permisos y triggers **idénticos** a 087) | Reabre las vulnerabilidades |
| SmartMatch (090–109) en producción y algo falla | **Roll-forward**. Revertir el código a `main` antiguo rompe el guardado de direcciones (Fase 12.1). Las funciones nuevas se pueden **apagar por agencia** (108) sin desplegar | Medio |
| Pérdida o corrupción de datos | Restaurar el volcado B en un **servicio de base nuevo**, verificarlo con conteos y cambiar `DATABASE_URL` del backend. Alternativa: restaurar el snapshot A del volumen. Así no se sobrescribe la base original, que se conserva para el análisis | Ventana de datos perdidos = tiempo desde el respaldo |

Objetivos, estimados sobre una base de menos de 500 MB:
- RPO = momento del respaldo previo al despliegue;
- RTO ≈ 15–30 minutos (restaurar, verificar y cambiar la URL).

## 6. Roll-forward (forma preferida de corregir)

1. Rama desde `main`, con la corrección mínima y una **migración nueva**. Nunca se edita una migración ya aplicada.
2. CI completo: réplica local `ci_pg.sh` más el verificador específico.
3. Ensayo (§4) sobre una copia del estado actual.
4. Expediente al propietario: archivos, migraciones, servicios, riesgos, pruebas y recuperación.
5. Autorización, despliegue y seguimiento (§3).

## 7. Servicios `etnara-reset-once` (1–4) en `hopeful-education`

Revisados en solo lectura el 23-oct-2026:
- Cada uno es una **Railway Function** (bun) de una sola línea: `POST /auth/password-reset/request` para `etnaracare@gmail.com` contra la API de producción.
- Sin cron, sin variables, sin dominios, sin volúmenes.
- Se ejecutaron el 04-oct-2026 (`RESET_REQUEST 200`) y no han vuelto a correr.

Riesgo de mantenerlos: un *Redeploy* o un reinicio de la plataforma envía otro correo de restablecimiento a la cuenta de ETNARA central. No exponen secretos y nada depende de ellos.

**Recomendación**: retirarlos. Ninguna otra pieza los referencia. Antes de eliminarlos se puede guardar su código, ya transcrito en este documento. Hasta tener autorización, no se tocan.

## 8. Evidencia de ejecución en producción (6-dic-2026)

Todo lo de esta sección se ejecutó con autorización expresa del propietario, paso por paso. Ningún dato real, credencial ni frase de paso quedó en el repositorio, en chats ni en logs.

### 8.1 Simulacro de recuperación PITR

- **Qué se hizo:** restauración a un punto en el tiempo hacia un volumen nuevo y aislado (`ef0378a0-2d5e-4239-9ad6-9d897d98c3e8`), sin tocar la base de producción. Punto restaurado: el último cambio archivado (06:10:04 UTC), con el conjunto completo `20261204-204846F` más el diferencial `20261206-060957D`.
- **RTO medido:** 3 min 29 s hasta tener la base lista.
- **Paridad con producción:** 185 migraciones (última 186), 175 tablas, 168 con RLS (45 forzadas), 513 políticas, 450 funciones (318 `SECURITY DEFINER`), 2.403 restricciones, 432 índices, 3.172 filas; **cero diferencias** de conteo.
- **Integridad:** `data_checksums` activo; `amcheck` sobre 556 índices btree y 175 tablas, 0 errores.
- **Rol:** `app_runtime` sin superusuario ni `BYPASSRLS`; ningún privilegio faltante.
- **Costo:** menos de $0,10. Al terminar se eliminó el volumen del simulacro (y el volumen huérfano `99cd2cbf-a244-44c1-9610-7430be831717`, resto de una restauración cancelada el 25-oct).
- **Hallazgo:** el respaldo manual de volumen no se pudo crear porque el plan permite 10 por volumen y ya hay 11. Borrar respaldos exige 2FA en el panel de Railway. Por eso el respaldo previo al despliegue fue el lógico cifrado (§8.2).

### 8.2 Respaldo lógico cifrado (`ops/backup/pgdump_cifrado.sh`)

Script auditado, SHA-256 `fe2ebf54b7204cb6ded5f9c194c085183e320644bbfa8e6ca9cb35267a8584a5`. El comando de arranque del servicio temporal verifica ese hash antes de ejecutarlo y se detiene si no coincide.

**Cómo funciona:**
1. Servicio temporal `postgres:18` en `hopeful-education`, sin dominio, política de reinicio NEVER, límite de 20 min (`timeout 1200`), 2 vCPU / 2 GB.
2. Variables por referencia, sin copiar valores: `SOURCE_DATABASE_URL=${{etnara-care-staging-db.DATABASE_URL}}`, `S3_*=${{etnara-prod-backups.*}}` y `BACKUP_GPG_PASSPHRASE` como **variable sellada** (la genera y guarda el propietario en su llavero; nadie más la puede leer).
3. Sesión de solo lectura (`default_transaction_read_only=on`). Una transacción `REPEATABLE READ` exporta un snapshot; la huella de referencia y `pg_dump --snapshot` salen de ese mismo snapshot.
4. `pg_dump --format=custom` (esquema, datos, funciones, RLS, permisos, `schema_migrations`) y `pg_dumpall --globals-only --no-role-passwords` (roles sin contraseñas).
5. Cifrado OpenPGP simétrico AES-256 (S2K SHA-512, 65 011 712 iteraciones); los archivos sin cifrar se borran con `shred` en cuanto se cifran.
6. Subida a un prefijo nuevo de `etnara-prod-backups` (nunca sobrescribe ni borra), descarga de vuelta y verificación de SHA-256 cifrado y sin cifrar.
7. Restauración en un PostgreSQL efímero **sin red** (solo socket local) y comparación contra la huella: conteo y hash de cada tabla, migraciones, columnas, restricciones, índices, políticas, funciones, triggers, permisos de tabla/columna/esquema, roles y atributos de `app_runtime`. Normaliza solo lo que PostgreSQL reescribe al restaurar (paréntesis y conversiones redundantes en expresiones, ACL por defecto del dueño).
8. Logs: solo pasos, conteos, hashes y PASS/FAIL; errores saneados (todo lo que va entre comillas se oculta). Limpieza garantizada también si falla.
9. Al terminar se elimina el servicio temporal.

**Ejecución del 6-dic-2026 (17:07 UTC, 37 s, PASS):** PostgreSQL 18.6, 175/175 tablas idénticas, 3.172 filas, 185 migraciones (última 186), 2.403 restricciones, 513 políticas, 318 `SECURITY DEFINER`. Costo menor de $0,01.

| Objeto en `etnara-prod-backups/pg_dump/20261206T170749Z/` | SHA-256 |
|---|---|
| `db.dump.gpg` | `a526d7fc520fbca842638b95a3b8c630d7c1af6f5538f067cc234eaf9d3193d8` |
| `globals.sql.gpg` | `1a24815dd45b70223fef8c8be23949d9a6ef1396e8d777949c489e7ebcf30e7c` |
| `db.dump` (sin cifrar) | `41b3e573f452224ae43528bcc3be6aa4eb1c59ca1fc25ff44676b652926612fb` |
| `globals.sql` (sin cifrar) | `c53a831218eb7eafab5eca99f21e12312d1eae220d0c6e9ab5af18d9f2fb56bb` |

Los mismos hashes están en `SHA256SUMS` dentro del prefijo.

**Restaurar este respaldo** (en una base nueva, nunca sobre producción):
```
gpg --decrypt globals.sql.gpg > globals.sql     # pide la frase de paso del propietario
gpg --decrypt db.dump.gpg > db.dump
sha256sum db.dump globals.sql                   # comparar con SHA256SUMS
psql -d postgres -f globals.sql                 # el aviso «role "postgres" already exists» es esperado
createdb -T template0 -E UTF8 railway
pg_restore -d railway --exit-on-error db.dump
# reasignar la contraseña de app_runtime (npm run bootstrap:staging la rota) y verificar conteos
```

**Riesgos conocidos:** si se pierde la frase de paso, el respaldo no se puede abrir; el bucket está en el mismo proveedor y región que producción; un respaldo lógico refleja un solo momento (la granularidad fina la da PITR).

### 8.3 Despliegue de la migración 190 (PR #310)

| Paso | Resultado |
|---|---|
| Auditoría previa (solo lectura) | Réplica local en el estado de producción: 190 aplica en ~1,2 s e idempotente; verificador 58/58; rollback 4/4; 953 pruebas; manifiesto de privilegios sin cambios |
| Merge | `f680b41`, 18:56 UTC, aprobado y fusionado por el propietario |
| Despliegue | `9e402134-3cce-47a0-ad3e-c4bf4ff589d0`, SUCCESS. Anterior disponible para revertir: `2617dc33` |
| `preDeploy` | `OK: 190_caregiver_professional_profile_identity.sql`; 185 anteriores omitidas; advisory lock liberado |
| Arranque | `DB_RUNTIME_ROLE`: `app_runtime`, sin superusuario ni `BYPASSRLS`, 0 tablas propias, `requireRestricted:true`; 182 tablas públicas, 175 con RLS (las 7 nuevas incluidas) |
| Readiness | `DB_RUNTIME_READINESS ready:true`: 332 permisos de tabla y 185 funciones, ninguno faltante |
| Salud | `/health/db` 200 `{"status":"ok"}`; almacenamiento de fotos PASS |
| Interruptores | `CAREGIVER_PROFILE_SIGNUP` y `SHIFT_BOARD` en `false`; `GET /caregiver-signup/legal-versions` → 404 en producción |
| Regresión | Tráfico real con las mismas respuestas que antes; sin errores de aplicación (solo el aviso conocido de npm `--omit=dev`) |
| CI en `main` | `validate-backend` success (18:56 → 19:19 UTC) |

**Volver atrás si hiciera falta:** *Redeploy* de `2617dc33` (el código anterior no usa los objetos de 190) y, solo si se decide retirar el esquema, `ops/190_caregiver_professional_profile_identity.rollback.sql` (rechaza ejecutarse si hay perfiles, salvo confirmación explícita). Último recurso: PITR o el respaldo de §8.2.

### 8.5 Respaldo cifrado previo al merge del PR #313 (7-dic-2026, 11:28 UTC, PASS)

Autorizado por el propietario el 7-dic-2026 (07:24 hora de Puerto Rico), con un tope de gasto de $1. Mismo procedimiento
que en §8.2, con dos cambios: el servicio temporal se crea **vacío**, sin imagen, para que no pueda ejecutarse hasta que
la frase de paso esté sellada; y se añade una verificación de solo lectura de los respaldos existentes
(`ops/backup/verificar_respaldos_previos.sh`, SHA-256 `f20456e2e4de0994ea3832d044a9423f623255486177fe9a9d416de464e92b0b`)
antes y después del respaldo nuevo. Esa verificación descarga cada `.gpg` y compara su SHA-256 con el `SHA256SUMS` del
prefijo; no descifra, no escribe y no borra en el bucket.

Pasos:
1. Servicio vacío `etnara-tmp-pgdump-respaldo` (sin dominio, reinicio NEVER, 2 vCPU / 2 GB), configurado con las
   variables por referencia y los dos scripts comprimidos en base64. El comando de arranque comprueba ambos SHA-256
   y se detiene si no coinciden.
2. El propietario selló `BACKUP_GPG_PASSPHRASE` en el panel. El cambio se aplicó con su aprobación; el servicio,
   todavía sin imagen, no se ejecutó. El backend no se redesplegó.
3. Se conectó la imagen `postgres:18` (despliegue `859c5b83`). La ejecución completa duró 57 s.

| Paso | Resultado |
|---|---|
| Hashes de los scripts | verificados (`fe2ebf54…84a5` y `f20456e2…b0b`) |
| Respaldos previos, antes | PASS, 2 intactos: `pg_dump/20261206T170749Z/` y `pg_dump/20261207T003041Z/` |
| Fuente | PostgreSQL 18 (180006), sesión de solo lectura; snapshot REPEATABLE READ |
| Huella | 188 tablas (181 con RLS, 58 forzadas), 187 migraciones (**última 191**), 2.567 restricciones, 460 índices, 521 políticas, 445 funciones (346 `SECURITY DEFINER`), 186 triggers, 345 permisos de columna; `app_runtime` sin superusuario ni `BYPASSRLS` |
| Cifrado, subida y descarga | OK; SHA-256 cifrados y sin cifrar coinciden |
| Restauración aislada | `pg_restore` sin errores; **PASS**: esquema, permisos, roles y 188/188 tablas idénticas, 3.182 filas |
| Respaldos previos, después | PASS, 3 intactos (los 2 anteriores con los mismos hashes, más el nuevo) |
| Limpieza | archivos temporales borrados con `shred`; la máquina se detuvo al terminar |
| Costo | menos de $0,01 (57 s con 2 vCPU / 2 GB) |

| Objeto en `etnara-prod-backups/pg_dump/20261207T112909Z/` | SHA-256 |
|---|---|
| `db.dump.gpg` | `61fd93c3b5d8a05f2d27e5bff1d53a404e885c887c4f89f1ce3202853bd6bcd5` |
| `globals.sql.gpg` | `5931458b44a67273098efc6e86cf412e6ae926a7c847b4ec56a194e93d56702e` |
| `db.dump` (sin cifrar) | `0064b3d69ff72c1020ba1be0d376b5c88e2d70b04502f4310020799d630370c7` |
| `globals.sql` (sin cifrar) | `1dc29907498c7d60b82ec917c8b0b4121bf64799490ac22c3765dbb3bbe845f1` |

Respaldos lógicos cifrados intactos a esta fecha (SHA-256 del `.gpg`):
- `pg_dump/20261206T170749Z/db.dump.gpg`: `a526d7fc…3193d8` (§8.2)
- `pg_dump/20261207T003041Z/db.dump.gpg`: `80371177…ff542c22` (previo al despliegue de la 191)
- `pg_dump/20261207T112909Z/db.dump.gpg`: `61fd93c3…bd6bcd5` (este)

Además: PITR activo y los 11 respaldos de volumen intactos (comprobado el 7-dic-2026).

**Limpieza:** el servicio temporal `etnara-tmp-pgdump-respaldo` (`800fd57f`) se eliminó el 7-dic-2026 (08:27 hora de
Puerto Rico) con aprobación del propietario, junto con su variable sellada y sus referencias. No quedan servicios ni
volúmenes temporales, variables compartidas ni cambios pendientes.

### 8.6 Despliegue de la migración 192 (PR #313)

| Paso | Resultado |
|---|---|
| Merge | `f7a5fe2` (cabeza `c92f118`), 12:43 UTC, aprobado y fusionado por el propietario |
| Despliegue | `2ff3d368-5958-4d6a-96f8-67d8adcba3d8`, SUCCESS. Anterior disponible para revertir: `1ccabc11` |
| `preDeploy` | `OK: 192_caregiver_wallet_sharing_consent.sql`; 190 y 191 omitidas por estar registradas; advisory lock liberado. Al aplicarse, la comprobación final de la 192 confirmó que ningún interruptor estaba encendido, que WALLET_SHARING seguía sin aprobación legal y que Ley 300 y antecedentes seguían apagados |
| Arranque | `DB_RUNTIME_ROLE`: `app_runtime`, sin superusuario ni `BYPASSRLS`, 0 tablas propias, `requireRestricted:true`; 190 tablas públicas, 183 con RLS (incluidas las 2 nuevas) |
| Readiness | `ready:true`: 336 permisos de tabla y 213 funciones, ninguno faltante |
| Salud | `/health/db` 200 `{"status":"ok"}`; almacenamiento de fotos PASS |
| Interruptores | todos apagados; `GET /caregiver-signup/legal-versions` → 404; `GET /me/wallet/grants` sin sesión → 401 |
| Tráfico | 0 respuestas 5xx; los 4xx son una sesión caducada que consulta cada minuto, con el mismo patrón que antes del despliegue |
| Base | 3/500 conexiones, CPU ~0,01 vCPU, 0 bloqueos, 0 deadlocks; PITR activo; 11 respaldos de volumen intactos |

**Volver atrás si hiciera falta:** *Redeploy* de `1ccabc11` (el código anterior no usa los objetos de la 192) y, solo
si se decide retirar el esquema, `ops/192_caregiver_wallet_sharing_consent.rollback.sql` (se niega si hay concesiones,
autorizaciones o eventos, salvo confirmación expresa). Último recurso: PITR o el respaldo `pg_dump/20261207T112909Z/`.

### 8.7 Respaldo cifrado previo al merge del PR #315 (7-dic-2026, 17:49 UTC, PASS)

Autorizado por el propietario el 7-dic-2026 (13:28 hora de Puerto Rico). Mismo procedimiento que §8.5: servicio vacío
`etnara-tmp-pgdump-respaldo` (`27deb519`, sin dominio, reinicio NEVER, 2 vCPU / 2 GB), variables por referencia y los
dos scripts comprimidos en base64 con verificación de su SHA-256 en el arranque. El propietario volvió a sellar
`BACKUP_GPG_PASSPHRASE` (la variable anterior se había eliminado con el servicio de §8.5); el cambio se aplicó con su
aprobación sin imagen, sin ejecutar nada y sin redesplegar el backend. Después se conectó `postgres:18` (despliegue
`e8877b66`). Ejecución completa: 62 s.

| Paso | Resultado |
|---|---|
| Hashes de los scripts | verificados (`fe2ebf54…84a5` y `f20456e2…b0b`) |
| Respaldos previos, antes | PASS, 3 intactos (`20261206T170749Z`, `20261207T003041Z`, `20261207T112909Z`) |
| Fuente | PostgreSQL 18 (180006), sesión de solo lectura; snapshot REPEATABLE READ; pg_dump 18.7 |
| Huella | 190 tablas (183 con RLS, 60 forzadas), 188 migraciones (**última 192**), 2.597 restricciones, 468 índices, 524 políticas, 468 funciones (369 `SECURITY DEFINER`), 191 triggers, 353 permisos de columna; `app_runtime` sin superusuario ni `BYPASSRLS` |
| Cifrado, subida y descarga | OK; SHA-256 cifrados y sin cifrar coinciden |
| Restauración aislada | `pg_restore` sin errores; **PASS**: esquema, permisos, roles y 190/190 tablas idénticas, 3.184 filas |
| Respaldos previos, después | PASS, 4 intactos (los 3 anteriores con los mismos hashes, más el nuevo) |
| Limpieza | temporales borrados con `shred`; máquina detenida; servicio eliminado con aprobación del propietario |
| Costo | menos de $0,01 |

| Objeto en `etnara-prod-backups/pg_dump/20261207T174906Z/` | SHA-256 |
|---|---|
| `db.dump.gpg` | `36a4f7365ade01f7957fcd57b3d0834165fb73e53bd68656ed76f23169853b13` |
| `globals.sql.gpg` | `3088b9abbe92f63932d00e70e9ac75837d1c9b15b295862838343b7ca821c233` |
| `db.dump` (sin cifrar) | `efb9098e7510e2a238ce292a02f4de0394207ac4633d65548dedcc8773c9998a` |
| `globals.sql` (sin cifrar) | `e71313f152e77acc90bf551b236bd3123d55bce61b10e0b5e2aaef9edcbdd045` |

Respaldos lógicos cifrados intactos a esta fecha (SHA-256 del `db.dump.gpg`): `20261206T170749Z` `a526d7fc…3193d8`,
`20261207T003041Z` `80371177…ff542c22`, `20261207T112909Z` `61fd93c3…bd6bcd5`, `20261207T174906Z` `36a4f736…853b13`.
PITR activo y 11 respaldos de volumen intactos. No quedan servicios temporales, variables compartidas ni cambios
pendientes.

### 8.8 Despliegue de la migración 193 (PR #315)

| Paso | Resultado |
|---|---|
| Merge | `056e35b`, 7-dic-2026 19:20 UTC, aprobado y fusionado por el propietario |
| Despliegue | `4d49e0fd-b884-44fc-b918-746a6e120280`, SUCCESS. Anterior disponible para revertir: `0e98c1d6` |
| `preDeploy` | `OK: 193_caregiver_wallet_org_verification.sql`; 190–192 omitidas por estar registradas; advisory lock liberado. Su comprobación final (falla cerrada) confirmó al aplicarse: privilegios esperados, todos los interruptores apagados, `CARTERA_VERIFICACION` apagada en todas las organizaciones, WALLET_SHARING sin aprobación legal, Ley 300 y antecedentes apagados |
| Arranque | `DB_RUNTIME_ROLE`: `app_runtime`, sin superusuario ni `BYPASSRLS`, 0 tablas propias, `requireRestricted:true`; 192 tablas públicas, 185 con RLS (las 2 nuevas incluidas) |
| Readiness | `ready:true`: 336 permisos de tabla (sin cambios: las tablas nuevas no dan permisos directos) y 223 funciones (+10 de la 193), ninguno faltante |
| Salud | `/health/db` 200 `{"status":"ok"}`; almacenamiento de fotos PASS |
| Interruptores | todos apagados; `GET /caregiver-signup/legal-versions` → 404; rutas nuevas sin sesión → 401 (`/me/wallet/verifications`, `/organizations/:id/wallet-verifications/pending`) |
| Tráfico | 0 respuestas 5xx; los 4xx son la sesión caducada que consulta cada minuto, igual que antes |
| Base | 4/500 conexiones, CPU ~0,003 vCPU, 0 bloqueos, 0 deadlocks; PITR activo; 11 respaldos de volumen intactos |
| CI | el árbol desplegado (`056e35b`) es idéntico (`5a477d71…`) al de `9827031` («Update branch» del propietario), cuyo CI pasó entero: `validate-backend` (todos los verificadores de agencias, hogares, independientes, SmartMatch, 190–193 y reversos), `tenant-isolation` y `migration-prefix-gate`. GitHub no lanzó la ejecución por *push* en `main` para `056e35b` |
| Respaldos cifrados | verificación de solo lectura posterior al despliegue (servicio temporal `etnara-tmp-verificar-respaldos`, sin frase de paso, eliminado con aprobación del propietario): PASS, 4 intactos con los mismos SHA-256 |

**Volver atrás si hiciera falta:** *Redeploy* de `0e98c1d6` (el código anterior no usa los objetos de la 193) y, solo
si se decide retirar el esquema, `ops/193_caregiver_wallet_org_verification.rollback.sql` (se niega si hay
verificaciones, bases, opciones o eventos, salvo confirmación expresa). Último recurso: PITR o el respaldo
`pg_dump/20261207T174906Z/`.

### 8.9 Respaldo cifrado previo al merge del PR #317 (migración 194) (8-dic-2026, 11:16 UTC, PASS)

Autorizado por el propietario el 7-dic-2026 (21:11 hora de Puerto Rico). Mismo procedimiento que §8.5 y §8.7: servicio vacío
`etnara-tmp-pgdump-respaldo` (`e37ecffc`, sin dominio, reinicio NEVER, 2 vCPU / 2 GB), variables por referencia y los dos
scripts comprimidos en base64 con verificación de su SHA-256 al arrancar. El propietario selló `BACKUP_GPG_PASSPHRASE` y
aplicó el cambio (8-dic-2026, 07:15); después se conectó `postgres:18` (despliegue `5211fc4a`). Duración: 81 s.

| Paso | Resultado |
|---|---|
| Hashes de los scripts | verificados (`fe2ebf54…84a5` y `f20456e2…b0b`) |
| Respaldos previos, antes | PASS, 4 intactos con los mismos SHA-256 |
| Fuente | PostgreSQL 18 (180006), sesión de solo lectura; snapshot REPEATABLE READ; pg_dump 18.7 |
| Huella | 192 tablas (185 con RLS, 62 forzadas), 189 migraciones (**última 193**), 1.941 columnas, 2.639 restricciones, 474 índices, 526 políticas, 486 funciones (387 `SECURITY DEFINER`), 195 triggers, 353 permisos de columna; `app_runtime` sin superusuario ni `BYPASSRLS` |
| Cifrado, subida y descarga | OK; SHA-256 cifrados y sin cifrar coinciden |
| Restauración aislada | `pg_restore` sin errores; **PASS**: esquema, permisos, roles y 192/192 tablas idénticas, 3.183 filas |
| Respaldos previos, después | PASS, 5 intactos (los 4 anteriores con los mismos hashes, más el nuevo) |
| Limpieza | temporales borrados; la máquina se detuvo al terminar |

| Objeto en `etnara-prod-backups/pg_dump/20261208T111628Z/` | SHA-256 |
|---|---|
| `db.dump.gpg` | `cd15c3219e5c652d8f0a5c3a8086a5dfa589260ed95fb67c1f91f3f2596d0ab6` |
| `globals.sql.gpg` | `eec7734361510d5b9f23c171b8c75987b69143324abc019c3e5c2519c325a9b3` |
| `db.dump` (sin cifrar) | `6b356716fc469742757abd6b5c88a816a9e9b6b9e1640c12a1f8730e58247253` |
| `globals.sql` (sin cifrar) | `7c6304cdeb1a36453a7f064d7e465fb5d33c65aac08617315ff2a9901579c308` |

Respaldos lógicos cifrados intactos (SHA-256 del `db.dump.gpg`): `20261206T170749Z` `a526d7fc…3193d8`,
`20261207T003041Z` `80371177…ff542c22`, `20261207T112909Z` `61fd93c3…bd6bcd5`, `20261207T174906Z` `36a4f736…853b13`,
`20261208T111628Z` `cd15c321…f2596d0ab6` (este).

**Limpieza pendiente:** eliminar el servicio temporal `etnara-tmp-pgdump-respaldo` con aprobación del propietario.

### 8.10 Despliegue de la migración 194 (PR #317)

| Paso | Resultado |
|---|---|
| Merge | `d90e33f`, 8-dic-2026 14:15 UTC, aprobado y fusionado por el propietario. Árbol `27946b98…` idéntico al de `b95a5cd`, cuyo CI pasó entero (`validate-backend`, `tenant-isolation`, `migration-prefix-gate`) |
| Despliegue | `c0a213bb-440c-4677-a9e5-e16689d813fb`, SUCCESS. Anterior disponible para revertir: `ce623b8e` |
| `preDeploy` | `OK: 194_caregiver_profile_existing_preferences.sql`; 001–193 omitidas por estar registradas; advisory lock liberado. Su comprobación final (falla cerrada) confirmó al aplicarse: todos los interruptores apagados (incluido el nuevo `CAREGIVER_PROFILE_EXISTING`), privilegios esperados y ninguna función salvo la exportación lee las preferencias nuevas |
| Arranque | `DB_RUNTIME_ROLE`: `app_runtime`, sin superusuario ni `BYPASSRLS`, 0 tablas propias, `requireRestricted:true`; 192 tablas públicas, 185 con RLS (sin tablas nuevas: la 194 solo añade columnas) |
| Readiness | `ready:true`: 336 permisos de tabla y 226 funciones (+3 de la 194), ninguno faltante |
| Salud | `/health` y `/health/db` 200 `{"status":"ok"}`; almacenamiento de fotos PASS |
| Interruptores | todos apagados; `GET /caregiver-signup/legal-versions` → 404; rutas nuevas sin sesión → 401 (`/me/professional-profile/status`, `/me/professional-profile/export`); `CAREGIVER_SIGNUP_PURGE_JOB` sin definir (por defecto `off`) |
| Tráfico (2 h) | 0 respuestas 5xx de 963; los 4xx son la sesión caducada que consulta periódicamente, igual que antes; p95 máximo 26 ms; CPU ~0,002 vCPU, memoria ~0,23 GB |
| Base | 2/500 conexiones, 0 bloqueos, 0 deadlocks, caché 100 %, disco 21 %; PITR activo; 11 respaldos de volumen intactos; nada pendiente en Railway |
| Respaldos cifrados | verificación de solo lectura posterior al despliegue (servicio temporal `etnara-tmp-verificar-respaldos`, sin frase de paso): PASS, 5 intactos con los mismos SHA-256 |

**Volver atrás si hiciera falta:** *Redeploy* de `ce623b8e` (el código anterior no usa los objetos de la 194) y, solo si se
decide retirar el esquema, `ops/194_caregiver_profile_existing_preferences.rollback.sql` (se niega si hay perfiles
EXISTING_ACCOUNT o preferencias nuevas, salvo confirmación expresa). Último recurso: PITR o el respaldo
`pg_dump/20261208T111628Z/`.

### 8.11 Restauración de prueba PITR previa al merge del PR #319 (8-dic-2026, PASS)

Autorizada por el propietario (presupuesto máximo $1; servicio aislado, temporal, sin dominio; producción sin tocar).

| Paso | Resultado |
|---|---|
| Restauración | Objetivo 16:36:00 UTC → servicio `etnara-tmp-pitr-prueba` (`29401d7d…`), volumen `053fb96a-27e4-4015-835b-a02797aa5b91`, sin dominio. Recuperó hasta la última transacción archivada, **15:23:45 UTC** (arranque del backend tras el merge del #318, despliegue `c1ab2539`); recuperación de archivo completa, «ready to accept connections» |
| Verificación | Servicio temporal de solo lectura (`etnara-tmp-pitr-verificar`) comparó restaurada vs producción: 190 migraciones (última 194), 192 tablas (185 RLS, 62 forzadas), 1.947 columnas, 2.648 restricciones, 526 políticas, 527 funciones (390 `SECURITY DEFINER`), 195 triggers, permisos de tabla y de columna, `app_runtime` sin superusuario ni `BYPASSRLS`, 5 interruptores apagados, 0 versiones legales aprobadas: **todo idéntico** (huellas md5 iguales). Datos: **192/192 tablas idénticas** en filas y contenido (sin cambios en producción después del punto restaurado) |
| Producción | `etnara-care-staging-db` sin reinicios (despliegue `d245e251` del 23-oct), volumen `3cbca1a3-f78f-4226-bb73-e77e40ae2de2` intacto, 11 respaldos de volumen sin cambios, buckets `Postgres-PITR` (solo lectura) y `etnara-prod-backups` sin tocar |
| Limpieza | Servicios temporales y volumen restaurado eliminados con aprobación del propietario (el volumen guardaba una copia de los datos y el servicio, credenciales del archivo PITR) |

### 8.12 Despliegue de la migración 195 (PR #319), riesgo bajo

| Paso | Resultado |
|---|---|
| Requisitos del nivel bajo | PITR activo; punto recuperable comprobado con la restauración de prueba de §8.11 (15:23:45 UTC, sin cambios de datos posteriores); rollback 195 probado en CI |
| Merge | `e7c64ea`, 8-dic-2026 17:00 UTC, por el propietario. Árbol `6d2e6a96…` idéntico al de `7071306`, cuyo CI pasó entero |
| Despliegue | `809690cc-90df-45c2-a481-ec1e6fef72ca`, SUCCESS. Anterior para revertir: `c1ab2539` |
| `preDeploy` | `OK: 195_caregiver_availability_21_slots.sql`, el resto omitidas; su comprobación final (falla cerrada) confirmó límites 21/20, `SECURITY DEFINER` sin EXECUTE para PUBLIC ni app_runtime, los 2 disparadores y todos los interruptores apagados |
| Arranque | `app_runtime` sin superusuario ni `BYPASSRLS`, 0 tablas propias; 192 tablas, 185 con RLS; readiness `ready:true` (336 permisos de tabla, 226 funciones, ninguno faltante); fotos PASS |
| Salud e interruptores | `/health/db` 200 `{"status":"ok"}`; `GET /caregiver-signup/legal-versions` → 404; `/me/professional-profile/status` sin sesión → 401 |
| Datos | `schema_migrations` 191 filas (+1); tamaño de la base sin cambios (27.047.615 bytes); 0 bloqueos, 0 deadlocks; la 195 no toca filas |
| Respaldos | PITR activo; 11 respaldos de volumen y 5 cifrados sin cambios; nada pendiente en Railway |

**Volver atrás si hiciera falta:** *Redeploy* de `c1ab2539` y, solo si se decide, `ops/195_caregiver_availability_21_slots.rollback.sql` (vuelve a 14; se niega si alguien tiene más de 14 franjas salvo confirmación).

### 8.4 Pendiente de esta área

- Decidir la política de respaldos automáticos de volumen (diario/semanal/mensual) tras confirmar cómo cuentan contra el límite de 10 por volumen; los dos respaldos vencidos (`5d15097e…`, `f0b8723f…`) siguen listados y solo se pueden borrar en el panel con 2FA.
- Valorar una copia de los respaldos cifrados fuera de Railway.

## 9. Protocolo de respaldos proporcional al riesgo (aprobado por el propietario el 8-dic-2026)

Objetivo: no repetir el respaldo cifrado completo cuando no aporta seguridad, sin bajar la protección de producción.
Cada paso que toca producción sigue requiriendo autorización expresa del propietario.

### 9.1 Clasificación obligatoria en cada PR

Todo PR con migración indica en su descripción **el nivel de riesgo y la justificación** (qué objetos toca, si borra o
transforma datos, si cambia RLS, permisos, autenticación o controles de aceptación, y cómo se revierte). El propietario
confirma o ajusta el nivel al aprobar el merge; prevalece su clasificación.

### 9.2 Niveles

| Nivel | Cuándo (orientativo) | Requisitos antes del merge |
|---|---|---|
| **Bajo** | Funciones, restricciones o columnas nuevas vacías; ningún dato existente se borra ni se transforma | 1) PITR activo; 2) punto de restauración efectivamente disponible, comprobado con la **verificación ligera del archivado** (9.4) justo antes del merge; anotar la hora UTC no la sustituye; 3) rollback probado en CI (esquema y filas idénticos, re-aplicación idempotente) |
| **Medio** | Cambios en RLS, permisos, autenticación o **controles de aceptación legal**; tablas nuevas con datos personales; disparadores sobre tablas con datos | Todo lo del nivel bajo **más un respaldo de volumen verificado**: creado justo antes del merge, listado como completo y con tamaño coherente con el volumen; se anotan su ID y su hora |
| **Alto** | Borrado o transformación de datos, `DROP`, cambios de tipo de columna, rellenos masivos; cambios de autenticación con impacto en cuentas existentes | **Respaldo lógico cifrado completo** (§8.2) con **restauración aislada** PASS y verificación de los respaldos cifrados anteriores (procedimiento de §8.5/§8.7) |

### 9.3 Respaldos cifrados obligatorios fuera de las migraciones

- **Mensual:** un respaldo lógico cifrado con restauración aislada cada mes, aunque no haya migraciones.
- **Antes de activar** cualquier funcionalidad que incorpore datos personales o credenciales (registro público, perfil
  de cuidadores existentes, Wallet, verificación de credenciales, Turnos Disponibles u otras): respaldo lógico cifrado
  con restauración aislada, independientemente del nivel de sus migraciones.

### 9.4 Comprobaciones de soporte

- **PITR:** pgBackRest de Railway (completo semanal, diferencial diario, unas 4 semanas).
  - **Verificación ligera del archivado (nivel bajo, aprobada el 8-dic-2026):** servicio temporal de solo lectura, sin
    dominio, de alrededor de un minuto, que consulta `pg_stat_archiver` y la posición actual del WAL: último segmento
    archivado reciente, sin fallos de archivado nuevos y posición actual cubierta por lo archivado. Imprime solo
    conteos, horas y PASS/FAIL. Se elimina al terminar.
  - **Restauración completa mensual:** restauración PITR de prueba en un servicio aislado y temporal, comparando con
    producción la huella del esquema (migraciones, tablas, RLS, columnas, restricciones, políticas, funciones,
    triggers, permisos, app_runtime, interruptores) y los datos por tabla (sin exigir que coincidan las tablas que
    cambian después del punto restaurado). Se hace junto con el respaldo cifrado mensual (9.3); el servicio, sus
    credenciales y su volumen se eliminan al terminar.
  - Última restauración completa: 8-dic-2026 (§8.11), PASS.
- **Límite de respaldos de volumen:** Railway permite un máximo de 10 por volumen para crear uno manual (deben existir
  9 o menos). La base tiene hoy 11 listados, dos de ellos vencidos (`5d15097e…`, `f0b8723f…`) que solo se pueden borrar
  en el panel con 2FA. Mientras no haya cupo, el nivel medio no se puede cumplir con un respaldo de volumen nuevo.
- **Rollback probado:** el paso `verifyMigrationRollback.ts N` del CI es requisito para cualquier nivel.

### 9.5 Pendiente (evaluación, sin contratar)

- Evaluar una copia cifrada de los respaldos lógicos **fuera de Railway** (otro proveedor u otra cuenta), con
  costo, retención, quién guarda las llaves y cómo se verifica. No se contrata infraestructura sin autorización.
