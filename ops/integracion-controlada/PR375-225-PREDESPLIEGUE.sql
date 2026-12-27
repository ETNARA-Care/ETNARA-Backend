-- ETNARA Care · PR #375 (migración 225) · Comprobación previa en SOLO LECTURA
-- Consola Data de etnara-care-staging-db, usuario postgres. Pega SOLO el SELECT (desde «SELECT» hasta «;») y ejecútalo
-- una vez. Es una sola sentencia de lectura. Devuelve recuentos y nombres de migración; ningún dato personal ni clínico.
--
-- Qué detecta:
--  · llegadas_incompatibles: llegadas «NEAR» con precisión NULL o < 3 m que NO están en revisión. La 225 añade la regla
--    shift_arrivals_review_rule con un CHECK que comprueba también las filas existentes. Si hay alguna, la 225 FALLA al
--    aplicarse y el arranque no termina. Esas filas tampoco se pueden corregir con UPDATE, porque las llegadas son
--    inmutables desde la 101.
--  · periodos_solapados / agencias_con_solape: pares de períodos de pago de una misma agencia con fechas que se cruzan.
--    La 225 no los toca, pero su disparador rechaza cualquier cambio de fechas u organización de esos períodos
--    (PAY_PERIOD_OVERLAP).
-- Esperado para desplegar sin cambios: 228_demo_requests.sql | 0 (225) | 0 | 0 | 0
SELECT
  (SELECT max(filename) FROM schema_migrations)                                       AS ultima,
  (SELECT count(*) FROM schema_migrations WHERE filename LIKE '225\_%')               AS m225,
  (SELECT count(*) FROM shift_arrivals
     WHERE proximity = 'NEAR' AND (accuracy_m IS NULL OR accuracy_m < 3) AND NOT needs_review) AS llegadas_incompatibles,
  (SELECT count(*) FROM pay_periods a JOIN pay_periods b
     ON a.organization_id = b.organization_id AND a.id < b.id
    AND a.date_from <= b.date_to AND a.date_to >= b.date_from)                         AS periodos_solapados,
  (SELECT count(DISTINCT a.organization_id) FROM pay_periods a JOIN pay_periods b
     ON a.organization_id = b.organization_id AND a.id < b.id
    AND a.date_from <= b.date_to AND a.date_to >= b.date_from)                         AS agencias_con_solape;
