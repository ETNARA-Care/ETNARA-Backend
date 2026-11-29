-- 181 · Hogares: avisos de discrepancia de asistencia y una sola vía de asistencia con HOGAR_PONCHES. 28-nov-2026.
-- Autorizado por Rafa el 28-nov-2026 (alcance mínimo revisado: claude/hogares-asistencia-alcance-minimo-revisado-28nov.md).
--
-- Aditiva. Reutiliza attendance_alerts, su deduplicación (UNIQUE organization_id, kind, alert_key) y el aviso existente
-- a la administración (app_attendance_notify_managers, ATTENDANCE_ALERT). No cambia la estructura de shifts ni de
-- verification_events, ni el guardián de estados de turnos (154). No borra nada.
--
--   1. Cuatro tipos de alerta más: tardanza (late), salida anticipada (early_leave), ausencia (absence) y sesión sin
--      cerrar (open_session). Una por turno, persona y tipo (alert_key = turno:membresía). Nunca bloquean: solo avisan.
--      * late, al ponchar: la primera entrada (no manual) de la persona en el turno, después de inicio + tolerancia.
--      * absence, early_leave y open_session, en el trabajo programado (cada 15 min), con las tolerancias del
--        establecimiento (última política o 10/10/60): sin entrada pasado inicio + tolerancia de ausencia; última salida
--        antes de fin − tolerancia de salida, una vez terminado el turno y sin sesión abierta (así varias sesiones no
--        dan falsos avisos); sesión abierta pasado fin + tolerancia de ausencia.
--      * Límites de cada persona con app_residential_coverage_bounds_internal (sustituciones y turnos nocturnos).
--      * Sin avisos de turnos históricos: solo turnos que empiezan después del último encendido de HOGAR_PONCHES en esa
--        organización y en las últimas 48 h.
--      * Aclaración (absence_cleared): si después llega (sin conexión) una entrada registrada antes de cumplirse la
--        tolerancia de ausencia, se avisa de que la ausencia queda aclarada. La alerta de ausencia no se borra (historial).
--   2. Con HOGAR_PONCHES encendido en un hogar, una sola vía de asistencia (también contra app_runtime directo):
--      * no se registra «Comenzar turno» (check_in de verification_events), tampoco por corrección u override; cerrar una
--        visita abierta antes de encender sigue permitido;
--      * los turnos tradicionales (no del establecimiento) creados ANTES del último encendido conservan «Comenzar /
--        Finalizar» hasta su fin: ningún turno futuro queda inutilizable; desde el encendido ya no se pueden crear;
--      * todo turno nuevo (o al cambiar su destino) debe ser del establecimiento (habitación técnica), que es el que
--        admite ponches: desde el calendario o desde «Turnos» eligiendo el establecimiento.
--      Agencias, independientes y hogares con HOGAR_PONCHES apagado: sin cambios.
-- Reversión: ops/181_residential_attendance_discrepancy_notices.rollback.sql.

-- 1. Tipos de alerta -------------------------------------------------------------------------------------------------
ALTER TABLE attendance_alerts DROP CONSTRAINT IF EXISTS attendance_alerts_kind_check;
ALTER TABLE attendance_alerts ADD CONSTRAINT attendance_alerts_kind_check CHECK (kind IN (
  'outside_perimeter', 'recidivism', 'long_session', 'attempts_blocked', 'late', 'early_leave', 'absence', 'open_session', 'absence_cleared'));

-- 2. Política vigente del establecimiento (minutos), o la de por defecto. Cálculo interno, sin permiso para app_runtime.
CREATE OR REPLACE FUNCTION public.app_attendance_policy_internal(p_location_id uuid)
RETURNS TABLE (late_tolerance_minutes integer, early_leave_tolerance_minutes integer, absence_after_minutes integer)
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public
AS $$
  SELECT COALESCE(p.late_tolerance_minutes, 10)::integer, COALESCE(p.early_leave_tolerance_minutes, 10)::integer, COALESCE(p.absence_after_minutes, 60)::integer
  FROM (SELECT 1) one
  LEFT JOIN LATERAL (SELECT x.late_tolerance_minutes, x.early_leave_tolerance_minutes, x.absence_after_minutes FROM attendance_policies x
                     WHERE x.location_id = p_location_id ORDER BY x.version DESC LIMIT 1) p ON true
$$;
REVOKE ALL ON FUNCTION public.app_attendance_policy_internal(uuid) FROM PUBLIC;

