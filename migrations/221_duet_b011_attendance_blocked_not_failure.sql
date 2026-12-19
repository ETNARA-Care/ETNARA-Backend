-- 221 · DUET-B-011 (absorbe B-031): una sola persona ya no puede bloquear los ponches de todo un hogar.
--
-- Defecto (desde 173): app_attendance_failed_attempts contaba como fallo todo intento que no fuera 'current' o
-- 'transition', también los 'blocked'. Con 5 fallos propios, cada intento siguiente de esa persona ya era 'blocked',
-- sumaba al establecimiento y, con unas 30 peticiones en 15 minutos, bloqueaba a todo el personal del hogar.
--
-- Corrección: un intento 'blocked' no es un fallo nuevo. No cuenta para la persona ni para el establecimiento. Se
-- sigue guardando (y alertando) igual que antes. Los límites no cambian: 5 fallos por persona y 30 por establecimiento
-- cada 15 minutos. Una persona aporta como mucho 5 fallos al establecimiento, y el límite del establecimiento sigue
-- frenando a muchas personas distintas.
-- Misma firma, SECURITY DEFINER, search_path y permisos (CREATE OR REPLACE los conserva; se repiten por claridad).
-- Sin cambios de esquema ni de datos. Riesgo: bajo. Reversión: ops/221_duet_b011_attendance_blocked_not_failure.rollback.sql

CREATE OR REPLACE FUNCTION public.app_attendance_failed_attempts(p_location_id uuid)
RETURNS TABLE (user_failed integer, location_failed integer)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org uuid := NULLIF(current_setting('app.current_org_id', true), '')::uuid;
  v_user uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
BEGIN
  IF v_org IS NULL OR v_user IS NULL OR NOT EXISTS (
       SELECT 1 FROM organization_memberships m WHERE m.organization_id = v_org AND m.user_id = v_user AND m.status = 'active') THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT
    (SELECT count(*)::integer FROM attendance_code_attempts a WHERE a.user_id = v_user AND a.organization_id = v_org
        AND a.attempted_at > now() - interval '15 minutes' AND a.outcome NOT IN ('current', 'transition', 'blocked')),
    (SELECT count(*)::integer FROM attendance_code_attempts a WHERE a.location_id = p_location_id AND a.organization_id = v_org
        AND a.attempted_at > now() - interval '15 minutes' AND a.outcome NOT IN ('current', 'transition', 'blocked'));
END;
$$;
REVOKE ALL ON FUNCTION public.app_attendance_failed_attempts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_attendance_failed_attempts(uuid) TO app_runtime;
