-- 198: ETNARA Network · N1 — Ofertas de trabajo (backend). Todo apagado bajo SHIFT_BOARD.
-- Autorizado por Rafa el 8-dic-2026 (22:20), con el alcance aprobado (consolidación de la Fase 1 del 8-dic, 18:14):
--   * Ofertas con remuneración exacta y visible (por hora o por turno, con total estimado), municipio y nunca dirección.
--     Duran hasta 30 días o hasta el inicio del turno, lo que ocurra primero.
--   * Solicitudes: una por cuidadora y oferta. Estados: enviada, preseleccionada, seleccionada (máx. 48 h para aceptar y
--     nunca después del inicio), aceptada, contratación confirmada; rechazada, declinada, retirada, vencida, cerrada.
--     La plaza se libera sola al rechazar o al vencer. Sin sobreasignación: seleccionar bloquea la oferta y cuenta plazas.
--   * Credenciales: la cuidadora puede incluir (nada marcado) credenciales de su Wallet; se guarda solo la referencia.
--     La organización las lee en vivo y acotadas (tipo, emisor, fechas, estado), sin archivos, mientras la solicitud
--     esté abierta. Requiere el consentimiento propio NETWORK_APPLICATIONS publicado (regla 196). Ley 300 y antecedentes
--     nunca se incluyen. Los accesos 192 y las verificaciones 193 no cambian.
--   * Contacto: solo con Network sin Care, la cuidadora decide al aceptar si comparte teléfono, correo o ambos.
--     Con Care y Network, al aceptar da su consentimiento expreso (nada marcado) para unirse a la organización; la
--     membresía (+ rol WORKER y relación de personal) se crea SOLO cuando la organización confirma la contratación, y el
--     turno se asigna con el flujo actual de Care (SmartMatch no cambia).
--   * Verificación de identidad de la organización por ETNARA Central, sin guardar copias: evidencia mínima (tipo,
--     emisor, últimos 4, vencimiento), responsable, fecha, vigencia y revocación. Aviso a la administración 30 días antes
--     del vencimiento; al vencer o revocarse, se pausan sus ofertas. «Identidad verificada» no es certificación oficial.
--   * Reportes de ofertas sospechosas: uno por cuenta y oferta; con N reportes pendientes de cuentas distintas y
--     verificadas (3 por defecto) la oferta se pausa hasta que Central la revise. Central puede intervenir antes.
--   * Límites configurables en Central: 30 ofertas activas por organización y 20 solicitudes activas por cuidadora.
--   * Independientes: su práctica nunca publica (197); la persona sí puede solicitar como profesional.
-- Qué NO hace: pagos, precios, suscripciones, comisiones, ETNARA Plus (Fase 2); no cambia SmartMatch, la Wallet (191–193)
-- ni ningún flujo existente; no enciende interruptores. app_runtime no tiene acceso directo a ninguna tabla nueva: todo
-- pasa por funciones SECURITY DEFINER que comprueban quién llama, la organización, el producto y el interruptor.
-- Idempotente. Reversión: ops/198_network_job_offers.rollback.sql.

DO $$
BEGIN
  IF to_regprocedure('public.app_org_has_product(uuid, text)') IS NULL THEN
    RAISE EXCEPTION '198: migration 197 must be applied first';
  END IF;
  IF to_regprocedure('public.app_caregiver_approved_legal_url(text)') IS NULL OR to_regclass('public.worker_professional_profiles') IS NULL THEN
    RAISE EXCEPTION '198: migrations 190 and 196 must be applied first';
  END IF;
END $$;

-- 1. Documento legal propio de las solicitudes -----------------------------------------------------------------
ALTER TABLE public.caregiver_legal_document_versions DROP CONSTRAINT IF EXISTS caregiver_legal_document_versions_document_kind_check;
ALTER TABLE public.caregiver_legal_document_versions ADD CONSTRAINT caregiver_legal_document_versions_document_kind_check
  CHECK (document_kind IN ('TERMS', 'PRIVACY', 'MARKETING', 'WALLET_SHARING', 'NETWORK_APPLICATIONS'));

-- 2. Tablas ------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.network_settings (
  id                                   integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  max_active_offers_per_org            integer NOT NULL DEFAULT 30 CHECK (max_active_offers_per_org BETWEEN 1 AND 500),
  max_active_applications_per_caregiver integer NOT NULL DEFAULT 20 CHECK (max_active_applications_per_caregiver BETWEEN 1 AND 200),
  report_pause_threshold               integer NOT NULL DEFAULT 3 CHECK (report_pause_threshold BETWEEN 1 AND 20),
  updated_at                           timestamptz NOT NULL DEFAULT now(),
  updated_by_user_id                   uuid NULL REFERENCES public.users(id)
);
INSERT INTO public.network_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.organization_identity_verifications (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  evidence            jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'array' AND jsonb_array_length(evidence) BETWEEN 1 AND 6),
  expires_on          date NOT NULL,
  verified_at         timestamptz NOT NULL DEFAULT now(),
  verified_by_user_id uuid NOT NULL REFERENCES public.users(id),
  revoked_at          timestamptz NULL,
  revoked_by_user_id  uuid NULL REFERENCES public.users(id),
  revoke_reason       text NULL CHECK (revoke_reason IS NULL OR char_length(btrim(revoke_reason)) BETWEEN 10 AND 300),
  expiry_notice_sent_at timestamptz NULL,
  CHECK ((revoked_at IS NULL) = (revoked_by_user_id IS NULL) AND (revoked_at IS NULL) = (revoke_reason IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS organization_identity_verifications_one_open
  ON public.organization_identity_verifications (organization_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS public.network_offers (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id       uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  created_by_user_id    uuid NOT NULL REFERENCES public.users(id),
  status                text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED', 'PAUSED', 'FILLED', 'CLOSED', 'EXPIRED')),
  title                 text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 5 AND 80),
  description           text NULL CHECK (description IS NULL OR char_length(description) <= 1000),
  role                  text NOT NULL CHECK (role IN ('Cuidador/a', 'Acompañante', 'Asistente de cuidado personal', 'Cuidado nocturno', 'Relevo (respiro familiar)')),
  care_setting          text NOT NULL CHECK (care_setting IN ('DOMICILIO', 'HOGAR_ENVEJECIENTES', 'CENTRO_DIURNO')),
  municipality          text NOT NULL CHECK (public.app_pr_municipality_valid(municipality)),
  starts_at             timestamptz NOT NULL,
  ends_at               timestamptz NOT NULL,
  pay_type              text NOT NULL CHECK (pay_type IN ('HOURLY', 'PER_SHIFT')),
  pay_amount_cents      integer NOT NULL CHECK (pay_amount_cents BETWEEN 100 AND 10000000),
  estimated_total_cents integer NOT NULL CHECK (estimated_total_cents BETWEEN 100 AND 100000000),
  seats                 integer NOT NULL DEFAULT 1 CHECK (seats BETWEEN 1 AND 20),
  required_credential_codes text[] NOT NULL DEFAULT '{}'::text[] CHECK (cardinality(required_credential_codes) <= 10),
  published_at          timestamptz NULL,
  expires_at            timestamptz NULL,
  paused_reason         text NULL CHECK (paused_reason IS NULL OR paused_reason IN ('REPORTS', 'CENTRAL', 'IDENTITY', 'NETWORK_OFF', 'SUSPENDED')),
  paused_at             timestamptz NULL,
  closed_at             timestamptz NULL,
  closed_reason         text NULL CHECK (closed_reason IS NULL OR closed_reason IN ('ORGANIZATION', 'CENTRAL')),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at AND ends_at <= starts_at + interval '24 hours'),
  CHECK ((status = 'PAUSED') = (paused_reason IS NOT NULL)),
  CHECK (status = 'DRAFT' OR (published_at IS NOT NULL AND expires_at IS NOT NULL AND expires_at <= starts_at
                                 AND expires_at <= published_at + interval '30 days'))
);
CREATE INDEX IF NOT EXISTS network_offers_org_idx ON public.network_offers (organization_id, status);
CREATE INDEX IF NOT EXISTS network_offers_public_idx ON public.network_offers (status, municipality, starts_at) WHERE status = 'PUBLISHED';

CREATE TABLE IF NOT EXISTS public.network_applications (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_id             uuid NOT NULL REFERENCES public.network_offers(id) ON DELETE CASCADE,
  organization_id      uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  worker_id            uuid NOT NULL REFERENCES public.workers(id),
  user_id              uuid NOT NULL REFERENCES public.users(id),
  status               text NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED', 'SHORTLISTED', 'SELECTED', 'ACCEPTED', 'HIRED',
                                                                     'REJECTED', 'DECLINED', 'WITHDRAWN', 'EXPIRED', 'CLOSED')),
  consent_version      text NULL,
  selected_at          timestamptz NULL,
  acceptance_deadline  timestamptz NULL,
  accepted_at          timestamptz NULL,
  share_phone          boolean NOT NULL DEFAULT false,
  share_email          boolean NOT NULL DEFAULT false,
  join_consent         boolean NOT NULL DEFAULT false,
  accept_mode          text NULL CHECK (accept_mode IS NULL OR accept_mode IN ('IN_ETNARA', 'EXTERNAL')),
  join_consented_at    timestamptz NULL,
  hired_at             timestamptz NULL,
  hire_mode            text NULL CHECK (hire_mode IS NULL OR hire_mode IN ('IN_ETNARA', 'EXTERNAL')),
  decided_by_user_id   uuid NULL REFERENCES public.users(id),
  ended_at             timestamptz NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (offer_id, worker_id),
  CHECK ((status = 'HIRED') = (hired_at IS NOT NULL AND hire_mode IS NOT NULL)),
  CHECK (status NOT IN ('SELECTED', 'ACCEPTED', 'HIRED') OR (selected_at IS NOT NULL AND acceptance_deadline IS NOT NULL)),
  CHECK (status NOT IN ('ACCEPTED', 'HIRED') OR (accepted_at IS NOT NULL AND accept_mode IS NOT NULL)),
  CHECK (join_consent = (join_consented_at IS NOT NULL)),
  CHECK (NOT (join_consent AND (share_phone OR share_email)))
);
CREATE INDEX IF NOT EXISTS network_applications_offer_idx ON public.network_applications (offer_id, status);
CREATE INDEX IF NOT EXISTS network_applications_worker_idx ON public.network_applications (worker_id, status);
CREATE INDEX IF NOT EXISTS network_applications_deadline_idx ON public.network_applications (acceptance_deadline) WHERE status = 'SELECTED';

-- Solo la referencia: qué credenciales incluyó. Nada de datos, archivos ni verificaciones.
CREATE TABLE IF NOT EXISTS public.network_application_credentials (
  application_id uuid NOT NULL REFERENCES public.network_applications(id) ON DELETE CASCADE,
  credential_id  uuid NOT NULL REFERENCES public.caregiver_wallet_credentials(id) ON DELETE CASCADE,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, credential_id)
);

CREATE TABLE IF NOT EXISTS public.network_offer_reports (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_id            uuid NOT NULL REFERENCES public.network_offers(id) ON DELETE CASCADE,
  organization_id     uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  reporter_user_id    uuid NOT NULL REFERENCES public.users(id),
  reason              text NOT NULL CHECK (reason IN ('PAY_MISLEADING', 'FAKE_ORGANIZATION', 'ASKS_FOR_MONEY', 'PERSONAL_DATA', 'INAPPROPRIATE', 'OTHER')),
  note                text NULL CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 300),
  status              text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'UPHELD', 'DISMISSED')),
  -- Solo cuentas con 48 h de antigüedad cuentan para la pausa automática; todas llegan a Central (M4).
  counts_for_pause    boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now(),
  reviewed_at         timestamptz NULL,
  reviewed_by_user_id uuid NULL REFERENCES public.users(id),
  UNIQUE (offer_id, reporter_user_id),
  CHECK ((status = 'PENDING') = (reviewed_at IS NULL))
);

