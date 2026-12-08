-- Reversión de la 195: vuelve el límite de franjas de disponibilidad a 14 (cuerpo idéntico al de la 190).
-- Se niega si algún cuidador tiene más de 14 franjas, salvo SET etnara.rollback_195_confirm = 'RECORTAR_FRANJAS_195',
-- en cuyo caso conserva las 14 primeras de cada cuidador (por día y hora de inicio) y borra el resto.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.caregiver_availability_slots GROUP BY worker_id HAVING count(*) > 14)
     AND coalesce(current_setting('etnara.rollback_195_confirm', true), '') <> 'RECORTAR_FRANJAS_195' THEN
    RAISE EXCEPTION '195 rollback: some caregivers have more than 14 slots; SET etnara.rollback_195_confirm = ''RECORTAR_FRANJAS_195'' to trim';
  END IF;
END $$;
DELETE FROM public.caregiver_availability_slots s
 USING (SELECT id, row_number() OVER (PARTITION BY worker_id ORDER BY weekday, start_time) rn FROM public.caregiver_availability_slots) r
 WHERE s.id = r.id AND r.rn > 14;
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
    v_limit := 14;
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
DELETE FROM public.schema_migrations WHERE filename = '195_caregiver_availability_21_slots.sql';
COMMIT;
