-- Rollback of 224_access_invitation_and_clinical_audit.sql. Run by hand, only if 224 must be undone.
-- Removes the audit triggers and helpers. Rows already written to audit_log stay (append-only).
BEGIN;

DROP TRIGGER IF EXISTS access_invitations_audit ON access_invitations;
DROP FUNCTION IF EXISTS public.app_audit_access_invitation_change();

COMMIT;
