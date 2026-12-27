-- Rollback of 223_duet_b001_b002_role_required.sql. Run by hand, only if 223 must be undone.
-- 223 only ADDED restrictive policies, one trigger and its function. Removing them returns every table to the
-- policies it had before 223 (those were never modified). No data is changed by 223 or by this rollback.
-- Undoing it reopens DUET-B-001 and DUET-B-002.
BEGIN;

DROP POLICY IF EXISTS credentials_b001_read_role ON public.credentials;
DROP POLICY IF EXISTS credentials_b001_insert_role ON public.credentials;
DROP POLICY IF EXISTS credentials_b001_update_role ON public.credentials;
DROP POLICY IF EXISTS credentials_b001_delete_role ON public.credentials;
DROP POLICY IF EXISTS documents_b001_holder_or_manager ON public.documents;
DROP POLICY IF EXISTS document_versions_b001_holder_or_manager ON public.document_versions;
DROP POLICY IF EXISTS stored_files_b001_professional_holder_or_manager ON public.stored_files;

DROP TRIGGER IF EXISTS documents_b001_status_guard ON public.documents;
DROP FUNCTION IF EXISTS public.app_document_status_guard();

DROP POLICY IF EXISTS organizations_b002_insert_platform ON public.organizations;
DROP POLICY IF EXISTS organizations_b002_update_platform ON public.organizations;
DROP POLICY IF EXISTS organizations_b002_delete_platform ON public.organizations;
DROP POLICY IF EXISTS organization_settings_b002_insert_admin ON public.organization_settings;
DROP POLICY IF EXISTS organization_settings_b002_update_admin ON public.organization_settings;
DROP POLICY IF EXISTS organization_settings_b002_delete_admin ON public.organization_settings;

DELETE FROM schema_migrations WHERE filename = '223_duet_b001_b002_role_required.sql';
COMMIT;