-- Desde cuándo cuentan los avisos de una organización: el último encendido de HOGAR_PONCHES (nunca turnos de antes).
CREATE OR REPLACE FUNCTION public.app_attendance_notices_since_internal(p_organization_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public
AS $$
  SELECT max(e.occurred_at) FROM organization_feature_events e
  WHERE e.organization_id = p_organization_id AND e.feature_code = 'HOGAR_PONCHES' AND e.enabled
$$;
REVOKE ALL ON FUNCTION public.app_attendance_notices_since_internal(uuid) FROM PUBLIC;

-- ¿Se registra este turno solo con ponches? Hogar con HOGAR_PONCHES encendido y turno del establecimiento, o creado
-- desde el último encendido. Un turno tradicional creado antes conserva «Comenzar / Finalizar» (nunca queda inutilizable).
CREATE OR REPLACE FUNCTION public.app_residential_punch_mode_internal(p_shift_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public
AS $$
  SELECT COALESCE((
    SELECT o.organization_type = 'RESIDENTIAL_CARE_HOME'
       AND public.app_org_feature_enabled(s.organization_id, 'HOGAR_PONCHES')
       AND ((s.room_id IS NOT NULL AND EXISTS (SELECT 1 FROM establishment_technical_rooms t WHERE t.room_id = s.room_id))
            OR s.created_at >= COALESCE(public.app_attendance_notices_since_internal(s.organization_id), '-infinity'::timestamptz))
    FROM shifts s JOIN organizations o ON o.id = s.organization_id WHERE s.id = p_shift_id), false)
$$;
REVOKE ALL ON FUNCTION public.app_residential_punch_mode_internal(uuid) FROM PUBLIC;

-- Para la aplicación: solo turnos de la organización activa de la sesión.
CREATE OR REPLACE FUNCTION public.app_residential_shift_punch_mode(p_shift_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (SELECT 1 FROM shifts s WHERE s.id = p_shift_id
                   AND s.organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
     AND public.app_residential_punch_mode_internal(p_shift_id)
$$;
REVOKE ALL ON FUNCTION public.app_residential_shift_punch_mode(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_residential_shift_punch_mode(uuid) TO app_runtime;

-- 3. Tras un ponche: lo de la 175 (fuera del perímetro, reincidencia) y, ahora, la tardanza ------------------------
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
  b record;
  pol record;
  v_id uuid;
  v_count integer := 0;
BEGIN
  SELECT * INTO p FROM attendance_punches x WHERE x.id = p_punch_id AND x.organization_id = v_org;
  IF NOT FOUND OR (p.user_id <> v_user AND NOT public.app_is_org_manager()) THEN
    RAISE EXCEPTION 'ATTENDANCE_NOT_AUTHORIZED' USING ERRCODE = 'P0001';
  END IF;
  IF p.location_status = 'outside' THEN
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
        v_count := v_count + 1; v_id := NULL;
      END IF;
    END IF;
  END IF;
  -- 181: tardanza. Solo la primera entrada de la persona en el turno (las siguientes sesiones no cuentan), nunca un
  -- ponche manual de la administración, con la hora efectiva (sin conexión: la declarada) y la tolerancia vigente.
  IF p.punch_type = 'in' AND p.origin <> 'manual'
     AND NOT EXISTS (SELECT 1 FROM attendance_punches o WHERE o.shift_id = p.shift_id AND o.organization_worker_membership_id = p.organization_worker_membership_id
                       AND o.punch_type = 'in' AND o.id <> p.id AND (o.effective_at < p.effective_at OR (o.effective_at = p.effective_at AND o.id < p.id))) THEN
    SELECT * INTO b FROM public.app_residential_coverage_bounds_internal(p.shift_id, p.organization_worker_membership_id);
    SELECT * INTO pol FROM public.app_attendance_policy_internal(p.location_id);
    IF b.cov_end > b.cov_start AND p.effective_at > b.cov_start + make_interval(mins => pol.late_tolerance_minutes) THEN
      INSERT INTO attendance_alerts (organization_id, location_id, kind, user_id, organization_worker_membership_id, punch_id, alert_key)
      VALUES (p.organization_id, p.location_id, 'late', p.user_id, p.organization_worker_membership_id, p.id,
              p.shift_id::text || ':' || p.organization_worker_membership_id::text)
      ON CONFLICT (organization_id, kind, alert_key) DO NOTHING RETURNING id INTO v_id;
      IF v_id IS NOT NULL THEN
        PERFORM public.app_attendance_notify_managers(p.organization_id, 'ATTENDANCE_ALERT', v_id);
        v_count := v_count + 1; v_id := NULL;
      END IF;
    END IF;
  END IF;
  -- 181: aclaración de ausencia. Una entrada (sin conexión) registrada antes de cumplirse la tolerancia de ausencia
  -- llega cuando el aviso de ausencia ya salió: se avisa de que queda aclarada. Nada se borra.
  IF p.punch_type = 'in' AND EXISTS (SELECT 1 FROM attendance_alerts x WHERE x.organization_id = p.organization_id AND x.kind = 'absence'
                                      AND x.alert_key = p.shift_id::text || ':' || p.organization_worker_membership_id::text) THEN
    SELECT * INTO b FROM public.app_residential_coverage_bounds_internal(p.shift_id, p.organization_worker_membership_id);
    SELECT * INTO pol FROM public.app_attendance_policy_internal(p.location_id);
    IF p.effective_at < b.cov_start + make_interval(mins => pol.absence_after_minutes) THEN
      INSERT INTO attendance_alerts (organization_id, location_id, kind, user_id, organization_worker_membership_id, punch_id, alert_key)
      VALUES (p.organization_id, p.location_id, 'absence_cleared', p.user_id, p.organization_worker_membership_id, p.id,
              p.shift_id::text || ':' || p.organization_worker_membership_id::text)
      ON CONFLICT (organization_id, kind, alert_key) DO NOTHING RETURNING id INTO v_id;
      IF v_id IS NOT NULL THEN
        PERFORM public.app_attendance_notify_managers(p.organization_id, 'ATTENDANCE_ALERT', v_id);
        v_count := v_count + 1;
      END IF;
    END IF;
  END IF;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.app_attendance_record_punch_alerts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_attendance_record_punch_alerts(uuid) TO app_runtime;

-- 4. Trabajo programado: ausencia, salida anticipada y sesión sin cerrar ---------------------------------------------
CREATE OR REPLACE FUNCTION public.app_attendance_scan_discrepancies(p_now timestamptz)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  r record;
  v_kind text;
  v_punch uuid;
  v_id uuid;
  v_count integer := 0;
BEGIN
  FOR r IN
    WITH cand AS (
      SELECT s.organization_id, t.location_id, s.id AS shift_id, a.organization_worker_membership_id AS membership_id, w.user_id,
             b.cov_start, b.cov_end, pol.late_tolerance_minutes, pol.early_leave_tolerance_minutes, pol.absence_after_minutes
      FROM shifts s
      JOIN establishment_technical_rooms t ON t.room_id = s.room_id AND t.organization_id = s.organization_id
      JOIN assignments a ON a.shift_id = s.id AND a.organization_id = s.organization_id AND a.response_status = 'accepted'
      JOIN organization_worker_memberships m ON m.id = a.organization_worker_membership_id
      JOIN workers w ON w.id = m.worker_id
      CROSS JOIN LATERAL public.app_residential_coverage_bounds_internal(s.id, a.organization_worker_membership_id) b
      CROSS JOIN LATERAL public.app_attendance_policy_internal(t.location_id) pol
      WHERE s.status::text <> 'cancelled'
        AND EXISTS (SELECT 1 FROM organizations o WHERE o.id = s.organization_id AND o.organization_type = 'RESIDENTIAL_CARE_HOME')
        AND public.app_org_feature_enabled(s.organization_id, 'HOGAR_PONCHES')
        AND b.cov_end > b.cov_start
        AND b.cov_start > p_now - interval '48 hours'
        AND b.cov_start >= COALESCE(public.app_attendance_notices_since_internal(s.organization_id), p_now)
        AND b.cov_start <= p_now
    ),
    st AS (
      SELECT c.*,
        (SELECT i.id FROM attendance_punches i WHERE i.shift_id = c.shift_id AND i.organization_worker_membership_id = c.membership_id
           AND i.punch_type = 'in' ORDER BY i.effective_at, i.id LIMIT 1) AS first_in,
        -- Sesión abierta: una entrada sin salida de su sesión ni salida manual posterior (igual que la alerta de 16 h).
        (SELECT i.id FROM attendance_punches i WHERE i.shift_id = c.shift_id AND i.organization_worker_membership_id = c.membership_id
           AND i.punch_type = 'in'
           AND NOT EXISTS (SELECT 1 FROM attendance_punches o WHERE o.session_in_punch_id = i.id AND o.punch_type = 'out')
           AND NOT EXISTS (SELECT 1 FROM attendance_punches o WHERE o.shift_id = i.shift_id AND o.organization_worker_membership_id = i.organization_worker_membership_id
                             AND o.punch_type = 'out' AND o.origin = 'manual' AND o.effective_at > i.effective_at)
           ORDER BY i.effective_at DESC, i.id LIMIT 1) AS open_in,
        (SELECT o.id FROM attendance_punches o WHERE o.shift_id = c.shift_id AND o.organization_worker_membership_id = c.membership_id
           AND o.punch_type = 'out' ORDER BY o.effective_at DESC, o.id DESC LIMIT 1) AS last_out
      FROM cand c
    )
    SELECT st.*, (SELECT o.effective_at FROM attendance_punches o WHERE o.id = st.last_out) AS last_out_at FROM st
  LOOP
    v_kind := NULL; v_punch := NULL;
    IF r.first_in IS NULL THEN
      -- Una visita de agencia comenzada antes de encender los ponches no es una ausencia.
      IF p_now >= r.cov_start + make_interval(mins => r.absence_after_minutes)
         AND NOT EXISTS (SELECT 1 FROM verification_events v WHERE v.shift_id = r.shift_id
                           AND v.organization_worker_membership_id = r.membership_id AND v.event_type = 'check_in') THEN
        v_kind := 'absence';
      END IF;
    ELSIF r.open_in IS NOT NULL THEN
      IF p_now >= r.cov_end + make_interval(mins => r.absence_after_minutes) THEN v_kind := 'open_session'; v_punch := r.open_in; END IF;
    ELSIF r.last_out IS NOT NULL AND p_now >= r.cov_end
          AND r.last_out_at < r.cov_end - make_interval(mins => r.early_leave_tolerance_minutes) THEN
      v_kind := 'early_leave'; v_punch := r.last_out;
    END IF;
    IF v_kind IS NOT NULL THEN
      INSERT INTO attendance_alerts (organization_id, location_id, kind, user_id, organization_worker_membership_id, punch_id, alert_key)
      VALUES (r.organization_id, r.location_id, v_kind, r.user_id, r.membership_id, v_punch, r.shift_id::text || ':' || r.membership_id::text)
      ON CONFLICT (organization_id, kind, alert_key) DO NOTHING RETURNING id INTO v_id;
      IF v_id IS NOT NULL THEN
        PERFORM public.app_attendance_notify_managers(r.organization_id, 'ATTENDANCE_ALERT', v_id);
        v_count := v_count + 1; v_id := NULL;
      END IF;
    END IF;
  END LOOP;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.app_attendance_scan_discrepancies(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_attendance_scan_discrepancies(timestamptz) TO app_runtime;

-- 5. Una sola vía de asistencia con HOGAR_PONCHES --------------------------------------------------------------------
-- «Comenzar turno» (check_in) no se registra en un turno en modo ponches; el cierre (check_out) de una visita abierta, sí.
CREATE OR REPLACE FUNCTION public.app_residential_verification_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.event_type = 'check_in' AND public.app_residential_punch_mode_internal(NEW.shift_id) THEN
    RAISE EXCEPTION 'RESIDENTIAL_USE_PUNCHES' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.app_residential_verification_guard() FROM PUBLIC;
DROP TRIGGER IF EXISTS verification_events_residential_punches ON verification_events;
CREATE TRIGGER verification_events_residential_punches BEFORE INSERT ON verification_events
  FOR EACH ROW EXECUTE FUNCTION public.app_residential_verification_guard();

-- Turnos nuevos (o con destino cambiado) de un hogar con ponches: solo del establecimiento (habitación técnica).
CREATE OR REPLACE FUNCTION public.app_residential_shift_target_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  -- Un cambio que no toca el destino (por ejemplo, el estado al cerrar una visita anterior) no se revisa.
  IF TG_OP = 'UPDATE' AND NEW.room_id IS NOT DISTINCT FROM OLD.room_id AND NEW.care_recipient_id IS NOT DISTINCT FROM OLD.care_recipient_id THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM organizations o WHERE o.id = NEW.organization_id AND o.organization_type = 'RESIDENTIAL_CARE_HOME') AND public.app_org_feature_enabled(NEW.organization_id, 'HOGAR_PONCHES')
     AND NOT (NEW.room_id IS NOT NULL AND public.app_is_technical_room(NEW.room_id)) THEN
    RAISE EXCEPTION 'RESIDENTIAL_USE_ESTABLISHMENT_SHIFT' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.app_residential_shift_target_guard() FROM PUBLIC;
DROP TRIGGER IF EXISTS shifts_residential_punches_target ON shifts;
CREATE TRIGGER shifts_residential_punches_target BEFORE INSERT OR UPDATE OF room_id, care_recipient_id ON shifts
  FOR EACH ROW EXECUTE FUNCTION public.app_residential_shift_target_guard();
