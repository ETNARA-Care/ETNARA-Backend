-- 191: ETNARA Perfil Profesional · PR 2 — cartera de credenciales del cuidador (6-dic-2026).
-- Plan aprobado por Rafa el 6-dic-2026. Preparación: la cartera queda APAGADA (CAREGIVER_WALLET = false).
--
-- Principio: la cartera es del cuidador, no de las agencias. Por eso vive en TABLAS PROPIAS, separadas del sistema de
-- credenciales de las organizaciones (credentials, documents, document_versions, stored_files). Ninguna política,
-- función ni ruta existente lee estas tablas, de modo que ninguna agencia, familia ni ETNARA Plataforma puede llegar
-- a un documento de la cartera, esté o no el interruptor encendido, trabaje o no el cuidador con esa agencia.
-- Compartir con una organización (consentimiento y revocación) es el PR 3; aquí no existe ninguna vía para hacerlo.
--
-- Qué hace:
--   * credential_types: columnas de control de la cartera (wallet_enabled, wallet_sensitivity,
--     wallet_requires_expiry). LEY_300 y BACKGROUND_CHECK quedan «restricted», con vencimiento obligatorio y
--     APAGADOS en la cartera hasta la aprobación legal. INTERNAL_TRAINING apagado (lo emite la plataforma).
--   * platform_feature_switches: nuevo interruptor CAREGIVER_WALLET, apagado.
--   * caregiver_wallet_credentials / caregiver_wallet_files: credenciales y archivos del cuidador. RLS forzada, solo
--     el dueño (app_profile_owner_worker_id, 190). app_runtime solo puede LEER (y nunca la clave del archivo en el
--     almacenamiento); toda escritura pasa por funciones SECURITY DEFINER que comprueban al dueño, el interruptor,
--     el catálogo y los cupos (30 credenciales, 100 MB, 20 subidas en 24 h) con un candado por cuidador.
--   * Versiones: se guardan la vigente y 2 anteriores; las más viejas pasan a la cola de borrado, salvo retención.
--   * caregiver_wallet_events: auditoría propia, sin llaves foráneas (se conserva aunque se borren datos).
--   * caregiver_credential_alerts: avisos de vencimiento al cuidador (60, 30, 7 días y vencida), una sola vez.
--   * caregiver_wallet_deletion_queue: claves pendientes de borrar en el almacenamiento (sin permisos de lectura).
--   * caregiver_account_closures: cierre de cuenta con 30 días de gracia; al vencer se borran los datos propios del
--     cuidador y se anonimiza el acceso. Los registros de organizaciones y la auditoría se conservan.
--   * Funciones de mantenimiento para la tarea periódica del backend.
-- No se modifica ninguna política, función ni tabla existente salvo las dos columnas/filas de catálogo indicadas.

-- ---------------------------------------------------------------------------------------------
-- 1) Catálogo e interruptor
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.credential_types ADD COLUMN IF NOT EXISTS wallet_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE public.credential_types ADD COLUMN IF NOT EXISTS wallet_sensitivity text NOT NULL DEFAULT 'standard';
ALTER TABLE public.credential_types ADD COLUMN IF NOT EXISTS wallet_requires_expiry boolean NOT NULL DEFAULT false;
ALTER TABLE public.credential_types DROP CONSTRAINT IF EXISTS credential_types_wallet_sensitivity_check;
ALTER TABLE public.credential_types ADD CONSTRAINT credential_types_wallet_sensitivity_check
  CHECK (wallet_sensitivity IN ('standard', 'restricted'));
UPDATE public.credential_types
   SET wallet_sensitivity = 'restricted', wallet_requires_expiry = true, wallet_enabled = false
 WHERE code IN ('LEY_300', 'BACKGROUND_CHECK');
UPDATE public.credential_types SET wallet_enabled = false WHERE code = 'INTERNAL_TRAINING';

ALTER TABLE public.platform_feature_switches DROP CONSTRAINT IF EXISTS platform_feature_switches_code_check;
ALTER TABLE public.platform_feature_switches ADD CONSTRAINT platform_feature_switches_code_check
  CHECK (code IN ('CAREGIVER_PROFILE_SIGNUP', 'SHIFT_BOARD', 'CAREGIVER_WALLET'));
-- Fecha fija (aprobación del plan) para que aplicar, revertir y volver a aplicar dé exactamente la misma fila.
INSERT INTO public.platform_feature_switches (code, enabled, note, updated_at) VALUES
  ('CAREGIVER_WALLET', false, '191: cartera de credenciales del cuidador. Apagada hasta el PR 3 (consentimiento y revocación) y la aprobación correspondiente.',
   TIMESTAMPTZ '2026-12-06 00:00:00-04')
ON CONFLICT (code) DO NOTHING;

