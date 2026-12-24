-- 217 · 3B-P: llaves de acceso (WebAuthn/FIDO2) como segundo factor, aprobación independiente de la primera
-- llave privilegiada, ceremonia de arranque de un solo uso, cuentas demo exentas y límites persistentes.
-- Reservada en el PR #356. Riesgo: medio (tablas y columnas nuevas, sin tocar filas existentes salvo por los
-- valores por defecto de las columnas añadidas). Reversión: ops/217_mfa_passkeys.rollback.sql.
--
-- Todo queda apagado: sin MFA_ENFORCEMENT=on nada exige llaves; sin WEBAUTHN_RP_ID/WEBAUTHN_ORIGIN las rutas
-- de llaves responden 503; ninguna organización es demo y ninguna cuenta está exenta.
--
-- app_runtime NO escribe directamente el estado de una llave, sus campos de aprobación, la lista de aprobadores,
-- las exenciones ni la marca demo de una organización: solo a través de las funciones SECURITY DEFINER de abajo,
-- que comprueban cada regla (sin autoaprobación, uso único, caducidades, aislamiento demo).

-- Corrección M4 (auditoría A): sin esperar indefinidamente a un bloqueo. Si una sesión larga retiene organizations
-- o sessions, la migración falla en 5 s (el despliegue no arranca y el servicio anterior sigue) en vez de dejar en
-- cola todos los inicios de sesión detrás de un ACCESS EXCLUSIVE. SET LOCAL: solo dura esta transacción.
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------------------------- columnas
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE public.sessions ADD COLUMN IF NOT EXISTS mfa_verified_at timestamptz NULL;
ALTER TABLE public.sessions ADD COLUMN IF NOT EXISTS demo_exempt boolean NOT NULL DEFAULT false;
-- Hallazgo B (GPT, 17-dic): con qué factor se verificó la sesión. Las operaciones de aprobador (aprobar llaves,
-- exenciones demo, pasar una organización a real) exigen una verificación reciente CON LLAVE (anclada: para una cuenta
-- privilegiada solo valen esas); un código de recuperación o TOTP no bastan.
ALTER TABLE public.sessions ADD COLUMN IF NOT EXISTS mfa_verified_method text NULL;
ALTER TABLE public.sessions DROP CONSTRAINT IF EXISTS sessions_mfa_verified_method_check;
ALTER TABLE public.sessions ADD CONSTRAINT sessions_mfa_verified_method_check
  CHECK (mfa_verified_method IS NULL OR mfa_verified_method IN ('passkey', 'recovery_code', 'totp'));

-- Una organización real nunca pasa a demo: solo de demo a real, y solo con la función de abajo.
-- Corrección L1 (auditoría A): también al INSERTAR (app_runtime no crea organizaciones demo) y con SECURITY INVOKER
-- para saber quién ejecuta la sentencia: dentro de app_mfa_org_set_real (SECURITY DEFINER) current_user es el
-- propietario; una UPDATE directa de app_runtime, aunque fije la variable de sesión, se rechaza.
CREATE OR REPLACE FUNCTION public.app_org_is_demo_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.is_demo AND current_user = 'app_runtime' THEN
      RAISE EXCEPTION 'ORG_DEMO_FLAG_FUNCTION_ONLY' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.is_demo IS DISTINCT FROM OLD.is_demo THEN
    IF current_user = 'app_runtime' THEN
      RAISE EXCEPTION 'ORG_DEMO_FLAG_FUNCTION_ONLY' USING ERRCODE = '42501';
    END IF;
    IF NEW.is_demo AND NOT OLD.is_demo THEN
      RAISE EXCEPTION 'ORG_REAL_TO_DEMO_FORBIDDEN' USING ERRCODE = '42501';
    END IF;
    IF coalesce(current_setting('app.mfa_org_set_real', true), '') <> NEW.id::text THEN
      RAISE EXCEPTION 'ORG_DEMO_FLAG_FUNCTION_ONLY' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS organizations_is_demo_guard ON public.organizations;
CREATE TRIGGER organizations_is_demo_guard BEFORE INSERT OR UPDATE OF is_demo ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION public.app_org_is_demo_guard();

-- ---------------------------------------------------------------------------------------------- tablas
CREATE TABLE IF NOT EXISTS public.mfa_approvers (
  user_id     uuid PRIMARY KEY REFERENCES public.users(id),
  granted_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz NULL
);
COMMENT ON TABLE public.mfa_approvers IS '3B-P: personas que aprueban primeras llaves privilegiadas y exenciones demo. Solo se escribe con SQL de superusuario, nunca desde la app.';

CREATE TABLE IF NOT EXISTS public.webauthn_credentials (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                uuid NOT NULL REFERENCES public.users(id),
  credential_id          text NOT NULL UNIQUE CHECK (credential_id ~ '^[A-Za-z0-9_-]+$' AND length(credential_id) BETWEEN 16 AND 1400),
  public_key             bytea NOT NULL CHECK (octet_length(public_key) BETWEEN 16 AND 2048),
  sign_count             bigint NOT NULL DEFAULT 0 CHECK (sign_count >= 0),
  transports             text[] NOT NULL DEFAULT '{}',
  aaguid                 uuid NULL,
  backup_eligible        boolean NOT NULL,
  backup_state           boolean NOT NULL,
  device_label           text NOT NULL CHECK (length(device_label) BETWEEN 1 AND 60),
  status                 text NOT NULL CHECK (status IN ('pending_approval', 'active', 'rejected', 'expired', 'revoked')),
  approval_required      boolean NOT NULL,
  approval_requested_at  timestamptz NULL,
  approval_expires_at    timestamptz NULL,
  approved_by_user_id    uuid NULL REFERENCES public.users(id),
  approved_at            timestamptz NULL,
  approval_method        text NULL CHECK (approval_method IN ('phone', 'video', 'in_person', 'bootstrap')),
  rejected_by_user_id    uuid NULL REFERENCES public.users(id),
  rejected_at            timestamptz NULL,
  revoked_at             timestamptz NULL,
  revoked_reason         text NULL CHECK (revoked_reason IN ('owner', 'suspected_clone', 'admin_recovery', 'privilege_unanchored')),
  -- Corrección M1 (auditoría A): llave anclada = aprobada por otra persona (o en la ceremonia de arranque), o
  -- añadida mientras la cuenta ya tenía una llave anclada activa. Solo las llaves ancladas cuentan como segundo
  -- factor de una cuenta privilegiada. app_runtime no puede escribir esta columna.
  anchored               boolean NOT NULL DEFAULT false,
  created_at             timestamptz NOT NULL DEFAULT now(),
  last_used_at           timestamptz NULL,
  CONSTRAINT webauthn_no_self_approval CHECK (approved_by_user_id IS NULL OR approved_by_user_id <> user_id),
  CONSTRAINT webauthn_no_self_rejection CHECK (rejected_by_user_id IS NULL OR rejected_by_user_id <> user_id),
  CONSTRAINT webauthn_active_needs_approval CHECK (status <> 'active' OR NOT approval_required OR approved_at IS NOT NULL),
  CONSTRAINT webauthn_pending_has_expiry CHECK (status <> 'pending_approval' OR approval_expires_at IS NOT NULL),
  CONSTRAINT webauthn_pending_not_anchored CHECK (status <> 'pending_approval' OR NOT anchored)
);
CREATE INDEX IF NOT EXISTS webauthn_credentials_user_idx ON public.webauthn_credentials (user_id, status);

