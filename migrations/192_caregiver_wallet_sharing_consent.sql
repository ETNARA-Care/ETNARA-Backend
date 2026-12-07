-- 192: ETNARA Perfil Profesional · PR 3a — consentimiento, acceso de la organización y revocación (6-dic-2026).
-- Decisiones de Rafa (6-dic-2026, 21:04): PR 3 dividido en 3a y 3b; dos alcances (solo datos o datos y documento);
-- acceso SOLO para administración y supervisión expresamente autorizadas; revocación inmediata sin tocar membresías ni
-- turnos; aviso al conceder y al revocar; Ley 300 y antecedentes siguen apagados; trazabilidad completa de accesos y
-- descargas; todo apagado (CAREGIVER_WALLET = false) y sin aprobación legal del texto de consentimiento.
--
-- Principio: la cartera es del cuidador. Una organización solo ve una credencial mientras se cumplan A LA VEZ:
--   1) la cartera está encendida (CAREGIVER_WALLET);
--   2) quien mira tiene membresía activa, cuenta activa y rol ORGANIZATION_ADMIN o SUPERVISOR en ESA organización,
--      y la organización no está suspendida ni archivada;
--   3) una administración lo autorizó expresamente (caregiver_wallet_org_viewers) y la autorización sigue vigente;
--   4) el cuidador tiene relación laboral activa (organization_worker_memberships) con ESA organización;
--   5) el cuidador concedió esa credencial a ESA organización y la concesión sigue activa;
--   6) el tipo de credencial sigue habilitado en la cartera (Ley 300 y antecedentes: apagados).
-- Todo se comprueba en la base en cada llamada, dentro de funciones SECURITY DEFINER. Las organizaciones NO tienen
-- ninguna política sobre las tablas de la cartera; app_runtime no lee las concesiones de otros.
--
-- Qué hace:
--   * caregiver_legal_document_versions: nuevo tipo WALLET_SHARING (texto de consentimiento), borrador SIN
--     aprobación legal. Conceder exige la versión vigente y aprobada: hoy la base lo rechaza siempre.
--   * caregiver_wallet_grants: una fila por credencial, organización y periodo; alcance METADATA o DOCUMENT; versión
--     del consentimiento aceptado; revocación con motivo. Restablecer crea otra fila: el historial nunca se pierde.
--     Sin llave foránea a la credencial: la concesión sobrevive como evidencia al borrado de la credencial.
--   * caregiver_wallet_org_viewers: personas de la organización autorizadas por una ORGANIZATION_ADMIN (patrón de
--     la 151). Perder el rol o la membresía revoca la autorización (auditado) y nunca se restaura sola.
--   * caregiver_wallet_events: eventos GRANT_CREATED, GRANT_REVOKED, ORG_VIEWED, ORG_DOWNLOADED con la organización
--     y el rol de quien actuó (además de actor_user_id).
--   * Avisos internos WALLET_GRANT_CREATED / WALLET_GRANT_REVOKED a la administración activa y a las personas
--     autorizadas (nunca con el tipo de credencial); WALLET_VIEWER_GRANTED / WALLET_VIEWER_REVOKED a la persona.
--   * Revocación automática al pedir el cierre de cuenta, al borrar la credencial y al TERMINAR LA RELACIÓN LABORAL
--     (ajuste de Rafa, 6-dic 22:34): una reactivación posterior no devuelve nada; hace falta un consentimiento nuevo.
--   * Organización suspendida o archivada: ningún acceso (ver, descargar, conceder, autorizar). Se bloquea, no se
--     revoca: si la organización vuelve a estar activa, lo concedido y no revocado vuelve a verse.
--   * Nombre profesional: la administración lo registra al autorizar a cada persona; cada vista y descarga guarda
--     una copia (actor_name) y el cuidador ve nombre profesional, organización, rol, acción y fecha. Nunca el correo.
-- No cambia ninguna política existente, ni credentials/documents/stored_files, ni membresías, turnos o elegibilidad.
-- No redefine ninguna función existente. Reversión: ops/192_caregiver_wallet_sharing_consent.rollback.sql.

-- ---------------------------------------------------------------------------------------------
-- 1) Texto de consentimiento (sin aprobación legal)
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.caregiver_legal_document_versions DROP CONSTRAINT IF EXISTS caregiver_legal_document_versions_document_kind_check;
ALTER TABLE public.caregiver_legal_document_versions ADD CONSTRAINT caregiver_legal_document_versions_document_kind_check
  CHECK (document_kind IN ('TERMS', 'PRIVACY', 'MARKETING', 'WALLET_SHARING'));
INSERT INTO public.caregiver_legal_document_versions (document_kind, version, is_current, legal_approved, created_at)
VALUES ('WALLET_SHARING', '2026-12-borrador', true, false, TIMESTAMPTZ '2026-12-06 00:00:00-04')
ON CONFLICT (document_kind, version) DO NOTHING;

