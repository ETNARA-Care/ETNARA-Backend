-- 212 · ETNARA Network N5A, fase 1: auditoría administrativa de ETNARA Central (A1, A2, A3, A8, A9 y A10).
-- 14-dic-2026. Autorizado por Rafa (21:21) para implementar en rama aislada; sin fusionar ni desplegar.
--
-- Solo AÑADE. No modifica el archivo ni las funciones de 198 (N1 congelado): las funciones nuevas ENVUELVEN a las de 198
-- dentro de la misma transacción, de modo que no se duplica ninguna regla de negocio.
--   * network_admin_decisions: registro de decisiones de Central (acciones sobre ofertas, moderación de reportes y
--     cambios de límites) con quién, cuándo, qué, sobre qué, resultado y MOTIVO. Solo se añade: UPDATE, DELETE y
--     TRUNCATE fallan para cualquier rol operativo y también para el dueño de las tablas mientras el trigger exista (la
--     reversión ordinaria NO lo quita). Límite documentado: un superusuario puede desactivar triggers (ALTER TABLE …
--     DISABLE TRIGGER o session_replication_role = replica); eso no es una vía operativa y queda para la alerta de N5E.
--   * network_offer_reports: review_reason y review_batch_of, que solo se escriben en la misma transacción de la revisión;
--     un reporte revisado no se reescribe, no se reabre, no se borra y la tabla no se vacía (TRUNCATE).
--   * network_events (198): se añade la protección contra TRUNCATE que le faltaba (el trigger por fila no la cubre).
--   * Lecturas nuevas: oferta por id (A10), lista con closedReason y aceptadas (A9), reportes con su revisión y la
--     auditoría unificada de cuatro fuentes con cursor estable (A3). Nunca devuelven quién reportó.
--
-- Fase 1 (esta migración): las funciones con motivo (_v2) y, SOLO para la transición, dos funciones «_legacy» que
-- registran la decisión sin motivo (reason_missing) para el frontend anterior. Las funciones de 198 conservan su
-- permiso para que una vuelta atrás del código siga funcionando. La fase 2 (213) retira el permiso de las funciones
-- de 198 y de las «_legacy»: desde entonces ninguna decisión administrativa se ejecuta sin auditoría con motivo.
-- app_runtime no tiene acceso directo a ninguna tabla: todo pasa por funciones SECURITY DEFINER con search_path fijo.

-- 0. Requisito: 198 aplicada (si no, falla con un mensaje claro) -------------------------------------------------
DO $$
BEGIN
  IF to_regprocedure('public.app_platform_network_offer_action(uuid, text, text)') IS NULL
     OR to_regprocedure('public.app_platform_network_review_report(uuid, text)') IS NULL
     OR to_regprocedure('public.app_platform_network_set_settings(integer, integer, integer)') IS NULL
     OR to_regclass('public.network_events') IS NULL OR to_regclass('public.network_offer_reports') IS NULL THEN
    RAISE EXCEPTION '212 requires migration 198 (ETNARA Network N1) to be applied first';
  END IF;
END $$;

