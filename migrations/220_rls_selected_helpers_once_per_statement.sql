-- 220 · RLS: en 7 políticas de `shifts` y `assignments`, evaluar las funciones de permiso una vez por consulta.
--
-- Hallazgo (laboratorio de rendimiento, 18-dic-2026; informe en PR #348): en las políticas de estas dos tablas, las
-- funciones de permiso SIN argumentos (p. ej. app_is_org_manager()) se ejecutan en cada fila candidata. En la lista de
-- turnos de la agencia (465 turnos) eso eran ~3 700 llamadas a app_is_superadmin() por petición.
--
-- Cambio: SOLO en las 7 políticas listadas abajo, cada llamada exacta `fn()` a 4 funciones (app_is_superadmin,
-- app_is_org_manager, app_has_active_membership, app_family_only_member) pasa a `(SELECT fn())`: Postgres la evalúa
-- una vez por consulta (InitPlan) y reutiliza el resultado.
--
-- Por qué no cambia ningún permiso: esas funciones no tienen argumentos (no pueden leer la fila), son STABLE (mismo
-- resultado dentro de una sentencia), devuelven un solo valor y NO pueden lanzar errores (ni ellas ni lo que llaman);
-- leen solo el contexto de la transacción y tablas de permisos. El resto de cada expresión, el comando, los roles y PERMISSIVE/RESTRICTIVE no cambian. Las funciones que
-- reciben columnas de la fila (p. ej. app_family_recipient_shift(id)) no se tocan.
-- Justificación individual, planes y tiempos: docs/RLS-220-JUSTIFICACION.md.
-- Pruebas: scripts/verifyRlsInitplanEquivalence.ts (estructura de las 531 políticas, filas visibles/actualizables/
-- borrables/insertables por usuario y organización antes y después, y comprobaciones por rol).
--
-- Seguridad del cambio: cada política se modifica solo si su texto actual es exactamente el esperado (md5 del texto de
-- Postgres); si ya está cambiada no hace nada (idempotente); si es distinta, la migración se detiene sin tocarla.
-- Excluida: app_residential_family_only(), porque llama a app_org_is_residential(), que lanza 42501: evaluada una vez
-- por consulta lanzaría el error donde antes, por cortocircuito, no se llegaba a ejecutar (detectado por la prueba de
-- equivalencia en assignments). Por eso residential_family_deny de shifts y assignments NO cambia.
-- Excluida también: shifts_admin_supervisor_full_tenant. Con ella, la prueba de equivalencia mostró que un DELETE en
-- shifts desde un contexto sin membresía pasaba de error 42501 a «0 filas» (nada se borra en ningún caso, y la app no
-- borra turnos, pero no es estrictamente idéntico). Sin ella la equivalencia es exacta. La opción con esa política
-- (más rápida en pantallas de administración) queda documentada para decisión de GPT/DUET.
-- No se seleccionaron otras tablas: organization_worker_memberships + workers empeoraban una ruta de familia (cambio de
-- plan) y el resto no mostró beneficio medible (ver justificación §3).
-- Riesgo: bajo (7 políticas, mismo significado). Reversión: ops/220_rls_selected_helpers_once_per_statement.rollback.sql

-- Aplica un cambio a UNA política solo si está exactamente como se espera (md5 del texto de Postgres):
--   ya cambiada → no hace nada (idempotente); como la original → la cambia y comprueba el resultado; distinta → error.
CREATE OR REPLACE FUNCTION pg_temp.rls220_set(t regclass, p name, from_q text, from_c text, new_q text, new_c text, to_q text, to_c text)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE q text; c text;
BEGIN
  SELECT md5(coalesce(pg_get_expr(polqual, polrelid), '')), md5(coalesce(pg_get_expr(polwithcheck, polrelid), ''))
    INTO q, c FROM pg_policy WHERE polrelid = t AND polname = p;
  IF NOT FOUND THEN RAISE EXCEPTION '220: falta la política % en %', p, t; END IF;
  IF q = to_q AND c = to_c THEN RETURN 'ya aplicada'; END IF;
  IF q <> from_q OR c <> from_c THEN
    RAISE EXCEPTION '220: la política % en % no es la esperada (USING %, CHECK %): no se modifica', p, t, q, c;
  END IF;
  IF new_q IS NOT NULL THEN EXECUTE format('ALTER POLICY %I ON %s USING (%s)', p, t, new_q); END IF;
  IF new_c IS NOT NULL THEN EXECUTE format('ALTER POLICY %I ON %s WITH CHECK (%s)', p, t, new_c); END IF;
  SELECT md5(coalesce(pg_get_expr(polqual, polrelid), '')), md5(coalesce(pg_get_expr(polwithcheck, polrelid), ''))
    INTO q, c FROM pg_policy WHERE polrelid = t AND polname = p;
  IF q <> to_q OR c <> to_c THEN RAISE EXCEPTION '220: el resultado de % en % no es el esperado', p, t; END IF;
  RETURN 'aplicada';
END $f$;

-- shifts · family_scope_shifts (ALL, RESTRICTIVE, roles {app_runtime}): app_family_only_member()×1
--   USING antes:   ((NOT app_family_only_member()) OR app_family_recipient_shift(id))
--   USING después: ((NOT ( SELECT app_family_only_member() AS app_family_only_member)) OR app_family_recipient_shift(id))
SELECT pg_temp.rls220_set('public.shifts', 'family_scope_shifts', 'fe7745b5796410c6b8c09c9e6b616e87', 'd41d8cd98f00b204e9800998ecf8427e', '((NOT ( SELECT app_family_only_member() AS app_family_only_member)) OR app_family_recipient_shift(id))', NULL, '231c0f51dc1d2de827f85b77667ccecb', 'd41d8cd98f00b204e9800998ecf8427e');

-- shifts · platform_phi_deny (ALL, RESTRICTIVE, roles {app_runtime}): app_is_superadmin()×2
--   USING antes:   (NOT app_is_superadmin())
--   USING después: (NOT ( SELECT app_is_superadmin() AS app_is_superadmin))
--   WITH CHECK antes:   (NOT app_is_superadmin())
--   WITH CHECK después: (NOT ( SELECT app_is_superadmin() AS app_is_superadmin))
SELECT pg_temp.rls220_set('public.shifts', 'platform_phi_deny', 'c5581c0cfd35f54e7cc9b20bbf964f48', 'c5581c0cfd35f54e7cc9b20bbf964f48', '(NOT ( SELECT app_is_superadmin() AS app_is_superadmin))', '(NOT ( SELECT app_is_superadmin() AS app_is_superadmin))', 'd6613726fa7231c4509b5bee5eb9ff95', 'd6613726fa7231c4509b5bee5eb9ff95');

-- assignments · assignments_member_read (SELECT, PERMISSIVE, roles {}): app_has_active_membership()×1
--   USING antes:   ((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_has_active_membership())
--   USING después: ((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership))
SELECT pg_temp.rls220_set('public.assignments', 'assignments_member_read', '5dba5f9d2dee167ab4ee5fee611cc808', 'd41d8cd98f00b204e9800998ecf8427e', '((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership))', NULL, '5af9f3052757af43c76508d00390f2dc', 'd41d8cd98f00b204e9800998ecf8427e');

-- assignments · assignments_read (SELECT, PERMISSIVE, roles {}): app_is_org_manager()×1, app_is_superadmin()×1
--   USING antes:   (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND (app_is_org_manager() OR (organization_worker_membership_id IN ( SELECT owm.id FROM organization_worker_memberships owm WHERE ((owm.worker_id IN ( SELECT app_current_worker_ids.worker_id FROM app_current_worker_ids() app_current_worker_ids(worker_id))) AND (owm.organization_id = assignments.organization_id)))))) OR app_is_superadmin())
--   USING después: (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND (( SELECT app_is_org_manager() AS app_is_org_manager) OR (organization_worker_membership_id IN ( SELECT owm.id FROM organization_worker_memberships owm WHERE ((owm.worker_id IN ( SELECT app_current_worker_ids.worker_id FROM app_current_worker_ids() app_current_worker_ids(worker_id))) AND (owm.organization_id = assignments.organization_id)))))) OR ( SELECT app_is_superadmin() AS app_is_superadmin))
SELECT pg_temp.rls220_set('public.assignments', 'assignments_read', 'cbf53422d4ad8ae5f2ae5ccbe808f9af', 'd41d8cd98f00b204e9800998ecf8427e', '(((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND (( SELECT app_is_org_manager() AS app_is_org_manager) OR (organization_worker_membership_id IN ( SELECT owm.id
   FROM organization_worker_memberships owm
  WHERE ((owm.worker_id IN ( SELECT app_current_worker_ids.worker_id
           FROM app_current_worker_ids() app_current_worker_ids(worker_id))) AND (owm.organization_id = assignments.organization_id)))))) OR ( SELECT app_is_superadmin() AS app_is_superadmin))', NULL, '931de68ce283f184318f722e52c3e946', 'd41d8cd98f00b204e9800998ecf8427e');