-- ---------------------------------------------------------------------------------------------
-- 2) Tablas
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.caregiver_wallet_grants (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id          uuid NOT NULL REFERENCES public.workers(id),
  credential_id      uuid NOT NULL,
  organization_id    uuid NOT NULL REFERENCES public.organizations(id),
  scope              text NOT NULL CHECK (scope IN ('METADATA', 'DOCUMENT')),
  consent_version    text NOT NULL CHECK (consent_version ~ '^[A-Za-z0-9._-]{1,40}$'),
  granted_by_user_id uuid NOT NULL,
  granted_at         timestamptz NOT NULL DEFAULT now(),
  revoked_at         timestamptz NULL,
  revoked_by_user_id uuid NULL,
  revoke_reason      text NULL CHECK (revoke_reason IN ('CAREGIVER', 'SCOPE_CHANGED', 'ACCOUNT_CLOSURE', 'CREDENTIAL_DELETED',
                                                      'WORK_RELATIONSHIP_ENDED')),
  CONSTRAINT caregiver_wallet_grants_revocation_shape CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL))
);
-- Como máximo una concesión activa por credencial y organización; las revocadas quedan como historial.
CREATE UNIQUE INDEX IF NOT EXISTS caregiver_wallet_grants_active_unique
  ON public.caregiver_wallet_grants (credential_id, organization_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS caregiver_wallet_grants_worker_idx ON public.caregiver_wallet_grants (worker_id, revoked_at);
CREATE INDEX IF NOT EXISTS caregiver_wallet_grants_org_idx ON public.caregiver_wallet_grants (organization_id, worker_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS public.caregiver_wallet_org_viewers (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id            uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  organization_membership_id uuid NOT NULL REFERENCES public.organization_memberships(id) ON DELETE CASCADE,
  -- Nombre profesional que verá el cuidador (lo registra la administración; nunca correo ni teléfono).
  professional_name          text NOT NULL CHECK (char_length(professional_name) BETWEEN 2 AND 120
                                                  AND professional_name !~ '[<>{}\[\]\\|`@]'
                                                  AND professional_name !~* '(https?://|www\.)'),
  granted_by_user_id         uuid NOT NULL REFERENCES public.users(id),
  granted_at                 timestamptz NOT NULL DEFAULT now(),
  revoked_by_user_id         uuid NULL REFERENCES public.users(id),
  revoked_at                 timestamptz NULL,
  revoke_reason              text NULL CHECK (revoke_reason IN ('ADMIN', 'ROLE_REMOVED', 'MEMBERSHIP_INACTIVE')),
  CONSTRAINT caregiver_wallet_org_viewers_revocation_shape CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS caregiver_wallet_org_viewers_active_unique
  ON public.caregiver_wallet_org_viewers (organization_id, organization_membership_id) WHERE revoked_at IS NULL;

-- Eventos nuevos en la auditoría propia de la cartera (sigue sin llaves foráneas).
ALTER TABLE public.caregiver_wallet_events ADD COLUMN IF NOT EXISTS organization_id uuid NULL;
ALTER TABLE public.caregiver_wallet_events ADD COLUMN IF NOT EXISTS actor_role text NULL;
-- Copia del nombre profesional en el momento del acceso (evidencia: no cambia si luego se edita).
ALTER TABLE public.caregiver_wallet_events ADD COLUMN IF NOT EXISTS actor_name text NULL;
ALTER TABLE public.caregiver_wallet_events DROP CONSTRAINT IF EXISTS caregiver_wallet_events_actor_role_check;
ALTER TABLE public.caregiver_wallet_events ADD CONSTRAINT caregiver_wallet_events_actor_role_check
  CHECK (actor_role IS NULL OR actor_role IN ('CAREGIVER', 'ORGANIZATION_ADMIN', 'SUPERVISOR', 'SYSTEM'));
ALTER TABLE public.caregiver_wallet_events DROP CONSTRAINT IF EXISTS caregiver_wallet_events_event_check;
ALTER TABLE public.caregiver_wallet_events ADD CONSTRAINT caregiver_wallet_events_event_check CHECK (event IN (
  'CREDENTIAL_CREATED', 'CREDENTIAL_UPDATED', 'CREDENTIAL_DELETED', 'CREDENTIAL_EXPIRED',
  'UPLOAD_STARTED', 'DOCUMENT_UPLOADED', 'UPLOAD_ABORTED', 'DOCUMENT_DOWNLOADED', 'DOCUMENT_DELETED',
  'VERSION_PRUNED', 'ALERT_CREATED', 'CLOSURE_REQUESTED', 'CLOSURE_CANCELLED', 'CLOSURE_COMPLETED',
  'GRANT_CREATED', 'GRANT_REVOKED', 'ORG_VIEWED', 'ORG_DOWNLOADED'));
CREATE INDEX IF NOT EXISTS caregiver_wallet_events_org_download_rate_idx ON public.caregiver_wallet_events (actor_user_id, created_at)
  WHERE event = 'ORG_DOWNLOADED';
CREATE INDEX IF NOT EXISTS caregiver_wallet_events_org_idx ON public.caregiver_wallet_events (worker_id, organization_id, created_at)
  WHERE organization_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- 3) RLS y permisos
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.caregiver_wallet_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.caregiver_wallet_grants FORCE ROW LEVEL SECURITY;
ALTER TABLE public.caregiver_wallet_org_viewers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.caregiver_wallet_org_viewers FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.caregiver_wallet_grants, public.caregiver_wallet_org_viewers FROM PUBLIC;
REVOKE ALL ON public.caregiver_wallet_grants, public.caregiver_wallet_org_viewers FROM app_runtime;

-- Concesiones: solo el cuidador dueño las lee directamente. Las organizaciones, únicamente por funciones.
DROP POLICY IF EXISTS caregiver_wallet_grants_owner ON public.caregiver_wallet_grants;
CREATE POLICY caregiver_wallet_grants_owner ON public.caregiver_wallet_grants FOR SELECT TO app_runtime
  USING (worker_id = public.app_profile_owner_worker_id());
GRANT SELECT (id, credential_id, organization_id, scope, consent_version, granted_at, revoked_at, revoke_reason)
  ON public.caregiver_wallet_grants TO app_runtime;

-- Autorizaciones: la gestión de la organización activa las lee; ETNARA Plataforma, nunca.
DROP POLICY IF EXISTS caregiver_wallet_org_viewers_read ON public.caregiver_wallet_org_viewers;
CREATE POLICY caregiver_wallet_org_viewers_read ON public.caregiver_wallet_org_viewers FOR SELECT TO app_runtime
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid AND public.app_is_org_manager());
DROP POLICY IF EXISTS platform_phi_deny ON public.caregiver_wallet_org_viewers;
CREATE POLICY platform_phi_deny ON public.caregiver_wallet_org_viewers AS RESTRICTIVE FOR ALL TO app_runtime
  USING (NOT public.app_is_superadmin()) WITH CHECK (NOT public.app_is_superadmin());
GRANT SELECT ON public.caregiver_wallet_org_viewers TO app_runtime;

-- ---------------------------------------------------------------------------------------------
-- 4) Funciones internas (sin EXECUTE para app_runtime)
-- ---------------------------------------------------------------------------------------------
-- La organización está operativa (ni suspendida ni archivada).
CREATE OR REPLACE FUNCTION public.app_wallet_org_operational(p_org uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.organizations o
                  WHERE o.id = p_org AND o.status IN ('active', 'trial') AND o.archived_at IS NULL)
$$;
REVOKE ALL ON FUNCTION public.app_wallet_org_operational(uuid) FROM PUBLIC;

-- Quién mira desde la organización activa: devuelve su rol de gestión solo si cumple las condiciones 2) y 3).
CREATE OR REPLACE FUNCTION public.app_wallet_org_actor_role()
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT CASE WHEN bool_or(r.code = 'ORGANIZATION_ADMIN') THEN 'ORGANIZATION_ADMIN' ELSE 'SUPERVISOR' END
    FROM public.organization_memberships om
    JOIN public.users u ON u.id = om.user_id AND u.status = 'active'
    JOIN public.user_roles ur ON ur.organization_membership_id = om.id AND ur.organization_id = om.organization_id
    JOIN public.roles r ON r.id = ur.role_id AND r.code IN ('ORGANIZATION_ADMIN', 'SUPERVISOR')
   WHERE om.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
     AND om.organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
     AND om.status = 'active'
     AND COALESCE(current_setting('app.is_superadmin', true), 'false') <> 'true'
     AND public.app_wallet_org_operational(om.organization_id)
     AND EXISTS (SELECT 1 FROM public.caregiver_wallet_org_viewers v
                  WHERE v.organization_id = om.organization_id AND v.organization_membership_id = om.id AND v.revoked_at IS NULL)
  HAVING count(*) > 0
