-- 224: audit of access invitations (DUET-B-025) and of clinical reads and changes (DUET-B-012).
--
-- B-025. Before: creating or renewing a family/caregiver access invitation returned the token to the manager, and
-- nothing about the invitation reached audit_log. Now the token only travels by email to the invited address (code),
-- and every step is written by the database:
--   ACCESS_INVITATION_CREATED, ACCESS_INVITATION_RENEWED, ACCESS_INVITATION_REVOKED, ACCESS_INVITATION_ACCEPTED
--   (actor = the session user; for ACCEPTED, the account that accepted it). The row never carries the email address
--   or the token hash: only the type, the target, the relationship and who invited.
--
-- Append-only and idempotent. Rollback: ops/224_access_invitation_and_clinical_audit.rollback.sql.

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
