-- 216 · ETNARA Network N5P: privacidad de las horas exactas de reportes y avisos. 15-dic-2026. Autorizado por Rafa (21:26)
-- como requisito obligatorio antes de la apertura privada; rama aislada sobre N5C, sin fusionar ni desplegar.
--
-- Objetivo: que nadie fuera de ETNARA Central pueda deducir QUIÉN reportó una oferta por CUÁNDO ocurrió algo.
-- Decisiones de Rafa:
--   1. El aviso a la organización de una retención por reportes se entrega en ventanas fijas: 07:00 y 17:00 hora de
--      Puerto Rico (sin horario de verano). El aviso lleva la hora de la ventana, nunca la del reporte.
--   2/3. La retención (la medida de protección) sigue siendo inmediata, con las condiciones de siempre. Solo se retrasa el aviso.
--   4. Central sigue pudiendo intervenir de inmediato (su aviso NETWORK_REPORT_PENDING sigue llegando al momento; desde ahora
--      uno por oferta mientras no lo lea, para que la llegada de avisos no fije la hora de cada reporte).
--   5. Central ve los reportes solo por fecha (sin hora), también en el orden y en el cursor de la lista.
--
-- No modifica 198. Un disparador sobre notifications intercepta el aviso que 198 y 215 crean en el momento y lo pasa a una
-- cola diferida. Las dos listas de reportes de Central (212 y 214) se redefinen con la MISMA firma para devolver solo la
-- fecha (compatibles con el código anterior y el nuevo); la de 198, sin uso, deja de estar disponible para app_runtime. La evidencia original (network_offer_reports.
-- created_at, network_events.occurred_at) se conserva intacta y sin acceso para la aplicación.
-- Reversión: ops/216_network_privacidad_horas.rollback.sql (entrega en el acto los avisos pendientes, sin perder ni duplicar).

-- 0. Requisito: 215 aplicada -----------------------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regprocedure('public.app_network_org_pause(uuid, text, text)') IS NULL OR to_regclass('public.network_org_decisions') IS NULL THEN
    RAISE EXCEPTION '216 requires migration 215 (N5C) to be applied first';
  END IF;
END $$;

