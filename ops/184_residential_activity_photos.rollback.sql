-- Reversión de 184 (fotos de actividades en hogares). Ejecutar como propietario de las migraciones, solo con autorización
-- expresa y junto con la versión anterior del backend. Las fotos ya subidas se conservan con su revisión y retención;
-- solo vuelve a rechazarse la subida de fotos nuevas en turnos del establecimiento (como en la 116).
BEGIN;
DROP FUNCTION IF EXISTS public.app_residential_photo_eligibility(uuid, uuid);
CREATE OR REPLACE FUNCTION public.app_precheck_activity_photo(p_care_event_id uuid)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_org uuid := public.app_photo_ctx_org(); v_user uuid := public.app_photo_ctx_user(); ev record;
BEGIN
  IF public.app_is_superadmin() OR v_org IS NULL OR v_user IS NULL THEN RAISE EXCEPTION 'PHOTO_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF NOT public.app_org_feature_enabled(v_org, 'ACTIVITY_PHOTOS') THEN RAISE EXCEPTION 'FEATURE_NOT_ENABLED' USING ERRCODE = '42501'; END IF;
  SELECT ce.care_recipient_id, ce.shift_id, ce.organization_worker_membership_id AS owm INTO ev
    FROM public.care_events ce
    JOIN public.organization_worker_memberships owm ON owm.id = ce.organization_worker_membership_id AND owm.organization_id = ce.organization_id
    JOIN public.workers w ON w.id = owm.worker_id
   WHERE ce.id = p_care_event_id AND ce.organization_id = v_org AND w.user_id = v_user AND owm.status = 'active'
     AND ce.created_at > now() - interval '12 hours';
  IF NOT FOUND OR ev.care_recipient_id IS NULL OR ev.shift_id IS NULL THEN RAISE EXCEPTION 'PHOTO_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  -- Same shift, same resident, still assigned to the author.
  IF public.app_photo_shift_target(ev.shift_id, ev.owm) IS DISTINCT FROM ev.care_recipient_id THEN
    RAISE EXCEPTION 'PHOTO_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.consent_records c WHERE c.organization_id = v_org AND c.care_recipient_id = ev.care_recipient_id
                 AND c.consent_type = 'PHOTO_CAPTURE' AND c.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'PHOTO_CONSENT_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.care_event_photos p WHERE p.care_event_id = p_care_event_id) THEN
    RAISE EXCEPTION 'PHOTO_ALREADY_ATTACHED' USING ERRCODE = '23505';
  END IF;
  RETURN ev.care_recipient_id;
END $$;
REVOKE ALL ON FUNCTION public.app_precheck_activity_photo(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_precheck_activity_photo(uuid) TO app_runtime;
DELETE FROM schema_migrations WHERE filename = '184_residential_activity_photos.sql';
COMMIT;