-- Fecha de hoy en Puerto Rico (vencimientos y avisos).
CREATE OR REPLACE FUNCTION public.app_wallet_today()
RETURNS date LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$ SELECT (now() AT TIME ZONE 'America/Puerto_Rico')::date $$;
REVOKE ALL ON FUNCTION public.app_wallet_today() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 2) Tablas
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.caregiver_wallet_credentials (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id           uuid NOT NULL REFERENCES public.workers(id),
  credential_type_id  uuid NOT NULL REFERENCES public.credential_types(id),
  issuing_entity_name text NULL CHECK (issuing_entity_name IS NULL OR char_length(issuing_entity_name) BETWEEN 1 AND 160),
  issued_at           date NULL CHECK (issued_at IS NULL OR issued_at BETWEEN DATE '1950-01-01' AND DATE '2100-12-31'),
  expires_at          date NULL CHECK (expires_at IS NULL OR expires_at BETWEEN DATE '1950-01-01' AND DATE '2100-12-31'),
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT caregiver_wallet_credentials_dates_check CHECK (expires_at IS NULL OR issued_at IS NULL OR expires_at >= issued_at),
  CONSTRAINT caregiver_wallet_credentials_owner_key UNIQUE (id, worker_id)
);
CREATE INDEX IF NOT EXISTS caregiver_wallet_credentials_worker_idx ON public.caregiver_wallet_credentials (worker_id);
CREATE INDEX IF NOT EXISTS caregiver_wallet_credentials_expiry_idx ON public.caregiver_wallet_credentials (expires_at) WHERE expires_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.caregiver_wallet_files (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  credential_id        uuid NOT NULL,
  worker_id            uuid NOT NULL,
  version              integer NOT NULL CHECK (version >= 1),
  storage_key          text NOT NULL UNIQUE
                       CHECK (storage_key ~ '^wallet/[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}$'),
  content_type         text NOT NULL CHECK (content_type IN ('application/pdf', 'image/jpeg')),
  original_filename    text NOT NULL CHECK (char_length(original_filename) BETWEEN 1 AND 180),
  size_bytes           bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  sha256               text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active')),
  retention_hold_until date NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  activated_at         timestamptz NULL,
  CONSTRAINT caregiver_wallet_files_owner_fk FOREIGN KEY (credential_id, worker_id)
    REFERENCES public.caregiver_wallet_credentials (id, worker_id),
  CONSTRAINT caregiver_wallet_files_version_key UNIQUE (credential_id, version)
);
CREATE INDEX IF NOT EXISTS caregiver_wallet_files_worker_idx ON public.caregiver_wallet_files (worker_id, status);

-- Auditoría: sin llaves foráneas a propósito (sobrevive al borrado de datos y al cierre de cuenta, como la 162).
CREATE TABLE IF NOT EXISTS public.caregiver_wallet_events (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  worker_id     uuid NOT NULL,
  actor_user_id uuid NULL,
  event         text NOT NULL CHECK (event IN (
                  'CREDENTIAL_CREATED', 'CREDENTIAL_UPDATED', 'CREDENTIAL_DELETED', 'CREDENTIAL_EXPIRED',
                  'UPLOAD_STARTED', 'DOCUMENT_UPLOADED', 'UPLOAD_ABORTED', 'DOCUMENT_DOWNLOADED', 'DOCUMENT_DELETED',
                  'VERSION_PRUNED', 'ALERT_CREATED', 'CLOSURE_REQUESTED', 'CLOSURE_CANCELLED', 'CLOSURE_COMPLETED')),
  credential_id uuid NULL,
  file_id       uuid NULL,
  detail        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS caregiver_wallet_events_worker_idx ON public.caregiver_wallet_events (worker_id, event, created_at);

CREATE TABLE IF NOT EXISTS public.caregiver_credential_alerts (
  credential_id    uuid NOT NULL REFERENCES public.caregiver_wallet_credentials(id) ON DELETE CASCADE,
  threshold        text NOT NULL CHECK (threshold IN ('60', '30', '7', 'EXPIRED')),
  worker_id        uuid NOT NULL,
  user_id          uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  email_status     text NOT NULL DEFAULT 'pending' CHECK (email_status IN ('pending', 'sent', 'failed', 'skipped')),
  email_attempts   integer NOT NULL DEFAULT 0 CHECK (email_attempts BETWEEN 0 AND 10),
  email_updated_at timestamptz NULL,
  PRIMARY KEY (credential_id, threshold)
);

CREATE TABLE IF NOT EXISTS public.caregiver_wallet_deletion_queue (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  storage_key text NOT NULL UNIQUE CHECK (storage_key ~ '^wallet/'),
  reason      text NOT NULL CHECK (reason IN ('DOCUMENT_DELETED', 'CREDENTIAL_DELETED', 'VERSION_PRUNED',
                                              'UPLOAD_ABORTED', 'UPLOAD_STALE', 'ACCOUNT_CLOSED')),
  enqueued_at timestamptz NOT NULL DEFAULT now(),
  attempts    integer NOT NULL DEFAULT 0,
  last_error  text NULL CHECK (last_error IS NULL OR char_length(last_error) <= 200),
  done_at     timestamptz NULL
);

CREATE TABLE IF NOT EXISTS public.caregiver_account_closures (
  worker_id    uuid PRIMARY KEY REFERENCES public.workers(id),
  user_id      uuid NOT NULL REFERENCES public.users(id),
  status       text NOT NULL CHECK (status IN ('pending', 'cancelled', 'completed')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  purge_after  timestamptz NOT NULL,
  cancelled_at timestamptz NULL,
  completed_at timestamptz NULL,
  detail       jsonb NOT NULL DEFAULT '{}'::jsonb
);

-- ---------------------------------------------------------------------------------------------
-- 3) RLS y permisos: solo el dueño lee; nadie escribe salvo por funciones
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.caregiver_wallet_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.caregiver_wallet_credentials FORCE ROW LEVEL SECURITY;
ALTER TABLE public.caregiver_wallet_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.caregiver_wallet_files FORCE ROW LEVEL SECURITY;
ALTER TABLE public.caregiver_wallet_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.caregiver_wallet_events FORCE ROW LEVEL SECURITY;
ALTER TABLE public.caregiver_credential_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.caregiver_credential_alerts FORCE ROW LEVEL SECURITY;
ALTER TABLE public.caregiver_wallet_deletion_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.caregiver_wallet_deletion_queue FORCE ROW LEVEL SECURITY;
ALTER TABLE public.caregiver_account_closures ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.caregiver_account_closures FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.caregiver_wallet_credentials, public.caregiver_wallet_files, public.caregiver_wallet_events,
              public.caregiver_credential_alerts, public.caregiver_wallet_deletion_queue,
              public.caregiver_account_closures FROM PUBLIC;
REVOKE ALL ON public.caregiver_wallet_credentials, public.caregiver_wallet_files, public.caregiver_wallet_events,
              public.caregiver_credential_alerts, public.caregiver_wallet_deletion_queue,
              public.caregiver_account_closures FROM app_runtime;

-- Políticas: únicamente el cuidador dueño. Sin rama para organizaciones, familias ni ETNARA Plataforma.
DROP POLICY IF EXISTS caregiver_wallet_credentials_owner ON public.caregiver_wallet_credentials;
CREATE POLICY caregiver_wallet_credentials_owner ON public.caregiver_wallet_credentials FOR SELECT TO app_runtime
  USING (worker_id = public.app_profile_owner_worker_id());
DROP POLICY IF EXISTS caregiver_wallet_files_owner ON public.caregiver_wallet_files;
CREATE POLICY caregiver_wallet_files_owner ON public.caregiver_wallet_files FOR SELECT TO app_runtime
  USING (worker_id = public.app_profile_owner_worker_id() AND status = 'active');
DROP POLICY IF EXISTS caregiver_wallet_events_owner ON public.caregiver_wallet_events;
CREATE POLICY caregiver_wallet_events_owner ON public.caregiver_wallet_events FOR SELECT TO app_runtime
  USING (worker_id = public.app_profile_owner_worker_id());
DROP POLICY IF EXISTS caregiver_account_closures_owner ON public.caregiver_account_closures;
CREATE POLICY caregiver_account_closures_owner ON public.caregiver_account_closures FOR SELECT TO app_runtime
  USING (worker_id = public.app_profile_owner_worker_id());
-- caregiver_credential_alerts y caregiver_wallet_deletion_queue: sin políticas ni permisos (solo funciones).

GRANT SELECT ON public.caregiver_wallet_credentials TO app_runtime;
-- Nunca la clave del almacenamiento ni el dueño: la descarga se emite por función y queda auditada.
GRANT SELECT (id, credential_id, version, content_type, original_filename, size_bytes, sha256, status,
              retention_hold_until, created_at, activated_at) ON public.caregiver_wallet_files TO app_runtime;
GRANT SELECT (id, event, credential_id, file_id, created_at) ON public.caregiver_wallet_events TO app_runtime;
GRANT SELECT (worker_id, status, requested_at, purge_after, cancelled_at, completed_at) ON public.caregiver_account_closures TO app_runtime;

-- ---------------------------------------------------------------------------------------------
-- 4) Funciones internas (sin EXECUTE para app_runtime)
-- ---------------------------------------------------------------------------------------------
-- Dueño autenticado, cartera encendida y sin cierre pendiente; serializa las operaciones del mismo cuidador.
CREATE OR REPLACE FUNCTION public.app_wallet_guard(p_require_enabled boolean DEFAULT true)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_worker uuid := public.app_profile_owner_worker_id();
BEGIN
  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'WALLET_OWNER_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF p_require_enabled AND NOT public.app_platform_feature_enabled('CAREGIVER_WALLET') THEN
    RAISE EXCEPTION 'WALLET_NOT_AVAILABLE' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('caregiver_wallet:' || v_worker::text, 191));
  IF EXISTS (SELECT 1 FROM public.caregiver_account_closures c WHERE c.worker_id = v_worker AND c.status = 'pending') THEN
    RAISE EXCEPTION 'ACCOUNT_CLOSURE_PENDING' USING ERRCODE = '42501';
  END IF;
  RETURN v_worker;