CREATE TABLE IF NOT EXISTS public.webauthn_challenges (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES public.users(id),
  purpose           text NOT NULL CHECK (purpose IN ('register', 'authenticate', 'stepup', 'bootstrap')),
  challenge         text NOT NULL UNIQUE CHECK (challenge ~ '^[A-Za-z0-9_-]{43}$'),
  mfa_challenge_id  uuid NULL REFERENCES public.mfa_challenges(id) ON DELETE CASCADE,
  session_id        uuid NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  expires_at        timestamptz NOT NULL,
  consumed_at       timestamptz NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT webauthn_challenge_bound CHECK (mfa_challenge_id IS NOT NULL OR session_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS webauthn_challenges_user_idx ON public.webauthn_challenges (user_id, purpose) WHERE consumed_at IS NULL;

-- Eventos de seguridad del segundo factor: solo se añaden (un trigger impide modificar y borrar). Sin datos en claro.
CREATE TABLE IF NOT EXISTS public.mfa_security_events (
  id             bigserial PRIMARY KEY,
  user_id        uuid NULL REFERENCES public.users(id),
  actor_user_id  uuid NULL REFERENCES public.users(id),
  credential_id  uuid NULL REFERENCES public.webauthn_credentials(id),
  kind           text NOT NULL CHECK (kind ~ '^[A-Z_]{3,60}$'),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mfa_security_events_user_idx ON public.mfa_security_events (user_id, created_at DESC);
CREATE OR REPLACE FUNCTION public.app_mfa_events_append_only()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'MFA_EVENTS_APPEND_ONLY' USING ERRCODE = '42501';
END $$;
DROP TRIGGER IF EXISTS mfa_security_events_append_only ON public.mfa_security_events;
CREATE TRIGGER mfa_security_events_append_only BEFORE UPDATE OR DELETE ON public.mfa_security_events
  FOR EACH ROW EXECUTE FUNCTION public.app_mfa_events_append_only();
-- Corrección L2 (auditoría A): TRUNCATE no dispara triggers de fila.
DROP TRIGGER IF EXISTS mfa_security_events_no_truncate ON public.mfa_security_events;
CREATE TRIGGER mfa_security_events_no_truncate BEFORE TRUNCATE ON public.mfa_security_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.app_mfa_events_append_only();

-- Ceremonia de arranque: como mucho una fila, nunca se modifica ni se borra.
CREATE TABLE IF NOT EXISTS public.mfa_bootstrap (
  id            smallint PRIMARY KEY CHECK (id = 1),
  approver_a    uuid NOT NULL REFERENCES public.users(id),
  approver_b    uuid NOT NULL REFERENCES public.users(id),
  completed_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (approver_a <> approver_b)
);
DROP TRIGGER IF EXISTS mfa_bootstrap_immutable ON public.mfa_bootstrap;
CREATE TRIGGER mfa_bootstrap_immutable BEFORE UPDATE OR DELETE ON public.mfa_bootstrap
  FOR EACH ROW EXECUTE FUNCTION public.app_mfa_events_append_only();
DROP TRIGGER IF EXISTS mfa_bootstrap_no_truncate ON public.mfa_bootstrap;
CREATE TRIGGER mfa_bootstrap_no_truncate BEFORE TRUNCATE ON public.mfa_bootstrap
  FOR EACH STATEMENT EXECUTE FUNCTION public.app_mfa_events_append_only();

CREATE TABLE IF NOT EXISTS public.mfa_bootstrap_votes (
  actor_user_id         uuid PRIMARY KEY REFERENCES public.users(id),
  target_credential_id  uuid NOT NULL REFERENCES public.webauthn_credentials(id),
  method                text NOT NULL CHECK (method IN ('phone', 'video', 'in_person')),
  voted_at              timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.mfa_demo_exemptions (
  user_id             uuid PRIMARY KEY REFERENCES public.users(id),
  granted_by_user_id  uuid NOT NULL REFERENCES public.users(id),
  granted_at          timestamptz NOT NULL DEFAULT now(),
  reason              text NOT NULL CHECK (length(reason) BETWEEN 3 AND 200),
  expires_at          timestamptz NOT NULL,
  revoked_at          timestamptz NULL,
  revoked_by_user_id  uuid NULL REFERENCES public.users(id),
  CONSTRAINT demo_exemption_not_self CHECK (granted_by_user_id <> user_id),
  CONSTRAINT demo_exemption_max_90_days CHECK (expires_at <= granted_at + interval '90 days')
);

-- Contadores persistentes de fallos: claves con hash (nunca dirección, IP ni id en claro); una fila por clave.
CREATE TABLE IF NOT EXISTS public.auth_failure_counters (
  key_hash          text PRIMARY KEY CHECK (key_hash ~ '^[a-z]{2,12}:[0-9a-f]{64}$'),
  failures          integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  window_start      timestamptz NOT NULL DEFAULT now(),
  last_failure_at   timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL DEFAULT now() + interval '24 hours'
);
CREATE INDEX IF NOT EXISTS auth_failure_counters_expiry_idx ON public.auth_failure_counters (expires_at);

-- Dispositivos reconocidos tras un inicio de sesión completo (token con hash; caduca a los 30 días).
CREATE TABLE IF NOT EXISTS public.trusted_devices (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES public.users(id),
  token_hash    text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL DEFAULT now() + interval '30 days',
  revoked_at    timestamptz NULL,
  last_used_at  timestamptz NULL
);
CREATE INDEX IF NOT EXISTS trusted_devices_user_idx ON public.trusted_devices (user_id) WHERE revoked_at IS NULL;

-- ---------------------------------------------------------------------------------------------- RLS
ALTER TABLE public.mfa_approvers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mfa_approvers FORCE ROW LEVEL SECURITY;
ALTER TABLE public.webauthn_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webauthn_credentials FORCE ROW LEVEL SECURITY;
ALTER TABLE public.webauthn_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webauthn_challenges FORCE ROW LEVEL SECURITY;
ALTER TABLE public.mfa_security_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mfa_security_events FORCE ROW LEVEL SECURITY;
ALTER TABLE public.mfa_bootstrap ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mfa_bootstrap FORCE ROW LEVEL SECURITY;
ALTER TABLE public.mfa_bootstrap_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mfa_bootstrap_votes FORCE ROW LEVEL SECURITY;
ALTER TABLE public.mfa_demo_exemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mfa_demo_exemptions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.auth_failure_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_failure_counters FORCE ROW LEVEL SECURITY;
ALTER TABLE public.trusted_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trusted_devices FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS webauthn_credentials_self ON public.webauthn_credentials;
CREATE POLICY webauthn_credentials_self ON public.webauthn_credentials FOR SELECT TO app_runtime
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid);
DROP POLICY IF EXISTS webauthn_credentials_counter ON public.webauthn_credentials;
CREATE POLICY webauthn_credentials_counter ON public.webauthn_credentials FOR UPDATE TO app_runtime
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)
  WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid);

DROP POLICY IF EXISTS webauthn_challenges_self ON public.webauthn_challenges;
CREATE POLICY webauthn_challenges_self ON public.webauthn_challenges TO app_runtime
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)
  WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid);

