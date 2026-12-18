-- 213 · ETNARA Network N5A, fase 2: motivo obligatorio en TODAS las decisiones administrativas de Central.
-- 14-dic-2026. Solo después de que ningún frontend anterior (N4) siga en uso, y ANTES de cualquier apertura operativa
-- con usuarios reales (Rafa, 21:21). No cambia datos ni la evidencia acumulada.
--   * app_runtime pierde el permiso de ejecutar las funciones de decisión de 198 (sin auditoría) y las «_legacy» de la
--     212 (auditoría sin motivo): desde aquí la única vía son las funciones _v2, que exigen motivo y lo registran.
--   * Un trigger rechaza cualquier registro nuevo «sin motivo» en network_admin_decisions.
--   * Un trigger de restricción DIFERIDO en network_events exige, al confirmar la transacción, que toda decisión de Central
--     (CENTRAL_*, REPORT_UPHELD, REPORT_DISMISSED, SETTINGS_UPDATED) tenga su registro con motivo (misma transacción, actor,
--     tipo y oferta, y al menos tantas decisiones como eventos: una decisión auditada no cubre otra sin auditar).
--     Así, aunque alguien devolviera un permiso o llamara a las funciones de 198 como dueño, la decisión se deshace entera.
-- Las rutas del backend de esta versión exigen el motivo (400 REASON_REQUIRED) antes de llegar a la base.

DO $$
BEGIN
  IF to_regclass('public.network_admin_decisions') IS NULL
     OR to_regprocedure('public.app_platform_network_review_report_v2(uuid, text, text)') IS NULL THEN
    RAISE EXCEPTION '213 requires migration 212 (N5A phase 1) to be applied first';
  END IF;
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
      'public.app_platform_network_offer_action(uuid, text, text)', 'public.app_platform_network_review_report(uuid, text)',
      'public.app_platform_network_set_settings(integer, integer, integer)',
      'public.app_platform_network_review_report_legacy(uuid, text)', 'public.app_platform_network_set_settings_legacy(integer, integer, integer)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM app_runtime', f);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.app_network_audit_reason_required()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.reason_missing OR NEW.reason IS NULL THEN
    RAISE EXCEPTION 'REASON_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.app_network_audit_reason_required() FROM PUBLIC;
CREATE OR REPLACE TRIGGER network_admin_decisions_reason_required BEFORE INSERT ON public.network_admin_decisions
  FOR EACH ROW EXECUTE FUNCTION public.app_network_audit_reason_required();

CREATE OR REPLACE FUNCTION public.app_network_decision_audit_required()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  v_kind text;
  v_events integer;
  v_decisions integer;
BEGIN
  IF NEW.event NOT IN ('CENTRAL_PAUSE', 'CENTRAL_RESUME', 'CENTRAL_CLOSE', 'REPORT_UPHELD', 'REPORT_DISMISSED', 'SETTINGS_UPDATED') THEN RETURN NULL; END IF;
  v_kind := CASE WHEN NEW.event LIKE 'CENTRAL\_%' THEN 'OFFER_ACTION' WHEN NEW.event LIKE 'REPORT\_%' THEN 'REPORT_REVIEW' ELSE 'SETTINGS_CHANGE' END;
  -- Por cada evento de decisión de Central tiene que haber al menos una decisión con motivo de la MISMA transacción, actor,
  -- tipo y OFERTA; y nunca más eventos que decisiones para esa clave (una decisión auditada no cubre otra sin auditar).
  SELECT count(*) INTO v_events FROM public.network_events e
   WHERE e.occurred_at = NEW.occurred_at AND e.actor_user_id IS NOT DISTINCT FROM NEW.actor_user_id
     AND e.offer_id IS NOT DISTINCT FROM NEW.offer_id
     AND (CASE WHEN e.event LIKE 'CENTRAL\_%' THEN 'OFFER_ACTION' WHEN e.event IN ('REPORT_UPHELD', 'REPORT_DISMISSED') THEN 'REPORT_REVIEW'
               WHEN e.event = 'SETTINGS_UPDATED' THEN 'SETTINGS_CHANGE' END) = v_kind;
  SELECT count(*) INTO v_decisions FROM public.network_admin_decisions d
   WHERE d.occurred_at = NEW.occurred_at AND d.actor_user_id = NEW.actor_user_id AND d.kind = v_kind
     AND d.offer_id IS NOT DISTINCT FROM NEW.offer_id AND NOT d.reason_missing AND d.batch_of_report_id IS NULL;
  IF v_decisions = 0 OR v_events > v_decisions THEN
    RAISE EXCEPTION 'NETWORK_AUDIT_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.app_network_decision_audit_required() FROM PUBLIC;
DROP TRIGGER IF EXISTS network_events_decision_audit_required ON public.network_events;
CREATE CONSTRAINT TRIGGER network_events_decision_audit_required AFTER INSERT ON public.network_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.app_network_decision_audit_required();

DO $$
BEGIN
  IF has_function_privilege('app_runtime', 'public.app_platform_network_offer_action(uuid, text, text)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_platform_network_review_report(uuid, text)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_platform_network_set_settings(integer, integer, integer)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_platform_network_review_report_legacy(uuid, text)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_platform_network_set_settings_legacy(integer, integer, integer)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'public.app_platform_network_offer_action_v2(uuid, text, text)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'public.app_platform_network_review_report_v2(uuid, text, text)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'public.app_platform_network_set_settings_v2(integer, integer, integer, text, timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION '213 final check: only the audited functions with a mandatory reason may remain executable';
  END IF;
END $$;