-- 1. Ventanas de entrega ----------------------------------------------------------------------------------------------
-- La próxima ventana (07:00 o 17:00, hora de Puerto Rico) ESTRICTAMENTE posterior al instante dado.
CREATE OR REPLACE FUNCTION public.app_network_notice_window(p_at timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT min(w) FROM (
    SELECT ((d + t) AT TIME ZONE 'America/Puerto_Rico') AS w
      FROM (SELECT (p_at AT TIME ZONE 'America/Puerto_Rico')::date AS base) b,
           LATERAL (VALUES (b.base), (b.base + 1)) AS days(d),
           LATERAL (VALUES (time '07:00'), (time '17:00')) AS times(t)
  ) c WHERE w > p_at
$$;

-- 2. Cola de avisos diferidos a la organización ------------------------------------------------------------------------
-- Una fila por oferta, tipo de aviso y ventana: varias retenciones de la misma oferta antes de la misma ventana se
-- entregan como un solo aviso. Los destinatarios se resuelven al entregar (administración activa en ese momento).
-- created_at es evidencia interna (hora real); nadie de la aplicación la lee.
CREATE TABLE IF NOT EXISTS public.network_deferred_org_notices (
  id                bigserial PRIMARY KEY,
  organization_id   uuid NOT NULL REFERENCES public.organizations(id),
  offer_id          uuid NOT NULL REFERENCES public.network_offers(id),
  notice_type       text NOT NULL CHECK (notice_type IN ('NETWORK_OFFERS_PAUSED')),
  entity_type       text NOT NULL CHECK (entity_type IN ('network_offer')),
  deliver_at        timestamptz NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  delivered_at      timestamptz,
  delivered_count   integer,
  CONSTRAINT network_deferred_org_notices_window UNIQUE (offer_id, notice_type, deliver_at),
  CONSTRAINT network_deferred_org_notices_delivery CHECK ((delivered_at IS NULL) = (delivered_count IS NULL))
);
CREATE INDEX IF NOT EXISTS network_deferred_org_notices_due_idx ON public.network_deferred_org_notices (deliver_at, id) WHERE delivered_at IS NULL;

-- Protección: sin borrado ni vaciado; la única modificación admitida es marcarla entregada una vez.
CREATE OR REPLACE FUNCTION public.app_network_deferred_notice_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.delivered_at IS NULL AND NEW.delivered_at IS NOT NULL
     AND (NEW.id, NEW.organization_id, NEW.offer_id, NEW.notice_type, NEW.entity_type, NEW.deliver_at, NEW.created_at)
         IS NOT DISTINCT FROM (OLD.id, OLD.organization_id, OLD.offer_id, OLD.notice_type, OLD.entity_type, OLD.deliver_at, OLD.created_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'NETWORK_AUDIT_APPEND_ONLY' USING ERRCODE = 'P0001';
END $$;
CREATE OR REPLACE TRIGGER network_deferred_org_notices_guard BEFORE UPDATE OR DELETE ON public.network_deferred_org_notices
  FOR EACH ROW EXECUTE FUNCTION public.app_network_deferred_notice_guard();
CREATE OR REPLACE TRIGGER network_deferred_org_notices_no_truncate BEFORE TRUNCATE ON public.network_deferred_org_notices
  FOR EACH STATEMENT EXECUTE FUNCTION public.app_network_audit_append_only();
ALTER TABLE public.network_deferred_org_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.network_deferred_org_notices FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.network_deferred_org_notices FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.network_deferred_org_notices_id_seq FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    EXECUTE 'REVOKE ALL ON public.network_deferred_org_notices FROM app_runtime';
    EXECUTE 'REVOKE ALL ON SEQUENCE public.network_deferred_org_notices_id_seq FROM app_runtime';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'network_deferred_org_notices' AND policyname = 'platform_phi_deny') THEN
    CREATE POLICY platform_phi_deny ON public.network_deferred_org_notices AS RESTRICTIVE FOR ALL USING (false) WITH CHECK (false);
  END IF;
END $$;

-- 3. Interceptar los avisos que fijan la hora de un reporte --------------------------------------------------------------
-- a) NETWORK_OFFERS_PAUSED a la organización creado EN LA MISMA TRANSACCIÓN que una retención por reportes de esa oferta
--    (198 app_network_cg_report y el disparador de 215 registran OFFER_PAUSED_REPORTS justo antes, con occurred_at = now(),
--    el instante de la transacción): no se crea; pasa a la cola de la próxima ventana. Las demás retenciones (Central,
--    identidad, Network apagado, suspensión) avisan como siempre: no revelan nada de quien reportó.
-- b) NETWORK_REPORT_PENDING a Central: llega al momento (decisión 4), pero uno por oferta y persona mientras no lo lea.
-- Sin interruptor para saltarse el diferimiento: la entrega y la reversión nunca ocurren en la misma transacción que una
-- retención por reportes, así que sus avisos no cumplen la condición y no se vuelven a interceptar.
CREATE OR REPLACE FUNCTION public.app_network_defer_report_notice()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.notification_type = 'NETWORK_OFFERS_PAUSED' THEN
    IF EXISTS (SELECT 1 FROM public.network_events e WHERE e.offer_id = NEW.related_entity_id AND e.event = 'OFFER_PAUSED_REPORTS'
                  AND e.occurred_at = now()) THEN
      INSERT INTO public.network_deferred_org_notices (organization_id, offer_id, notice_type, entity_type, deliver_at)
      SELECT o.organization_id, o.id, 'NETWORK_OFFERS_PAUSED', 'network_offer', public.app_network_notice_window(now())
        FROM public.network_offers o WHERE o.id = NEW.related_entity_id
      ON CONFLICT ON CONSTRAINT network_deferred_org_notices_window DO NOTHING;
      RETURN NULL;
    END IF;
  ELSIF NEW.notification_type = 'NETWORK_REPORT_PENDING' THEN
    -- El reporte que retiene la oferta avisa siempre: Central sabe al momento que la organización ya está afectada.
    IF NOT EXISTS (SELECT 1 FROM public.network_events e WHERE e.offer_id = NEW.related_entity_id AND e.event = 'OFFER_PAUSED_REPORTS'
                      AND e.occurred_at = now())
       AND EXISTS (SELECT 1 FROM public.notifications n WHERE n.user_id = NEW.user_id AND n.notification_type = 'NETWORK_REPORT_PENDING'
                  AND n.related_entity_id = NEW.related_entity_id AND n.read_at IS NULL) THEN
      RETURN NULL;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER notifications_network_report_privacy BEFORE INSERT ON public.notifications
  FOR EACH ROW WHEN (NEW.related_entity_type = 'network_offer' AND NEW.notification_type IN ('NETWORK_OFFERS_PAUSED', 'NETWORK_REPORT_PENDING'))
  EXECUTE FUNCTION public.app_network_defer_report_notice();

