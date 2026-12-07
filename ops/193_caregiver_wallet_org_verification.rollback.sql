-- Reversión de 193 (manual, solo operaciones; el ejecutor de migraciones no la corre).
--
-- Retira la verificación documental por la organización: verificaciones, bases de asignaciones, funciones,
-- disparadores, el interruptor CAREGIVER_WALLET_VERIFICATION y la opción CARTERA_VERIFICACION. Deja todo como en la
-- 192. NO toca concesiones, cartera, credentials, membresías, asignaciones ni turnos.
--
-- SE NIEGA si existen verificaciones o bases, o si la opción está encendida en alguna organización, salvo
-- confirmación expresa en la misma sesión (se perdería la evidencia de qué se verificó y quién lo hizo):
--     SET etnara.rollback_193_confirm = 'BORRAR_VERIFICACIONES_193';
-- Antes de confirmar: desplegar el backend anterior (el de la 193 llama a estas funciones) y exportar la evidencia.

BEGIN;

DO $$
BEGIN
  IF (EXISTS (SELECT 1 FROM public.caregiver_wallet_org_verifications)
      OR EXISTS (SELECT 1 FROM public.assignment_wallet_basis)
      OR EXISTS (SELECT 1 FROM public.organization_features WHERE feature_code = 'CARTERA_VERIFICACION')
      OR EXISTS (SELECT 1 FROM public.organization_feature_events WHERE feature_code = 'CARTERA_VERIFICACION')
      OR EXISTS (SELECT 1 FROM public.caregiver_wallet_events
                  WHERE event IN ('ORG_VERIFIED', 'ORG_VERIFICATION_REJECTED', 'ORG_VERIFICATION_ANNULLED')))
     AND coalesce(current_setting('etnara.rollback_193_confirm', true), '') <> 'BORRAR_VERIFICACIONES_193' THEN
    RAISE EXCEPTION '193 rollback refused: verification data exists. Set etnara.rollback_193_confirm = ''BORRAR_VERIFICACIONES_193'' to confirm.';
  END IF;
END $$;

DROP TRIGGER IF EXISTS caregiver_wallet_files_invalidate_verifications ON public.caregiver_wallet_files;
DROP TRIGGER IF EXISTS caregiver_wallet_credentials_invalidate_verifications ON public.caregiver_wallet_credentials;
DROP TRIGGER IF EXISTS caregiver_wallet_grants_invalidate_verifications ON public.caregiver_wallet_grants;
DROP TRIGGER IF EXISTS organization_features_wallet_verification_guard ON public.organization_features;

DROP FUNCTION IF EXISTS public.app_wallet_shift_basis_blocked(uuid, uuid);
DROP FUNCTION IF EXISTS public.app_wallet_org_affected_assignments(uuid);
DROP FUNCTION IF EXISTS public.app_wallet_my_verifications();
DROP FUNCTION IF EXISTS public.app_wallet_assignment_basis_honored(uuid);
DROP FUNCTION IF EXISTS public.app_wallet_record_assignment_basis(uuid, uuid[], uuid[]);
DROP FUNCTION IF EXISTS public.app_wallet_eligibility_basis(uuid);
DROP FUNCTION IF EXISTS public.app_wallet_org_pending_verifications();
DROP FUNCTION IF EXISTS public.app_wallet_org_verifications(uuid);
DROP FUNCTION IF EXISTS public.app_wallet_org_annul_verification(uuid, text);
DROP FUNCTION IF EXISTS public.app_wallet_org_verify(uuid, uuid, text, text, text);
DROP FUNCTION IF EXISTS public.app_wallet_verifications_on_file_changed();
DROP FUNCTION IF EXISTS public.app_wallet_verifications_on_credential_changed();
DROP FUNCTION IF EXISTS public.app_wallet_verifications_on_grant_revoked();
DROP FUNCTION IF EXISTS public.app_wallet_org_actor_is_admin();
DROP FUNCTION IF EXISTS public.app_wallet_invalidate_verifications(uuid[], text, boolean);
DROP FUNCTION IF EXISTS public.app_wallet_verification_is_current(uuid);
DROP FUNCTION IF EXISTS public.app_wallet_verification_enabled_for(uuid);
DROP FUNCTION IF EXISTS public.app_wallet_verification_feature_guard();

