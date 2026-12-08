-- Reversión de 194 (manual, solo operaciones; el ejecutor de migraciones no la corre).
--
-- Retira el perfil de cuidadores existentes, las preferencias laborales, el teléfono privado, la exportación, la purga
-- y el interruptor CAREGIVER_PROFILE_EXISTING. Deja todo como en la 193. NO toca usuarios, cuidadores, membresías,
-- turnos, la cartera ni el autorregistro de la 190. Las filas de audit_log (exportaciones) se conservan.
--
-- SE NIEGA si hay perfiles creados desde una cuenta existente, teléfonos o preferencias laborales guardados, o si el
-- interruptor está encendido, salvo confirmación expresa en la misma sesión (se perderían esos datos):
--     SET etnara.rollback_194_confirm = 'BORRAR_PERFIL_194';
-- Antes de confirmar: desplegar el backend anterior (el de la 194 llama a estas funciones y columnas).

BEGIN;

DO $$
BEGIN
  IF (EXISTS (SELECT 1 FROM public.worker_professional_profiles WHERE origin = 'EXISTING_ACCOUNT' OR contact_phone IS NOT NULL)
      OR EXISTS (SELECT 1 FROM public.caregiver_preferences
                  WHERE cardinality(care_settings) > 0 OR cardinality(employment_types) > 0
                     OR cardinality(availability_periods) > 0 OR emergency_shifts OR open_to_opportunities)
      OR EXISTS (SELECT 1 FROM public.platform_feature_switches WHERE code = 'CAREGIVER_PROFILE_EXISTING' AND enabled))
     AND coalesce(current_setting('etnara.rollback_194_confirm', true), '') <> 'BORRAR_PERFIL_194' THEN
    RAISE EXCEPTION '194 rollback refused: profile data exists. Set etnara.rollback_194_confirm = ''BORRAR_PERFIL_194'' to confirm.';
  END IF;
END $$;

-- Con confirmación: los perfiles creados desde una cuenta existente (y sus hijos) no existían antes de la 194.
DELETE FROM public.worker_experience_entries
 WHERE worker_id IN (SELECT worker_id FROM public.worker_professional_profiles WHERE origin = 'EXISTING_ACCOUNT');
DELETE FROM public.caregiver_availability_slots
 WHERE worker_id IN (SELECT worker_id FROM public.worker_professional_profiles WHERE origin = 'EXISTING_ACCOUNT');
DELETE FROM public.caregiver_preferences
 WHERE worker_id IN (SELECT worker_id FROM public.worker_professional_profiles WHERE origin = 'EXISTING_ACCOUNT');
DELETE FROM public.worker_professional_profiles WHERE origin = 'EXISTING_ACCOUNT';

DROP FUNCTION IF EXISTS public.app_caregiver_signup_purge();
DROP FUNCTION IF EXISTS public.app_caregiver_export_my_data();
DROP FUNCTION IF EXISTS public.app_caregiver_profile_create_existing(text, text, text);

ALTER TABLE public.caregiver_preferences DROP CONSTRAINT IF EXISTS caregiver_preferences_care_settings_check;
ALTER TABLE public.caregiver_preferences DROP CONSTRAINT IF EXISTS caregiver_preferences_employment_types_check;
ALTER TABLE public.caregiver_preferences DROP CONSTRAINT IF EXISTS caregiver_preferences_availability_periods_check;
ALTER TABLE public.caregiver_preferences
  DROP COLUMN IF EXISTS care_settings,
  DROP COLUMN IF EXISTS employment_types,
  DROP COLUMN IF EXISTS availability_periods,
  DROP COLUMN IF EXISTS emergency_shifts,
  DROP COLUMN IF EXISTS open_to_opportunities;
DROP FUNCTION IF EXISTS public.app_text_set_valid(text[], text[]);

ALTER TABLE public.worker_professional_profiles DROP CONSTRAINT IF EXISTS worker_professional_profiles_contact_phone_check;
ALTER TABLE public.worker_professional_profiles DROP COLUMN IF EXISTS contact_phone;
ALTER TABLE public.worker_professional_profiles DROP CONSTRAINT IF EXISTS worker_professional_profiles_origin_check;
ALTER TABLE public.worker_professional_profiles ADD CONSTRAINT worker_professional_profiles_origin_check
  CHECK (origin IN ('SELF_SIGNUP'));

DELETE FROM public.platform_feature_switches WHERE code = 'CAREGIVER_PROFILE_EXISTING';
ALTER TABLE public.platform_feature_switches DROP CONSTRAINT IF EXISTS platform_feature_switches_code_check;
ALTER TABLE public.platform_feature_switches ADD CONSTRAINT platform_feature_switches_code_check
  CHECK (code IN ('CAREGIVER_PROFILE_SIGNUP', 'SHIFT_BOARD', 'CAREGIVER_WALLET', 'CAREGIVER_WALLET_VERIFICATION'));

DELETE FROM schema_migrations WHERE filename = '194_caregiver_profile_existing_preferences.sql';
COMMIT;
