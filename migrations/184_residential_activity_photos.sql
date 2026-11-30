-- 184 · Hogares: fotografías de actividades con ACTIVITY_PHOTOS, reutilizando todo lo existente (115/116/141–145).
--
-- Bloqueo: la comprobación de la foto (116) toma el residente del turno (shifts.care_recipient_id). Los turnos del
-- establecimiento no tienen residente (cubren a varios), así que en un hogar toda foto se rechazaba (PHOTO_FORBIDDEN).
--
-- Cambio (solo turnos del establecimiento):
--   1. app_precheck_activity_photo — la comprobación que repite cada subida — en un hogar exige que el residente de la
--      actividad esté asignado AHORA a la autora en ese turno y, con HOGAR_PONCHES, su sesión de asistencia abierta.
--      Todo lo demás es idéntico: interruptor ACTIVITY_PHOTOS, autora activa, actividad de menos de 12 h, consentimiento
--      PHOTO_CAPTURE vigente, una foto por actividad. Agencias e independientes siguen por la rama de siempre.
--   2. app_residential_photo_eligibility(turno, residente): «¿puede adjuntar una foto a este residente?» (solo sí/no,
--      nada del consentimiento) antes de registrar la actividad, con las mismas condiciones. No concede nada.
-- Revisión, privacidad (EXIF), almacenamiento, retención, retención legal, autorización de la familia y su
-- visualización: sin cambios (no dependen del turno). No modifica estructura ni datos.

CREATE OR REPLACE FUNCTION public.app_precheck_activity_photo(p_care_event_id uuid)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_org uuid := public.app_photo_ctx_org(); v_user uuid := public.app_photo_ctx_user(); ev record;
BEGIN
  IF public.app_is_superadmin() OR v_org IS NULL OR v_user IS NULL THEN RAISE EXCEPTION 'PHOTO_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF NOT public.app_org_feature_enabled(v_org, 'ACTIVITY_PHOTOS') THEN RAISE EXCEPTION 'FEATURE_NOT_ENABLED' USING ERRCODE = '42501'; END IF;
  SELECT ce.care_recipient_id, ce.shift_id, ce.organization_worker_membership_id AS owm, ce.occurred_at INTO ev
    FROM public.care_events ce
    JOIN public.organization_worker_memberships owm ON owm.id = ce.organization_worker_membership_id AND owm.organization_id = ce.organization_id
    JOIN public.workers w ON w.id = owm.worker_id
   WHERE ce.id = p_care_event_id AND ce.organization_id = v_org AND w.user_id = v_user AND owm.status = 'active'
     AND ce.created_at > now() - interval '12 hours';
  IF NOT FOUND OR ev.care_recipient_id IS NULL OR ev.shift_id IS NULL THEN RAISE EXCEPTION 'PHOTO_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF EXISTS (SELECT 1 FROM public.shifts s JOIN public.establishment_technical_rooms t ON t.room_id = s.room_id WHERE s.id = ev.shift_id) THEN
    -- 184 (hogares): el residente de la actividad, asignado ahora a la autora en ese turno y, con HOGAR_PONCHES, con su
    -- sesión de asistencia abierta (182). Una actividad sincronizada después de la salida no admite foto.
    -- Tampoco en una actividad tardía: la de una sesión ya cerrada, aunque haya vuelto a ponchar la entrada.
    IF NOT (public.app_residential_assignment_at_internal(ev.shift_id, ev.owm, ev.care_recipient_id, now())
            AND public.app_residential_activity_gate_internal(ev.shift_id, ev.owm, now())
            AND NOT public.app_residential_session_closed_since_internal(ev.shift_id, ev.owm, ev.occurred_at)) THEN
      RAISE EXCEPTION 'PHOTO_FORBIDDEN' USING ERRCODE = '42501';
    END IF;
  -- Same shift, same resident, still assigned to the author.
  ELSIF public.app_photo_shift_target(ev.shift_id, ev.owm) IS DISTINCT FROM ev.care_recipient_id THEN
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

CREATE OR REPLACE FUNCTION public.app_residential_photo_eligibility(p_shift_id uuid, p_care_recipient_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_org uuid := public.app_photo_ctx_org(); v_user uuid := public.app_photo_ctx_user(); v_owm uuid;
BEGIN
  IF public.app_is_superadmin() OR v_org IS NULL OR v_user IS NULL THEN RAISE EXCEPTION 'PHOTO_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF NOT public.app_org_feature_enabled(v_org, 'ACTIVITY_PHOTOS') THEN RAISE EXCEPTION 'FEATURE_NOT_ENABLED' USING ERRCODE = '42501'; END IF;
  SELECT owm.id INTO v_owm
    FROM public.shifts s
    JOIN public.establishment_technical_rooms t ON t.room_id = s.room_id
    JOIN public.assignments a ON a.shift_id = s.id AND a.organization_id = s.organization_id AND a.response_status = 'accepted'
    JOIN public.organization_worker_memberships owm ON owm.id = a.organization_worker_membership_id
                                                   AND owm.organization_id = s.organization_id AND owm.status = 'active'
    JOIN public.workers w ON w.id = owm.worker_id AND w.user_id = v_user
   WHERE s.id = p_shift_id AND s.organization_id = v_org AND s.status::text <> 'cancelled'
   LIMIT 1;
  IF v_owm IS NULL
     OR NOT public.app_residential_assignment_at_internal(p_shift_id, v_owm, p_care_recipient_id, now())
     OR NOT public.app_residential_activity_gate_internal(p_shift_id, v_owm, now()) THEN
    RAISE EXCEPTION 'PHOTO_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN EXISTS (SELECT 1 FROM public.consent_records c WHERE c.organization_id = v_org AND c.care_recipient_id = p_care_recipient_id
                 AND c.consent_type = 'PHOTO_CAPTURE' AND c.revoked_at IS NULL);
END $$;
REVOKE ALL ON FUNCTION public.app_residential_photo_eligibility(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_residential_photo_eligibility(uuid, uuid) TO app_runtime;
