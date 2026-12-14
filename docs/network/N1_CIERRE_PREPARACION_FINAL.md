# N1 (198) · Preparación final para el despliegue

Fecha: 13/14-dic-2026 · Autorización de Rafa: 13-dic 21:53 (hora de PR), tras el veredicto de GPT «APROBADO CON CONDICIONES PREVIAS AL DESPLIEGUE».
Estado: **sin merge, sin despliegue, interruptores apagados, N2 no comenzado, ningún respaldo eliminado, producción sin cambios.**

## 1. Alcance congelado

- Commit congelado: **`84aeac17c7e09c9a5b21794ea37a6f200a719bd3`** (PR #339, rama `claude/198-network-ofertas`).
- Árbol (tree) congelado: **`4bf78834588732c9d87312606272bb6c0bd1d549`**.
- `main` actual: `000af9c4cf47e06347ca3c2dbe80e6ec60eee877`, contenido en 84aeac1 (`git merge-base --is-ancestor` verdadero; `git merge-tree --write-tree origin/main 84aeac1` = el mismo árbol).
- SHA-256: migración `af06becfe847e2ebabeffcb1cab9b28dcdca99bb810825ce8bf16a61b95be774`, rollback `641e25959d4810878835082cdcac2c6fc7d476150cd9c6910645e4b9049c932f`, verificador `783f063da591e0e055800954af4284552267eeec0a1b2bca4510439aeb3ed0f4`.
- CI de 84aeac1 en verde (run 49173379459). No se ha hecho ningún commit nuevo en el PR durante esta preparación.

## 2. Validación con datos ficticios en el orden real de producción (requisitos 2–4)

Arnés local (no versionado en el PR): `docs/operations/evidencia/n1prep/n1prep.ts`. Usa una copia del commit congelado; la única diferencia en el verificador 198 es `arnes_verificador_198.diff` (aplica main sin 198 —incluida la 211— y después la 198, y conserva la base con sus datos ficticios para el rollback). Bases desechables locales, borradas al terminar (comprobado: 0 restantes).

| Id | Comprobación | Resultado (PostgreSQL 16.15) |
|---|---|---|
| P1 | Verificador 198 completo con la 198 aplicada **después** de la 211 | 67/67 |
| P1b | Registro: 211 antes que 198 | 195 registradas; últimas 211, 198 |
| P1c | Datos ficticios de Network presentes | 31 ofertas, 31 solicitudes, 19 denuncias, 230 eventos, 5 identidades, 1 credencial compartida, 133 avisos, 1 documento legal |
| P2a | Rollback sin confirmación: se niega y no cambia nada | PASS |
| P2b | Rollback con confirmación: esquema idéntico al de main sin 198 (columnas, restricciones, índices, funciones con propietario, `SECURITY DEFINER`, `search_path` y ACL; disparadores; políticas; relaciones con propietario, ACL de todos los roles, RLS y FORCE; ACL por columna; vistas; tipos; secuencias; ACL del esquema; permisos por defecto; extensiones) | 0 diferencias |
| P2c | Datos ajenos a Network idénticos (huella de cada fila de las 193 tablas ajenas, incluidas las membresías creadas al contratar) | 193 tablas, 606 filas, 0 cambios |
| P2d | Sin tablas de Network, 198 desregistrada, 211 registrada y su función intacta | PASS |
| P2e | Reaplicar la 198 tras el rollback deja el mismo esquema | 0 diferencias |
| P3 | Web Push completo (146, 211) sobre una base con la 198 aplicada después de la 211 | 106 PASS, 0 FAIL |
| P3b | Control de mutantes de la 211 con N1 incluido | 3/3 detectados |

Notas:
- Para reaplicar la 198 (P2e) el arnés apaga `SHIFT_BOARD`, que el verificador había encendido con sus datos ficticios: la 198 se niega a aplicarse con ese interruptor encendido (salvaguarda correcta; en producción está apagado).
- Hallazgo de higiene de pruebas (Baja, no corregido por el congelamiento): el verificador 198 genera teléfonos de cuenta aleatorios `939000xxxx` (≈9 000 valores) para ~60 cuentas; una corrida falló por colisión en `users_phone_key` (probabilidad aproximada 15–20 % por corrida). No afecta al código de producción; registrar para después de N1.

### 2.1 PostgreSQL 18 — PENDIENTE (bloqueo)

Producción usa `ghcr.io/railwayapp-templates/postgres-ssl:18`. En el entorno de trabajo solo está instalado PostgreSQL 16.15 (el mismo que usa la CI, `postgres:16`). Al intentar instalar binarios de PostgreSQL 18 desde el registro de npm (`@embedded-postgres/linux-x64@18.7.0-beta.19`), el modo automático lo bloqueó. **No se ha validado en 18.** Opciones:
1. Rafa autoriza instalar PostgreSQL 18 en el entorno de trabajo aislado (paquete `@embedded-postgres/linux-x64` 18.x desde npm, o `postgresql-18` desde el repositorio oficial de PGDG si es accesible) y se repite el arnés tal cual (11 comprobaciones).
2. Validación en Railway con un servicio temporal `postgres:18` aislado, sin acceso a producción y con datos ficticios (requiere autorización expresa de recurso nuevo; costo estimado < US$0,05).

## 3. Respaldos: estado actual (solo lectura, 14-dic 01:59 UTC) y alternativa

- Base de producción `etnara-care-staging-db`, volumen de **5 GB** (1,1 GB usados). PITR activo.
- **12 respaldos de volumen**, todos intactos. Los más recientes: `123b07ad` «Antes de 211 (#347) limpieza Web Push» (13-dic 17:16 UTC, 1093 MB, de otra sesión) y `cbf3105c` «Pre-Security-Patch Backup» (13-dic 04:49 UTC, automático de Railway, **caduca el 12-ene-2027**). Después vienen `8abc02f5` (9-dic) y los nueve de octubre, incluido `70f04c86` (conservación por decisión de Rafa).
- **La referencia «cuota 10/10» está desactualizada**: después de llegar a 10 se crearon dos más (uno manual), así que el límite no es de 10 respaldos. Según la documentación de Railway, los respaldos manuales están limitados al **50 % del tamaño del volumen** (2,5 GB aquí). Suma de lo exclusivo de cada respaldo: ≈1,6 GB; uno nuevo añadiría ≈0,16 GB. Es probable que quepa, pero Railway no expone el cálculo exacto: solo se confirma al crearlo.

Alternativa propuesta (necesita autorización; no se ha creado nada):
1. **Respaldo de volumen nuevo** «Antes de 198 (#339) N1», inmediatamente antes del merge (el merge despliega automáticamente). Es la vía de vuelta rápida (restaurar el volumen). Costo: almacenamiento incremental ≈0,16 GB.
2. **Respaldo lógico cifrado y verificado** con el procedimiento ya usado del 6 al 9-dic (`ops/backup/pgdump_cifrado.sh`, §8 de `backup-recovery-rollforward.md`): servicio temporal, credenciales por referencia, volcado cifrado al bucket `etnara-prod-backups`, SHA-256 registrado; **verificación de recuperabilidad** restaurándolo en una base temporal aislada y comparando conteos por tabla y `schema_migrations`; ambos servicios temporales se eliminan al terminar. Costo estimado < US$0,05.
3. Si el respaldo de volumen fallara por límite: no borrar nada; aumentar el volumen a 10 GB (eleva el límite a 5 GB; costo de almacenamiento adicional) o desplegar con 2 + PITR, según decida Rafa.

Coordinación con la Auditoría Maestra (no la contacté directamente): se le pide confirmar por escrito (a) si necesita conservar `70f04c86` y los nueve respaldos de octubre, (b) si tiene objeción a crear el respaldo nuevo y (c) si `cbf3105c` (automático, caduca el 12-ene) debe fijarse para que no caduque.

## 4. Garantía de que el árbol desplegado es el revisado (requisito 8)

GitHub genera un SHA nuevo al fusionar; lo que se verifica es el **árbol**:
1. Antes de fusionar: `git fetch origin && git rev-parse origin/main` debe ser `000af9c…` (o cualquier commit contenido en 84aeac1). Si main avanzó: **no fusionar**; actualizar de nuevo, repetir CI, revisar el delta y recalcular el árbol.
2. Comprobar que la cabeza del PR sigue siendo `84aeac1` (`gh pr view 339 --json headRefOid`).
3. Fusionar con «Create a merge commit» o «Squash» (ambos dan el árbol de la cabeza cuando la rama ya contiene main). No usar «Rebase» (reescribe commits).
4. Después de fusionar: `git rev-parse <nuevo main>^{tree}` = **`4bf78834588732c9d87312606272bb6c0bd1d549`** y `git diff 84aeac1 <nuevo main>` vacío; SHA-256 de los tres archivos iguales a §1.
5. En Railway: el despliegue automático del backend debe mostrar el SHA del nuevo main; en el registro de arranque, `OK: 198_network_job_offers.sql` y `DB_RUNTIME_READINESS … "ready":true`.
6. Si cualquiera de los puntos 4–5 no coincide: detener y aplicar el plan de recuperación (§5.3).

## 5. Checklist definitivo de despliegue y recuperación

### 5.1 Antes (todo con autorización de Rafa)
- [ ] Validación en PostgreSQL 18 (§2.1) en verde.
- [ ] Auditoría Maestra: respuesta escrita sobre respaldos (§3).
- [ ] `origin/main` contenido en 84aeac1; cabeza del PR = 84aeac1; CI en verde; árbol 4bf78834….
- [ ] Producción sana (solo lectura): 0 errores en la última hora, base sin bloqueos, sin cambios pendientes en el entorno, `schema_migrations` sin 198.
- [ ] Interruptores `SHIFT_BOARD` y Network apagados (la 198 se niega a aplicarse si `SHIFT_BOARD` está encendido).
- [ ] Respaldo de volumen nuevo «Antes de 198 (#339) N1» completado (id, tamaño, hora).
- [ ] Respaldo lógico cifrado: SHA-256 registrado y restauración de prueba PASS.
- [ ] PITR activo; anotar la hora UTC exacta previa al merge (punto de recuperación).

### 5.2 Despliegue
- [ ] Rafa aprueba y fusiona el PR #339 (merge commit o squash) — esto despliega automáticamente.
- [ ] Verificar el árbol (§4.4) y el despliegue (§4.5).
- [ ] Registro de arranque: `OK: 198_network_job_offers.sql`, readiness `ready:true`, sin errores.
- [ ] Solo lectura tras el despliegue: `/health/db` ok; 0 respuestas 5xx; rutas de Network 404 `NOT_AVAILABLE` con el interruptor apagado; `schema_migrations` con 198 como última aplicada (y 211 presente); base sin bloqueos; tareas periódicas sin errores (incluidos `PUSH_CLEANUP` y la tarea de Network, que no hace nada con `SHIFT_BOARD` apagado).
- [ ] Documentar en `backup-recovery-rollforward.md` y `AGENT_STATE.md`.

### 5.3 Recuperación (árbol de decisión)
1. **Fallo al aplicar la 198** (el ejecutor la revierte por completo en su transacción): el backend no arranca con la versión nueva → Railway mantiene el despliegue anterior; revertir el merge en GitHub (nuevo PR de reversión) o redesplegar el commit anterior `000af9c`. La base queda como estaba.
2. **Fallo funcional tras aplicar, sin datos de Network** (lo esperado con los interruptores apagados): revertir el código (PR de reversión) y aplicar `ops/198_network_job_offers.rollback.sql` en una sola transacción. Sin datos se aplica sin confirmación; deja el esquema idéntico al de main sin 198 (validado, §2).
3. **Con datos de Network** (solo si se hubiera activado): el rollback se niega salvo `SET etnara.rollback_198_confirm = 'BORRAR_NETWORK_198'`, que borra todo lo de Network y conserva las membresías creadas al contratar. Decisión de Rafa.
4. **Daño en datos ajenos a Network**: PITR al instante previo al merge, o restaurar el respaldo de volumen «Antes de 198»; el respaldo lógico cifrado como tercera vía.
5. Roll-forward preferente para defectos menores (§6 de `backup-recovery-rollforward.md`).

## 6. Costos de esta preparación

- Railway: solo lecturas (inventario, respaldos, registros, estado de la base): US$0. Ningún recurso creado.
- Validaciones: entorno de trabajo local, bases desechables: US$0.
- Acumulado de N1 en Railway: lecturas directas de `schema_migrations` del 13-dic (≈12 s de máquina, < US$0,01).

## 7. Bloqueos pendientes

1. **Validación en PostgreSQL 18** (requisito 2): bloqueada por el modo automático al instalar los binarios; necesita autorización (§2.1).
2. **Respaldo nuevo y verificado** antes de la 198: necesita autorización de recursos (§3).
3. **Auditoría Maestra**: respuesta escrita sobre conservación de respaldos y sobre el respaldo automático que caduca el 12-ene.
4. **Merge**: lo hace Rafa con aprobación en GitHub (se requiere una revisión aprobatoria en main).
