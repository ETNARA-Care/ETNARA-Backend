-- Reversión de 182 (hogares: actividades con la sesión de asistencia abierta). Ejecutar como propietario de las
-- migraciones, solo con autorización expresa. Se niega si ya hay alertas de la 182; si no, deja el
-- acceso a residentes como en la 176/181 (por asignación y cobertura, sin mirar los ponches). No borra actividades.
BEGIN;
-- Se niega si ya hay alertas «actividad después de la salida» (no se borran: se conservan para la administración).
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM attendance_alerts WHERE kind = 'activity_after_punch_out') THEN
    RAISE EXCEPTION 'ROLLBACK_182_REFUSED: hay alertas activity_after_punch_out; no se borran';
  END IF;
END $$;
DROP TRIGGER IF EXISTS care_events_residential_after_session_alert ON care_events;
DROP FUNCTION IF EXISTS public.app_residential_care_event_after_session_alert();
ALTER TABLE attendance_alerts DROP CONSTRAINT IF EXISTS attendance_alerts_kind_check;
ALTER TABLE attendance_alerts ADD CONSTRAINT attendance_alerts_kind_check CHECK (kind IN (
  'outside_perimeter', 'recidivism', 'long_session', 'attempts_blocked', 'late', 'early_leave', 'absence', 'open_session', 'absence_cleared'));
DROP POLICY IF EXISTS care_events_residential_session_sync ON care_events;
DROP FUNCTION IF EXISTS public.app_residential_care_event_sync_ok(uuid, uuid, uuid, timestamptz, uuid);
DROP FUNCTION IF EXISTS public.app_residential_care_event_check(uuid, uuid, timestamptz);
-- Acceso «ahora» exactamente como en la 176.
CREATE OR REPLACE FUNCTION public.app_residential_user_has_recipient_now(p_user_id uuid, p_organization_id uuid, p_care_recipient_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM shift_resident_assignments x
    JOIN shifts s ON s.id = x.shift_id AND s.organization_id = x.organization_id
    JOIN organization_worker_memberships m ON m.id = x.organization_worker_membership_id AND m.status = 'active'
    JOIN workers w ON w.id = m.worker_id AND w.user_id = p_user_id
    JOIN organization_memberships om ON om.user_id = p_user_id AND om.organization_id = x.organization_id AND om.status = 'active'
    CROSS JOIN LATERAL public.app_residential_coverage_bounds_internal(s.id, x.organization_worker_membership_id) c
    WHERE x.organization_id = p_organization_id
      AND x.care_recipient_id = p_care_recipient_id
      AND s.status::text <> 'cancelled'
      AND EXISTS (SELECT 1 FROM assignments a WHERE a.shift_id = s.id AND a.organization_worker_membership_id = x.organization_worker_membership_id
                    AND a.response_status = 'accepted')
      AND x.effective_from <= now()
      AND now() < LEAST(COALESCE(x.effective_until, c.cov_end), c.cov_end)
  )
$$;
REVOKE ALL ON FUNCTION public.app_residential_user_has_recipient_now(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_residential_user_has_recipient_now(uuid, uuid, uuid) TO app_runtime;
DROP FUNCTION IF EXISTS public.app_residential_session_closed_since_internal(uuid, uuid, timestamptz);
DROP FUNCTION IF EXISTS public.app_residential_assignment_at_internal(uuid, uuid, uuid, timestamptz);
DROP FUNCTION IF EXISTS public.app_residential_activity_gate_internal(uuid, uuid, timestamptz);
DROP FUNCTION IF EXISTS public.app_residential_session_open_at_internal(uuid, uuid, timestamptz);
DELETE FROM schema_migrations WHERE filename = '182_residential_activity_session_gate.sql';
COMMIT;
