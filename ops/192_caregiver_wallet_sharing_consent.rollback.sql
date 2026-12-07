-- Reversión de 192 (manual, solo operaciones; el ejecutor de migraciones no la corre).
--
-- Retira el consentimiento y el acceso de las organizaciones a la cartera: concesiones, personas autorizadas, eventos
-- y avisos de 192, disparadores y funciones nuevas, y el texto WALLET_SHARING. Deja la cartera exactamente como en
-- la 191. NO toca credentials, documents, stored_files, membresías, roles ni turnos.
--
-- SE NIEGA si existen concesiones, personas autorizadas o eventos de 192, salvo confirmación expresa en la misma
-- sesión, porque retirarlos pierde la evidencia de quién compartió y quién accedió:
--     SET etnara.rollback_192_confirm = 'BORRAR_CONSENTIMIENTO_192';
-- Antes de confirmar: desplegar el backend anterior (el de la 192 llama a estas funciones) y exportar la evidencia.

BEGIN;

DO $$
BEGIN
  IF (EXISTS (SELECT 1 FROM public.caregiver_wallet_grants)
      OR EXISTS (SELECT 1 FROM public.caregiver_wallet_org_viewers)
      OR EXISTS (SELECT 1 FROM public.caregiver_wallet_events
                  WHERE event IN ('GRANT_CREATED', 'GRANT_REVOKED', 'ORG_VIEWED', 'ORG_DOWNLOADED')))
     AND coalesce(current_setting('etnara.rollback_192_confirm', true), '') <> 'BORRAR_CONSENTIMIENTO_192' THEN
    RAISE EXCEPTION '192 rollback refused: wallet sharing data exists. Set etnara.rollback_192_confirm = ''BORRAR_CONSENTIMIENTO_192'' to confirm.';
  END IF;
END $$;

DROP TRIGGER IF EXISTS organization_worker_memberships_revoke_wallet_grants ON public.organization_worker_memberships;
DROP TRIGGER IF EXISTS caregiver_account_closures_revoke_grants ON public.caregiver_account_closures;
DROP TRIGGER IF EXISTS caregiver_wallet_credentials_revoke_grants ON public.caregiver_wallet_credentials;
DROP TRIGGER IF EXISTS organization_memberships_revoke_wallet_viewer ON public.organization_memberships;
DROP TRIGGER IF EXISTS user_roles_revoke_wallet_viewer ON public.user_roles;

DROP FUNCTION IF EXISTS public.app_wallet_revoke_grants_on_work_end();
DROP FUNCTION IF EXISTS public.app_wallet_revoke_grants_on_closure();
DROP FUNCTION IF EXISTS public.app_wallet_revoke_grants_on_credential_delete();
DROP FUNCTION IF EXISTS public.app_wallet_revoke_org_viewer_on_loss();
DROP FUNCTION IF EXISTS public.app_wallet_org_viewers();
DROP FUNCTION IF EXISTS public.app_wallet_set_org_viewer(uuid, boolean, text);
DROP FUNCTION IF EXISTS public.app_wallet_org_issue_download(uuid, uuid);
DROP FUNCTION IF EXISTS public.app_wallet_org_download_allowed(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.app_wallet_org_shared_credentials(uuid);
DROP FUNCTION IF EXISTS public.app_wallet_access_log(integer);
DROP FUNCTION IF EXISTS public.app_wallet_my_grants(integer);
DROP FUNCTION IF EXISTS public.app_wallet_revoke_organization(uuid);
DROP FUNCTION IF EXISTS public.app_wallet_revoke_grant(uuid);
DROP FUNCTION IF EXISTS public.app_wallet_grant(uuid, uuid, text, text);
DROP FUNCTION IF EXISTS public.app_wallet_sharing_organizations();
DROP FUNCTION IF EXISTS public.app_wallet_owner_locked();
DROP FUNCTION IF EXISTS public.app_wallet_revoke_grant_internal(uuid, text, text);
DROP FUNCTION IF EXISTS public.app_wallet_grant_log(uuid, text, text, jsonb, text);
DROP FUNCTION IF EXISTS public.app_wallet_grant_notify(uuid, text);
DROP FUNCTION IF EXISTS public.app_wallet_org_notify_users(uuid);
DROP FUNCTION IF EXISTS public.app_wallet_org_actor_name();
DROP FUNCTION IF EXISTS public.app_wallet_org_actor_role();
DROP FUNCTION IF EXISTS public.app_wallet_org_operational(uuid);

DROP TABLE IF EXISTS public.caregiver_wallet_org_viewers;
DROP TABLE IF EXISTS public.caregiver_wallet_grants;

DELETE FROM public.caregiver_wallet_events WHERE event IN ('GRANT_CREATED', 'GRANT_REVOKED', 'ORG_VIEWED', 'ORG_DOWNLOADED');
DROP INDEX IF EXISTS public.caregiver_wallet_events_org_idx;
DROP INDEX IF EXISTS public.caregiver_wallet_events_org_download_rate_idx;
ALTER TABLE public.caregiver_wallet_events DROP CONSTRAINT IF EXISTS caregiver_wallet_events_event_check;
ALTER TABLE public.caregiver_wallet_events ADD CONSTRAINT caregiver_wallet_events_event_check CHECK (event IN (
  'CREDENTIAL_CREATED', 'CREDENTIAL_UPDATED', 'CREDENTIAL_DELETED', 'CREDENTIAL_EXPIRED',
  'UPLOAD_STARTED', 'DOCUMENT_UPLOADED', 'UPLOAD_ABORTED', 'DOCUMENT_DOWNLOADED', 'DOCUMENT_DELETED',
  'VERSION_PRUNED', 'ALERT_CREATED', 'CLOSURE_REQUESTED', 'CLOSURE_CANCELLED', 'CLOSURE_COMPLETED'));
ALTER TABLE public.caregiver_wallet_events DROP CONSTRAINT IF EXISTS caregiver_wallet_events_actor_role_check;
ALTER TABLE public.caregiver_wallet_events DROP COLUMN IF EXISTS actor_name;
ALTER TABLE public.caregiver_wallet_events DROP COLUMN IF EXISTS actor_role;
ALTER TABLE public.caregiver_wallet_events DROP COLUMN IF EXISTS organization_id;

-- Avisos de 192 (apuntan a tablas que dejan de existir).
DELETE FROM public.notifications
 WHERE notification_type IN ('WALLET_GRANT_CREATED', 'WALLET_GRANT_REVOKED', 'WALLET_VIEWER_GRANTED', 'WALLET_VIEWER_REVOKED');
-- audit_log no se toca: las entradas CAREGIVER_WALLET_VIEWER_* se conservan como evidencia.

DELETE FROM public.caregiver_legal_document_versions WHERE document_kind = 'WALLET_SHARING';
ALTER TABLE public.caregiver_legal_document_versions DROP CONSTRAINT IF EXISTS caregiver_legal_document_versions_document_kind_check;
ALTER TABLE public.caregiver_legal_document_versions ADD CONSTRAINT caregiver_legal_document_versions_document_kind_check
  CHECK (document_kind IN ('TERMS', 'PRIVACY', 'MARKETING'));

DELETE FROM schema_migrations WHERE filename = '192_caregiver_wallet_sharing_consent.sql';
COMMIT;
