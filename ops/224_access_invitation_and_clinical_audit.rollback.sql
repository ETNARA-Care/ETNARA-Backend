-- Rollback of 224_access_invitation_and_clinical_audit.sql. Run by hand, only if 224 must be undone.
-- Removes the audit triggers and helpers. Rows already written to audit_log stay (append-only).
BEGIN;

DROP TRIGGER IF EXISTS access_invitations_audit ON access_invitations;
DROP FUNCTION IF EXISTS public.app_audit_access_invitation_change();

DROP TRIGGER IF EXISTS resident_documents_audit ON resident_documents;
DROP FUNCTION IF EXISTS public.app_audit_resident_document_change();
DROP TRIGGER IF EXISTS care_recipients_clinical_audit ON care_recipients;
DROP FUNCTION IF EXISTS public.app_audit_care_recipient_change();
DROP POLICY IF EXISTS audit_log_clinical_admin_only ON audit_log;
DROP FUNCTION IF EXISTS public.app_is_clinical_audit_action(text);

COMMIT;
