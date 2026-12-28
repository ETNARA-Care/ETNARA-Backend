-- 215 · ETNARA Network N5C: liberación individual de solicitudes aceptadas, pausa voluntaria de ofertas por la organización
-- y su reanudación, con avisos a las cuidadoras afectadas e historial de decisiones. 15-dic-2026. Autorizado por Rafa
-- (20:15) con las decisiones D1–D8; rama aislada, sin fusionar ni desplegar.
--
-- Solo AÑADE sobre 214 (N5B). No modifica el archivo ni las funciones de 198: las funciones nuevas envuelven a las de 198
-- en la misma transacción. Cambios sobre objetos anteriores, todos revertidos por ops/215_…rollback.sql:
--   * D1: la restricción network_offers_paused_reason_check admite además ORGANIZATION (pausa voluntaria).
--   * app_platform_network_offer_action_v2 (212): Central retiene también una oferta en pausa voluntaria.
--   * app_network_audit_rows (214): fuente nueva ORGANIZATION en la auditoría de Central.
--   * Trigger nuevo en network_offer_reports: si una oferta en pausa voluntaria alcanza el umbral de reportes, pasa a
--     retención por reportes en el momento (pausar no sirve para esquivar la retención).
-- Reglas (D2–D8):
--   * Liberar: solo ACCEPTED (nunca HIRED), cualquier estado de la oferta (D3); motivo por categoría obligatorio y nota
--     interna opcional; la cuidadora ve SOLO la categoría (D2). Termina la solicitud con la función de 198 (fin del
--     acceso a las credenciales compartidas, el contacto deja de leerse, plaza libre). Los documentos de la Wallet no se
--     tocan: solo se borra el vínculo de la solicitud con ellos.
--   * Pausar: solo PUBLISHED (nunca sustituye CENTRAL, REPORTS, IDENTITY, NETWORK_OFF ni SUSPENDED); no si hay selecciones
--     vigentes (D4). Las aceptadas quedan en espera; la cuidadora puede retirarse o revocar (198); ningún plazo se amplía y
--     198 sigue venciendo la oferta y cerrando las aceptadas 7 días después del turno (D5).
--   * Reanudar: solo la propia pausa voluntaria, con todas las condiciones de elegibilidad y el límite de ofertas activas
--     (D7). Las demás pausas se reanudan con la función de 198 (sin cambios), registradas igual.
--   * Avisos a las cuidadoras afectadas (D6), sin duplicar uno igual aún no leído; límite técnico de 10 pausas o
--     reanudaciones por oferta y hora (D8).

-- 0. Requisito: 214 aplicada -----------------------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regprocedure('public.app_platform_network_audit_v2(uuid, uuid, text[], timestamptz, timestamptz, timestamptz, timestamptz, integer, text, integer)') IS NULL
     OR to_regclass('public.network_identity_expiry_alerts') IS NULL THEN
    RAISE EXCEPTION '215 requires migration 214 (N5B) to be applied first';
  END IF;
END $$;

-- 1. D1: motivo de pausa ORGANIZATION (la restricción se reemplaza en la misma transacción) ---------------------------
ALTER TABLE public.network_offers DROP CONSTRAINT IF EXISTS network_offers_paused_reason_check;
ALTER TABLE public.network_offers ADD CONSTRAINT network_offers_paused_reason_check CHECK (
  paused_reason IS NULL OR paused_reason = ANY (ARRAY['REPORTS', 'CENTRAL', 'IDENTITY', 'NETWORK_OFF', 'SUSPENDED', 'ORGANIZATION']));

