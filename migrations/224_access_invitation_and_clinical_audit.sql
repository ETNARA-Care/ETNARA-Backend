-- 224: audit of access invitations (DUET-B-025) and of clinical reads and changes (DUET-B-012).
--
-- B-025. Before: creating or renewing a family/caregiver access invitation returned the token to the manager, and
-- nothing about the invitation reached audit_log. Now the token only travels by email to the invited address (code),
-- and every step is written by the database:
--   ACCESS_INVITATION_CREATED, ACCESS_INVITATION_RENEWED, ACCESS_INVITATION_REVOKED, ACCESS_INVITATION_ACCEPTED
--   (actor = the session user; for ACCEPTED, the account that accepted it). The row never carries the email address
--   or the token hash: only the type, the target, the relationship and who invited.
--
-- B-012. Before: reading a resident's record, changing allergies, preferences or routines, archiving a resident and
-- listing or downloading resident documents left no trace (role changes and establishment-admin assignments are
-- already audited by 210). Now:
--   - writes are audited by the database, whatever the route: CARE_RECIPIENT_CLINICAL_UPDATED (previous and new
--     value of each clinical field that changed: allergies, preferences, routines, date_of_birth),
--     CARE_RECIPIENT_ARCHIVED / CARE_RECIPIENT_REACTIVATED, RESIDENT_DOCUMENT_UPLOADED / RESIDENT_DOCUMENT_ARCHIVED
--     (document type and resident only: never the title, notes or file name);
--   - reads are audited by the services (code): CARE_RECIPIENT_RECORD_VIEWED, CARE_RECIPIENT_LIST_VIEWED,
--     RESIDENT_DOCUMENTS_LISTED, RESIDENT_DOCUMENT_DOWNLOADED;
--   - these rows can hold clinical values, so only an administrator of the agency can read them (restrictive
--     policy, like the financial ones in 118); a platform administrator cannot (PHI boundary).
--
-- Append-only and idempotent. Rollback: ops/224_access_invitation_and_clinical_audit.rollback.sql.
-- Rollback must refuse after clinical audit records exist; retain the policy and use a forward fix.

-- B-025 ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_audit_access_invitation_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_action text;
  v_actor uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_action := 'ACCESS_INVITATION_CREATED';
  ELSIF NEW.token_hash IS DISTINCT FROM OLD.token_hash THEN
    v_action := 'ACCESS_INVITATION_RENEWED';
  ELSIF NEW.status IS DISTINCT FROM OLD.status AND NEW.status = 'revoked' THEN
    v_action := 'ACCESS_INVITATION_REVOKED';
  ELSIF NEW.status IS DISTINCT FROM OLD.status AND NEW.status = 'accepted' THEN
    v_action := 'ACCESS_INVITATION_ACCEPTED';
    -- Activation runs without a session: the actor is the account that now holds the invited address.
    IF v_actor IS NULL THEN
      SELECT u.id INTO v_actor FROM public.users u WHERE lower(u.email) = lower(NEW.email) LIMIT 1;
    END IF;
  ELSE
    RETURN NEW;
  END IF;
  INSERT INTO public.audit_log (actor_user_id, organization_id, target_organization_id, action, entity_type,
                                entity_id, previous_value, new_value)
  VALUES (v_actor, NEW.organization_id, NEW.organization_id, v_action, 'access_invitation', NEW.id,
          CASE WHEN TG_OP = 'UPDATE' THEN jsonb_build_object('status', OLD.status) END,
          jsonb_build_object('invitation_type', NEW.invitation_type,
                             'worker_membership_id', NEW.worker_membership_id,
                             'care_recipient_id', NEW.care_recipient_id,
                             'relationship_type', NEW.relationship_type,
                             'invited_by_user_id', NEW.invited_by_user_id,
                             'status', NEW.status));
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.app_audit_access_invitation_change() FROM PUBLIC;
DROP TRIGGER IF EXISTS access_invitations_audit ON access_invitations;
CREATE TRIGGER access_invitations_audit
  AFTER INSERT OR UPDATE OF status, token_hash ON access_invitations
  FOR EACH ROW EXECUTE FUNCTION public.app_audit_access_invitation_change();

