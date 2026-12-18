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

-- shifts · residential_family_deny (ALL, RESTRICTIVE, roles {app_runtime}): app_residential_family_only()×1
--   USING antes:   (NOT app_residential_family_only())
--   USING después: (NOT ( SELECT app_residential_family_only() AS app_residential_family_only))
SELECT pg_temp.rls220_set('public.shifts', 'residential_family_deny', '81540ff1fc8c614780713524910e038a', 'd41d8cd98f00b204e9800998ecf8427e', '(NOT ( SELECT app_residential_family_only() AS app_residential_family_only))', NULL, '85bf66e5af3361365aec140d55e74a4c', 'd41d8cd98f00b204e9800998ecf8427e');

-- shifts · shifts_admin_supervisor_full_tenant (ALL, PERMISSIVE, roles {}): app_is_org_manager()×1, app_is_superadmin()×1
--   USING antes:   (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_is_org_manager()) OR app_is_superadmin())
--   USING después: (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_is_org_manager() AS app_is_org_manager)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))
SELECT pg_temp.rls220_set('public.shifts', 'shifts_admin_supervisor_full_tenant', 'b49a4863f38af53aa2ae7bdf320ba269', 'd41d8cd98f00b204e9800998ecf8427e', '(((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND ( SELECT app_is_org_manager() AS app_is_org_manager)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))', NULL, 'ab84b1f1c42936aabf8fbd3d0597ba4e', 'd41d8cd98f00b204e9800998ecf8427e');
