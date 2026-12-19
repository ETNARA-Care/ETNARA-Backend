-- Reversión de 225 (auditoría Duet, frente 1). NO recomendada: reabre los hallazgos. No borra datos. Borra la fila 225
-- de schema_migrations, para que un despliegue posterior la vuelva a aplicar. Ejecutar como dueño de la base, de una
-- vez (tiene su propio BEGIN/COMMIT: no usar psql -1).
BEGIN;
-- B-010: vuelve a la regla de 101. Si ya hay llegadas NEAR en revisión por su precisión, esa regla las rechazaría;
-- en ese caso la reversión se detiene entera (no se reescribe el historial de revisión).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM shift_arrivals WHERE proximity = 'NEAR' AND needs_review) THEN
    RAISE EXCEPTION 'Hay llegadas NEAR en revisión por precisión: no se restaura la regla de 101';
  END IF;
END $$;
ALTER TABLE shift_arrivals DROP CONSTRAINT IF EXISTS shift_arrivals_review_rule;
ALTER TABLE shift_arrivals DROP CONSTRAINT IF EXISTS shift_arrivals_check1;
ALTER TABLE shift_arrivals ADD CONSTRAINT shift_arrivals_check1 CHECK (needs_review = (proximity IN ('FAR','NO_CONSENT','UNAVAILABLE')));
DELETE FROM schema_migrations WHERE filename = '225_duet_frente1_finance_separation_pay_periods.sql';
COMMIT;
