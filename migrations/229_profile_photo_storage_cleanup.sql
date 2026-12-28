-- 229 · NÚMERO PROVISIONAL. Asignado el 24-dic-2026 (18:21 UTC) tras comprobar que estaba LIBRE, pero NO RESERVADO: volver a comprobarlo
-- justo antes de integrar. Si cambia, solo cambian el nombre de este archivo y el de ops/229_…rollback.sql.
-- DEPENDE DE LA 219 (caregiver_profile_photos y sus funciones), que hoy no está en main: aplicarla antes. Sin la 219, esta
-- migración se detiene en la primera instrucción con PROFILE_PHOTO_229_REQUIRES_219 y no crea nada.
--
-- Foto de perfil (219): borrado fiable del archivo en el almacenamiento. PROPUESTA DE LABORATORIO, cuarta entrega
-- (DUET-FOTO-219, corrección final dirigida, 24-dic-2026). Sustituye a las propuestas anteriores. No se fusiona ni se despliega sin Rafa.
--
-- Garantía central: una clave del almacenamiento NUNCA puede estar a la vez referenciada y en la cola de borrado, y una
-- vez en la cola ya no se puede volver a referenciar. Ambas cosas las decide la base, en transacciones que se excluyen con
-- el mismo candado por clave, así que no depende de relojes ni de saber si un COMMIT llegó a la aplicación:
--   * Reserva: la clave la genera la base (app_profile_photo_upload_reserve) y queda como «subida pendiente».
--   * Registrar la foto (app_profile_photo_set de la 219) solo es posible consumiendo una reserva vigente de esa persona;
--     el disparador lo exige y rechaza cualquier clave que ya esté en la cola.
--   * Abandonar (la aplicación no sabe si el registro se confirmó) lo decide la base: si la clave está referenciada,
--     no hace nada («IN_USE»); si no, consume la reserva y la encola. Desde ese momento ya no se puede registrar.
--   * La tarea solo borra claves de la cola. Una reserva vencida la recoge la tarea con el mismo candado.
-- Además: identidad del almacenamiento y del entorno antes de borrar; verificación con HeadObject (también en el pedido);
-- reclamos con plazo (recuperación de pasadas abandonadas); registro de pasadas y alertas; barrido paginado y reanudable;
-- y la reversión conserva las obligaciones pendientes y esta migración las restaura al volver a aplicarse.
-- Cuarta entrega: (1) el backend comprueba la identidad del bucket y del entorno ANTES de cada DeleteObject (no solo al
-- empezar la pasada); (2) claves retiradas vigiladas: si un PUT tardío hace reaparecer un archivo después de borrado y
-- verificado, la vigilancia (5 min, 30 min, 2 h y 24 h tras cerrar) y, para siempre, el barrido semanal reabren la fila;
-- (3) pausa de mantenimiento: detiene en la base las escrituras de fotos y la tarea, y la reversión la exige.
-- Aditiva: no redefine ninguna función ni tabla de la 219. Idempotente. Reversión: ops/229_profile_photo_storage_cleanup.rollback.sql.

-- ------------------------------------------------------------------------------------------------ dependencia
DO $$
BEGIN
  IF to_regclass('public.caregiver_profile_photos') IS NULL
     OR to_regprocedure('public.app_profile_photo_upload_check()') IS NULL
     OR to_regprocedure('public.app_profile_photo_self_worker_any()') IS NULL
     OR to_regprocedure('public.app_profile_photo_set(text,text,integer,integer,integer)') IS NULL
     OR to_regclass('public.workers') IS NULL THEN
    RAISE EXCEPTION 'PROFILE_PHOTO_229_REQUIRES_219: aplique antes la migración 219 (foto de perfil). No se ha creado nada.';
  END IF;
END $$;

-- ------------------------------------------------------------------------------------------------ tablas
CREATE TABLE IF NOT EXISTS public.profile_photo_storage_deletions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  object_key       text NOT NULL UNIQUE CHECK (object_key ~ '^profile-photos/[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$'),
  worker_id        uuid,
  reason           text NOT NULL CHECK (reason IN ('REPLACED', 'DELETED', 'UPLOAD_ABANDONED', 'ORPHAN_FOUND')),
  enqueued_at      timestamptz NOT NULL DEFAULT now(),
  attempts         integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  claim_token      uuid,
  claimed_until    timestamptz,
  abandoned_claims integer NOT NULL DEFAULT 0,
  recheck_at       timestamptz,
  rechecks         integer NOT NULL DEFAULT 0,
  reappeared       integer NOT NULL DEFAULT 0,
  last_error       text CHECK (last_error IS NULL OR last_error ~ '^[A-Za-z0-9_]{1,60}$'),
  done_at          timestamptz,
  gave_up_at       timestamptz
);
ALTER TABLE public.profile_photo_storage_deletions ADD COLUMN IF NOT EXISTS recheck_at timestamptz;
ALTER TABLE public.profile_photo_storage_deletions ADD COLUMN IF NOT EXISTS rechecks integer NOT NULL DEFAULT 0;
ALTER TABLE public.profile_photo_storage_deletions ADD COLUMN IF NOT EXISTS reappeared integer NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS profile_photo_storage_deletions_recheck
  ON public.profile_photo_storage_deletions (recheck_at) WHERE recheck_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS profile_photo_storage_deletions_due
  ON public.profile_photo_storage_deletions (next_attempt_at) WHERE done_at IS NULL AND gave_up_at IS NULL;
ALTER TABLE public.profile_photo_storage_deletions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.profile_photo_storage_deletions FROM PUBLIC;

