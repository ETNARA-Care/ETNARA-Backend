-- 195: ETNARA Perfil Profesional · disponibilidad semanal completa (8-dic-2026).
-- Pedido por Rafa el 8-dic-2026: la rejilla de disponibilidad tiene 21 franjas (mañana, tarde y noche × 7 días) y el
-- límite de la 190 era 14. Esta migración sube ese límite a 21.
--
-- Qué hace:
--   * Redefine public.app_caregiver_profile_child_limit() con el MISMO cuerpo de la 190 y un único cambio: el límite de
--     caregiver_availability_slots pasa de 14 a 21. El de worker_experience_entries sigue en 20. Mismos disparadores,
--     misma firma, SECURITY DEFINER, search_path fijo y sin EXECUTE para PUBLIC (la usan solo los disparadores).
--
-- Qué NO hace:
--   * No cambia tablas, políticas, permisos, interruptores ni ninguna otra función.
--   * Nadie fuera del dueño lee la disponibilidad (RLS forzada de la 190): no toca SmartMatch, Hogares, Independientes,
--     agencias ni la elegibilidad.
-- Idempotente. Reversión: ops/195_caregiver_availability_21_slots.rollback.sql.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    RAISE EXCEPTION '195: app_runtime role is required';
  END IF;
  IF to_regprocedure('public.app_caregiver_profile_child_limit()') IS NULL THEN
    RAISE EXCEPTION '195: migration 190 must be applied first';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.app_caregiver_profile_child_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_owner uuid := public.app_profile_owner_worker_id();
  v_limit integer;
  v_count integer;
BEGIN
  -- Mismo rechazo que la RLS si la fila no es del cuidador autenticado: nunca contar ni bloquear filas ajenas.
  IF v_owner IS NULL OR NEW.worker_id IS DISTINCT FROM v_owner THEN
    RAISE EXCEPTION 'new row violates row-level security policy for table "%"', TG_TABLE_NAME USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.worker_professional_profiles AS p WHERE p.worker_id = NEW.worker_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROFESSIONAL_PROFILE_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  IF TG_TABLE_NAME = 'worker_experience_entries' THEN
    v_limit := 20;
    SELECT count(*) INTO v_count FROM public.worker_experience_entries AS e WHERE e.worker_id = NEW.worker_id;
  ELSIF TG_TABLE_NAME = 'caregiver_availability_slots' THEN
    v_limit := 21;
    SELECT count(*) INTO v_count FROM public.caregiver_availability_slots AS s WHERE s.worker_id = NEW.worker_id;
  ELSE
    RAISE EXCEPTION 'UNEXPECTED_TABLE' USING ERRCODE = 'P0001';
  END IF;
  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'PROFILE_LIMIT_REACHED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.app_caregiver_profile_child_limit() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_caregiver_profile_child_limit() FROM app_runtime;

-- Comprobación final (falla cerrada)
DO $$
DECLARE
  v_src text;
BEGIN
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = 'public.app_caregiver_profile_child_limit()'::regprocedure;
  IF v_src !~ 'v_limit := 21;' OR v_src !~ 'v_limit := 20;' OR v_src ~ 'v_limit := 14;' THEN
    RAISE EXCEPTION '195: unexpected limits in app_caregiver_profile_child_limit';
  END IF;
  IF NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = 'public.app_caregiver_profile_child_limit()'::regprocedure)
     OR has_function_privilege('public', 'public.app_caregiver_profile_child_limit()', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_caregiver_profile_child_limit()', 'EXECUTE') THEN
    RAISE EXCEPTION '195: unexpected function security';
  END IF;
  IF (SELECT count(*) FROM pg_trigger t WHERE NOT t.tgisinternal
        AND t.tgfoid = 'public.app_caregiver_profile_child_limit()'::regprocedure) <> 2 THEN
    RAISE EXCEPTION '195: limit triggers missing';
  END IF;
  IF EXISTS (SELECT 1 FROM public.platform_feature_switches s WHERE s.enabled) THEN
    RAISE EXCEPTION '195: every platform switch must stay off';
  END IF;
END $$;