-- 2. Historial de decisiones de las organizaciones (solo se añade) -----------------------------------------------------
CREATE TABLE IF NOT EXISTS public.network_org_decisions (
  id              bigserial PRIMARY KEY,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  actor_user_id   uuid NOT NULL,
  organization_id uuid NOT NULL,
  offer_id        uuid NOT NULL,
  application_id  uuid NULL,
  action          text NOT NULL CHECK (action IN ('RELEASE', 'PAUSE', 'RESUME')),
  result          text NULL,
  reason_code     text NULL,
  reason          text NULL CHECK (reason IS NULL OR char_length(btrim(reason)) BETWEEN 10 AND 300),
  notified        integer NOT NULL DEFAULT 0,
  CHECK ((action = 'RELEASE') = (application_id IS NOT NULL)),
  CHECK (action = 'RESUME' OR reason_code IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS network_org_decisions_offer_idx ON public.network_org_decisions (offer_id, occurred_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS network_org_decisions_org_idx ON public.network_org_decisions (organization_id, occurred_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS network_org_decisions_app_idx ON public.network_org_decisions (application_id) WHERE application_id IS NOT NULL;
CREATE OR REPLACE TRIGGER network_org_decisions_append_only BEFORE UPDATE OR DELETE ON public.network_org_decisions
  FOR EACH ROW EXECUTE FUNCTION public.app_network_audit_append_only();
CREATE OR REPLACE TRIGGER network_org_decisions_no_truncate BEFORE TRUNCATE ON public.network_org_decisions
  FOR EACH STATEMENT EXECUTE FUNCTION public.app_network_audit_append_only();
ALTER TABLE public.network_org_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.network_org_decisions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.network_org_decisions FROM PUBLIC;
REVOKE ALL ON TABLE public.network_org_decisions FROM app_runtime;
REVOKE ALL ON SEQUENCE public.network_org_decisions_id_seq FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.network_org_decisions_id_seq FROM app_runtime;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'network_org_decisions' AND policyname = 'platform_phi_deny') THEN
    CREATE POLICY platform_phi_deny ON public.network_org_decisions AS RESTRICTIVE FOR ALL USING (false) WITH CHECK (false);
  END IF;
END $$;

-- 3. Categorías y nota ------------------------------------------------------------------------------------------------
-- La categoría es lo único que ve la cuidadora (D2). La nota es interna (organización y Central), 10–300, con el mismo
-- filtro sin oráculo de N5B (contacto, salud y posibles nombres propios; nada depende del registro).
CREATE OR REPLACE FUNCTION public.app_network_org_reason_label(p_code text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $$
  SELECT CASE p_code
    WHEN 'TURNO_CUBIERTO' THEN 'La organización cubrió el turno de otra forma'
    WHEN 'SERVICIO_CAMBIO' THEN 'El servicio se canceló o cambió'
    WHEN 'REQUISITOS' THEN 'No se cumplen los requisitos del puesto'
    WHEN 'COORDINACION' THEN 'No fue posible coordinar el turno'
    WHEN 'REVISION_INTERNA' THEN 'Revisión interna de la oferta'
    WHEN 'PAUSA_TEMPORAL' THEN 'Pausa temporal de la organización'
    WHEN 'OTRO_ORG' THEN 'Otro motivo de la organización'
  END
$$;

CREATE OR REPLACE FUNCTION public.app_network_org_reason_allowed(p_action text, p_code text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $$
  SELECT CASE p_action
    WHEN 'RELEASE' THEN p_code = ANY (ARRAY['TURNO_CUBIERTO', 'SERVICIO_CAMBIO', 'REQUISITOS', 'COORDINACION', 'OTRO_ORG'])
    WHEN 'PAUSE' THEN p_code = ANY (ARRAY['REVISION_INTERNA', 'SERVICIO_CAMBIO', 'PAUSA_TEMPORAL', 'OTRO_ORG'])
    ELSE false END
$$;

CREATE OR REPLACE FUNCTION public.app_network_org_note(p_action text, p_code text, p_note text)
RETURNS text LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
DECLARE
  v text := NULLIF(btrim(COALESCE(p_note, '')), '');
  c text;
BEGIN
  IF p_code IS NULL OR NOT public.app_network_org_reason_allowed(p_action, p_code) THEN
    RAISE EXCEPTION 'NETWORK_REASON_CODE_INVALID' USING ERRCODE = 'P0001';
  END IF;
  IF p_code = 'OTRO_ORG' AND v IS NULL THEN RAISE EXCEPTION 'REASON_REQUIRED' USING ERRCODE = 'P0001'; END IF;
  IF v IS NULL THEN RETURN NULL; END IF;
  IF char_length(v) NOT BETWEEN 10 AND 300 THEN RAISE EXCEPTION 'REASON_REQUIRED' USING ERRCODE = 'P0001'; END IF;
  c := public.app_network_text_problem(v, NULL);
  IF c IS NOT NULL THEN RAISE EXCEPTION 'NETWORK_REASON_NOT_ALLOWED' USING ERRCODE = 'P0001', DETAIL = c; END IF;
  c := public.app_network_reason_proper_name(v);
  IF c IS NOT NULL THEN RAISE EXCEPTION 'NETWORK_REASON_NOT_ALLOWED' USING ERRCODE = 'P0001', DETAIL = 'NAME', HINT = left(c, 60); END IF;
  RETURN v;
END $$;

-- Aviso a una cuidadora sin duplicar: se omite solo si su aviso MÁS RECIENTE de esa solicitud es igual y no lo ha leído.
-- (pausa → reanudación → pausa deja tres avisos y el último dice la verdad: «en pausa»).
CREATE OR REPLACE FUNCTION public.app_network_notify_once(p_user uuid, p_type text, p_application uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE last record;
BEGIN
  SELECT n.notification_type, n.read_at INTO last FROM public.notifications n
   WHERE n.user_id = p_user AND n.related_entity_id = p_application AND n.notification_type LIKE 'NETWORK\_%'
   ORDER BY n.created_at DESC, n.id DESC LIMIT 1;
  IF FOUND AND last.notification_type = p_type AND last.read_at IS NULL THEN
    RETURN 0;
  END IF;
  PERFORM public.app_network_notify(p_user, NULL, p_type, 'network_application', p_application);
  RETURN 1;
END $$;

-- Límite técnico (D8): como mucho 10 pausas o reanudaciones de una oferta por hora.
CREATE OR REPLACE FUNCTION public.app_network_org_rate_check(p_offer uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF (SELECT count(*) FROM public.network_org_decisions d
       WHERE d.offer_id = p_offer AND d.action IN ('PAUSE', 'RESUME') AND d.occurred_at > now() - interval '1 hour') >= 10 THEN
    RAISE EXCEPTION 'NETWORK_RATE_LIMITED' USING ERRCODE = 'P0001';
  END IF;
END $$;

-- 4. Liberar una solicitud aceptada -------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_network_org_release(p_application uuid, p_code text, p_note text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_org uuid := public.app_network_require_org_admin();
  v_note text;
  a record;
BEGIN
  SELECT * INTO a FROM public.network_applications WHERE id = p_application AND organization_id = v_org;
  IF NOT FOUND THEN RAISE EXCEPTION 'NETWORK_APPLICATION_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  -- Mismo orden de bloqueo que 198 (oferta y luego solicitud): retirarse, revocar o contratar a la vez se ordenan aquí.
  PERFORM 1 FROM public.network_offers WHERE id = a.offer_id FOR UPDATE;
  SELECT * INTO a FROM public.network_applications WHERE id = p_application FOR UPDATE;
  IF a.status <> 'ACCEPTED' THEN RAISE EXCEPTION 'NETWORK_APPLICATION_STATE' USING ERRCODE = 'P0001'; END IF;
  v_note := public.app_network_org_note('RELEASE', p_code, p_note);
  -- 198: CLOSED, fin del acceso a las credenciales compartidas (se borra el vínculo, no los documentos), evento.
  PERFORM public.app_network_end_application(a.id, 'CLOSED', NULL);
  PERFORM public.app_network_notify(a.user_id, NULL, 'NETWORK_APPLICATION_RELEASED', 'network_application', a.id);
  INSERT INTO public.network_org_decisions (actor_user_id, organization_id, offer_id, application_id, action, result, reason_code, reason, notified)
  VALUES (public.app_network_uid(), v_org, a.offer_id, a.id, 'RELEASE', 'CLOSED', p_code, v_note, 1);
  RETURN 'CLOSED';
END $$;

-- 5. Pausa voluntaria -----------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_network_org_pause(p_offer uuid, p_code text, p_note text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_org uuid := public.app_network_require_org_admin();
  o record;
  v_note text;
  r record;
  n integer := 0;
BEGIN
  SELECT * INTO o FROM public.network_offers WHERE id = p_offer AND organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NETWORK_OFFER_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  -- Solo una oferta publicada: nunca se sustituye una retención (Central, reportes, identidad, Network, suspensión).
  IF o.status <> 'PUBLISHED' THEN RAISE EXCEPTION 'NETWORK_OFFER_NOT_PAUSABLE' USING ERRCODE = 'P0001'; END IF;
  -- D4: no con selecciones vigentes (no podrían aceptar durante la pausa y su plazo no se amplía).
  IF EXISTS (SELECT 1 FROM public.network_applications WHERE offer_id = p_offer AND status = 'SELECTED' AND acceptance_deadline > now()) THEN
    RAISE EXCEPTION 'NETWORK_OFFER_HAS_SELECTIONS' USING ERRCODE = 'P0001';
  END IF;
  PERFORM public.app_network_org_rate_check(p_offer);
  v_note := public.app_network_org_note('PAUSE', p_code, p_note);
  UPDATE public.network_offers SET status = 'PAUSED', paused_reason = 'ORGANIZATION', paused_at = now(), updated_at = now() WHERE id = p_offer;
  PERFORM public.app_network_log(v_org, p_offer, NULL, 'OFFER_PAUSED_ORGANIZATION');
  FOR r IN SELECT id, user_id FROM public.network_applications WHERE offer_id = p_offer AND status IN ('SUBMITTED', 'SHORTLISTED', 'ACCEPTED') LOOP
    n := n + public.app_network_notify_once(r.user_id, 'NETWORK_OFFER_PAUSED_BY_ORG', r.id);
  END LOOP;
  INSERT INTO public.network_org_decisions (actor_user_id, organization_id, offer_id, action, result, reason_code, reason, notified)
  VALUES (public.app_network_uid(), v_org, p_offer, 'PAUSE', 'PAUSED', p_code, v_note, n);
  RETURN 'PAUSED';
END $$;

-- 6. Reanudación -----------------------------------------------------------------------------------------------------------
-- Pausa voluntaria: todas las condiciones de elegibilidad y el límite de ofertas activas (D7). Si entretanto alcanzó el
-- umbral de reportes, pasa a retención por reportes (no se publica) y se dice en el resultado. Otras pausas que la
-- organización puede reanudar (identidad, Network, suspensión): la función de 198 sin cambios, con su registro.
CREATE OR REPLACE FUNCTION public.app_network_org_resume_v2(p_offer uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_org uuid := public.app_network_require_org_admin();
  o record;
  org record;
  v_limit integer;
  v_threshold integer;
  r record;
  n integer := 0;
BEGIN
  SELECT * INTO o FROM public.network_offers WHERE id = p_offer AND organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NETWORK_OFFER_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  IF o.status <> 'PAUSED' OR o.paused_reason <> 'ORGANIZATION' THEN
    PERFORM public.app_network_org_resume(p_offer);   -- 198 decide (y rechaza CENTRAL y REPORTS)
    INSERT INTO public.network_org_decisions (actor_user_id, organization_id, offer_id, action, result)
    VALUES (public.app_network_uid(), v_org, p_offer, 'RESUME', 'PUBLISHED');
    RETURN 'PUBLISHED';
  END IF;
  PERFORM public.app_network_org_rate_check(p_offer);
  SELECT * INTO org FROM public.organizations WHERE id = v_org;
  IF org.status NOT IN ('active', 'trial') OR org.archived_at IS NOT NULL OR NOT org.network_enabled THEN
    RAISE EXCEPTION 'NETWORK_ORGANIZATION_UNAVAILABLE' USING ERRCODE = 'P0001';
  END IF;
  IF NOT public.app_org_identity_verified(v_org) THEN RAISE EXCEPTION 'NETWORK_IDENTITY_REQUIRED' USING ERRCODE = 'P0001'; END IF;
  IF o.expires_at <= now() OR o.starts_at <= now() THEN RAISE EXCEPTION 'NETWORK_OFFER_NOT_RESUMABLE' USING ERRCODE = 'P0001'; END IF;
  SELECT max_active_offers_per_org, report_pause_threshold INTO v_limit, v_threshold FROM public.network_settings WHERE id = 1;
  IF (SELECT count(*) FROM public.network_offers WHERE organization_id = v_org AND status IN ('PUBLISHED', 'PAUSED') AND id <> p_offer) >= v_limit THEN
    RAISE EXCEPTION 'NETWORK_OFFER_LIMIT' USING ERRCODE = 'P0001';
  END IF;
  IF (SELECT count(DISTINCT rp.reporter_user_id) FROM public.network_offer_reports rp
       WHERE rp.offer_id = p_offer AND rp.status = 'PENDING' AND rp.counts_for_pause) >= v_threshold THEN
    UPDATE public.network_offers SET paused_reason = 'REPORTS', paused_at = now(), updated_at = now() WHERE id = p_offer;
    INSERT INTO public.network_events (organization_id, offer_id, application_id, actor_user_id, event)
    VALUES (v_org, p_offer, NULL, NULL, 'OFFER_PAUSED_REPORTS');
    INSERT INTO public.network_org_decisions (actor_user_id, organization_id, offer_id, action, result)
    VALUES (public.app_network_uid(), v_org, p_offer, 'RESUME', 'PAUSED_REPORTS');
    RETURN 'PAUSED_REPORTS';
  END IF;
  UPDATE public.network_offers SET status = 'PUBLISHED', paused_reason = NULL, paused_at = NULL, updated_at = now() WHERE id = p_offer;
  PERFORM public.app_network_log(v_org, p_offer, NULL, 'OFFER_RESUMED_ORGANIZATION');
  FOR r IN SELECT id, user_id FROM public.network_applications WHERE offer_id = p_offer AND status IN ('SUBMITTED', 'SHORTLISTED', 'ACCEPTED') LOOP
    n := n + public.app_network_notify_once(r.user_id, 'NETWORK_OFFER_RESUMED_BY_ORG', r.id);
  END LOOP;
  INSERT INTO public.network_org_decisions (actor_user_id, organization_id, offer_id, action, result, notified)
  VALUES (public.app_network_uid(), v_org, p_offer, 'RESUME', 'PUBLISHED', n);
  RETURN 'PUBLISHED';
END $$;

-- 7. Reportes durante una pausa voluntaria: la retención por reportes se aplica en el momento -----------------------------
CREATE OR REPLACE FUNCTION public.app_network_reports_over_org_pause()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE o record; v_threshold integer;
BEGIN
  SELECT * INTO o FROM public.network_offers WHERE id = NEW.offer_id FOR UPDATE;
  IF o.status <> 'PAUSED' OR o.paused_reason IS DISTINCT FROM 'ORGANIZATION' THEN RETURN NULL; END IF;
  -- Como 198 (F1): una oferta ya vencida nunca se retiene solo por reportes (la tarea periódica la vence).
  IF o.expires_at <= now() OR o.starts_at <= now() THEN RETURN NULL; END IF;
  SELECT report_pause_threshold INTO v_threshold FROM public.network_settings WHERE id = 1;
  IF (SELECT count(DISTINCT rp.reporter_user_id) FROM public.network_offer_reports rp
       WHERE rp.offer_id = NEW.offer_id AND rp.status = 'PENDING' AND rp.counts_for_pause) >= v_threshold THEN
    UPDATE public.network_offers SET paused_reason = 'REPORTS', paused_at = now(), updated_at = now() WHERE id = NEW.offer_id;
    -- Como 198: sin actor (la retención no dice quién reportó).
    INSERT INTO public.network_events (organization_id, offer_id, application_id, actor_user_id, event)
    VALUES (o.organization_id, NEW.offer_id, NULL, NULL, 'OFFER_PAUSED_REPORTS');
    PERFORM public.app_network_notify_admins(o.organization_id, 'NETWORK_OFFERS_PAUSED', 'network_offer', NEW.offer_id);
  END IF;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER network_offer_reports_over_org_pause AFTER INSERT ON public.network_offer_reports
  FOR EACH ROW EXECUTE FUNCTION public.app_network_reports_over_org_pause();

-- 7b. La pausa voluntaria sigue debajo de una retención de Central o por reportes -------------------------------------
-- Si Central (o la retirada de reportes) libera una oferta que la organización había pausado y no reanudó, vuelve a quedar
-- en pausa voluntaria, no publicada: solo la organización decide reanudarla. Se reconoce por su última decisión de
-- pausa/reanudación (historial de solo adición). Cubre las dos vías de 198 (acción RESUME y reporte DISMISSED) sin tocarlas.
CREATE OR REPLACE FUNCTION public.app_network_keep_org_pause()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF (SELECT d.action FROM public.network_org_decisions d WHERE d.offer_id = NEW.id AND d.action IN ('PAUSE', 'RESUME')
       ORDER BY d.occurred_at DESC, d.id DESC LIMIT 1) = 'PAUSE' THEN
    NEW.status := 'PAUSED'; NEW.paused_reason := 'ORGANIZATION'; NEW.paused_at := OLD.paused_at;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER network_offers_keep_org_pause BEFORE UPDATE OF status ON public.network_offers
  FOR EACH ROW WHEN (OLD.status = 'PAUSED' AND OLD.paused_reason IN ('CENTRAL', 'REPORTS') AND NEW.status = 'PUBLISHED')
  EXECUTE FUNCTION public.app_network_keep_org_pause();

-- 8. Lecturas -------------------------------------------------------------------------------------------------------------
-- Historial de una oferta para su organización.
CREATE OR REPLACE FUNCTION public.app_network_org_decisions(p_offer uuid)
RETURNS TABLE (id bigint, occurred_at timestamptz, actor_email text, action text, result text, application_id uuid, reason_code text,
               reason_label text, reason text, notified integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
DECLARE v_org uuid := public.app_network_require_org_admin();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.network_offers o WHERE o.id = p_offer AND o.organization_id = v_org) THEN
    RAISE EXCEPTION 'NETWORK_OFFER_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  RETURN QUERY
  SELECT d.id, d.occurred_at, u.email, d.action, d.result, d.application_id, d.reason_code, public.app_network_org_reason_label(d.reason_code),
         d.reason, d.notified
    FROM public.network_org_decisions d LEFT JOIN public.users u ON u.id = d.actor_user_id
   WHERE d.offer_id = p_offer AND d.organization_id = v_org
   ORDER BY d.occurred_at DESC, d.id DESC LIMIT 200;
END $$;

-- La cuidadora: de sus solicitudes liberadas, SOLO la categoría y la fecha (D2). Nunca la nota ni quién decidió.
CREATE OR REPLACE FUNCTION public.app_network_cg_releases()
RETURNS TABLE (application_id uuid, released_at timestamptz, reason_code text, reason_label text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
DECLARE v_worker uuid := public.app_network_require_caregiver();
BEGIN
  RETURN QUERY
  SELECT d.application_id, d.occurred_at, d.reason_code, public.app_network_org_reason_label(d.reason_code)
    FROM public.network_org_decisions d JOIN public.network_applications a ON a.id = d.application_id
   WHERE a.worker_id = v_worker AND d.action = 'RELEASE'
   ORDER BY d.occurred_at DESC LIMIT 200;
END $$;

-- 9. Central: retener también una pausa voluntaria (redefinición de 212) --------------------------------------------------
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
  -- 215 (N5C): Central retiene también una oferta en pausa voluntaria de la organización. En la misma transacción la
  -- pausa voluntaria deja paso a la retención de Central (198 solo retiene publicadas o pausas no administrativas).
  IF p_action = 'PAUSE' THEN
    UPDATE public.network_offers SET status = 'PUBLISHED', paused_reason = NULL, paused_at = NULL
     WHERE id = p_offer AND status = 'PAUSED' AND paused_reason = 'ORGANIZATION';
  END IF;
  v_reason := public.app_network_admin_reason(p_reason, v_org, p_offer);
  PERFORM public.app_platform_network_offer_action(p_offer, p_action, v_reason);
  SELECT status INTO v_result FROM public.network_offers WHERE id = p_offer;
  INSERT INTO public.network_admin_decisions (actor_user_id, kind, organization_id, offer_id, action, result, reason)
  VALUES (v_actor, 'OFFER_ACTION', v_org, p_offer, p_action, v_result, v_reason);
  RETURN v_result;
END $$;

-- 10. Auditoría de Central con la fuente ORGANIZATION (redefinición de 214) -----------------------------------------------
CREATE OR REPLACE FUNCTION public.app_network_audit_rows(p_org uuid, p_offer uuid, p_sources text[], p_as_of timestamptz)
RETURNS TABLE (sort_ts timestamptz, src integer, key text, source text, kind text, action text, result text, day_only boolean,
               organization_id uuid, offer_id uuid, report_id uuid, batch_of_report_id uuid, actor uuid, reason text, reason_missing boolean,
               before_values jsonb, after_values jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
DECLARE
  v_all boolean := p_sources IS NULL OR cardinality(p_sources) = 0;
BEGIN
  IF NOT v_all AND EXISTS (SELECT 1 FROM unnest(p_sources) s WHERE s NOT IN ('DECISION', 'EVENT', 'IDENTITY', 'PRODUCT', 'ORGANIZATION')) THEN
    RAISE EXCEPTION 'INVALID_PAYLOAD' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT d.occurred_at, 4, lpad(d.id::text, 20, '0'), 'DECISION'::text, d.kind, d.action, d.result, false, d.organization_id, d.offer_id,
         d.report_id, d.batch_of_report_id, d.actor_user_id, d.reason, d.reason_missing, d.before_values, d.after_values
    FROM public.network_admin_decisions d
   WHERE (v_all OR 'DECISION' = ANY (p_sources)) AND (p_as_of IS NULL OR d.occurred_at <= p_as_of)
     AND (p_org IS NULL OR d.organization_id = p_org) AND (p_offer IS NULL OR d.offer_id = p_offer)
  UNION ALL
  SELECT CASE WHEN e.event = 'OFFER_PAUSED_REPORTS'
              THEN (date_trunc('day', e.occurred_at AT TIME ZONE 'America/Puerto_Rico')) AT TIME ZONE 'America/Puerto_Rico'
              ELSE e.occurred_at END,
         -- Solo el día: como en 212, oferta + día + ordinal por id (el id acotaría la hora). Las nuevas solo se añaden al final.
         3, CASE WHEN e.event = 'OFFER_PAUSED_REPORTS'
                 THEN 'd' || md5(COALESCE(e.offer_id::text, '') || ':' || (e.occurred_at AT TIME ZONE 'America/Puerto_Rico')::date::text) || ':'
                      || lpad((row_number() OVER (PARTITION BY e.event, e.offer_id, (e.occurred_at AT TIME ZONE 'America/Puerto_Rico')::date ORDER BY e.id))::text, 4, '0')
                 ELSE lpad(e.id::text, 20, '0') END,
         'EVENT', e.event, NULL, NULL, e.event = 'OFFER_PAUSED_REPORTS', e.organization_id, e.offer_id, NULL, NULL,
         CASE WHEN e.event = 'OFFER_PAUSED_REPORTS' THEN NULL ELSE e.actor_user_id END, NULL, false, NULL, NULL
    FROM public.network_events e
   WHERE (v_all OR 'EVENT' = ANY (p_sources))
     -- «Solo el día»: se incluye por FECHA (de Puerto Rico), nunca comparando su hora real con asOf: ningún asOf del mismo
     -- día cambia el resultado, así que no se puede deducir la hora. Una de hoy que llega a mitad de la navegación se
     -- coloca al inicio del día; si cae en lo ya visto, el conteo la señala. El resto, por su hora real.
     AND (p_as_of IS NULL OR CASE WHEN e.event = 'OFFER_PAUSED_REPORTS'
                                  THEN (e.occurred_at AT TIME ZONE 'America/Puerto_Rico')::date <= (p_as_of AT TIME ZONE 'America/Puerto_Rico')::date
                                  ELSE e.occurred_at <= p_as_of END)
     AND (p_org IS NULL OR e.organization_id = p_org) AND (p_offer IS NULL OR e.offer_id = p_offer)
     AND (e.event IN ('OFFER_CREATED', 'OFFER_UPDATED', 'OFFER_PUBLISHED', 'OFFER_RESUMED', 'OFFER_FILLED', 'OFFER_EXPIRED',
                      'OFFER_PAUSED_IDENTITY', 'OFFER_PAUSED_REPORTS', 'IDENTITY_EXPIRY_NOTICE',
                      'APPLICATION_SHORTLIST', 'APPLICATION_SELECT', 'APPLICATION_REJECT', 'APPLICATION_REJECTED',
                      'APPLICATION_EXPIRED', 'APPLICATION_CLOSED',
                      'CENTRAL_PAUSE', 'CENTRAL_RESUME', 'CENTRAL_CLOSE', 'REPORT_UPHELD', 'REPORT_DISMISSED', 'SETTINGS_UPDATED')
          OR e.event LIKE 'OFFER\_CLOSED\_%' OR e.event LIKE 'OFFERS\_PAUSED\_%' OR e.event LIKE 'APPLICATION\_HIRED\_%')
     AND NOT EXISTS (SELECT 1 FROM public.network_applications a JOIN public.workers w ON w.id = a.worker_id
                      WHERE a.id = e.application_id AND w.user_id = e.actor_user_id)
     -- 215: sin duplicar las decisiones de organización con registro propio (misma transacción y actor), si se piden.
     AND NOT ((v_all OR 'ORGANIZATION' = ANY (p_sources)) AND e.event IN ('APPLICATION_CLOSED', 'OFFER_RESUMED')
              AND EXISTS (SELECT 1 FROM public.network_org_decisions od
                           WHERE od.occurred_at = e.occurred_at AND od.actor_user_id = e.actor_user_id AND od.offer_id = e.offer_id
                             AND od.action = CASE WHEN e.event = 'APPLICATION_CLOSED' THEN 'RELEASE' ELSE 'RESUME' END))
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
     AND (p_as_of IS NULL OR v.verified_at <= p_as_of)
  UNION ALL
  SELECT v.revoked_at, 2, v.id::text || ':R', 'IDENTITY', 'IDENTITY_REVOKED', NULL, NULL, false, v.organization_id, NULL, NULL, NULL,
         v.revoked_by_user_id, v.revoke_reason, v.revoke_reason IS NULL, NULL, NULL
    FROM public.organization_identity_verifications v
   WHERE v.revoked_at IS NOT NULL AND (v_all OR 'IDENTITY' = ANY (p_sources)) AND p_offer IS NULL AND (p_org IS NULL OR v.organization_id = p_org)
     AND (p_as_of IS NULL OR v.revoked_at <= p_as_of)
  UNION ALL
  SELECT pe.occurred_at, 1, pe.id::text, 'PRODUCT', 'PRODUCT_' || pe.product, CASE WHEN pe.enabled THEN 'ENABLED' ELSE 'DISABLED' END, NULL, false,
         pe.organization_id, NULL, NULL, NULL, pe.actor_user_id, pe.reason, false, NULL, NULL
    FROM public.organization_product_events pe
   WHERE (v_all OR 'PRODUCT' = ANY (p_sources)) AND p_offer IS NULL AND (p_org IS NULL OR pe.organization_id = p_org)
     AND (p_as_of IS NULL OR pe.occurred_at <= p_as_of)
  UNION ALL
  -- 215 (N5C): decisiones de las organizaciones (liberar, pausar, reanudar) con su categoría y nota.
  SELECT od.occurred_at, 5, lpad(od.id::text, 20, '0'), 'ORGANIZATION', 'ORG_' || od.action, od.action, od.result, false, od.organization_id, od.offer_id,
         NULL, NULL, od.actor_user_id,
         CASE WHEN od.reason_code IS NULL THEN NULL ELSE public.app_network_org_reason_label(od.reason_code) || COALESCE('. ' || od.reason, '') END,
         false, NULL, NULL
    FROM public.network_org_decisions od
   WHERE (v_all OR 'ORGANIZATION' = ANY (p_sources)) AND (p_as_of IS NULL OR od.occurred_at <= p_as_of)
     AND (p_org IS NULL OR od.organization_id = p_org) AND (p_offer IS NULL OR od.offer_id = p_offer);
END $$;

-- 11. Permisos ------------------------------------------------------------------------------------------------------------
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
      'public.app_network_org_reason_label(text)', 'public.app_network_org_reason_allowed(text, text)', 'public.app_network_org_note(text, text, text)',
      'public.app_network_notify_once(uuid, text, uuid)', 'public.app_network_org_rate_check(uuid)', 'public.app_network_reports_over_org_pause()', 'public.app_network_keep_org_pause()',
      'public.app_network_audit_rows(uuid, uuid, text[], timestamptz)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM app_runtime', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
      'public.app_network_org_release(uuid, text, text)', 'public.app_network_org_pause(uuid, text, text)', 'public.app_network_org_resume_v2(uuid)',
      'public.app_network_org_decisions(uuid)', 'public.app_network_cg_releases()',
      'public.app_platform_network_offer_action_v2(uuid, text, text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_runtime', f);
  END LOOP;
END $$;

-- 12. Comprobación final (falla cerrada) -----------------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.role_table_grants
              WHERE grantee IN ('app_runtime', 'PUBLIC') AND table_schema = 'public' AND table_name = 'network_org_decisions') THEN
    RAISE EXCEPTION '215 final check: no direct privileges on network_org_decisions';
  END IF;
  IF has_function_privilege('app_runtime', 'public.app_network_notify_once(uuid, text, uuid)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_network_audit_rows(uuid, uuid, text[], timestamptz)', 'EXECUTE')
     -- La fase 2 sigue intacta.
     OR has_function_privilege('app_runtime', 'public.app_platform_network_offer_action(uuid, text, text)', 'EXECUTE')
     OR to_regprocedure('public.app_network_decision_audit_required()') IS NULL THEN
    RAISE EXCEPTION '215 final check: unexpected function privileges or phase 2 missing';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public' AND p.proname IN ('app_network_org_release', 'app_network_org_pause', 'app_network_org_resume_v2',
                     'app_network_org_decisions', 'app_network_cg_releases', 'app_network_notify_once', 'app_network_org_rate_check',
                     'app_network_reports_over_org_pause', 'app_platform_network_offer_action_v2', 'app_network_audit_rows')
                AND (NOT p.prosecdef OR p.proconfig IS NULL OR NOT ('search_path=pg_catalog, public' = ANY (p.proconfig)))) THEN
    RAISE EXCEPTION '215 final check: every new function must be SECURITY DEFINER with a fixed search_path';
  END IF;
END $$;