-- 1. Registro de decisiones de Central (solo se añade) -----------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.network_admin_decisions (
  id                 bigserial PRIMARY KEY,
  occurred_at        timestamptz NOT NULL DEFAULT now(),
  actor_user_id      uuid NOT NULL,
  kind               text NOT NULL CHECK (kind IN ('OFFER_ACTION', 'REPORT_REVIEW', 'SETTINGS_CHANGE')),
  -- Sin claves foráneas (como network_events): borrar una oferta u organización nunca arrastra ni bloquea la evidencia.
  organization_id    uuid NULL,
  offer_id           uuid NULL,
  report_id          uuid NULL,
  action             text NOT NULL,
  result             text NULL,
  reason             text NULL,
  reason_missing     boolean NOT NULL DEFAULT false,
  batch_of_report_id uuid NULL,
  before_values      jsonb NULL,
  after_values       jsonb NULL,
  CONSTRAINT network_admin_decisions_action_check CHECK (
    (kind = 'OFFER_ACTION' AND action IN ('PAUSE', 'RESUME', 'CLOSE') AND offer_id IS NOT NULL AND report_id IS NULL)
    OR (kind = 'REPORT_REVIEW' AND action IN ('UPHELD', 'DISMISSED') AND offer_id IS NOT NULL AND report_id IS NOT NULL)
    OR (kind = 'SETTINGS_CHANGE' AND action = 'SET' AND offer_id IS NULL AND report_id IS NULL AND organization_id IS NULL)),
  CONSTRAINT network_admin_decisions_reason_check CHECK (
    (reason IS NULL) = reason_missing AND (reason IS NULL OR char_length(btrim(reason)) BETWEEN 10 AND 300)),
  -- Las acciones sobre ofertas SIEMPRE llevan motivo (198 ya lo exigía); solo la transición de moderación y límites puede faltar.
  CONSTRAINT network_admin_decisions_offer_reason_check CHECK (kind <> 'OFFER_ACTION' OR NOT reason_missing),
  CONSTRAINT network_admin_decisions_batch_check CHECK (batch_of_report_id IS NULL OR (kind = 'REPORT_REVIEW' AND action = 'UPHELD')),
  CONSTRAINT network_admin_decisions_values_check CHECK (
    (kind = 'SETTINGS_CHANGE') = (before_values IS NOT NULL AND after_values IS NOT NULL)
    AND (before_values IS NULL OR (jsonb_typeof(before_values) = 'object'
         AND before_values ?& ARRAY['maxActiveOffersPerOrg', 'maxActiveApplicationsPerCaregiver', 'reportPauseThreshold']
         AND (before_values - ARRAY['maxActiveOffersPerOrg', 'maxActiveApplicationsPerCaregiver', 'reportPauseThreshold']) = '{}'::jsonb
         AND jsonb_typeof(before_values -> 'maxActiveOffersPerOrg') = 'number' AND jsonb_typeof(before_values -> 'maxActiveApplicationsPerCaregiver') = 'number'
         AND jsonb_typeof(before_values -> 'reportPauseThreshold') = 'number'))
    AND (after_values IS NULL OR (jsonb_typeof(after_values) = 'object'
         AND after_values ?& ARRAY['maxActiveOffersPerOrg', 'maxActiveApplicationsPerCaregiver', 'reportPauseThreshold']
         AND (after_values - ARRAY['maxActiveOffersPerOrg', 'maxActiveApplicationsPerCaregiver', 'reportPauseThreshold']) = '{}'::jsonb
         AND jsonb_typeof(after_values -> 'maxActiveOffersPerOrg') = 'number' AND jsonb_typeof(after_values -> 'maxActiveApplicationsPerCaregiver') = 'number'
         AND jsonb_typeof(after_values -> 'reportPauseThreshold') = 'number')))
);
CREATE INDEX IF NOT EXISTS network_admin_decisions_org_idx ON public.network_admin_decisions (organization_id, occurred_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS network_admin_decisions_offer_idx ON public.network_admin_decisions (offer_id, occurred_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS network_admin_decisions_time_idx ON public.network_admin_decisions (occurred_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS network_events_time_idx ON public.network_events (occurred_at DESC, id DESC);

CREATE OR REPLACE FUNCTION public.app_network_audit_append_only()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  RAISE EXCEPTION 'NETWORK_AUDIT_APPEND_ONLY' USING ERRCODE = 'P0001';
END $$;
-- CREATE OR REPLACE TRIGGER: al reaplicar no hay ningún instante sin protección (no se hace DROP + CREATE).
CREATE OR REPLACE TRIGGER network_admin_decisions_append_only BEFORE UPDATE OR DELETE ON public.network_admin_decisions
  FOR EACH ROW EXECUTE FUNCTION public.app_network_audit_append_only();
CREATE OR REPLACE TRIGGER network_admin_decisions_no_truncate BEFORE TRUNCATE ON public.network_admin_decisions
  FOR EACH STATEMENT EXECUTE FUNCTION public.app_network_audit_append_only();
-- 198 protegía network_events por fila; TRUNCATE se saltaba ese trigger.
CREATE OR REPLACE TRIGGER network_events_no_truncate BEFORE TRUNCATE ON public.network_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.app_network_audit_append_only();

ALTER TABLE public.network_admin_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.network_admin_decisions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.network_admin_decisions FROM PUBLIC;
REVOKE ALL ON public.network_admin_decisions FROM app_runtime;
REVOKE ALL ON SEQUENCE public.network_admin_decisions_id_seq FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.network_admin_decisions_id_seq FROM app_runtime;
DROP POLICY IF EXISTS platform_phi_deny ON public.network_admin_decisions;
CREATE POLICY platform_phi_deny ON public.network_admin_decisions AS RESTRICTIVE FOR ALL TO app_runtime
  USING (NOT public.app_is_superadmin()) WITH CHECK (NOT public.app_is_superadmin());

-- 2. Motivo de la moderación en el reporte (no cambia una vez escrito) -------------------------------------------
ALTER TABLE public.network_offer_reports ADD COLUMN IF NOT EXISTS review_reason text NULL;
ALTER TABLE public.network_offer_reports ADD COLUMN IF NOT EXISTS review_batch_of uuid NULL;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'network_offer_reports_review_reason_check') THEN
    ALTER TABLE public.network_offer_reports ADD CONSTRAINT network_offer_reports_review_reason_check
      CHECK (review_reason IS NULL OR char_length(btrim(review_reason)) BETWEEN 10 AND 300);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'network_offer_reports_review_batch_check') THEN
    ALTER TABLE public.network_offer_reports ADD CONSTRAINT network_offer_reports_review_batch_check
      CHECK ((review_reason IS NULL AND review_batch_of IS NULL) OR status <> 'PENDING');
  END IF;
END $$;
CREATE OR REPLACE FUNCTION public.app_network_report_review_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Un reporte ya revisado es evidencia: no se borra (tampoco en cascada al borrar su oferta).
    IF OLD.status <> 'PENDING' THEN RAISE EXCEPTION 'NETWORK_AUDIT_APPEND_ONLY' USING ERRCODE = 'P0001'; END IF;
    RETURN OLD;
  END IF;
  -- El motivo y el bloque solo se escriben en la MISMA transacción que revisa el reporte (reviewed_at = now()); nunca
  -- después (p. ej. añadir un motivo a una revisión hecha sin él) ni se cambian una vez escritos.
  IF (NEW.review_reason IS DISTINCT FROM OLD.review_reason OR NEW.review_batch_of IS DISTINCT FROM OLD.review_batch_of)
     AND (OLD.review_reason IS NOT NULL OR OLD.review_batch_of IS NOT NULL OR NEW.reviewed_at IS DISTINCT FROM now()) THEN
    RAISE EXCEPTION 'NETWORK_AUDIT_APPEND_ONLY' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status <> 'PENDING' AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at
                                  OR NEW.reviewed_by_user_id IS DISTINCT FROM OLD.reviewed_by_user_id) THEN
    RAISE EXCEPTION 'NETWORK_AUDIT_APPEND_ONLY' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER network_offer_reports_review_immutable BEFORE UPDATE OR DELETE ON public.network_offer_reports
  FOR EACH ROW EXECUTE FUNCTION public.app_network_report_review_immutable();