DROP POLICY IF EXISTS trusted_devices_self ON public.trusted_devices;
CREATE POLICY trusted_devices_self ON public.trusted_devices TO app_runtime
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)
  WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid);

-- Lo demás (aprobadores, eventos, arranque, exenciones, contadores) no tiene política para app_runtime:
-- solo se lee y escribe a través de las funciones SECURITY DEFINER.

REVOKE ALL ON public.mfa_approvers, public.webauthn_credentials, public.webauthn_challenges, public.mfa_security_events,
  public.mfa_bootstrap, public.mfa_bootstrap_votes, public.mfa_demo_exemptions, public.auth_failure_counters,
  public.trusted_devices FROM PUBLIC;
REVOKE ALL ON public.mfa_approvers, public.webauthn_credentials, public.webauthn_challenges, public.mfa_security_events,
  public.mfa_bootstrap, public.mfa_bootstrap_votes, public.mfa_demo_exemptions, public.auth_failure_counters,
  public.trusted_devices FROM app_runtime;
GRANT SELECT ON public.webauthn_credentials TO app_runtime;
GRANT UPDATE (sign_count, backup_state, last_used_at) ON public.webauthn_credentials TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.webauthn_challenges TO app_runtime;
GRANT SELECT, INSERT, UPDATE ON public.trusted_devices TO app_runtime;

-- ---------------------------------------------------------------------------------------------- funciones
-- Comprobación común: la llamada actúa por la cuenta del contexto (nunca por otra).
CREATE OR REPLACE FUNCTION public.app_mfa_assert_self(p_user uuid)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF p_user IS NULL OR NULLIF(current_setting('app.current_user_id', true), '')::uuid IS DISTINCT FROM p_user THEN
    RAISE EXCEPTION 'MFA_CONTEXT_MISMATCH' USING ERRCODE = '42501';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.app_mfa_is_privileged(p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM public.platform_admins pa WHERE pa.user_id = p_user AND pa.revoked_at IS NULL)
      OR EXISTS (SELECT 1 FROM public.organization_memberships om
                 JOIN public.user_roles ur ON ur.organization_membership_id = om.id AND ur.organization_id = om.organization_id
                 JOIN public.roles r ON r.id = ur.role_id
                 WHERE om.user_id = p_user AND om.status = 'active' AND om.revoked_at IS NULL AND r.code = 'ORGANIZATION_ADMIN')
      -- Corrección M2 (auditoría A): quien aprueba llaves ajenas es privilegiado para el segundo factor (su primera
      -- llave también necesita aprobación o la ceremonia de arranque).
      OR EXISTS (SELECT 1 FROM public.mfa_approvers ap WHERE ap.user_id = p_user AND ap.revoked_at IS NULL);
$$;

