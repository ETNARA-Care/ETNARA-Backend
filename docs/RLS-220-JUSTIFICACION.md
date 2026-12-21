# Migración 220 — justificación individual de cada política

Generado por `perf/rls/gen_justification.py` a partir del catálogo de Postgres (texto exacto de cada política) y de las mediciones del laboratorio local (18-dic-2026). No sustituye la revisión: cada fila se puede comprobar con `pg_get_expr` y con `scripts/verifyRlsInitplanEquivalence.ts`.

## 1. Qué cambia y por qué es equivalente

En cada política seleccionada, cada llamada exacta `fn()` (sin argumentos) a una de las funciones de permiso de la tabla 2 pasa a `(SELECT fn())`. Nada más del texto cambia: ni otras funciones (en particular las que reciben columnas de la fila, como `app_family_recipient_shift(id)`), ni comandos, roles o PERMISSIVE/RESTRICTIVE.

Equivalencia: una función sin argumentos no puede leer la fila. Si además es STABLE (mismo resultado dentro de una sentencia, por definición de Postgres) y devuelve un solo valor, evaluarla una vez por sentencia (InitPlan) o una vez por fila da el mismo valor en cada fila. Lo que leen (tabla 2) son ajustes de la transacción y tablas de permisos; dentro de una sentencia, una función STABLE ve la misma instantánea, también en UPDATE/DELETE de esas mismas tablas.

## 2. Funciones envueltas (propiedades leídas del catálogo)

| Función | Args | Volatilidad | Devuelve | ¿Conjunto? | SECURITY DEFINER | Ajustes que lee | Tablas que lee | Llama a |
|---|---|---|---|---|---|---|---|---|
| `app_family_only_member` | 0 | STABLE | boolean | no | sí | app.current_org_id, app.current_user_id | ctx, organization_memberships, organization_worker_memberships, roles, user_roles, workers | app_is_superadmin |
| `app_has_active_membership` | 0 | STABLE | boolean | no | sí | app.current_org_id, app.current_user_id | organization_memberships | — |
| `app_is_org_manager` | 0 | STABLE | boolean | no | no | app.current_org_id, app.current_user_id | organization_memberships, roles, user_roles | — |
| `app_is_superadmin` | 0 | STABLE | boolean | no | no | app.current_user_id, app.is_superadmin | platform_admins | — |

`app_current_worker_ids()` también aparece en políticas sin argumentos, pero devuelve un conjunto: **no se toca**.

## 3. Cómo se eligieron (y descartaron) las políticas

**Perfil:** las 18 rutas de los recorridos de carga, una petición cada una, con `auto_explain` (todas las consultas, planes reales). En los planes se sumaron, por tabla, las filas que pasaron por un filtro de política con alguna de estas funciones (estado main, una pasada):

| Tabla | Filas por filtros de política |
|---|---|
| `shifts` | 2888 |
| `assignments` | 1084 |
| `organization_worker_memberships` | 254 |
| `users` | 206 |
| `care_events` | 180 |
| `workers` | 160 |
| `organization_memberships` | 134 |
| `care_recipients` | 86 |
| `message_thread_participants` | 82 |
| `message_threads` | 80 |
| `sessions` | 76 |
| `messages` | 40 |
| `organizations` | 36 |
| `verification_events` | 30 |
| `family_relationships` | 24 |
| `user_roles` | 22 |

**Pasos medidos** (políticas de lectura —SELECT/ALL— de cada tabla, acumulativos; cada estado en su propia copia de la misma base):

1. `shifts` → beneficio claro (centro de operaciones y lista de turnos a casi la mitad).
2. `assignments` → beneficio claro (lista de turnos y turnos del cuidador).
3. `organization_worker_memberships` + `workers` → **descartado**: la línea de tiempo de familia empeoró de 45 a 77 ms (+71 %). Causa en el plan: la subconsulta de la política de `workers` sobre `organization_worker_memberships` pasó de usar el índice por `worker_id` a recorrer las membresías de la agencia por `organization_id` (15 filas, cada una con funciones que dependen de la fila), porque al envolver las funciones baratas el planificador cambió su estimación de costes.
4. `users`, `care_events`, `organization_memberships`, `care_recipients` → **descartado**: sin beneficio medible sobre 1+2 (−6 % a +9 %, dentro del ruido).

**Exclusiones por equivalencia estricta** (detectadas por `verifyRlsInitplanEquivalence.ts`):

