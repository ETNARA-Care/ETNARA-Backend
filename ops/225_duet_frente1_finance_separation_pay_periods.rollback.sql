-- Reversión de 225 (auditoría Duet, frente 1). NO recomendada: reabre los hallazgos. No borra datos. Borra la fila 225
-- de schema_migrations, para que un despliegue posterior la vuelva a aplicar. Ejecutar como dueño de la base, de una
-- vez (tiene su propio BEGIN/COMMIT: no usar psql -1).
BEGIN;
-- A-008: vuelve a permitir periodos solapados. La columna late se conserva si alguna línea de ajuste la usa (borrarla
-- perdería qué hojas entraron tarde); si ninguna la usa, se quita.
DROP TRIGGER IF EXISTS pay_periods_no_overlap ON pay_periods;
DROP FUNCTION IF EXISTS public.trg_pay_period_no_overlap();
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pay_period_timesheets WHERE late) THEN
    ALTER TABLE pay_period_timesheets DROP COLUMN IF EXISTS late;
  END IF;
END $$;
-- A-010: vuelve a permitir en la base la tarifa y la aprobación propias (el backend sigue rechazándolas).
DROP TRIGGER IF EXISTS timesheets_no_self_review ON timesheets;
DROP TRIGGER IF EXISTS worker_financial_rates_not_own ON worker_financial_rates;
DROP FUNCTION IF EXISTS public.trg_timesheet_no_self_review();
DROP FUNCTION IF EXISTS public.trg_financial_rate_not_own();
DROP FUNCTION IF EXISTS public.app_worker_user_of_membership(uuid);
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
