-- Reversión de 190 (manual, solo operaciones; el ejecutor de migraciones no la corre).
--
-- Retira el autorregistro gratuito de cuidadores: interruptores, versiones legales, solicitudes de alta, perfil
-- profesional, experiencia, preferencias, disponibilidad y sus funciones. NO toca users ni workers: las cuentas creadas
-- por autorregistro siguen existiendo como cuenta con perfil de cuidador y pueden iniciar sesión.
--
-- SE NIEGA si existen cuentas creadas por autorregistro o datos de perfil, salvo confirmación expresa en la misma
-- sesión, porque retirar las tablas borra esos perfiles, experiencias y preferencias:
--     SET etnara.rollback_190_confirm = 'BORRAR_PERFILES_190';
-- Desplegar ANTES el backend anterior: el de la 190 llama a estas funciones y tablas.

BEGIN;

DO $$
BEGIN
  IF (EXISTS (SELECT 1 FROM caregiver_signup_requests WHERE used_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM worker_professional_profiles)
      OR EXISTS (SELECT 1 FROM worker_experience_entries)
      OR EXISTS (SELECT 1 FROM caregiver_availability_slots))
     AND coalesce(current_setting('etnara.rollback_190_confirm', true), '') <> 'BORRAR_PERFILES_190' THEN
    RAISE EXCEPTION '190 rollback refused: self-registered caregiver profiles exist. Set etnara.rollback_190_confirm = ''BORRAR_PERFILES_190'' to confirm.';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.app_caregiver_signup_complete(text, text, text, text, text, text);
DROP FUNCTION IF EXISTS public.app_caregiver_signup_request(text, text, text);
DROP TABLE IF EXISTS caregiver_availability_slots;
DROP TABLE IF EXISTS worker_experience_entries;
DROP TABLE IF EXISTS caregiver_preferences;
DROP TABLE IF EXISTS worker_professional_profiles;
DROP FUNCTION IF EXISTS public.app_caregiver_profile_child_limit();
DROP FUNCTION IF EXISTS public.app_caregiver_marketing_consent_guard();
DROP FUNCTION IF EXISTS public.app_profile_owner_worker_id();
DROP TABLE IF EXISTS caregiver_signup_requests;
DROP FUNCTION IF EXISTS public.app_caregiver_approved_legal_version(text);
DROP TABLE IF EXISTS caregiver_legal_document_versions;
DROP FUNCTION IF EXISTS public.app_platform_feature_enabled(text);
DROP TABLE IF EXISTS platform_feature_switches;
DROP FUNCTION IF EXISTS public.app_pr_municipalities_valid(text[]);
DROP FUNCTION IF EXISTS public.app_pr_municipality_valid(text);

DELETE FROM schema_migrations WHERE filename = '190_caregiver_professional_profile_identity.sql';
COMMIT;
