-- 218 · ETNARA Network (N5E) — compatibilidad con PostgreSQL 16 y 17 del disparador diferido de la 213.
--
-- Problema: network_events_decision_audit_required es un disparador de restricción DIFERIDO (se evalúa al confirmar).
-- Hasta PostgreSQL 17, un disparador diferido se ejecuta con el rol activo al CONFIRMAR (app_runtime), que no tiene permiso
-- sobre network_events ni network_admin_decisions: toda acción de Central (ajustes, reportes, ofertas) falla con
-- «permission denied for table network_events». Desde PostgreSQL 18 se ejecuta con el rol que ENCOLÓ el disparador, que es
-- el propietario de la función SECURITY DEFINER que inserta el evento (postgres): por eso producción (18) funciona.
--
-- Corrección de menor privilegio: la función del disparador pasa a SECURITY DEFINER (propietario: el mismo que el de
-- network_events). Así se ejecuta en 16, 17 y 18 exactamente con el rol con el que ya se ejecuta hoy en 18. No se concede
-- nada a app_runtime: la función solo puede ejecutarse como disparador, sigue sin EXECUTE para PUBLIC ni app_runtime,
-- mantiene search_path fijo, solo lee dos conteos y solo devuelve NULL o lanza NETWORK_AUDIT_REQUIRED.
-- Alternativas descartadas (docs/network/N5E_INTEGRACION.md §9): dar SELECT a app_runtime (más privilegio), un rol propio
-- (rol nuevo de clúster y RLS forzada sin política: negaría todo), o no diferir el disparador (rompe la auditoría).
--
-- Aditiva: no modifica la 213 ni ninguna migración congelada. Independiente de la 217 (Passkeys): no toca objetos de MFA.
-- Idempotente. Reversión: ops/218_network_disparador_auditoria_pg16.rollback.sql.

DO $$
DECLARE
  v_fn regprocedure := to_regprocedure('public.app_network_decision_audit_required()');
  v_tbl_owner oid;
BEGIN
  IF v_fn IS NULL THEN RAISE EXCEPTION '218: falta public.app_network_decision_audit_required() (requiere la 213)'; END IF;
  -- El cuerpo debe ser exactamente el de la 213 (ninguna migración posterior lo redefine): md5 de prosrc.
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = v_fn) <> 'dfa6711c0a81262ed047c223165cf832' THEN
    RAISE EXCEPTION '218: la función no es exactamente la comprobación de auditoría de la 213; no se cambia sin revisar';
  END IF;
  SELECT relowner INTO v_tbl_owner FROM pg_class WHERE oid = 'public.network_events'::regclass;
  IF (SELECT proowner FROM pg_proc WHERE oid = v_fn) <> v_tbl_owner THEN
    RAISE EXCEPTION '218: el propietario de la función no es el de network_events; no se cambia sin revisar';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'network_events_decision_audit_required' AND tgrelid = 'public.network_events'::regclass
                 AND tgfoid = v_fn AND tgdeferrable AND tginitdeferred) THEN
    RAISE EXCEPTION '218: el disparador diferido de la 213 no está como se esperaba';
  END IF;
END $$;

ALTER FUNCTION public.app_network_decision_audit_required() SECURITY DEFINER;
ALTER FUNCTION public.app_network_decision_audit_required() SET search_path = pg_catalog, public;
REVOKE ALL ON FUNCTION public.app_network_decision_audit_required() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_network_decision_audit_required() FROM app_runtime;

DO $$
BEGIN
  IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.app_network_decision_audit_required()'::regprocedure)
     OR NOT (SELECT proconfig @> ARRAY['search_path=pg_catalog, public'] FROM pg_proc WHERE oid = 'public.app_network_decision_audit_required()'::regprocedure)
     OR has_function_privilege('app_runtime', 'public.app_network_decision_audit_required()', 'EXECUTE')
     OR has_function_privilege('public', 'public.app_network_decision_audit_required()', 'EXECUTE') THEN
    RAISE EXCEPTION '218 final check: la comprobación de auditoría debe ser SECURITY DEFINER, con search_path fijo y sin EXECUTE para app_runtime ni PUBLIC';
  END IF;
END $$;