-- B-012 ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_is_clinical_audit_action(p_action text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
  SELECT p_action IN ('CARE_RECIPIENT_CLINICAL_UPDATED', 'CARE_RECIPIENT_ARCHIVED', 'CARE_RECIPIENT_REACTIVATED',
                      'CARE_RECIPIENT_RECORD_VIEWED', 'CARE_RECIPIENT_LIST_VIEWED',
                      'RESIDENT_DOCUMENT_UPLOADED', 'RESIDENT_DOCUMENT_ARCHIVED',
                      'RESIDENT_DOCUMENTS_LISTED', 'RESIDENT_DOCUMENT_DOWNLOADED');
$$;
REVOKE ALL ON FUNCTION public.app_is_clinical_audit_action(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_is_clinical_audit_action(text) TO app_runtime;

-- SELECT only: inserts (services and SECURITY DEFINER triggers) are unchanged.
DROP POLICY IF EXISTS audit_log_clinical_admin_only ON audit_log;
CREATE POLICY audit_log_clinical_admin_only ON audit_log
  AS RESTRICTIVE FOR SELECT TO app_runtime
  USING (NOT public.app_is_clinical_audit_action(action)
         OR (public.app_is_org_admin() AND NOT app_is_superadmin()));

CREATE OR REPLACE FUNCTION public.app_audit_care_recipient_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_actor uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  v_prev jsonb := '{}'::jsonb;
  v_next jsonb := '{}'::jsonb;
BEGIN
  IF NEW.allergies IS DISTINCT FROM OLD.allergies THEN
    v_prev := v_prev || jsonb_build_object('allergies', to_jsonb(OLD.allergies));
    v_next := v_next || jsonb_build_object('allergies', to_jsonb(NEW.allergies));
  END IF;
  IF NEW.preferences IS DISTINCT FROM OLD.preferences THEN
    v_prev := v_prev || jsonb_build_object('preferences', to_jsonb(OLD.preferences));
    v_next := v_next || jsonb_build_object('preferences', to_jsonb(NEW.preferences));
  END IF;
  IF NEW.routines IS DISTINCT FROM OLD.routines THEN
    v_prev := v_prev || jsonb_build_object('routines', to_jsonb(OLD.routines));
    v_next := v_next || jsonb_build_object('routines', to_jsonb(NEW.routines));
  END IF;
  IF NEW.date_of_birth IS DISTINCT FROM OLD.date_of_birth THEN
    v_prev := v_prev || jsonb_build_object('date_of_birth', to_jsonb(OLD.date_of_birth));
    v_next := v_next || jsonb_build_object('date_of_birth', to_jsonb(NEW.date_of_birth));
  END IF;
  IF v_next <> '{}'::jsonb THEN
    INSERT INTO public.audit_log (actor_user_id, organization_id, target_organization_id, action, entity_type,
                                  entity_id, previous_value, new_value)
    VALUES (v_actor, NEW.organization_id, NEW.organization_id, 'CARE_RECIPIENT_CLINICAL_UPDATED', 'care_recipient',
            NEW.id, v_prev, v_next);
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND (NEW.status = 'archived' OR OLD.status = 'archived') THEN
    INSERT INTO public.audit_log (actor_user_id, organization_id, target_organization_id, action, entity_type,
                                  entity_id, previous_value, new_value)
    VALUES (v_actor, NEW.organization_id, NEW.organization_id,
            CASE WHEN NEW.status = 'archived' THEN 'CARE_RECIPIENT_ARCHIVED' ELSE 'CARE_RECIPIENT_REACTIVATED' END,
            'care_recipient', NEW.id, jsonb_build_object('status', OLD.status), jsonb_build_object('status', NEW.status));
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.app_audit_care_recipient_change() FROM PUBLIC;
DROP TRIGGER IF EXISTS care_recipients_clinical_audit ON care_recipients;
CREATE TRIGGER care_recipients_clinical_audit
  AFTER UPDATE OF allergies, preferences, routines, date_of_birth, status ON care_recipients
  FOR EACH ROW EXECUTE FUNCTION public.app_audit_care_recipient_change();

CREATE OR REPLACE FUNCTION public.app_audit_resident_document_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_action text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_action := 'RESIDENT_DOCUMENT_UPLOADED';
  ELSIF OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL THEN
    v_action := 'RESIDENT_DOCUMENT_ARCHIVED';
  ELSE
    RETURN NEW;
  END IF;
  INSERT INTO public.audit_log (actor_user_id, organization_id, target_organization_id, action, entity_type,
                                entity_id, new_value)
  VALUES (NULLIF(current_setting('app.current_user_id', true), '')::uuid, NEW.organization_id, NEW.organization_id,
          v_action, 'resident_document', NEW.id,
          jsonb_build_object('care_recipient_id', NEW.care_recipient_id, 'establishment_id', NEW.establishment_id,
                             'document_type', NEW.document_type));
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.app_audit_resident_document_change() FROM PUBLIC;
DROP TRIGGER IF EXISTS resident_documents_audit ON resident_documents;
CREATE TRIGGER resident_documents_audit
  AFTER INSERT OR UPDATE OF archived_at ON resident_documents
  FOR EACH ROW EXECUTE FUNCTION public.app_audit_resident_document_change();