-- Auditoría: quién hizo qué y cuándo, sin datos personales ni textos.
CREATE TABLE IF NOT EXISTS public.network_events (
  id              bigserial PRIMARY KEY,
  organization_id uuid NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  offer_id        uuid NULL,
  application_id  uuid NULL,
  actor_user_id   uuid NULL,
  event           text NOT NULL CHECK (event ~ '^[A-Z_]{3,60}$'),
  occurred_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS network_offer_reports_reporter_idx ON public.network_offer_reports (reporter_user_id, created_at);
CREATE INDEX IF NOT EXISTS network_events_org_idx ON public.network_events (organization_id, occurred_at);

CREATE OR REPLACE FUNCTION public.app_network_events_append_only()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  RAISE EXCEPTION 'NETWORK_EVENTS_APPEND_ONLY' USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER IF EXISTS network_events_append_only ON public.network_events;
CREATE TRIGGER network_events_append_only BEFORE UPDATE OR DELETE ON public.network_events
  FOR EACH ROW EXECUTE FUNCTION public.app_network_events_append_only();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['network_settings', 'organization_identity_verifications', 'network_offers', 'network_applications',
                           'network_application_credentials', 'network_offer_reports', 'network_events'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM app_runtime', t);
    EXECUTE format('DROP POLICY IF EXISTS platform_phi_deny ON public.%I', t);
    EXECUTE format('CREATE POLICY platform_phi_deny ON public.%I AS RESTRICTIVE FOR ALL TO app_runtime USING (NOT public.app_is_superadmin()) WITH CHECK (NOT public.app_is_superadmin())', t);
  END LOOP;
END $$;
REVOKE ALL ON SEQUENCE public.network_events_id_seq FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.network_events_id_seq FROM app_runtime;

-- 3. Funciones internas (sin EXECUTE para app_runtime) -----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_network_uid()
RETURNS uuid LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT NULLIF(current_setting('app.current_user_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION public.app_network_log(p_org uuid, p_offer uuid, p_application uuid, p_event text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  INSERT INTO public.network_events (organization_id, offer_id, application_id, actor_user_id, event)
  VALUES (p_org, p_offer, p_application, public.app_network_uid(), p_event)
$$;

CREATE OR REPLACE FUNCTION public.app_network_notify(p_user uuid, p_org uuid, p_type text, p_entity_type text, p_entity uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  INSERT INTO public.notifications (organization_id, user_id, notification_type, related_entity_type, related_entity_id, channel, status)
  SELECT p_org, p_user, p_type, p_entity_type, p_entity, 'in_app', 'pending'
   WHERE p_user IS NOT NULL
$$;

-- Administración activa de la organización (personas con ORGANIZATION_ADMIN).
CREATE OR REPLACE FUNCTION public.app_network_org_admin_users(p_org uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT DISTINCT om.user_id
    FROM public.organization_memberships om
    JOIN public.users u ON u.id = om.user_id AND u.status = 'active'
    JOIN public.user_roles ur ON ur.organization_membership_id = om.id AND ur.organization_id = om.organization_id
    JOIN public.roles r ON r.id = ur.role_id AND r.code = 'ORGANIZATION_ADMIN'
   WHERE om.organization_id = p_org AND om.status = 'active'
$$;

CREATE OR REPLACE FUNCTION public.app_network_notify_admins(p_org uuid, p_type text, p_entity_type text, p_entity uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  INSERT INTO public.notifications (organization_id, user_id, notification_type, related_entity_type, related_entity_id, channel, status)
  SELECT p_org, a, p_type, p_entity_type, p_entity, 'in_app', 'pending' FROM public.app_network_org_admin_users(p_org) a
$$;

-- Quien llama es administración activa de la organización del contexto, que tiene Network.
CREATE OR REPLACE FUNCTION public.app_network_require_org_admin()
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_org uuid := NULLIF(current_setting('app.current_org_id', true), '')::uuid;
  v_uid uuid := public.app_network_uid();
BEGIN
  IF NOT public.app_platform_feature_enabled('SHIFT_BOARD') THEN
    RAISE EXCEPTION 'NETWORK_NOT_AVAILABLE' USING ERRCODE = 'P0001';
  END IF;
  IF v_org IS NULL OR v_uid IS NULL OR public.app_is_superadmin() THEN
    RAISE EXCEPTION 'NETWORK_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF NOT public.app_org_has_product(v_org, 'NETWORK') THEN
    RAISE EXCEPTION 'PRODUCT_NOT_AVAILABLE' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.app_network_org_admin_users(v_org) a WHERE a = v_uid) THEN
    RAISE EXCEPTION 'NETWORK_ADMIN_REQUIRED' USING ERRCODE = '42501';
  END IF;
  RETURN v_org;
END $$;

-- La persona autenticada como profesional: cuenta activa, perfil de trabajador y perfil profesional.
CREATE OR REPLACE FUNCTION public.app_network_require_caregiver()
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_uid uuid := public.app_network_uid();
  v_worker uuid;
BEGIN
  IF NOT public.app_platform_feature_enabled('SHIFT_BOARD') THEN
    RAISE EXCEPTION 'NETWORK_NOT_AVAILABLE' USING ERRCODE = 'P0001';
  END IF;
  SELECT w.id INTO v_worker
    FROM public.workers w JOIN public.users u ON u.id = w.user_id AND u.status = 'active'
    JOIN public.worker_professional_profiles p ON p.worker_id = w.id
   WHERE w.user_id = v_uid AND v_uid IS NOT NULL AND NOT public.app_is_superadmin()
   LIMIT 1;
  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'NETWORK_PROFILE_REQUIRED' USING ERRCODE = '42501';
  END IF;
  RETURN v_worker;
END $$;

-- Identidad verificada vigente (sin revocar y sin vencer).
CREATE OR REPLACE FUNCTION public.app_org_identity_verified(p_org uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM public.organization_identity_verifications v
                  WHERE v.organization_id = p_org AND v.revoked_at IS NULL
                    AND (v.expires_on IS NULL OR v.expires_on >= (now() AT TIME ZONE 'America/Puerto_Rico')::date))
$$;

-- Texto de una oferta o un reporte: sin correos, enlaces, teléfonos, direcciones, diagnósticos ni nombres de residentes.
-- Devuelve la categoría del primer problema o NULL. Nunca repite el texto.
CREATE OR REPLACE FUNCTION public.app_network_text_problem(p_text text, p_org uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  t text := lower(COALESCE(p_text, ''));
  c text;
BEGIN
  IF t = '' THEN RETURN NULL; END IF;
  -- N3 (R3-2): versión compacta para formas espaciadas o con signos («ana @ gmail . com», «e.l.a.»).
  c := regexp_replace(t, '[[:space:]]*([@.])[[:space:]]*', '\1', 'g');
  c := regexp_replace(c, '\m([[:alpha:]])\.(?=[[:alpha:]]\M\.?)', '\1', 'g');
  IF t ~ '[[:alnum:]._%+-]+@[[:alnum:].-]+\.[[:alpha:]]{2,}' THEN RETURN 'EMAIL'; END IF;
  IF t ~ '(^|[^[:alnum:]])@[[:alnum:]_.]{2,}' THEN RETURN 'HANDLE'; END IF;
  IF c ~ '[[:alnum:]._%+-]+@[[:alnum:]-]{2,}' OR t ~ '[\[(<{][[:space:]]*(at|arroba)[[:space:]]*[\])>}]' OR t ~ '[\[(<{][[:space:]]*(dot|punto)[[:space:]]*[\])>}]'
     OR c ~ '[[:alnum:]._%+-]+@[[:alnum:].-]+\.[[:alpha:]]{2,}' THEN RETURN 'EMAIL'; END IF;
  IF t ~ '\m(ig|insta|instagram|fb|facebook|tiktok|tik tok|twitter|telegram|whatsapp|whats app|wa|snap|snapchat)\M[[:space:]]*[:=@-]' THEN RETURN 'HANDLE'; END IF;
  IF c ~ '\m(ela|acv|vih|hiv|sida|epoc)\M' THEN RETURN 'HEALTH'; END IF;
  IF t ~ '[[:alnum:]._%+-]+@[[:alnum:].-]+\.[[:alpha:]]{2,}' OR t ~ '\marroba\M' OR t ~ '\m(punto|dot)[[:space:]]+(com|net|org)\M' THEN RETURN 'EMAIL'; END IF;
  IF t ~ '(https?://|www\.)' OR t ~ '\m[[:alnum:]-]+\.(com|net|org|pr|io|co|info|app|me|ly)\M' THEN RETURN 'LINK'; END IF;
  IF regexp_replace(t, '[^0-9]', '', 'g') ~ '[0-9]{7,}' AND t ~ '[0-9][0-9 ()./_+-]{5,}[0-9]' THEN RETURN 'PHONE'; END IF;
  IF t ~ '\m(calle|c/|ave|avenida|carr|carretera|urb|urbanizaci[oó]n|bo|barrio|apt|apartamento|edif|edificio|km|parcela|res|residencial|cond|condominio)\M\.?[^,;\n]{0,40}[0-9]'
     OR t ~ '#[[:space:]]*[0-9]+' THEN
    RETURN 'ADDRESS';
  END IF;
  -- Términos cortos solo como palabra completa («ela» no debe atrapar «elaborar»).
  IF t ~ '\m(alzheimer|demencia|parkinson|diabet|c[aá]ncer|esquizofren|bipolar|autis|derrame|encamad|[uú]lcera|colostom|sonda|di[aá]lisis|hepatitis|covid|amputa|convuls|epilep|depresi|insuficiencia)'
     OR t ~ '\m(ela|acv|vih|hiv|sida|epoc)\M' THEN
    RETURN 'HEALTH';
  END IF;
  IF p_org IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.care_recipients cr
        WHERE cr.organization_id = p_org AND char_length(btrim(cr.first_name)) >= 2 AND char_length(btrim(cr.last_name)) >= 2
          AND position(lower(btrim(cr.first_name) || ' ' || btrim(cr.last_name)) IN t) > 0) THEN
    RETURN 'PERSON';
  END IF;
  RETURN NULL;
END $$;

-- Plazas ocupadas de una oferta (seleccionada, aceptada o contratada).
CREATE OR REPLACE FUNCTION public.app_network_seats_taken(p_offer uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  -- En vivo (M1): una selección cuyo plazo ya venció no ocupa plaza aunque la tarea periódica no haya corrido.
  SELECT count(*)::integer FROM public.network_applications a
   WHERE a.offer_id = p_offer AND (a.status IN ('ACCEPTED', 'HIRED') OR (a.status = 'SELECTED' AND a.acceptance_deadline > now()))
$$;

-- Correo verificado (M4): cuenta creada con el enlace de un solo uso del autorregistro, invitación aceptada por correo o
-- restablecimiento de contraseña completado por correo.
CREATE OR REPLACE FUNCTION public.app_network_email_verified(p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM public.caregiver_signup_requests r WHERE r.user_id = p_user AND r.kind = 'NEW_ACCOUNT' AND r.used_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM public.access_invitations ai JOIN public.users u ON u.id = p_user
                  WHERE lower(ai.email) = lower(u.email) AND ai.accepted_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM public.password_reset_tokens pr WHERE pr.user_id = p_user AND pr.used_at IS NOT NULL)
$$;

-- Estado de la organización y de la oferta para actuar (A2, M1, M2). Devuelve NULL si se puede, o el código del motivo.
--   p_open = true: solicitar y seleccionar (oferta publicada, sin vencer y con el turno por delante).
--   p_open = false: aceptar, ver contacto, leer credenciales y confirmar la contratación (no pausada ni cerrada).
-- Siempre: organización activa o en prueba, con Network y con la identidad verificada vigente.
CREATE OR REPLACE FUNCTION public.app_network_offer_block(p_offer uuid, p_open boolean)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT CASE
    WHEN o.id IS NULL THEN 'NETWORK_OFFER_NOT_FOUND'
    -- N4 (R3-2): archivada cuenta como suspendida.
    WHEN org.status NOT IN ('active', 'trial') OR org.archived_at IS NOT NULL OR NOT org.network_enabled THEN 'NETWORK_ORGANIZATION_UNAVAILABLE'
    -- N1 (R3-2): una pausa de Central o por reportes sigue bloqueando aunque la oferta haya vencido.
    WHEN o.status = 'PAUSED' THEN 'NETWORK_OFFER_PAUSED'
    WHEN NOT public.app_org_identity_verified(o.organization_id) THEN 'NETWORK_IDENTITY_REQUIRED'
    -- Cerrada por Central: nada más. Cerrada por la organización (p. ej. tras cubrirse): solo el contacto de una contratación de menos de 30 días.
    WHEN o.status = 'CLOSED' AND (p_open OR o.closed_reason = 'CENTRAL') THEN 'NETWORK_OFFER_NOT_OPEN'
    WHEN p_open AND (o.status <> 'PUBLISHED' OR o.expires_at <= now() OR o.starts_at <= now()) THEN 'NETWORK_OFFER_NOT_OPEN'
    ELSE NULL END
    FROM (SELECT p_offer AS id) x
    LEFT JOIN public.network_offers o ON o.id = x.id
    LEFT JOIN public.organizations org ON org.id = o.organization_id
$$;

-- Cierra una solicitud: estado final, fin del acceso a credenciales y aviso a la cuidadora si corresponde.
CREATE OR REPLACE FUNCTION public.app_network_end_application(p_application uuid, p_status text, p_notify text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE a record;
BEGIN
  UPDATE public.network_applications SET status = p_status, ended_at = now(), updated_at = now()
   WHERE id = p_application AND status IN ('SUBMITTED', 'SHORTLISTED', 'SELECTED', 'ACCEPTED')
  RETURNING id, organization_id, offer_id, user_id INTO a;
  IF NOT FOUND THEN RETURN; END IF;
  DELETE FROM public.network_application_credentials WHERE application_id = p_application;
  PERFORM public.app_network_log(a.organization_id, a.offer_id, a.id, 'APPLICATION_' || p_status);
  IF p_notify IS NOT NULL THEN
    PERFORM public.app_network_notify(a.user_id, NULL, p_notify, 'network_application', a.id);
  END IF;
END $$;

-- Pausa las ofertas publicadas de una organización (identidad o Network apagado).
CREATE OR REPLACE FUNCTION public.app_network_pause_org_offers(p_org uuid, p_reason text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE n integer;
BEGIN
  WITH u AS (
    UPDATE public.network_offers SET status = 'PAUSED', paused_reason = p_reason, paused_at = now(), updated_at = now()
     WHERE organization_id = p_org AND status = 'PUBLISHED' RETURNING id)
  SELECT count(*) INTO n FROM u;
  IF n > 0 THEN
    PERFORM public.app_network_log(p_org, NULL, NULL, 'OFFERS_PAUSED_' || p_reason);
    PERFORM public.app_network_notify_admins(p_org, 'NETWORK_OFFERS_PAUSED', 'organization', p_org);
  END IF;
  RETURN n;
END $$;

-- Network apagado por Central o la organización suspendida → las ofertas publicadas se pausan (no se reanudan solas).
CREATE OR REPLACE FUNCTION public.app_network_on_product_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.network_enabled AND NOT NEW.network_enabled THEN
    PERFORM public.app_network_pause_org_offers(NEW.id, 'NETWORK_OFF');
  END IF;
  IF (OLD.status IS DISTINCT FROM NEW.status AND NEW.status NOT IN ('active', 'trial'))
     OR (OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL) THEN
    PERFORM public.app_network_pause_org_offers(NEW.id, 'SUSPENDED');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS organizations_network_off_pause ON public.organizations;
CREATE TRIGGER organizations_network_off_pause AFTER UPDATE OF network_enabled, status, archived_at ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION public.app_network_on_product_change();

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.app_network_uid()', 'public.app_network_log(uuid, uuid, uuid, text)',
      'public.app_network_notify(uuid, uuid, text, text, uuid)', 'public.app_network_org_admin_users(uuid)',
      'public.app_network_notify_admins(uuid, text, text, uuid)', 'public.app_network_require_org_admin()',
      'public.app_network_require_caregiver()', 'public.app_network_text_problem(text, uuid)',
      'public.app_network_seats_taken(uuid)', 'public.app_network_end_application(uuid, text, text)',
      'public.app_network_pause_org_offers(uuid, text)', 'public.app_network_on_product_change()',
      'public.app_network_email_verified(uuid)', 'public.app_network_offer_block(uuid, boolean)',
      'public.app_network_events_append_only()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM app_runtime', f);
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.app_org_identity_verified(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_org_identity_verified(uuid) TO app_runtime;

-- 4. Portal administrativo (administración de la organización, con Network) --------------------------------------
CREATE OR REPLACE FUNCTION public.app_network_org_save_offer(
  p_offer uuid, p_title text, p_description text, p_role text, p_care_setting text, p_municipality text,
  p_starts_at timestamptz, p_ends_at timestamptz, p_pay_type text, p_pay_amount_cents integer, p_seats integer,
  p_required_codes text[])
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_org uuid := public.app_network_require_org_admin();
  v_problem text;
  v_total integer;
  v_id uuid;
BEGIN
  v_problem := COALESCE(public.app_network_text_problem(p_title, v_org), public.app_network_text_problem(p_description, v_org));
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'NETWORK_TEXT_NOT_ALLOWED' USING ERRCODE = 'P0001', DETAIL = v_problem;
  END IF;
  IF p_starts_at IS NULL OR p_ends_at IS NULL OR p_starts_at < now() + interval '1 hour' OR p_starts_at > now() + interval '180 days'
     OR p_ends_at <= p_starts_at OR p_ends_at > p_starts_at + interval '24 hours' THEN
    RAISE EXCEPTION 'NETWORK_OFFER_SCHEDULE_INVALID' USING ERRCODE = 'P0001';
  END IF;
  IF p_pay_type NOT IN ('HOURLY', 'PER_SHIFT') OR p_pay_amount_cents IS NULL OR p_pay_amount_cents < 100 OR p_pay_amount_cents > 10000000 THEN
    RAISE EXCEPTION 'NETWORK_OFFER_PAY_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  IF COALESCE(cardinality(p_required_codes), 0) > 0 AND EXISTS (
       SELECT 1 FROM unnest(p_required_codes) c(code)
        WHERE NOT EXISTS (SELECT 1 FROM public.credential_types t WHERE t.code = c.code AND t.wallet_enabled)) THEN
    RAISE EXCEPTION 'NETWORK_OFFER_CREDENTIAL_INVALID' USING ERRCODE = 'P0001';
  END IF;
  v_total := CASE WHEN p_pay_type = 'HOURLY'
                  THEN round(p_pay_amount_cents * extract(epoch FROM (p_ends_at - p_starts_at)) / 3600.0)::integer
                  ELSE p_pay_amount_cents END;
  IF p_offer IS NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('network-org-offers:' || v_org::text, 198));
    IF (SELECT count(*) FROM public.network_offers WHERE organization_id = v_org AND status = 'DRAFT') >= 100 THEN
      RAISE EXCEPTION 'NETWORK_DRAFT_LIMIT' USING ERRCODE = 'P0001';
    END IF;
    INSERT INTO public.network_offers (organization_id, created_by_user_id, title, description, role, care_setting, municipality,
                                       starts_at, ends_at, pay_type, pay_amount_cents, estimated_total_cents, seats, required_credential_codes)
    VALUES (v_org, public.app_network_uid(), btrim(p_title), NULLIF(btrim(COALESCE(p_description, '')), ''), p_role, p_care_setting,
            p_municipality, p_starts_at, p_ends_at, p_pay_type, p_pay_amount_cents, v_total, COALESCE(p_seats, 1),
            COALESCE((SELECT array_agg(DISTINCT c) FROM unnest(p_required_codes) c), '{}'::text[]))
    RETURNING id INTO v_id;
    PERFORM public.app_network_log(v_org, v_id, NULL, 'OFFER_CREATED');
  ELSE
    UPDATE public.network_offers SET title = btrim(p_title), description = NULLIF(btrim(COALESCE(p_description, '')), ''), role = p_role,
           care_setting = p_care_setting, municipality = p_municipality, starts_at = p_starts_at, ends_at = p_ends_at,
           pay_type = p_pay_type, pay_amount_cents = p_pay_amount_cents, estimated_total_cents = v_total, seats = COALESCE(p_seats, 1),
           required_credential_codes = COALESCE((SELECT array_agg(DISTINCT c) FROM unnest(p_required_codes) c), '{}'::text[]),
           updated_at = now()
     WHERE id = p_offer AND organization_id = v_org AND status = 'DRAFT'
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'NETWORK_OFFER_NOT_EDITABLE' USING ERRCODE = 'P0001';
    END IF;
    PERFORM public.app_network_log(v_org, v_id, NULL, 'OFFER_UPDATED');
  END IF;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.app_network_org_publish(p_offer uuid, p_expires_at timestamptz)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_org uuid := public.app_network_require_org_admin();
  o record;
  v_active integer;
  v_limit integer;
  v_expires timestamptz;
BEGIN
  IF public.app_org_is_independent(v_org) THEN
    RAISE EXCEPTION 'PRODUCT_NOT_AVAILABLE_FOR_MODALITY' USING ERRCODE = 'P0001';
  END IF;
  IF NOT public.app_org_identity_verified(v_org) THEN
    RAISE EXCEPTION 'NETWORK_IDENTITY_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('network-org-offers:' || v_org::text, 198));
  SELECT * INTO o FROM public.network_offers WHERE id = p_offer AND organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NETWORK_OFFER_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  IF o.status <> 'DRAFT' THEN RAISE EXCEPTION 'NETWORK_OFFER_NOT_EDITABLE' USING ERRCODE = 'P0001'; END IF;
  IF o.starts_at < now() + interval '1 hour' THEN RAISE EXCEPTION 'NETWORK_OFFER_SCHEDULE_INVALID' USING ERRCODE = 'P0001'; END IF;
  SELECT max_active_offers_per_org INTO v_limit FROM public.network_settings WHERE id = 1;
  SELECT count(*) INTO v_active FROM public.network_offers WHERE organization_id = v_org AND status IN ('PUBLISHED', 'PAUSED');
  IF v_active >= v_limit THEN RAISE EXCEPTION 'NETWORK_OFFER_LIMIT' USING ERRCODE = 'P0001'; END IF;
  v_expires := LEAST(COALESCE(p_expires_at, o.starts_at), o.starts_at, now() + interval '30 days');
  IF v_expires <= now() THEN RAISE EXCEPTION 'NETWORK_OFFER_SCHEDULE_INVALID' USING ERRCODE = 'P0001'; END IF;
  UPDATE public.network_offers SET status = 'PUBLISHED', published_at = now(), expires_at = v_expires, updated_at = now() WHERE id = p_offer;
  PERFORM public.app_network_log(v_org, p_offer, NULL, 'OFFER_PUBLISHED');
  -- Avisos opcionales de ofertas compatibles: solo a quien los pidió (opportunity_alerts), por municipio preferido
  -- (tope 500). No lee las demás preferencias de la 194 (entornos, empleo, periodos, urgencias, apertura): siguen sin
  -- influir en nada fuera de la exportación (regla P4).
  INSERT INTO public.notifications (organization_id, user_id, notification_type, related_entity_type, related_entity_id, channel, status)
  SELECT NULL, w.user_id, 'NETWORK_OFFER_MATCH', 'network_offer', p_offer, 'in_app', 'pending'
    FROM public.caregiver_preferences cp
    JOIN public.workers w ON w.id = cp.worker_id
    JOIN public.users u ON u.id = w.user_id AND u.status = 'active'
    JOIN public.worker_professional_profiles pp ON pp.worker_id = w.id
   WHERE cp.opportunity_alerts
     AND o.municipality = ANY (cp.preferred_municipalities)
   LIMIT 500;
  RETURN v_expires;
END $$;

CREATE OR REPLACE FUNCTION public.app_network_org_resume(p_offer uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_org uuid := public.app_network_require_org_admin();
BEGIN
  IF NOT public.app_org_identity_verified(v_org) THEN
    RAISE EXCEPTION 'NETWORK_IDENTITY_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.network_offers SET status = 'PUBLISHED', paused_reason = NULL, paused_at = NULL, updated_at = now()
   WHERE id = p_offer AND organization_id = v_org AND status = 'PAUSED' AND paused_reason IN ('IDENTITY', 'NETWORK_OFF', 'SUSPENDED')
     AND expires_at > now() AND starts_at > now()
     AND EXISTS (SELECT 1 FROM public.organizations org WHERE org.id = v_org AND org.status IN ('active', 'trial') AND org.archived_at IS NULL)
     AND (SELECT count(DISTINCT r.reporter_user_id) FROM public.network_offer_reports r WHERE r.offer_id = p_offer AND r.status = 'PENDING' AND r.counts_for_pause)
         < (SELECT report_pause_threshold FROM public.network_settings WHERE id = 1);
  IF NOT FOUND THEN RAISE EXCEPTION 'NETWORK_OFFER_NOT_RESUMABLE' USING ERRCODE = 'P0001'; END IF;
  PERFORM public.app_network_log(v_org, p_offer, NULL, 'OFFER_RESUMED');
END $$;

-- R3-3: vencer una oferta (misma lógica que la tarea) cuando Central la libera ya vencida.
CREATE OR REPLACE FUNCTION public.app_network_expire_offer_internal(p_offer uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE a record; v_org uuid;
BEGIN
  UPDATE public.network_offers SET status = 'EXPIRED', paused_reason = NULL, paused_at = NULL, updated_at = now()
   WHERE id = p_offer AND status IN ('PUBLISHED', 'PAUSED') RETURNING organization_id INTO v_org;
  IF v_org IS NULL THEN RETURN; END IF;
  FOR a IN SELECT id FROM public.network_applications WHERE offer_id = p_offer AND status IN ('SUBMITTED', 'SHORTLISTED', 'SELECTED') LOOP
    PERFORM public.app_network_end_application(a.id, 'EXPIRED', 'NETWORK_APPLICATION_EXPIRED');
  END LOOP;
  PERFORM public.app_network_log(v_org, p_offer, NULL, 'OFFER_EXPIRED');
END $$;

CREATE OR REPLACE FUNCTION public.app_network_close_offer_internal(p_offer uuid, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE a record; v_org uuid;
BEGIN
  -- R1 (R3-3): si estaba en retención de Central o por reportes, cerrarla no la libera: queda cerrada por Central.
  -- Central puede además llevar a «cerrada por Central» una oferta que la organización ya había cerrado.
  UPDATE public.network_offers
     SET closed_reason = CASE WHEN p_reason = 'CENTRAL' OR (status = 'PAUSED' AND paused_reason IN ('CENTRAL', 'REPORTS')) THEN 'CENTRAL' ELSE p_reason END,
         status = 'CLOSED', paused_reason = NULL, paused_at = NULL, closed_at = COALESCE(closed_at, now()), updated_at = now()
   WHERE id = p_offer AND (status IN ('DRAFT', 'PUBLISHED', 'PAUSED', 'FILLED')
          OR (p_reason = 'CENTRAL' AND (status = 'EXPIRED' OR (status = 'CLOSED' AND closed_reason = 'ORGANIZATION'))))
  RETURNING organization_id INTO v_org;
  IF v_org IS NULL THEN RAISE EXCEPTION 'NETWORK_OFFER_NOT_CLOSABLE' USING ERRCODE = 'P0001'; END IF;
  FOR a IN SELECT id FROM public.network_applications WHERE offer_id = p_offer AND status IN ('SUBMITTED', 'SHORTLISTED', 'SELECTED', 'ACCEPTED') LOOP
    PERFORM public.app_network_end_application(a.id, 'CLOSED', 'NETWORK_APPLICATION_CLOSED');
  END LOOP;
  PERFORM public.app_network_log(v_org, p_offer, NULL, 'OFFER_CLOSED_' || p_reason);
END $$;

CREATE OR REPLACE FUNCTION public.app_network_org_close(p_offer uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_org uuid := public.app_network_require_org_admin();
BEGIN
  PERFORM 1 FROM public.network_offers WHERE id = p_offer AND organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NETWORK_OFFER_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  PERFORM public.app_network_close_offer_internal(p_offer, 'ORGANIZATION');
END $$;

CREATE OR REPLACE FUNCTION public.app_network_org_offers(p_offer uuid)
RETURNS TABLE (id uuid, status text, title text, description text, role text, care_setting text, municipality text,
               starts_at timestamptz, ends_at timestamptz, pay_type text, pay_amount_cents integer, estimated_total_cents integer,
               seats integer, seats_taken integer, hired integer, applications_open integer, required_credential_codes text[],
               published_at timestamptz, expires_at timestamptz, paused_reason text, closed_at timestamptz, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_org uuid := public.app_network_require_org_admin();
BEGIN
  RETURN QUERY
  SELECT o.id, o.status, o.title, o.description, o.role, o.care_setting, o.municipality, o.starts_at, o.ends_at, o.pay_type,
         o.pay_amount_cents, o.estimated_total_cents, o.seats, public.app_network_seats_taken(o.id),
         (SELECT count(*)::integer FROM public.network_applications a WHERE a.offer_id = o.id AND a.status = 'HIRED'),
         (SELECT count(*)::integer FROM public.network_applications a WHERE a.offer_id = o.id AND a.status IN ('SUBMITTED', 'SHORTLISTED', 'SELECTED', 'ACCEPTED')),
         o.required_credential_codes, o.published_at, o.expires_at, o.paused_reason, o.closed_at, o.created_at
    FROM public.network_offers o
   WHERE o.organization_id = v_org AND (p_offer IS NULL OR o.id = p_offer)
   ORDER BY o.created_at DESC
   LIMIT 200;
END $$;

-- Solicitudes de una oferta propia: datos profesionales de quien solicitó. Nunca teléfono, correo ni dirección.
CREATE OR REPLACE FUNCTION public.app_network_org_applications(p_offer uuid)
RETURNS TABLE (id uuid, status text, created_at timestamptz, selected_at timestamptz, acceptance_deadline timestamptz,
               accepted_at timestamptz, hired_at timestamptz, hire_mode text, join_consent boolean,
               display_name text, residence_municipality text, headline_role text, experience_band text, languages text[],
               bio text, credentials_included integer, contact_shared boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_org uuid := public.app_network_require_org_admin();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.network_offers o WHERE o.id = p_offer AND o.organization_id = v_org) THEN
    RAISE EXCEPTION 'NETWORK_OFFER_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  RETURN QUERY
  SELECT a.id, a.status, a.created_at, a.selected_at, a.acceptance_deadline, a.accepted_at, a.hired_at, a.hire_mode, a.join_consent,
         -- B4: al terminar la solicitud (retirada, rechazada, declinada, vencida o cerrada) el perfil deja de verse.
         CASE WHEN a.status IN ('SUBMITTED', 'SHORTLISTED', 'SELECTED', 'ACCEPTED', 'HIRED') THEN w.display_name END,
         CASE WHEN a.status IN ('SUBMITTED', 'SHORTLISTED', 'SELECTED', 'ACCEPTED', 'HIRED') THEN pp.residence_municipality END,
         CASE WHEN a.status IN ('SUBMITTED', 'SHORTLISTED', 'SELECTED', 'ACCEPTED', 'HIRED') THEN pp.headline_role END,
         CASE WHEN a.status IN ('SUBMITTED', 'SHORTLISTED', 'SELECTED', 'ACCEPTED', 'HIRED') THEN pp.experience_band END,
         CASE WHEN a.status IN ('SUBMITTED', 'SHORTLISTED', 'SELECTED', 'ACCEPTED', 'HIRED') THEN pp.languages END,
         CASE WHEN a.status IN ('SUBMITTED', 'SHORTLISTED', 'SELECTED', 'ACCEPTED', 'HIRED') THEN pp.bio END,
         (SELECT count(*)::integer FROM public.network_application_credentials c WHERE c.application_id = a.id),
         (a.status IN ('ACCEPTED', 'HIRED') AND (a.share_phone OR a.share_email))
    FROM public.network_applications a
    JOIN public.workers w ON w.id = a.worker_id
    LEFT JOIN public.worker_professional_profiles pp ON pp.worker_id = a.worker_id
   WHERE a.offer_id = p_offer AND a.organization_id = v_org
   ORDER BY a.created_at;
END $$;

-- «Verificada» para Network: sí o no, sin detalles. Es una función de la cartera (app_wallet_*): solo ellas leen las
-- tablas de la 193 (regla G2). Interna: app_runtime no la ejecuta.
CREATE OR REPLACE FUNCTION public.app_wallet_org_credential_verified(p_org uuid, p_credential uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM public.caregiver_wallet_org_verifications v
                  WHERE v.organization_id = p_org AND v.credential_id = p_credential AND v.decision = 'approved'
                    AND public.app_wallet_verification_is_current(v.id))
$$;
REVOKE ALL ON FUNCTION public.app_wallet_org_credential_verified(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_wallet_org_credential_verified(uuid, uuid) FROM app_runtime;

-- Lectura acotada y en vivo de las credenciales que la cuidadora incluyó: sin archivos, solo mientras la solicitud
-- esté abierta, solo administración de la organización que publicó y solo si la credencial sigue siendo suya.
CREATE OR REPLACE FUNCTION public.app_network_org_application_credentials(p_application uuid)
RETURNS TABLE (credential_type_code text, credential_type_name text, issuing_entity_name text, issued_at date, expires_at date,
               status text, verified_by_organization boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_org uuid := public.app_network_require_org_admin(); v_offer uuid; v_block text;
BEGIN
  SELECT offer_id INTO v_offer FROM public.network_applications a WHERE a.id = p_application AND a.organization_id = v_org;
  IF v_offer IS NULL THEN RAISE EXCEPTION 'NETWORK_APPLICATION_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  v_block := public.app_network_offer_block(v_offer, false);
  IF v_block IS NOT NULL THEN RAISE EXCEPTION '%', v_block USING ERRCODE = 'P0001'; END IF;
  -- M3: con la Wallet apagada no se lee nada, tampoco lo ya incluido.
  IF NOT public.app_platform_feature_enabled('CAREGIVER_WALLET') THEN RAISE EXCEPTION 'NETWORK_CREDENTIALS_UNAVAILABLE' USING ERRCODE = 'P0001'; END IF;
  RETURN QUERY
  SELECT t.code, t.name, cc.issuing_entity_name, cc.issued_at, cc.expires_at, cc.status,
         public.app_wallet_org_credential_verified(v_org, cc.id)
    FROM public.network_applications a
    JOIN public.network_application_credentials nc ON nc.application_id = a.id
    JOIN public.caregiver_wallet_credentials cc ON cc.id = nc.credential_id AND cc.worker_id = a.worker_id
    JOIN public.credential_types t ON t.id = cc.credential_type_id AND t.wallet_enabled AND t.code NOT IN ('LEY_300', 'BACKGROUND_CHECK')
   WHERE a.id = p_application AND a.status IN ('SUBMITTED', 'SHORTLISTED', 'SELECTED', 'ACCEPTED')
   ORDER BY t.code;
END $$;

CREATE OR REPLACE FUNCTION public.app_network_org_decide(p_application uuid, p_action text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_org uuid := public.app_network_require_org_admin();
  a record;
  o record;
  v_block text;
BEGIN
  SELECT * INTO a FROM public.network_applications WHERE id = p_application AND organization_id = v_org;
  IF NOT FOUND THEN RAISE EXCEPTION 'NETWORK_APPLICATION_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  -- Sin sobreasignación: se bloquea la oferta antes de mirar plazas; dos selecciones a la vez se ordenan aquí.
  SELECT * INTO o FROM public.network_offers WHERE id = a.offer_id FOR UPDATE;
  SELECT * INTO a FROM public.network_applications WHERE id = p_application FOR UPDATE;
  IF p_action = 'SHORTLIST' THEN
    IF a.status <> 'SUBMITTED' THEN RAISE EXCEPTION 'NETWORK_APPLICATION_STATE' USING ERRCODE = 'P0001'; END IF;
    UPDATE public.network_applications SET status = 'SHORTLISTED', decided_by_user_id = public.app_network_uid(), updated_at = now() WHERE id = a.id;
  ELSIF p_action = 'SELECT' THEN
    IF a.status NOT IN ('SUBMITTED', 'SHORTLISTED') THEN RAISE EXCEPTION 'NETWORK_APPLICATION_STATE' USING ERRCODE = 'P0001'; END IF;
    v_block := public.app_network_offer_block(o.id, true);
    IF v_block IS NOT NULL THEN RAISE EXCEPTION '%', v_block USING ERRCODE = 'P0001'; END IF;
    IF public.app_network_seats_taken(o.id) >= o.seats THEN RAISE EXCEPTION 'NETWORK_OFFER_FULL' USING ERRCODE = 'P0001'; END IF;
    UPDATE public.network_applications SET status = 'SELECTED', selected_at = now(),
           acceptance_deadline = LEAST(now() + interval '48 hours', o.starts_at), decided_by_user_id = public.app_network_uid(), updated_at = now()
     WHERE id = a.id;
    PERFORM public.app_network_notify(a.user_id, NULL, 'NETWORK_APPLICATION_SELECTED', 'network_application', a.id);
  ELSIF p_action = 'REJECT' THEN
    IF a.status NOT IN ('SUBMITTED', 'SHORTLISTED', 'SELECTED') THEN RAISE EXCEPTION 'NETWORK_APPLICATION_STATE' USING ERRCODE = 'P0001'; END IF;
    UPDATE public.network_applications SET decided_by_user_id = public.app_network_uid() WHERE id = a.id;
    PERFORM public.app_network_end_application(a.id, 'REJECTED', 'NETWORK_APPLICATION_REJECTED');
    RETURN 'REJECTED';
  ELSE
    RAISE EXCEPTION 'NETWORK_ACTION_INVALID' USING ERRCODE = 'P0001';
  END IF;
  PERFORM public.app_network_log(v_org, a.offer_id, a.id, 'APPLICATION_' || p_action);
  RETURN (SELECT status FROM public.network_applications WHERE id = a.id);
END $$;

-- Contratación confirmada. Con Care: aquí se crea la membresía (con el consentimiento expreso que la cuidadora dio al
-- aceptar) y el turno se asigna con el flujo actual. Sin Care: «confirmada fuera de ETNARA»; ETNARA no gestiona esa
-- relación laboral ni crea membresía.
CREATE OR REPLACE FUNCTION public.app_network_org_confirm_hire(p_application uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_org uuid := public.app_network_require_org_admin();
  a record;
  o record;
  v_mode text;
  v_hired integer;
  v_om uuid;
  v_block text;
  r record;
BEGIN
  SELECT * INTO a FROM public.network_applications WHERE id = p_application AND organization_id = v_org;
  IF NOT FOUND THEN RAISE EXCEPTION 'NETWORK_APPLICATION_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO o FROM public.network_offers WHERE id = a.offer_id FOR UPDATE;
  SELECT * INTO a FROM public.network_applications WHERE id = p_application FOR UPDATE;
  IF a.status <> 'ACCEPTED' THEN RAISE EXCEPTION 'NETWORK_APPLICATION_STATE' USING ERRCODE = 'P0001'; END IF;
  v_block := public.app_network_offer_block(o.id, false);
  IF v_block IS NOT NULL THEN RAISE EXCEPTION '%', v_block USING ERRCODE = 'P0001'; END IF;
  -- B6: el modo se fija al aceptar. Si era «dentro de ETNARA» y la organización ya no tiene Care, no se adivina.
  IF a.accept_mode = 'IN_ETNARA' AND NOT public.app_org_has_product(v_org, 'CARE') THEN
    RAISE EXCEPTION 'NETWORK_HIRE_MODE_CHANGED' USING ERRCODE = 'P0001';
  END IF;
  IF a.accept_mode = 'IN_ETNARA' THEN
    -- La membresía se crea aquí, al confirmar la contratación, y solo con el consentimiento expreso que la cuidadora dio
    -- al aceptar. Si ya era personal activo de la organización, se reutiliza.
    IF NOT a.join_consent THEN RAISE EXCEPTION 'NETWORK_JOIN_CONSENT_REQUIRED' USING ERRCODE = 'P0001'; END IF;
    INSERT INTO public.organization_memberships (user_id, organization_id, status)
    VALUES (a.user_id, v_org, 'active')
    ON CONFLICT (user_id, organization_id) DO UPDATE SET status = 'active', revoked_at = NULL, updated_at = now()
    RETURNING id INTO v_om;
    INSERT INTO public.user_roles (organization_membership_id, organization_id, role_id)
    SELECT v_om, v_org, rl.id FROM public.roles rl WHERE rl.code = 'WORKER'
    ON CONFLICT (organization_membership_id, role_id) DO NOTHING;
    INSERT INTO public.organization_worker_memberships (worker_id, organization_id, internal_role, status, hired_at)
    VALUES (a.worker_id, v_org, o.role, 'active', now())
    ON CONFLICT (worker_id, organization_id) DO UPDATE
      SET status = 'active', ended_at = NULL, hired_at = COALESCE(organization_worker_memberships.hired_at, now()), updated_at = now();
    v_mode := 'IN_ETNARA';
  ELSE
    v_mode := 'EXTERNAL';
  END IF;
  UPDATE public.network_applications SET status = 'HIRED', hired_at = now(), hire_mode = v_mode, decided_by_user_id = public.app_network_uid(),
         updated_at = now()
   WHERE id = a.id;
  DELETE FROM public.network_application_credentials WHERE application_id = a.id;
  PERFORM public.app_network_notify(a.user_id, NULL, 'NETWORK_HIRE_CONFIRMED', 'network_application', a.id);
  PERFORM public.app_network_log(v_org, a.offer_id, a.id, 'APPLICATION_HIRED_' || v_mode);
  SELECT count(*) INTO v_hired FROM public.network_applications WHERE offer_id = o.id AND status = 'HIRED';
  IF v_hired >= o.seats AND o.status IN ('PUBLISHED', 'PAUSED') THEN
    UPDATE public.network_offers SET status = 'FILLED', paused_reason = NULL, paused_at = NULL, updated_at = now() WHERE id = o.id;
    FOR r IN SELECT id FROM public.network_applications WHERE offer_id = o.id AND status IN ('SUBMITTED', 'SHORTLISTED') LOOP
      PERFORM public.app_network_end_application(r.id, 'CLOSED', 'NETWORK_APPLICATION_CLOSED');
    END LOOP;
    PERFORM public.app_network_log(v_org, o.id, NULL, 'OFFER_FILLED');
  END IF;
  RETURN v_mode;
END $$;

-- Contacto que la cuidadora decidió compartir al aceptar (solo Network sin Care).
CREATE OR REPLACE FUNCTION public.app_network_org_contact(p_application uuid)
RETURNS TABLE (phone text, email text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_org uuid := public.app_network_require_org_admin(); v_offer uuid; v_block text;
BEGIN
  SELECT offer_id INTO v_offer FROM public.network_applications a WHERE a.id = p_application AND a.organization_id = v_org;
  IF v_offer IS NULL THEN RAISE EXCEPTION 'NETWORK_APPLICATION_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  v_block := public.app_network_offer_block(v_offer, false);
  IF v_block IS NOT NULL THEN RAISE EXCEPTION '%', v_block USING ERRCODE = 'P0001'; END IF;
  -- A1: el teléfono que se comparte es el de contacto del perfil profesional (194), nunca el de la cuenta.
  -- B4: con la contratación confirmada, el contacto se puede leer 30 días.
  RETURN QUERY
  SELECT CASE WHEN a.share_phone THEN pp.contact_phone END, CASE WHEN a.share_email THEN u.email END
    FROM public.network_applications a
    JOIN public.users u ON u.id = a.user_id
    LEFT JOIN public.worker_professional_profiles pp ON pp.worker_id = a.worker_id
   WHERE a.id = p_application AND a.organization_id = v_org AND (a.share_phone OR a.share_email)
     AND (a.status = 'ACCEPTED' OR (a.status = 'HIRED' AND a.hired_at > now() - interval '30 days'));
END $$;

-- 5. Portal de la cuidadora ---------------------------------------------------------------------------------------
-- Ofertas publicadas. Solo municipio (nunca dirección), organización con su identidad, remuneración exacta.
-- «compatible» = municipio preferido y franja de disponibilidad que cubre el turno; explorar fuera también se permite.
CREATE OR REPLACE FUNCTION public.app_network_cg_offers(p_offer uuid, p_municipalities text[], p_care_setting text,
  p_from timestamptz, p_to timestamptz, p_compatible_only boolean, p_limit integer, p_offset integer)
RETURNS TABLE (id uuid, organization_name text, identity_verified boolean, has_logo boolean, title text, description text, role text,
               care_setting text, municipality text, starts_at timestamptz, ends_at timestamptz, pay_type text, pay_amount_cents integer,
               estimated_total_cents integer, seats_left integer, expires_at timestamptz, required_credential_codes text[],
               compatible boolean, my_application_id uuid, my_application_status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_worker uuid := public.app_network_require_caregiver();
BEGIN
  RETURN QUERY
  WITH base AS (
    SELECT o.*, org.name AS org_name, org.care_enabled AS org_care,
           (SELECT cp.preferred_municipalities FROM public.caregiver_preferences cp WHERE cp.worker_id = v_worker) AS pref_munis
      FROM public.network_offers o
      JOIN public.organizations org ON org.id = o.organization_id AND org.network_enabled AND org.status IN ('active', 'trial') AND org.archived_at IS NULL
     WHERE o.status = 'PUBLISHED' AND o.expires_at > now() AND o.starts_at > now() AND public.app_org_identity_verified(o.organization_id)
       AND (p_offer IS NULL OR o.id = p_offer)
       AND (COALESCE(cardinality(p_municipalities), 0) = 0 OR o.municipality = ANY (p_municipalities))
       AND (p_care_setting IS NULL OR o.care_setting = p_care_setting)
       AND (p_from IS NULL OR o.starts_at >= p_from) AND (p_to IS NULL OR o.starts_at <= p_to)
  ), scored AS (
    SELECT b.*,
           (COALESCE(cardinality(b.pref_munis), 0) > 0 AND b.municipality = ANY (b.pref_munis)
            AND (b.starts_at AT TIME ZONE 'America/Puerto_Rico')::date = (b.ends_at AT TIME ZONE 'America/Puerto_Rico')::date
            AND EXISTS (SELECT 1 FROM public.caregiver_availability_slots s
                         WHERE s.worker_id = v_worker
                           AND s.weekday = extract(dow FROM (b.starts_at AT TIME ZONE 'America/Puerto_Rico'))::integer
                           AND s.start_time <= (b.starts_at AT TIME ZONE 'America/Puerto_Rico')::time
                           AND s.end_time >= (b.ends_at AT TIME ZONE 'America/Puerto_Rico')::time)) AS is_compatible
      FROM base b
  )
  SELECT s.id, s.org_name, public.app_org_identity_verified(s.organization_id),
         (s.org_care AND EXISTS (SELECT 1 FROM public.billing_settings bs WHERE bs.organization_id = s.organization_id AND bs.logo_object_key IS NOT NULL)),
         s.title, s.description, s.role, s.care_setting, s.municipality, s.starts_at, s.ends_at, s.pay_type, s.pay_amount_cents,
         s.estimated_total_cents, GREATEST(s.seats - public.app_network_seats_taken(s.id), 0), s.expires_at, s.required_credential_codes,
         s.is_compatible, a.id, a.status
    FROM scored s
    LEFT JOIN public.network_applications a ON a.offer_id = s.id AND a.worker_id = v_worker
   WHERE (NOT COALESCE(p_compatible_only, false) OR s.is_compatible)
     AND (p_offer IS NOT NULL OR public.app_network_seats_taken(s.id) < s.seats OR a.id IS NOT NULL)
   ORDER BY s.starts_at, s.id
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100) OFFSET GREATEST(COALESCE(p_offset, 0), 0);
END $$;

CREATE OR REPLACE FUNCTION public.app_network_cg_apply(p_offer uuid, p_credentials uuid[], p_consent_version text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_worker uuid := public.app_network_require_caregiver();
  v_uid uuid := public.app_network_uid();
  o record;
  v_active integer;
  v_limit integer;
  v_id uuid;
  v_creds uuid[] := COALESCE((SELECT array_agg(DISTINCT c) FROM unnest(p_credentials) c WHERE c IS NOT NULL), '{}'::uuid[]);
  v_block text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('network-worker-applications:' || v_worker::text, 198));
  SELECT * INTO o FROM public.network_offers WHERE id = p_offer FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NETWORK_OFFER_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  v_block := public.app_network_offer_block(p_offer, true);
  IF v_block IS NOT NULL THEN RAISE EXCEPTION '%', v_block USING ERRCODE = 'P0001'; END IF;
  IF EXISTS (SELECT 1 FROM public.network_applications a WHERE a.offer_id = p_offer AND a.worker_id = v_worker) THEN
    RAISE EXCEPTION 'NETWORK_ALREADY_APPLIED' USING ERRCODE = 'P0001';
  END IF;
  SELECT max_active_applications_per_caregiver INTO v_limit FROM public.network_settings WHERE id = 1;
  SELECT count(*) INTO v_active FROM public.network_applications a
   WHERE a.worker_id = v_worker AND a.status IN ('SUBMITTED', 'SHORTLISTED', 'SELECTED', 'ACCEPTED');
  IF v_active >= v_limit THEN RAISE EXCEPTION 'NETWORK_APPLICATION_LIMIT' USING ERRCODE = 'P0001'; END IF;
  IF cardinality(v_creds) > 0 THEN
    IF cardinality(v_creds) > 10 OR NOT public.app_platform_feature_enabled('CAREGIVER_WALLET') THEN
      RAISE EXCEPTION 'NETWORK_CREDENTIALS_NOT_ALLOWED' USING ERRCODE = 'P0001';
    END IF;
    -- Consentimiento propio: versión vigente, aprobada y publicada (regla 196). Nada se incluye sin él.
    IF public.app_caregiver_approved_legal_url('NETWORK_APPLICATIONS') IS NULL OR p_consent_version IS NULL
       OR p_consent_version IS DISTINCT FROM public.app_caregiver_approved_legal_version('NETWORK_APPLICATIONS') THEN
      RAISE EXCEPTION 'NETWORK_CONSENT_REQUIRED' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(v_creds) c(id)
                WHERE NOT EXISTS (SELECT 1 FROM public.caregiver_wallet_credentials cc
                                   JOIN public.credential_types t ON t.id = cc.credential_type_id AND t.wallet_enabled
                                                                 AND t.code NOT IN ('LEY_300', 'BACKGROUND_CHECK')
                                  WHERE cc.id = c.id AND cc.worker_id = v_worker)) THEN
      RAISE EXCEPTION 'NETWORK_CREDENTIALS_NOT_ALLOWED' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  INSERT INTO public.network_applications (offer_id, organization_id, worker_id, user_id, consent_version)
  VALUES (p_offer, o.organization_id, v_worker, v_uid, CASE WHEN cardinality(v_creds) > 0 THEN p_consent_version END)
  RETURNING id INTO v_id;
  INSERT INTO public.network_application_credentials (application_id, credential_id) SELECT v_id, c FROM unnest(v_creds) c;
  PERFORM public.app_network_log(o.organization_id, p_offer, v_id, 'APPLICATION_SUBMITTED');
  PERFORM public.app_network_notify_admins(o.organization_id, 'NETWORK_APPLICATION_RECEIVED', 'network_application', v_id);
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.app_network_cg_withdraw(p_application uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_worker uuid := public.app_network_require_caregiver(); a record;
BEGIN
  SELECT * INTO a FROM public.network_applications WHERE id = p_application AND worker_id = v_worker FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NETWORK_APPLICATION_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  IF a.status NOT IN ('SUBMITTED', 'SHORTLISTED', 'SELECTED', 'ACCEPTED') THEN
    RAISE EXCEPTION 'NETWORK_APPLICATION_STATE' USING ERRCODE = 'P0001';
  END IF;
  PERFORM public.app_network_end_application(a.id, 'WITHDRAWN', NULL);
  IF a.status IN ('SELECTED', 'ACCEPTED') THEN
    PERFORM public.app_network_notify_admins(a.organization_id, 'NETWORK_APPLICATION_WITHDRAWN', 'network_application', a.id);
  END IF;
END $$;

-- Aceptar o rechazar una selección, antes del plazo (48 h como máximo y nunca después del inicio).
-- Con Care y Network: aceptar exige el consentimiento expreso para unirse a la organización (nada marcado). No crea
-- ninguna membresía: eso ocurre solo si la organización confirma la contratación.
-- Sin Care: decide si comparte teléfono, correo o ambos (nada marcado). Nunca ambas cosas.
CREATE OR REPLACE FUNCTION public.app_network_cg_respond(p_application uuid, p_accept boolean, p_share_phone boolean,
  p_share_email boolean, p_join_organization boolean)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_worker uuid := public.app_network_require_caregiver();
  a record;
  o record;
  v_care boolean;
  v_block text;
BEGIN
  SELECT * INTO a FROM public.network_applications WHERE id = p_application AND worker_id = v_worker;
  IF NOT FOUND THEN RAISE EXCEPTION 'NETWORK_APPLICATION_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO o FROM public.network_offers WHERE id = a.offer_id FOR UPDATE;
  SELECT * INTO a FROM public.network_applications WHERE id = p_application FOR UPDATE;
  IF a.status <> 'SELECTED' THEN RAISE EXCEPTION 'NETWORK_APPLICATION_STATE' USING ERRCODE = 'P0001'; END IF;
  IF now() >= a.acceptance_deadline THEN
    RAISE EXCEPTION 'NETWORK_ACCEPTANCE_EXPIRED' USING ERRCODE = 'P0001';
  END IF;
  -- Rechazar siempre se puede, también con la oferta pausada.
  IF NOT COALESCE(p_accept, false) THEN
    PERFORM public.app_network_end_application(a.id, 'DECLINED', NULL);
    PERFORM public.app_network_notify_admins(a.organization_id, 'NETWORK_APPLICATION_DECLINED', 'network_application', a.id);
    RETURN 'DECLINED';
  END IF;
  -- A2: no se acepta (ni se comparte nada) con la oferta pausada, la organización suspendida o la identidad no vigente.
  v_block := public.app_network_offer_block(o.id, false);
  IF v_block IS NOT NULL THEN RAISE EXCEPTION '%', v_block USING ERRCODE = 'P0001'; END IF;
  v_care := public.app_org_has_product(a.organization_id, 'CARE');
  IF v_care THEN
    IF NOT COALESCE(p_join_organization, false) THEN RAISE EXCEPTION 'NETWORK_JOIN_REQUIRED' USING ERRCODE = 'P0001'; END IF;
    IF COALESCE(p_share_phone, false) OR COALESCE(p_share_email, false) THEN RAISE EXCEPTION 'NETWORK_CONTACT_NOT_APPLICABLE' USING ERRCODE = 'P0001'; END IF;
  ELSIF COALESCE(p_join_organization, false) THEN
    RAISE EXCEPTION 'NETWORK_JOIN_NOT_APPLICABLE' USING ERRCODE = 'P0001';
  ELSIF COALESCE(p_share_phone, false) AND NOT EXISTS (
          SELECT 1 FROM public.worker_professional_profiles pp WHERE pp.worker_id = v_worker AND pp.contact_phone IS NOT NULL) THEN
    -- A1: se comparte el teléfono de contacto del perfil profesional; sin él no se puede marcar.
    RAISE EXCEPTION 'NETWORK_CONTACT_PHONE_MISSING' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.network_applications SET status = 'ACCEPTED', accepted_at = now(), join_consent = v_care,
         join_consented_at = CASE WHEN v_care THEN now() END, accept_mode = CASE WHEN v_care THEN 'IN_ETNARA' ELSE 'EXTERNAL' END,
         share_phone = (NOT v_care AND COALESCE(p_share_phone, false)), share_email = (NOT v_care AND COALESCE(p_share_email, false)),
         updated_at = now()
   WHERE id = a.id;
  PERFORM public.app_network_log(a.organization_id, a.offer_id, a.id, CASE WHEN v_care THEN 'APPLICATION_ACCEPTED_JOIN_CONSENT' ELSE 'APPLICATION_ACCEPTED' END);
  PERFORM public.app_network_notify_admins(a.organization_id, 'NETWORK_APPLICATION_ACCEPTED', 'network_application', a.id);
  RETURN 'ACCEPTED';
END $$;

-- Revocar consentimientos (unión a la organización y contacto compartido) antes de la contratación. Se puede siempre,
-- también con la oferta pausada o la organización suspendida.
CREATE OR REPLACE FUNCTION public.app_network_cg_revoke_consent(p_application uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_worker uuid := public.app_network_require_caregiver(); a record;
BEGIN
  SELECT * INTO a FROM public.network_applications WHERE id = p_application AND worker_id = v_worker;
  IF NOT FOUND THEN RAISE EXCEPTION 'NETWORK_APPLICATION_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  PERFORM 1 FROM public.network_offers WHERE id = a.offer_id FOR UPDATE;
  SELECT * INTO a FROM public.network_applications WHERE id = p_application FOR UPDATE;
  IF a.status <> 'ACCEPTED' THEN RAISE EXCEPTION 'NETWORK_APPLICATION_STATE' USING ERRCODE = 'P0001'; END IF;
  IF a.accept_mode = 'IN_ETNARA' THEN
    -- N2 (R3-2): sin el consentimiento de unión no hay contratación posible; la solicitud termina y la plaza se libera.
    UPDATE public.network_applications SET join_consent = false, join_consented_at = NULL, updated_at = now() WHERE id = a.id;
    PERFORM public.app_network_end_application(a.id, 'WITHDRAWN', NULL);
    PERFORM public.app_network_log(a.organization_id, a.offer_id, a.id, 'APPLICATION_CONSENT_REVOKED_WITHDRAWN');
    PERFORM public.app_network_notify_admins(a.organization_id, 'NETWORK_CONSENT_REVOKED', 'network_application', a.id);
    RETURN 'WITHDRAWN';
  END IF;
  UPDATE public.network_applications SET share_phone = false, share_email = false, updated_at = now() WHERE id = a.id;
  PERFORM public.app_network_log(a.organization_id, a.offer_id, a.id, 'APPLICATION_CONSENT_REVOKED');
  PERFORM public.app_network_notify_admins(a.organization_id, 'NETWORK_CONSENT_REVOKED', 'network_application', a.id);
  RETURN 'CONSENT_REVOKED';
END $$;

CREATE OR REPLACE FUNCTION public.app_network_cg_applications()
RETURNS TABLE (id uuid, offer_id uuid, status text, organization_name text, care_and_network boolean, title text, municipality text,
               starts_at timestamptz, ends_at timestamptz, pay_type text, pay_amount_cents integer, estimated_total_cents integer,
               created_at timestamptz, selected_at timestamptz, acceptance_deadline timestamptz, accepted_at timestamptz,
               hired_at timestamptz, hire_mode text, share_phone boolean, share_email boolean, credentials_included integer,
               join_consent boolean, offer_status text, offer_paused boolean, offer_actionable boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_worker uuid := public.app_network_require_caregiver();
BEGIN
  RETURN QUERY
  SELECT a.id, a.offer_id, a.status, org.name, org.care_enabled, o.title, o.municipality, o.starts_at, o.ends_at, o.pay_type,
         o.pay_amount_cents, o.estimated_total_cents, a.created_at, a.selected_at, a.acceptance_deadline, a.accepted_at, a.hired_at,
         a.hire_mode, a.share_phone, a.share_email,
         (SELECT count(*)::integer FROM public.network_application_credentials c WHERE c.application_id = a.id),
         a.join_consent,
         CASE WHEN o.status IN ('PUBLISHED', 'PAUSED') AND o.expires_at <= now() THEN 'EXPIRED' ELSE o.status END,
         (o.status = 'PAUSED' OR org.status NOT IN ('active', 'trial') OR org.archived_at IS NOT NULL OR NOT org.network_enabled OR NOT public.app_org_identity_verified(o.organization_id)),
         public.app_network_offer_block(o.id, false) IS NULL
    FROM public.network_applications a
    JOIN public.network_offers o ON o.id = a.offer_id
    JOIN public.organizations org ON org.id = a.organization_id
   WHERE a.worker_id = v_worker
   ORDER BY a.created_at DESC
   LIMIT 200;
END $$;

-- Reportar una oferta sospechosa. La organización nunca sabe quién reportó.
CREATE OR REPLACE FUNCTION public.app_network_cg_report(p_offer uuid, p_reason text, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_worker uuid := public.app_network_require_caregiver();
  v_uid uuid := public.app_network_uid();
  o record;
  v_pending integer;
  v_threshold integer;
  v_problem text;
  v_counts boolean;
BEGIN
  -- M4: correo verificado y perfil profesional (require_caregiver); máximo 5 por cuenta cada 24 h; una por oferta;
  -- solo cuentas con 48 h de antigüedad cuentan para la pausa automática; todas llegan a Central.
  IF NOT public.app_network_email_verified(v_uid) THEN RAISE EXCEPTION 'NETWORK_EMAIL_NOT_VERIFIED' USING ERRCODE = 'P0001'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('network-reporter:' || v_uid::text, 198));
  SELECT * INTO o FROM public.network_offers WHERE id = p_offer FOR UPDATE;
  -- F1 (decisión de Rafa, 12-dic): cualquier oferta vencida se puede denunciar, tenga o no aceptaciones activas (la respuesta
  -- no revela si existen). Va a revisión de Central y nunca retiene sola (ver más abajo).
  IF NOT FOUND OR o.status NOT IN ('PUBLISHED', 'PAUSED', 'EXPIRED') THEN
    RAISE EXCEPTION 'NETWORK_OFFER_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  v_problem := public.app_network_text_problem(p_note, NULL);
  IF v_problem IS NOT NULL THEN RAISE EXCEPTION 'NETWORK_TEXT_NOT_ALLOWED' USING ERRCODE = 'P0001', DETAIL = v_problem; END IF;
  IF EXISTS (SELECT 1 FROM public.network_offer_reports r WHERE r.offer_id = p_offer AND r.reporter_user_id = v_uid) THEN
    RAISE EXCEPTION 'NETWORK_ALREADY_REPORTED' USING ERRCODE = 'P0001';
  END IF;
  IF (SELECT count(*) FROM public.network_offer_reports r WHERE r.reporter_user_id = v_uid AND r.created_at > now() - interval '24 hours') >= 5 THEN
    RAISE EXCEPTION 'NETWORK_REPORT_LIMIT' USING ERRCODE = 'P0001';
  END IF;
  SELECT u.created_at <= now() - interval '48 hours' INTO v_counts FROM public.users u WHERE u.id = v_uid;
  INSERT INTO public.network_offer_reports (offer_id, organization_id, reporter_user_id, reason, note, counts_for_pause)
  VALUES (p_offer, o.organization_id, v_uid, p_reason, NULLIF(btrim(COALESCE(p_note, '')), ''), COALESCE(v_counts, false));
  -- B3: la auditoría general no guarda quién reportó (solo la tabla de reportes, sin acceso para nadie salvo Central).
  INSERT INTO public.network_events (organization_id, offer_id, application_id, actor_user_id, event)
  VALUES (o.organization_id, p_offer, NULL, NULL, 'OFFER_REPORTED');
  SELECT report_pause_threshold INTO v_threshold FROM public.network_settings WHERE id = 1;
  SELECT count(DISTINCT r.reporter_user_id) INTO v_pending FROM public.network_offer_reports r
   WHERE r.offer_id = p_offer AND r.status = 'PENDING' AND r.counts_for_pause;
  -- R2 (R3-3): también si ya estaba pausada por otro motivo (identidad, Network apagado, suspensión): pasa a retención por
  -- reportes y no se reanuda sin Central. R3: una publicada ya vencida no se pausa (la tarea la vence).
  -- Vencidas (EXPIRED, o publicadas/pausadas cuyo plazo ya pasó): nunca se retienen solas; las contrataciones pendientes
  -- siguen su curso salvo que Central intervenga (PAUSE o UPHELD).
  IF v_pending >= v_threshold AND o.expires_at > now() AND o.starts_at > now()
     AND (o.status = 'PUBLISHED' OR (o.status = 'PAUSED' AND o.paused_reason IN ('IDENTITY', 'NETWORK_OFF', 'SUSPENDED'))) THEN
    UPDATE public.network_offers SET status = 'PAUSED', paused_reason = 'REPORTS', paused_at = now(), updated_at = now() WHERE id = p_offer;
    INSERT INTO public.network_events (organization_id, offer_id, application_id, actor_user_id, event)
    VALUES (o.organization_id, p_offer, NULL, NULL, 'OFFER_PAUSED_REPORTS');
    PERFORM public.app_network_notify_admins(o.organization_id, 'NETWORK_OFFERS_PAUSED', 'network_offer', p_offer);
  END IF;
  INSERT INTO public.notifications (organization_id, user_id, notification_type, related_entity_type, related_entity_id, channel, status)
  SELECT NULL, pa.user_id, 'NETWORK_REPORT_PENDING', 'network_offer', p_offer, 'in_app', 'pending'
    FROM public.platform_admins pa JOIN public.users u ON u.id = pa.user_id AND u.status = 'active' WHERE pa.revoked_at IS NULL;
END $$;

-- Logo de Facturación de la organización (solo con Care; sin Care se muestran sus iniciales).
CREATE OR REPLACE FUNCTION public.app_network_offer_logo(p_offer uuid)
RETURNS TABLE (object_key text, sha256 text, content_type text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_worker uuid := public.app_network_require_caregiver();
BEGIN
  RETURN QUERY
  SELECT bs.logo_object_key, bs.logo_sha256, bs.logo_content_type
    FROM public.network_offers o
    JOIN public.organizations org ON org.id = o.organization_id AND org.care_enabled AND org.network_enabled
    JOIN public.billing_settings bs ON bs.organization_id = o.organization_id AND bs.logo_object_key IS NOT NULL
   WHERE o.id = p_offer AND org.status IN ('active', 'trial') AND org.archived_at IS NULL
     AND ((o.status = 'PUBLISHED' AND public.app_org_identity_verified(o.organization_id))
          OR EXISTS (SELECT 1 FROM public.network_applications a WHERE a.offer_id = o.id AND a.worker_id = v_worker));
END $$;

-- 6. ETNARA Central ---------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_network_require_central()
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT public.app_is_superadmin() OR public.app_network_uid() IS NULL THEN
    RAISE EXCEPTION 'PLATFORM_ADMIN_REQUIRED' USING ERRCODE = '42501';
  END IF;
  RETURN public.app_network_uid();
END $$;

-- Verificación de identidad sin copias: solo tipo, emisor, últimos 4 y vencimiento de cada evidencia.
-- Obligatorias: Registro de Comerciante e identificación del representante autorizado.
CREATE OR REPLACE FUNCTION public.app_platform_network_verify_identity(p_org uuid, p_evidence jsonb, p_expires_on date)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_actor uuid := public.app_network_require_central();
  v_clean jsonb;
  v_expires date;
  v_id uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = p_org) THEN RAISE EXCEPTION 'ORGANIZATION_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  IF public.app_org_is_independent(p_org) THEN RAISE EXCEPTION 'PRODUCT_NOT_AVAILABLE_FOR_MODALITY' USING ERRCODE = 'P0001'; END IF;
  IF p_evidence IS NULL OR jsonb_typeof(p_evidence) <> 'array' OR jsonb_array_length(p_evidence) NOT BETWEEN 1 AND 6 OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_evidence) e
        WHERE jsonb_typeof(e) <> 'object'
           OR NOT (e ->> 'type') = ANY (ARRAY['MERCHANT_REGISTRY', 'LEGAL_ENTITY_REGISTRY', 'LICENSE', 'REPRESENTATIVE_ID'])
           OR char_length(btrim(COALESCE(e ->> 'issuer', ''))) NOT BETWEEN 2 AND 120
           OR COALESCE(e ->> 'refLast4', '') !~ '^[A-Za-z0-9]{0,4}$'
           OR (e ? 'expiresOn' AND e ->> 'expiresOn' IS NOT NULL AND (e ->> 'expiresOn') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
           OR EXISTS (SELECT 1 FROM jsonb_object_keys(e) k WHERE k NOT IN ('type', 'issuer', 'refLast4', 'expiresOn')))
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_evidence) e WHERE e ->> 'type' = 'MERCHANT_REGISTRY')
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_evidence) e WHERE e ->> 'type' = 'REPRESENTATIVE_ID') THEN
    RAISE EXCEPTION 'NETWORK_IDENTITY_EVIDENCE_INVALID' USING ERRCODE = 'P0001';
  END IF;
  SELECT jsonb_agg(jsonb_build_object('type', e ->> 'type', 'issuer', btrim(e ->> 'issuer'), 'refLast4', NULLIF(e ->> 'refLast4', ''),
                                      'expiresOn', NULLIF(e ->> 'expiresOn', ''))),
         LEAST(p_expires_on, min(NULLIF(e ->> 'expiresOn', '')::date))
    INTO v_clean, v_expires
    FROM jsonb_array_elements(p_evidence) e;
  -- B7: toda verificación tiene vencimiento (de la evidencia o explícito), como máximo a 5 años.
  IF v_expires IS NULL OR v_expires > (now() AT TIME ZONE 'America/Puerto_Rico')::date + 1826 THEN
    RAISE EXCEPTION 'NETWORK_IDENTITY_EXPIRY_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  IF v_expires < (now() AT TIME ZONE 'America/Puerto_Rico')::date THEN
    RAISE EXCEPTION 'NETWORK_IDENTITY_EXPIRED' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.organization_identity_verifications SET revoked_at = now(), revoked_by_user_id = v_actor,
         revoke_reason = 'Reemplazada por una verificación nueva'
   WHERE organization_id = p_org AND revoked_at IS NULL;
  INSERT INTO public.organization_identity_verifications (organization_id, evidence, expires_on, verified_by_user_id)
  VALUES (p_org, v_clean, v_expires, v_actor) RETURNING id INTO v_id;
  PERFORM public.app_network_log(p_org, NULL, NULL, 'IDENTITY_VERIFIED');
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.app_platform_network_revoke_identity(p_org uuid, p_reason text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_actor uuid := public.app_network_require_central();
BEGIN
  IF p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 10 AND 300 THEN RAISE EXCEPTION 'REASON_REQUIRED' USING ERRCODE = 'P0001'; END IF;
  UPDATE public.organization_identity_verifications SET revoked_at = now(), revoked_by_user_id = v_actor, revoke_reason = btrim(p_reason)
   WHERE organization_id = p_org AND revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'NETWORK_IDENTITY_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  PERFORM public.app_network_log(p_org, NULL, NULL, 'IDENTITY_REVOKED');
  RETURN public.app_network_pause_org_offers(p_org, 'IDENTITY');
END $$;

CREATE OR REPLACE FUNCTION public.app_platform_network_identity(p_org uuid)
RETURNS TABLE (id uuid, evidence jsonb, expires_on date, verified_at timestamptz, verified_by_email text, revoked_at timestamptz,
               revoked_by_email text, revoke_reason text, current boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_network_require_central();
  RETURN QUERY
  SELECT v.id, v.evidence, v.expires_on, v.verified_at, uv.email, v.revoked_at, ur.email, v.revoke_reason,
         (v.revoked_at IS NULL AND (v.expires_on IS NULL OR v.expires_on >= (now() AT TIME ZONE 'America/Puerto_Rico')::date))
    FROM public.organization_identity_verifications v
    LEFT JOIN public.users uv ON uv.id = v.verified_by_user_id
    LEFT JOIN public.users ur ON ur.id = v.revoked_by_user_id
   WHERE v.organization_id = p_org ORDER BY v.verified_at DESC LIMIT 20;
END $$;

CREATE OR REPLACE FUNCTION public.app_platform_network_settings()
RETURNS TABLE (max_active_offers_per_org integer, max_active_applications_per_caregiver integer, report_pause_threshold integer, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_network_require_central();
  RETURN QUERY SELECT s.max_active_offers_per_org, s.max_active_applications_per_caregiver, s.report_pause_threshold, s.updated_at
                 FROM public.network_settings s WHERE s.id = 1;
END $$;

CREATE OR REPLACE FUNCTION public.app_platform_network_set_settings(p_offers integer, p_applications integer, p_threshold integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_actor uuid := public.app_network_require_central();
BEGIN
  UPDATE public.network_settings SET max_active_offers_per_org = p_offers, max_active_applications_per_caregiver = p_applications,
         report_pause_threshold = p_threshold, updated_at = now(), updated_by_user_id = v_actor WHERE id = 1;
  PERFORM public.app_network_log(NULL, NULL, NULL, 'SETTINGS_UPDATED');
END $$;

CREATE OR REPLACE FUNCTION public.app_platform_network_offers(p_org uuid, p_status text)
RETURNS TABLE (id uuid, organization_id uuid, organization_name text, status text, title text, municipality text, starts_at timestamptz,
               pay_type text, pay_amount_cents integer, seats integer, applications integer, pending_reports integer,
               paused_reason text, published_at timestamptz, expires_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_network_require_central();
  RETURN QUERY
  SELECT o.id, o.organization_id, org.name, o.status, o.title, o.municipality, o.starts_at, o.pay_type, o.pay_amount_cents, o.seats,
         (SELECT count(*)::integer FROM public.network_applications a WHERE a.offer_id = o.id),
         (SELECT count(*)::integer FROM public.network_offer_reports r WHERE r.offer_id = o.id AND r.status = 'PENDING'),
         o.paused_reason, o.published_at, o.expires_at
    FROM public.network_offers o JOIN public.organizations org ON org.id = o.organization_id
   WHERE (p_org IS NULL OR o.organization_id = p_org) AND (p_status IS NULL OR o.status = p_status) AND o.status <> 'DRAFT'
   ORDER BY o.published_at DESC NULLS LAST LIMIT 200;
END $$;

CREATE OR REPLACE FUNCTION public.app_platform_network_reports(p_status text)
RETURNS TABLE (id uuid, offer_id uuid, organization_name text, offer_title text, offer_status text, reason text, note text, status text,
               created_at timestamptz, pending_for_offer integer, counts_for_pause boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_network_require_central();
  RETURN QUERY
  SELECT r.id, r.offer_id, org.name, o.title, o.status, r.reason, r.note, r.status, r.created_at,
         (SELECT count(*)::integer FROM public.network_offer_reports x WHERE x.offer_id = r.offer_id AND x.status = 'PENDING'),
         r.counts_for_pause
    FROM public.network_offer_reports r
    JOIN public.network_offers o ON o.id = r.offer_id
    JOIN public.organizations org ON org.id = r.organization_id
   WHERE (p_status IS NULL OR r.status = p_status)
   ORDER BY r.created_at DESC LIMIT 200;
END $$;

-- UPHELD: la oferta se cierra (todas sus denuncias pendientes quedan resueltas). DISMISSED: si la pausa era por reportes y
-- ya no llega al umbral, la oferta vuelve a publicarse (si no venció).
CREATE OR REPLACE FUNCTION public.app_platform_network_review_report(p_report uuid, p_decision text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_actor uuid := public.app_network_require_central();
  r record;
  o record;
  v_pending integer;
  v_threshold integer;
BEGIN
  IF p_decision NOT IN ('UPHELD', 'DISMISSED') THEN RAISE EXCEPTION 'NETWORK_ACTION_INVALID' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO r FROM public.network_offer_reports WHERE id = p_report;
  IF NOT FOUND THEN RAISE EXCEPTION 'NETWORK_REPORT_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO o FROM public.network_offers WHERE id = r.offer_id FOR UPDATE;
  SELECT * INTO r FROM public.network_offer_reports WHERE id = p_report FOR UPDATE;
  IF r.status <> 'PENDING' THEN RAISE EXCEPTION 'NETWORK_REPORT_ALREADY_REVIEWED' USING ERRCODE = 'P0001'; END IF;
  IF p_decision = 'UPHELD' THEN
    UPDATE public.network_offer_reports SET status = 'UPHELD', reviewed_at = now(), reviewed_by_user_id = v_actor
     WHERE offer_id = r.offer_id AND status = 'PENDING';
    IF o.status IN ('DRAFT', 'PUBLISHED', 'PAUSED', 'FILLED', 'EXPIRED') OR (o.status = 'CLOSED' AND o.closed_reason = 'ORGANIZATION') THEN
      PERFORM public.app_network_close_offer_internal(o.id, 'CENTRAL');
      PERFORM public.app_network_notify_admins(o.organization_id, 'NETWORK_OFFER_CLOSED_BY_CENTRAL', 'network_offer', o.id);
    END IF;
  ELSE
    UPDATE public.network_offer_reports SET status = 'DISMISSED', reviewed_at = now(), reviewed_by_user_id = v_actor WHERE id = p_report;
    SELECT report_pause_threshold INTO v_threshold FROM public.network_settings WHERE id = 1;
    SELECT count(DISTINCT x.reporter_user_id) INTO v_pending FROM public.network_offer_reports x
     WHERE x.offer_id = o.id AND x.status = 'PENDING' AND x.counts_for_pause;
    IF o.status = 'PAUSED' AND o.paused_reason = 'REPORTS' AND v_pending < v_threshold AND o.expires_at > now() AND o.starts_at > now()
       AND public.app_org_identity_verified(o.organization_id) AND public.app_org_has_product(o.organization_id, 'NETWORK')
       AND EXISTS (SELECT 1 FROM public.organizations g WHERE g.id = o.organization_id AND g.status IN ('active', 'trial') AND g.archived_at IS NULL) THEN
      UPDATE public.network_offers SET status = 'PUBLISHED', paused_reason = NULL, paused_at = NULL, updated_at = now() WHERE id = o.id;
    ELSIF o.status = 'PAUSED' AND o.paused_reason = 'REPORTS' AND v_pending < v_threshold AND (o.expires_at <= now() OR o.starts_at <= now()) THEN
      PERFORM public.app_network_expire_offer_internal(o.id);
    END IF;
  END IF;
  PERFORM public.app_network_log(o.organization_id, o.id, NULL, 'REPORT_' || p_decision);
  RETURN p_decision;
END $$;

CREATE OR REPLACE FUNCTION public.app_platform_network_offer_action(p_offer uuid, p_action text, p_reason text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_actor uuid := public.app_network_require_central(); o record;
BEGIN
  IF p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 10 AND 300 THEN RAISE EXCEPTION 'REASON_REQUIRED' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO o FROM public.network_offers WHERE id = p_offer FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NETWORK_OFFER_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  -- F2 (R3-4): Central retiene también una pausada por otro motivo (no se reanuda sola) o una vencida con aceptaciones vivas.
  IF p_action = 'PAUSE' AND (o.status = 'PUBLISHED' OR (o.status = 'PAUSED' AND o.paused_reason IN ('IDENTITY', 'NETWORK_OFF', 'SUSPENDED'))
                             OR (o.status = 'EXPIRED' AND EXISTS (SELECT 1 FROM public.network_applications x WHERE x.offer_id = o.id AND x.status = 'ACCEPTED'))) THEN
    UPDATE public.network_offers SET status = 'PAUSED', paused_reason = 'CENTRAL', paused_at = now(), updated_at = now() WHERE id = p_offer;
    PERFORM public.app_network_notify_admins(o.organization_id, 'NETWORK_OFFERS_PAUSED', 'network_offer', p_offer);
  ELSIF p_action = 'RESUME' AND o.status = 'PAUSED' AND o.paused_reason IN ('CENTRAL', 'REPORTS') AND o.expires_at > now()
        AND public.app_org_identity_verified(o.organization_id) AND public.app_org_has_product(o.organization_id, 'NETWORK')
        AND EXISTS (SELECT 1 FROM public.organizations g WHERE g.id = o.organization_id AND g.status IN ('active', 'trial') AND g.archived_at IS NULL) THEN
    UPDATE public.network_offers SET status = 'PUBLISHED', paused_reason = NULL, paused_at = NULL, updated_at = now() WHERE id = p_offer;
  ELSIF p_action = 'RESUME' AND o.status = 'PAUSED' AND o.paused_reason IN ('CENTRAL', 'REPORTS') AND (o.expires_at <= now() OR o.starts_at <= now()) THEN
    -- R3 (R3-3): liberada ya vencida: vence como cualquier otra (sin reabrir nada).
    PERFORM public.app_network_expire_offer_internal(p_offer);
  ELSIF p_action = 'CLOSE' AND (o.status IN ('DRAFT', 'PUBLISHED', 'PAUSED', 'FILLED', 'EXPIRED') OR (o.status = 'CLOSED' AND o.closed_reason = 'ORGANIZATION')) THEN
    PERFORM public.app_network_close_offer_internal(p_offer, 'CENTRAL');
    PERFORM public.app_network_notify_admins(o.organization_id, 'NETWORK_OFFER_CLOSED_BY_CENTRAL', 'network_offer', p_offer);
  ELSE
    RAISE EXCEPTION 'NETWORK_ACTION_INVALID' USING ERRCODE = 'P0001';
  END IF;
  PERFORM public.app_network_log(o.organization_id, p_offer, NULL, 'CENTRAL_' || p_action);
  RETURN p_action;
END $$;

-- 7. Tarea periódica (solo transiciones por tiempo; no necesita contexto de usuario) ---------------------------------
CREATE OR REPLACE FUNCTION public.app_network_tick()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  o record; a record;
  v_offers integer := 0; v_selections integer := 0; v_identity integer := 0; v_stale integer := 0; v_notices integer := 0;
  v record;
BEGIN
  -- B5: sin SHIFT_BOARD no hace nada, aunque la llame app_runtime directamente.
  IF NOT public.app_platform_feature_enabled('SHIFT_BOARD') THEN RETURN jsonb_build_object('skipped', true); END IF;
  FOR o IN SELECT id, organization_id FROM public.network_offers
            WHERE (status = 'PUBLISHED' OR (status = 'PAUSED' AND paused_reason NOT IN ('CENTRAL', 'REPORTS')))
              AND (expires_at <= now() OR starts_at <= now())
            ORDER BY expires_at LIMIT 500 FOR UPDATE SKIP LOCKED LOOP
    UPDATE public.network_offers SET status = 'EXPIRED', paused_reason = NULL, paused_at = NULL, updated_at = now() WHERE id = o.id;
    FOR a IN SELECT id FROM public.network_applications WHERE offer_id = o.id AND status IN ('SUBMITTED', 'SHORTLISTED', 'SELECTED') LOOP
      PERFORM public.app_network_end_application(a.id, 'EXPIRED', 'NETWORK_APPLICATION_EXPIRED');
    END LOOP;
    PERFORM public.app_network_log(o.organization_id, o.id, NULL, 'OFFER_EXPIRED');
    v_offers := v_offers + 1;
  END LOOP;
  -- N1 (R3-2): pausadas por Central o por reportes que ya vencieron siguen PAUSADAS (bloqueadas, pendientes de Central);
  -- solo se liberan sus solicitudes abiertas para que no ocupen el límite de la cuidadora.
  FOR a IN SELECT na.id FROM public.network_applications na JOIN public.network_offers no ON no.id = na.offer_id
            WHERE no.status = 'PAUSED' AND no.paused_reason IN ('CENTRAL', 'REPORTS') AND (no.expires_at <= now() OR no.starts_at <= now())
              AND na.status IN ('SUBMITTED', 'SHORTLISTED', 'SELECTED') LIMIT 500 FOR UPDATE OF na SKIP LOCKED LOOP
    PERFORM public.app_network_end_application(a.id, 'EXPIRED', 'NETWORK_APPLICATION_EXPIRED');
  END LOOP;
  -- Selecciones sin respuesta a tiempo: la plaza se libera.
  FOR a IN SELECT id, organization_id FROM public.network_applications
            WHERE status = 'SELECTED' AND acceptance_deadline <= now() LIMIT 500 FOR UPDATE SKIP LOCKED LOOP
    PERFORM public.app_network_end_application(a.id, 'EXPIRED', 'NETWORK_APPLICATION_EXPIRED');
    PERFORM public.app_network_notify_admins(a.organization_id, 'NETWORK_SELECTION_EXPIRED', 'network_application', a.id);
    v_selections := v_selections + 1;
  END LOOP;
  -- Aviso a la administración 30 días antes de que venza la identidad verificada (una sola vez por verificación).
  FOR v IN SELECT id, organization_id FROM public.organization_identity_verifications
            WHERE revoked_at IS NULL AND expiry_notice_sent_at IS NULL AND expires_on IS NOT NULL
              AND expires_on <= (now() AT TIME ZONE 'America/Puerto_Rico')::date + 30
              AND expires_on >= (now() AT TIME ZONE 'America/Puerto_Rico')::date
            LIMIT 500 FOR UPDATE SKIP LOCKED LOOP
    UPDATE public.organization_identity_verifications SET expiry_notice_sent_at = now() WHERE id = v.id;
    PERFORM public.app_network_notify_admins(v.organization_id, 'NETWORK_IDENTITY_EXPIRING', 'organization', v.organization_id);
    PERFORM public.app_network_log(v.organization_id, NULL, NULL, 'IDENTITY_EXPIRY_NOTICE');
    v_notices := v_notices + 1;
  END LOOP;
  -- Identidad vencida: se pausan sus ofertas.
  FOR o IN SELECT id, organization_id FROM public.network_offers
            WHERE status = 'PUBLISHED' AND NOT public.app_org_identity_verified(organization_id)
            LIMIT 500 FOR UPDATE SKIP LOCKED LOOP
    UPDATE public.network_offers SET status = 'PAUSED', paused_reason = 'IDENTITY', paused_at = now(), updated_at = now() WHERE id = o.id;
    PERFORM public.app_network_log(o.organization_id, o.id, NULL, 'OFFER_PAUSED_IDENTITY');
    PERFORM public.app_network_notify_admins(o.organization_id, 'NETWORK_OFFERS_PAUSED', 'network_offer', o.id);
    v_identity := v_identity + 1;
  END LOOP;
  -- Aceptadas sin contratación confirmada una semana después del turno: se cierran (fin del acceso a credenciales).
  FOR a IN SELECT na.id FROM public.network_applications na JOIN public.network_offers no ON no.id = na.offer_id
            WHERE na.status = 'ACCEPTED' AND no.ends_at < now() - interval '7 days' LIMIT 500 FOR UPDATE OF na SKIP LOCKED LOOP
    PERFORM public.app_network_end_application(a.id, 'CLOSED', 'NETWORK_APPLICATION_CLOSED');
    v_stale := v_stale + 1;
  END LOOP;
  RETURN jsonb_build_object('offersExpired', v_offers, 'selectionsExpired', v_selections, 'offersPausedIdentity', v_identity,
                            'acceptedClosed', v_stale, 'identityExpiryNotices', v_notices);
END $$;

-- 8. Permisos ---------------------------------------------------------------------------------------------------
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.app_network_close_offer_internal(uuid, text)', 'public.app_network_expire_offer_internal(uuid)', 'public.app_network_require_central()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM app_runtime', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
      'public.app_network_org_save_offer(uuid, text, text, text, text, text, timestamptz, timestamptz, text, integer, integer, text[])',
      'public.app_network_org_publish(uuid, timestamptz)', 'public.app_network_org_resume(uuid)', 'public.app_network_org_close(uuid)',
      'public.app_network_org_offers(uuid)', 'public.app_network_org_applications(uuid)',
      'public.app_network_org_application_credentials(uuid)', 'public.app_network_org_decide(uuid, text)',
      'public.app_network_org_confirm_hire(uuid)', 'public.app_network_org_contact(uuid)',
      'public.app_network_cg_offers(uuid, text[], text, timestamptz, timestamptz, boolean, integer, integer)',
      'public.app_network_cg_apply(uuid, uuid[], text)', 'public.app_network_cg_withdraw(uuid)',
      'public.app_network_cg_respond(uuid, boolean, boolean, boolean, boolean)', 'public.app_network_cg_applications()',
      'public.app_network_cg_revoke_consent(uuid)',
      'public.app_network_cg_report(uuid, text, text)', 'public.app_network_offer_logo(uuid)',
      'public.app_platform_network_verify_identity(uuid, jsonb, date)', 'public.app_platform_network_revoke_identity(uuid, text)',
      'public.app_platform_network_identity(uuid)', 'public.app_platform_network_settings()',
      'public.app_platform_network_set_settings(integer, integer, integer)', 'public.app_platform_network_offers(uuid, text)',
      'public.app_platform_network_reports(text)', 'public.app_platform_network_review_report(uuid, text)',
      'public.app_platform_network_offer_action(uuid, text, text)', 'public.app_network_tick()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_runtime', f);
  END LOOP;
END $$;

-- 9. Comprobación final (falla cerrada) ---------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.platform_feature_switches WHERE code = 'SHIFT_BOARD' AND enabled) THEN
    RAISE EXCEPTION '198 final check: SHIFT_BOARD must stay off';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.role_table_grants
              WHERE grantee = 'app_runtime' AND table_schema = 'public'
                AND table_name IN ('network_settings', 'organization_identity_verifications', 'network_offers', 'network_applications',
                                   'network_application_credentials', 'network_offer_reports', 'network_events')) THEN
    RAISE EXCEPTION '198 final check: app_runtime must not have table privileges on Network tables';
  END IF;
  IF has_function_privilege('app_runtime', 'public.app_network_end_application(uuid, text, text)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_network_close_offer_internal(uuid, text)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_network_expire_offer_internal(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'public.app_network_cg_apply(uuid, uuid[], text)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'public.app_network_org_decide(uuid, text)', 'EXECUTE') THEN
    RAISE EXCEPTION '198 final check: unexpected function privileges';
  END IF;
  IF EXISTS (SELECT 1 FROM public.network_offers) OR EXISTS (SELECT 1 FROM public.organization_identity_verifications) THEN
    RAISE EXCEPTION '198 final check: Network starts empty';
  END IF;
END $$;
