-- 210: revocation of access propagates (DUET-B-008, DUET-B-028, DUET-A-003, DUET-A-006).
--
-- Before: removing a supervisor's role left her establishment-admin assignment active, so she kept
-- reading and editing residents of that home; there was no route to remove an establishment admin;
-- a caregiver deactivated in the agency kept an active organization membership and her future shifts
-- still counted as covered, with no alert.
--
-- After:
--   1. Establishment admin power derives from a current management standing (same criteria as
--      assignAdminToEstablishment), checked live by app_is_establishment_admin and
--      app_is_any_establishment_admin. Old tokens lose access at once.
--   2. Losing standing (role removed, caregiver role changed or deactivated, membership revoked)
--      archives the establishment-admin assignments in the same transaction.
--   3. Granting/removing staff roles and establishment-admin assignments is written to audit_log
--      with the actor and the reason.
--   4. A caregiver who is no longer active stops counting as cover (operations center, coverage agent).
--      When her membership goes inactive, each future shift she had accepted and nobody else covers
--      gives the agency managers a SHIFT_COVERAGE_LOST notice, audited. Her history is not changed.
--   5. When a person no longer has any staff role, active caregiver membership or active family
--      relationship in the agency, her organization membership becomes 'revoked'. Reactivating the
--      caregiver or family relationship makes it active again.
--   6. app_deactivate_org_member: one audited call for the new team route that removes roles,
--      deactivates the caregiver membership, revokes the organization membership and revokes the live
--      sessions of a person who has no other active agency.
--
-- Append-only and idempotent. Rollback: ops/210_privilege_revocation_propagation.rollback.sql.

-- 1. Management standing --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_membership_has_manager_standing(p_membership_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.organization_memberships om
    WHERE om.id = p_membership_id
      AND om.status = 'active'
      AND (
        EXISTS (
          SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
          WHERE ur.organization_membership_id = om.id AND ur.organization_id = om.organization_id
            AND r.code IN ('ORGANIZATION_ADMIN', 'SUPERVISOR')
        )
        OR EXISTS (
          SELECT 1 FROM public.workers w
          JOIN public.organization_worker_memberships owm ON owm.worker_id = w.id
          WHERE w.user_id = om.user_id AND owm.organization_id = om.organization_id
            AND owm.status = 'active'
            AND UPPER(COALESCE(owm.internal_role, '')) IN ('SUPERVISOR', 'ADMIN', 'ADMINISTRATOR')
        )
      )
  );
$$;
REVOKE ALL ON FUNCTION public.app_membership_has_manager_standing(uuid) FROM PUBLIC;

-- Same signatures and behaviour as 066/086, plus the standing check.
CREATE OR REPLACE FUNCTION public.app_is_establishment_admin(p_location_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT app_is_org_manager()
        OR EXISTS (
            SELECT 1
            FROM establishment_admin_assignments eaa
            JOIN organization_memberships om
              ON om.id = eaa.organization_membership_id
             AND om.organization_id = eaa.organization_id
            WHERE eaa.organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
              AND eaa.location_id = p_location_id
              AND eaa.archived_at IS NULL
              AND om.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
              AND om.status = 'active'
              AND public.app_membership_has_manager_standing(om.id)
        )
        OR app_is_superadmin();
$$;

CREATE OR REPLACE FUNCTION public.app_is_any_establishment_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.establishment_admin_assignments eaa
        JOIN public.organization_memberships om ON om.id = eaa.organization_membership_id AND om.organization_id = eaa.organization_id
        WHERE om.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
          AND eaa.organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
          AND om.status = 'active'
          AND eaa.archived_at IS NULL
          AND public.app_membership_has_manager_standing(om.id)
    );
$$;