-- 4. Entrega -------------------------------------------------------------------------------------------------------------
-- Idempotente y segura con varios procesos: cada fila vencida se bloquea (SKIP LOCKED), se entrega y se marca en la misma
-- transacción. Si el proceso se interrumpe, la transacción se deshace y la fila sigue pendiente: ni se pierde ni se duplica.
-- El aviso lleva la hora de la ventana (created_at = deliver_at), aunque la tarea pase más tarde.
CREATE OR REPLACE FUNCTION public.app_network_deferred_notices_deliver_at(p_now timestamptz)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE r record; n integer; total integer := 0;
BEGIN
  FOR r IN SELECT * FROM public.network_deferred_org_notices d WHERE d.delivered_at IS NULL AND d.deliver_at <= p_now
            ORDER BY d.deliver_at, d.id LIMIT 500 FOR UPDATE SKIP LOCKED LOOP
    INSERT INTO public.notifications (organization_id, user_id, notification_type, related_entity_type, related_entity_id, channel, status, created_at)
    SELECT r.organization_id, a, r.notice_type, r.entity_type, r.offer_id, 'in_app', 'pending', r.deliver_at
      FROM public.app_network_org_admin_users(r.organization_id) a;
    GET DIAGNOSTICS n = ROW_COUNT;
    UPDATE public.network_deferred_org_notices SET delivered_at = now(), delivered_count = n WHERE id = r.id;
    total := total + 1;
  END LOOP;
  RETURN total;
END $$;
-- Para la tarea periódica (app_runtime): solo entrega lo que ya venció; no recibe la hora de fuera.
CREATE OR REPLACE FUNCTION public.app_network_deferred_notices_tick()
RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT public.app_network_deferred_notices_deliver_at(now())
$$;

-- Avisos vencidos sin entregar (para el registro de arranque cuando la tarea periódica está apagada). Solo un número.
CREATE OR REPLACE FUNCTION public.app_network_deferred_notices_overdue()
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT count(*)::integer FROM public.network_deferred_org_notices d WHERE d.delivered_at IS NULL AND d.deliver_at <= now()
$$;

