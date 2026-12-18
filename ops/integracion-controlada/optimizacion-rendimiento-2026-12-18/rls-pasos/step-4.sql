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

-- users · family_scope_own_user (ALL, RESTRICTIVE, roles {app_runtime}): app_family_only_member()×1
--   USING antes:   ((NOT app_family_only_member()) OR (id = (NULLIF(current_setting('app.current_user_id'::text, true), ''::text))::uuid))
--   USING después: ((NOT ( SELECT app_family_only_member() AS app_family_only_member)) OR (id = (NULLIF(current_setting('app.current_user_id'::text, true), ''::text))::uuid))
SELECT pg_temp.rls220_set('public.users', 'family_scope_own_user', '7fcca350d243cb4a2a7a82d6749a68ca', 'd41d8cd98f00b204e9800998ecf8427e', '((NOT ( SELECT app_family_only_member() AS app_family_only_member)) OR (id = (NULLIF(current_setting(''app.current_user_id''::text, true), ''''::text))::uuid))', NULL, 'd47695e62b7d6059514e54cc8ec0d32f', 'd41d8cd98f00b204e9800998ecf8427e');

-- users · residential_family_own_user (ALL, RESTRICTIVE, roles {app_runtime}): app_residential_family_only()×1
--   USING antes:   ((NOT app_residential_family_only()) OR (id = (NULLIF(current_setting('app.current_user_id'::text, true), ''::text))::uuid))
--   USING después: ((NOT ( SELECT app_residential_family_only() AS app_residential_family_only)) OR (id = (NULLIF(current_setting('app.current_user_id'::text, true), ''::text))::uuid))
SELECT pg_temp.rls220_set('public.users', 'residential_family_own_user', '3183d9a657ae890c60241eb04960b6a0', 'd41d8cd98f00b204e9800998ecf8427e', '((NOT ( SELECT app_residential_family_only() AS app_residential_family_only)) OR (id = (NULLIF(current_setting(''app.current_user_id''::text, true), ''''::text))::uuid))', NULL, '270b3e7e0edd8da845022d69fefa8f8b', 'd41d8cd98f00b204e9800998ecf8427e');

-- users · users_read_self_or_shared_org (SELECT, PERMISSIVE, roles {}): app_is_superadmin()×1
--   USING antes:   ((id = (NULLIF(current_setting('app.current_user_id'::text, true), ''::text))::uuid) OR (EXISTS ( SELECT 1 FROM (organization_memberships om1 JOIN organization_memberships om2 ON ((om1.organization_id = om2.organization_id))) WHERE ((om1.user_id = users.id) AND (om2.user_id = (NULLIF(current_setting('app.current_user_id'::text, true), ''::text))::uuid) AND (om1.organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND (om1.status = 'active'::membership_status_enum) AND (om2.status = 'active'::membership_status_enum)))) OR app_is_superadmin())
--   USING después: ((id = (NULLIF(current_setting('app.current_user_id'::text, true), ''::text))::uuid) OR (EXISTS ( SELECT 1 FROM (organization_memberships om1 JOIN organization_memberships om2 ON ((om1.organization_id = om2.organization_id))) WHERE ((om1.user_id = users.id) AND (om2.user_id = (NULLIF(current_setting('app.current_user_id'::text, true), ''::text))::uuid) AND (om1.organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND (om1.status = 'active'::membership_status_enum) AND (om2.status = 'active'::membership_status_enum)))) OR ( SELECT app_is_superadmin() AS app_is_superadmin))
SELECT pg_temp.rls220_set('public.users', 'users_read_self_or_shared_org', '1dd260c33e4547d8544b817991151ffb', 'd41d8cd98f00b204e9800998ecf8427e', '((id = (NULLIF(current_setting(''app.current_user_id''::text, true), ''''::text))::uuid) OR (EXISTS ( SELECT 1
   FROM (organization_memberships om1
     JOIN organization_memberships om2 ON ((om1.organization_id = om2.organization_id)))
  WHERE ((om1.user_id = users.id) AND (om2.user_id = (NULLIF(current_setting(''app.current_user_id''::text, true), ''''::text))::uuid) AND (om1.organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND (om1.status = ''active''::membership_status_enum) AND (om2.status = ''active''::membership_status_enum)))) OR ( SELECT app_is_superadmin() AS app_is_superadmin))', NULL, '6980448048d42a72c13c339e693307aa', 'd41d8cd98f00b204e9800998ecf8427e');

-- care_events · care_events_admin_supervisor_full_tenant (ALL, PERMISSIVE, roles {}): app_is_org_manager()×1, app_is_superadmin()×1
--   USING antes:   (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_is_org_manager()) OR app_is_superadmin())
--   USING después: (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_is_org_manager() AS app_is_org_manager)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))
SELECT pg_temp.rls220_set('public.care_events', 'care_events_admin_supervisor_full_tenant', 'b49a4863f38af53aa2ae7bdf320ba269', 'd41d8cd98f00b204e9800998ecf8427e', '(((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND ( SELECT app_is_org_manager() AS app_is_org_manager)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))', NULL, 'ab84b1f1c42936aabf8fbd3d0597ba4e', 'd41d8cd98f00b204e9800998ecf8427e');

