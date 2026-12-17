-- Reversión ordinaria de la 213 (N5A fase 2): vuelve exactamente al estado de la fase 1.
-- No toca la evidencia ni su protección (UPDATE, DELETE y TRUNCATE siguen bloqueados). Solo:
--   * quita los triggers que exigen motivo en cada registro nuevo y registro para cada decisión de Central;
--   * devuelve a app_runtime el permiso de las funciones de 198 y de las «_legacy» de la 212 (las usa el backend de fase 1).
-- Importante: con el backend de fase 2 desplegado esto no hace falta (las rutas exigen motivo). Úsese junto con la vuelta
-- atrás del código a la fase 1.
BEGIN;
-- Orden de reversión: 214 → 213 → 212. Con la 214 (N5B) aplicada, primero su propia reversión.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.schema_migrations WHERE filename = '214_network_avisos_paginacion.sql') THEN
    RAISE EXCEPTION '213 rollback: revert 214 (ops/214_network_avisos_paginacion.rollback.sql) first';
  END IF;
END $$;
DROP TRIGGER IF EXISTS network_admin_decisions_reason_required ON public.network_admin_decisions;
DROP TRIGGER IF EXISTS network_events_decision_audit_required ON public.network_events;
DROP FUNCTION IF EXISTS public.app_network_decision_audit_required();
DROP FUNCTION IF EXISTS public.app_network_audit_reason_required();
GRANT EXECUTE ON FUNCTION public.app_platform_network_offer_action(uuid, text, text) TO app_runtime;
GRANT EXECUTE ON FUNCTION public.app_platform_network_review_report(uuid, text) TO app_runtime;
GRANT EXECUTE ON FUNCTION public.app_platform_network_set_settings(integer, integer, integer) TO app_runtime;
GRANT EXECUTE ON FUNCTION public.app_platform_network_review_report_legacy(uuid, text) TO app_runtime;
GRANT EXECUTE ON FUNCTION public.app_platform_network_set_settings_legacy(integer, integer, integer) TO app_runtime;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'network_admin_decisions_append_only' AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'network_admin_decisions_no_truncate' AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'network_events_no_truncate' AND NOT tgisinternal) THEN
    RAISE EXCEPTION '213 rollback: evidence protection must remain';
  END IF;
END $$;
DELETE FROM public.schema_migrations WHERE filename = '213_network_admin_audit_required.sql';
COMMIT;