- `app_residential_family_only()` nunca se envuelve: llama a `app_org_is_residential()`, que lanza 42501 `RESIDENTIAL_ORG_NOT_VISIBLE`. Evaluada una vez por consulta, lanzaba el error en `SELECT … FROM assignments` desde un contexto sin membresía, donde antes (por cortocircuito de las otras condiciones) devolvía 0 filas. Por eso `residential_family_deny` de `shifts` y `assignments` no cambia. El generador excluye automáticamente toda función cuyo grafo de llamadas pueda lanzar errores.
- `shifts_admin_supervisor_full_tenant` no cambia: con ella, `DELETE FROM shifts` desde un contexto sin membresía pasaba de error 42501 a «0 filas». Nada se borraba en ningún caso y la app no borra turnos, pero no es idéntico. **Opción documentada (no incluida):** incluirla da más beneficio en administración (tabla 4b).

Las demás políticas (más de 400 llamadas a estas funciones en otras tablas) **no se modifican**.

## 4. Planes de ejecución

Los planes completos antes y después de cada paso (JSON de `auto_explain`, todas las consultas de las 18 rutas) están en la evidencia del PR #348 (`rendimiento-lab-…/rls-pasos/plans-s0…s4.log`). Ejemplo, lista de turnos de la agencia (465 turnos) en main: el `Bitmap Heap Scan on shifts` tarda 785 de 1 177 ms, porque el filtro de las políticas evalúa `app_family_only_member()`, `app_is_superadmin()`, `app_residential_family_only()` y `app_is_org_manager()` en cada una de las 465 filas, y `assignments` añade 0,83 ms × 465 bucles. Con 220 esas llamadas aparecen como `InitPlan` (una vez por consulta) y el filtro pasa a comparar parámetros (`$1`…).

## 5. Tiempos medidos (comparación pareada)

Cinco servidores a la vez (uno por estado, misma base y mismos datos); cada ruta se pide 25 veces por estado, alternando el orden. Mediana en ms (variación frente a main). En todas las rutas, las respuestas de todos los estados tienen **exactamente los mismos bytes**.

**4a. Por pasos** (main; 1; 1+2; 1+2+3; 1+2+3+4):

| Ruta | main | paso 1 | 1+2 | 1+2+3 | 1+2+3+4 |
|---|---|---|---|---|---|
| `/organizations/:org/me/shifts` | 109 | 103 (-6 %) | 64 (-41 %) | 52 (-53 %) | 50 (-54 %) |
| `/organizations/:org/shifts/:shift` | 26 | 25 (-6 %) | 23 (-13 %) | 24 (-7 %) | 26 (-1 %) |
| `/organizations/:org/shifts/:shift/care-events` | 14 | 15 (+7 %) | 13 (-5 %) | 14 (+1 %) | 14 (+6 %) |
| `/me/care-recipients` | 54 | 53 (-2 %) | 54 (-0 %) | 56 (+4 %) | 56 (+4 %) |
| `/organizations/:org/care-recipients/:rcp/timeline` | 45 | 46 (+2 %) | 45 (-0 %) | 77 (+71 %) | 79 (+75 %) |
| `/organizations/:org/care-recipients/:rcp/family-shifts` | 219 | 159 (-27 %) | 124 (-44 %) | 118 (-46 %) | 117 (-47 %) |
| `/organizations/:org/conversations` | 26 | 26 (-2 %) | 29 (+11 %) | 26 (-3 %) | 30 (+15 %) |
| `/organizations/:org/conversations/:thread/messages` | 46 | 47 (+1 %) | 46 (-0 %) | 46 (-0 %) | 48 (+4 %) |
| `/organizations/:org/operations/center` | 669 | 264 (-60 %) | 270 (-60 %) | 268 (-60 %) | 248 (-63 %) |
| `/organizations/:org/care-recipients` | 128 | 131 (+2 %) | 130 (+2 %) | 134 (+5 %) | 121 (-6 %) |
| `/organizations/:org/shifts` | 1157 | 807 (-30 %) | 408 (-65 %) | 426 (-63 %) | 416 (-64 %) |
| `/organizations/:org/workers` | 28 | 28 (+0 %) | 28 (+2 %) | 18 (-37 %) | 18 (-36 %) |

**4b. Selección final** (main; 8 políticas, incluida `shifts_admin_supervisor_full_tenant`; **7 políticas = esta migración**):

