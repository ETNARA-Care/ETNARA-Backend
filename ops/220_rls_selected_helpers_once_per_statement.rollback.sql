-- Reversión de 220: vuelve a dejar las 7 políticas con el texto exacto de main (las funciones, fila por fila).
-- Cada política solo se cambia si está exactamente como la dejó 220; si ya está revertida no hace nada.
-- Comprobado en base desechable: aplicar → revertir deja el catálogo de políticas idéntico (mismo hash) a main.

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

-- assignments · platform_phi_deny (ALL, RESTRICTIVE, roles {app_runtime}): app_is_superadmin()×2
--   USING antes:   (NOT ( SELECT app_is_superadmin() AS app_is_superadmin))
--   USING después: (NOT app_is_superadmin())
--   WITH CHECK antes:   (NOT ( SELECT app_is_superadmin() AS app_is_superadmin))
--   WITH CHECK después: (NOT app_is_superadmin())
SELECT pg_temp.rls220_set('public.assignments', 'platform_phi_deny', 'd6613726fa7231c4509b5bee5eb9ff95', 'd6613726fa7231c4509b5bee5eb9ff95', '(NOT app_is_superadmin())', '(NOT app_is_superadmin())', 'c5581c0cfd35f54e7cc9b20bbf964f48', 'c5581c0cfd35f54e7cc9b20bbf964f48');

-- assignments · family_scope_assignments (ALL, RESTRICTIVE, roles {app_runtime}): app_family_only_member()×1
--   USING antes:   ((NOT ( SELECT app_family_only_member() AS app_family_only_member)) OR (app_family_recipient_shift(shift_id) AND ((care_recipient_id IS NULL) OR app_family_has_recipient(care_recipient_id))))
--   USING después: ((NOT app_family_only_member()) OR (app_family_recipient_shift(shift_id) AND ((care_recipient_id IS NULL) OR app_family_has_recipient(care_recipient_id))))
SELECT pg_temp.rls220_set('public.assignments', 'family_scope_assignments', '61be3871e95d28b712415e00fc3a38db', 'd41d8cd98f00b204e9800998ecf8427e', '((NOT app_family_only_member()) OR (app_family_recipient_shift(shift_id) AND ((care_recipient_id IS NULL) OR app_family_has_recipient(care_recipient_id))))', NULL, 'd190c3fbc4a1ec87a6e179f3dafc86da', 'd41d8cd98f00b204e9800998ecf8427e');

-- assignments · assignments_tenant_isolation (ALL, RESTRICTIVE, roles {}): app_has_active_membership()×2, app_is_superadmin()×2
--   USING antes:   (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))
--   USING después: (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_has_active_membership()) OR app_is_superadmin())
--   WITH CHECK antes:   (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))
--   WITH CHECK después: (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_has_active_membership()) OR app_is_superadmin())
SELECT pg_temp.rls220_set('public.assignments', 'assignments_tenant_isolation', '914d5197a6159297eb9346d47ae116a1', '914d5197a6159297eb9346d47ae116a1', '(((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND app_has_active_membership()) OR app_is_superadmin())', '(((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND app_has_active_membership()) OR app_is_superadmin())', 'faf03080d01bd97e2f1cd032aae568f6', 'faf03080d01bd97e2f1cd032aae568f6');

-- assignments · assignments_read (SELECT, PERMISSIVE, roles {}): app_is_org_manager()×1, app_is_superadmin()×1
--   USING antes:   (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND (( SELECT app_is_org_manager() AS app_is_org_manager) OR (organization_worker_membership_id IN ( SELECT owm.id FROM organization_worker_memberships owm WHERE ((owm.worker_id IN ( SELECT app_current_worker_ids.worker_id FROM app_current_worker_ids() app_current_worker_ids(worker_id))) AND (owm.organization_id = assignments.organization_id)))))) OR ( SELECT app_is_superadmin() AS app_is_superadmin))
--   USING después: (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND (app_is_org_manager() OR (organization_worker_membership_id IN ( SELECT owm.id FROM organization_worker_memberships owm WHERE ((owm.worker_id IN ( SELECT app_current_worker_ids.worker_id FROM app_current_worker_ids() app_current_worker_ids(worker_id))) AND (owm.organization_id = assignments.organization_id)))))) OR app_is_superadmin())
SELECT pg_temp.rls220_set('public.assignments', 'assignments_read', '931de68ce283f184318f722e52c3e946', 'd41d8cd98f00b204e9800998ecf8427e', '(((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND (app_is_org_manager() OR (organization_worker_membership_id IN ( SELECT owm.id
   FROM organization_worker_memberships owm
  WHERE ((owm.worker_id IN ( SELECT app_current_worker_ids.worker_id
           FROM app_current_worker_ids() app_current_worker_ids(worker_id))) AND (owm.organization_id = assignments.organization_id)))))) OR app_is_superadmin())', NULL, 'cbf53422d4ad8ae5f2ae5ccbe808f9af', 'd41d8cd98f00b204e9800998ecf8427e');

-- assignments · assignments_member_read (SELECT, PERMISSIVE, roles {}): app_has_active_membership()×1
--   USING antes:   ((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership))
--   USING después: ((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_has_active_membership())
SELECT pg_temp.rls220_set('public.assignments', 'assignments_member_read', '5af9f3052757af43c76508d00390f2dc', 'd41d8cd98f00b204e9800998ecf8427e', '((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND app_has_active_membership())', NULL, '5dba5f9d2dee167ab4ee5fee611cc808', 'd41d8cd98f00b204e9800998ecf8427e');

-- shifts · platform_phi_deny (ALL, RESTRICTIVE, roles {app_runtime}): app_is_superadmin()×2
--   USING antes:   (NOT ( SELECT app_is_superadmin() AS app_is_superadmin))
--   USING después: (NOT app_is_superadmin())
--   WITH CHECK antes:   (NOT ( SELECT app_is_superadmin() AS app_is_superadmin))
--   WITH CHECK después: (NOT app_is_superadmin())
SELECT pg_temp.rls220_set('public.shifts', 'platform_phi_deny', 'd6613726fa7231c4509b5bee5eb9ff95', 'd6613726fa7231c4509b5bee5eb9ff95', '(NOT app_is_superadmin())', '(NOT app_is_superadmin())', 'c5581c0cfd35f54e7cc9b20bbf964f48', 'c5581c0cfd35f54e7cc9b20bbf964f48');

-- shifts · family_scope_shifts (ALL, RESTRICTIVE, roles {app_runtime}): app_family_only_member()×1
--   USING antes:   ((NOT ( SELECT app_family_only_member() AS app_family_only_member)) OR app_family_recipient_shift(id))
--   USING después: ((NOT app_family_only_member()) OR app_family_recipient_shift(id))
SELECT pg_temp.rls220_set('public.shifts', 'family_scope_shifts', '231c0f51dc1d2de827f85b77667ccecb', 'd41d8cd98f00b204e9800998ecf8427e', '((NOT app_family_only_member()) OR app_family_recipient_shift(id))', NULL, 'fe7745b5796410c6b8c09c9e6b616e87', 'd41d8cd98f00b204e9800998ecf8427e');