END;
$$;
REVOKE ALL ON FUNCTION public.app_wallet_guard(boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.app_wallet_log(p_worker uuid, p_event text, p_credential uuid, p_file uuid, p_detail jsonb DEFAULT '{}'::jsonb)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  INSERT INTO public.caregiver_wallet_events (worker_id, actor_user_id, event, credential_id, file_id, detail)
  VALUES (p_worker, NULLIF(current_setting('app.current_user_id', true), '')::uuid, p_event, p_credential, p_file, COALESCE(p_detail, '{}'::jsonb));
$$;
REVOKE ALL ON FUNCTION public.app_wallet_log(uuid, text, uuid, uuid, jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.app_wallet_enqueue(p_key text, p_reason text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  INSERT INTO public.caregiver_wallet_deletion_queue (storage_key, reason) VALUES (p_key, p_reason)
  ON CONFLICT (storage_key) DO NOTHING;
$$;
REVOKE ALL ON FUNCTION public.app_wallet_enqueue(text, text) FROM PUBLIC;

-- Estado según la fecha de vencimiento.
CREATE OR REPLACE FUNCTION public.app_wallet_status_for(p_expires date)
RETURNS text LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$ SELECT CASE WHEN p_expires IS NOT NULL AND p_expires < public.app_wallet_today() THEN 'expired' ELSE 'active' END $$;
REVOKE ALL ON FUNCTION public.app_wallet_status_for(date) FROM PUBLIC;

-- Conserva la versión vigente y 2 anteriores (activas); las más viejas, sin retención, pasan a la cola.
CREATE OR REPLACE FUNCTION public.app_wallet_prune_versions(p_worker uuid, p_credential uuid)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  r record;
  v_n integer := 0;
BEGIN
  FOR r IN
    SELECT f.id, f.storage_key FROM public.caregiver_wallet_files f
     WHERE f.credential_id = p_credential AND f.worker_id = p_worker AND f.status = 'active'
       AND (f.retention_hold_until IS NULL OR f.retention_hold_until < public.app_wallet_today())
       AND f.id NOT IN (SELECT k.id FROM public.caregiver_wallet_files k
                         WHERE k.credential_id = p_credential AND k.status = 'active'
                         ORDER BY k.version DESC LIMIT 3)
  LOOP
    PERFORM public.app_wallet_enqueue(r.storage_key, 'VERSION_PRUNED');
    DELETE FROM public.caregiver_wallet_files WHERE id = r.id;
    PERFORM public.app_wallet_log(p_worker, 'VERSION_PRUNED', p_credential, r.id);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.app_wallet_prune_versions(uuid, uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 5) Operaciones del dueño (EXECUTE para app_runtime; cada una comprueba al dueño)
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_wallet_create_credential(p_type_code text, p_issuer text, p_issued date, p_expires date)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_worker uuid := public.app_wallet_guard(true);
  v_type public.credential_types%ROWTYPE;
  v_id uuid;
BEGIN
  SELECT * INTO v_type FROM public.credential_types t WHERE t.code = p_type_code AND t.wallet_enabled;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'WALLET_TYPE_NOT_AVAILABLE' USING ERRCODE = 'P0001';
  END IF;
  IF v_type.wallet_requires_expiry AND p_expires IS NULL THEN
    RAISE EXCEPTION 'WALLET_EXPIRY_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  IF (SELECT count(*) FROM public.caregiver_wallet_credentials c WHERE c.worker_id = v_worker) >= 30 THEN
    RAISE EXCEPTION 'WALLET_LIMIT_CREDENTIALS' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.caregiver_wallet_credentials (worker_id, credential_type_id, issuing_entity_name, issued_at, expires_at, status)
  VALUES (v_worker, v_type.id, NULLIF(btrim(p_issuer), ''), p_issued, p_expires, public.app_wallet_status_for(p_expires))
  RETURNING id INTO v_id;
  PERFORM public.app_wallet_log(v_worker, 'CREDENTIAL_CREATED', v_id, NULL, jsonb_build_object('type', v_type.code));
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.app_wallet_update_credential(p_id uuid, p_issuer text, p_issued date, p_expires date)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_worker uuid := public.app_wallet_guard(true);
  v_old public.caregiver_wallet_credentials%ROWTYPE;
  v_requires boolean;
BEGIN
  SELECT * INTO v_old FROM public.caregiver_wallet_credentials c WHERE c.id = p_id AND c.worker_id = v_worker FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'WALLET_CREDENTIAL_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  SELECT t.wallet_requires_expiry INTO v_requires FROM public.credential_types t WHERE t.id = v_old.credential_type_id;
  IF v_requires AND p_expires IS NULL THEN
    RAISE EXCEPTION 'WALLET_EXPIRY_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.caregiver_wallet_credentials
     SET issuing_entity_name = NULLIF(btrim(p_issuer), ''), issued_at = p_issued, expires_at = p_expires,
         status = public.app_wallet_status_for(p_expires), updated_at = now()
   WHERE id = p_id;
  IF v_old.expires_at IS DISTINCT FROM p_expires THEN
    -- Nueva fecha: los avisos vuelven a empezar.
    DELETE FROM public.caregiver_credential_alerts a WHERE a.credential_id = p_id;
  END IF;
  PERFORM public.app_wallet_log(v_worker, 'CREDENTIAL_UPDATED', p_id, NULL);
END;
$$;

CREATE OR REPLACE FUNCTION public.app_wallet_delete_credential(p_id uuid)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_worker uuid := public.app_wallet_guard(false);
  r record;
  v_n integer := 0;
BEGIN
  PERFORM 1 FROM public.caregiver_wallet_credentials c WHERE c.id = p_id AND c.worker_id = v_worker FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'WALLET_CREDENTIAL_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM public.caregiver_wallet_files f WHERE f.credential_id = p_id
              AND f.retention_hold_until IS NOT NULL AND f.retention_hold_until >= public.app_wallet_today()) THEN
    RAISE EXCEPTION 'WALLET_RETENTION_HOLD' USING ERRCODE = 'P0001';
  END IF;
  FOR r IN SELECT f.id, f.storage_key FROM public.caregiver_wallet_files f WHERE f.credential_id = p_id LOOP
    PERFORM public.app_wallet_enqueue(r.storage_key, 'CREDENTIAL_DELETED');
    v_n := v_n + 1;
  END LOOP;
  DELETE FROM public.caregiver_wallet_files f WHERE f.credential_id = p_id;
  DELETE FROM public.caregiver_wallet_credentials c WHERE c.id = p_id;
  PERFORM public.app_wallet_log(v_worker, 'CREDENTIAL_DELETED', p_id, NULL, jsonb_build_object('files', v_n));
  RETURN v_n;
END;
$$;

CREATE OR REPLACE FUNCTION public.app_wallet_begin_upload(p_credential uuid, p_filename text, p_content_type text, p_size bigint, p_sha256 text)
RETURNS TABLE (file_id uuid, storage_key text, version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_worker uuid := public.app_wallet_guard(true);
  v_id uuid := gen_random_uuid();
  v_key text;
  v_version integer;
BEGIN
  PERFORM 1 FROM public.caregiver_wallet_credentials c
    JOIN public.credential_types t ON t.id = c.credential_type_id
   WHERE c.id = p_credential AND c.worker_id = v_worker AND t.wallet_enabled
   FOR UPDATE OF c;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.caregiver_wallet_credentials c WHERE c.id = p_credential AND c.worker_id = v_worker) THEN
      RAISE EXCEPTION 'WALLET_TYPE_NOT_AVAILABLE' USING ERRCODE = 'P0001';
    END IF;
    RAISE EXCEPTION 'WALLET_CREDENTIAL_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF p_size IS NULL OR p_size < 1 OR p_size > 10485760 THEN
    RAISE EXCEPTION 'WALLET_FILE_TOO_LARGE' USING ERRCODE = 'P0001';
  END IF;
  IF (SELECT count(*) FROM public.caregiver_wallet_events e
       WHERE e.worker_id = v_worker AND e.event = 'UPLOAD_STARTED' AND e.created_at > now() - interval '24 hours') >= 20 THEN
    RAISE EXCEPTION 'WALLET_LIMIT_DAILY_UPLOADS' USING ERRCODE = 'P0001';
  END IF;
  IF (SELECT COALESCE(sum(f.size_bytes), 0) FROM public.caregiver_wallet_files f WHERE f.worker_id = v_worker) + p_size > 104857600 THEN
    RAISE EXCEPTION 'WALLET_LIMIT_STORAGE' USING ERRCODE = 'P0001';
  END IF;
  SELECT COALESCE(max(f.version), 0) + 1 INTO v_version FROM public.caregiver_wallet_files f WHERE f.credential_id = p_credential;
  -- Las versiones ya borradas tampoco se reutilizan.
  v_version := GREATEST(v_version, COALESCE((SELECT max((e.detail->>'version')::int) FROM public.caregiver_wallet_events e
                                              WHERE e.credential_id = p_credential AND e.event = 'UPLOAD_STARTED'), 0) + 1);
  v_key := 'wallet/' || v_worker::text || '/' || p_credential::text || '/' || v_id::text;
  INSERT INTO public.caregiver_wallet_files (id, credential_id, worker_id, version, storage_key, content_type,
                                             original_filename, size_bytes, sha256, status)
  VALUES (v_id, p_credential, v_worker, v_version, v_key, p_content_type, p_filename, p_size, p_sha256, 'pending');
  PERFORM public.app_wallet_log(v_worker, 'UPLOAD_STARTED', p_credential, v_id, jsonb_build_object('version', v_version, 'bytes', p_size));
  RETURN QUERY SELECT v_id, v_key, v_version;
END;
$$;

CREATE OR REPLACE FUNCTION public.app_wallet_complete_upload(p_file uuid)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_worker uuid := public.app_wallet_guard(true);
  v_credential uuid;
BEGIN
  UPDATE public.caregiver_wallet_files f SET status = 'active', activated_at = now()
   WHERE f.id = p_file AND f.worker_id = v_worker AND f.status = 'pending'
  RETURNING f.credential_id INTO v_credential;
  IF v_credential IS NULL THEN
    RAISE EXCEPTION 'WALLET_FILE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  PERFORM public.app_wallet_log(v_worker, 'DOCUMENT_UPLOADED', v_credential, p_file);
  RETURN public.app_wallet_prune_versions(v_worker, v_credential);
END;
$$;

-- Subida fallida: el dueño la descarta aunque la cartera se haya apagado entretanto.
CREATE OR REPLACE FUNCTION public.app_wallet_abort_upload(p_file uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_worker uuid := public.app_profile_owner_worker_id();
  r record;
BEGIN
  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'WALLET_OWNER_REQUIRED' USING ERRCODE = '42501';
  END IF;
  SELECT f.id, f.credential_id, f.storage_key INTO r FROM public.caregiver_wallet_files f
   WHERE f.id = p_file AND f.worker_id = v_worker AND f.status = 'pending' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM public.app_wallet_enqueue(r.storage_key, 'UPLOAD_ABORTED');
  DELETE FROM public.caregiver_wallet_files WHERE id = r.id;
  PERFORM public.app_wallet_log(v_worker, 'UPLOAD_ABORTED', r.credential_id, r.id);
END;
$$;

CREATE OR REPLACE FUNCTION public.app_wallet_issue_download(p_file uuid)
RETURNS TABLE (storage_key text, original_filename text, content_type text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_worker uuid := public.app_wallet_guard(true);
  r record;
BEGIN
  SELECT f.id, f.credential_id, f.storage_key, f.original_filename, f.content_type INTO r
    FROM public.caregiver_wallet_files f
   WHERE f.id = p_file AND f.worker_id = v_worker AND f.status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'WALLET_FILE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  PERFORM public.app_wallet_log(v_worker, 'DOCUMENT_DOWNLOADED', r.credential_id, r.id);
  RETURN QUERY SELECT r.storage_key, r.original_filename, r.content_type;
END;
$$;

CREATE OR REPLACE FUNCTION public.app_wallet_delete_file(p_file uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_worker uuid := public.app_wallet_guard(false);
  r record;
BEGIN
  SELECT f.id, f.credential_id, f.storage_key, f.retention_hold_until INTO r FROM public.caregiver_wallet_files f
   WHERE f.id = p_file AND f.worker_id = v_worker AND f.status = 'active' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'WALLET_FILE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF r.retention_hold_until IS NOT NULL AND r.retention_hold_until >= public.app_wallet_today() THEN
    RAISE EXCEPTION 'WALLET_RETENTION_HOLD' USING ERRCODE = 'P0001';
  END IF;
  PERFORM public.app_wallet_enqueue(r.storage_key, 'DOCUMENT_DELETED');
  DELETE FROM public.caregiver_wallet_files WHERE id = r.id;
  PERFORM public.app_wallet_log(v_worker, 'DOCUMENT_DELETED', r.credential_id, r.id);
END;
$$;

-- Cierre de cuenta: solo sin membresías, relaciones laborales ni relaciones familiares activas (las organizaciones
-- cierran primero la relación laboral). Cierra todas las sesiones y borra las suscripciones push al instante; los datos se borran al
-- vencer la gracia de 30 días. La persona puede volver a entrar para cancelar durante la gracia.
CREATE OR REPLACE FUNCTION public.app_wallet_request_closure()
RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_worker uuid := public.app_wallet_guard(true);
  v_user uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  v_purge timestamptz := now() + interval '30 days';
BEGIN
  IF EXISTS (SELECT 1 FROM public.organization_memberships om WHERE om.user_id = v_user AND om.status = 'active')
     OR EXISTS (SELECT 1 FROM public.organization_worker_memberships owm WHERE owm.worker_id = v_worker AND owm.status = 'active')
     OR EXISTS (SELECT 1 FROM public.family_relationships fr WHERE fr.user_id = v_user AND fr.status = 'active') THEN
    RAISE EXCEPTION 'CLOSURE_ACTIVE_MEMBERSHIPS' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.caregiver_account_closures (worker_id, user_id, status, requested_at, purge_after, cancelled_at, completed_at)
  VALUES (v_worker, v_user, 'pending', now(), v_purge, NULL, NULL)
  ON CONFLICT (worker_id) DO UPDATE
    SET status = 'pending', user_id = EXCLUDED.user_id, requested_at = now(), purge_after = EXCLUDED.purge_after,
        cancelled_at = NULL, completed_at = NULL
  WHERE public.caregiver_account_closures.status = 'cancelled';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ACCOUNT_CLOSURE_PENDING' USING ERRCODE = '42501';
  END IF;
  UPDATE public.sessions s SET revoked_at = now() WHERE s.user_id = v_user AND s.revoked_at IS NULL;
  DELETE FROM public.push_subscriptions p WHERE p.user_id = v_user;
  PERFORM public.app_wallet_log(v_worker, 'CLOSURE_REQUESTED', NULL, NULL, jsonb_build_object('purgeAfter', v_purge));
  RETURN v_purge;
END;
$$;

CREATE OR REPLACE FUNCTION public.app_wallet_cancel_closure()
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_worker uuid := public.app_profile_owner_worker_id();
BEGIN
  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'WALLET_OWNER_REQUIRED' USING ERRCODE = '42501';
  END IF;
  UPDATE public.caregiver_account_closures c SET status = 'cancelled', cancelled_at = now()
   WHERE c.worker_id = v_worker AND c.status = 'pending' AND c.purge_after > now();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CLOSURE_NOT_PENDING' USING ERRCODE = 'P0002';
  END IF;
  PERFORM public.app_wallet_log(v_worker, 'CLOSURE_CANCELLED', NULL, NULL);
END;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6) Mantenimiento (tarea periódica del backend; idempotente; no revela documentos)
-- ---------------------------------------------------------------------------------------------
-- Marca vencidas, crea un aviso por umbral alcanzado (solo el más urgente) con su notificación en la app y devuelve
-- los correos pendientes. La notificación y el correo NUNCA llevan el tipo ni el nombre del archivo.
CREATE OR REPLACE FUNCTION public.app_wallet_job_alerts()
RETURNS TABLE (credential_id uuid, threshold text, email text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  r record;
  v_today date := public.app_wallet_today();
BEGIN
  FOR r IN
    UPDATE public.caregiver_wallet_credentials c SET status = 'expired', updated_at = now()
     WHERE c.status = 'active' AND c.expires_at IS NOT NULL AND c.expires_at < v_today
    RETURNING c.id, c.worker_id
  LOOP
    INSERT INTO public.caregiver_wallet_events (worker_id, event, credential_id) VALUES (r.worker_id, 'CREDENTIAL_EXPIRED', r.id);
  END LOOP;

  FOR r IN
    WITH due AS (
      SELECT c.id, c.worker_id, w.user_id,
             CASE WHEN c.expires_at < v_today THEN 'EXPIRED'
                  WHEN c.expires_at - v_today <= 7 THEN '7'
                  WHEN c.expires_at - v_today <= 30 THEN '30'
                  ELSE '60' END AS threshold
        FROM public.caregiver_wallet_credentials c
        JOIN public.workers w ON w.id = c.worker_id
        JOIN public.users u ON u.id = w.user_id AND u.status = 'active'
       WHERE c.expires_at IS NOT NULL AND c.expires_at - v_today <= 60
         AND NOT EXISTS (SELECT 1 FROM public.caregiver_account_closures x WHERE x.worker_id = c.worker_id AND x.status = 'pending')
    )
    INSERT INTO public.caregiver_credential_alerts (credential_id, threshold, worker_id, user_id)
    SELECT d.id, d.threshold, d.worker_id, d.user_id FROM due d
    ON CONFLICT DO NOTHING
    RETURNING caregiver_credential_alerts.credential_id, caregiver_credential_alerts.threshold,
              caregiver_credential_alerts.worker_id, caregiver_credential_alerts.user_id
  LOOP
    INSERT INTO public.notifications (organization_id, user_id, notification_type, related_entity_type, related_entity_id, channel, status)
    VALUES (NULL, r.user_id,
            CASE WHEN r.threshold = 'EXPIRED' THEN 'WALLET_CREDENTIAL_EXPIRED' ELSE 'WALLET_CREDENTIAL_EXPIRING' END,
            'caregiver_wallet_credential', r.credential_id, 'in_app', 'pending');
    INSERT INTO public.caregiver_wallet_events (worker_id, event, credential_id, detail)
    VALUES (r.worker_id, 'ALERT_CREATED', r.credential_id, jsonb_build_object('threshold', r.threshold));
  END LOOP;

  RETURN QUERY
    SELECT a.credential_id, a.threshold, u.email
      FROM public.caregiver_credential_alerts a
      JOIN public.users u ON u.id = a.user_id AND u.status = 'active'
     WHERE a.email_status IN ('pending', 'failed') AND a.email_attempts < 3
     ORDER BY a.created_at
     LIMIT 200;
END;
$$;

CREATE OR REPLACE FUNCTION public.app_wallet_job_alert_email_result(p_credential uuid, p_threshold text, p_status text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  UPDATE public.caregiver_credential_alerts a
     SET email_status = CASE WHEN p_status IN ('sent', 'failed', 'skipped') THEN p_status ELSE 'failed' END,
         email_attempts = LEAST(a.email_attempts + 1, 10), email_updated_at = now()
   WHERE a.credential_id = p_credential AND a.threshold = p_threshold;
$$;

-- Subidas que nunca se completaron (el proceso cayó a mitad): a la cola.
CREATE OR REPLACE FUNCTION public.app_wallet_job_stale_uploads(p_min_age_minutes integer)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  r record;
  v_n integer := 0;
BEGIN
  FOR r IN
    SELECT f.id, f.worker_id, f.credential_id, f.storage_key FROM public.caregiver_wallet_files f
     WHERE f.status = 'pending' AND f.created_at < now() - make_interval(mins => GREATEST(p_min_age_minutes, 15))
     FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM public.app_wallet_enqueue(r.storage_key, 'UPLOAD_STALE');
    DELETE FROM public.caregiver_wallet_files WHERE id = r.id;
    INSERT INTO public.caregiver_wallet_events (worker_id, event, credential_id, file_id, detail)
    VALUES (r.worker_id, 'UPLOAD_ABORTED', r.credential_id, r.id, jsonb_build_object('reason', 'STALE'));
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$$;

CREATE OR REPLACE FUNCTION public.app_wallet_job_deletion_batch(p_limit integer)
RETURNS TABLE (id bigint, storage_key text)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT q.id, q.storage_key FROM public.caregiver_wallet_deletion_queue q
   WHERE q.done_at IS NULL AND q.attempts < 20
   ORDER BY q.attempts, q.id
   LIMIT LEAST(GREATEST(p_limit, 1), 500);
$$;

CREATE OR REPLACE FUNCTION public.app_wallet_job_deletion_result(p_id bigint, p_ok boolean, p_error text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  UPDATE public.caregiver_wallet_deletion_queue q
     SET attempts = q.attempts + 1,
         done_at = CASE WHEN p_ok THEN now() ELSE NULL END,
         last_error = CASE WHEN p_ok THEN NULL ELSE left(regexp_replace(COALESCE(p_error, 'ERROR'), '[^A-Za-z0-9_ .:-]', '', 'g'), 200) END
   WHERE q.id = p_id;
$$;

CREATE OR REPLACE FUNCTION public.app_wallet_job_due_closures()
RETURNS TABLE (worker_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT c.worker_id FROM public.caregiver_account_closures c
   WHERE c.status = 'pending' AND c.purge_after <= now()
   ORDER BY c.purge_after LIMIT 50;
$$;

-- Ejecuta un cierre vencido. Borra solo lo que es del cuidador: cartera (salvo archivos en retención), perfil,
-- experiencia, preferencias y disponibilidad (190). El acceso se desactiva y se anonimiza (correo, teléfono,
-- contraseña inutilizable). La fila de workers se conserva intacta si alguna organización tuvo relación laboral
-- (sus registros dependen de ella); si nunca la hubo, se borra el nombre visible. Auditoría y registros de
-- organizaciones no se tocan.
CREATE OR REPLACE FUNCTION public.app_wallet_job_complete_closure(p_worker uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_closure public.caregiver_account_closures%ROWTYPE;
  r record;
  v_files integer := 0;
  v_held integer := 0;
  v_history boolean;
  v_detail jsonb;
BEGIN
  SELECT * INTO v_closure FROM public.caregiver_account_closures c
   WHERE c.worker_id = p_worker AND c.status = 'pending' AND c.purge_after <= now() FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('caregiver_wallet:' || p_worker::text, 191));

  FOR r IN SELECT f.id, f.storage_key, f.retention_hold_until FROM public.caregiver_wallet_files f WHERE f.worker_id = p_worker LOOP
    IF r.retention_hold_until IS NOT NULL AND r.retention_hold_until >= public.app_wallet_today() THEN
      v_held := v_held + 1;
    ELSE
      PERFORM public.app_wallet_enqueue(r.storage_key, 'ACCOUNT_CLOSED');
      DELETE FROM public.caregiver_wallet_files WHERE id = r.id;
      v_files := v_files + 1;
    END IF;
  END LOOP;
  DELETE FROM public.caregiver_wallet_credentials c
   WHERE c.worker_id = p_worker
     AND NOT EXISTS (SELECT 1 FROM public.caregiver_wallet_files f WHERE f.credential_id = c.id);

  DELETE FROM public.caregiver_availability_slots WHERE worker_id = p_worker;
  DELETE FROM public.worker_experience_entries WHERE worker_id = p_worker;
  DELETE FROM public.caregiver_preferences WHERE worker_id = p_worker;
  DELETE FROM public.worker_professional_profiles WHERE worker_id = p_worker;

  UPDATE public.sessions s SET revoked_at = now() WHERE s.user_id = v_closure.user_id AND s.revoked_at IS NULL;
  DELETE FROM public.push_subscriptions p WHERE p.user_id = v_closure.user_id;
  -- Avisos de la cartera en su bandeja y el tipo de credencial en la auditoría (p. ej. que tuvo Ley 300): fuera.
  -- La auditoría conserva qué ocurrió y cuándo, no qué documentos tenía.
  DELETE FROM public.notifications n
   WHERE n.user_id = v_closure.user_id AND n.notification_type IN ('WALLET_CREDENTIAL_EXPIRING', 'WALLET_CREDENTIAL_EXPIRED');
  UPDATE public.caregiver_wallet_events e SET detail = e.detail - 'type' WHERE e.worker_id = p_worker AND e.detail ? 'type';
  UPDATE public.users u
     SET status = 'disabled', phone = NULL,
         email = 'cuenta-cerrada+' || u.id::text || '@cerrada.invalid',
         password_hash = 'closed$' || encode(gen_random_bytes(32), 'hex'),
         updated_at = now()
   WHERE u.id = v_closure.user_id;

  v_history := EXISTS (SELECT 1 FROM public.organization_worker_memberships m WHERE m.worker_id = p_worker);
  IF NOT v_history THEN
    UPDATE public.workers w SET display_name = NULL, updated_at = now() WHERE w.id = p_worker;
  END IF;

  v_detail := jsonb_build_object('filesDeleted', v_files, 'filesHeld', v_held, 'organizationHistory', v_history);
  UPDATE public.caregiver_account_closures c SET status = 'completed', completed_at = now(), detail = v_detail
   WHERE c.worker_id = p_worker;
  INSERT INTO public.caregiver_wallet_events (worker_id, event, detail) VALUES (p_worker, 'CLOSURE_COMPLETED', v_detail);
  RETURN v_detail;
END;
$$;

-- Permisos de ejecución: nunca PUBLIC; solo app_runtime para la superficie pública y de mantenimiento.
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.app_wallet_create_credential(text, text, date, date)',
    'public.app_wallet_update_credential(uuid, text, date, date)',
    'public.app_wallet_delete_credential(uuid)',
    'public.app_wallet_begin_upload(uuid, text, text, bigint, text)',
    'public.app_wallet_complete_upload(uuid)',
    'public.app_wallet_abort_upload(uuid)',
    'public.app_wallet_issue_download(uuid)',
    'public.app_wallet_delete_file(uuid)',
    'public.app_wallet_request_closure()',
    'public.app_wallet_cancel_closure()',
    'public.app_wallet_job_alerts()',
    'public.app_wallet_job_alert_email_result(uuid, text, text)',
    'public.app_wallet_job_stale_uploads(integer)',
    'public.app_wallet_job_deletion_batch(integer)',
    'public.app_wallet_job_deletion_result(bigint, boolean, text)',
    'public.app_wallet_job_due_closures()',
    'public.app_wallet_job_complete_closure(uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_runtime', f);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 7) Comprobación final: permisos exactos (falla cerrada)
-- ---------------------------------------------------------------------------------------------
DO $$
BEGIN
  IF has_table_privilege('app_runtime', 'public.caregiver_wallet_credentials', 'INSERT')
     OR has_table_privilege('app_runtime', 'public.caregiver_wallet_credentials', 'UPDATE')
     OR has_table_privilege('app_runtime', 'public.caregiver_wallet_credentials', 'DELETE')
     OR has_table_privilege('app_runtime', 'public.caregiver_wallet_files', 'INSERT')
     OR has_table_privilege('app_runtime', 'public.caregiver_wallet_files', 'DELETE')
     OR has_column_privilege('app_runtime', 'public.caregiver_wallet_files', 'storage_key', 'SELECT')
     OR has_column_privilege('app_runtime', 'public.caregiver_wallet_files', 'worker_id', 'SELECT')
     OR has_column_privilege('app_runtime', 'public.caregiver_wallet_files', 'status', 'UPDATE')
     OR has_table_privilege('app_runtime', 'public.caregiver_wallet_events', 'INSERT')
     OR has_column_privilege('app_runtime', 'public.caregiver_wallet_events', 'detail', 'SELECT')
     OR has_table_privilege('app_runtime', 'public.caregiver_credential_alerts', 'SELECT')
     OR has_table_privilege('app_runtime', 'public.caregiver_wallet_deletion_queue', 'SELECT')
     OR has_table_privilege('app_runtime', 'public.caregiver_account_closures', 'INSERT')
     OR has_table_privilege('app_runtime', 'public.caregiver_account_closures', 'UPDATE')
     OR has_function_privilege('app_runtime', 'public.app_wallet_guard(boolean)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_wallet_enqueue(text, text)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_wallet_log(uuid, text, uuid, uuid, jsonb)', 'EXECUTE')
     OR has_function_privilege('public', 'public.app_wallet_issue_download(uuid)', 'EXECUTE')
     OR has_function_privilege('public', 'public.app_wallet_job_complete_closure(uuid)', 'EXECUTE')
     OR EXISTS (SELECT 1 FROM public.platform_feature_switches s WHERE s.code = 'CAREGIVER_WALLET' AND s.enabled)
     OR EXISTS (SELECT 1 FROM public.credential_types t WHERE t.code IN ('LEY_300', 'BACKGROUND_CHECK')
                 AND (t.wallet_enabled OR t.wallet_sensitivity <> 'restricted' OR NOT t.wallet_requires_expiry)) THEN
    RAISE EXCEPTION '191: unexpected runtime privilege or default';
  END IF;
END $$;
