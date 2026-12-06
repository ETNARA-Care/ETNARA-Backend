-- 190: ETNARA Perfil Profesional · PR 1 — identidad y autorregistro gratuito del cuidador (5-dic-2026).
-- Alcance aprobado por Rafa el 5-dic-2026. Preparación: el autorregistro queda APAGADO.
--
-- Qué hace:
--   * platform_feature_switches: interruptores de plataforma CAREGIVER_PROFILE_SIGNUP y SHIFT_BOARD, ambos apagados.
--     app_runtime no puede leer ni escribir la tabla; solo consulta app_platform_feature_enabled(code). Encender es un
--     paso de operación con autorización expresa (como platform_modalities en la 160, que no se toca).
--   * caregiver_legal_document_versions: versiones vigentes de términos, privacidad y consentimiento comercial. El
--     servidor (la base) valida la versión aceptada; el autorregistro no admite solicitudes mientras los términos y la
--     privacidad vigentes no tengan aprobación legal registrada. Se siembran borradores SIN aprobación legal.
--   * caregiver_signup_requests: solicitudes de alta con token de un solo uso (solo el hash), vencimiento de 24 h,
--     origen como HMAC (nunca la dirección de red). Sin permisos para app_runtime: solo mediante funciones.
--   * app_caregiver_signup_request / app_caregiver_signup_complete: única vía de alta. Crean SOLO una fila en users y
--     una en workers (más el perfil profesional y sus preferencias). Nunca organizaciones, membresías ni roles.
--   * worker_professional_profiles, worker_experience_entries (autodeclarada), caregiver_preferences y
--     caregiver_availability_slots: RLS forzada, solo el dueño. Ninguna política para organizaciones ni para Central.
--   * Límites (20 experiencias, 14 franjas, 10 municipios preferidos) seguros ante solicitudes simultáneas: los
--     municipios son una sola columna con CHECK; experiencias y franjas pasan por un disparador que bloquea la fila
--     del perfil (FOR UPDATE) antes de contar, de modo que las inserciones del mismo cuidador se serializan.
--
-- Qué NO hace:
--   * No cambia esquema, políticas ni permisos de ninguna tabla existente. users y workers solo reciben INSERT desde
--     app_caregiver_signup_complete (SECURITY DEFINER).
--   * No toca SmartMatch, Hogares, Independientes, invitaciones, credenciales ni autenticación.
--   * No da acceso a metadatos de credenciales (decisión legal pendiente para el PR 3).
--   * Apagar CAREGIVER_PROFILE_SIGNUP impide nuevas altas, pero no impide que las cuentas ya creadas usen su perfil.
-- Idempotente. Reversión: ops/190_caregiver_professional_profile_identity.rollback.sql (se niega con cuentas creadas
-- por autorregistro salvo confirmación expresa).

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    RAISE EXCEPTION 'app_runtime role missing: refusing to apply 190 without the restricted runtime role';
  END IF;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 1) Validadores puros (sin datos de nadie).
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_pr_municipality_valid(p_value text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
  SELECT p_value IS NOT NULL AND p_value = ANY (ARRAY[
    'Adjuntas','Aguada','Aguadilla','Aguas Buenas','Aibonito','Añasco','Arecibo','Arroyo','Barceloneta','Barranquitas',
    'Bayamón','Cabo Rojo','Caguas','Camuy','Canóvanas','Carolina','Cataño','Cayey','Ceiba','Ciales','Cidra','Coamo',
    'Comerío','Corozal','Culebra','Dorado','Fajardo','Florida','Guánica','Guayama','Guayanilla','Guaynabo','Gurabo',
    'Hatillo','Hormigueros','Humacao','Isabela','Jayuya','Juana Díaz','Juncos','Lajas','Lares','Las Marías',
    'Las Piedras','Loíza','Luquillo','Manatí','Maricao','Maunabo','Mayagüez','Moca','Morovis','Naguabo','Naranjito',
    'Orocovis','Patillas','Peñuelas','Ponce','Quebradillas','Rincón','Río Grande','Sabana Grande','Salinas',
    'San Germán','San Juan','San Lorenzo','San Sebastián','Santa Isabel','Toa Alta','Toa Baja','Trujillo Alto','Utuado',
    'Vega Alta','Vega Baja','Vieques','Villalba','Yabucoa','Yauco'
  ]::text[])
$$;
REVOKE ALL ON FUNCTION public.app_pr_municipality_valid(text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.app_pr_municipalities_valid(p_values text[])
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
  SELECT p_values IS NOT NULL
     AND cardinality(p_values) <= 10
     AND NOT EXISTS (SELECT 1 FROM unnest(p_values) AS v(x) WHERE NOT public.app_pr_municipality_valid(v.x))
     AND cardinality(p_values) = (SELECT count(DISTINCT v.x) FROM unnest(p_values) AS v(x))
$$;
REVOKE ALL ON FUNCTION public.app_pr_municipalities_valid(text[]) FROM PUBLIC;
-- Funciones puras (no leen ninguna tabla): las restricciones CHECK de las tablas nuevas las evalúan con los permisos de
-- quien escribe, así que app_runtime necesita poder ejecutarlas.
GRANT EXECUTE ON FUNCTION public.app_pr_municipality_valid(text) TO app_runtime;
GRANT EXECUTE ON FUNCTION public.app_pr_municipalities_valid(text[]) TO app_runtime;

-- ---------------------------------------------------------------------------------------------
-- 2) Interruptores de plataforma.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform_feature_switches (
  code        text PRIMARY KEY CHECK (code IN ('CAREGIVER_PROFILE_SIGNUP', 'SHIFT_BOARD')),
  enabled     boolean NOT NULL DEFAULT false,
  note        text NULL CHECK (note IS NULL OR char_length(note) <= 500),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO platform_feature_switches (code, enabled, note) VALUES
  ('CAREGIVER_PROFILE_SIGNUP', false, '190: autorregistro gratuito de cuidadores. Apagado hasta revisión legal y de seguridad.'),
  ('SHIFT_BOARD', false, '190: tablón de oportunidades (segunda fase, sin construir). Apagado.')
ON CONFLICT (code) DO NOTHING;
ALTER TABLE platform_feature_switches ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_feature_switches FORCE ROW LEVEL SECURITY;
REVOKE ALL ON platform_feature_switches FROM PUBLIC;
REVOKE ALL ON platform_feature_switches FROM app_runtime;

CREATE OR REPLACE FUNCTION public.app_platform_feature_enabled(p_code text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT COALESCE((SELECT s.enabled FROM public.platform_feature_switches AS s WHERE s.code = p_code), false)
$$;
REVOKE ALL ON FUNCTION public.app_platform_feature_enabled(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_platform_feature_enabled(text) TO app_runtime;

-- ---------------------------------------------------------------------------------------------
-- 3) Versiones de los documentos legales (validación en el servidor).
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS caregiver_legal_document_versions (
  document_kind   text NOT NULL CHECK (document_kind IN ('TERMS', 'PRIVACY', 'MARKETING')),
  version         text NOT NULL CHECK (version ~ '^[A-Za-z0-9._-]{1,40}$'),
  is_current      boolean NOT NULL DEFAULT false,
  legal_approved  boolean NOT NULL DEFAULT false,
  approved_by     text NULL CHECK (approved_by IS NULL OR char_length(approved_by) BETWEEN 2 AND 120),
  approved_at     timestamptz NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_kind, version),
  CONSTRAINT caregiver_legal_approval_complete CHECK (NOT legal_approved OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS caregiver_legal_one_current_per_kind
  ON caregiver_legal_document_versions (document_kind) WHERE is_current;
INSERT INTO caregiver_legal_document_versions (document_kind, version, is_current, legal_approved) VALUES
  ('TERMS', '2026-12-borrador', true, false),
  ('PRIVACY', '2026-12-borrador', true, false),
  ('MARKETING', '2026-12-borrador', true, false)
ON CONFLICT (document_kind, version) DO NOTHING;
ALTER TABLE caregiver_legal_document_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE caregiver_legal_document_versions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON caregiver_legal_document_versions FROM PUBLIC;
REVOKE ALL ON caregiver_legal_document_versions FROM app_runtime;

-- Versión vigente de un documento, solo si tiene aprobación legal registrada (NULL si no).
CREATE OR REPLACE FUNCTION public.app_caregiver_approved_legal_version(p_kind text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT v.version FROM public.caregiver_legal_document_versions AS v
  WHERE v.document_kind = p_kind AND v.is_current AND v.legal_approved
$$;
REVOKE ALL ON FUNCTION public.app_caregiver_approved_legal_version(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_caregiver_approved_legal_version(text) TO app_runtime;

-- ---------------------------------------------------------------------------------------------
-- 4) Solicitudes de alta (sin permisos de tabla para app_runtime).
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS caregiver_signup_requests (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          text NOT NULL CHECK (email = lower(btrim(email)) AND char_length(email) BETWEEN 3 AND 254 AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  kind           text NOT NULL CHECK (kind IN ('NEW_ACCOUNT', 'EXISTING_ACCOUNT')),
  token_hash     text NULL UNIQUE CHECK (token_hash IS NULL OR token_hash ~ '^[0-9a-f]{64}$'),
  origin_hmac    text NULL CHECK (origin_hmac IS NULL OR origin_hmac ~ '^[0-9a-f]{64}$'),
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NULL,
  used_at        timestamptz NULL,
  superseded_at  timestamptz NULL,
  user_id        uuid NULL REFERENCES users(id),
  CONSTRAINT caregiver_signup_token_matches_kind CHECK (
    (kind = 'NEW_ACCOUNT' AND token_hash IS NOT NULL AND expires_at IS NOT NULL)
    OR (kind = 'EXISTING_ACCOUNT' AND token_hash IS NULL AND expires_at IS NULL AND used_at IS NULL AND user_id IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_caregiver_signup_email_time ON caregiver_signup_requests (email, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_caregiver_signup_origin_time ON caregiver_signup_requests (origin_hmac, created_at DESC) WHERE origin_hmac IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_caregiver_signup_time ON caregiver_signup_requests (created_at DESC);
ALTER TABLE caregiver_signup_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE caregiver_signup_requests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON caregiver_signup_requests FROM PUBLIC;
REVOKE ALL ON caregiver_signup_requests FROM app_runtime;

-- ---------------------------------------------------------------------------------------------
-- 5) Perfil profesional, experiencia autodeclarada, preferencias y disponibilidad (solo el dueño).
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS worker_professional_profiles (
  worker_id               uuid PRIMARY KEY REFERENCES workers(id),
  origin                  text NOT NULL CHECK (origin IN ('SELF_SIGNUP')),
  residence_municipality  text NOT NULL CHECK (public.app_pr_municipality_valid(residence_municipality)),
  headline_role           text NULL CHECK (headline_role IS NULL OR headline_role IN
                            ('Cuidador/a', 'Acompañante', 'Asistente de cuidado personal', 'Cuidado nocturno', 'Relevo (respiro familiar)')),
  experience_band         text NULL CHECK (experience_band IS NULL OR experience_band IN ('MENOS_DE_1', '1_A_3', '3_A_5', '5_A_10', 'MAS_DE_10')),
  languages               text[] NOT NULL DEFAULT '{}'::text[]
                            CHECK (cardinality(languages) <= 5 AND languages <@ ARRAY['es', 'en', 'fr', 'ht', 'pt']::text[]),
  bio                     text NULL CHECK (bio IS NULL OR char_length(bio) BETWEEN 1 AND 280),
  terms_version           text NOT NULL,
  terms_accepted_at       timestamptz NOT NULL,
  privacy_version         text NOT NULL,
  privacy_accepted_at     timestamptz NOT NULL,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE worker_professional_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE worker_professional_profiles FORCE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS worker_experience_entries (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id      uuid NOT NULL REFERENCES workers(id),
  setting_type   text NOT NULL CHECK (setting_type IN ('HOGAR_ENVEJECIENTES', 'AGENCIA', 'FAMILIA_PRIVADA', 'HOSPITAL', 'OTRO')),
  role_label     text NOT NULL CHECK (char_length(btrim(role_label)) BETWEEN 1 AND 60),
  place_name     text NULL CHECK (place_name IS NULL OR char_length(btrim(place_name)) BETWEEN 1 AND 80),
  start_year     smallint NOT NULL CHECK (start_year BETWEEN 1960 AND 2100),
  end_year       smallint NULL CHECK (end_year IS NULL OR end_year BETWEEN 1960 AND 2100),
  self_declared  boolean NOT NULL DEFAULT true CHECK (self_declared),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT worker_experience_years_ordered CHECK (end_year IS NULL OR end_year >= start_year)
);
CREATE INDEX IF NOT EXISTS idx_worker_experience_worker ON worker_experience_entries (worker_id);
ALTER TABLE worker_experience_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE worker_experience_entries FORCE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS caregiver_preferences (
  worker_id                  uuid PRIMARY KEY REFERENCES workers(id),
  preferred_municipalities   text[] NOT NULL DEFAULT '{}'::text[] CHECK (public.app_pr_municipalities_valid(preferred_municipalities)),
  opportunity_alerts         boolean NOT NULL DEFAULT false,
  marketing_opt_in           boolean NOT NULL DEFAULT false,
  marketing_consent_version  text NULL,
  marketing_consent_at       timestamptz NULL,
  marketing_withdrawn_at     timestamptz NULL,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT caregiver_marketing_consent_complete CHECK (NOT marketing_opt_in OR (marketing_consent_version IS NOT NULL AND marketing_consent_at IS NOT NULL))
);
ALTER TABLE caregiver_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE caregiver_preferences FORCE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS caregiver_availability_slots (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id   uuid NOT NULL REFERENCES workers(id),
  weekday     smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_time  time NOT NULL,
  end_time    time NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT caregiver_availability_not_empty CHECK (start_time <> end_time),
  CONSTRAINT caregiver_availability_unique_start UNIQUE (worker_id, weekday, start_time)
);
ALTER TABLE caregiver_availability_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE caregiver_availability_slots FORCE ROW LEVEL SECURITY;

-- Perfil de cuidador de la persona autenticada (sin organización). NULL si no tiene.
CREATE OR REPLACE FUNCTION public.app_profile_owner_worker_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT w.id FROM public.workers AS w
  WHERE w.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
$$;
REVOKE ALL ON FUNCTION public.app_profile_owner_worker_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_owner_worker_id() TO app_runtime;

DROP POLICY IF EXISTS worker_professional_profiles_owner ON worker_professional_profiles;
CREATE POLICY worker_professional_profiles_owner ON worker_professional_profiles FOR ALL TO app_runtime
  USING (worker_id = public.app_profile_owner_worker_id())
  WITH CHECK (worker_id = public.app_profile_owner_worker_id());
DROP POLICY IF EXISTS worker_experience_entries_owner ON worker_experience_entries;
CREATE POLICY worker_experience_entries_owner ON worker_experience_entries FOR ALL TO app_runtime
  USING (worker_id = public.app_profile_owner_worker_id())
  WITH CHECK (worker_id = public.app_profile_owner_worker_id());
DROP POLICY IF EXISTS caregiver_preferences_owner ON caregiver_preferences;
CREATE POLICY caregiver_preferences_owner ON caregiver_preferences FOR ALL TO app_runtime
  USING (worker_id = public.app_profile_owner_worker_id())
  WITH CHECK (worker_id = public.app_profile_owner_worker_id());
DROP POLICY IF EXISTS caregiver_availability_slots_owner ON caregiver_availability_slots;
CREATE POLICY caregiver_availability_slots_owner ON caregiver_availability_slots FOR ALL TO app_runtime
  USING (worker_id = public.app_profile_owner_worker_id())
  WITH CHECK (worker_id = public.app_profile_owner_worker_id());

-- Permisos exactos: el perfil y las preferencias nacen solo en el alta (sin INSERT ni DELETE para app_runtime) y solo
-- se editan las columnas propias del cuidador; worker_id, origen y aceptaciones legales no se pueden cambiar.
REVOKE ALL ON worker_professional_profiles, worker_experience_entries, caregiver_preferences, caregiver_availability_slots FROM PUBLIC;
REVOKE ALL ON worker_professional_profiles, worker_experience_entries, caregiver_preferences, caregiver_availability_slots FROM app_runtime;
GRANT SELECT ON worker_professional_profiles TO app_runtime;
GRANT UPDATE (residence_municipality, headline_role, experience_band, languages, bio, updated_at) ON worker_professional_profiles TO app_runtime;
GRANT SELECT, DELETE ON worker_experience_entries TO app_runtime;
GRANT INSERT (worker_id, setting_type, role_label, place_name, start_year, end_year) ON worker_experience_entries TO app_runtime;
GRANT UPDATE (setting_type, role_label, place_name, start_year, end_year, updated_at) ON worker_experience_entries TO app_runtime;
GRANT SELECT ON caregiver_preferences TO app_runtime;
GRANT UPDATE (preferred_municipalities, opportunity_alerts, marketing_opt_in, marketing_consent_version, updated_at) ON caregiver_preferences TO app_runtime;
GRANT SELECT, DELETE ON caregiver_availability_slots TO app_runtime;
GRANT INSERT (worker_id, weekday, start_time, end_time) ON caregiver_availability_slots TO app_runtime;

-- Límites seguros ante solicitudes simultáneas: bloquear la fila del perfil del cuidador antes de contar.
CREATE OR REPLACE FUNCTION public.app_caregiver_profile_child_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_owner uuid := public.app_profile_owner_worker_id();
  v_limit integer;
  v_count integer;
BEGIN
  -- Mismo rechazo que la RLS si la fila no es del cuidador autenticado: nunca contar ni bloquear filas ajenas.
  IF v_owner IS NULL OR NEW.worker_id IS DISTINCT FROM v_owner THEN
    RAISE EXCEPTION 'new row violates row-level security policy for table "%"', TG_TABLE_NAME USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.worker_professional_profiles AS p WHERE p.worker_id = NEW.worker_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROFESSIONAL_PROFILE_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  IF TG_TABLE_NAME = 'worker_experience_entries' THEN
    v_limit := 20;
    SELECT count(*) INTO v_count FROM public.worker_experience_entries AS e WHERE e.worker_id = NEW.worker_id;
  ELSIF TG_TABLE_NAME = 'caregiver_availability_slots' THEN
    v_limit := 14;
    SELECT count(*) INTO v_count FROM public.caregiver_availability_slots AS s WHERE s.worker_id = NEW.worker_id;
  ELSE
    RAISE EXCEPTION 'UNEXPECTED_TABLE' USING ERRCODE = 'P0001';
  END IF;
  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'PROFILE_LIMIT_REACHED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.app_caregiver_profile_child_limit() FROM PUBLIC;
DROP TRIGGER IF EXISTS worker_experience_entries_limit ON worker_experience_entries;
CREATE TRIGGER worker_experience_entries_limit BEFORE INSERT ON worker_experience_entries
  FOR EACH ROW EXECUTE FUNCTION public.app_caregiver_profile_child_limit();
DROP TRIGGER IF EXISTS caregiver_availability_slots_limit ON caregiver_availability_slots;
CREATE TRIGGER caregiver_availability_slots_limit BEFORE INSERT ON caregiver_availability_slots
  FOR EACH ROW EXECUTE FUNCTION public.app_caregiver_profile_child_limit();

-- Consentimiento comercial: solo con la versión vigente aprobada; la base pone las fechas.
CREATE OR REPLACE FUNCTION public.app_caregiver_marketing_consent_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.marketing_opt_in AND NOT OLD.marketing_opt_in THEN
    IF NEW.marketing_consent_version IS NULL
       OR NEW.marketing_consent_version IS DISTINCT FROM public.app_caregiver_approved_legal_version('MARKETING') THEN
      RAISE EXCEPTION 'LEGAL_VERSION_MISMATCH' USING ERRCODE = 'P0001';
    END IF;
    NEW.marketing_consent_at := now();
    NEW.marketing_withdrawn_at := NULL;
  ELSIF NOT NEW.marketing_opt_in AND OLD.marketing_opt_in THEN
    NEW.marketing_withdrawn_at := now();
    NEW.marketing_consent_version := OLD.marketing_consent_version;
    NEW.marketing_consent_at := OLD.marketing_consent_at;
  ELSE
    -- Sin cambio de decisión: la versión y la fecha aceptadas no se reescriben.
    NEW.marketing_consent_version := OLD.marketing_consent_version;
    NEW.marketing_consent_at := OLD.marketing_consent_at;
    NEW.marketing_withdrawn_at := OLD.marketing_withdrawn_at;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.app_caregiver_marketing_consent_guard() FROM PUBLIC;
DROP TRIGGER IF EXISTS caregiver_preferences_marketing_consent ON caregiver_preferences;
CREATE TRIGGER caregiver_preferences_marketing_consent BEFORE UPDATE ON caregiver_preferences
  FOR EACH ROW EXECUTE FUNCTION public.app_caregiver_marketing_consent_guard();

-- ---------------------------------------------------------------------------------------------
-- 6) Alta: solicitud y completado (única vía; nunca crea organizaciones, membresías ni roles).
-- ---------------------------------------------------------------------------------------------
-- Devuelve al backend (nunca al cliente): DISABLED | THROTTLED | EXISTING | NEW.
CREATE OR REPLACE FUNCTION public.app_caregiver_signup_request(p_email text, p_token_hash text, p_origin_hmac text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_email text := lower(btrim(coalesce(p_email, '')));
BEGIN
  IF NOT public.app_platform_feature_enabled('CAREGIVER_PROFILE_SIGNUP')
     OR public.app_caregiver_approved_legal_version('TERMS') IS NULL
     OR public.app_caregiver_approved_legal_version('PRIVACY') IS NULL THEN
    RETURN 'DISABLED';
  END IF;
  IF char_length(v_email) NOT BETWEEN 3 AND 254 OR v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
     OR p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$'
     OR (p_origin_hmac IS NOT NULL AND p_origin_hmac !~ '^[0-9a-f]{64}$') THEN
    RAISE EXCEPTION 'INVALID_SIGNUP_REQUEST' USING ERRCODE = '22023';
  END IF;
  -- Serializa por correo y respeta un tope global por hora (ola de bots).
  PERFORM pg_advisory_xact_lock(hashtextextended('caregiver_signup:' || v_email, 190));
  IF (SELECT count(*) FROM public.caregiver_signup_requests WHERE created_at > now() - interval '1 hour') >= 300
     OR (SELECT count(*) FROM public.caregiver_signup_requests WHERE email = v_email AND created_at > now() - interval '1 hour') >= 3
     OR (p_origin_hmac IS NOT NULL
         AND (SELECT count(*) FROM public.caregiver_signup_requests WHERE origin_hmac = p_origin_hmac AND created_at > now() - interval '1 hour') >= 10) THEN
    RETURN 'THROTTLED';
  END IF;
  IF EXISTS (SELECT 1 FROM public.users AS u WHERE lower(u.email) = v_email) THEN
    INSERT INTO public.caregiver_signup_requests (email, kind, origin_hmac) VALUES (v_email, 'EXISTING_ACCOUNT', p_origin_hmac);
    RETURN 'EXISTING';
  END IF;
  UPDATE public.caregiver_signup_requests SET superseded_at = now()
  WHERE email = v_email AND kind = 'NEW_ACCOUNT' AND used_at IS NULL AND superseded_at IS NULL;
  INSERT INTO public.caregiver_signup_requests (email, kind, token_hash, origin_hmac, expires_at)
  VALUES (v_email, 'NEW_ACCOUNT', p_token_hash, p_origin_hmac, now() + interval '24 hours');
  RETURN 'NEW';
END;
$$;
REVOKE ALL ON FUNCTION public.app_caregiver_signup_request(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_caregiver_signup_request(text, text, text) TO app_runtime;

-- Crea la cuenta: una fila en users, una en workers, el perfil profesional y las preferencias. Devuelve el usuario.
CREATE OR REPLACE FUNCTION public.app_caregiver_signup_complete(
  p_token_hash text, p_password_hash text, p_display_name text, p_municipality text,
  p_terms_version text, p_privacy_version text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_req public.caregiver_signup_requests%ROWTYPE;
  v_user_id uuid;
  v_worker_id uuid;
  v_name text := btrim(coalesce(p_display_name, ''));
BEGIN
  IF NOT public.app_platform_feature_enabled('CAREGIVER_PROFILE_SIGNUP') THEN
    RAISE EXCEPTION 'SIGNUP_DISABLED' USING ERRCODE = 'P0001';
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'INVALID_SIGNUP_TOKEN' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_req FROM public.caregiver_signup_requests AS r
  WHERE r.token_hash = p_token_hash AND r.kind = 'NEW_ACCOUNT'
    AND r.used_at IS NULL AND r.superseded_at IS NULL AND r.expires_at > now()
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVALID_SIGNUP_TOKEN' USING ERRCODE = 'P0001';
  END IF;
  IF p_terms_version IS NULL OR p_terms_version IS DISTINCT FROM public.app_caregiver_approved_legal_version('TERMS')
     OR p_privacy_version IS NULL OR p_privacy_version IS DISTINCT FROM public.app_caregiver_approved_legal_version('PRIVACY') THEN
    RAISE EXCEPTION 'LEGAL_VERSION_MISMATCH' USING ERRCODE = 'P0001';
  END IF;
  IF p_password_hash IS NULL OR length(p_password_hash) < 20
     OR char_length(v_name) NOT BETWEEN 2 AND 80
     OR NOT public.app_pr_municipality_valid(p_municipality) THEN
    RAISE EXCEPTION 'INVALID_SIGNUP_DATA' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.users AS u WHERE lower(u.email) = v_req.email) THEN
    RAISE EXCEPTION 'ACCOUNT_EXISTS' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.users (email, password_hash, status)
  VALUES (v_req.email, p_password_hash, 'active')
  RETURNING id INTO v_user_id;
  INSERT INTO public.workers (user_id, display_name)
  VALUES (v_user_id, v_name)
  RETURNING id INTO v_worker_id;
  INSERT INTO public.worker_professional_profiles
    (worker_id, origin, residence_municipality, terms_version, terms_accepted_at, privacy_version, privacy_accepted_at)
  VALUES (v_worker_id, 'SELF_SIGNUP', p_municipality, p_terms_version, now(), p_privacy_version, now());
  INSERT INTO public.caregiver_preferences (worker_id) VALUES (v_worker_id);
  UPDATE public.caregiver_signup_requests SET used_at = now(), user_id = v_user_id WHERE id = v_req.id;
  RETURN v_user_id;
EXCEPTION
  WHEN unique_violation THEN
    -- Carrera con otra alta del mismo correo: nunca una segunda cuenta.
    RAISE EXCEPTION 'ACCOUNT_EXISTS' USING ERRCODE = 'P0001';
END;
$$;
REVOKE ALL ON FUNCTION public.app_caregiver_signup_complete(text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_caregiver_signup_complete(text, text, text, text, text, text) TO app_runtime;

-- ---------------------------------------------------------------------------------------------
-- 7) Comprobación final: permisos exactos (falla cerrada).
-- ---------------------------------------------------------------------------------------------
DO $$
BEGIN
  IF has_table_privilege('app_runtime', 'public.caregiver_signup_requests', 'SELECT')
     OR has_table_privilege('app_runtime', 'public.platform_feature_switches', 'SELECT')
     OR has_table_privilege('app_runtime', 'public.caregiver_legal_document_versions', 'SELECT')
     OR has_table_privilege('app_runtime', 'public.worker_professional_profiles', 'INSERT')
     OR has_table_privilege('app_runtime', 'public.worker_professional_profiles', 'DELETE')
     OR has_table_privilege('app_runtime', 'public.caregiver_preferences', 'INSERT')
     OR has_column_privilege('app_runtime', 'public.worker_professional_profiles', 'worker_id', 'UPDATE')
     OR has_column_privilege('app_runtime', 'public.worker_professional_profiles', 'terms_version', 'UPDATE')
     OR has_column_privilege('app_runtime', 'public.worker_experience_entries', 'worker_id', 'UPDATE')
     OR has_column_privilege('app_runtime', 'public.worker_experience_entries', 'self_declared', 'INSERT')
     OR has_function_privilege('public', 'public.app_caregiver_signup_complete(text, text, text, text, text, text)', 'EXECUTE') THEN
    RAISE EXCEPTION '190: unexpected runtime privilege';
  END IF;
END $$;
