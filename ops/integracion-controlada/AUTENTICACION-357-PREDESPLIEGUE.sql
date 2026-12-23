-- ETNARA Care · Integración de autenticación (#384 = main 8a929e1 + #357) · Comprobación previa en SOLO LECTURA
-- Consola Data de etnara-care-staging-db, usuario postgres: pega SOLO el SELECT (desde «SELECT» hasta «;») y ejecútalo
-- una vez. Es una única sentencia de lectura y devuelve solo recuentos y nombres de migración, sin datos personales.
-- Esperado: ultima=228_demo_requests.sql | total=199 | 217=0 | objetos_217=0 | columnas_217=0
SELECT
  (SELECT max(filename) FROM schema_migrations)                                                    AS ultima,
  (SELECT count(*) FROM schema_migrations)                                                         AS total,
  (SELECT count(*) FROM schema_migrations WHERE filename LIKE '217\_%')                            AS m217,
  (SELECT count(*) FROM schema_migrations WHERE filename ~ '^(200|210|211|220|228)_')               AS previas_5,
  (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN
     ('auth_failure_counters','mfa_approvers','mfa_bootstrap','mfa_bootstrap_votes','mfa_demo_exemptions',
      'mfa_security_events','trusted_devices','webauthn_challenges','webauthn_credentials'))     AS objetos_217,
  (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND
     ((table_name = 'organizations' AND column_name = 'is_demo') OR
      (table_name = 'sessions' AND column_name IN ('mfa_verified_at','demo_exempt','mfa_verified_method')))) AS columnas_217;