CREATE OR REPLACE FUNCTION public.app_mfa_log(p_user uuid, p_actor uuid, p_credential uuid, p_kind text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  INSERT INTO public.mfa_security_events (user_id, actor_user_id, credential_id, kind) VALUES (p_user, p_actor, p_credential, p_kind);
$$;

-- Estado del segundo factor de una cuenta, en cada inicio de sesión y en cada petición autenticada.
-- demo_only: todas sus membresías activas son de organizaciones demo, tiene al menos una y no administra la plataforma.
-- demo_exempt_ok: demo_only y una exención vigente (concedida por otra persona, no revocada ni caducada).
CREATE OR REPLACE FUNCTION public.app_mfa_session_policy(p_user uuid)
RETURNS TABLE (privileged boolean, has_active_key boolean, has_pending_key boolean, demo_only boolean, demo_exempt_ok boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_demo_only boolean; v_priv boolean;
BEGIN
  PERFORM public.app_mfa_assert_self(p_user);
  v_priv := public.app_mfa_is_privileged(p_user);
  -- Caducidad de solicitudes pendientes, visible sin esperar a un proceso de limpieza.
  SELECT NOT EXISTS (SELECT 1 FROM public.platform_admins pa WHERE pa.user_id = p_user AND pa.revoked_at IS NULL)
     AND EXISTS (SELECT 1 FROM public.organization_memberships om WHERE om.user_id = p_user AND om.status = 'active' AND om.revoked_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM public.organization_memberships om JOIN public.organizations o ON o.id = om.organization_id
                     WHERE om.user_id = p_user AND om.status = 'active' AND om.revoked_at IS NULL AND NOT o.is_demo)
    INTO v_demo_only;
  RETURN QUERY SELECT
    v_priv,
    -- Corrección M1: para una cuenta privilegiada solo cuenta una llave anclada.
    EXISTS (SELECT 1 FROM public.webauthn_credentials c WHERE c.user_id = p_user AND c.status = 'active' AND (c.anchored OR NOT v_priv)),
    EXISTS (SELECT 1 FROM public.webauthn_credentials c WHERE c.user_id = p_user AND c.status = 'pending_approval' AND c.approval_expires_at > now()),
    v_demo_only,
    v_demo_only AND EXISTS (SELECT 1 FROM public.mfa_demo_exemptions e WHERE e.user_id = p_user AND e.revoked_at IS NULL AND e.expires_at > now());
END $$;

-- Registro de una llave nueva. El estado lo decide la base, no la app:
--   - cuenta privilegiada sin ninguna llave activa → pending_approval (72 h), y nunca si la contraseña se
--     restableció en las últimas 72 h (MFA_FIRST_KEY_COOLDOWN);
--   - cualquier otro caso → active (la app exige verificación reciente con una llave para añadir más).
CREATE OR REPLACE FUNCTION public.app_webauthn_register(p_user uuid, p_credential_id text, p_public_key bytea, p_sign_count bigint,
  p_transports text[], p_aaguid uuid, p_backup_eligible boolean, p_backup_state boolean, p_label text)
RETURNS TABLE (id uuid, status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_priv boolean; v_has_anchor boolean; v_status text; v_id uuid; v_required boolean;
BEGIN
  PERFORM public.app_mfa_assert_self(p_user);
  PERFORM 1 FROM public.users u WHERE u.id = p_user FOR UPDATE;
  IF (SELECT count(*) FROM public.webauthn_credentials c WHERE c.user_id = p_user AND c.status IN ('active', 'pending_approval')) >= 10 THEN
    RAISE EXCEPTION 'MFA_TOO_MANY_KEYS' USING ERRCODE = 'P0001';
  END IF;
  v_priv := public.app_mfa_is_privileged(p_user);
  -- Corrección M1: la decisión se toma con llaves ANCLADAS, no con cualquier llave activa.
  v_has_anchor := EXISTS (SELECT 1 FROM public.webauthn_credentials c WHERE c.user_id = p_user AND c.status = 'active' AND c.anchored);
  v_required := v_priv AND NOT v_has_anchor;
  IF v_required THEN
    IF EXISTS (SELECT 1 FROM public.password_reset_tokens t WHERE t.user_id = p_user AND t.used_at IS NOT NULL
               AND t.used_at > now() - interval '72 hours'
               AND EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_user)) THEN
      PERFORM public.app_mfa_log(p_user, p_user, NULL, 'FIRST_KEY_COOLDOWN_REFUSED');
      RAISE EXCEPTION 'MFA_FIRST_KEY_COOLDOWN' USING ERRCODE = 'P0001';
    END IF;
    -- Una sola solicitud pendiente a la vez.
    UPDATE public.webauthn_credentials c SET status = 'expired' WHERE c.user_id = p_user AND c.status = 'pending_approval';
    v_status := 'pending_approval';
  ELSE
    v_status := 'active';
  END IF;
  INSERT INTO public.webauthn_credentials (user_id, credential_id, public_key, sign_count, transports, aaguid, backup_eligible, backup_state,
    device_label, status, approval_required, approval_requested_at, approval_expires_at, anchored)
  VALUES (p_user, p_credential_id, p_public_key, p_sign_count, coalesce(p_transports, '{}'), p_aaguid, p_backup_eligible, p_backup_state,
    p_label, v_status, v_required, CASE WHEN v_required THEN now() END, CASE WHEN v_required THEN now() + interval '72 hours' END,
    NOT v_required AND v_has_anchor)
  RETURNING webauthn_credentials.id INTO v_id;
  PERFORM public.app_mfa_log(p_user, p_user, v_id, CASE WHEN v_required THEN 'FIRST_KEY_PENDING_APPROVAL' ELSE 'KEY_REGISTERED' END);
  RETURN QUERY SELECT v_id, v_status;
END $$;

-- Decisión de un aprobador sobre una primera llave pendiente. Nunca la propia; el aprobador necesita su propia
-- llave activa (la verificación reciente con esa llave la exige la app antes de llamar). Una sola decisión.
CREATE OR REPLACE FUNCTION public.app_webauthn_decide(p_approver uuid, p_credential uuid, p_approve boolean, p_method text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_owner uuid; v_rows integer;
BEGIN
  PERFORM public.app_mfa_assert_self(p_approver);
  IF NOT EXISTS (SELECT 1 FROM public.mfa_approvers a WHERE a.user_id = p_approver AND a.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'MFA_NOT_APPROVER' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.webauthn_credentials c WHERE c.user_id = p_approver AND c.status = 'active' AND c.anchored) THEN
    RAISE EXCEPTION 'MFA_APPROVER_WITHOUT_KEY' USING ERRCODE = '42501';
  END IF;
  IF p_method NOT IN ('phone', 'video', 'in_person') THEN RAISE EXCEPTION 'MFA_APPROVAL_METHOD_INVALID' USING ERRCODE = 'P0001'; END IF;
  SELECT c.user_id INTO v_owner FROM public.webauthn_credentials c WHERE c.id = p_credential FOR UPDATE;
  IF v_owner IS NULL THEN RAISE EXCEPTION 'MFA_APPROVAL_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  IF v_owner = p_approver THEN
    PERFORM public.app_mfa_log(v_owner, p_approver, p_credential, 'SELF_APPROVAL_REFUSED');
    -- Hallazgo C (GPT, 17-dic): RAISE desharía también esta fila de auditoría. La función termina sin aprobar nada
    -- y devuelve el rechazo; la aplicación responde 403 MFA_SELF_APPROVAL después de confirmar la transacción.
    RETURN 'self_approval_refused';
  END IF;
  IF p_approve THEN
    UPDATE public.webauthn_credentials c SET status = 'active', approved_by_user_id = p_approver, approved_at = now(), approval_method = p_method, anchored = true
     WHERE c.id = p_credential AND c.status = 'pending_approval' AND c.approval_expires_at > now();
  ELSE
    UPDATE public.webauthn_credentials c SET status = 'rejected', rejected_by_user_id = p_approver, rejected_at = now()
     WHERE c.id = p_credential AND c.status = 'pending_approval' AND c.approval_expires_at > now();
  END IF;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN RAISE EXCEPTION 'MFA_APPROVAL_NOT_PENDING' USING ERRCODE = 'P0001'; END IF;
  PERFORM public.app_mfa_log(v_owner, p_approver, p_credential, CASE WHEN p_approve THEN 'FIRST_KEY_APPROVED' ELSE 'FIRST_KEY_REJECTED' END);
  RETURN CASE WHEN p_approve THEN 'active' ELSE 'rejected' END;
END $$;

-- Solicitudes pendientes para un aprobador (sin datos personales más allá del id de la cuenta).
CREATE OR REPLACE FUNCTION public.app_webauthn_pending_approvals(p_approver uuid)
RETURNS TABLE (credential_id uuid, user_id uuid, device_label text, requested_at timestamptz, expires_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_mfa_assert_self(p_approver);
  IF NOT EXISTS (SELECT 1 FROM public.mfa_approvers a WHERE a.user_id = p_approver AND a.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'MFA_NOT_APPROVER' USING ERRCODE = '42501';
  END IF;
  -- Hallazgo B (GPT): el aprobador necesita su propia llave anclada activa (además, la aplicación exige haberla
  -- usado en los últimos 10 minutos).
  IF NOT EXISTS (SELECT 1 FROM public.webauthn_credentials c WHERE c.user_id = p_approver AND c.status = 'active' AND c.anchored) THEN
    RAISE EXCEPTION 'MFA_APPROVER_WITHOUT_KEY' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT c.id, c.user_id, c.device_label, c.approval_requested_at, c.approval_expires_at
    FROM public.webauthn_credentials c
   WHERE c.status = 'pending_approval' AND c.approval_expires_at > now() AND c.user_id <> p_approver
   ORDER BY c.approval_requested_at;
END $$;

-- Ceremonia de arranque de un solo uso: dos aprobadores distintos se aprueban en cruz su primera llave.
-- Exige: no completada antes; ninguna llave activa que haya requerido aprobación; al menos dos aprobadores;
-- que quien vota sea aprobador con una llave PENDIENTE propia (la app exige haber firmado con ella justo antes);
-- que la llave objetivo sea la pendiente de OTRO aprobador. Con los dos votos cruzados en 72 h activa ambas
-- llaves y cierra la ceremonia para siempre.
CREATE OR REPLACE FUNCTION public.app_mfa_bootstrap_vote(p_actor uuid, p_target_credential uuid, p_method text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_target_owner uuid; v_actor_cred uuid; v_other_vote public.mfa_bootstrap_votes%ROWTYPE;
BEGIN
  PERFORM public.app_mfa_assert_self(p_actor);
  PERFORM pg_advisory_xact_lock(hashtext('etnara-mfa-bootstrap'));
  IF EXISTS (SELECT 1 FROM public.mfa_bootstrap) THEN RAISE EXCEPTION 'MFA_BOOTSTRAP_CLOSED' USING ERRCODE = '42501'; END IF;
  IF EXISTS (SELECT 1 FROM public.webauthn_credentials c WHERE c.status = 'active' AND c.approval_required) THEN
    RAISE EXCEPTION 'MFA_BOOTSTRAP_CLOSED' USING ERRCODE = '42501';
  END IF;
  IF (SELECT count(*) FROM public.mfa_approvers a WHERE a.revoked_at IS NULL) < 2 THEN
    RAISE EXCEPTION 'MFA_BOOTSTRAP_NEEDS_TWO_APPROVERS' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.mfa_approvers a WHERE a.user_id = p_actor AND a.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'MFA_NOT_APPROVER' USING ERRCODE = '42501';
  END IF;
  IF p_method NOT IN ('phone', 'video', 'in_person') THEN RAISE EXCEPTION 'MFA_APPROVAL_METHOD_INVALID' USING ERRCODE = 'P0001'; END IF;
  SELECT c.id INTO v_actor_cred FROM public.webauthn_credentials c
   WHERE c.user_id = p_actor AND c.status = 'pending_approval' AND c.approval_expires_at > now();
  IF v_actor_cred IS NULL THEN RAISE EXCEPTION 'MFA_BOOTSTRAP_ACTOR_WITHOUT_PENDING_KEY' USING ERRCODE = '42501'; END IF;
  SELECT c.user_id INTO v_target_owner FROM public.webauthn_credentials c
   WHERE c.id = p_target_credential AND c.status = 'pending_approval' AND c.approval_expires_at > now();
  IF v_target_owner IS NULL THEN RAISE EXCEPTION 'MFA_APPROVAL_NOT_PENDING' USING ERRCODE = 'P0001'; END IF;
  IF v_target_owner = p_actor THEN
    PERFORM public.app_mfa_log(p_actor, p_actor, p_target_credential, 'SELF_APPROVAL_REFUSED');
    RETURN 'self_approval_refused'; -- Hallazgo C: sin voto; la fila de auditoría se conserva.
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.mfa_approvers a WHERE a.user_id = v_target_owner AND a.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'MFA_BOOTSTRAP_TARGET_NOT_APPROVER' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.mfa_bootstrap_votes v WHERE v.voted_at < now() - interval '72 hours';
  INSERT INTO public.mfa_bootstrap_votes (actor_user_id, target_credential_id, method) VALUES (p_actor, p_target_credential, p_method)
    ON CONFLICT (actor_user_id) DO UPDATE SET target_credential_id = EXCLUDED.target_credential_id, method = EXCLUDED.method, voted_at = now();
  PERFORM public.app_mfa_log(v_target_owner, p_actor, p_target_credential, 'BOOTSTRAP_VOTE');
  SELECT * INTO v_other_vote FROM public.mfa_bootstrap_votes v WHERE v.actor_user_id = v_target_owner AND v.target_credential_id = v_actor_cred
     AND v.voted_at > now() - interval '72 hours';
  IF NOT FOUND THEN RETURN 'waiting_other_approver'; END IF;
  UPDATE public.webauthn_credentials c SET status = 'active', approved_by_user_id = p_actor, approved_at = now(), approval_method = 'bootstrap', anchored = true
   WHERE c.id = p_target_credential;
  UPDATE public.webauthn_credentials c SET status = 'active', approved_by_user_id = v_target_owner, approved_at = now(), approval_method = 'bootstrap', anchored = true
   WHERE c.id = v_actor_cred;
  INSERT INTO public.mfa_bootstrap (id, approver_a, approver_b) VALUES (1, p_actor, v_target_owner);
  DELETE FROM public.mfa_bootstrap_votes;
  PERFORM public.app_mfa_log(v_target_owner, p_actor, p_target_credential, 'BOOTSTRAP_COMPLETED');
  PERFORM public.app_mfa_log(p_actor, v_target_owner, v_actor_cred, 'BOOTSTRAP_COMPLETED');
  RETURN 'completed';
END $$;

-- Quitar una llave propia. Una cuenta privilegiada no puede quitar su última llave activa.
CREATE OR REPLACE FUNCTION public.app_webauthn_revoke(p_user uuid, p_credential uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_status text;
BEGIN
  PERFORM public.app_mfa_assert_self(p_user);
  PERFORM 1 FROM public.users u WHERE u.id = p_user FOR UPDATE;
  SELECT c.status INTO v_status FROM public.webauthn_credentials c WHERE c.id = p_credential AND c.user_id = p_user FOR UPDATE;
  IF v_status IS NULL OR v_status NOT IN ('active', 'pending_approval') THEN RAISE EXCEPTION 'MFA_KEY_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  IF v_status = 'active' AND public.app_mfa_is_privileged(p_user)
     AND (SELECT count(*) FROM public.webauthn_credentials c WHERE c.user_id = p_user AND c.status = 'active') <= 1 THEN
    RAISE EXCEPTION 'MFA_LAST_FACTOR' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.webauthn_credentials c SET status = 'revoked', revoked_at = now(), revoked_reason = 'owner' WHERE c.id = p_credential;
  PERFORM public.app_mfa_log(p_user, p_user, p_credential, 'KEY_REVOKED');
END $$;

-- Llave ligada a un dispositivo con firma válida y contador que no sube: posible copia → revocada.
-- Solo la app la llama, y solo después de que la biblioteca haya verificado la firma.
CREATE OR REPLACE FUNCTION public.app_webauthn_mark_suspect(p_user uuid, p_credential uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_mfa_assert_self(p_user);
  UPDATE public.webauthn_credentials c SET status = 'revoked', revoked_at = now(), revoked_reason = 'suspected_clone'
   WHERE c.id = p_credential AND c.user_id = p_user AND c.status = 'active' AND NOT c.backup_eligible;
  PERFORM public.app_mfa_log(p_user, NULL, p_credential, 'KEY_SUSPECTED_CLONE');
END $$;

-- Exenciones demo: solo un aprobador, nunca para sí mismo, máximo 90 días, y solo cuentas solo-demo.
CREATE OR REPLACE FUNCTION public.app_mfa_demo_exemption_grant(p_actor uuid, p_user uuid, p_reason text, p_days integer)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_expires timestamptz;
BEGIN
  PERFORM public.app_mfa_assert_self(p_actor);
  IF NOT EXISTS (SELECT 1 FROM public.mfa_approvers a WHERE a.user_id = p_actor AND a.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'MFA_NOT_APPROVER' USING ERRCODE = '42501';
  END IF;
  -- Hallazgo B (GPT): el aprobador necesita su propia llave anclada activa (además, la aplicación exige haberla
  -- usado en los últimos 10 minutos).
  IF NOT EXISTS (SELECT 1 FROM public.webauthn_credentials c WHERE c.user_id = p_actor AND c.status = 'active' AND c.anchored) THEN
    RAISE EXCEPTION 'MFA_APPROVER_WITHOUT_KEY' USING ERRCODE = '42501';
  END IF;
  IF p_actor = p_user THEN RAISE EXCEPTION 'MFA_SELF_EXEMPTION' USING ERRCODE = '42501'; END IF;
  IF p_days IS NULL OR p_days < 1 OR p_days > 90 THEN RAISE EXCEPTION 'MFA_EXEMPTION_DAYS_INVALID' USING ERRCODE = 'P0001'; END IF;
  IF EXISTS (SELECT 1 FROM public.platform_admins pa WHERE pa.user_id = p_user AND pa.revoked_at IS NULL)
     OR NOT EXISTS (SELECT 1 FROM public.organization_memberships om WHERE om.user_id = p_user AND om.status = 'active' AND om.revoked_at IS NULL)
     OR EXISTS (SELECT 1 FROM public.organization_memberships om JOIN public.organizations o ON o.id = om.organization_id
                WHERE om.user_id = p_user AND om.status = 'active' AND om.revoked_at IS NULL AND NOT o.is_demo) THEN
    RAISE EXCEPTION 'MFA_EXEMPTION_NOT_DEMO_ONLY' USING ERRCODE = '42501';
  END IF;
  v_expires := now() + make_interval(days => p_days);
  INSERT INTO public.mfa_demo_exemptions (user_id, granted_by_user_id, granted_at, reason, expires_at)
  VALUES (p_user, p_actor, now(), p_reason, v_expires)
  ON CONFLICT (user_id) DO UPDATE SET granted_by_user_id = EXCLUDED.granted_by_user_id, granted_at = now(), reason = EXCLUDED.reason,
    expires_at = EXCLUDED.expires_at, revoked_at = NULL, revoked_by_user_id = NULL;
  PERFORM public.app_mfa_log(p_user, p_actor, NULL, 'DEMO_EXEMPTION_GRANTED');
  RETURN v_expires;
END $$;

CREATE OR REPLACE FUNCTION public.app_mfa_demo_exemption_revoke(p_actor uuid, p_user uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_mfa_assert_self(p_actor);
  IF NOT EXISTS (SELECT 1 FROM public.mfa_approvers a WHERE a.user_id = p_actor AND a.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'MFA_NOT_APPROVER' USING ERRCODE = '42501';
  END IF;
  -- Hallazgo B (GPT): el aprobador necesita su propia llave anclada activa (además, la aplicación exige haberla
  -- usado en los últimos 10 minutos).
  IF NOT EXISTS (SELECT 1 FROM public.webauthn_credentials c WHERE c.user_id = p_actor AND c.status = 'active' AND c.anchored) THEN
    RAISE EXCEPTION 'MFA_APPROVER_WITHOUT_KEY' USING ERRCODE = '42501';
  END IF;
  UPDATE public.mfa_demo_exemptions e SET revoked_at = now(), revoked_by_user_id = p_actor WHERE e.user_id = p_user AND e.revoked_at IS NULL;
  -- Revocación efectiva: las sesiones exentas de la cuenta se cierran ya.
  UPDATE public.sessions s SET revoked_at = now() WHERE s.user_id = p_user AND s.demo_exempt AND s.revoked_at IS NULL;
  PERFORM public.app_mfa_log(p_user, p_actor, NULL, 'DEMO_EXEMPTION_REVOKED');
END $$;

-- Una sesión exenta que deja de serlo (exención caducada o revocada, cuenta que ya no es solo-demo) se cierra en la
-- siguiente petición; queda registrado (DM09). Solo para la propia cuenta del contexto.
CREATE OR REPLACE FUNCTION public.app_mfa_demo_session_ended(p_user uuid, p_session uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_mfa_assert_self(p_user);
  UPDATE public.sessions s SET revoked_at = now() WHERE s.id = p_session AND s.user_id = p_user AND s.demo_exempt AND s.revoked_at IS NULL;
  IF FOUND THEN PERFORM public.app_mfa_log(p_user, NULL, NULL, 'DEMO_EXEMPT_SESSION_ENDED'); END IF;
END $$;

-- Una organización demo pasa a real (nunca al revés). Anula el efecto de las exenciones de sus miembros
-- (dejan de ser solo-demo) y revoca sus sesiones exentas.
CREATE OR REPLACE FUNCTION public.app_mfa_org_set_real(p_actor uuid, p_org uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_mfa_assert_self(p_actor);
  IF NOT EXISTS (SELECT 1 FROM public.mfa_approvers a WHERE a.user_id = p_actor AND a.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'MFA_NOT_APPROVER' USING ERRCODE = '42501';
  END IF;
  -- Hallazgo B (GPT): el aprobador necesita su propia llave anclada activa (además, la aplicación exige haberla
  -- usado en los últimos 10 minutos).
  IF NOT EXISTS (SELECT 1 FROM public.webauthn_credentials c WHERE c.user_id = p_actor AND c.status = 'active' AND c.anchored) THEN
    RAISE EXCEPTION 'MFA_APPROVER_WITHOUT_KEY' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('app.mfa_org_set_real', p_org::text, true);
  UPDATE public.organizations o SET is_demo = false WHERE o.id = p_org AND o.is_demo;
  PERFORM set_config('app.mfa_org_set_real', '', true);
  WITH closed AS (
    UPDATE public.sessions s SET revoked_at = now()
     WHERE s.demo_exempt AND s.revoked_at IS NULL
       AND s.user_id IN (SELECT om.user_id FROM public.organization_memberships om WHERE om.organization_id = p_org)
    RETURNING s.user_id)
  INSERT INTO public.mfa_security_events (user_id, actor_user_id, kind)
  SELECT DISTINCT c.user_id, p_actor, 'DEMO_EXEMPT_SESSION_ENDED' FROM closed c;
  PERFORM public.app_mfa_log(NULL, p_actor, NULL, 'ORG_SET_REAL');
END $$;

-- Revocación efectiva de las sesiones demo exentas en cuanto la cuenta deja de ser solo-demo (membresía en una
-- organización real o administración de plataforma). Las sesiones sin segundo factor de una cuenta que pasa a ser
-- privilegiada NO se cierran aquí: la base no sabe si MFA_ENFORCEMENT está activo (con MFA apagado, cerrar la sesión
-- al ascender a alguien rompería el comportamiento actual). Las bloquea la comprobación de cada petición
-- (403 MFA_STEP_UP_REQUIRED con MFA_ENFORCEMENT=on).
CREATE OR REPLACE FUNCTION public.app_mfa_revoke_unverified_sessions()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_user uuid; v_exempt integer;
BEGIN
  IF TG_TABLE_NAME = 'user_roles' THEN
    SELECT om.user_id INTO v_user FROM public.organization_memberships om WHERE om.id = NEW.organization_membership_id;
  ELSE
    v_user := NEW.user_id;
  END IF;
  IF v_user IS NOT NULL THEN
    WITH closed AS (
      UPDATE public.sessions s SET revoked_at = now()
       WHERE s.user_id = v_user AND s.revoked_at IS NULL AND s.demo_exempt
         AND (EXISTS (SELECT 1 FROM public.platform_admins pa WHERE pa.user_id = v_user AND pa.revoked_at IS NULL)
              OR EXISTS (SELECT 1 FROM public.organization_memberships om JOIN public.organizations o ON o.id = om.organization_id
                         WHERE om.user_id = v_user AND om.status = 'active' AND om.revoked_at IS NULL AND NOT o.is_demo))
      RETURNING s.demo_exempt)
    SELECT count(*) INTO v_exempt FROM closed;
    IF v_exempt > 0 THEN PERFORM public.app_mfa_log(v_user, NULL, NULL, 'DEMO_EXEMPT_SESSION_ENDED'); END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS user_roles_mfa_revoke ON public.user_roles;
CREATE TRIGGER user_roles_mfa_revoke AFTER INSERT ON public.user_roles
  FOR EACH ROW EXECUTE FUNCTION public.app_mfa_revoke_unverified_sessions();
DROP TRIGGER IF EXISTS platform_admins_mfa_revoke ON public.platform_admins;
CREATE TRIGGER platform_admins_mfa_revoke AFTER INSERT OR UPDATE OF revoked_at ON public.platform_admins
  FOR EACH ROW WHEN (NEW.revoked_at IS NULL) EXECUTE FUNCTION public.app_mfa_revoke_unverified_sessions();
DROP TRIGGER IF EXISTS memberships_mfa_revoke ON public.organization_memberships;
CREATE TRIGGER memberships_mfa_revoke AFTER INSERT OR UPDATE OF status ON public.organization_memberships
  FOR EACH ROW WHEN (NEW.status = 'active') EXECUTE FUNCTION public.app_mfa_revoke_unverified_sessions();

-- Corrección M1 (auditoría A): cuando una cuenta pasa a ser privilegiada (rol de administración, administración de
-- plataforma o aprobador), sus llaves activas NO ancladas dejan de valer: se revocan con motivo
-- 'privilege_unanchored'. Su siguiente llave queda pendiente de aprobación independiente, como cualquier primera
-- llave privilegiada. Las llaves ancladas (aprobadas o añadidas con una anclada) se conservan.
CREATE OR REPLACE FUNCTION public.app_webauthn_unanchor_on_privilege()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_user uuid; v_n integer; v_anchored boolean;
BEGIN
  IF TG_TABLE_NAME = 'user_roles' THEN
    SELECT om.user_id INTO v_user FROM public.organization_memberships om WHERE om.id = NEW.organization_membership_id;
  ELSE
    v_user := NEW.user_id;
  END IF;
  IF v_user IS NULL OR NOT public.app_mfa_is_privileged(v_user) THEN RETURN NEW; END IF;
  UPDATE public.webauthn_credentials c SET status = 'revoked', revoked_at = now(), revoked_reason = 'privilege_unanchored'
   WHERE c.user_id = v_user AND c.status = 'active' AND NOT c.anchored;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n > 0 THEN PERFORM public.app_mfa_log(v_user, NULL, NULL, 'UNANCHORED_KEYS_REVOKED'); END IF;
  SELECT EXISTS (SELECT 1 FROM public.webauthn_credentials c WHERE c.user_id = v_user AND c.status = 'active' AND c.anchored) INTO v_anchored;
  -- Corrección B-R1 (auditoría B, 16-dic) y V-1 (verificación B v2): al ascender, una sesión verificada antes deja de
  -- contar como verificada si pudo verificarse con una llave no anclada: cuando se acaba de revocar una (v_n > 0) o
  -- cuando la cuenta no tiene ninguna llave anclada activa (p. ej., el atacante revocó él mismo su llave antes del
  -- ascenso). Con MFA_ENFORCEMENT=on, cada petición pide de nuevo el segundo factor (403 MFA_STEP_UP_REQUIRED) con
  -- una llave anclada. No se cierra la sesión, por el mismo motivo que arriba: con MFA apagado no cambia nada.
  IF v_n > 0 OR NOT v_anchored THEN
    UPDATE public.sessions s SET mfa_verified_at = NULL, mfa_verified_method = NULL
     WHERE s.user_id = v_user AND s.revoked_at IS NULL AND s.mfa_verified_at IS NOT NULL;
    -- Los códigos de recuperación emitidos con una llave no anclada también daban el refuerzo (stepUpVerify): fuera,
    -- salvo que la cuenta tenga otro segundo factor (una llave anclada activa o la app TOTP), a la que pertenecen.
    IF NOT v_anchored AND NOT EXISTS (SELECT 1 FROM public.user_mfa u WHERE u.user_id = v_user AND u.enabled_at IS NOT NULL) THEN
      DELETE FROM public.mfa_recovery_codes rc WHERE rc.user_id = v_user;
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS user_roles_mfa_unanchor ON public.user_roles;
-- Corrección B-R1b: también al cambiar el rol o la membresía de una fila existente, y al reactivar una membresía
-- quitando solo su revoked_at.
CREATE TRIGGER user_roles_mfa_unanchor AFTER INSERT OR UPDATE OF role_id, organization_membership_id ON public.user_roles
  FOR EACH ROW EXECUTE FUNCTION public.app_webauthn_unanchor_on_privilege();
DROP TRIGGER IF EXISTS platform_admins_mfa_unanchor ON public.platform_admins;
CREATE TRIGGER platform_admins_mfa_unanchor AFTER INSERT OR UPDATE OF revoked_at ON public.platform_admins
  FOR EACH ROW WHEN (NEW.revoked_at IS NULL) EXECUTE FUNCTION public.app_webauthn_unanchor_on_privilege();
DROP TRIGGER IF EXISTS memberships_mfa_unanchor ON public.organization_memberships;
CREATE TRIGGER memberships_mfa_unanchor AFTER INSERT OR UPDATE OF status, revoked_at ON public.organization_memberships
  FOR EACH ROW WHEN (NEW.status = 'active' AND NEW.revoked_at IS NULL) EXECUTE FUNCTION public.app_webauthn_unanchor_on_privilege();
DROP TRIGGER IF EXISTS mfa_approvers_mfa_unanchor ON public.mfa_approvers;
CREATE TRIGGER mfa_approvers_mfa_unanchor AFTER INSERT OR UPDATE OF revoked_at ON public.mfa_approvers
  FOR EACH ROW WHEN (NEW.revoked_at IS NULL) EXECUTE FUNCTION public.app_webauthn_unanchor_on_privilege();

-- Corrección L11 (auditoría A): los triggers de arriba y la revocación de sesiones demo buscan sesiones abiertas por
-- cuenta; sin este índice cada concesión de rol recorre la tabla sessions entera.
CREATE INDEX IF NOT EXISTS sessions_open_by_user_idx ON public.sessions (user_id) WHERE revoked_at IS NULL;

-- Contadores persistentes: una sentencia, fuera de cualquier transacción larga. Devuelve los fallos de la
-- ventana actual y cuándo fue el último. Las filas caducan a las 24 h; si hay más de 200.000 filas vivas,
-- se borran primero las caducadas.
CREATE OR REPLACE FUNCTION public.app_auth_failure_hit(p_key text, p_window_seconds integer)
RETURNS TABLE (failures integer, last_failure_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF p_key !~ '^[a-z]{2,12}:[0-9a-f]{64}$' THEN RAISE EXCEPTION 'AUTH_COUNTER_KEY_INVALID' USING ERRCODE = 'P0001'; END IF;
  RETURN QUERY
  INSERT INTO public.auth_failure_counters AS a (key_hash, failures, window_start, last_failure_at, expires_at)
  VALUES (p_key, 1, now(), now(), now() + interval '24 hours')
  ON CONFLICT (key_hash) DO UPDATE SET
    failures = CASE WHEN a.window_start < now() - make_interval(secs => p_window_seconds) THEN 1 ELSE a.failures + 1 END,
    window_start = CASE WHEN a.window_start < now() - make_interval(secs => p_window_seconds) THEN now() ELSE a.window_start END,
    last_failure_at = now(), expires_at = now() + interval '24 hours'
  RETURNING a.failures, a.last_failure_at;
END $$;

CREATE OR REPLACE FUNCTION public.app_auth_failure_peek(p_key text, p_window_seconds integer)
RETURNS TABLE (failures integer, last_failure_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT a.failures, a.last_failure_at FROM public.auth_failure_counters a
   WHERE a.key_hash = p_key AND a.window_start >= now() - make_interval(secs => p_window_seconds) AND a.expires_at > now();
$$;

CREATE OR REPLACE FUNCTION public.app_auth_failure_cleanup(p_max_rows integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_deleted integer; v_live bigint;
BEGIN
  -- Corrección L7 (auditoría A): un tope de 0 o negativo vaciaría todos los contadores (y con ellos los límites).
  IF p_max_rows IS NULL OR p_max_rows < 1000 THEN RAISE EXCEPTION 'AUTH_COUNTERS_CAP_TOO_LOW' USING ERRCODE = 'P0001'; END IF;
  DELETE FROM public.auth_failure_counters a WHERE a.expires_at <= now();
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  SELECT count(*) INTO v_live FROM public.auth_failure_counters;
  IF v_live > p_max_rows THEN
    WITH old AS (SELECT a.key_hash FROM public.auth_failure_counters a ORDER BY a.last_failure_at ASC LIMIT (v_live - p_max_rows))
    DELETE FROM public.auth_failure_counters a USING old WHERE a.key_hash = old.key_hash;
    RAISE WARNING 'AUTH_COUNTERS_CAP_REACHED';
  END IF;
  -- Dispositivos reconocidos caducados o retirados hace más de un día: fuera (no crecen sin límite).
  DELETE FROM public.trusted_devices d WHERE d.expires_at < now() OR d.revoked_at < now() - interval '1 day';
  RETURN v_deleted;
END $$;

-- Funciones: nadie salvo app_runtime las ejecuta.
REVOKE ALL ON FUNCTION public.app_mfa_assert_self(uuid), public.app_mfa_is_privileged(uuid), public.app_mfa_log(uuid, uuid, uuid, text),
  public.app_mfa_session_policy(uuid), public.app_webauthn_register(uuid, text, bytea, bigint, text[], uuid, boolean, boolean, text),
  public.app_webauthn_decide(uuid, uuid, boolean, text), public.app_webauthn_pending_approvals(uuid),
  public.app_mfa_bootstrap_vote(uuid, uuid, text), public.app_webauthn_revoke(uuid, uuid), public.app_webauthn_mark_suspect(uuid, uuid),
  public.app_mfa_demo_exemption_grant(uuid, uuid, text, integer), public.app_mfa_demo_exemption_revoke(uuid, uuid),
  public.app_mfa_org_set_real(uuid, uuid), public.app_mfa_demo_session_ended(uuid, uuid), public.app_auth_failure_hit(text, integer), public.app_auth_failure_peek(text, integer),
  public.app_auth_failure_cleanup(integer), public.app_org_is_demo_guard(), public.app_mfa_events_append_only(),
  public.app_mfa_revoke_unverified_sessions(), public.app_webauthn_unanchor_on_privilege() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_mfa_session_policy(uuid), public.app_webauthn_register(uuid, text, bytea, bigint, text[], uuid, boolean, boolean, text),
  public.app_webauthn_decide(uuid, uuid, boolean, text), public.app_webauthn_pending_approvals(uuid),
  public.app_mfa_bootstrap_vote(uuid, uuid, text), public.app_webauthn_revoke(uuid, uuid), public.app_webauthn_mark_suspect(uuid, uuid),
  public.app_mfa_demo_exemption_grant(uuid, uuid, text, integer), public.app_mfa_demo_exemption_revoke(uuid, uuid),
  public.app_mfa_org_set_real(uuid, uuid), public.app_mfa_demo_session_ended(uuid, uuid), public.app_auth_failure_hit(text, integer), public.app_auth_failure_peek(text, integer),
  public.app_auth_failure_cleanup(integer) TO app_runtime;