| Ruta | main | 8 políticas (opción) | 7 políticas (220) |
|---|---|---|---|
| `/organizations/:org/me/shifts` | 96 | 70 (-27 %) | 62 (-35 %) |
| `/organizations/:org/shifts/:shift` | 24 | 25 (+6 %) | 24 (+0 %) |
| `/organizations/:org/shifts/:shift/care-events` | 12 | 10 (-14 %) | 10 (-14 %) |
| `/me/care-recipients` | 51 | 53 (+3 %) | 52 (+2 %) |
| `/organizations/:org/care-recipients/:rcp/timeline` | 60 | 60 (-1 %) | 54 (-11 %) |
| `/organizations/:org/care-recipients/:rcp/family-shifts` | 237 | 140 (-41 %) | 132 (-44 %) |
| `/organizations/:org/conversations` | 34 | 33 (-3 %) | 34 (+1 %) |
| `/organizations/:org/conversations/:thread/messages` | 42 | 44 (+6 %) | 48 (+16 %) |
| `/organizations/:org/operations/center` | 877 | 437 (-50 %) | 782 (-11 %) |
| `/organizations/:org/care-recipients` | 131 | 128 (-2 %) | 127 (-3 %) |
| `/organizations/:org/shifts` | 1160 | 598 (-49 %) | 785 (-32 %) |
| `/organizations/:org/workers` | 24 | 25 (+3 %) | 24 (-1 %) |

Laboratorio de 2 vCPU: los valores absolutos no son de producción; lo que cuenta es la comparación en las mismas condiciones.

## 5b. Equivalencia (resultado de `scripts/verifyRlsInitplanEquivalence.ts`)

Base desechable con la migración aplicada, datos sintéticos (3 agencias) más la siembra demo, y fixtures de casos límite (multi-rol, varias agencias, membresía revocada e invitada, sin rol, relación familiar revocada, membresía de cuidador inactiva, agencia suspendida, administrador de plataforma activo y revocado, con y sin `app.is_superadmin`):

- 75 contextos × 189 tablas con RLS: 48 750 comprobaciones (SELECT con hash de filas, UPDATE, DELETE e INSERT de filas reales, todo revertido). **0 diferencias.**
- Estructura: las 531 políticas; solo cambian las 7 seleccionadas y solo por el envoltorio; mismos comandos, roles y PERMISSIVE/RESTRICTIVE; RLS activado y forzado igual; `app_runtime` sin bypass ni superusuario. **0 diferencias.**
- Comprobaciones por rol (positivas y negativas, antes y después): **294/294**.
- Reversión en base desechable: aplicar → revertir deja el catálogo de políticas con el mismo hash que main; repetir cualquiera de los dos no cambia nada.

## 6. Políticas modificadas, una por una

### Paso 1: 1 shifts (sin shifts_admin_supervisor_full_tenant)

**`shifts` · `family_scope_shifts`** — ALL, RESTRICTIVE, roles `{app_runtime}`. Envuelve: `app_family_only_member()`×1.

- USING antes (md5 `fe7745b5796410c6b8c09c9e6b616e87`): `((NOT app_family_only_member()) OR app_family_recipient_shift(id))`
- USING después (md5 `231c0f51dc1d2de827f85b77667ccecb`): `((NOT ( SELECT app_family_only_member() AS app_family_only_member)) OR app_family_recipient_shift(id))`
- Independencia de la fila: las funciones envueltas no reciben argumentos (no pueden leer la fila), son STABLE y devuelven un valor (tabla 2). Sin tocar, por depender de la fila: `app_family_recipient_shift(…)`.

**`shifts` · `platform_phi_deny`** — ALL, RESTRICTIVE, roles `{app_runtime}`. Envuelve: `app_is_superadmin()`×2.

- USING antes (md5 `c5581c0cfd35f54e7cc9b20bbf964f48`): `(NOT app_is_superadmin())`
- USING después (md5 `d6613726fa7231c4509b5bee5eb9ff95`): `(NOT ( SELECT app_is_superadmin() AS app_is_superadmin))`
- WITH CHECK antes (md5 `c5581c0cfd35f54e7cc9b20bbf964f48`): `(NOT app_is_superadmin())`
- WITH CHECK después (md5 `d6613726fa7231c4509b5bee5eb9ff95`): `(NOT ( SELECT app_is_superadmin() AS app_is_superadmin))`
- Independencia de la fila: las funciones envueltas no reciben argumentos (no pueden leer la fila), son STABLE y devuelven un valor (tabla 2). No hay otras funciones con argumentos en la política.

### Paso 2: 2 assignments

**`assignments` · `assignments_member_read`** — SELECT, PERMISSIVE, roles `{}`. Envuelve: `app_has_active_membership()`×1.

