-- Reversión de la 219 (foto de perfil profesional). Deja el esquema exactamente como tras la 218.
-- ATENCIÓN: borra las referencias a las fotos y su registro. Los ARCHIVOS del almacenamiento privado (prefijo
-- profile-photos/) no se borran desde SQL: si se revierte con fotos subidas, hay que vaciar ese prefijo aparte.
BEGIN;
DROP TRIGGER IF EXISTS organization_worker_memberships_revoke_profile_photo ON public.organization_worker_memberships;
DROP FUNCTION IF EXISTS public.app_care_photo_revoke_on_work_end();
DROP FUNCTION IF EXISTS public.app_care_photo_grant_set(uuid, boolean);
DROP FUNCTION IF EXISTS public.app_care_photo_grants_me();
DROP FUNCTION IF EXISTS public.app_care_worker_profile_photo(uuid);
DROP FUNCTION IF EXISTS public.app_network_org_application_photo(uuid);
DROP FUNCTION IF EXISTS public.app_network_cg_photo_shares();
DROP FUNCTION IF EXISTS public.app_network_cg_photo_share(uuid, boolean);
DROP FUNCTION IF EXISTS public.app_profile_photo_delete();
DROP FUNCTION IF EXISTS public.app_profile_photo_set(text, text, integer, integer, integer);
DROP FUNCTION IF EXISTS public.app_profile_photo_me();
DROP FUNCTION IF EXISTS public.app_profile_photo_upload_check();
DROP FUNCTION IF EXISTS public.app_profile_photo_self_worker_any();
DROP FUNCTION IF EXISTS public.app_profile_photo_self_worker();
DROP FUNCTION IF EXISTS public.app_profile_photo_require_enabled();
DROP FUNCTION IF EXISTS public.app_profile_photo_log_view(uuid, text, uuid, uuid);
DROP FUNCTION IF EXISTS public.app_profile_photo_log(uuid, text, uuid, uuid);
DROP TABLE IF EXISTS public.care_profile_photo_grants;
DROP TABLE IF EXISTS public.caregiver_profile_photo_events;
DROP FUNCTION IF EXISTS public.app_profile_photo_events_append_only();
DROP TABLE IF EXISTS public.network_application_photo_shares;
DROP TABLE IF EXISTS public.caregiver_profile_photos;
DELETE FROM public.platform_feature_switches WHERE code = 'CAREGIVER_PROFILE_PHOTO';
ALTER TABLE public.platform_feature_switches DROP CONSTRAINT IF EXISTS platform_feature_switches_code_check;
ALTER TABLE public.platform_feature_switches ADD CONSTRAINT platform_feature_switches_code_check
  CHECK (code IN ('CAREGIVER_PROFILE_SIGNUP', 'SHIFT_BOARD', 'CAREGIVER_WALLET', 'CAREGIVER_WALLET_VERIFICATION',
                  'CAREGIVER_PROFILE_EXISTING'));
DELETE FROM public.schema_migrations WHERE filename = '219_caregiver_profile_photo.sql';
COMMIT;
