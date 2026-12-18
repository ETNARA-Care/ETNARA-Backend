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

-- assignments · residential_family_deny (ALL, RESTRICTIVE, roles {app_runtime}): app_residential_family_only()×1
--   USING antes:   (NOT app_residential_family_only())
--   USING después: (NOT ( SELECT app_residential_family_only() AS app_residential_family_only))
SELECT pg_temp.rls220_set('public.assignments', 'residential_family_deny', '81540ff1fc8c614780713524910e038a', 'd41d8cd98f00b204e9800998ecf8427e', '(NOT ( SELECT app_residential_family_only() AS app_residential_family_only))', NULL, '85bf66e5af3361365aec140d55e74a4c', 'd41d8cd98f00b204e9800998ecf8427e');

-- organization_worker_memberships · family_scope_worker_memberships (ALL, RESTRICTIVE, roles {app_runtime}): app_family_only_member()×1
--   USING antes:   ((NOT app_family_only_member()) OR app_family_visible_membership(id))
--   USING después: ((NOT ( SELECT app_family_only_member() AS app_family_only_member)) OR app_family_visible_membership(id))
SELECT pg_temp.rls220_set('public.organization_worker_memberships', 'family_scope_worker_memberships', '196bcf2be43781085fbc89f67434dbb0', 'd41d8cd98f00b204e9800998ecf8427e', '((NOT ( SELECT app_family_only_member() AS app_family_only_member)) OR app_family_visible_membership(id))', NULL, '5eb461c2a70fe4addcd648799095b0e5', 'd41d8cd98f00b204e9800998ecf8427e');

-- organization_worker_memberships · organization_worker_memberships_member_read (SELECT, PERMISSIVE, roles {}): app_has_active_membership()×1, app_is_superadmin()×1
--   USING antes:   (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_has_active_membership()) OR app_is_superadmin())
--   USING después: (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))
SELECT pg_temp.rls220_set('public.organization_worker_memberships', 'organization_worker_memberships_member_read', 'faf03080d01bd97e2f1cd032aae568f6', 'd41d8cd98f00b204e9800998ecf8427e', '(((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))', NULL, '914d5197a6159297eb9346d47ae116a1', 'd41d8cd98f00b204e9800998ecf8427e');

-- organization_worker_memberships · organization_worker_memberships_staff_write (ALL, PERMISSIVE, roles {}): app_is_org_manager_definer()×2, app_is_superadmin()×2
--   USING antes:   (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_is_org_manager_definer()) OR app_is_superadmin())
--   USING después: (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_is_org_manager_definer() AS app_is_org_manager_definer)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))
--   WITH CHECK antes:   (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_is_org_manager_definer()) OR app_is_superadmin())
--   WITH CHECK después: (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_is_org_manager_definer() AS app_is_org_manager_definer)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))
SELECT pg_temp.rls220_set('public.organization_worker_memberships', 'organization_worker_memberships_staff_write', '774d8b171fff301ddaf81310d5e987e5', '774d8b171fff301ddaf81310d5e987e5', '(((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND ( SELECT app_is_org_manager_definer() AS app_is_org_manager_definer)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))', '(((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND ( SELECT app_is_org_manager_definer() AS app_is_org_manager_definer)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))', '9f96cac8dc6ce485ee4426fc6948d825', '9f96cac8dc6ce485ee4426fc6948d825');

-- organization_worker_memberships · organization_worker_memberships_tenant_isolation (ALL, RESTRICTIVE, roles {}): app_has_active_membership()×2, app_is_superadmin()×2
--   USING antes:   (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_has_active_membership()) OR app_is_superadmin())
--   USING después: (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))
--   WITH CHECK antes:   (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_has_active_membership()) OR app_is_superadmin())
--   WITH CHECK después: (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))
SELECT pg_temp.rls220_set('public.organization_worker_memberships', 'organization_worker_memberships_tenant_isolation', 'faf03080d01bd97e2f1cd032aae568f6', 'faf03080d01bd97e2f1cd032aae568f6', '(((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))', '(((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))', '914d5197a6159297eb9346d47ae116a1', '914d5197a6159297eb9346d47ae116a1');