$$;
REVOKE ALL ON FUNCTION public.app_wallet_org_actor_role() FROM PUBLIC;

-- Nombre profesional vigente de quien mira (de su autorización).
CREATE OR REPLACE FUNCTION public.app_wallet_org_actor_name()
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT v.professional_name
    FROM public.caregiver_wallet_org_viewers v
    JOIN public.organization_memberships om ON om.id = v.organization_membership_id
   WHERE om.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
     AND v.organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
     AND v.revoked_at IS NULL
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.app_wallet_org_actor_name() FROM PUBLIC;

-- Personas que reciben los avisos de una organización: administración activa y personas autorizadas vigentes.
CREATE OR REPLACE FUNCTION public.app_wallet_org_notify_users(p_org uuid)
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT DISTINCT om.user_id
    FROM public.organization_memberships om
    JOIN public.users u ON u.id = om.user_id AND u.status = 'active'
    JOIN public.user_roles ur ON ur.organization_membership_id = om.id AND ur.organization_id = om.organization_id
    JOIN public.roles r ON r.id = ur.role_id
   WHERE om.organization_id = p_org AND om.status = 'active'
     AND (r.code = 'ORGANIZATION_ADMIN'
          OR (r.code = 'SUPERVISOR' AND EXISTS (
                SELECT 1 FROM public.caregiver_wallet_org_viewers v
                 WHERE v.organization_id = om.organization_id AND v.organization_membership_id = om.id AND v.revoked_at IS NULL)))
$$;
REVOKE ALL ON FUNCTION public.app_wallet_org_notify_users(uuid) FROM PUBLIC;

-- Aviso interno a la organización (sin tipo de credencial ni datos del documento) y evento en la auditoría.
CREATE OR REPLACE FUNCTION public.app_wallet_grant_notify(p_grant uuid, p_kind text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  g public.caregiver_wallet_grants%ROWTYPE;
  v_worker_user uuid;
BEGIN
  SELECT * INTO g FROM public.caregiver_wallet_grants WHERE id = p_grant;
  SELECT w.user_id INTO v_worker_user FROM public.workers w WHERE w.id = g.worker_id;
  INSERT INTO public.notifications (organization_id, user_id, notification_type, related_entity_type, related_entity_id, channel, status)
  SELECT g.organization_id, n, p_kind, 'caregiver_wallet_grant', g.id, 'in_app', 'pending'
    FROM public.app_wallet_org_notify_users(g.organization_id) n
   WHERE n IS DISTINCT FROM v_worker_user;
END;
$$;
REVOKE ALL ON FUNCTION public.app_wallet_grant_notify(uuid, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.app_wallet_grant_log(p_grant uuid, p_event text, p_role text, p_detail jsonb, p_actor_name text DEFAULT NULL)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  INSERT INTO public.caregiver_wallet_events (worker_id, actor_user_id, event, credential_id, organization_id, actor_role, actor_name, detail)
  SELECT g.worker_id, NULLIF(current_setting('app.current_user_id', true), '')::uuid, p_event, g.credential_id,
         g.organization_id, p_role, p_actor_name, jsonb_build_object('grantId', g.id, 'scope', g.scope) || COALESCE(p_detail, '{}'::jsonb)
    FROM public.caregiver_wallet_grants g WHERE g.id = p_grant;
$$;
REVOKE ALL ON FUNCTION public.app_wallet_grant_log(uuid, text, text, jsonb, text) FROM PUBLIC;

-- Revoca una concesión activa: efecto inmediato, aviso a la organización y evento. No toca membresías ni turnos.
CREATE OR REPLACE FUNCTION public.app_wallet_revoke_grant_internal(p_grant uuid, p_reason text, p_role text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE public.caregiver_wallet_grants g
     SET revoked_at = now(), revoke_reason = p_reason,
         revoked_by_user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
   WHERE g.id = p_grant AND g.revoked_at IS NULL;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM public.app_wallet_grant_log(p_grant, 'GRANT_REVOKED', p_role, jsonb_build_object('reason', p_reason));
  PERFORM public.app_wallet_grant_notify(p_grant, 'WALLET_GRANT_REVOKED');
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.app_wallet_revoke_grant_internal(uuid, text, text) FROM PUBLIC;

-- Dueño autenticado (sin exigir el interruptor ni bloquear por cierre): para revocar siempre se puede.
CREATE OR REPLACE FUNCTION public.app_wallet_owner_locked()
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_worker uuid := public.app_profile_owner_worker_id();
BEGIN
  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'WALLET_OWNER_REQUIRED' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('caregiver_wallet:' || v_worker::text, 191));
  RETURN v_worker;
END;
$$;
REVOKE ALL ON FUNCTION public.app_wallet_owner_locked() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 5) Operaciones del cuidador (EXECUTE para app_runtime)
-- ---------------------------------------------------------------------------------------------
-- Organizaciones con las que el cuidador puede compartir: solo aquellas con relación laboral activa.
CREATE OR REPLACE FUNCTION public.app_wallet_sharing_organizations()
RETURNS TABLE (organization_id uuid, organization_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT DISTINCT o.id, o.name
    FROM public.organization_worker_memberships owm
    JOIN public.organizations o ON o.id = owm.organization_id
   WHERE owm.worker_id = public.app_profile_owner_worker_id() AND owm.status = 'active'
     AND public.app_wallet_org_operational(o.id)
   ORDER BY o.name
$$;

-- Conceder (o cambiar el alcance). Exige: dueño, cartera encendida, sin cierre pendiente, credencial propia de un
-- tipo habilitado, relación laboral activa con la organización y la versión VIGENTE y APROBADA del consentimiento.
CREATE OR REPLACE FUNCTION public.app_wallet_grant(p_credential uuid, p_org uuid, p_scope text, p_consent_version text)
RETURNS TABLE (grant_id uuid, created boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_worker uuid := public.app_wallet_guard(true);
  v_user uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  v_approved text := public.app_caregiver_approved_legal_version('WALLET_SHARING');
  v_old public.caregiver_wallet_grants%ROWTYPE;
  v_id uuid;
BEGIN
  IF p_scope IS NULL OR p_scope NOT IN ('METADATA', 'DOCUMENT') THEN
    RAISE EXCEPTION 'WALLET_GRANT_SCOPE_INVALID' USING ERRCODE = 'P0001';
  END IF;
  IF v_approved IS NULL THEN
    RAISE EXCEPTION 'WALLET_CONSENT_NOT_APPROVED' USING ERRCODE = 'P0001';
  END IF;
  IF p_consent_version IS DISTINCT FROM v_approved THEN
    RAISE EXCEPTION 'WALLET_CONSENT_VERSION_MISMATCH' USING ERRCODE = 'P0001';
  END IF;
  PERFORM 1 FROM public.caregiver_wallet_credentials c
    JOIN public.credential_types t ON t.id = c.credential_type_id
   WHERE c.id = p_credential AND c.worker_id = v_worker AND t.wallet_enabled;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.caregiver_wallet_credentials c WHERE c.id = p_credential AND c.worker_id = v_worker) THEN
      RAISE EXCEPTION 'WALLET_TYPE_NOT_AVAILABLE' USING ERRCODE = 'P0001';
    END IF;
    RAISE EXCEPTION 'WALLET_CREDENTIAL_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.organization_worker_memberships owm
                  WHERE owm.worker_id = v_worker AND owm.organization_id = p_org AND owm.status = 'active') THEN
    RAISE EXCEPTION 'WALLET_GRANT_ORG_NOT_LINKED' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.app_wallet_org_operational(p_org) THEN
    RAISE EXCEPTION 'WALLET_ORG_INACTIVE' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_old FROM public.caregiver_wallet_grants g
   WHERE g.credential_id = p_credential AND g.organization_id = p_org AND g.revoked_at IS NULL FOR UPDATE;
  IF FOUND AND v_old.scope = p_scope THEN
    RETURN QUERY SELECT v_old.id, false;
    RETURN;
  END IF;
  IF FOUND THEN
    PERFORM public.app_wallet_revoke_grant_internal(v_old.id, 'SCOPE_CHANGED', 'CAREGIVER');
  END IF;
  INSERT INTO public.caregiver_wallet_grants (worker_id, credential_id, organization_id, scope, consent_version, granted_by_user_id)
  VALUES (v_worker, p_credential, p_org, p_scope, v_approved, v_user)
  RETURNING id INTO v_id;
  PERFORM public.app_wallet_grant_log(v_id, 'GRANT_CREATED', 'CAREGIVER', jsonb_build_object('consentVersion', v_approved));
  PERFORM public.app_wallet_grant_notify(v_id, 'WALLET_GRANT_CREATED');
  RETURN QUERY SELECT v_id, true;
END;
$$;

-- Revocar una concesión (siempre disponible, aunque la cartera esté apagada).
CREATE OR REPLACE FUNCTION public.app_wallet_revoke_grant(p_grant uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_worker uuid := public.app_wallet_owner_locked();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.caregiver_wallet_grants g WHERE g.id = p_grant AND g.worker_id = v_worker) THEN
    RAISE EXCEPTION 'WALLET_GRANT_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  RETURN public.app_wallet_revoke_grant_internal(p_grant, 'CAREGIVER', 'CAREGIVER');
END;
$$;

-- Revocar todo lo compartido con una organización.
CREATE OR REPLACE FUNCTION public.app_wallet_revoke_organization(p_org uuid)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_worker uuid := public.app_wallet_owner_locked();
  r record;
  v_n integer := 0;
BEGIN
  FOR r IN SELECT g.id FROM public.caregiver_wallet_grants g
            WHERE g.worker_id = v_worker AND g.organization_id = p_org AND g.revoked_at IS NULL FOR UPDATE LOOP
    IF public.app_wallet_revoke_grant_internal(r.id, 'CAREGIVER', 'CAREGIVER') THEN
      v_n := v_n + 1;
    END IF;
  END LOOP;
  RETURN v_n;
END;
$$;

-- Concesiones del cuidador (activas e historial) con el nombre de la organización aunque la relación haya terminado.
CREATE OR REPLACE FUNCTION public.app_wallet_my_grants(p_limit integer DEFAULT 300)
RETURNS TABLE (grant_id uuid, credential_id uuid, type_code text, type_name text, organization_id uuid, organization_name text,
               scope text, consent_version text, granted_at timestamptz, revoked_at timestamptz, revoke_reason text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT g.id, g.credential_id, t.code, t.name, g.organization_id, o.name, g.scope, g.consent_version, g.granted_at,
         g.revoked_at, g.revoke_reason
    FROM public.caregiver_wallet_grants g
    JOIN public.organizations o ON o.id = g.organization_id
    LEFT JOIN public.caregiver_wallet_credentials c ON c.id = g.credential_id AND c.worker_id = g.worker_id
    LEFT JOIN public.credential_types t ON t.id = c.credential_type_id
   WHERE g.worker_id = public.app_profile_owner_worker_id()
   ORDER BY g.revoked_at NULLS FIRST, g.granted_at DESC
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 300), 1), 1000)
$$;