-- assignments · assignments_tenant_isolation (ALL, RESTRICTIVE, roles {}): app_has_active_membership()×2, app_is_superadmin()×2
--   USING antes:   (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_has_active_membership()) OR app_is_superadmin())
--   USING después: (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))
--   WITH CHECK antes:   (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_has_active_membership()) OR app_is_superadmin())
--   WITH CHECK después: (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))
SELECT pg_temp.rls220_set('public.assignments', 'assignments_tenant_isolation', 'faf03080d01bd97e2f1cd032aae568f6', 'faf03080d01bd97e2f1cd032aae568f6', '(((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))', '(((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))', '914d5197a6159297eb9346d47ae116a1', '914d5197a6159297eb9346d47ae116a1');

-- assignments · family_scope_assignments (ALL, RESTRICTIVE, roles {app_runtime}): app_family_only_member()×1
--   USING antes:   ((NOT app_family_only_member()) OR (app_family_recipient_shift(shift_id) AND ((care_recipient_id IS NULL) OR app_family_has_recipient(care_recipient_id))))
--   USING después: ((NOT ( SELECT app_family_only_member() AS app_family_only_member)) OR (app_family_recipient_shift(shift_id) AND ((care_recipient_id IS NULL) OR app_family_has_recipient(care_recipient_id))))
SELECT pg_temp.rls220_set('public.assignments', 'family_scope_assignments', 'd190c3fbc4a1ec87a6e179f3dafc86da', 'd41d8cd98f00b204e9800998ecf8427e', '((NOT ( SELECT app_family_only_member() AS app_family_only_member)) OR (app_family_recipient_shift(shift_id) AND ((care_recipient_id IS NULL) OR app_family_has_recipient(care_recipient_id))))', NULL, '61be3871e95d28b712415e00fc3a38db', 'd41d8cd98f00b204e9800998ecf8427e');

-- assignments · platform_phi_deny (ALL, RESTRICTIVE, roles {app_runtime}): app_is_superadmin()×2
--   USING antes:   (NOT app_is_superadmin())
--   USING después: (NOT ( SELECT app_is_superadmin() AS app_is_superadmin))
--   WITH CHECK antes:   (NOT app_is_superadmin())
--   WITH CHECK después: (NOT ( SELECT app_is_superadmin() AS app_is_superadmin))
SELECT pg_temp.rls220_set('public.assignments', 'platform_phi_deny', 'c5581c0cfd35f54e7cc9b20bbf964f48', 'c5581c0cfd35f54e7cc9b20bbf964f48', '(NOT ( SELECT app_is_superadmin() AS app_is_superadmin))', '(NOT ( SELECT app_is_superadmin() AS app_is_superadmin))', 'd6613726fa7231c4509b5bee5eb9ff95', 'd6613726fa7231c4509b5bee5eb9ff95');