-- organization_worker_memberships · residential_family_deny (ALL, RESTRICTIVE, roles {app_runtime}): app_residential_family_only()×1
--   USING antes:   (NOT app_residential_family_only())
--   USING después: (NOT ( SELECT app_residential_family_only() AS app_residential_family_only))
SELECT pg_temp.rls220_set('public.organization_worker_memberships', 'residential_family_deny', '81540ff1fc8c614780713524910e038a', 'd41d8cd98f00b204e9800998ecf8427e', '(NOT ( SELECT app_residential_family_only() AS app_residential_family_only))', NULL, '85bf66e5af3361365aec140d55e74a4c', 'd41d8cd98f00b204e9800998ecf8427e');

-- workers · family_scope_workers (ALL, RESTRICTIVE, roles {app_runtime}): app_family_only_member()×1
--   USING antes:   ((NOT app_family_only_member()) OR app_family_visible_worker(id))
--   USING después: ((NOT ( SELECT app_family_only_member() AS app_family_only_member)) OR app_family_visible_worker(id))
SELECT pg_temp.rls220_set('public.workers', 'family_scope_workers', '8b48e79b3836d917110e3891f600db5e', 'd41d8cd98f00b204e9800998ecf8427e', '((NOT ( SELECT app_family_only_member() AS app_family_only_member)) OR app_family_visible_worker(id))', NULL, '25f7d8c9694010dc12c4e7f1db4480f0', 'd41d8cd98f00b204e9800998ecf8427e');

-- workers · residential_family_deny (ALL, RESTRICTIVE, roles {app_runtime}): app_residential_family_only()×1
--   USING antes:   (NOT app_residential_family_only())
--   USING después: (NOT ( SELECT app_residential_family_only() AS app_residential_family_only))
SELECT pg_temp.rls220_set('public.workers', 'residential_family_deny', '81540ff1fc8c614780713524910e038a', 'd41d8cd98f00b204e9800998ecf8427e', '(NOT ( SELECT app_residential_family_only() AS app_residential_family_only))', NULL, '85bf66e5af3361365aec140d55e74a4c', 'd41d8cd98f00b204e9800998ecf8427e');

-- workers · workers_self_or_shared_org (SELECT, PERMISSIVE, roles {}): app_has_active_membership()×1, app_is_superadmin()×1
--   USING antes:   ((user_id = (NULLIF(current_setting('app.current_user_id'::text, true), ''::text))::uuid) OR ((EXISTS ( SELECT 1 FROM organization_worker_memberships owm WHERE ((owm.worker_id = workers.id) AND (owm.organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND (owm.status = 'active'::worker_membership_status_enum)))) AND app_has_active_membership()) OR app_is_superadmin())
--   USING después: ((user_id = (NULLIF(current_setting('app.current_user_id'::text, true), ''::text))::uuid) OR ((EXISTS ( SELECT 1 FROM organization_worker_memberships owm WHERE ((owm.worker_id = workers.id) AND (owm.organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND (owm.status = 'active'::worker_membership_status_enum)))) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))
SELECT pg_temp.rls220_set('public.workers', 'workers_self_or_shared_org', 'b4342affb16d3a344b8a2db550d5fb5a', 'd41d8cd98f00b204e9800998ecf8427e', '((user_id = (NULLIF(current_setting(''app.current_user_id''::text, true), ''''::text))::uuid) OR ((EXISTS ( SELECT 1
   FROM organization_worker_memberships owm
  WHERE ((owm.worker_id = workers.id) AND (owm.organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND (owm.status = ''active''::worker_membership_status_enum)))) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))', NULL, '9281c101ada7a98b95f2a809fe187055', 'd41d8cd98f00b204e9800998ecf8427e');