-- 5. Reportes para Central solo por fecha (redefinición de 212 y 214, misma firma) ---------------------------------------
-- created_at deja de ser la hora real: es el MEDIODÍA (12:00 de Puerto Rico) de la fecha del reporte. Orden por (fecha, id):
-- dentro del mismo día el orden es por id (aleatorio), así ni el orden ni el cursor (que el código arma con created_at)
-- revelan la hora. Misma firma y mismas columnas: el código de N5C y el de N5P funcionan igual con o sin la 216.
-- El cursor de la página se interpreta por su fecha (un cursor emitido antes de la 216, con hora, se reduce a su fecha).
-- La hora real sigue en network_offer_reports.created_at, sin acceso para la aplicación.
CREATE OR REPLACE FUNCTION public.app_network_report_noon(p_at timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT (((p_at AT TIME ZONE 'America/Puerto_Rico')::date + time '12:00') AT TIME ZONE 'America/Puerto_Rico')
$$;

CREATE OR REPLACE FUNCTION public.app_platform_network_reports_v2(p_status text, p_offer uuid)
RETURNS TABLE (id uuid, offer_id uuid, organization_name text, offer_title text, offer_status text, reason text, note text, status text,
               created_at timestamptz, pending_for_offer integer, counts_for_pause boolean, reviewed_at timestamptz, reviewer_email text,
               review_reason text, review_batch_of uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
BEGIN
  PERFORM public.app_network_require_central();
  RETURN QUERY
  SELECT r.id, r.offer_id, org.name, o.title, o.status, r.reason, r.note, r.status, public.app_network_report_noon(r.created_at),
         (SELECT count(*)::integer FROM public.network_offer_reports x WHERE x.offer_id = r.offer_id AND x.status = 'PENDING'),
         r.counts_for_pause, r.reviewed_at, u.email, r.review_reason, r.review_batch_of
    FROM public.network_offer_reports r
    JOIN public.network_offers o ON o.id = r.offer_id
    JOIN public.organizations org ON org.id = r.organization_id
    LEFT JOIN public.users u ON u.id = r.reviewed_by_user_id
   WHERE (p_status IS NULL OR r.status = p_status) AND (p_offer IS NULL OR r.offer_id = p_offer)
   ORDER BY ((r.created_at AT TIME ZONE 'America/Puerto_Rico')::date) DESC, r.id DESC LIMIT 200;
END $$;

CREATE OR REPLACE FUNCTION public.app_platform_network_reports_page(p_status text, p_offer uuid, p_org uuid, p_cursor_ts timestamptz, p_cursor_id uuid,
                                                                  p_limit integer)
RETURNS TABLE (id uuid, offer_id uuid, organization_name text, offer_title text, offer_status text, reason text, note text, status text,
               created_at timestamptz, pending_for_offer integer, counts_for_pause boolean, reviewed_at timestamptz, reviewer_email text,
               review_reason text, review_batch_of uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 101);
  v_day date := (p_cursor_ts AT TIME ZONE 'America/Puerto_Rico')::date;
  -- Un cursor emitido antes de la 216 (con la hora real, no el mediodía) vuelve a empezar ese día: puede repetir filas de
  -- ese día, nunca saltarlas.
  v_id uuid := CASE WHEN p_cursor_ts IS NOT NULL AND p_cursor_ts <> public.app_network_report_noon(p_cursor_ts)
                    THEN 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid ELSE p_cursor_id END;
BEGIN
  PERFORM public.app_network_require_central();
  IF (p_cursor_ts IS NULL) <> (p_cursor_id IS NULL) THEN RAISE EXCEPTION 'INVALID_PAYLOAD' USING ERRCODE = '22023'; END IF;
  RETURN QUERY
  SELECT r.id, r.offer_id, org.name, o.title, o.status, r.reason, r.note, r.status, public.app_network_report_noon(r.created_at),
         (SELECT count(*)::integer FROM public.network_offer_reports x WHERE x.offer_id = r.offer_id AND x.status = 'PENDING'),
         r.counts_for_pause, r.reviewed_at, u.email, r.review_reason, r.review_batch_of
    FROM public.network_offer_reports r
    JOIN public.network_offers o ON o.id = r.offer_id
    JOIN public.organizations org ON org.id = r.organization_id
    LEFT JOIN public.users u ON u.id = r.reviewed_by_user_id
   WHERE (p_status IS NULL OR r.status = p_status) AND (p_offer IS NULL OR r.offer_id = p_offer) AND (p_org IS NULL OR r.organization_id = p_org)
     AND (p_cursor_ts IS NULL OR (((r.created_at AT TIME ZONE 'America/Puerto_Rico')::date), r.id) < (v_day, v_id))
   ORDER BY ((r.created_at AT TIME ZONE 'America/Puerto_Rico')::date) DESC, r.id DESC
   LIMIT v_limit;
END $$;

-- Orden por (fecha de Puerto Rico, id) con índice (la expresión es inmutable; el de 214 por hora deja de servir aquí).
CREATE INDEX IF NOT EXISTS network_offer_reports_central_day_idx
  ON public.network_offer_reports (((created_at AT TIME ZONE 'America/Puerto_Rico')::date) DESC, id DESC);

-- 6. Permisos -------------------------------------------------------------------------------------------------------------
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
      'public.app_network_notice_window(timestamptz)', 'public.app_network_deferred_notice_guard()', 'public.app_network_report_noon(timestamptz)',
      'public.app_network_defer_report_notice()', 'public.app_network_deferred_notices_deliver_at(timestamptz)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM app_runtime', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['public.app_network_deferred_notices_tick()', 'public.app_network_deferred_notices_overdue()',
      'public.app_platform_network_reports_v2(text, uuid)', 'public.app_platform_network_reports_page(text, uuid, uuid, timestamptz, uuid, integer)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_runtime', f);
  END LOOP;
  -- La lista de 198 (sin uso en el código desde 212) devuelve la hora exacta: la aplicación deja de poder usarla.
  REVOKE ALL ON FUNCTION public.app_platform_network_reports(text) FROM PUBLIC;
  REVOKE ALL ON FUNCTION public.app_platform_network_reports(text) FROM app_runtime;
END $$;

-- 7. Comprobaciones finales -----------------------------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT has_function_privilege('app_runtime', 'public.app_platform_network_reports_page(text, uuid, uuid, timestamptz, uuid, integer)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'public.app_platform_network_reports_v2(text, uuid)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_platform_network_reports(text)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_network_deferred_notices_deliver_at(timestamptz)', 'EXECUTE')
     OR has_table_privilege('app_runtime', 'public.network_deferred_org_notices', 'SELECT') THEN
    RAISE EXCEPTION '216: unexpected privileges for app_runtime';
  END IF;
  IF public.app_network_notice_window('2026-12-15 10:59:59+00') <> '2026-12-15 11:00:00+00'
     OR public.app_network_notice_window('2026-12-15 11:00:00+00') <> '2026-12-15 21:00:00+00'
     OR public.app_network_notice_window('2026-12-15 21:00:00+00') <> '2026-12-16 11:00:00+00'
     OR public.app_network_notice_window('2026-12-16 03:30:00+00') <> '2026-12-16 11:00:00+00' THEN
    RAISE EXCEPTION '216: notice windows are wrong';
  END IF;
END $$;