-- Subidas pendientes: la clave existe (o va a existir) en el almacenamiento y aún no está registrada.
CREATE TABLE IF NOT EXISTS public.profile_photo_upload_intents (
  object_key  text PRIMARY KEY CHECK (object_key ~ '^profile-photos/[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$'),
  worker_id   uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at  timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS profile_photo_upload_intents_expiry ON public.profile_photo_upload_intents (expires_at);
ALTER TABLE public.profile_photo_upload_intents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.profile_photo_upload_intents FROM PUBLIC;

-- Identidad del almacenamiento y del entorno a los que pertenece esta base (una fila).
CREATE TABLE IF NOT EXISTS public.profile_photo_storage_identity (
  singleton           boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  marker              uuid NOT NULL,
  environment         text NOT NULL CHECK (environment ~ '^[A-Za-z0-9_.:-]{1,80}$'),
  bucket_fingerprint  text NOT NULL CHECK (bucket_fingerprint ~ '^[0-9a-f]{32}$'),
  bound_at            timestamptz NOT NULL DEFAULT now(),
  bound_by            text NOT NULL CHECK (bound_by IN ('job', 'first_upload', 'operator'))
);
ALTER TABLE public.profile_photo_storage_identity ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.profile_photo_storage_identity FROM PUBLIC;

-- Registro de pasadas (solo conteos y códigos) y alertas.
CREATE TABLE IF NOT EXISTS public.profile_photo_cleanup_runs (
  id           bigserial PRIMARY KEY,
  started_at   timestamptz NOT NULL,
  finished_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  mode         text NOT NULL CHECK (mode IN ('simulate', 'on')),
  outcome      text NOT NULL CHECK (outcome ~ '^[A-Z_]{1,40}$'),
  counts       jsonb NOT NULL DEFAULT '{}'::jsonb,
  alert_codes  text[] NOT NULL DEFAULT '{}'
);
ALTER TABLE public.profile_photo_cleanup_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.profile_photo_cleanup_runs FROM PUBLIC;

-- Barrido paginado y reanudable: un ciclo a la vez, cursor por clave (StartAfter) y candidatos en espera.
CREATE TABLE IF NOT EXISTS public.profile_photo_sweep_state (
  singleton    boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  cycle_id     uuid NOT NULL,
  start_after  text,
  pages        integer NOT NULL DEFAULT 0,
  started_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.profile_photo_sweep_candidates (
  cycle_id    uuid NOT NULL,
  object_key  text NOT NULL,
  kind        text NOT NULL DEFAULT 'UNKNOWN' CHECK (kind IN ('UNKNOWN', 'RETIRED')),
  PRIMARY KEY (cycle_id, object_key)
);
ALTER TABLE public.profile_photo_sweep_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profile_photo_sweep_candidates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.profile_photo_sweep_state, public.profile_photo_sweep_candidates FROM PUBLIC;
ALTER TABLE public.profile_photo_sweep_candidates ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'UNKNOWN';

-- Pausa de mantenimiento (una fila). La activa y la quita SOLO el operador (funciones ops_, sin conceder a la aplicación).
-- En pausa: la base rechaza reservar, registrar y eliminar fotos (PROFILE_PHOTO_MAINTENANCE) y la tarea no toca nada.
CREATE TABLE IF NOT EXISTS public.profile_photo_cleanup_control (
  singleton  boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  paused     boolean NOT NULL DEFAULT false,
  paused_at  timestamptz,
  reason     text
);
INSERT INTO public.profile_photo_cleanup_control (singleton) VALUES (true) ON CONFLICT (singleton) DO NOTHING;
ALTER TABLE public.profile_photo_cleanup_control ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.profile_photo_cleanup_control FROM PUBLIC;

-- Obligaciones conservadas por la reversión (la reversión NO borra esta tabla). Al volver a aplicar la migración se
-- restauran a la cola. Solo claves y motivo: ningún dato de la persona más allá del identificador de su ficha.
CREATE TABLE IF NOT EXISTS public.ops_profile_photo_cleanup_preserved (
  object_key    text PRIMARY KEY,
  worker_id     uuid,
  reason        text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('DELETION', 'INTENT')),
  preserved_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ops_profile_photo_cleanup_preserved ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ops_profile_photo_cleanup_preserved FROM PUBLIC;
CREATE TABLE IF NOT EXISTS public.ops_profile_photo_identity_preserved (
  singleton           boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  marker              uuid NOT NULL,
  environment         text NOT NULL,
  bucket_fingerprint  text NOT NULL,
  bound_by            text NOT NULL,
  preserved_at        timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ops_profile_photo_identity_preserved ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ops_profile_photo_identity_preserved FROM PUBLIC;

-- ------------------------------------------------------------------------------------------------ guardas comunes
-- Las funciones de la tarea rechazan el contexto de una petición.
CREATE OR REPLACE FUNCTION public.app_profile_photo_cleanup_guard() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NULLIF(current_setting('app.current_user_id', true), '') IS NOT NULL
     OR NULLIF(current_setting('app.current_org_id', true), '') IS NOT NULL
     OR COALESCE(current_setting('app.is_superadmin', true), '') = 'true' THEN
    RAISE EXCEPTION 'PROFILE_PHOTO_JOB_ONLY' USING ERRCODE = '42501';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_cleanup_guard() FROM PUBLIC;

-- Candado por clave (hasta el fin de la transacción): registrar, encolar y abandonar una clave se excluyen entre sí.
CREATE OR REPLACE FUNCTION public.app_profile_photo_key_lock(p_key text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT pg_advisory_xact_lock(hashtextextended(p_key, 219));
$$;
REVOKE ALL ON FUNCTION public.app_profile_photo_key_lock(text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.app_profile_photo_maintenance_guard() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.profile_photo_cleanup_control WHERE paused) THEN
    RAISE EXCEPTION 'PROFILE_PHOTO_MAINTENANCE' USING ERRCODE = 'P0001';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_maintenance_guard() FROM PUBLIC;

-- ------------------------------------------------------------------------------------------------ disparadores
-- Registrar una clave (subir o cambiar) exige consumir una reserva vigente de esa ficha y que la clave no esté retirada.
CREATE OR REPLACE FUNCTION public.app_profile_photo_require_intent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_n integer;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.object_key IS NOT DISTINCT FROM OLD.object_key THEN RETURN NEW; END IF;
  PERFORM public.app_profile_photo_maintenance_guard();
  PERFORM public.app_profile_photo_key_lock(NEW.object_key);
  IF EXISTS (SELECT 1 FROM public.profile_photo_storage_deletions d WHERE d.object_key = NEW.object_key) THEN
    RAISE EXCEPTION 'PROFILE_PHOTO_KEY_RETIRED' USING ERRCODE = 'P0001';
  END IF;
  DELETE FROM public.profile_photo_upload_intents i
   WHERE i.object_key = NEW.object_key AND i.worker_id = NEW.worker_id AND i.expires_at > clock_timestamp();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN RAISE EXCEPTION 'PROFILE_PHOTO_UPLOAD_INTENT_REQUIRED' USING ERRCODE = 'P0001'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_require_intent() FROM PUBLIC;
DROP TRIGGER IF EXISTS caregiver_profile_photos_require_intent ON public.caregiver_profile_photos;
CREATE TRIGGER caregiver_profile_photos_require_intent
  BEFORE INSERT OR UPDATE OF object_key ON public.caregiver_profile_photos
  FOR EACH ROW EXECUTE FUNCTION public.app_profile_photo_require_intent();

-- La clave que deja de estar referenciada entra en la cola en la misma transacción.
CREATE OR REPLACE FUNCTION public.app_profile_photo_enqueue_old_key() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.app_profile_photo_maintenance_guard();
    INSERT INTO public.profile_photo_storage_deletions (object_key, worker_id, reason)
    VALUES (OLD.object_key, OLD.worker_id, 'DELETED') ON CONFLICT (object_key) DO NOTHING;
    RETURN OLD;
  END IF;
  IF NEW.object_key IS DISTINCT FROM OLD.object_key THEN
    INSERT INTO public.profile_photo_storage_deletions (object_key, worker_id, reason)
    VALUES (OLD.object_key, OLD.worker_id, 'REPLACED') ON CONFLICT (object_key) DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_enqueue_old_key() FROM PUBLIC;
DROP TRIGGER IF EXISTS caregiver_profile_photos_enqueue_old_key ON public.caregiver_profile_photos;
CREATE TRIGGER caregiver_profile_photos_enqueue_old_key
  AFTER UPDATE OF object_key OR DELETE ON public.caregiver_profile_photos
  FOR EACH ROW EXECUTE FUNCTION public.app_profile_photo_enqueue_old_key();

-- Nada entra en la cola si la clave sigue referenciada (vale para cualquier camino, también manual).
CREATE OR REPLACE FUNCTION public.app_profile_photo_queue_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_profile_photo_key_lock(NEW.object_key);
  IF EXISTS (SELECT 1 FROM public.caregiver_profile_photos p WHERE p.object_key = NEW.object_key) THEN
    RAISE EXCEPTION 'PROFILE_PHOTO_KEY_IN_USE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_queue_guard() FROM PUBLIC;
DROP TRIGGER IF EXISTS profile_photo_storage_deletions_guard ON public.profile_photo_storage_deletions;
CREATE TRIGGER profile_photo_storage_deletions_guard
  BEFORE INSERT OR UPDATE OF object_key ON public.profile_photo_storage_deletions
  FOR EACH ROW EXECUTE FUNCTION public.app_profile_photo_queue_guard();

-- ------------------------------------------------------------------------------------------------ desde la petición
-- Reserva: la base genera la clave. Mismas comprobaciones que la 219 (interruptor, ficha, límite diario) y como mucho 5
-- reservas abiertas por ficha.
CREATE OR REPLACE FUNCTION public.app_profile_photo_upload_reserve()
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_worker uuid := public.app_profile_photo_upload_check(); v_key text;
BEGIN
  PERFORM public.app_profile_photo_maintenance_guard();
  IF (SELECT count(*) FROM public.profile_photo_upload_intents i WHERE i.worker_id = v_worker AND i.expires_at > clock_timestamp()) >= 5 THEN
    RAISE EXCEPTION 'PROFILE_PHOTO_BUSY' USING ERRCODE = 'P0001';
  END IF;
  v_key := 'profile-photos/' || v_worker::text || '/' || gen_random_uuid()::text || '.jpg';
  INSERT INTO public.profile_photo_upload_intents (object_key, worker_id, expires_at)
  VALUES (v_key, v_worker, clock_timestamp() + interval '15 minutes');
  RETURN v_key;
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_upload_reserve() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_upload_reserve() TO app_runtime;

-- Abandonar una subida cuyo registro falló o no se sabe si se confirmó. Decide la base, con el candado de la ficha (el
-- mismo que toma app_profile_photo_set) y el de la clave: 'IN_USE' si quedó registrada; 'QUEUED' si ya no se podrá
-- registrar nunca y está en la cola (la aplicación puede borrarla ya); 'NOT_MINE' si no es de esta persona.
CREATE OR REPLACE FUNCTION public.app_profile_photo_upload_abandon(p_key text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_worker uuid := public.app_profile_photo_self_worker_any();
BEGIN
  IF p_key IS NULL OR p_key !~ '^profile-photos/[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$' OR split_part(p_key, '/', 2) <> v_worker::text THEN
    RETURN 'NOT_MINE';
  END IF;
  PERFORM 1 FROM public.workers WHERE id = v_worker FOR UPDATE;
  PERFORM public.app_profile_photo_key_lock(p_key);
  IF EXISTS (SELECT 1 FROM public.caregiver_profile_photos p WHERE p.object_key = p_key) THEN RETURN 'IN_USE'; END IF;
  DELETE FROM public.profile_photo_upload_intents WHERE object_key = p_key;
  INSERT INTO public.profile_photo_storage_deletions (object_key, worker_id, reason)
  VALUES (p_key, v_worker, 'UPLOAD_ABANDONED') ON CONFLICT (object_key) DO NOTHING;
  RETURN 'QUEUED';
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_upload_abandon(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_upload_abandon(text) TO app_runtime;

-- Quinta entrega: la comprobación de identidad previa al PUT falló y NO se envió ningún PUT: la reserva se anula sin
-- encolar nada (no existe ningún objeto con esa clave). La aplicación solo la llama antes de enviar el PUT.
CREATE OR REPLACE FUNCTION public.app_profile_photo_upload_cancel_unsent(p_key text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_worker uuid := public.app_profile_photo_self_worker_any(); v_n integer;
BEGIN
  IF p_key IS NULL OR p_key !~ '^profile-photos/[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$' OR split_part(p_key, '/', 2) <> v_worker::text THEN
    RETURN 'NOT_MINE';
  END IF;
  PERFORM public.app_profile_photo_key_lock(p_key);
  IF EXISTS (SELECT 1 FROM public.caregiver_profile_photos p WHERE p.object_key = p_key) THEN RETURN 'IN_USE'; END IF;
  DELETE FROM public.profile_photo_upload_intents WHERE object_key = p_key;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN CASE WHEN v_n > 0 THEN 'CANCELLED' ELSE 'NONE' END;
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_upload_cancel_unsent(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_upload_cancel_unsent(text) TO app_runtime;

-- El pedido borró el archivo y lo VERIFICÓ (HeadObject 404 en el almacenamiento con identidad correcta): cierra la fila.
CREATE OR REPLACE FUNCTION public.app_profile_photo_deletion_done_me(p_key text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_worker uuid := public.app_profile_photo_self_worker_any(); v_n integer;
BEGIN
  UPDATE public.profile_photo_storage_deletions d
     SET done_at = now(), claim_token = NULL, claimed_until = NULL,
         recheck_at = CASE WHEN d.reason = 'UPLOAD_ABANDONED' THEN now() + interval '5 minutes' END, rechecks = 0
   WHERE d.object_key = p_key AND d.done_at IS NULL AND d.worker_id = v_worker;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n > 0;
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_deletion_done_me(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_deletion_done_me(text) TO app_runtime;

-- ------------------------------------------------------------------------------------------------ tarea
-- Identidad: estado para la comprobación (sin claves).
CREATE OR REPLACE FUNCTION public.app_profile_photo_storage_identity_state()
RETURNS TABLE (marker uuid, environment text, bucket_fingerprint text, live_photos integer, open_queue integer, open_intents integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_profile_photo_cleanup_guard();
  RETURN QUERY SELECT i.marker, i.environment, i.bucket_fingerprint,
    (SELECT count(*)::int FROM public.caregiver_profile_photos),
    (SELECT count(*)::int FROM public.profile_photo_storage_deletions WHERE done_at IS NULL),
    (SELECT count(*)::int FROM public.profile_photo_upload_intents)
  FROM (SELECT 1) one LEFT JOIN public.profile_photo_storage_identity i ON true;
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_storage_identity_state() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_storage_identity_state() TO app_runtime;

-- Identidad para el pedido (solo lo necesario para comparar el marcador; nunca rechaza el contexto de usuario).
CREATE OR REPLACE FUNCTION public.app_profile_photo_storage_identity_for_requests()
RETURNS TABLE (marker uuid, environment text, bucket_fingerprint text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT i.marker, i.environment, i.bucket_fingerprint FROM public.profile_photo_storage_identity i;
$$;
REVOKE ALL ON FUNCTION public.app_profile_photo_storage_identity_for_requests() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_storage_identity_for_requests() TO app_runtime;

-- Vincular automáticamente solo en un despliegue nuevo: sin fotos, sin cola, sin reservas y sin identidad previa.
-- Con fotos existentes la vinculación es una decisión del operador (procedimiento en el comentario de la reversión).
CREATE OR REPLACE FUNCTION public.app_profile_photo_bind_storage_identity(p_marker uuid, p_environment text, p_fingerprint text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_profile_photo_cleanup_guard();
  LOCK TABLE public.profile_photo_storage_identity IN EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public.profile_photo_storage_identity)
     OR EXISTS (SELECT 1 FROM public.caregiver_profile_photos)
     OR EXISTS (SELECT 1 FROM public.profile_photo_storage_deletions WHERE done_at IS NULL)
     OR EXISTS (SELECT 1 FROM public.profile_photo_upload_intents) THEN
    RETURN false;
  END IF;
  INSERT INTO public.profile_photo_storage_identity (marker, environment, bucket_fingerprint, bound_by)
  VALUES (p_marker, p_environment, p_fingerprint, 'job');
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_bind_storage_identity(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_bind_storage_identity(uuid, text, text) TO app_runtime;

-- Cuarta entrega: la primera subida de un despliegue nuevo vincula la identidad (las mismas condiciones que la tarea),
-- porque con la limpieza apagada por defecto la tarea podría no ejecutarse nunca y, sin identidad, ningún borrado se envía.
-- Desde el pedido (contexto de usuario): no usa la guarda de la tarea. Sin identidad y sin poder vincular, no se sube nada.
CREATE OR REPLACE FUNCTION public.app_profile_photo_bind_storage_identity_first_upload(p_marker uuid, p_environment text, p_fingerprint text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_profile_photo_maintenance_guard();
  LOCK TABLE public.profile_photo_storage_identity IN EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public.profile_photo_storage_identity)
     OR EXISTS (SELECT 1 FROM public.caregiver_profile_photos)
     OR EXISTS (SELECT 1 FROM public.profile_photo_storage_deletions WHERE done_at IS NULL)
     OR EXISTS (SELECT 1 FROM public.profile_photo_upload_intents) THEN
    RETURN false;
  END IF;
  INSERT INTO public.profile_photo_storage_identity (marker, environment, bucket_fingerprint, bound_by)
  VALUES (p_marker, p_environment, p_fingerprint, 'first_upload');
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_bind_storage_identity_first_upload(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_bind_storage_identity_first_upload(uuid, text, text) TO app_runtime;

-- Quinta entrega: ¿puede el pedido escribir el marcador que le falta a una vinculación de primera subida? Solo si la base
-- sigue sin fotos ni borrados pendientes (las reservas sin PUT no cuentan). Caso: la base quedó vinculada y el PUT del
-- marcador falló, se perdió su respuesta o el proceso cayó antes de escribirlo. El pedido comprueba además el bucket.
CREATE OR REPLACE FUNCTION public.app_profile_photo_identity_completion_allowed()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM public.profile_photo_storage_identity i WHERE i.bound_by = 'first_upload')
     AND NOT EXISTS (SELECT 1 FROM public.caregiver_profile_photos)
     AND NOT EXISTS (SELECT 1 FROM public.profile_photo_storage_deletions WHERE done_at IS NULL);
$$;
REVOKE ALL ON FUNCTION public.app_profile_photo_identity_completion_allowed() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_identity_completion_allowed() TO app_runtime;

-- Reservas vencidas: con el mismo candado de la clave, se consumen y se encolan (una subida que se confirmó a la vez ya
-- habría consumido la reserva y esta función no la encuentra).
CREATE OR REPLACE FUNCTION public.app_profile_photo_expire_intents(p_limit integer)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE r record; v_n integer := 0; v_gone text;
BEGIN
  PERFORM public.app_profile_photo_cleanup_guard();
  FOR r IN SELECT i.object_key, i.worker_id FROM public.profile_photo_upload_intents i
            WHERE i.expires_at <= clock_timestamp() ORDER BY i.expires_at LIMIT LEAST(GREATEST(p_limit, 1), 500) LOOP
    PERFORM public.app_profile_photo_key_lock(r.object_key);
    DELETE FROM public.profile_photo_upload_intents i
     WHERE i.object_key = r.object_key AND i.expires_at <= clock_timestamp() RETURNING i.object_key INTO v_gone;
    IF v_gone IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.caregiver_profile_photos p WHERE p.object_key = r.object_key) THEN
      INSERT INTO public.profile_photo_storage_deletions (object_key, worker_id, reason)
      VALUES (r.object_key, r.worker_id, 'UPLOAD_ABANDONED') ON CONFLICT (object_key) DO NOTHING;
      v_n := v_n + 1;
    END IF;
    v_gone := NULL;
  END LOOP;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_expire_intents(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_expire_intents(integer) TO app_runtime;

-- Reclamar pendientes que tocan, con plazo. Un reclamo vencido (pasada caída o colgada) vuelve a estar disponible y se
-- cuenta como abandonado. Nunca devuelve una clave referenciada (la guarda de la cola ya lo impide; defensa en profundidad).
CREATE OR REPLACE FUNCTION public.app_profile_photo_deletions_claim(p_limit integer, p_lease_seconds integer)
RETURNS TABLE (id uuid, object_key text, claim_token uuid, attempts integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_profile_photo_cleanup_guard();
  RETURN QUERY
  WITH picked AS (
    SELECT d.id FROM public.profile_photo_storage_deletions d
     WHERE d.done_at IS NULL AND d.gave_up_at IS NULL AND d.next_attempt_at <= clock_timestamp()
       AND (d.claimed_until IS NULL OR d.claimed_until <= clock_timestamp())
       AND NOT EXISTS (SELECT 1 FROM public.caregiver_profile_photos p WHERE p.object_key = d.object_key)
     ORDER BY d.next_attempt_at
     LIMIT LEAST(GREATEST(p_limit, 1), 500)
     FOR UPDATE SKIP LOCKED
  )
  UPDATE public.profile_photo_storage_deletions d
     SET abandoned_claims = d.abandoned_claims + CASE WHEN d.claimed_until IS NOT NULL THEN 1 ELSE 0 END,
         claim_token = gen_random_uuid(),
         claimed_until = clock_timestamp() + make_interval(secs => LEAST(GREATEST(p_lease_seconds, 5), 3600))
    FROM picked WHERE d.id = picked.id
  RETURNING d.id, d.object_key, d.claim_token, d.attempts;
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_deletions_claim(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_deletions_claim(integer, integer) TO app_runtime;

-- Resultado de un intento, solo con el reclamo vigente (una pasada vieja no puede cerrar ni reprogramar la fila).
-- Verificado → hecho. Si no: espera creciente (2^n min, máx. 24 h); a los 12 intentos, abandono con alerta.
CREATE OR REPLACE FUNCTION public.app_profile_photo_deletion_result(p_id uuid, p_token uuid, p_verified boolean, p_code text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_att integer; v_n integer;
BEGIN
  PERFORM public.app_profile_photo_cleanup_guard();
  IF p_verified THEN
    UPDATE public.profile_photo_storage_deletions
       SET done_at = now(), last_error = NULL, claim_token = NULL, claimed_until = NULL,
           -- Una subida abandonada pudo dejar un PUT en vuelo: se vigila la clave después de cerrarla.
           recheck_at = CASE WHEN reason IN ('UPLOAD_ABANDONED', 'ORPHAN_FOUND') OR reappeared > 0 THEN now() + interval '5 minutes' END, rechecks = 0
     WHERE id = p_id AND claim_token = p_token AND done_at IS NULL;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN CASE WHEN v_n = 1 THEN 'DONE' ELSE 'STALE_CLAIM' END;
  END IF;
  UPDATE public.profile_photo_storage_deletions
     SET attempts = attempts + 1,
         last_error = CASE WHEN p_code ~ '^[A-Za-z0-9_]{1,60}$' THEN p_code ELSE 'Error' END,
         next_attempt_at = clock_timestamp() + LEAST(interval '1 minute' * power(2, attempts), interval '24 hours'),
         gave_up_at = CASE WHEN attempts + 1 >= 12 THEN now() ELSE NULL END,
         claim_token = NULL, claimed_until = NULL
   WHERE id = p_id AND claim_token = p_token AND done_at IS NULL
   RETURNING attempts INTO v_att;
  IF v_att IS NULL THEN RETURN 'STALE_CLAIM'; END IF;
  RETURN CASE WHEN v_att >= 12 THEN 'GAVE_UP' ELSE 'RETRY' END;
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_deletion_result(uuid, uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_deletion_result(uuid, uuid, boolean, text) TO app_runtime;

-- Vigilancia de claves retiradas: filas cerradas cuya clave hay que volver a mirar (5 min, 30 min, 2 h y 24 h tras cerrar).
CREATE OR REPLACE FUNCTION public.app_profile_photo_rechecks_due(p_limit integer)
RETURNS TABLE (id uuid, object_key text, rechecks integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_profile_photo_cleanup_guard();
  RETURN QUERY SELECT d.id, d.object_key, d.rechecks FROM public.profile_photo_storage_deletions d
   WHERE d.done_at IS NOT NULL AND d.recheck_at IS NOT NULL AND d.recheck_at <= clock_timestamp()
   ORDER BY d.recheck_at LIMIT LEAST(GREATEST(p_limit, 1), 500);
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_rechecks_due(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_rechecks_due(integer) TO app_runtime;

-- Resultado de una vigilancia (la tarea ya comprobó la identidad y miró la clave): presente → se reabre y se borrará;
-- ausente → siguiente vigilancia o fin (el barrido semanal sigue cubriéndola para siempre).
CREATE OR REPLACE FUNCTION public.app_profile_photo_recheck_result(p_id uuid, p_present boolean)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_n integer;
BEGIN
  PERFORM public.app_profile_photo_cleanup_guard();
  IF p_present THEN
    UPDATE public.profile_photo_storage_deletions
       SET done_at = NULL, gave_up_at = NULL, attempts = 0, next_attempt_at = now(), recheck_at = NULL, rechecks = 0,
           reappeared = reappeared + 1, claim_token = NULL, claimed_until = NULL
     WHERE id = p_id AND done_at IS NOT NULL;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN CASE WHEN v_n = 1 THEN 'REOPENED' ELSE 'NONE' END;
  END IF;
  UPDATE public.profile_photo_storage_deletions
     SET rechecks = rechecks + 1,
         recheck_at = CASE rechecks WHEN 0 THEN done_at + interval '30 minutes' WHEN 1 THEN done_at + interval '2 hours'
                                    WHEN 2 THEN done_at + interval '24 hours' ELSE NULL END
   WHERE id = p_id AND done_at IS NOT NULL;
  RETURN 'ABSENT';
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_recheck_result(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_recheck_result(uuid, boolean) TO app_runtime;

-- ¿Pausa de mantenimiento? (la tarea la consulta al empezar).
CREATE OR REPLACE FUNCTION public.app_profile_photo_cleanup_paused() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT COALESCE((SELECT paused FROM public.profile_photo_cleanup_control), false);
$$;
REVOKE ALL ON FUNCTION public.app_profile_photo_cleanup_paused() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_cleanup_paused() TO app_runtime;

-- Solo operador: pausar y reanudar. Pausar no espera a nada: lo que ya esté en curso termina con su propio candado; la
-- reversión comprueba además que no queda ninguna pasada ni escritura en curso.
CREATE OR REPLACE FUNCTION public.ops_profile_photo_cleanup_pause(p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  UPDATE public.profile_photo_cleanup_control SET paused = true, paused_at = now(), reason = left(p_reason, 200);
END $$;
REVOKE ALL ON FUNCTION public.ops_profile_photo_cleanup_pause(text) FROM PUBLIC;
CREATE OR REPLACE FUNCTION public.ops_profile_photo_cleanup_resume() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  UPDATE public.profile_photo_cleanup_control SET paused = false, paused_at = NULL, reason = NULL;
END $$;
REVOKE ALL ON FUNCTION public.ops_profile_photo_cleanup_resume() FROM PUBLIC;

-- Solo operador: vincular la identidad de un despliegue que YA tiene fotos (procedimiento en
-- ops/229_profile_photo_storage_identity.md). Exige que no haya identidad previa; no escribe en el bucket.
CREATE OR REPLACE FUNCTION public.ops_profile_photo_bind_identity(p_marker uuid, p_environment text, p_fingerprint text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.profile_photo_storage_identity) THEN
    RAISE EXCEPTION 'PROFILE_PHOTO_IDENTITY_ALREADY_BOUND' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.profile_photo_storage_identity (marker, environment, bucket_fingerprint, bound_by)
  VALUES (p_marker, p_environment, p_fingerprint, 'operator');
END $$;
REVOKE ALL ON FUNCTION public.ops_profile_photo_bind_identity(uuid, text, text) FROM PUBLIC;

-- Barrido paginado: empezar o continuar el ciclo.
CREATE OR REPLACE FUNCTION public.app_profile_photo_sweep_begin()
RETURNS TABLE (cycle_id uuid, start_after text, pages integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_profile_photo_cleanup_guard();
  INSERT INTO public.profile_photo_sweep_state (cycle_id) VALUES (gen_random_uuid()) ON CONFLICT (singleton) DO NOTHING;
  RETURN QUERY SELECT s.cycle_id, s.start_after, s.pages FROM public.profile_photo_sweep_state s;
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_sweep_begin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_sweep_begin() TO app_runtime;

-- Una página: guarda como candidatas las claves con el formato de la 219, de fichas de ESTA base, sin referencia, sin
-- reserva y fuera de la cola (las claves llegan ya filtradas por antigüedad), y avanza el cursor. Devuelve candidatas del ciclo.
CREATE OR REPLACE FUNCTION public.app_profile_photo_sweep_page(p_cycle uuid, p_keys text[], p_next_start_after text)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_profile_photo_cleanup_guard();
  IF NOT EXISTS (SELECT 1 FROM public.profile_photo_sweep_state s WHERE s.cycle_id = p_cycle) THEN
    RAISE EXCEPTION 'PROFILE_PHOTO_SWEEP_STALE' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.profile_photo_sweep_candidates (cycle_id, object_key, kind)
  SELECT p_cycle, k, 'UNKNOWN' FROM unnest(p_keys) k
   WHERE k ~ '^profile-photos/[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$'
     AND EXISTS (SELECT 1 FROM public.workers w WHERE w.id::text = split_part(k, '/', 2))
     AND NOT EXISTS (SELECT 1 FROM public.caregiver_profile_photos p WHERE p.object_key = k)
     AND NOT EXISTS (SELECT 1 FROM public.profile_photo_upload_intents i WHERE i.object_key = k)
     AND NOT EXISTS (SELECT 1 FROM public.profile_photo_storage_deletions d WHERE d.object_key = k)
  ON CONFLICT DO NOTHING;
  -- Claves RETIRADAS (ya borradas y cerradas) que vuelven a estar en el almacenamiento: un PUT tardío las hizo reaparecer.
  -- Son de esta base aunque la ficha ya no exista, y nunca se pueden volver a registrar: se reabren al cerrar el ciclo.
  INSERT INTO public.profile_photo_sweep_candidates (cycle_id, object_key, kind)
  SELECT p_cycle, k, 'RETIRED' FROM unnest(p_keys) k
   WHERE k ~ '^profile-photos/[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$'
     AND EXISTS (SELECT 1 FROM public.profile_photo_storage_deletions d WHERE d.object_key = k AND d.done_at IS NOT NULL)
  ON CONFLICT DO NOTHING;
  UPDATE public.profile_photo_sweep_state SET start_after = p_next_start_after, pages = pages + 1 WHERE cycle_id = p_cycle;
  RETURN (SELECT count(*)::int FROM public.profile_photo_sweep_candidates c WHERE c.cycle_id = p_cycle AND c.kind = 'UNKNOWN');
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_sweep_page(uuid, text[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_sweep_page(uuid, text[], text) TO app_runtime;

-- Cerrar el ciclo cuando se recorrió todo: con más candidatas que el máximo, se detiene sin encolar nada ('HALTED');
-- si no, encola cada una con su candado y volviendo a comprobar. Siempre deja el ciclo limpio.
DROP FUNCTION IF EXISTS public.app_profile_photo_sweep_finish(uuid, integer);
CREATE FUNCTION public.app_profile_photo_sweep_finish(p_cycle uuid, p_max integer)
RETURNS TABLE (outcome text, candidates integer, enqueued integer, reopened integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_c integer; v_n integer := 0; v_ins integer; v_re integer := 0; r record;
BEGIN
  PERFORM public.app_profile_photo_cleanup_guard();
  -- Reaparecidas: siempre se reabren (son claves retiradas: no pueden estar en uso ni volver a registrarse).
  UPDATE public.profile_photo_storage_deletions d
     SET done_at = NULL, gave_up_at = NULL, attempts = 0, next_attempt_at = now(), recheck_at = NULL, rechecks = 0,
         reappeared = d.reappeared + 1, claim_token = NULL, claimed_until = NULL
    FROM public.profile_photo_sweep_candidates c
   WHERE c.cycle_id = p_cycle AND c.kind = 'RETIRED' AND d.object_key = c.object_key AND d.done_at IS NOT NULL;
  GET DIAGNOSTICS v_re = ROW_COUNT;
  SELECT count(*)::int INTO v_c FROM public.profile_photo_sweep_candidates c WHERE c.cycle_id = p_cycle AND c.kind = 'UNKNOWN';
  IF v_c > p_max THEN
    DELETE FROM public.profile_photo_sweep_candidates c WHERE c.cycle_id = p_cycle;
    DELETE FROM public.profile_photo_sweep_state s WHERE s.cycle_id = p_cycle;
    RETURN QUERY SELECT 'HALTED'::text, v_c, 0, v_re;
    RETURN;
  END IF;
  FOR r IN SELECT c.object_key FROM public.profile_photo_sweep_candidates c WHERE c.cycle_id = p_cycle AND c.kind = 'UNKNOWN' LOOP
    PERFORM public.app_profile_photo_key_lock(r.object_key);
    IF NOT EXISTS (SELECT 1 FROM public.caregiver_profile_photos p WHERE p.object_key = r.object_key)
       AND NOT EXISTS (SELECT 1 FROM public.profile_photo_upload_intents i WHERE i.object_key = r.object_key) THEN
      INSERT INTO public.profile_photo_storage_deletions (object_key, worker_id, reason)
      VALUES (r.object_key, split_part(r.object_key, '/', 2)::uuid, 'ORPHAN_FOUND') ON CONFLICT (object_key) DO NOTHING;
      GET DIAGNOSTICS v_ins = ROW_COUNT;
      v_n := v_n + v_ins;
    END IF;
  END LOOP;
  DELETE FROM public.profile_photo_sweep_candidates c WHERE c.cycle_id = p_cycle;
  DELETE FROM public.profile_photo_sweep_state s WHERE s.cycle_id = p_cycle;
  RETURN QUERY SELECT 'DONE'::text, v_c, v_n, v_re;
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_sweep_finish(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_sweep_finish(uuid, integer) TO app_runtime;

-- Descartar el ciclo en curso (p. ej. tras un error del almacenamiento a mitad): el siguiente empieza de cero.
CREATE OR REPLACE FUNCTION public.app_profile_photo_sweep_abort(p_cycle uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_profile_photo_cleanup_guard();
  DELETE FROM public.profile_photo_sweep_candidates c WHERE c.cycle_id = p_cycle;
  DELETE FROM public.profile_photo_sweep_state s WHERE s.cycle_id = p_cycle;
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_sweep_abort(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_sweep_abort(uuid) TO app_runtime;

-- Registro de la pasada (solo conteos y códigos).
CREATE OR REPLACE FUNCTION public.app_profile_photo_cleanup_log_run(p_started timestamptz, p_mode text, p_outcome text, p_counts jsonb, p_alerts text[])
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_profile_photo_cleanup_guard();
  INSERT INTO public.profile_photo_cleanup_runs (started_at, mode, outcome, counts, alert_codes)
  VALUES (p_started, p_mode, p_outcome, COALESCE(p_counts, '{}'::jsonb),
          ARRAY(SELECT a FROM unnest(COALESCE(p_alerts, '{}')) a WHERE a ~ '^[A-Z_0-9]{1,40}$'));
  DELETE FROM public.profile_photo_cleanup_runs WHERE finished_at < now() - interval '90 days';
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_cleanup_log_run(timestamptz, text, text, jsonb, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_cleanup_log_run(timestamptz, text, text, jsonb, text[]) TO app_runtime;

-- Alertas vigentes (para la propia tarea, para Central o para monitoreo). Nunca devuelve claves.
--   GAVE_UP: borrados abandonados tras 12 intentos (revisión manual).   OVERDUE_24H: pendientes de más de 24 h.
--   CLAIMS_ABANDONED: reclamos que vencieron sin resultado (pasada caída o colgada) en las últimas 24 h.
--   REAPPEARED: claves retiradas que volvieron a aparecer en el almacenamiento (PUT tardío) en las últimas 24 h.
--   PAUSED: pausa de mantenimiento activa.
--   LAST_RUN_HALTED: la última pasada se detuvo (identidad, entorno, almacenamiento o disyuntor).
--   NO_RECENT_RUN: hay trabajo pendiente y ninguna pasada terminó en las últimas 2 h (tarea apagada o caída).
CREATE OR REPLACE FUNCTION public.app_profile_photo_cleanup_alerts()
RETURNS TABLE (code text, n integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_pending integer; v_outcome text; v_finished timestamptz;
BEGIN
  PERFORM public.app_profile_photo_cleanup_guard();
  SELECT count(*)::int INTO v_pending FROM public.profile_photo_storage_deletions WHERE done_at IS NULL AND gave_up_at IS NULL;
  SELECT r.outcome, r.finished_at INTO v_outcome, v_finished FROM public.profile_photo_cleanup_runs r ORDER BY r.id DESC LIMIT 1;
  RETURN QUERY
    SELECT 'GAVE_UP'::text, count(*)::int FROM public.profile_photo_storage_deletions WHERE gave_up_at IS NOT NULL AND done_at IS NULL HAVING count(*) > 0
    UNION ALL SELECT 'OVERDUE_24H'::text, count(*)::int FROM public.profile_photo_storage_deletions
      WHERE done_at IS NULL AND gave_up_at IS NULL AND enqueued_at < now() - interval '24 hours' HAVING count(*) > 0
    UNION ALL SELECT 'CLAIMS_ABANDONED'::text, COALESCE(sum(abandoned_claims), 0)::int FROM public.profile_photo_storage_deletions
      WHERE abandoned_claims > 0 AND (done_at IS NULL OR done_at > now() - interval '24 hours') HAVING COALESCE(sum(abandoned_claims), 0) > 0
    UNION ALL SELECT 'REAPPEARED'::text, count(*)::int FROM public.profile_photo_storage_deletions
      WHERE reappeared > 0 AND (done_at IS NULL OR done_at > now() - interval '24 hours') HAVING count(*) > 0
    UNION ALL SELECT 'PAUSED'::text, 1 WHERE EXISTS (SELECT 1 FROM public.profile_photo_cleanup_control WHERE paused)
    UNION ALL SELECT 'LAST_RUN_HALTED'::text, 1 WHERE v_outcome IS NOT NULL AND v_outcome NOT IN ('OK', 'PAUSED')
    UNION ALL SELECT 'NO_RECENT_RUN'::text, v_pending
      WHERE (v_pending > 0 OR EXISTS (SELECT 1 FROM public.profile_photo_upload_intents WHERE expires_at <= clock_timestamp()))
        AND (v_finished IS NULL OR v_finished < now() - interval '2 hours');
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_cleanup_alerts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_cleanup_alerts() TO app_runtime;

-- Conteos y fotos vivas (disyuntor del barrido).
DROP FUNCTION IF EXISTS public.app_profile_photo_cleanup_counts();
CREATE FUNCTION public.app_profile_photo_cleanup_counts()
RETURNS TABLE (pending integer, overdue_24h integer, gave_up integer, live_photos integer, open_intents integer, sweep_in_progress boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_profile_photo_cleanup_guard();
  RETURN QUERY SELECT
    (SELECT count(*)::int FROM public.profile_photo_storage_deletions WHERE done_at IS NULL AND gave_up_at IS NULL),
    (SELECT count(*)::int FROM public.profile_photo_storage_deletions WHERE done_at IS NULL AND gave_up_at IS NULL AND enqueued_at < now() - interval '24 hours'),
    (SELECT count(*)::int FROM public.profile_photo_storage_deletions WHERE gave_up_at IS NOT NULL AND done_at IS NULL),
    (SELECT count(*)::int FROM public.caregiver_profile_photos),
    (SELECT count(*)::int FROM public.profile_photo_upload_intents),
    EXISTS (SELECT 1 FROM public.profile_photo_sweep_state);
END $$;
REVOKE ALL ON FUNCTION public.app_profile_photo_cleanup_counts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_profile_photo_cleanup_counts() TO app_runtime;

-- Solo operador (no se concede a app_runtime): devolver a la cola los borrados abandonados tras revisarlos.
CREATE OR REPLACE FUNCTION public.ops_profile_photo_requeue_gave_up() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_n integer;
BEGIN
  UPDATE public.profile_photo_storage_deletions
     SET gave_up_at = NULL, attempts = 0, next_attempt_at = now(), claim_token = NULL, claimed_until = NULL
   WHERE gave_up_at IS NOT NULL AND done_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.ops_profile_photo_requeue_gave_up() FROM PUBLIC;

-- ------------------------------------------------------------------------------------------------ restaurar lo conservado
-- Si una reversión anterior conservó obligaciones pendientes, vuelven a la cola (salvo claves que hoy estén referenciadas,
-- que ya no son obligaciones). Las que no se pueden restaurar se quedan en la tabla para revisión.
INSERT INTO public.profile_photo_storage_deletions (object_key, worker_id, reason)
SELECT p.object_key, p.worker_id, CASE WHEN p.reason IN ('REPLACED', 'DELETED', 'UPLOAD_ABANDONED', 'ORPHAN_FOUND') THEN p.reason ELSE 'ORPHAN_FOUND' END
  FROM public.ops_profile_photo_cleanup_preserved p
 WHERE p.object_key ~ '^profile-photos/[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$'
   AND NOT EXISTS (SELECT 1 FROM public.caregiver_profile_photos c WHERE c.object_key = p.object_key)
ON CONFLICT (object_key) DO NOTHING;
DELETE FROM public.ops_profile_photo_cleanup_preserved p
 WHERE EXISTS (SELECT 1 FROM public.profile_photo_storage_deletions d WHERE d.object_key = p.object_key)
    OR EXISTS (SELECT 1 FROM public.caregiver_profile_photos c WHERE c.object_key = p.object_key);
INSERT INTO public.profile_photo_storage_identity (marker, environment, bucket_fingerprint, bound_by)
SELECT p.marker, p.environment, p.bucket_fingerprint, p.bound_by FROM public.ops_profile_photo_identity_preserved p
 WHERE NOT EXISTS (SELECT 1 FROM public.profile_photo_storage_identity)
ON CONFLICT (singleton) DO NOTHING;
DELETE FROM public.ops_profile_photo_identity_preserved;
