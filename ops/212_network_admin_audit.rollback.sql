-- Reversión ORDINARIA de la 212 (ETNARA Network N5A, fase 1: auditoría administrativa).
-- Conserva TODA la evidencia y su protección:
--   * NO borra network_admin_decisions ni las columnas review_reason / review_batch_of de network_offer_reports;
--   * NO quita los triggers que impiden UPDATE, DELETE y TRUNCATE (de network_admin_decisions, network_events y
--     network_offer_reports) ni el que impide reescribir, reabrir o borrar una revisión; tampoco sus funciones de trigger;
--   * retira solo las funciones de decisión y de lectura nuevas, para que el backend anterior (198) siga funcionando con
--     sus propias funciones, que la 212 nunca tocó.
-- Requisito: la 213 (fase 2) ya revertida; si no, se niega.
-- Al volver a aplicar la 212, todo lo anterior se reutiliza (CREATE ... IF NOT EXISTS / CREATE OR REPLACE) y la
-- auditoría acumulada se conserva. Borrar la evidencia NO es una reversión ordinaria: exige autorización expresa,
-- respaldo previo y un procedimiento aparte.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.schema_migrations WHERE filename LIKE '213\_%') THEN
    RAISE EXCEPTION '212 rollback: revert 213 (phase 2) first';
  END IF;
END $$;
DROP FUNCTION IF EXISTS public.app_platform_network_audit(uuid, uuid, text[], timestamptz, timestamptz, timestamptz, integer, text, integer);
DROP FUNCTION IF EXISTS public.app_platform_network_reports_v2(text, uuid);
DROP FUNCTION IF EXISTS public.app_platform_network_offer(uuid);
DROP FUNCTION IF EXISTS public.app_platform_network_offers_v2(uuid, text);
DROP FUNCTION IF EXISTS public.app_platform_network_set_settings_legacy(integer, integer, integer);
DROP FUNCTION IF EXISTS public.app_platform_network_set_settings_v2(integer, integer, integer, text, timestamptz);
DROP FUNCTION IF EXISTS public.app_network_settings_core(integer, integer, integer, text, timestamptz);
DROP FUNCTION IF EXISTS public.app_platform_network_review_report_legacy(uuid, text);
DROP FUNCTION IF EXISTS public.app_platform_network_review_report_v2(uuid, text, text);
DROP FUNCTION IF EXISTS public.app_network_review_core(uuid, text, text);
DROP FUNCTION IF EXISTS public.app_platform_network_offer_action_v2(uuid, text, text);
DROP FUNCTION IF EXISTS public.app_network_admin_reason(text, uuid, uuid);
-- Comprobación: la protección de la evidencia sigue en pie.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'network_admin_decisions_append_only' AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'network_admin_decisions_no_truncate' AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'network_events_no_truncate' AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'network_offer_reports_review_immutable' AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'network_offer_reports_no_truncate' AND NOT tgisinternal) THEN
    RAISE EXCEPTION '212 rollback: evidence protection must remain';
  END IF;
END $$;
DELETE FROM public.schema_migrations WHERE filename = '212_network_admin_audit.sql';
COMMIT;