-- Registro de accesos para el cuidador: organización, rol de quien actuó, acción y fecha (nunca el nombre del usuario).
CREATE OR REPLACE FUNCTION public.app_wallet_access_log(p_limit integer DEFAULT 100)
RETURNS TABLE (event text, created_at timestamptz, organization_id uuid, organization_name text, actor_role text,
               actor_name text, credential_id uuid, scope text, reason text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT e.event, e.created_at, e.organization_id, o.name, e.actor_role, e.actor_name, e.credential_id,
         e.detail->>'scope', e.detail->>'reason'
    FROM public.caregiver_wallet_events e
    LEFT JOIN public.organizations o ON o.id = e.organization_id
   WHERE e.worker_id = public.app_profile_owner_worker_id()
     AND e.event IN ('GRANT_CREATED', 'GRANT_REVOKED', 'ORG_VIEWED', 'ORG_DOWNLOADED')
   ORDER BY e.created_at DESC, e.id DESC
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500)
$$;

-- ---------------------------------------------------------------------------------------------
-- 6) Operaciones de la organización (EXECUTE para app_runtime; cada una comprueba las 6 condiciones)
-- ---------------------------------------------------------------------------------------------
-- Lo que el cuidador compartió con la organización activa. METADATA: tipo, emisor, fechas y estado. DOCUMENT:
-- además, la versión vigente del archivo (nunca las anteriores). Cada credencial devuelta queda auditada.
CREATE OR REPLACE FUNCTION public.app_wallet_org_shared_credentials(p_worker uuid)
RETURNS TABLE (grant_id uuid, credential_id uuid, type_code text, type_name text, restricted boolean, scope text,
               issuing_entity_name text, issued_at date, expires_at date, status text, granted_at timestamptz,
               file_id uuid, file_version integer, content_type text, original_filename text, size_bytes bigint,
               file_uploaded_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org uuid := NULLIF(current_setting('app.current_org_id', true), '')::uuid;
  v_role text;
  v_name text;
  r record;
BEGIN
  IF NOT public.app_platform_feature_enabled('CAREGIVER_WALLET') THEN
    RAISE EXCEPTION 'WALLET_NOT_AVAILABLE' USING ERRCODE = '42501';
  END IF;
  IF v_org IS NULL OR NOT public.app_wallet_org_operational(v_org) THEN
    RAISE EXCEPTION 'WALLET_ORG_INACTIVE' USING ERRCODE = '42501';
  END IF;
  v_role := public.app_wallet_org_actor_role();
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'WALLET_ORG_VIEWER_REQUIRED' USING ERRCODE = '42501';
  END IF;
  v_name := public.app_wallet_org_actor_name();
  FOR r IN
    SELECT g.id AS gid, c.id AS cid, t.code, t.name, t.wallet_sensitivity = 'restricted' AS restr, g.scope AS gscope,
           c.issuing_entity_name AS issuer, c.issued_at AS iss, c.expires_at AS exp,
           public.app_wallet_status_for(c.expires_at) AS st, g.granted_at AS gat,
           f.id AS fid, f.version AS fver, f.content_type AS fct, f.original_filename AS fname, f.size_bytes AS fsize, f.activated_at AS fat
      FROM public.caregiver_wallet_grants g
      JOIN public.caregiver_wallet_credentials c ON c.id = g.credential_id AND c.worker_id = g.worker_id
      JOIN public.credential_types t ON t.id = c.credential_type_id AND t.wallet_enabled
      LEFT JOIN LATERAL (
        SELECT x.id, x.version, x.content_type, x.original_filename, x.size_bytes, x.activated_at
          FROM public.caregiver_wallet_files x
         WHERE g.scope = 'DOCUMENT' AND x.credential_id = c.id AND x.status = 'active'
         ORDER BY x.version DESC LIMIT 1) f ON true
     WHERE g.worker_id = p_worker AND g.organization_id = v_org AND g.revoked_at IS NULL
       AND EXISTS (SELECT 1 FROM public.organization_worker_memberships owm
                    WHERE owm.worker_id = p_worker AND owm.organization_id = v_org AND owm.status = 'active')
       AND NOT EXISTS (SELECT 1 FROM public.caregiver_account_closures x WHERE x.worker_id = p_worker AND x.status = 'pending')
     ORDER BY t.name, c.id
  LOOP
    PERFORM public.app_wallet_grant_log(r.gid, 'ORG_VIEWED', v_role, '{}'::jsonb, v_name);
    grant_id := r.gid; credential_id := r.cid; type_code := r.code; type_name := r.name; restricted := r.restr;
    scope := r.gscope; issuing_entity_name := r.issuer; issued_at := r.iss; expires_at := r.exp; status := r.st;
    granted_at := r.gat; file_id := r.fid; file_version := r.fver; content_type := r.fct; original_filename := r.fname;
    size_bytes := r.fsize; file_uploaded_at := r.fat;
    RETURN NEXT;
  END LOOP;
END;
$$;

-- Comprobación completa de una descarga de la organización (sin registrar nada). La usan la autorización inicial y
-- las comprobaciones que el backend repite DURANTE el streaming: si algo deja de cumplirse (revocación, fin de la
-- relación laboral, organización suspendida, persona sin autorización, tipo apagado, cartera apagada, nueva versión
-- del archivo), la transmisión se corta y el último fragmento nunca sale.
CREATE OR REPLACE FUNCTION public.app_wallet_org_download_allowed(p_worker uuid, p_grant uuid, p_file uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT public.app_platform_feature_enabled('CAREGIVER_WALLET')
     AND public.app_wallet_org_operational(NULLIF(current_setting('app.current_org_id', true), '')::uuid)
     AND public.app_wallet_org_actor_role() IS NOT NULL
     AND EXISTS (
       SELECT 1
         FROM public.caregiver_wallet_grants g
         JOIN public.caregiver_wallet_credentials c ON c.id = g.credential_id AND c.worker_id = g.worker_id
         JOIN public.credential_types t ON t.id = c.credential_type_id AND t.wallet_enabled
         JOIN public.organization_worker_memberships owm
           ON owm.worker_id = g.worker_id AND owm.organization_id = g.organization_id AND owm.status = 'active'
        WHERE g.id = p_grant AND g.worker_id = p_worker AND g.scope = 'DOCUMENT' AND g.revoked_at IS NULL
          AND g.organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
          AND NOT EXISTS (SELECT 1 FROM public.caregiver_account_closures x WHERE x.worker_id = p_worker AND x.status = 'pending')
          AND p_file = (SELECT f.id FROM public.caregiver_wallet_files f
                         WHERE f.credential_id = c.id AND f.worker_id = p_worker AND f.status = 'active'
                         ORDER BY f.version DESC LIMIT 1))
$$;

-- Autorización de una descarga de la organización: solo con alcance DOCUMENT y solo la versión vigente; queda
-- auditada. Devuelve la ubicación interna al BACKEND, que transmite el archivo él mismo: la organización nunca recibe
-- una URL firmada ni la clave del almacenamiento. FOR SHARE espera a una revocación en curso y vuelve a evaluar la
-- fila: una concesión revocada ya no autoriza nada.
DROP FUNCTION IF EXISTS public.app_wallet_org_issue_download(uuid, uuid);
CREATE OR REPLACE FUNCTION public.app_wallet_org_issue_download(p_worker uuid, p_grant uuid)
RETURNS TABLE (file_id uuid, storage_key text, original_filename text, content_type text, size_bytes bigint, sha256 text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org uuid := NULLIF(current_setting('app.current_org_id', true), '')::uuid;
  v_role text;
  v_name text;
  g record;
  f record;
BEGIN
  IF NOT public.app_platform_feature_enabled('CAREGIVER_WALLET') THEN
    RAISE EXCEPTION 'WALLET_NOT_AVAILABLE' USING ERRCODE = '42501';
  END IF;
  IF v_org IS NULL OR NOT public.app_wallet_org_operational(v_org) THEN
    RAISE EXCEPTION 'WALLET_ORG_INACTIVE' USING ERRCODE = '42501';
  END IF;
  v_role := public.app_wallet_org_actor_role();
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'WALLET_ORG_VIEWER_REQUIRED' USING ERRCODE = '42501';
  END IF;
  v_name := public.app_wallet_org_actor_name();
  -- Tope de costo y abuso: 60 descargas por persona y hora (máximo teórico ~600 MB/h por persona con archivos de 10 MB).
  IF (SELECT count(*) FROM public.caregiver_wallet_events e
       WHERE e.actor_user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
         AND e.event = 'ORG_DOWNLOADED' AND e.created_at > now() - interval '1 hour') >= 60 THEN
    RAISE EXCEPTION 'WALLET_DOWNLOAD_RATE_LIMIT' USING ERRCODE = 'P0001';
  END IF;
  SELECT x.id, x.credential_id, x.scope INTO g FROM public.caregiver_wallet_grants x
   WHERE x.id = p_grant AND x.worker_id = p_worker AND x.organization_id = v_org AND x.revoked_at IS NULL
     FOR SHARE;
  IF NOT FOUND
     OR NOT EXISTS (SELECT 1 FROM public.organization_worker_memberships owm
                     WHERE owm.worker_id = p_worker AND owm.organization_id = v_org AND owm.status = 'active')
     OR NOT EXISTS (SELECT 1 FROM public.caregiver_wallet_credentials c JOIN public.credential_types t ON t.id = c.credential_type_id
                     WHERE c.id = g.credential_id AND c.worker_id = p_worker AND t.wallet_enabled)
     OR EXISTS (SELECT 1 FROM public.caregiver_account_closures x WHERE x.worker_id = p_worker AND x.status = 'pending') THEN
    RAISE EXCEPTION 'WALLET_GRANT_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF g.scope <> 'DOCUMENT' THEN
    RAISE EXCEPTION 'WALLET_GRANT_SCOPE_METADATA' USING ERRCODE = '42501';
  END IF;
  SELECT x.id, x.storage_key, x.original_filename, x.content_type, x.size_bytes, x.sha256 INTO f FROM public.caregiver_wallet_files x
   WHERE x.credential_id = g.credential_id AND x.worker_id = p_worker AND x.status = 'active'
   ORDER BY x.version DESC LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'WALLET_FILE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO public.caregiver_wallet_events (worker_id, actor_user_id, event, credential_id, file_id, organization_id, actor_role, actor_name, detail)
  VALUES (p_worker, NULLIF(current_setting('app.current_user_id', true), '')::uuid, 'ORG_DOWNLOADED', g.credential_id, f.id,
          v_org, v_role, v_name, jsonb_build_object('grantId', p_grant, 'scope', g.scope, 'delivery', 'backend_stream'));
  RETURN QUERY SELECT f.id, f.storage_key, f.original_filename, f.content_type, f.size_bytes, f.sha256;
END;
$$;

-- ---------------------------------------------------------------------------------------------
-- 7) Personas autorizadas de la organización (solo ORGANIZATION_ADMIN autoriza)
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_wallet_set_org_viewer(p_membership uuid, p_active boolean, p_professional_name text DEFAULT NULL)
RETURNS TABLE (changed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  v_org uuid := NULLIF(current_setting('app.current_org_id', true), '')::uuid;
  v_name text := NULLIF(btrim(regexp_replace(COALESCE(p_professional_name, ''), '\s+', ' ', 'g')), '');
  v_target_user uuid;
  v_target_role text;
  v_current public.caregiver_wallet_org_viewers%ROWTYPE;
  v_changed boolean := false;
BEGIN
  IF v_user IS NULL OR v_org IS NULL OR COALESCE(current_setting('app.is_superadmin', true), 'false') = 'true' OR NOT EXISTS (
    SELECT 1 FROM public.organization_memberships om
      JOIN public.user_roles ur ON ur.organization_membership_id = om.id AND ur.organization_id = om.organization_id
      JOIN public.roles r ON r.id = ur.role_id
      JOIN public.users u ON u.id = om.user_id AND u.status = 'active'
     WHERE om.user_id = v_user AND om.organization_id = v_org AND om.status = 'active' AND r.code = 'ORGANIZATION_ADMIN'
  ) THEN
    RAISE EXCEPTION 'WALLET_VIEWER_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_active AND NOT public.app_platform_feature_enabled('CAREGIVER_WALLET') THEN
    RAISE EXCEPTION 'WALLET_NOT_AVAILABLE' USING ERRCODE = '42501';
  END IF;
  IF p_active AND NOT public.app_wallet_org_operational(v_org) THEN
    RAISE EXCEPTION 'WALLET_ORG_INACTIVE' USING ERRCODE = '42501';
  END IF;
  IF p_active AND v_name IS NULL THEN
    RAISE EXCEPTION 'WALLET_VIEWER_NAME_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  -- Solo administración o supervisión activa de la MISMA organización.
  SELECT om.user_id, CASE WHEN bool_or(r.code = 'ORGANIZATION_ADMIN') THEN 'ORGANIZATION_ADMIN' ELSE 'SUPERVISOR' END
    INTO v_target_user, v_target_role
    FROM public.organization_memberships om
    JOIN public.users u ON u.id = om.user_id AND u.status = 'active'
    JOIN public.user_roles ur ON ur.organization_membership_id = om.id AND ur.organization_id = om.organization_id
    JOIN public.roles r ON r.id = ur.role_id AND r.code IN ('ORGANIZATION_ADMIN', 'SUPERVISOR')
   WHERE om.id = p_membership AND om.organization_id = v_org AND om.status = 'active'
   GROUP BY om.user_id;
  IF v_target_user IS NULL AND p_active THEN
    RAISE EXCEPTION 'WALLET_VIEWER_NOT_MANAGER' USING ERRCODE = 'P0002';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('wallet-viewer:' || v_org::text || ':' || p_membership::text, 192));
  SELECT * INTO v_current FROM public.caregiver_wallet_org_viewers v
   WHERE v.organization_id = v_org AND v.organization_membership_id = p_membership AND v.revoked_at IS NULL;
  IF p_active THEN
    IF v_current.id IS NULL THEN
      INSERT INTO public.caregiver_wallet_org_viewers (organization_id, organization_membership_id, professional_name, granted_by_user_id)
      VALUES (v_org, p_membership, v_name, v_user);
      INSERT INTO public.audit_log (actor_user_id, organization_id, target_organization_id, action, entity_type, entity_id, new_value)
      VALUES (v_user, v_org, v_org, 'CAREGIVER_WALLET_VIEWER_GRANTED', 'organization_membership', p_membership,
              jsonb_build_object('role', v_target_role, 'professionalName', v_name));
      INSERT INTO public.notifications (organization_id, user_id, notification_type, related_entity_type, related_entity_id, channel, status)
      VALUES (v_org, v_target_user, 'WALLET_VIEWER_GRANTED', 'organization_membership', p_membership, 'in_app', 'pending');
      v_changed := true;
    ELSIF v_current.professional_name IS DISTINCT FROM v_name THEN
      -- Corregir el nombre: los accesos ya registrados conservan el nombre que tenían en su momento.
      UPDATE public.caregiver_wallet_org_viewers SET professional_name = v_name WHERE id = v_current.id;
      INSERT INTO public.audit_log (actor_user_id, organization_id, target_organization_id, action, entity_type, entity_id, previous_value, new_value)
      VALUES (v_user, v_org, v_org, 'CAREGIVER_WALLET_VIEWER_RENAMED', 'organization_membership', p_membership,
              jsonb_build_object('professionalName', v_current.professional_name), jsonb_build_object('professionalName', v_name));
      v_changed := true;
    END IF;
  ELSIF v_current.id IS NOT NULL THEN
    UPDATE public.caregiver_wallet_org_viewers v
       SET revoked_at = now(), revoked_by_user_id = v_user, revoke_reason = 'ADMIN'
     WHERE v.id = v_current.id;
    INSERT INTO public.audit_log (actor_user_id, organization_id, target_organization_id, action, entity_type, entity_id, new_value)
    VALUES (v_user, v_org, v_org, 'CAREGIVER_WALLET_VIEWER_REVOKED', 'organization_membership', p_membership,
            jsonb_build_object('reason', 'ADMIN'));
    INSERT INTO public.notifications (organization_id, user_id, notification_type, related_entity_type, related_entity_id, channel, status)
    SELECT v_org, om.user_id, 'WALLET_VIEWER_REVOKED', 'organization_membership', p_membership, 'in_app', 'pending'
      FROM public.organization_memberships om WHERE om.id = p_membership;
    v_changed := true;
  END IF;
  RETURN QUERY SELECT v_changed;
END;
$$;

-- Lista de personas autorizadas vigentes (administración de la organización activa).
CREATE OR REPLACE FUNCTION public.app_wallet_org_viewers()
RETURNS TABLE (membership_id uuid, user_id uuid, email text, professional_name text, role text, granted_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  v_org uuid := NULLIF(current_setting('app.current_org_id', true), '')::uuid;
BEGIN
  IF v_user IS NULL OR v_org IS NULL OR COALESCE(current_setting('app.is_superadmin', true), 'false') = 'true' OR NOT EXISTS (
    SELECT 1 FROM public.organization_memberships om
      JOIN public.user_roles ur ON ur.organization_membership_id = om.id AND ur.organization_id = om.organization_id
      JOIN public.roles r ON r.id = ur.role_id
      JOIN public.users u ON u.id = om.user_id AND u.status = 'active'
     WHERE om.user_id = v_user AND om.organization_id = v_org AND om.status = 'active' AND r.code = 'ORGANIZATION_ADMIN'
  ) THEN
    RAISE EXCEPTION 'WALLET_VIEWER_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT v.organization_membership_id, om.user_id, u.email, v.professional_name,
           (SELECT CASE WHEN bool_or(r.code = 'ORGANIZATION_ADMIN') THEN 'ORGANIZATION_ADMIN'
                        WHEN bool_or(r.code = 'SUPERVISOR') THEN 'SUPERVISOR' END
              FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
             WHERE ur.organization_membership_id = om.id AND ur.organization_id = om.organization_id),
           v.granted_at
      FROM public.caregiver_wallet_org_viewers v
      JOIN public.organization_memberships om ON om.id = v.organization_membership_id
      JOIN public.users u ON u.id = om.user_id
     WHERE v.organization_id = v_org AND v.revoked_at IS NULL
     ORDER BY v.granted_at;
END;
$$;

-- ---------------------------------------------------------------------------------------------
-- 8) Disparadores: revocación y suspensión automáticas
-- ---------------------------------------------------------------------------------------------
-- Perder TODO rol de gestión o la membresía activa revoca la autorización (auditado). Nunca se restaura sola.
CREATE OR REPLACE FUNCTION public.app_wallet_revoke_org_viewer_on_loss()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_actor uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  v_membership uuid;
  v_org uuid;
  v_reason text;
  r record;
BEGIN
  IF TG_TABLE_NAME = 'user_roles' THEN
    IF NOT EXISTS (SELECT 1 FROM public.roles x WHERE x.id = OLD.role_id AND x.code IN ('ORGANIZATION_ADMIN', 'SUPERVISOR')) THEN
      RETURN NULL;
    END IF;
    IF EXISTS (SELECT 1 FROM public.user_roles ur JOIN public.roles x ON x.id = ur.role_id
                WHERE ur.organization_membership_id = OLD.organization_membership_id
                  AND x.code IN ('ORGANIZATION_ADMIN', 'SUPERVISOR')) THEN
      RETURN NULL;
    END IF;
    v_membership := OLD.organization_membership_id; v_org := OLD.organization_id; v_reason := 'ROLE_REMOVED';
  ELSE
    IF NEW.status = 'active' OR OLD.status IS DISTINCT FROM 'active' THEN
      RETURN NULL;
    END IF;
    v_membership := NEW.id; v_org := NEW.organization_id; v_reason := 'MEMBERSHIP_INACTIVE';
  END IF;
  FOR r IN UPDATE public.caregiver_wallet_org_viewers v
              SET revoked_at = now(), revoke_reason = v_reason, revoked_by_user_id = COALESCE(v_actor, v.granted_by_user_id)
            WHERE v.organization_id = v_org AND v.organization_membership_id = v_membership AND v.revoked_at IS NULL
           RETURNING v.revoked_by_user_id
  LOOP
    INSERT INTO public.audit_log (actor_user_id, organization_id, target_organization_id, action, entity_type, entity_id, new_value)
    VALUES (r.revoked_by_user_id, v_org, v_org, 'CAREGIVER_WALLET_VIEWER_REVOKED', 'organization_membership', v_membership,
            jsonb_build_object('reason', v_reason));
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.app_wallet_revoke_org_viewer_on_loss() FROM PUBLIC;
DROP TRIGGER IF EXISTS user_roles_revoke_wallet_viewer ON public.user_roles;
CREATE TRIGGER user_roles_revoke_wallet_viewer
  AFTER DELETE ON public.user_roles FOR EACH ROW EXECUTE FUNCTION public.app_wallet_revoke_org_viewer_on_loss();
DROP TRIGGER IF EXISTS organization_memberships_revoke_wallet_viewer ON public.organization_memberships;
CREATE TRIGGER organization_memberships_revoke_wallet_viewer
  AFTER UPDATE OF status ON public.organization_memberships FOR EACH ROW EXECUTE FUNCTION public.app_wallet_revoke_org_viewer_on_loss();

-- Borrar una credencial revoca sus concesiones (la fila de la concesión se conserva como evidencia).
CREATE OR REPLACE FUNCTION public.app_wallet_revoke_grants_on_credential_delete()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT g.id FROM public.caregiver_wallet_grants g WHERE g.credential_id = OLD.id AND g.revoked_at IS NULL LOOP
    PERFORM public.app_wallet_revoke_grant_internal(r.id, 'CREDENTIAL_DELETED', 'CAREGIVER');
  END LOOP;
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION public.app_wallet_revoke_grants_on_credential_delete() FROM PUBLIC;
DROP TRIGGER IF EXISTS caregiver_wallet_credentials_revoke_grants ON public.caregiver_wallet_credentials;
CREATE TRIGGER caregiver_wallet_credentials_revoke_grants
  BEFORE DELETE ON public.caregiver_wallet_credentials FOR EACH ROW EXECUTE FUNCTION public.app_wallet_revoke_grants_on_credential_delete();

-- Terminar la relación laboral (dejar de estar activa o borrarse) revoca lo concedido a esa organización. Una
-- reactivación posterior no devuelve nada: el cuidador tiene que volver a conceder con el consentimiento vigente.
CREATE OR REPLACE FUNCTION public.app_wallet_revoke_grants_on_work_end()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  r record;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.status = 'active' OR OLD.status IS DISTINCT FROM 'active') THEN
    RETURN NULL;
  END IF;
  -- Si queda otra relación activa con la misma organización, no hay fin de relación.
  IF EXISTS (SELECT 1 FROM public.organization_worker_memberships m
              WHERE m.worker_id = OLD.worker_id AND m.organization_id = OLD.organization_id AND m.status = 'active') THEN
    RETURN NULL;
  END IF;
  FOR r IN SELECT g.id FROM public.caregiver_wallet_grants g
            WHERE g.worker_id = OLD.worker_id AND g.organization_id = OLD.organization_id AND g.revoked_at IS NULL LOOP
    PERFORM public.app_wallet_revoke_grant_internal(r.id, 'WORK_RELATIONSHIP_ENDED', 'SYSTEM');
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.app_wallet_revoke_grants_on_work_end() FROM PUBLIC;
DROP TRIGGER IF EXISTS organization_worker_memberships_revoke_wallet_grants ON public.organization_worker_memberships;
CREATE TRIGGER organization_worker_memberships_revoke_wallet_grants
  AFTER UPDATE OF status OR DELETE ON public.organization_worker_memberships
  FOR EACH ROW EXECUTE FUNCTION public.app_wallet_revoke_grants_on_work_end();

-- Pedir el cierre de cuenta revoca todas las concesiones activas.
CREATE OR REPLACE FUNCTION public.app_wallet_revoke_grants_on_closure()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  r record;
BEGIN
  IF NEW.status <> 'pending' THEN
    RETURN NULL;
  END IF;
  FOR r IN SELECT g.id FROM public.caregiver_wallet_grants g WHERE g.worker_id = NEW.worker_id AND g.revoked_at IS NULL LOOP
    PERFORM public.app_wallet_revoke_grant_internal(r.id, 'ACCOUNT_CLOSURE', 'CAREGIVER');
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.app_wallet_revoke_grants_on_closure() FROM PUBLIC;
DROP TRIGGER IF EXISTS caregiver_account_closures_revoke_grants ON public.caregiver_account_closures;
CREATE TRIGGER caregiver_account_closures_revoke_grants
  AFTER INSERT OR UPDATE OF status ON public.caregiver_account_closures FOR EACH ROW EXECUTE FUNCTION public.app_wallet_revoke_grants_on_closure();

-- ---------------------------------------------------------------------------------------------
-- 9) Permisos de ejecución
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.app_wallet_sharing_organizations()',
    'public.app_wallet_grant(uuid, uuid, text, text)',
    'public.app_wallet_revoke_grant(uuid)',
    'public.app_wallet_revoke_organization(uuid)',
    'public.app_wallet_access_log(integer)',
    'public.app_wallet_my_grants(integer)',
    'public.app_wallet_org_shared_credentials(uuid)',
    'public.app_wallet_org_issue_download(uuid, uuid)',
    'public.app_wallet_org_download_allowed(uuid, uuid, uuid)',
    'public.app_wallet_set_org_viewer(uuid, boolean, text)',
    'public.app_wallet_org_viewers()'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_runtime', f);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 10) Comprobación final (falla cerrada)
