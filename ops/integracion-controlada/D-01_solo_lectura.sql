-- D-01 · Comprobaciones de solo lectura en la base de producción antes de la integración controlada (13-dic-2026).
-- NO EJECUTADO. Requiere la autorización expresa de Rafa.
--
-- Garantías:
--   - Transacción READ ONLY: PostgreSQL rechaza cualquier escritura, DDL o cambio de rol dentro de ella.
--   - Límites: 15 s por consulta, 2 s de espera de bloqueo, 30 s de inactividad. Termina en ROLLBACK.
--   - Solo conteos, nombres de objetos del esquema y fechas. Ninguna fila de datos de personas, ningún id, correo,
--     nombre, endpoint ni contenido. El resultado se puede compartir tal cual.
--   - No crea roles, funciones, extensiones ni tablas (a diferencia de #341: no necesita BYPASSRLS).
-- Cómo: psql con la conexión de migraciones desde el contenedor del backend (railway ssh), sin abrir la base:
--   psql "$MIGRATIONS_DATABASE_URL" -X -A -t -v ON_ERROR_STOP=1 -f D-01_solo_lectura.sql
-- Las consultas de impacto K1, K1c, K2, K2b, K2c y K3 del plan de DUET se añadirán aquí cuando se reciban, sin duplicar
-- las de abajo.

BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '15s';
SET LOCAL lock_timeout = '2s';
SET LOCAL idle_in_transaction_session_timeout = '30s';

-- R1 · Motor y entorno
SELECT 'R1 version' AS c, current_setting('server_version') AS v
UNION ALL SELECT 'R1 server_version_num', current_setting('server_version_num')
UNION ALL SELECT 'R1 base', current_database()
UNION ALL SELECT 'R1 usuario_es_superusuario', (SELECT rolsuper::text FROM pg_roles WHERE rolname = current_user)
UNION ALL SELECT 'R1 transaccion_solo_lectura', current_setting('transaction_read_only');

-- R2 · Migraciones aplicadas: la última, el total y las pendientes de la integración ya presentes (deben ser 0)
SELECT 'R2 total_aplicadas' AS c, count(*)::text AS v FROM schema_migrations
UNION ALL SELECT 'R2 ultima', max(filename) FROM schema_migrations
UNION ALL SELECT 'R2 ultima_fecha', max(applied_at)::text FROM schema_migrations
UNION ALL SELECT 'R2 pendientes_ya_aplicadas', count(*)::text FROM schema_migrations
  WHERE filename ~ '^(198|199|210|211)_';

-- R3 · Coherencia con main: las 193 migraciones de main (001…197) deben estar todas registradas
SELECT 'R3 registradas_hasta_197' AS c, count(*)::text AS v FROM schema_migrations WHERE filename < '198';

-- R4 · Roles de la aplicación y restos de trabajos anteriores (esperado: app_runtime sin superusuario ni BYPASSRLS; 0 etnara_inv_*)
SELECT 'R4 app_runtime' AS c, coalesce((SELECT format('login=%s super=%s bypassrls=%s', rolcanlogin, rolsuper, rolbypassrls)
  FROM pg_roles WHERE rolname = 'app_runtime'), 'NO EXISTE') AS v
UNION ALL SELECT 'R4 restos_etnara_inv', ((SELECT count(*) FROM pg_roles WHERE rolname LIKE 'etnara_inv_%')
  + (SELECT count(*) FROM pg_namespace WHERE nspname = 'etnara_inv'))::text;

-- R5 · Actividad que podría bloquear una migración (transacciones largas, bloqueos, conexiones)
SELECT 'R5 conexiones' AS c, count(*)::text AS v FROM pg_stat_activity WHERE datname = current_database()
UNION ALL SELECT 'R5 transacciones_mas_de_60s', count(*)::text FROM pg_stat_activity
  WHERE datname = current_database() AND xact_start < now() - interval '60 seconds' AND pid <> pg_backend_pid()
UNION ALL SELECT 'R5 bloqueos_en_espera', count(*)::text FROM pg_locks WHERE NOT granted
UNION ALL SELECT 'R5 tamano_base', pg_size_pretty(pg_database_size(current_database()));

-- R6 · Extensiones (las migraciones pendientes no deben requerir ninguna nueva)
SELECT 'R6 extension' AS c, extname || ' ' || extversion AS v FROM pg_extension ORDER BY 2;

-- R7 · #347 / 211: acumulación de la limpieza de Web Push desde el 10-dic (solo conteos)
SELECT 'R7 telefonos_total' AS c, count(*)::text AS v FROM push_subscriptions
UNION ALL SELECT 'R7 telefonos_mas_de_30_dias', count(*)::text FROM push_subscriptions WHERE last_seen_at < now() - interval '30 days'
UNION ALL SELECT 'R7 telefonos_sesion_cerrada', count(*)::text FROM push_subscriptions s JOIN sessions se ON se.id = s.session_id
  WHERE se.revoked_at IS NOT NULL
UNION ALL SELECT 'R7 telefonos_sin_acceso', count(*)::text FROM push_subscriptions s WHERE NOT public.app_push_user_has_access(s.user_id)
UNION ALL SELECT 'R7 entregas_historial_mas_de_7_dias', count(*)::text FROM push_deliveries
  WHERE created_at < now() - interval '7 days' AND state NOT IN ('pending', 'sending')
UNION ALL SELECT 'R7 cola_mas_de_7_dias', count(*)::text FROM push_outbox WHERE created_at < now() - interval '7 days' AND state <> 'pending'
UNION ALL SELECT 'R7 organizaciones_con_push_encendido', count(*)::text FROM organization_features
  WHERE feature_code = 'PUSH_NOTIFICATIONS' AND enabled;

-- R8 · La función que corrige 211 sigue siendo la de 146 (esperado: usa_motivo_con_digitos = true antes de desplegar)
SELECT 'R8 usa_motivo_con_digitos' AS c,
  (position('INACTIVE_30_DAYS' IN pg_get_functiondef('public.app_push_cleanup()'::regprocedure)) > 0)::text AS v;

ROLLBACK;
