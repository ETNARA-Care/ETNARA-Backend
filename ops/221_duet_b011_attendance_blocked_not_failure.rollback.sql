-- Reversión de 221 (DUET-B-011): devuelve app_attendance_failed_attempts a la definición de 173, en la que los intentos
-- 'blocked' cuentan como fallo. Solo con autorización expresa: reabre DUET-B-011. Ejecutar como propietario de las
-- migraciones.
BEGIN;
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
        AND a.attempted_at > now() - interval '15 minutes' AND a.outcome NOT IN ('current', 'transition')),
    (SELECT count(*)::integer FROM attendance_code_attempts a WHERE a.location_id = p_location_id AND a.organization_id = v_org
        AND a.attempted_at > now() - interval '15 minutes' AND a.outcome NOT IN ('current', 'transition'));
END;
$$;
REVOKE ALL ON FUNCTION public.app_attendance_failed_attempts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_attendance_failed_attempts(uuid) TO app_runtime;
DELETE FROM schema_migrations WHERE filename = '221_duet_b011_attendance_blocked_not_failure.sql';
COMMIT;
