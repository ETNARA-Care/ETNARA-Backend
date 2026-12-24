-- Rollback of 210_privilege_revocation_propagation.sql. Run by hand, only if 210 must be undone.
-- Restores the 066/086 bodies of the two establishment-admin functions and removes the triggers and
-- helpers. Data changes made by 210 (archived establishment-admin assignments, revoked memberships)
-- stay; every one of them is in audit_log with its reason, so they can be
-- reviewed and, if needed, reverted one by one:
--   SELECT * FROM audit_log WHERE action IN ('ESTABLISHMENT_ADMIN_REVOKED','MEMBERSHIP_REVOKED',
--     'SHIFT_COVERAGE_LOST','MEMBER_DEACTIVATED') ORDER BY occurred_at;
BEGIN;

CREATE OR REPLACE FUNCTION public.app_is_establishment_admin(p_location_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT app_is_org_manager()
        OR EXISTS (
            SELECT 1 FROM establishment_admin_assignments eaa
            JOIN organization_memberships om ON om.id = eaa.organization_membership_id AND om.organization_id = eaa.organization_id
            WHERE eaa.organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
              AND eaa.location_id = p_location_id AND eaa.archived_at IS NULL
              AND om.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
              AND om.status = 'active')
        OR app_is_superadmin();
$$;

CREATE OR REPLACE FUNCTION public.app_is_any_establishment_admin()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.establishment_admin_assignments eaa
        JOIN public.organization_memberships om ON om.id = eaa.organization_membership_id AND om.organization_id = eaa.organization_id
        WHERE om.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
          AND eaa.organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
          AND om.status = 'active' AND eaa.archived_at IS NULL);
$$;

DROP TRIGGER IF EXISTS establishment_admin_assignments_audit ON establishment_admin_assignments;
DROP TRIGGER IF EXISTS user_roles_propagate_revocation ON user_roles;
DROP TRIGGER IF EXISTS organization_worker_memberships_propagate_revocation ON organization_worker_memberships;
DROP TRIGGER IF EXISTS family_relationships_propagate_revocation ON family_relationships;
DROP TRIGGER IF EXISTS organization_memberships_propagate_revocation ON organization_memberships;

DROP FUNCTION IF EXISTS public.app_deactivate_org_member(uuid, text);
DROP FUNCTION IF EXISTS public.app_audit_establishment_admin_change();
DROP FUNCTION IF EXISTS public.app_user_roles_propagate();
DROP FUNCTION IF EXISTS public.app_worker_membership_propagate();
DROP FUNCTION IF EXISTS public.app_family_relationship_propagate();
DROP FUNCTION IF EXISTS public.app_membership_status_propagate();
DROP FUNCTION IF EXISTS public.app_flag_coverage_lost(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.app_set_membership_status(uuid, boolean, text);
DROP FUNCTION IF EXISTS public.app_membership_id_for(uuid, uuid);
DROP FUNCTION IF EXISTS public.app_membership_is_orphaned(uuid);
DROP FUNCTION IF EXISTS public.app_archive_admin_assignments_without_standing(uuid, text);
DROP FUNCTION IF EXISTS public.app_membership_has_manager_standing(uuid);

DELETE FROM push_notification_catalog WHERE notification_type = 'SHIFT_COVERAGE_LOST';
DELETE FROM schema_migrations WHERE filename = '210_privilege_revocation_propagation.sql';
COMMIT;
