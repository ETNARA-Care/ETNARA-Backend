-- 225 · Auditoría integral Duet, frente 1 (sobre 200 / B-007).
--
-- DUET-B-010 (la asistencia confía en datos del cliente): una llegada «cerca» con una precisión inverosímil queda para
-- revisión (la ubicación es un indicio, nunca una prueba). Ver la primera sección.
--
-- Idempotente. No cambia datos existentes.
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