CREATE OR REPLACE TRIGGER network_offer_reports_no_truncate BEFORE TRUNCATE ON public.network_offer_reports
  FOR EACH STATEMENT EXECUTE FUNCTION public.app_network_audit_append_only();

-- 3. Motivo administrativo: 10–300 y sin datos de contacto (nunca datos de quien reportó) ---------------------------
-- Reutiliza el filtro de 198 (app_network_text_problem) y rechaza CUALQUIER categoría que detecte (correo, usuario,
-- enlace, teléfono, dirección, datos de salud y, con la organización, nombres de sus residentes): ese filtro devuelve
-- solo el primer problema, así que aceptar algunas categorías dejaría pasar las demás. También rechaza el nombre (cualquier
-- palabra de 4+ letras) de CUALQUIER cuidadora de la plataforma, no solo de quienes reportaron la oferta: si dependiera de
-- la oferta, el rechazo serviría para averiguar quién la reportó. Un nombre que nadie registró no se puede detectar: la
-- interfaz lo advierte y oculta lo que detecta al mostrar.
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

-- 4. Decisiones con auditoría (envuelven a 198 en la misma transacción) -------------------------------------------
-- Concurrencia: cada una bloquea primero la misma fila que 198 (la oferta, o la fila única de límites) con FOR UPDATE;
-- la segunda decisión concurrente espera, vuelve a leer el estado confirmado y falla con el código de 198 sin dejar
-- registro. Si cualquier paso falla, la transacción entera se deshace: nunca hay decisión sin registro ni registro sin decisión.
CREATE OR REPLACE FUNCTION public.app_platform_network_offer_action_v2(p_offer uuid, p_action text, p_reason text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_actor uuid := public.app_network_require_central();
  v_reason text;
  v_org uuid;
  v_result text;
BEGIN
  IF char_length(btrim(COALESCE(p_reason, ''))) NOT BETWEEN 10 AND 300 THEN RAISE EXCEPTION 'REASON_REQUIRED' USING ERRCODE = 'P0001'; END IF;
  SELECT organization_id INTO v_org FROM public.network_offers WHERE id = p_offer FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NETWORK_OFFER_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  v_reason := public.app_network_admin_reason(p_reason, v_org, p_offer);
  PERFORM public.app_platform_network_offer_action(p_offer, p_action, v_reason);
  SELECT status INTO v_result FROM public.network_offers WHERE id = p_offer;
  INSERT INTO public.network_admin_decisions (actor_user_id, kind, organization_id, offer_id, action, result, reason)
  VALUES (v_actor, 'OFFER_ACTION', v_org, p_offer, p_action, v_result, v_reason);
  RETURN v_result;
END $$;

CREATE OR REPLACE FUNCTION public.app_network_review_core(p_report uuid, p_decision text, p_reason text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_actor uuid := public.app_network_require_central();
  v_offer uuid;
  v_org uuid;
  v_status text;
  v_batch uuid[] := ARRAY[]::uuid[];
  v_result text;
  b uuid;
BEGIN
  IF p_decision NOT IN ('UPHELD', 'DISMISSED') THEN RAISE EXCEPTION 'NETWORK_ACTION_INVALID' USING ERRCODE = 'P0001'; END IF;
  SELECT offer_id INTO v_offer FROM public.network_offer_reports WHERE id = p_report;
  IF NOT FOUND THEN RAISE EXCEPTION 'NETWORK_REPORT_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  -- Mismo orden de bloqueo que 198: primero la oferta, después los reportes.
  SELECT organization_id INTO v_org FROM public.network_offers WHERE id = v_offer FOR UPDATE;
  SELECT status INTO v_status FROM public.network_offer_reports WHERE id = p_report FOR UPDATE;
  IF v_status <> 'PENDING' THEN RAISE EXCEPTION 'NETWORK_REPORT_ALREADY_REVIEWED' USING ERRCODE = 'P0001'; END IF;
  IF p_reason IS NOT NULL THEN p_reason := public.app_network_admin_reason(p_reason, v_org, v_offer); END IF;
  IF p_decision = 'UPHELD' THEN
    SELECT COALESCE(array_agg(id ORDER BY created_at, id), ARRAY[]::uuid[]) INTO v_batch FROM (
      SELECT id, created_at FROM public.network_offer_reports
       WHERE offer_id = v_offer AND status = 'PENDING' AND id <> p_report FOR UPDATE) x;
  END IF;
  PERFORM public.app_platform_network_review_report(p_report, p_decision);
  SELECT status INTO v_result FROM public.network_offers WHERE id = v_offer;
  IF p_reason IS NOT NULL THEN
    UPDATE public.network_offer_reports SET review_reason = p_reason WHERE id = p_report;
  END IF;
  INSERT INTO public.network_admin_decisions (actor_user_id, kind, organization_id, offer_id, report_id, action, result, reason, reason_missing)
  VALUES (v_actor, 'REPORT_REVIEW', v_org, v_offer, p_report, p_decision, v_result, p_reason, p_reason IS NULL);
  FOREACH b IN ARRAY v_batch LOOP
    UPDATE public.network_offer_reports SET review_reason = p_reason, review_batch_of = p_report WHERE id = b;
    INSERT INTO public.network_admin_decisions (actor_user_id, kind, organization_id, offer_id, report_id, action, result, reason, reason_missing, batch_of_report_id)
    VALUES (v_actor, 'REPORT_REVIEW', v_org, v_offer, b, 'UPHELD', v_result, p_reason, p_reason IS NULL, p_report);
  END LOOP;
  RETURN v_result;
END $$;
CREATE OR REPLACE FUNCTION public.app_platform_network_review_report_v2(p_report uuid, p_decision text, p_reason text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_network_require_central();
  IF char_length(btrim(COALESCE(p_reason, ''))) NOT BETWEEN 10 AND 300 THEN RAISE EXCEPTION 'REASON_REQUIRED' USING ERRCODE = 'P0001'; END IF;
  RETURN public.app_network_review_core(p_report, p_decision, p_reason);
END $$;
-- Transición (solo fase 1; 213 le retira el permiso): registra la decisión SIN motivo (reason_missing).
CREATE OR REPLACE FUNCTION public.app_platform_network_review_report_legacy(p_report uuid, p_decision text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_network_require_central();
  RETURN public.app_network_review_core(p_report, p_decision, NULL);
END $$;

CREATE OR REPLACE FUNCTION public.app_network_settings_core(p_offers integer, p_applications integer, p_threshold integer, p_reason text,
                                                            p_expected_updated_at timestamptz)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_actor uuid := public.app_network_require_central();
  s record;
  v_after record;
BEGIN
  SELECT * INTO s FROM public.network_settings WHERE id = 1 FOR UPDATE;
  -- Concurrencia optimista: si otra persona cambió los límites desde que se leyeron, no se pisan. Se compara al
  -- milisegundo porque el cliente recibe updatedAt en JSON (milisegundos); el bloqueo FOR UPDATE serializa los cambios.
  IF p_expected_updated_at IS NOT NULL
     AND date_trunc('milliseconds', s.updated_at) IS DISTINCT FROM date_trunc('milliseconds', p_expected_updated_at) THEN
    RAISE EXCEPTION 'NETWORK_SETTINGS_CHANGED' USING ERRCODE = 'P0001';
  END IF;
  PERFORM public.app_platform_network_set_settings(p_offers, p_applications, p_threshold);
  SELECT * INTO v_after FROM public.network_settings WHERE id = 1;
  INSERT INTO public.network_admin_decisions (actor_user_id, kind, action, reason, reason_missing, before_values, after_values)
  VALUES (v_actor, 'SETTINGS_CHANGE', 'SET', p_reason, p_reason IS NULL,
          jsonb_build_object('maxActiveOffersPerOrg', s.max_active_offers_per_org, 'maxActiveApplicationsPerCaregiver', s.max_active_applications_per_caregiver,
                             'reportPauseThreshold', s.report_pause_threshold),
          jsonb_build_object('maxActiveOffersPerOrg', v_after.max_active_offers_per_org, 'maxActiveApplicationsPerCaregiver', v_after.max_active_applications_per_caregiver,
                             'reportPauseThreshold', v_after.report_pause_threshold));
  RETURN v_after.updated_at;
END $$;
CREATE OR REPLACE FUNCTION public.app_platform_network_set_settings_v2(p_offers integer, p_applications integer, p_threshold integer, p_reason text,
                                                                      p_expected_updated_at timestamptz)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_network_require_central();
  RETURN public.app_network_settings_core(p_offers, p_applications, p_threshold, public.app_network_admin_reason(p_reason, NULL, NULL), p_expected_updated_at);
END $$;
-- Transición (solo fase 1; 213 le retira el permiso).
CREATE OR REPLACE FUNCTION public.app_platform_network_set_settings_legacy(p_offers integer, p_applications integer, p_threshold integer)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_network_require_central();
  RETURN public.app_network_settings_core(p_offers, p_applications, p_threshold, NULL, NULL);
END $$;

-- 5. Lecturas de Central (A9, A10 y reportes con su revisión) ---------------------------------------------------
-- A9: closed_reason y solicitudes aceptadas en la lista (máximo 200, como 198; la paginación es A6, N5B).
CREATE OR REPLACE FUNCTION public.app_platform_network_offers_v2(p_org uuid, p_status text)
RETURNS TABLE (id uuid, organization_id uuid, organization_name text, status text, title text, municipality text, starts_at timestamptz,
               pay_type text, pay_amount_cents integer, seats integer, applications integer, accepted_applications integer, pending_reports integer,
               paused_reason text, closed_reason text, published_at timestamptz, expires_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
BEGIN
  PERFORM public.app_network_require_central();
  RETURN QUERY
  SELECT o.id, o.organization_id, org.name, o.status, o.title, o.municipality, o.starts_at, o.pay_type, o.pay_amount_cents, o.seats,
         (SELECT count(*)::integer FROM public.network_applications a WHERE a.offer_id = o.id),
         (SELECT count(*)::integer FROM public.network_applications a WHERE a.offer_id = o.id AND a.status = 'ACCEPTED'),
         (SELECT count(*)::integer FROM public.network_offer_reports r WHERE r.offer_id = o.id AND r.status = 'PENDING'),
         o.paused_reason, CASE WHEN o.status = 'CLOSED' THEN o.closed_reason END, o.published_at, o.expires_at
    FROM public.network_offers o JOIN public.organizations org ON org.id = o.organization_id
   WHERE (p_org IS NULL OR o.organization_id = p_org) AND (p_status IS NULL OR o.status = p_status) AND o.status <> 'DRAFT'
   ORDER BY o.published_at DESC NULLS LAST, o.id DESC LIMIT 200;
END $$;
-- A10: cualquier oferta (no borrador) por id, aunque no esté entre las 200 más recientes.
CREATE OR REPLACE FUNCTION public.app_platform_network_offer(p_offer uuid)
RETURNS TABLE (id uuid, organization_id uuid, organization_name text, status text, title text, municipality text, starts_at timestamptz,
               pay_type text, pay_amount_cents integer, seats integer, applications integer, accepted_applications integer, pending_reports integer,
               paused_reason text, closed_reason text, published_at timestamptz, expires_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
BEGIN
  PERFORM public.app_network_require_central();
  RETURN QUERY
  SELECT o.id, o.organization_id, org.name, o.status, o.title, o.municipality, o.starts_at, o.pay_type, o.pay_amount_cents, o.seats,
         (SELECT count(*)::integer FROM public.network_applications a WHERE a.offer_id = o.id),
         (SELECT count(*)::integer FROM public.network_applications a WHERE a.offer_id = o.id AND a.status = 'ACCEPTED'),
         (SELECT count(*)::integer FROM public.network_offer_reports r WHERE r.offer_id = o.id AND r.status = 'PENDING'),
         o.paused_reason, CASE WHEN o.status = 'CLOSED' THEN o.closed_reason END, o.published_at, o.expires_at
    FROM public.network_offers o JOIN public.organizations org ON org.id = o.organization_id
   WHERE o.id = p_offer AND o.status <> 'DRAFT';
  IF NOT FOUND THEN RAISE EXCEPTION 'NETWORK_OFFER_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
END $$;
-- Reportes con su revisión (quién, cuándo, motivo, en bloque) y filtro por oferta. NUNCA quién reportó.
CREATE OR REPLACE FUNCTION public.app_platform_network_reports_v2(p_status text, p_offer uuid)
RETURNS TABLE (id uuid, offer_id uuid, organization_name text, offer_title text, offer_status text, reason text, note text, status text,
               created_at timestamptz, pending_for_offer integer, counts_for_pause boolean, reviewed_at timestamptz, reviewer_email text,
               review_reason text, review_batch_of uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
BEGIN
  PERFORM public.app_network_require_central();
  RETURN QUERY
  SELECT r.id, r.offer_id, org.name, o.title, o.status, r.reason, r.note, r.status, r.created_at,
         (SELECT count(*)::integer FROM public.network_offer_reports x WHERE x.offer_id = r.offer_id AND x.status = 'PENDING'),
         r.counts_for_pause, r.reviewed_at, u.email, r.review_reason, r.review_batch_of
    FROM public.network_offer_reports r
    JOIN public.network_offers o ON o.id = r.offer_id
    JOIN public.organizations org ON org.id = r.organization_id
    LEFT JOIN public.users u ON u.id = r.reviewed_by_user_id
   WHERE (p_status IS NULL OR r.status = p_status) AND (p_offer IS NULL OR r.offer_id = p_offer)
   ORDER BY r.created_at DESC, r.id DESC LIMIT 200;
END $$;

-- 6. A3 · auditoría unificada (cuatro fuentes, cursor estable) ----------------------------------------------------
-- Orden total y estable: (sort_ts DESC, src DESC, key DESC). `key` es único dentro de cada fuente y `src` distingue
-- las fuentes, así que ninguna fila sale dos veces ni se salta al paginar con el cursor (sort_ts, src, key).
--   src 4 DECISION  network_admin_decisions (actor, motivo, resultado)
--   src 3 EVENT     network_events: SOLO eventos administrativos o del sistema (lista cerrada). Nunca los que origina una
--                   cuidadora (solicitar, aceptar, declinar, retirar, revocar consentimiento, reportar), ni ninguno cuyo
--                   actor sea la cuidadora de la solicitud. OFFER_PAUSED_REPORTS sale sin actor y solo con el día.
--                   Los eventos de decisiones que ya tienen registro en DECISION (misma transacción y actor) no se repiten.
--   src 2 IDENTITY  verificaciones y revocaciones de identidad (actor y motivo)
--   src 1 PRODUCT   cambios de productos Care/Network (197, solo lectura)
-- Nunca devuelve reporter_user_id, la nota del reporte ni nada que identifique a quien reportó.
CREATE OR REPLACE FUNCTION public.app_platform_network_audit(p_org uuid, p_offer uuid, p_sources text[], p_from timestamptz, p_to timestamptz,
                                                            p_cursor_ts timestamptz, p_cursor_src integer, p_cursor_key text, p_limit integer)
RETURNS TABLE (sort_ts timestamptz, src integer, key text, source text, kind text, action text, result text, day_only boolean,
               organization_id uuid, organization_name text, offer_id uuid, offer_title text, report_id uuid, batch_of_report_id uuid,
               actor_email text, reason text, reason_missing boolean, before_values jsonb, after_values jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
DECLARE
  -- Hasta 100 filas por página; la ruta pide una más (101) para saber si hay página siguiente.
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 101);
  v_all boolean := p_sources IS NULL OR cardinality(p_sources) = 0;
BEGIN
  PERFORM public.app_network_require_central();
  IF NOT v_all AND EXISTS (SELECT 1 FROM unnest(p_sources) s WHERE s NOT IN ('DECISION', 'EVENT', 'IDENTITY', 'PRODUCT')) THEN
    RAISE EXCEPTION 'INVALID_PAYLOAD' USING ERRCODE = '22023';
  END IF;
  IF (p_cursor_ts IS NULL) <> (p_cursor_src IS NULL) OR (p_cursor_ts IS NULL) <> (p_cursor_key IS NULL) THEN
    RAISE EXCEPTION 'INVALID_PAYLOAD' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  WITH src_rows AS (
    SELECT d.occurred_at AS sort_ts, 4 AS src, lpad(d.id::text, 20, '0') AS key, 'DECISION'::text AS source, d.kind, d.action, d.result,
           false AS day_only, d.organization_id, d.offer_id, d.report_id, d.batch_of_report_id, d.actor_user_id AS actor,
           d.reason, d.reason_missing, d.before_values, d.after_values
      FROM public.network_admin_decisions d
     WHERE (v_all OR 'DECISION' = ANY (p_sources))
       AND (p_org IS NULL OR d.organization_id = p_org) AND (p_offer IS NULL OR d.offer_id = p_offer)
    UNION ALL
    SELECT CASE WHEN e.event = 'OFFER_PAUSED_REPORTS'
                THEN (date_trunc('day', e.occurred_at AT TIME ZONE 'America/Puerto_Rico')) AT TIME ZONE 'America/Puerto_Rico'
                ELSE e.occurred_at END,
           -- Solo el día: la clave no puede ser el id (secuencial: acotaría la hora entre eventos vecinos). Se usa la oferta,
           -- el día y el ordinal dentro de ese día y oferta (estable y única).
           3, CASE WHEN e.event = 'OFFER_PAUSED_REPORTS'
                   THEN 'd' || md5(COALESCE(e.offer_id::text, '') || ':' || (e.occurred_at AT TIME ZONE 'America/Puerto_Rico')::date::text) || ':'
                        || lpad((row_number() OVER (PARTITION BY e.event, e.offer_id, (e.occurred_at AT TIME ZONE 'America/Puerto_Rico')::date ORDER BY e.id))::text, 4, '0')
                   ELSE lpad(e.id::text, 20, '0') END, 'EVENT', e.event, NULL, NULL, e.event = 'OFFER_PAUSED_REPORTS', e.organization_id, e.offer_id, NULL, NULL,
           CASE WHEN e.event = 'OFFER_PAUSED_REPORTS' THEN NULL ELSE e.actor_user_id END, NULL, false, NULL, NULL
      FROM public.network_events e
     WHERE (v_all OR 'EVENT' = ANY (p_sources))
       AND (p_org IS NULL OR e.organization_id = p_org) AND (p_offer IS NULL OR e.offer_id = p_offer)
       AND (e.event IN ('OFFER_CREATED', 'OFFER_UPDATED', 'OFFER_PUBLISHED', 'OFFER_RESUMED', 'OFFER_FILLED', 'OFFER_EXPIRED',
                        'OFFER_PAUSED_IDENTITY', 'OFFER_PAUSED_REPORTS', 'IDENTITY_EXPIRY_NOTICE',
                        'APPLICATION_SHORTLIST', 'APPLICATION_SELECT', 'APPLICATION_REJECT', 'APPLICATION_REJECTED',
                        'APPLICATION_EXPIRED', 'APPLICATION_CLOSED',
                        'CENTRAL_PAUSE', 'CENTRAL_RESUME', 'CENTRAL_CLOSE', 'REPORT_UPHELD', 'REPORT_DISMISSED', 'SETTINGS_UPDATED')
            OR e.event LIKE 'OFFER\_CLOSED\_%' OR e.event LIKE 'OFFERS\_PAUSED\_%' OR e.event LIKE 'APPLICATION\_HIRED\_%')
       -- Nunca un evento cuyo actor sea la cuidadora de la solicitud.
       AND NOT EXISTS (SELECT 1 FROM public.network_applications a JOIN public.workers w ON w.id = a.worker_id
                        WHERE a.id = e.application_id AND w.user_id = e.actor_user_id)
       -- Sin duplicar: las decisiones de Central con registro propio (misma transacción, mismo actor) — solo si las
       -- decisiones están entre las fuentes pedidas; si no, el evento es la única forma de verlas.
       AND NOT ((v_all OR 'DECISION' = ANY (p_sources)) AND e.event IN ('CENTRAL_PAUSE', 'CENTRAL_RESUME', 'CENTRAL_CLOSE', 'REPORT_UPHELD', 'REPORT_DISMISSED', 'SETTINGS_UPDATED')
                AND EXISTS (SELECT 1 FROM public.network_admin_decisions d
                             WHERE d.occurred_at = e.occurred_at AND d.actor_user_id = e.actor_user_id
                               AND d.kind = CASE WHEN e.event LIKE 'CENTRAL\_%' THEN 'OFFER_ACTION' WHEN e.event LIKE 'REPORT\_%' THEN 'REPORT_REVIEW' ELSE 'SETTINGS_CHANGE' END)
                AND (p_org IS NULL OR EXISTS (SELECT 1 FROM public.network_admin_decisions d2 WHERE d2.occurred_at = e.occurred_at AND d2.actor_user_id = e.actor_user_id
                                                 AND (d2.organization_id = p_org OR d2.kind = 'SETTINGS_CHANGE'))))
    UNION ALL
    SELECT v.verified_at, 2, v.id::text || ':V', 'IDENTITY', 'IDENTITY_VERIFIED', NULL, NULL, false, v.organization_id, NULL, NULL, NULL,
           v.verified_by_user_id, NULL, false, NULL, NULL
      FROM public.organization_identity_verifications v
     WHERE (v_all OR 'IDENTITY' = ANY (p_sources)) AND p_offer IS NULL AND (p_org IS NULL OR v.organization_id = p_org)
    UNION ALL
    SELECT v.revoked_at, 2, v.id::text || ':R', 'IDENTITY', 'IDENTITY_REVOKED', NULL, NULL, false, v.organization_id, NULL, NULL, NULL,
           v.revoked_by_user_id, v.revoke_reason, v.revoke_reason IS NULL, NULL, NULL
      FROM public.organization_identity_verifications v
     WHERE v.revoked_at IS NOT NULL AND (v_all OR 'IDENTITY' = ANY (p_sources)) AND p_offer IS NULL AND (p_org IS NULL OR v.organization_id = p_org)
    UNION ALL
    SELECT pe.occurred_at, 1, pe.id::text, 'PRODUCT', 'PRODUCT_' || pe.product, CASE WHEN pe.enabled THEN 'ENABLED' ELSE 'DISABLED' END, NULL, false,
           pe.organization_id, NULL, NULL, NULL, pe.actor_user_id, pe.reason, false, NULL, NULL
      FROM public.organization_product_events pe
     WHERE (v_all OR 'PRODUCT' = ANY (p_sources)) AND p_offer IS NULL AND (p_org IS NULL OR pe.organization_id = p_org)
  )
  SELECT r.sort_ts, r.src, r.key, r.source, r.kind, r.action, r.result, r.day_only, r.organization_id, org.name, r.offer_id, o.title,
         r.report_id, r.batch_of_report_id, u.email, r.reason, r.reason_missing, r.before_values, r.after_values
    FROM src_rows r
    LEFT JOIN public.organizations org ON org.id = r.organization_id
    LEFT JOIN public.network_offers o ON o.id = r.offer_id
    LEFT JOIN public.users u ON u.id = r.actor
   WHERE (p_from IS NULL OR r.sort_ts >= p_from) AND (p_to IS NULL OR r.sort_ts < p_to)
     AND (p_cursor_ts IS NULL OR (r.sort_ts, r.src, r.key) < (p_cursor_ts, p_cursor_src, p_cursor_key))
   ORDER BY r.sort_ts DESC, r.src DESC, r.key DESC
   LIMIT v_limit;
END $$;

-- 7. Permisos: solo las funciones que usan las rutas de Central; nada para PUBLIC ------------------------------------
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
      'public.app_network_audit_append_only()', 'public.app_network_report_review_immutable()', 'public.app_network_admin_reason(text, uuid, uuid)',
      'public.app_network_review_core(uuid, text, text)', 'public.app_network_settings_core(integer, integer, integer, text, timestamptz)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM app_runtime', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
      'public.app_platform_network_offer_action_v2(uuid, text, text)', 'public.app_platform_network_review_report_v2(uuid, text, text)',
      'public.app_platform_network_review_report_legacy(uuid, text)',
      'public.app_platform_network_set_settings_v2(integer, integer, integer, text, timestamptz)',
      'public.app_platform_network_set_settings_legacy(integer, integer, integer)',
      'public.app_platform_network_offers_v2(uuid, text)', 'public.app_platform_network_offer(uuid)',
      'public.app_platform_network_reports_v2(text, uuid)',
      'public.app_platform_network_audit(uuid, uuid, text[], timestamptz, timestamptz, timestamptz, integer, text, integer)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_runtime', f);
  END LOOP;
END $$;

-- 8. Comprobación final (falla cerrada) ---------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.role_table_grants
              WHERE grantee IN ('app_runtime', 'PUBLIC') AND table_schema = 'public' AND table_name = 'network_admin_decisions') THEN
    RAISE EXCEPTION '212 final check: no direct privileges on network_admin_decisions';
  END IF;
  IF has_function_privilege('app_runtime', 'public.app_network_review_core(uuid, text, text)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_network_settings_core(integer, integer, integer, text, timestamptz)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'public.app_platform_network_audit(uuid, uuid, text[], timestamptz, timestamptz, timestamptz, integer, text, integer)', 'EXECUTE') THEN
    RAISE EXCEPTION '212 final check: unexpected function privileges';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public' AND p.proname IN ('app_network_admin_reason', 'app_network_review_core', 'app_network_settings_core',
                     'app_platform_network_offer_action_v2', 'app_platform_network_review_report_v2', 'app_platform_network_review_report_legacy',
                     'app_platform_network_set_settings_v2', 'app_platform_network_set_settings_legacy', 'app_platform_network_offers_v2',
                     'app_platform_network_offer', 'app_platform_network_reports_v2', 'app_platform_network_audit')
                AND (NOT p.prosecdef OR p.proconfig IS NULL OR NOT ('search_path=pg_catalog, public' = ANY (p.proconfig)))) THEN
    RAISE EXCEPTION '212 final check: every new function must be SECURITY DEFINER with a fixed search_path';
  END IF;
END $$;