-- ---------------------------------------------------------------------------------------------
DO $$
BEGIN
  IF has_table_privilege('app_runtime', 'public.caregiver_wallet_grants', 'INSERT')
     OR has_table_privilege('app_runtime', 'public.caregiver_wallet_grants', 'UPDATE')
     OR has_table_privilege('app_runtime', 'public.caregiver_wallet_grants', 'DELETE')
     OR has_column_privilege('app_runtime', 'public.caregiver_wallet_grants', 'worker_id', 'SELECT')
     OR has_column_privilege('app_runtime', 'public.caregiver_wallet_grants', 'granted_by_user_id', 'SELECT')
     OR has_table_privilege('app_runtime', 'public.caregiver_wallet_org_viewers', 'INSERT')
     OR has_table_privilege('app_runtime', 'public.caregiver_wallet_org_viewers', 'UPDATE')
     OR has_table_privilege('app_runtime', 'public.caregiver_wallet_org_viewers', 'DELETE')
     OR has_column_privilege('app_runtime', 'public.caregiver_wallet_events', 'organization_id', 'SELECT')
     OR has_column_privilege('app_runtime', 'public.caregiver_wallet_events', 'actor_role', 'SELECT')
     OR has_column_privilege('app_runtime', 'public.caregiver_wallet_events', 'detail', 'SELECT')
     OR has_function_privilege('app_runtime', 'public.app_wallet_org_actor_role()', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_wallet_revoke_grant_internal(uuid, text, text)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_wallet_grant_notify(uuid, text)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_wallet_grant_log(uuid, text, text, jsonb, text)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_wallet_org_operational(uuid)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_wallet_org_actor_name()', 'EXECUTE')
     OR has_column_privilege('app_runtime', 'public.caregiver_wallet_events', 'actor_name', 'SELECT')
     OR has_function_privilege('app_runtime', 'public.app_wallet_owner_locked()', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_wallet_org_notify_users(uuid)', 'EXECUTE')
     OR has_function_privilege('public', 'public.app_wallet_org_issue_download(uuid, uuid)', 'EXECUTE')
     OR has_function_privilege('public', 'public.app_wallet_grant(uuid, uuid, text, text)', 'EXECUTE')
     OR EXISTS (SELECT 1 FROM public.platform_feature_switches s WHERE s.enabled)
     OR EXISTS (SELECT 1 FROM public.caregiver_legal_document_versions v WHERE v.document_kind = 'WALLET_SHARING' AND v.legal_approved)
     OR EXISTS (SELECT 1 FROM public.credential_types t WHERE t.code IN ('LEY_300', 'BACKGROUND_CHECK')
                 AND (t.wallet_enabled OR t.wallet_sensitivity <> 'restricted' OR NOT t.wallet_requires_expiry)) THEN
    RAISE EXCEPTION '192: unexpected runtime privilege or default';
  END IF;
END $$;