-- care_events · platform_phi_deny (ALL, RESTRICTIVE, roles {app_runtime}): app_is_superadmin()×2
--   USING antes:   (NOT app_is_superadmin())
--   USING después: (NOT ( SELECT app_is_superadmin() AS app_is_superadmin))
--   WITH CHECK antes:   (NOT app_is_superadmin())
--   WITH CHECK después: (NOT ( SELECT app_is_superadmin() AS app_is_superadmin))
SELECT pg_temp.rls220_set('public.care_events', 'platform_phi_deny', 'c5581c0cfd35f54e7cc9b20bbf964f48', 'c5581c0cfd35f54e7cc9b20bbf964f48', '(NOT ( SELECT app_is_superadmin() AS app_is_superadmin))', '(NOT ( SELECT app_is_superadmin() AS app_is_superadmin))', 'd6613726fa7231c4509b5bee5eb9ff95', 'd6613726fa7231c4509b5bee5eb9ff95');

-- organization_memberships · organization_memberships_member_read (SELECT, PERMISSIVE, roles {}): app_has_active_membership()×1, app_is_superadmin()×1
--   USING antes:   (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_has_active_membership()) OR app_is_superadmin())
--   USING después: (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))
SELECT pg_temp.rls220_set('public.organization_memberships', 'organization_memberships_member_read', 'faf03080d01bd97e2f1cd032aae568f6', 'd41d8cd98f00b204e9800998ecf8427e', '(((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))', NULL, '914d5197a6159297eb9346d47ae116a1', 'd41d8cd98f00b204e9800998ecf8427e');

-- organization_memberships · organization_memberships_staff_write (ALL, PERMISSIVE, roles {}): app_is_org_admin()×2, app_is_superadmin()×2
--   USING antes:   (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_is_org_admin()) OR app_is_superadmin())
--   USING después: (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_is_org_admin() AS app_is_org_admin)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))
--   WITH CHECK antes:   (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_is_org_admin()) OR app_is_superadmin())
--   WITH CHECK después: (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_is_org_admin() AS app_is_org_admin)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))
SELECT pg_temp.rls220_set('public.organization_memberships', 'organization_memberships_staff_write', 'cdcd98fd46590c2f30c220c4859c996a', 'cdcd98fd46590c2f30c220c4859c996a', '(((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND ( SELECT app_is_org_admin() AS app_is_org_admin)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))', '(((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND ( SELECT app_is_org_admin() AS app_is_org_admin)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))', '3a1b6dbe2a228c6efa360619eb9aab9f', '3a1b6dbe2a228c6efa360619eb9aab9f');