- USING antes (md5 `5dba5f9d2dee167ab4ee5fee611cc808`): `((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_has_active_membership())`
- USING después (md5 `5af9f3052757af43c76508d00390f2dc`): `((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership))`
- Independencia de la fila: las funciones envueltas no reciben argumentos (no pueden leer la fila), son STABLE y devuelven un valor (tabla 2). No hay otras funciones con argumentos en la política.

**`assignments` · `assignments_read`** — SELECT, PERMISSIVE, roles `{}`. Envuelve: `app_is_org_manager()`×1, `app_is_superadmin()`×1.

- USING antes (md5 `cbf53422d4ad8ae5f2ae5ccbe808f9af`): `(((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND (app_is_org_manager() OR (organization_worker_membership_id IN ( SELECT owm.id FROM organization_worker_memberships owm WHERE ((owm.worker_id IN ( SELECT app_current_worker_ids.worker_id FROM app_current_worker_ids() app_current_worker_ids(worker_id))) AND (owm.organization_id = assignments.organization_id)))))) OR app_is_superadmin())`
- USING después (md5 `931de68ce283f184318f722e52c3e946`): `(((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND (( SELECT app_is_org_manager() AS app_is_org_manager) OR (organization_worker_membership_id IN ( SELECT owm.id FROM organization_worker_memberships owm WHERE ((owm.worker_id IN ( SELECT app_current_worker_ids.worker_id FROM app_current_worker_ids() app_current_worker_ids(worker_id))) AND (owm.organization_id = assignments.organization_id)))))) OR ( SELECT app_is_superadmin() AS app_is_superadmin))`
- Independencia de la fila: las funciones envueltas no reciben argumentos (no pueden leer la fila), son STABLE y devuelven un valor (tabla 2). Sin tocar, por depender de la fila: `app_current_worker_ids(…)`.

**`assignments` · `assignments_tenant_isolation`** — ALL, RESTRICTIVE, roles `{}`. Envuelve: `app_has_active_membership()`×2, `app_is_superadmin()`×2.

- USING antes (md5 `faf03080d01bd97e2f1cd032aae568f6`): `(((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_has_active_membership()) OR app_is_superadmin())`
- USING después (md5 `914d5197a6159297eb9346d47ae116a1`): `(((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))`
- WITH CHECK antes (md5 `faf03080d01bd97e2f1cd032aae568f6`): `(((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_has_active_membership()) OR app_is_superadmin())`
- WITH CHECK después (md5 `914d5197a6159297eb9346d47ae116a1`): `(((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))`
- Independencia de la fila: las funciones envueltas no reciben argumentos (no pueden leer la fila), son STABLE y devuelven un valor (tabla 2). No hay otras funciones con argumentos en la política.

**`assignments` · `family_scope_assignments`** — ALL, RESTRICTIVE, roles `{app_runtime}`. Envuelve: `app_family_only_member()`×1.

- USING antes (md5 `d190c3fbc4a1ec87a6e179f3dafc86da`): `((NOT app_family_only_member()) OR (app_family_recipient_shift(shift_id) AND ((care_recipient_id IS NULL) OR app_family_has_recipient(care_recipient_id))))`
- USING después (md5 `61be3871e95d28b712415e00fc3a38db`): `((NOT ( SELECT app_family_only_member() AS app_family_only_member)) OR (app_family_recipient_shift(shift_id) AND ((care_recipient_id IS NULL) OR app_family_has_recipient(care_recipient_id))))`
- Independencia de la fila: las funciones envueltas no reciben argumentos (no pueden leer la fila), son STABLE y devuelven un valor (tabla 2). Sin tocar, por depender de la fila: `app_family_has_recipient(…)`, `app_family_recipient_shift(…)`.

**`assignments` · `platform_phi_deny`** — ALL, RESTRICTIVE, roles `{app_runtime}`. Envuelve: `app_is_superadmin()`×2.

- USING antes (md5 `c5581c0cfd35f54e7cc9b20bbf964f48`): `(NOT app_is_superadmin())`
- USING después (md5 `d6613726fa7231c4509b5bee5eb9ff95`): `(NOT ( SELECT app_is_superadmin() AS app_is_superadmin))`
- WITH CHECK antes (md5 `c5581c0cfd35f54e7cc9b20bbf964f48`): `(NOT app_is_superadmin())`
- WITH CHECK después (md5 `d6613726fa7231c4509b5bee5eb9ff95`): `(NOT ( SELECT app_is_superadmin() AS app_is_superadmin))`
- Independencia de la fila: las funciones envueltas no reciben argumentos (no pueden leer la fila), son STABLE y devuelven un valor (tabla 2). No hay otras funciones con argumentos en la política.