DROP TABLE IF EXISTS public.assignment_wallet_basis;
DROP TABLE IF EXISTS public.caregiver_wallet_org_verifications;

DELETE FROM public.caregiver_wallet_events WHERE event IN ('ORG_VERIFIED', 'ORG_VERIFICATION_REJECTED', 'ORG_VERIFICATION_ANNULLED');
ALTER TABLE public.caregiver_wallet_events DROP CONSTRAINT IF EXISTS caregiver_wallet_events_event_check;
ALTER TABLE public.caregiver_wallet_events ADD CONSTRAINT caregiver_wallet_events_event_check CHECK (event IN (
  'CREDENTIAL_CREATED', 'CREDENTIAL_UPDATED', 'CREDENTIAL_DELETED', 'CREDENTIAL_EXPIRED',
  'UPLOAD_STARTED', 'DOCUMENT_UPLOADED', 'UPLOAD_ABORTED', 'DOCUMENT_DOWNLOADED', 'DOCUMENT_DELETED',
  'VERSION_PRUNED', 'ALERT_CREATED', 'CLOSURE_REQUESTED', 'CLOSURE_CANCELLED', 'CLOSURE_COMPLETED',
  'GRANT_CREATED', 'GRANT_REVOKED', 'ORG_VIEWED', 'ORG_DOWNLOADED'));

DELETE FROM public.notifications WHERE notification_type IN
  ('WALLET_VERIFICATION_APPROVED', 'WALLET_VERIFICATION_REJECTED', 'WALLET_VERIFICATION_ANNULLED', 'WALLET_VERIFICATION_ASSIGNMENTS_AFFECTED',
   'WALLET_VERIFICATION_EXISTING_BLOCKED');
-- audit_log no se toca: las entradas CAREGIVER_WALLET_VERIFICATION_ANNULLED se conservan como evidencia.

DELETE FROM public.organization_features WHERE feature_code = 'CARTERA_VERIFICACION';
DELETE FROM public.organization_feature_events WHERE feature_code = 'CARTERA_VERIFICACION';
ALTER TABLE public.organization_features DROP CONSTRAINT IF EXISTS organization_features_feature_code_check;
ALTER TABLE public.organization_features ADD CONSTRAINT organization_features_feature_code_check
  CHECK (feature_code IN ('SMARTMATCH', 'EN_CAMINO', 'ACTIVITY_PHOTOS', 'FINANZAS', 'FACTURACION', 'SHIFT_REPORTS', 'PUSH_NOTIFICATIONS', 'CONTRACTS',
                          'HOGAR_CALENDARIO', 'HOGAR_ASIGNACIONES', 'HOGAR_PONCHES', 'DEMO_ENVIRONMENT'));
ALTER TABLE public.organization_feature_events DROP CONSTRAINT IF EXISTS organization_feature_events_feature_code_check;
ALTER TABLE public.organization_feature_events ADD CONSTRAINT organization_feature_events_feature_code_check
  CHECK (feature_code IN ('SMARTMATCH', 'EN_CAMINO', 'ACTIVITY_PHOTOS', 'FINANZAS', 'FACTURACION', 'SHIFT_REPORTS', 'PUSH_NOTIFICATIONS', 'CONTRACTS',
                          'HOGAR_CALENDARIO', 'HOGAR_ASIGNACIONES', 'HOGAR_PONCHES', 'DEMO_ENVIRONMENT'));

DELETE FROM public.platform_feature_switches WHERE code = 'CAREGIVER_WALLET_VERIFICATION';
ALTER TABLE public.platform_feature_switches DROP CONSTRAINT IF EXISTS platform_feature_switches_code_check;
ALTER TABLE public.platform_feature_switches ADD CONSTRAINT platform_feature_switches_code_check
  CHECK (code IN ('CAREGIVER_PROFILE_SIGNUP', 'SHIFT_BOARD', 'CAREGIVER_WALLET'));

DELETE FROM schema_migrations WHERE filename = '193_caregiver_wallet_org_verification.sql';
COMMIT;
