-- Reversión de la 218 (ETNARA Network, N5E): la comprobación de auditoría de la 213 vuelve a SECURITY INVOKER.
-- Efecto: en PostgreSQL 18 (producción) nada cambia; en PostgreSQL 16 y 17 vuelve el fallo de las acciones de Central.
-- No toca datos ni evidencia, ni objetos de MFA o Passkeys. Idempotente. Para revertir la 216 y anteriores hay que
-- revertir antes esta (su guarda rechaza cualquier migración 217 o superior aplicada).
-- A propósito, esta reversión NO rechaza migraciones posteriores por número: no deshace nada de lo que otra migración
-- pueda usar (solo el modo de ejecución de un disparador) y así no se acopla a migraciones ajenas como Passkeys (217).
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ops/218_network_disparador_auditoria_pg16.rollback.sql
BEGIN;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE filename = '218_network_disparador_auditoria_pg16.sql') THEN
    RAISE EXCEPTION '218 is not applied; nothing to roll back';
  END IF;
END $$;
ALTER FUNCTION public.app_network_decision_audit_required() SECURITY INVOKER;
ALTER FUNCTION public.app_network_decision_audit_required() SET search_path = pg_catalog, public;
REVOKE ALL ON FUNCTION public.app_network_decision_audit_required() FROM PUBLIC;
DELETE FROM public.schema_migrations WHERE filename = '218_network_disparador_auditoria_pg16.sql';
COMMIT;