-- 2. Archive establishment-admin assignments that lost their standing ---------------------------
CREATE OR REPLACE FUNCTION public.app_archive_admin_assignments_without_standing(p_membership_id uuid, p_reason text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_previous text := current_setting('app.access_change_reason', true);
  v_count integer := 0;
BEGIN
  IF p_membership_id IS NULL OR public.app_membership_has_manager_standing(p_membership_id) THEN
    RETURN 0;
  END IF;
  PERFORM set_config('app.access_change_reason', p_reason, true);
  UPDATE public.establishment_admin_assignments
     SET archived_at = now()
   WHERE organization_membership_id = p_membership_id
     AND archived_at IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM set_config('app.access_change_reason', COALESCE(v_previous, ''), true);
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.app_archive_admin_assignments_without_standing(uuid, text) FROM PUBLIC;

-- 3. Audit establishment-admin grants and removals ----------------------------------------------
CREATE OR REPLACE FUNCTION public.app_audit_establishment_admin_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_action text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.archived_at IS NOT NULL THEN RETURN NEW; END IF;
    v_action := 'ESTABLISHMENT_ADMIN_GRANTED';
  ELSIF OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL THEN
    v_action := 'ESTABLISHMENT_ADMIN_REVOKED';
  ELSIF OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL THEN
    v_action := 'ESTABLISHMENT_ADMIN_GRANTED';
  ELSE
    RETURN NEW;
  END IF;
  INSERT INTO public.audit_log (actor_user_id, organization_id, target_organization_id, action, entity_type,
                                entity_id, previous_value, new_value)
  VALUES (NULLIF(current_setting('app.current_user_id', true), '')::uuid, NEW.organization_id, NEW.organization_id,
          v_action, 'establishment_admin_assignment', NEW.id,
          CASE WHEN TG_OP = 'UPDATE' THEN jsonb_build_object('archived_at', OLD.archived_at) END,
          jsonb_build_object('location_id', NEW.location_id,
                             'organization_membership_id', NEW.organization_membership_id,
                             'archived_at', NEW.archived_at,
                             'reason', NULLIF(current_setting('app.access_change_reason', true), '')));
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.app_audit_establishment_admin_change() FROM PUBLIC;
DROP TRIGGER IF EXISTS establishment_admin_assignments_audit ON establishment_admin_assignments;
CREATE TRIGGER establishment_admin_assignments_audit
  AFTER INSERT OR UPDATE OF archived_at ON establishment_admin_assignments
  FOR EACH ROW EXECUTE FUNCTION public.app_audit_establishment_admin_change();

-- 4. Organization membership revoked when nothing keeps it --------------------------------------
CREATE OR REPLACE FUNCTION public.app_membership_is_orphaned(p_membership_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.organization_memberships om
    WHERE om.id = p_membership_id
      AND NOT EXISTS (
        SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
        WHERE ur.organization_membership_id = om.id AND ur.organization_id = om.organization_id
          AND r.code IN ('ORGANIZATION_ADMIN', 'SUPERVISOR')
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.workers w
        JOIN public.organization_worker_memberships owm ON owm.worker_id = w.id
        WHERE w.user_id = om.user_id AND owm.organization_id = om.organization_id AND owm.status = 'active'
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.family_relationships fr
        WHERE fr.user_id = om.user_id AND fr.organization_id = om.organization_id AND fr.status = 'active'
      )
  );
$$;
REVOKE ALL ON FUNCTION public.app_membership_is_orphaned(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.app_set_membership_status(p_membership_id uuid, p_active boolean, p_reason text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_row public.organization_memberships%ROWTYPE;
BEGIN
  IF p_active THEN
    UPDATE public.organization_memberships
       SET status = 'active', revoked_at = NULL, updated_at = now()
     WHERE id = p_membership_id AND status = 'revoked'
    RETURNING * INTO v_row;
  ELSE
    UPDATE public.organization_memberships
       SET status = 'revoked', revoked_at = now(), updated_at = now()
     WHERE id = p_membership_id AND status = 'active'
    RETURNING * INTO v_row;
  END IF;
  IF v_row.id IS NULL THEN RETURN false; END IF;
  INSERT INTO public.audit_log (actor_user_id, organization_id, target_organization_id, action, entity_type,
                                entity_id, previous_value, new_value)
  VALUES (NULLIF(current_setting('app.current_user_id', true), '')::uuid, v_row.organization_id, v_row.organization_id,
          CASE WHEN p_active THEN 'MEMBERSHIP_REACTIVATED' ELSE 'MEMBERSHIP_REVOKED' END,
          'organization_membership', v_row.id,
          jsonb_build_object('status', CASE WHEN p_active THEN 'revoked' ELSE 'active' END),
          jsonb_build_object('status', v_row.status, 'user_id', v_row.user_id, 'reason', p_reason));
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.app_set_membership_status(uuid, boolean, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.app_membership_id_for(p_user_id uuid, p_organization_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT id FROM public.organization_memberships
  WHERE user_id = p_user_id AND organization_id = p_organization_id
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.app_membership_id_for(uuid, uuid) FROM PUBLIC;

-- 5. Warn when a caregiver who is no longer active leaves future shifts without cover -------------
-- Paso 1B kept on purpose: nothing in the history changes (her assignment stays as it was, so a
-- reactivated caregiver finds her shift again). What changes is that an inactive caregiver no longer
-- counts as cover (operations center and coverage agent) and the managers are told at once.
CREATE OR REPLACE FUNCTION public.app_flag_coverage_lost(p_worker_membership_id uuid, p_organization_id uuid, p_reason text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  rec record;
  v_count integer := 0;
BEGIN
  FOR rec IN
    SELECT DISTINCT s.id AS shift_id, s.scheduled_start
    FROM public.assignments a
    JOIN public.shifts s ON s.id = a.shift_id AND s.organization_id = a.organization_id
    WHERE a.organization_worker_membership_id = p_worker_membership_id
      AND a.organization_id = p_organization_id
      AND a.response_status = 'accepted'
      AND s.scheduled_start > now()
      AND s.status IN ('unassigned', 'confirmed')
      AND NOT EXISTS (
        SELECT 1 FROM public.assignments other
        JOIN public.organization_worker_memberships owm
          ON owm.id = other.organization_worker_membership_id AND owm.organization_id = other.organization_id
        WHERE other.shift_id = s.id AND other.organization_id = s.organization_id
          AND other.response_status = 'accepted' AND owm.status = 'active'
      )
  LOOP
    PERFORM public.app_notify_shift_managers(p_organization_id, rec.shift_id, 'SHIFT_COVERAGE_LOST');
    INSERT INTO public.audit_log (actor_user_id, organization_id, target_organization_id, action, entity_type,
                                  entity_id, previous_value, new_value)
    VALUES (NULLIF(current_setting('app.current_user_id', true), '')::uuid, p_organization_id, p_organization_id,
            'SHIFT_COVERAGE_LOST', 'shift', rec.shift_id, NULL,
            jsonb_build_object('organization_worker_membership_id', p_worker_membership_id,
                               'scheduled_start', rec.scheduled_start, 'reason', p_reason));
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.app_flag_coverage_lost(uuid, uuid, text) FROM PUBLIC;

-- Push text for the new notice (closed catalog from 146).
INSERT INTO push_notification_catalog (notification_type, audience, title, body, ttl_seconds, urgency) VALUES
  ('SHIFT_COVERAGE_LOST', 'agency', 'ETNARA Care', 'Un turno se quedó sin cubrir', 21600, 'high')
ON CONFLICT (notification_type, audience) DO NOTHING;

-- 6. Triggers that propagate -----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_user_roles_propagate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_row public.user_roles%ROWTYPE;
  v_code text;
BEGIN
  IF TG_OP = 'INSERT' THEN v_row := NEW; ELSE v_row := OLD; END IF;
  SELECT code INTO v_code FROM public.roles WHERE id = v_row.role_id;
  -- The membership may be disappearing in the same statement (cascade); nothing to propagate then.
  IF NOT EXISTS (SELECT 1 FROM public.organization_memberships WHERE id = v_row.organization_membership_id) THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.audit_log (actor_user_id, organization_id, target_organization_id, action, entity_type,
                                entity_id, previous_value, new_value)
  VALUES (NULLIF(current_setting('app.current_user_id', true), '')::uuid, v_row.organization_id, v_row.organization_id,
          CASE WHEN TG_OP = 'INSERT' THEN 'STAFF_ROLE_GRANTED' ELSE 'STAFF_ROLE_REMOVED' END,
          'organization_membership', v_row.organization_membership_id,
          NULL, jsonb_build_object('role', v_code));
  IF TG_OP = 'DELETE' THEN
    PERFORM public.app_archive_admin_assignments_without_standing(v_row.organization_membership_id, 'staff_role_removed');
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.app_user_roles_propagate() FROM PUBLIC;
DROP TRIGGER IF EXISTS user_roles_propagate_revocation ON user_roles;
CREATE TRIGGER user_roles_propagate_revocation
  AFTER INSERT OR DELETE ON user_roles
  FOR EACH ROW EXECUTE FUNCTION public.app_user_roles_propagate();

CREATE OR REPLACE FUNCTION public.app_worker_membership_propagate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user_id uuid;
  v_membership_id uuid;
BEGIN
  SELECT user_id INTO v_user_id FROM public.workers WHERE id = NEW.worker_id;
  v_membership_id := public.app_membership_id_for(v_user_id, NEW.organization_id);

  IF OLD.status = 'active' AND NEW.status <> 'active' THEN
    PERFORM public.app_flag_coverage_lost(NEW.id, NEW.organization_id, 'worker_membership_inactive');
    IF v_membership_id IS NOT NULL AND public.app_membership_is_orphaned(v_membership_id) THEN
      PERFORM public.app_set_membership_status(v_membership_id, false, 'worker_membership_inactive');
    END IF;
  ELSIF OLD.status <> 'active' AND NEW.status = 'active' AND v_membership_id IS NOT NULL THEN
    PERFORM public.app_set_membership_status(v_membership_id, true, 'worker_membership_reactivated');
  END IF;

  PERFORM public.app_archive_admin_assignments_without_standing(v_membership_id, 'worker_role_or_status_changed');
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.app_worker_membership_propagate() FROM PUBLIC;
DROP TRIGGER IF EXISTS organization_worker_memberships_propagate_revocation ON organization_worker_memberships;
CREATE TRIGGER organization_worker_memberships_propagate_revocation
  AFTER UPDATE OF status, internal_role ON organization_worker_memberships
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.internal_role IS DISTINCT FROM NEW.internal_role)
  EXECUTE FUNCTION public.app_worker_membership_propagate();

CREATE OR REPLACE FUNCTION public.app_family_relationship_propagate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_membership_id uuid := public.app_membership_id_for(NEW.user_id, NEW.organization_id);
BEGIN
  IF v_membership_id IS NULL THEN RETURN NULL; END IF;
  IF OLD.status = 'active' AND NEW.status <> 'active' THEN
    IF public.app_membership_is_orphaned(v_membership_id) THEN
      PERFORM public.app_set_membership_status(v_membership_id, false, 'family_relationship_revoked');
    END IF;
  ELSIF OLD.status <> 'active' AND NEW.status = 'active' THEN
    PERFORM public.app_set_membership_status(v_membership_id, true, 'family_relationship_reactivated');
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.app_family_relationship_propagate() FROM PUBLIC;
DROP TRIGGER IF EXISTS family_relationships_propagate_revocation ON family_relationships;
CREATE TRIGGER family_relationships_propagate_revocation
  AFTER UPDATE OF status ON family_relationships
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.app_family_relationship_propagate();

CREATE OR REPLACE FUNCTION public.app_membership_status_propagate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF OLD.status = 'active' AND NEW.status <> 'active' THEN
    PERFORM public.app_archive_admin_assignments_without_standing(NEW.id, 'membership_not_active');
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.app_membership_status_propagate() FROM PUBLIC;
DROP TRIGGER IF EXISTS organization_memberships_propagate_revocation ON organization_memberships;
CREATE TRIGGER organization_memberships_propagate_revocation
  AFTER UPDATE OF status ON organization_memberships
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.app_membership_status_propagate();

-- 7. Explicit deactivation of a member (team route, administrators only) --------------------------
CREATE OR REPLACE FUNCTION public.app_deactivate_org_member(p_membership_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org uuid := NULLIF(current_setting('app.current_org_id', true), '')::uuid;
  v_actor uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  v_target public.organization_memberships%ROWTYPE;
  v_roles integer := 0;
  v_workers integer := 0;
  v_sessions integer := 0;
BEGIN
  IF v_org IS NULL OR v_actor IS NULL OR NOT public.app_is_org_admin() THEN
    RAISE EXCEPTION 'TEAM_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 3 OR length(p_reason) > 500 THEN
    RAISE EXCEPTION 'REASON_REQUIRED' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_target FROM public.organization_memberships
   WHERE id = p_membership_id AND organization_id = v_org AND status = 'active'
   FOR UPDATE;
  IF v_target.id IS NULL THEN RAISE EXCEPTION 'MEMBER_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  IF v_target.user_id = v_actor THEN RAISE EXCEPTION 'CANNOT_DEACTIVATE_SELF' USING ERRCODE = '22023'; END IF;
  IF EXISTS (
       SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
       WHERE ur.organization_membership_id = v_target.id AND ur.organization_id = v_org AND r.code = 'ORGANIZATION_ADMIN')
     AND (SELECT count(DISTINCT om.id) FROM public.organization_memberships om
          JOIN public.user_roles ur ON ur.organization_membership_id = om.id AND ur.organization_id = om.organization_id
          JOIN public.roles r ON r.id = ur.role_id
          WHERE om.organization_id = v_org AND om.status = 'active' AND r.code = 'ORGANIZATION_ADMIN') <= 1 THEN
    RAISE EXCEPTION 'LAST_ADMIN' USING ERRCODE = '22023';
  END IF;

  PERFORM set_config('app.access_change_reason', p_reason, true);
  DELETE FROM public.user_roles WHERE organization_membership_id = v_target.id AND organization_id = v_org;
  GET DIAGNOSTICS v_roles = ROW_COUNT;
  UPDATE public.organization_worker_memberships owm
     SET status = 'inactive', ended_at = COALESCE(owm.ended_at, now()), updated_at = now()
    FROM public.workers w
   WHERE w.id = owm.worker_id AND w.user_id = v_target.user_id
     AND owm.organization_id = v_org AND owm.status = 'active';
  GET DIAGNOSTICS v_workers = ROW_COUNT;
  PERFORM public.app_set_membership_status(v_target.id, false, 'member_deactivated');
  -- Sessions belong to the person, not to one agency: only close them when no other agency keeps her.
  IF NOT EXISTS (SELECT 1 FROM public.organization_memberships
                 WHERE user_id = v_target.user_id AND status = 'active' AND id <> v_target.id) THEN
    UPDATE public.sessions SET revoked_at = now() WHERE user_id = v_target.user_id AND revoked_at IS NULL;
    GET DIAGNOSTICS v_sessions = ROW_COUNT;
  END IF;
  INSERT INTO public.audit_log (actor_user_id, organization_id, target_organization_id, action, entity_type,
                                entity_id, previous_value, new_value)
  VALUES (v_actor, v_org, v_org, 'MEMBER_DEACTIVATED', 'organization_membership', v_target.id,
          jsonb_build_object('status', 'active'),
          jsonb_build_object('status', 'revoked', 'user_id', v_target.user_id, 'reason', p_reason,
                             'roles_removed', v_roles, 'worker_memberships_ended', v_workers,
                             'sessions_revoked', v_sessions));
  PERFORM set_config('app.access_change_reason', '', true);
  RETURN jsonb_build_object('membershipId', v_target.id, 'rolesRemoved', v_roles,
                            'workerMembershipsEnded', v_workers, 'sessionsRevoked', v_sessions);
END;
$$;
REVOKE ALL ON FUNCTION public.app_deactivate_org_member(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_deactivate_org_member(uuid, text) TO app_runtime;

-- 8. Existing data: same rules for what is already stale -------------------------------------------
-- Establishment-admin assignments of people who no longer have a management standing.
DO $$
DECLARE
  rec record;
BEGIN
  FOR rec IN
    SELECT DISTINCT eaa.organization_membership_id
    FROM establishment_admin_assignments eaa
    WHERE eaa.archived_at IS NULL
      AND NOT public.app_membership_has_manager_standing(eaa.organization_membership_id)
  LOOP
    PERFORM public.app_archive_admin_assignments_without_standing(rec.organization_membership_id, 'backfill_210');
  END LOOP;
END;
$$;

-- Memberships of former caregivers and family members that nothing keeps any more. Only people who
-- had such a relationship are touched, so staff without a role yet (e.g. right after an invite) stay.
DO $$
DECLARE
  rec record;
BEGIN
  FOR rec IN
    SELECT om.id
    FROM organization_memberships om
    WHERE om.status = 'active'
      AND public.app_membership_is_orphaned(om.id)
      AND (
        EXISTS (SELECT 1 FROM workers w JOIN organization_worker_memberships owm ON owm.worker_id = w.id
                WHERE w.user_id = om.user_id AND owm.organization_id = om.organization_id AND owm.status <> 'active')
        OR EXISTS (SELECT 1 FROM family_relationships fr
                   WHERE fr.user_id = om.user_id AND fr.organization_id = om.organization_id AND fr.status <> 'active')
      )
  LOOP
    PERFORM public.app_set_membership_status(rec.id, false, 'backfill_210');
  END LOOP;
END;
$$;
