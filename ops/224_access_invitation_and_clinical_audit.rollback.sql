-- Rollback of 224_access_invitation_and_clinical_audit.sql. Run by hand, only if 224 must be undone.
-- Reversal is allowed only before clinical audit records exist: removing the restrictive policy while
-- preserving those records would expose them through the pre-224 tenant/platform policy.
-- Once a clinical record exists, use a forward fix; never delete or redact audit rows to force rollback.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL row_security = off;

-- Serialize with the audited tables and audit inserts. A timeout or RLS-filtered query aborts safely.
LOCK TABLE public.access_invitations, public.care_recipients, public.resident_documents IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.audit_log IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.audit_log
    WHERE action IN (
      'CARE_RECIPIENT_CLINICAL_UPDATED', 'CARE_RECIPIENT_ARCHIVED', 'CARE_RECIPIENT_REACTIVATED',
      'CARE_RECIPIENT_RECORD_VIEWED', 'CARE_RECIPIENT_LIST_VIEWED',
      'RESIDENT_DOCUMENT_UPLOADED', 'RESIDENT_DOCUMENT_ARCHIVED',
      'RESIDENT_DOCUMENTS_LISTED', 'RESIDENT_DOCUMENT_DOWNLOADED'
    )
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '55000',
      MESSAGE = 'MIGRATION_224_ROLLBACK_REFUSED_CLINICAL_AUDIT_EXISTS';
  END IF;
END $$;

DROP TRIGGER IF EXISTS access_invitations_audit ON access_invitations;
DROP FUNCTION IF EXISTS public.app_audit_access_invitation_change();

DROP TRIGGER IF EXISTS resident_documents_audit ON resident_documents;
DROP FUNCTION IF EXISTS public.app_audit_resident_document_change();
DROP TRIGGER IF EXISTS care_recipients_clinical_audit ON care_recipients;
DROP FUNCTION IF EXISTS public.app_audit_care_recipient_change();
DROP POLICY IF EXISTS audit_log_clinical_admin_only ON audit_log;
DROP FUNCTION IF EXISTS public.app_is_clinical_audit_action(text);

COMMIT;
