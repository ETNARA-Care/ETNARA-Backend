-- Reversión ordinaria de la 214 (N5B): vuelve exactamente al estado de N5A fase 2 (212 + 213).
-- Conserva:
--   * la evidencia y su protección (decisiones, eventos y reportes: UPDATE, DELETE y TRUNCATE siguen bloqueados);
--   * la fase 2 (motivo obligatorio y registro exigido para cada decisión de Central);
--   * la tabla network_identity_expiry_alerts con los avisos ya enviados: al reaplicar no se repite ninguno.
-- Quita las funciones nuevas y restaura el texto EXACTO de app_network_admin_reason de la 212.
-- IMPORTANTE (después de una apertura con usuarios reales): antes de revertir hay que SUSPENDER las operaciones
-- administrativas afectadas (moderación, acciones sobre ofertas y cambios de límites en Central) y la tarea periódica
-- (NETWORK_JOB), y volver el código a la versión de N5A. Revertir con Central operando dejaría a la interfaz de N5B
-- llamando a funciones que ya no existen.
BEGIN;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE filename = '214_network_avisos_paginacion.sql') THEN
    RAISE EXCEPTION '214 rollback: 214 is not applied';
  END IF;
  -- Orden de reversión: 215 → 214 → 213 → 212.
  IF EXISTS (SELECT 1 FROM public.schema_migrations WHERE filename = '215_network_liberacion_pausa.sql') THEN
    RAISE EXCEPTION '214 rollback: revert 215 (ops/215_network_liberacion_pausa.rollback.sql) first';
  END IF;
END $$;
DROP FUNCTION IF EXISTS public.app_platform_network_audit_count(uuid, uuid, text[], timestamptz, timestamptz, timestamptz, timestamptz, integer, text);
DROP FUNCTION IF EXISTS public.app_platform_network_audit_v2(uuid, uuid, text[], timestamptz, timestamptz, timestamptz, timestamptz, integer, text, integer);
DROP FUNCTION IF EXISTS public.app_network_audit_rows(uuid, uuid, text[], timestamptz);
DROP FUNCTION IF EXISTS public.app_platform_network_identity_expiring(integer);
DROP FUNCTION IF EXISTS public.app_network_identity_expiry_tick();
DROP FUNCTION IF EXISTS public.app_network_identity_expiry_tick_at(timestamptz);
DROP FUNCTION IF EXISTS public.app_network_identity_threshold(integer);
DROP FUNCTION IF EXISTS public.app_platform_network_reports_page(text, uuid, uuid, timestamptz, uuid, integer);
DROP FUNCTION IF EXISTS public.app_platform_network_offers_page(uuid, text, timestamptz, uuid, integer);
DROP FUNCTION IF EXISTS public.app_platform_network_set_settings_v3(integer, integer, integer, text, text, timestamptz);
DROP FUNCTION IF EXISTS public.app_platform_network_review_report_v3(uuid, text, text, text);
DROP FUNCTION IF EXISTS public.app_platform_network_offer_action_v3(uuid, text, text, text);
DROP FUNCTION IF EXISTS public.app_network_reason_category(text);
DROP FUNCTION IF EXISTS public.app_network_reason_compose(text, text, text, text);
DROP FUNCTION IF EXISTS public.app_network_reason_allowed(text, text, text);
DROP FUNCTION IF EXISTS public.app_network_reason_label(text);
-- Texto exacto de la 212 (sin HINT ni excepciones por palabras corrientes).
CREATE OR REPLACE FUNCTION public.app_network_admin_reason(p_reason text, p_org uuid, p_offer uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v text := btrim(COALESCE(p_reason, ''));
  c text;
BEGIN
  IF char_length(v) NOT BETWEEN 10 AND 300 THEN RAISE EXCEPTION 'REASON_REQUIRED' USING ERRCODE = 'P0001'; END IF;
  c := public.app_network_text_problem(v, p_org);
  IF c IS NOT NULL THEN RAISE EXCEPTION 'NETWORK_REASON_NOT_ALLOWED' USING ERRCODE = 'P0001', DETAIL = c; END IF;
  IF EXISTS (
       SELECT 1 FROM (SELECT DISTINCT part FROM public.workers w
                       CROSS JOIN LATERAL regexp_split_to_table(lower(btrim(w.display_name)), '[^[:alpha:]]+') AS part
                       WHERE char_length(part) >= 4) names
        WHERE lower(v) ~ ('\m' || names.part || '\M')) THEN
    RAISE EXCEPTION 'NETWORK_REASON_NOT_ALLOWED' USING ERRCODE = 'P0001', DETAIL = 'PERSON';
  END IF;
  RETURN v;
END $$;
DROP FUNCTION IF EXISTS public.app_network_reason_proper_name(text);
DROP FUNCTION IF EXISTS public.app_network_reason_allowed_capitals();
DROP FUNCTION IF EXISTS public.app_network_name_norm(text);
REVOKE ALL ON FUNCTION public.app_network_admin_reason(text, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_network_admin_reason(text, uuid, uuid) FROM app_runtime;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'network_admin_decisions_append_only' AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'network_admin_decisions_no_truncate' AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'network_events_no_truncate' AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'network_offer_reports_no_truncate' AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'network_events_decision_audit_required' AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'network_admin_decisions_reason_required' AND NOT tgisinternal) THEN
    RAISE EXCEPTION '214 rollback: evidence protection and phase 2 must remain';
  END IF;
END $$;
DELETE FROM public.schema_migrations WHERE filename = '214_network_avisos_paginacion.sql';
COMMIT;
