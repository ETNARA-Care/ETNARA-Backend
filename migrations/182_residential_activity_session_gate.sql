-- 182 · Hogares: con HOGAR_PONCHES, las actividades de los residentes exigen una sesión de asistencia abierta.
--
-- Defecto (prueba física en TestA, 29-nov): después de ponchar la salida, la cuidadora seguía viendo a sus
-- residentes asignados y podía registrar actividades nuevas. Causa: el acceso a un residente en un hogar (176) sale
-- solo de la asignación y de la cobertura del turno (hasta su fin programado); los ponches (174) no intervenían.
--
-- Cambio (solo hogares, solo turnos en modo de ponches de la 181, es decir, con HOGAR_PONCHES encendido):
--   1. El acceso «ahora» a un residente (app_residential_user_has_recipient_now: «Mis residentes», la lectura del
--      residente, la ventana de mensajes y la escritura de actividades por la RLS) exige además una sesión de
--      asistencia abierta de esa persona en ese turno: su último ponche de entrada o de salida es una entrada.
--      Al ponchar la salida deja de ver a esos residentes; al volver a ponchar la entrada los vuelve a ver, si su
--      asignación sigue vigente.
--   2. Una actividad registrada sin conexión durante una sesión válida y enviada después de ponchar la salida
--      (cola del teléfono) se sigue aceptando: política de INSERT propia, solo con el identificador del registro del
--      teléfono, y solo si a la hora de la actividad había a la vez una asignación del residente y una sesión abierta
--      (ni antes de la entrada ni después de la salida), en las últimas 24 h y nunca en el futuro.
--   3. app_residential_care_event_check: lo que la aplicación necesita para decidir y explicar el rechazo.
--   4. Control: toda actividad cuya sesión ya está cerrada al llegar (la sincronización del punto 2, también si la
--      persona volvió a ponchar la entrada después: registro tardío de la sesión anterior) genera una
--      alerta de asistencia «activity_after_punch_out» para la administración, una por salida (el aviso existente
--      ATTENDANCE_ALERT). La excepción no puede distinguir un envío sin conexión real de uno preparado a mano después
--      de la salida; por eso tiene límites estrictos (punto 2) y queda siempre a la vista de la administración.
-- Límites de la excepción (documentados en el PR): solo la propia persona, con su sesión de la aplicación; solo
-- residentes que tenía asignados a esa hora; solo dentro de su propia sesión (nunca antes de la entrada ni después de
-- la salida); solo con el identificador del teléfono; nunca en el futuro; nunca de más de 24 h; y además solo mientras
-- el turno está vigente para ella (después del fin programado el turno deja de estar visible y se rechaza). Sin aviso
-- a la familia (lo que se registró tarde no se anuncia como nuevo).
-- No cambia: agencias, independientes, hogares sin HOGAR_PONCHES, turnos tradicionales anteriores al encendido
-- (181), las actividades ya registradas (su lectura por la autora, la administración y la familia), los ponches.
-- No borra ni modifica datos.

