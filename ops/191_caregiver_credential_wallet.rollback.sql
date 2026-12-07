-- Reversión de 191 (manual, solo operaciones; el ejecutor de migraciones no la corre).
--
-- Retira la cartera de credenciales del cuidador: tablas, funciones, interruptor CAREGIVER_WALLET y columnas de
-- control del catálogo. NO toca credentials, documents, document_versions ni stored_files (sistema de las agencias),
-- ni users, workers o el perfil profesional (190).
--
-- SE NIEGA si existen credenciales o archivos de cartera, cierres de cuenta pendientes o archivos sin borrar en la
-- cola, salvo confirmación expresa en la misma sesión, porque retirar las tablas pierde esos datos y las claves de
-- almacenamiento que habría que borrar:
--     SET etnara.rollback_191_confirm = 'BORRAR_CARTERA_191';
-- Antes de confirmar: desplegar el backend anterior (el de la 191 llama a estas funciones) y, si hay archivos,
-- borrar del almacenamiento el prefijo wallet/ o vaciar la cola con la tarea del backend.

BEGIN;

DO $$
BEGIN
  IF (EXISTS (SELECT 1 FROM public.caregiver_wallet_credentials)
      OR EXISTS (SELECT 1 FROM public.caregiver_wallet_files)
      OR EXISTS (SELECT 1 FROM public.caregiver_account_closures WHERE status = 'pending')
      OR EXISTS (SELECT 1 FROM public.caregiver_wallet_deletion_queue WHERE done_at IS NULL))
     AND coalesce(current_setting('etnara.rollback_191_confirm', true), '') <> 'BORRAR_CARTERA_191' THEN
    RAISE EXCEPTION '191 rollback refused: caregiver wallet data exists. Set etnara.rollback_191_confirm = ''BORRAR_CARTERA_191'' to confirm.';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.app_wallet_job_complete_closure(uuid);
DROP FUNCTION IF EXISTS public.app_wallet_job_due_closures();
DROP FUNCTION IF EXISTS public.app_wallet_job_deletion_result(bigint, boolean, text);
DROP FUNCTION IF EXISTS public.app_wallet_job_deletion_batch(integer);
DROP FUNCTION IF EXISTS public.app_wallet_job_stale_uploads(integer);
DROP FUNCTION IF EXISTS public.app_wallet_job_alert_email_result(uuid, text, text);
DROP FUNCTION IF EXISTS public.app_wallet_job_alerts();
DROP FUNCTION IF EXISTS public.app_wallet_cancel_closure();
DROP FUNCTION IF EXISTS public.app_wallet_request_closure();
DROP FUNCTION IF EXISTS public.app_wallet_delete_file(uuid);
DROP FUNCTION IF EXISTS public.app_wallet_issue_download(uuid);
DROP FUNCTION IF EXISTS public.app_wallet_abort_upload(uuid);
DROP FUNCTION IF EXISTS public.app_wallet_complete_upload(uuid);
DROP FUNCTION IF EXISTS public.app_wallet_begin_upload(uuid, text, text, bigint, text);
DROP FUNCTION IF EXISTS public.app_wallet_delete_credential(uuid);
DROP FUNCTION IF EXISTS public.app_wallet_update_credential(uuid, text, date, date);
DROP FUNCTION IF EXISTS public.app_wallet_create_credential(text, text, date, date);
DROP FUNCTION IF EXISTS public.app_wallet_prune_versions(uuid, uuid);
DROP FUNCTION IF EXISTS public.app_wallet_status_for(date);
DROP FUNCTION IF EXISTS public.app_wallet_enqueue(text, text);
DROP FUNCTION IF EXISTS public.app_wallet_log(uuid, text, uuid, uuid, jsonb);
DROP FUNCTION IF EXISTS public.app_wallet_guard(boolean);

DROP TABLE IF EXISTS public.caregiver_account_closures;
DROP TABLE IF EXISTS public.caregiver_wallet_deletion_queue;
DROP TABLE IF EXISTS public.caregiver_credential_alerts;
DROP TABLE IF EXISTS public.caregiver_wallet_events;
DROP TABLE IF EXISTS public.caregiver_wallet_files;
DROP TABLE IF EXISTS public.caregiver_wallet_credentials;
DROP FUNCTION IF EXISTS public.app_wallet_today();

-- Avisos de la cartera en la bandeja (no apuntan a ninguna tabla que siga existiendo).
DELETE FROM public.notifications WHERE notification_type IN ('WALLET_CREDENTIAL_EXPIRING', 'WALLET_CREDENTIAL_EXPIRED');

DELETE FROM public.platform_feature_switches WHERE code = 'CAREGIVER_WALLET';
ALTER TABLE public.platform_feature_switches DROP CONSTRAINT IF EXISTS platform_feature_switches_code_check;
ALTER TABLE public.platform_feature_switches ADD CONSTRAINT platform_feature_switches_code_check
  CHECK (code IN ('CAREGIVER_PROFILE_SIGNUP', 'SHIFT_BOARD'));

ALTER TABLE public.credential_types DROP CONSTRAINT IF EXISTS credential_types_wallet_sensitivity_check;
ALTER TABLE public.credential_types DROP COLUMN IF EXISTS wallet_requires_expiry;
ALTER TABLE public.credential_types DROP COLUMN IF EXISTS wallet_sensitivity;
ALTER TABLE public.credential_types DROP COLUMN IF EXISTS wallet_enabled;

DELETE FROM schema_migrations WHERE filename = '191_caregiver_credential_wallet.sql';
COMMIT;
