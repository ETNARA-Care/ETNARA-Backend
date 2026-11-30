-- Reversión de 181 (hogares: avisos de discrepancia y una sola vía de asistencia). Ejecutar como propietario de las
-- migraciones, solo con autorización expresa. Se NIEGA si ya existe alguna alerta de los tipos nuevos (late,
-- early_leave, absence, open_session): son registros de asistencia, que no se borran. Sin ellas, deja el esquema como en
-- la 180 (record_punch_alerts vuelve al texto de la 175). Los avisos ya enviados (notifications) se conservan.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM attendance_alerts WHERE kind IN ('late', 'early_leave', 'absence', 'open_session', 'absence_cleared')) THEN
    RAISE EXCEPTION 'ROLLBACK_181_REFUSED: hay alertas de tardanza, salida anticipada, ausencia o sesión sin cerrar; revisar antes de revertir';
  END IF;
END;
$$;
DROP TRIGGER IF EXISTS shifts_residential_punches_target ON shifts;
DROP FUNCTION IF EXISTS public.app_residential_shift_target_guard();
DROP TRIGGER IF EXISTS verification_events_residential_punches ON verification_events;
DROP FUNCTION IF EXISTS public.app_residential_verification_guard();
DROP FUNCTION IF EXISTS public.app_attendance_scan_discrepancies(timestamptz);
-- Tras un ponche: fuera del perímetro → alerta (una por ponche); 3 o más fuera en 7 días → reincidencia (una por día).
-- Solo la persona del ponche o la administración de su hogar, en la organización de la sesión.
CREATE OR REPLACE FUNCTION public.app_attendance_record_punch_alerts(p_punch_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org uuid := NULLIF(current_setting('app.current_org_id', true), '')::uuid;
  v_user uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  p record;
  v_id uuid;
  v_count integer := 0;
BEGIN
  SELECT * INTO p FROM attendance_punches x WHERE x.id = p_punch_id AND x.organization_id = v_org;
  IF NOT FOUND OR (p.user_id <> v_user AND NOT public.app_is_org_manager()) THEN
    RAISE EXCEPTION 'ATTENDANCE_NOT_AUTHORIZED' USING ERRCODE = 'P0001';
  END IF;
  IF p.location_status <> 'outside' THEN RETURN 0; END IF;
  INSERT INTO attendance_alerts (organization_id, location_id, kind, user_id, organization_worker_membership_id, punch_id, alert_key)
  VALUES (p.organization_id, p.location_id, 'outside_perimeter', p.user_id, p.organization_worker_membership_id, p.id, p.id::text)
  ON CONFLICT (organization_id, kind, alert_key) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NOT NULL THEN
    PERFORM public.app_attendance_notify_managers(p.organization_id, 'ATTENDANCE_REVIEW_NEEDED', v_id);
    v_count := v_count + 1; v_id := NULL;
  END IF;
  IF (SELECT count(*) FROM attendance_punches x WHERE x.user_id = p.user_id AND x.location_id = p.location_id
        AND x.location_status = 'outside' AND x.effective_at > p.effective_at - interval '7 days' AND x.effective_at <= p.effective_at) >= 3 THEN
    INSERT INTO attendance_alerts (organization_id, location_id, kind, user_id, organization_worker_membership_id, punch_id, alert_key)
    VALUES (p.organization_id, p.location_id, 'recidivism', p.user_id, p.organization_worker_membership_id, p.id,
            p.user_id::text || ':' || p.location_id::text || ':' || to_char(p.effective_at AT TIME ZONE 'America/Puerto_Rico', 'YYYY-MM-DD'))
    ON CONFLICT (organization_id, kind, alert_key) DO NOTHING RETURNING id INTO v_id;
    IF v_id IS NOT NULL THEN
      PERFORM public.app_attendance_notify_managers(p.organization_id, 'ATTENDANCE_ALERT', v_id);
      v_count := v_count + 1;
    END IF;
  END IF;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.app_attendance_record_punch_alerts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_attendance_record_punch_alerts(uuid) TO app_runtime;
DROP FUNCTION IF EXISTS public.app_residential_shift_punch_mode(uuid);
DROP FUNCTION IF EXISTS public.app_residential_punch_mode_internal(uuid);
DROP FUNCTION IF EXISTS public.app_attendance_notices_since_internal(uuid);
DROP FUNCTION IF EXISTS public.app_attendance_policy_internal(uuid);
ALTER TABLE attendance_alerts DROP CONSTRAINT IF EXISTS attendance_alerts_kind_check;
ALTER TABLE attendance_alerts ADD CONSTRAINT attendance_alerts_kind_check CHECK (kind IN ('outside_perimeter', 'recidivism', 'long_session', 'attempts_blocked'));
DELETE FROM schema_migrations WHERE filename = '181_residential_attendance_discrepancy_notices.sql';
COMMIT;