-- 1. ¿Había una sesión de asistencia abierta a esa hora? Cálculo interno, sin permiso para app_runtime.
-- La misma regla que el estado de la sesión de la aplicación: cierra una salida de la sesión o una salida manual de
-- la administración; una salida sin sesión (orden imposible) no cierra nada. Pausas y comidas no la cierran.
CREATE OR REPLACE FUNCTION public.app_residential_session_open_at_internal(p_shift_id uuid, p_membership_id uuid, p_at timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public
AS $$
  SELECT COALESCE((
    SELECT p.punch_type = 'in'
    FROM attendance_punches p
    WHERE p.shift_id = p_shift_id AND p.organization_worker_membership_id = p_membership_id
      AND p.effective_at <= p_at
      AND (p.punch_type = 'in' OR (p.punch_type = 'out' AND (p.session_in_punch_id IS NOT NULL OR p.origin = 'manual')))
    ORDER BY p.effective_at DESC, (p.punch_type = 'out') DESC, p.server_received_at DESC, p.id DESC
    LIMIT 1), false)
$$;
REVOKE ALL ON FUNCTION public.app_residential_session_open_at_internal(uuid, uuid, timestamptz) FROM PUBLIC;

-- Puerta de asistencia: sin modo de ponches, nada cambia; con él, hace falta la sesión abierta a esa hora.
CREATE OR REPLACE FUNCTION public.app_residential_activity_gate_internal(p_shift_id uuid, p_membership_id uuid, p_at timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public
AS $$
  SELECT NOT public.app_residential_punch_mode_internal(p_shift_id)
      OR public.app_residential_session_open_at_internal(p_shift_id, p_membership_id, p_at)
$$;
REVOKE ALL ON FUNCTION public.app_residential_activity_gate_internal(uuid, uuid, timestamptz) FROM PUBLIC;

-- Asignación del residente a esa persona en ese turno a una hora dada (la misma regla que la 176 para «ahora»).
CREATE OR REPLACE FUNCTION public.app_residential_assignment_at_internal(p_shift_id uuid, p_membership_id uuid, p_care_recipient_id uuid, p_at timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM shift_resident_assignments x
    JOIN shifts s ON s.id = x.shift_id AND s.organization_id = x.organization_id
    JOIN organization_worker_memberships m ON m.id = x.organization_worker_membership_id AND m.status = 'active'
    CROSS JOIN LATERAL public.app_residential_coverage_bounds_internal(s.id, x.organization_worker_membership_id) c
    WHERE x.shift_id = p_shift_id AND x.organization_worker_membership_id = p_membership_id AND x.care_recipient_id = p_care_recipient_id
      AND s.status::text <> 'cancelled'
      AND EXISTS (SELECT 1 FROM assignments a WHERE a.shift_id = s.id AND a.organization_worker_membership_id = x.organization_worker_membership_id
                    AND a.response_status = 'accepted')
      AND x.effective_from <= p_at AND p_at < LEAST(COALESCE(x.effective_until, c.cov_end), c.cov_end))
$$;
REVOKE ALL ON FUNCTION public.app_residential_assignment_at_internal(uuid, uuid, uuid, timestamptz) FROM PUBLIC;

-- ¿Se cerró la sesión de esa hora? Hay una salida (de la sesión o manual) entre la hora de la actividad y ahora. Así una
-- actividad de una sesión ANTERIOR sigue siendo tardía aunque la persona haya vuelto a ponchar la entrada.
CREATE OR REPLACE FUNCTION public.app_residential_session_closed_since_internal(p_shift_id uuid, p_membership_id uuid, p_at timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM attendance_punches p
    WHERE p.shift_id = p_shift_id AND p.organization_worker_membership_id = p_membership_id
      AND p.punch_type = 'out' AND (p.session_in_punch_id IS NOT NULL OR p.origin = 'manual')
      AND p.effective_at >= p_at AND p.effective_at <= now())
$$;
REVOKE ALL ON FUNCTION public.app_residential_session_closed_since_internal(uuid, uuid, timestamptz) FROM PUBLIC;

-- 2. Acceso «ahora» (176) con la puerta de asistencia; el resto, idéntico.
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
      -- 182: con HOGAR_PONCHES, solo con la sesión de asistencia abierta ahora.
      AND public.app_residential_activity_gate_internal(s.id, x.organization_worker_membership_id, now())
  )
$$;
REVOKE ALL ON FUNCTION public.app_residential_user_has_recipient_now(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_residential_user_has_recipient_now(uuid, uuid, uuid) TO app_runtime;

-- 3. Para la aplicación: el turno es del establecimiento, está en modo de ponches, y a la hora de la actividad la
-- persona de la sesión tenía (y ahora tiene) la asignación y la sesión abierta. Solo la organización de la sesión.
CREATE OR REPLACE FUNCTION public.app_residential_care_event_check(p_shift_id uuid, p_care_recipient_id uuid, p_at timestamptz)
RETURNS TABLE (is_residential boolean, punch_mode boolean, assigned_at boolean, session_at boolean, session_now boolean, late boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org uuid := NULLIF(current_setting('app.current_org_id', true), '')::uuid;
  v_user uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  v_owm uuid;
BEGIN
  is_residential := EXISTS (SELECT 1 FROM shifts s JOIN establishment_technical_rooms t ON t.room_id = s.room_id
                            WHERE s.id = p_shift_id AND s.organization_id = v_org);
  punch_mode := is_residential AND public.app_residential_punch_mode_internal(p_shift_id);
  assigned_at := false; session_at := false; session_now := false; late := false;
  IF punch_mode THEN
    SELECT m.id INTO v_owm FROM assignments a
      JOIN organization_worker_memberships m ON m.id = a.organization_worker_membership_id AND m.status = 'active'
      JOIN workers w ON w.id = m.worker_id AND w.user_id = v_user
     WHERE a.shift_id = p_shift_id AND a.organization_id = v_org AND a.response_status = 'accepted' LIMIT 1;
    IF v_owm IS NOT NULL THEN
      assigned_at := public.app_residential_assignment_at_internal(p_shift_id, v_owm, p_care_recipient_id, p_at);
      session_at := public.app_residential_session_open_at_internal(p_shift_id, v_owm, p_at);
      session_now := public.app_residential_session_open_at_internal(p_shift_id, v_owm, now());
      late := public.app_residential_session_closed_since_internal(p_shift_id, v_owm, p_at);
    END IF;
  END IF;
  RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION public.app_residential_care_event_check(uuid, uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_residential_care_event_check(uuid, uuid, timestamptz) TO app_runtime;

-- 4. Sincronización legítima: una actividad del teléfono (con su identificador) registrada durante una sesión válida.
CREATE OR REPLACE FUNCTION public.app_residential_care_event_sync_ok(p_shift_id uuid, p_care_recipient_id uuid, p_membership_id uuid,
                                                                     p_occurred_at timestamptz, p_client_event_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT p_client_event_id IS NOT NULL AND p_occurred_at IS NOT NULL
     AND p_occurred_at <= now() AND p_occurred_at > now() - interval '24 hours'
     AND EXISTS (SELECT 1 FROM organization_worker_memberships m JOIN workers w ON w.id = m.worker_id
                 JOIN shifts s ON s.id = p_shift_id AND s.organization_id = m.organization_id
                 WHERE m.id = p_membership_id AND m.status = 'active'
                   AND m.organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
                   AND w.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)
     AND public.app_residential_punch_mode_internal(p_shift_id)
     AND public.app_residential_assignment_at_internal(p_shift_id, p_membership_id, p_care_recipient_id, p_occurred_at)
     AND public.app_residential_session_open_at_internal(p_shift_id, p_membership_id, p_occurred_at)
$$;
REVOKE ALL ON FUNCTION public.app_residential_care_event_sync_ok(uuid, uuid, uuid, timestamptz, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_residential_care_event_sync_ok(uuid, uuid, uuid, timestamptz, uuid) TO app_runtime;

DROP POLICY IF EXISTS care_events_residential_session_sync ON care_events;
CREATE POLICY care_events_residential_session_sync ON care_events FOR INSERT WITH CHECK (
  organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  AND public.app_residential_care_event_sync_ok(shift_id, care_recipient_id, organization_worker_membership_id, occurred_at, client_event_id)
);

-- 5. Alerta para la administración cuando una actividad llega con la sesión ya cerrada (control de la excepción).
ALTER TABLE attendance_alerts DROP CONSTRAINT IF EXISTS attendance_alerts_kind_check;
ALTER TABLE attendance_alerts ADD CONSTRAINT attendance_alerts_kind_check CHECK (kind IN (
  'outside_perimeter', 'recidivism', 'long_session', 'attempts_blocked', 'late', 'early_leave', 'absence', 'open_session', 'absence_cleared',
  'activity_after_punch_out'));

CREATE OR REPLACE FUNCTION public.app_residential_care_event_after_session_alert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  o record;
  v_id uuid;
BEGIN
  IF NEW.shift_id IS NULL OR NOT EXISTS (SELECT 1 FROM shifts s JOIN establishment_technical_rooms t ON t.room_id = s.room_id WHERE s.id = NEW.shift_id) THEN
    RETURN NULL;
  END IF;
  -- Tardía = la sesión de la hora de la actividad ya se cerró (aunque ahora haya otra sesión abierta).
  IF NOT public.app_residential_punch_mode_internal(NEW.shift_id) THEN
    RETURN NULL;
  END IF;
  -- La salida que cerró la sesión en la que dice haberse registrado la actividad.
  SELECT p.id, p.location_id, p.user_id INTO o FROM attendance_punches p
   WHERE p.shift_id = NEW.shift_id AND p.organization_worker_membership_id = NEW.organization_worker_membership_id
     AND p.punch_type = 'out' AND (p.session_in_punch_id IS NOT NULL OR p.origin = 'manual')
     AND p.effective_at >= NEW.occurred_at AND p.effective_at <= now()
   ORDER BY p.effective_at ASC LIMIT 1;
  IF o.id IS NULL THEN RETURN NULL; END IF;
  INSERT INTO attendance_alerts (organization_id, location_id, kind, user_id, organization_worker_membership_id, punch_id, alert_key)
  VALUES (NEW.organization_id, o.location_id, 'activity_after_punch_out', o.user_id, NEW.organization_worker_membership_id, o.id, o.id::text)
  ON CONFLICT (organization_id, kind, alert_key) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NOT NULL THEN
    PERFORM public.app_attendance_notify_managers(NEW.organization_id, 'ATTENDANCE_ALERT', v_id);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.app_residential_care_event_after_session_alert() FROM PUBLIC;
DROP TRIGGER IF EXISTS care_events_residential_after_session_alert ON care_events;
CREATE TRIGGER care_events_residential_after_session_alert AFTER INSERT ON care_events
  FOR EACH ROW EXECUTE FUNCTION public.app_residential_care_event_after_session_alert();