-- organization_memberships · organization_memberships_tenant_isolation (ALL, RESTRICTIVE, roles {}): app_has_active_membership()×2, app_is_superadmin()×2
--   USING antes:   (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_has_active_membership()) OR (user_id = (NULLIF(current_setting('app.current_user_id'::text, true), ''::text))::uuid) OR app_is_superadmin())
--   USING después: (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR (user_id = (NULLIF(current_setting('app.current_user_id'::text, true), ''::text))::uuid) OR ( SELECT app_is_superadmin() AS app_is_superadmin))
--   WITH CHECK antes:   (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_has_active_membership()) OR app_is_superadmin())
--   WITH CHECK después: (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))
SELECT pg_temp.rls220_set('public.organization_memberships', 'organization_memberships_tenant_isolation', '18c7e936d076fb85693083df228c9c99', 'faf03080d01bd97e2f1cd032aae568f6', '(((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR (user_id = (NULLIF(current_setting(''app.current_user_id''::text, true), ''''::text))::uuid) OR ( SELECT app_is_superadmin() AS app_is_superadmin))', '(((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))', 'd94135890f6e578db3a65d8f7d6f570f', '914d5197a6159297eb9346d47ae116a1');

-- care_recipients · care_recipients_admin_supervisor_full_tenant (ALL, PERMISSIVE, roles {}): app_is_org_manager()×1, app_is_superadmin()×1
--   USING antes:   (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_is_org_manager()) OR app_is_superadmin())
--   USING después: (((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_is_org_manager() AS app_is_org_manager)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))
SELECT pg_temp.rls220_set('public.care_recipients', 'care_recipients_admin_supervisor_full_tenant', 'b49a4863f38af53aa2ae7bdf320ba269', 'd41d8cd98f00b204e9800998ecf8427e', '(((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND ( SELECT app_is_org_manager() AS app_is_org_manager)) OR ( SELECT app_is_superadmin() AS app_is_superadmin))', NULL, 'ab84b1f1c42936aabf8fbd3d0597ba4e', 'd41d8cd98f00b204e9800998ecf8427e');

-- care_recipients · care_recipients_family_specific (SELECT, PERMISSIVE, roles {}): app_has_active_membership()×1
--   USING antes:   ((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND app_has_active_membership() AND (EXISTS ( SELECT 1 FROM family_relationships fr WHERE ((fr.care_recipient_id = care_recipients.id) AND (fr.organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND (fr.user_id = (NULLIF(current_setting('app.current_user_id'::text, true), ''::text))::uuid) AND (fr.status = 'active'::family_relationship_status_enum)))))
--   USING después: ((organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership) AND (EXISTS ( SELECT 1 FROM family_relationships fr WHERE ((fr.care_recipient_id = care_recipients.id) AND (fr.organization_id = (NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid) AND (fr.user_id = (NULLIF(current_setting('app.current_user_id'::text, true), ''::text))::uuid) AND (fr.status = 'active'::family_relationship_status_enum)))))
SELECT pg_temp.rls220_set('public.care_recipients', 'care_recipients_family_specific', 'f096900282b62dad955c637324706b4b', 'd41d8cd98f00b204e9800998ecf8427e', '((organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND ( SELECT app_has_active_membership() AS app_has_active_membership) AND (EXISTS ( SELECT 1
   FROM family_relationships fr
  WHERE ((fr.care_recipient_id = care_recipients.id) AND (fr.organization_id = (NULLIF(current_setting(''app.current_org_id''::text, true), ''''::text))::uuid) AND (fr.user_id = (NULLIF(current_setting(''app.current_user_id''::text, true), ''''::text))::uuid) AND (fr.status = ''active''::family_relationship_status_enum)))))', NULL, '85bc44e0a0860d3571c870d9fb9dc838', 'd41d8cd98f00b204e9800998ecf8427e');

-- care_recipients · platform_phi_deny (ALL, RESTRICTIVE, roles {app_runtime}): app_is_superadmin()×2
--   USING antes:   (NOT app_is_superadmin())
--   USING después: (NOT ( SELECT app_is_superadmin() AS app_is_superadmin))
--   WITH CHECK antes:   (NOT app_is_superadmin())
--   WITH CHECK después: (NOT ( SELECT app_is_superadmin() AS app_is_superadmin))
SELECT pg_temp.rls220_set('public.care_recipients', 'platform_phi_deny', 'c5581c0cfd35f54e7cc9b20bbf964f48', 'c5581c0cfd35f54e7cc9b20bbf964f48', '(NOT ( SELECT app_is_superadmin() AS app_is_superadmin))', '(NOT ( SELECT app_is_superadmin() AS app_is_superadmin))', 'd6613726fa7231c4509b5bee5eb9ff95', 'd6613726fa7231c4509b5bee5eb9ff95');
