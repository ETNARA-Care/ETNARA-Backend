-- 225 · Auditoría integral Duet, frente 1 (sobre 200 / B-007).
--
-- DUET-B-010 (la asistencia confía en datos del cliente): una llegada «cerca» con una precisión inverosímil queda para
-- revisión (la ubicación es un indicio, nunca una prueba). Ver la primera sección.
--
-- DUET-A-010 (separación de funciones en finanzas): nadie fija su propia tarifa ni aprueba o disputa su propia hoja,
-- tenga el rol que tenga. El backend ya lo comprueba (403); aquí la base lo impone también, para que ningún otro
-- camino (una corrección, un script, otro servicio) pueda saltárselo.
--
-- Idempotente: CREATE OR REPLACE y DROP TRIGGER IF EXISTS. No cambia datos existentes: una tarifa o una hoja que se
-- guardaron antes así no se tocan; solo se impide hacerlo a partir de ahora.
-- Reversión: ops/225_duet_frente1_finance_separation_pay_periods.rollback.sql

-- DUET-B-010: «Llegué» cerca del domicilio con una precisión inverosímil (menos de 3 m, p. ej. 0) o sin precisión
-- queda para revisión. La regla de 101 (needs_review solo si FAR, NO_CONSENT o UNAVAILABLE) lo impedía; se sustituye
-- por la misma regla más ese caso. Las filas existentes la cumplen (es más amplia). Idempotente.
ALTER TABLE shift_arrivals DROP CONSTRAINT IF EXISTS shift_arrivals_check1;
ALTER TABLE shift_arrivals DROP CONSTRAINT IF EXISTS shift_arrivals_review_rule;
ALTER TABLE shift_arrivals ADD CONSTRAINT shift_arrivals_review_rule CHECK (
  needs_review = (
    proximity IN ('FAR', 'NO_CONSENT', 'UNAVAILABLE')
    OR (proximity = 'NEAR' AND (accuracy_m IS NULL OR accuracy_m < 3))
  )
);

-- Usuario de la persona trabajadora de una membresía (lectura con permisos del dueño: no depende del contexto RLS).
CREATE OR REPLACE FUNCTION public.app_worker_user_of_membership(p_membership_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT w.user_id FROM organization_worker_memberships owm JOIN workers w ON w.id = owm.worker_id
  WHERE owm.id = p_membership_id
$$;
REVOKE ALL ON FUNCTION public.app_worker_user_of_membership(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.trg_timesheet_no_self_review()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.status IN ('approved', 'disputed')
     AND NEW.reviewed_by_user_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status OR NEW.reviewed_by_user_id IS DISTINCT FROM OLD.reviewed_by_user_id)
     AND NEW.reviewed_by_user_id = public.app_worker_user_of_membership(NEW.organization_worker_membership_id) THEN
    RAISE EXCEPTION 'TIMESHEET_SELF_REVIEW_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.trg_timesheet_no_self_review() FROM PUBLIC;
DROP TRIGGER IF EXISTS timesheets_no_self_review ON timesheets;
CREATE TRIGGER timesheets_no_self_review
  BEFORE INSERT OR UPDATE OF status, reviewed_by_user_id ON timesheets
  FOR EACH ROW EXECUTE FUNCTION public.trg_timesheet_no_self_review();

CREATE OR REPLACE FUNCTION public.trg_financial_rate_not_own()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.updated_by_user_id IS NOT NULL
     AND NEW.updated_by_user_id = public.app_worker_user_of_membership(NEW.organization_worker_membership_id) THEN
    RAISE EXCEPTION 'FINANCIAL_RATE_SELF_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.trg_financial_rate_not_own() FROM PUBLIC;
DROP TRIGGER IF EXISTS worker_financial_rates_not_own ON worker_financial_rates;
CREATE TRIGGER worker_financial_rates_not_own
  BEFORE INSERT OR UPDATE ON worker_financial_rates
  FOR EACH ROW EXECUTE FUNCTION public.trg_financial_rate_not_own();
