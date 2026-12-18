-- 219 · Foto de perfil profesional (Care y Network). Autorizada por Rafa el 17-dic-2026, 20:24 AST.
-- NÚMERO PROVISIONAL: 219 estaba libre el 17-dic (ramas, PR y documentos), pero la numeración se coordina con la
-- Auditoría Maestra antes de fusionar. Si cambia, solo cambian el nombre del archivo, su reversión y las referencias «219».
--
-- Qué hace (aditiva: no redefine ninguna función ni tabla anterior):
--   1. Una sola foto por persona, ligada a su ficha única de cuidadora (workers, una por usuario): Care y Network ven la
--      misma, sin duplicar identidad. La foto es opcional; sin foto, la aplicación muestra las iniciales.
--   2. Solo la referencia vive aquí: el archivo está en el almacenamiento PRIVADO de documentos y el backend lo entrega tras
--      autorizar cada petición en estas funciones. No hay URL pública, listado ni búsqueda: no existe directorio de fotos.
--   3. Network: la cuidadora decide en CADA solicitud si comparte su foto (desmarcado por defecto) y puede revocarlo. La
--      organización la ve solo con la solicitud activa (enviada, preseleccionada, seleccionada o aceptada) y la autorización
--      vigente. Eliminar la foto revoca todas las autorizaciones; cambiarla mantiene las vigentes con la foto nueva.
--   4. Care (FOTO-219-A, Rafa 18-dic-2026 07:35): la cuidadora autoriza y revoca la foto en CADA agencia de Care,
--      independiente de Network y desmarcado por defecto. La contratación no concede nada. Solo administración y
--      supervisión de esa agencia, con la relación laboral activa; terminar la relación revoca la autorización y una
--      reactivación posterior no la devuelve. Eliminar la foto revoca todas las autorizaciones (Care y Network).
--   5. Familias, Central y cualquier otra persona: sin acceso en esta fase. La foto no participa en SmartMatch, elegibilidad,
--      ofertas ni ninguna decisión: ninguna función existente la lee. Sin reconocimiento facial ni análisis de la imagen.
--   6. Registro inalterable de subidas, cambios, eliminaciones, autorizaciones, revocaciones y vistas (sin el archivo).
--   7. Interruptor de plataforma CAREGIVER_PROFILE_PHOTO, APAGADO: con él apagado nada de esto responde.
-- Idempotente. Reversión: ops/219_caregiver_profile_photo.rollback.sql.

-- 1. Interruptor (apagado) -------------------------------------------------------------------------------------------
ALTER TABLE public.platform_feature_switches DROP CONSTRAINT IF EXISTS platform_feature_switches_code_check;
ALTER TABLE public.platform_feature_switches ADD CONSTRAINT platform_feature_switches_code_check
  CHECK (code IN ('CAREGIVER_PROFILE_SIGNUP', 'SHIFT_BOARD', 'CAREGIVER_WALLET', 'CAREGIVER_WALLET_VERIFICATION',
                  'CAREGIVER_PROFILE_EXISTING', 'CAREGIVER_PROFILE_PHOTO'));
INSERT INTO public.platform_feature_switches (code, enabled, note, updated_at)
VALUES ('CAREGIVER_PROFILE_PHOTO', false,
        '219: foto de perfil profesional (Care y Network). Apagado hasta la autorización de Rafa.',
        '2026-12-17 00:00:00-04')
ON CONFLICT (code) DO NOTHING;

-- 2. Tablas ---------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.caregiver_profile_photos (
  worker_id   uuid PRIMARY KEY REFERENCES public.workers(id) ON DELETE CASCADE,
  object_key  text NOT NULL UNIQUE CHECK (object_key ~ '^profile-photos/[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$'),
  sha256      text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  width       integer NOT NULL CHECK (width BETWEEN 64 AND 1024),
  height      integer NOT NULL CHECK (height BETWEEN 64 AND 1024),
  bytes       integer NOT NULL CHECK (bytes BETWEEN 1 AND 2000000),
  version     integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.caregiver_profile_photos ENABLE ROW LEVEL SECURITY;

-- Autorización por solicitud: existe la fila = se compartió alguna vez; revoked_at = ya no.
CREATE TABLE IF NOT EXISTS public.network_application_photo_shares (
  application_id uuid PRIMARY KEY REFERENCES public.network_applications(id) ON DELETE CASCADE,
  worker_id      uuid NOT NULL REFERENCES public.workers(id) ON DELETE CASCADE,
  shared_at      timestamptz NOT NULL DEFAULT now(),
  revoked_at     timestamptz NULL,
  CHECK (revoked_at IS NULL OR revoked_at >= shared_at)
);
CREATE INDEX IF NOT EXISTS network_application_photo_shares_worker_idx
  ON public.network_application_photo_shares (worker_id) WHERE revoked_at IS NULL;
ALTER TABLE public.network_application_photo_shares ENABLE ROW LEVEL SECURITY;

-- Sin clave foránea a workers: el registro sobrevive a la ficha. Nunca guarda la clave del archivo.
CREATE TABLE IF NOT EXISTS public.caregiver_profile_photo_events (
  id              bigserial PRIMARY KEY,
  worker_id       uuid NOT NULL,
  actor_user_id   uuid NULL,
  organization_id uuid NULL,
  application_id  uuid NULL,
  event           text NOT NULL CHECK (event IN ('UPLOADED', 'REPLACED', 'DELETED', 'SHARED', 'SHARE_REVOKED',
                                                 'VIEWED_NETWORK', 'VIEWED_CARE', 'CARE_GRANTED', 'CARE_REVOKED')),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS caregiver_profile_photo_events_worker_idx ON public.caregiver_profile_photo_events (worker_id, created_at);
ALTER TABLE public.caregiver_profile_photo_events ENABLE ROW LEVEL SECURITY;

-- FOTO-219-A · Autorización por agencia de Care (como las autorizaciones de Wallet de la 192): una fila por concesión,
-- con su revocación; nunca se reactiva una fila revocada (una nueva concesión es una fila nueva).
CREATE TABLE IF NOT EXISTS public.care_profile_photo_grants (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id          uuid NOT NULL REFERENCES public.workers(id) ON DELETE CASCADE,
  organization_id    uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  granted_by_user_id uuid NOT NULL,
  granted_at         timestamptz NOT NULL DEFAULT now(),
  revoked_at         timestamptz NULL,
  revoked_by_user_id uuid NULL,
  revoke_reason      text NULL CHECK (revoke_reason IN ('CAREGIVER', 'PHOTO_DELETED', 'WORK_RELATIONSHIP_ENDED')),
  CONSTRAINT care_profile_photo_grants_revocation_shape CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL)),
  CHECK (revoked_at IS NULL OR revoked_at >= granted_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS care_profile_photo_grants_one_active
  ON public.care_profile_photo_grants (worker_id, organization_id) WHERE revoked_at IS NULL;
ALTER TABLE public.care_profile_photo_grants ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.app_profile_photo_events_append_only()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  RAISE EXCEPTION 'PROFILE_PHOTO_EVENTS_APPEND_ONLY' USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER IF EXISTS caregiver_profile_photo_events_append_only ON public.caregiver_profile_photo_events;
CREATE TRIGGER caregiver_profile_photo_events_append_only
  BEFORE UPDATE OR DELETE ON public.caregiver_profile_photo_events
  FOR EACH ROW EXECUTE FUNCTION public.app_profile_photo_events_append_only();

-- app_runtime no toca las tablas: todo pasa por las funciones de abajo.
REVOKE ALL ON public.caregiver_profile_photos, public.network_application_photo_shares,
              public.caregiver_profile_photo_events, public.care_profile_photo_grants FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    EXECUTE 'REVOKE ALL ON public.caregiver_profile_photos, public.network_application_photo_shares, '
            'public.caregiver_profile_photo_events, public.care_profile_photo_grants FROM app_runtime';
    EXECUTE 'REVOKE ALL ON SEQUENCE public.caregiver_profile_photo_events_id_seq FROM app_runtime';
  END IF;
END $$;

-- 3. Funciones -------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_profile_photo_log(p_worker uuid, p_event text, p_org uuid, p_application uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  INSERT INTO public.caregiver_profile_photo_events (worker_id, actor_user_id, organization_id, application_id, event)
  VALUES (p_worker, NULLIF(current_setting('app.current_user_id', true), '')::uuid, p_org, p_application, p_event)
$$;

-- Vistas: como mucho un registro por hora por (quién mira, foto, organización, solicitud): la lista no infla el registro.
CREATE OR REPLACE FUNCTION public.app_profile_photo_log_view(p_worker uuid, p_event text, p_org uuid, p_application uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_actor uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.caregiver_profile_photo_events e
              WHERE e.worker_id = p_worker AND e.event = p_event AND e.actor_user_id IS NOT DISTINCT FROM v_actor
                AND e.organization_id IS NOT DISTINCT FROM p_org AND e.application_id IS NOT DISTINCT FROM p_application
                AND e.created_at > now() - interval '1 hour') THEN
    RETURN;
  END IF;
  PERFORM public.app_profile_photo_log(p_worker, p_event, p_org, p_application);
END $$;

CREATE OR REPLACE FUNCTION public.app_profile_photo_require_enabled()
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT public.app_platform_feature_enabled('CAREGIVER_PROFILE_PHOTO') THEN
    RAISE EXCEPTION 'PROFILE_PHOTO_NOT_AVAILABLE' USING ERRCODE = 'P0001';
  END IF;
END $$;

-- La ficha de cuidadora de quien llama (cuenta activa; nunca superadmin ni contexto de organización).
CREATE OR REPLACE FUNCTION public.app_profile_photo_self_worker()
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_uid uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  v_worker uuid;
BEGIN
  PERFORM public.app_profile_photo_require_enabled();
  IF v_uid IS NULL OR public.app_is_superadmin() THEN
    RAISE EXCEPTION 'PROFILE_PHOTO_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT w.id INTO v_worker FROM public.workers w JOIN public.users u ON u.id = w.user_id AND u.status = 'active'
   WHERE w.user_id = v_uid;
  IF v_worker IS NULL THEN RAISE EXCEPTION 'PROFILE_PHOTO_WORKER_REQUIRED' USING ERRCODE = '42501'; END IF;
  RETURN v_worker;
END $$;

-- Lo mismo SIN exigir el interruptor: solo para retirar (eliminar la foto, revocar), que siempre debe poder hacerse,
-- también si la función se apagó después de compartir (revisión independiente, hallazgo 2).
CREATE OR REPLACE FUNCTION public.app_profile_photo_self_worker_any()
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_uid uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  v_worker uuid;
BEGIN
  IF v_uid IS NULL OR public.app_is_superadmin() THEN
    RAISE EXCEPTION 'PROFILE_PHOTO_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT w.id INTO v_worker FROM public.workers w JOIN public.users u ON u.id = w.user_id AND u.status = 'active'
   WHERE w.user_id = v_uid;
  IF v_worker IS NULL THEN RAISE EXCEPTION 'PROFILE_PHOTO_WORKER_REQUIRED' USING ERRCODE = '42501'; END IF;
  RETURN v_worker;
END $$;

-- Antes de procesar una imagen (costoso): interruptor, ficha y límite diario. Devuelve la ficha (para la clave).
CREATE OR REPLACE FUNCTION public.app_profile_photo_upload_check()
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_worker uuid := public.app_profile_photo_self_worker();
BEGIN
  IF (SELECT count(*) FROM public.caregiver_profile_photo_events e
       WHERE e.worker_id = v_worker AND e.event IN ('UPLOADED', 'REPLACED') AND e.created_at > now() - interval '24 hours') >= 20 THEN
    RAISE EXCEPTION 'PROFILE_PHOTO_RATE_LIMITED' USING ERRCODE = 'P0001';
  END IF;
  RETURN v_worker;
END $$;

-- Mi foto (o ninguna fila).
CREATE OR REPLACE FUNCTION public.app_profile_photo_me()
RETURNS TABLE (object_key text, sha256 text, version integer, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_worker uuid := public.app_profile_photo_self_worker();
BEGIN
  RETURN QUERY SELECT p.object_key, p.sha256, p.version, p.updated_at FROM public.caregiver_profile_photos p WHERE p.worker_id = v_worker;
END $$;

-- Subir o cambiar. Devuelve la clave anterior (para borrarla del almacenamiento tras confirmar) y la versión nueva.
CREATE OR REPLACE FUNCTION public.app_profile_photo_set(p_key text, p_sha256 text, p_width integer, p_height integer, p_bytes integer)
RETURNS TABLE (previous_key text, version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_worker uuid := public.app_profile_photo_self_worker();
  v_old public.caregiver_profile_photos%ROWTYPE;
  v_version integer;
BEGIN
  IF p_key IS NULL OR p_key !~ ('^profile-photos/' || v_worker::text || '/[0-9a-f-]{36}\.jpg$') THEN
    RAISE EXCEPTION 'PROFILE_PHOTO_KEY_INVALID' USING ERRCODE = 'P0001';
  END IF;
  PERFORM 1 FROM public.workers WHERE id = v_worker FOR UPDATE;
  IF (SELECT count(*) FROM public.caregiver_profile_photo_events e
       WHERE e.worker_id = v_worker AND e.event IN ('UPLOADED', 'REPLACED') AND e.created_at > now() - interval '24 hours') >= 20 THEN
    RAISE EXCEPTION 'PROFILE_PHOTO_RATE_LIMITED' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_old FROM public.caregiver_profile_photos WHERE worker_id = v_worker;
  IF FOUND THEN
    UPDATE public.caregiver_profile_photos
       SET object_key = p_key, sha256 = p_sha256, width = p_width, height = p_height, bytes = p_bytes,
           version = v_old.version + 1, updated_at = now()
     WHERE worker_id = v_worker RETURNING caregiver_profile_photos.version INTO v_version;
    PERFORM public.app_profile_photo_log(v_worker, 'REPLACED', NULL, NULL);
    RETURN QUERY SELECT v_old.object_key, v_version;
  ELSE
    INSERT INTO public.caregiver_profile_photos (worker_id, object_key, sha256, width, height, bytes)
    VALUES (v_worker, p_key, p_sha256, p_width, p_height, p_bytes);
    PERFORM public.app_profile_photo_log(v_worker, 'UPLOADED', NULL, NULL);
    RETURN QUERY SELECT NULL::text, 1;
  END IF;
END $$;

-- Eliminar: borra la referencia y revoca todas las autorizaciones vigentes. Devuelve la clave a borrar del almacenamiento.
CREATE OR REPLACE FUNCTION public.app_profile_photo_delete()
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_worker uuid := public.app_profile_photo_self_worker_any();  -- eliminar funciona aunque la función esté apagada
  v_key text;
BEGIN
  PERFORM 1 FROM public.workers WHERE id = v_worker FOR UPDATE;
  DELETE FROM public.caregiver_profile_photos WHERE worker_id = v_worker RETURNING object_key INTO v_key;
  IF v_key IS NULL THEN RAISE EXCEPTION 'PROFILE_PHOTO_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  UPDATE public.network_application_photo_shares SET revoked_at = now() WHERE worker_id = v_worker AND revoked_at IS NULL;
  UPDATE public.care_profile_photo_grants
     SET revoked_at = now(), revoked_by_user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid, revoke_reason = 'PHOTO_DELETED'
   WHERE worker_id = v_worker AND revoked_at IS NULL;
  PERFORM public.app_profile_photo_log(v_worker, 'DELETED', NULL, NULL);
  RETURN v_key;
END $$;

-- Network · cuidadora: compartir (solo con la solicitud activa y una foto) o revocar (siempre, idempotente).
CREATE OR REPLACE FUNCTION public.app_network_cg_photo_share(p_application uuid, p_share boolean)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_worker uuid;
  a record;
BEGIN
  -- Revocar siempre se puede (también con la función apagada); compartir exige el interruptor.
  IF p_share THEN PERFORM public.app_profile_photo_require_enabled(); END IF;
  v_worker := public.app_network_require_caregiver();
  -- Mismo candado que subir y eliminar: compartir y eliminar a la vez no deja una autorización huérfana (hallazgo 1).
  PERFORM 1 FROM public.workers WHERE id = v_worker FOR UPDATE;
  SELECT * INTO a FROM public.network_applications WHERE id = p_application AND worker_id = v_worker FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NETWORK_APPLICATION_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  IF p_share THEN
    IF a.status NOT IN ('SUBMITTED', 'SHORTLISTED', 'SELECTED', 'ACCEPTED') THEN
      RAISE EXCEPTION 'NETWORK_APPLICATION_STATE' USING ERRCODE = 'P0001';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.caregiver_profile_photos WHERE worker_id = v_worker) THEN
      RAISE EXCEPTION 'PROFILE_PHOTO_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
    INSERT INTO public.network_application_photo_shares (application_id, worker_id) VALUES (a.id, v_worker)
    ON CONFLICT (application_id) DO UPDATE SET shared_at = now(), revoked_at = NULL
      WHERE public.network_application_photo_shares.revoked_at IS NOT NULL;
    -- Solo se registra si cambió algo (compartir dos veces no duplica el evento).
    IF FOUND THEN PERFORM public.app_profile_photo_log(v_worker, 'SHARED', a.organization_id, a.id); END IF;
    RETURN 'SHARED';
  END IF;
  UPDATE public.network_application_photo_shares SET revoked_at = now() WHERE application_id = a.id AND revoked_at IS NULL;
  IF FOUND THEN PERFORM public.app_profile_photo_log(v_worker, 'SHARE_REVOKED', a.organization_id, a.id); END IF;
  RETURN 'REVOKED';
END $$;

-- Network · cuidadora: mis solicitudes con la foto compartida ahora.
CREATE OR REPLACE FUNCTION public.app_network_cg_photo_shares()
RETURNS TABLE (application_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_worker uuid;
BEGIN
  PERFORM public.app_profile_photo_require_enabled();
  v_worker := public.app_network_require_caregiver();
  RETURN QUERY SELECT s.application_id FROM public.network_application_photo_shares s
    JOIN public.network_applications a ON a.id = s.application_id
   WHERE s.worker_id = v_worker AND s.revoked_at IS NULL AND a.status IN ('SUBMITTED', 'SHORTLISTED', 'SELECTED', 'ACCEPTED')
     AND EXISTS (SELECT 1 FROM public.caregiver_profile_photos p WHERE p.worker_id = v_worker);
END $$;

-- Network · organización: la foto de una solicitud propia, activa y con autorización vigente. Registra la vista.
CREATE OR REPLACE FUNCTION public.app_network_org_application_photo(p_application uuid)
RETURNS TABLE (object_key text, sha256 text, version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_org uuid;
  a record;
  v_block text;
BEGIN
  PERFORM public.app_profile_photo_require_enabled();
  v_org := public.app_network_require_org_admin();
  SELECT * INTO a FROM public.network_applications WHERE id = p_application AND organization_id = v_org;
  IF NOT FOUND OR a.status NOT IN ('SUBMITTED', 'SHORTLISTED', 'SELECTED', 'ACCEPTED') THEN RETURN; END IF;
  v_block := public.app_network_offer_block(a.offer_id, false);
  IF v_block IS NOT NULL THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.network_application_photo_shares s WHERE s.application_id = a.id AND s.revoked_at IS NULL) THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT p.object_key, p.sha256, p.version FROM public.caregiver_profile_photos p
    JOIN public.workers w ON w.id = p.worker_id JOIN public.users u ON u.id = w.user_id AND u.status = 'active'
   WHERE p.worker_id = a.worker_id;
  IF FOUND THEN PERFORM public.app_profile_photo_log_view(a.worker_id, 'VIEWED_NETWORK', v_org, a.id); END IF;
END $$;

-- Care · organización: administración o supervisión activa de la organización del contexto, y la persona trabaja en ella.
CREATE OR REPLACE FUNCTION public.app_care_worker_profile_photo(p_membership uuid)
RETURNS TABLE (object_key text, sha256 text, version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_org uuid := NULLIF(current_setting('app.current_org_id', true), '')::uuid;
  v_uid uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  v_worker uuid;
BEGIN
  PERFORM public.app_profile_photo_require_enabled();
  IF v_org IS NULL OR v_uid IS NULL OR public.app_is_superadmin() OR NOT public.app_org_has_product(v_org, 'CARE') THEN
    RAISE EXCEPTION 'PROFILE_PHOTO_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.organization_memberships om
      JOIN public.users u ON u.id = om.user_id AND u.status = 'active'
      JOIN public.user_roles ur ON ur.organization_membership_id = om.id AND ur.organization_id = om.organization_id
      JOIN public.roles r ON r.id = ur.role_id AND r.code IN ('ORGANIZATION_ADMIN', 'SUPERVISOR')
     WHERE om.user_id = v_uid AND om.organization_id = v_org AND om.status = 'active') THEN
    RAISE EXCEPTION 'PROFILE_PHOTO_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT owm.worker_id INTO v_worker FROM public.organization_worker_memberships owm
   WHERE owm.id = p_membership AND owm.organization_id = v_org AND owm.status = 'active';
  IF v_worker IS NULL THEN RETURN; END IF;
  -- FOTO-219-A: solo si la cuidadora autorizó a ESTA agencia (la contratación no concede nada).
  IF NOT EXISTS (SELECT 1 FROM public.care_profile_photo_grants g
                  WHERE g.worker_id = v_worker AND g.organization_id = v_org AND g.revoked_at IS NULL) THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT p.object_key, p.sha256, p.version FROM public.caregiver_profile_photos p
    JOIN public.workers w ON w.id = p.worker_id JOIN public.users u ON u.id = w.user_id AND u.status = 'active'
   WHERE p.worker_id = v_worker;
  IF FOUND THEN PERFORM public.app_profile_photo_log_view(v_worker, 'VIEWED_CARE', v_org, NULL); END IF;
END $$;

-- FOTO-219-A · Care · cuidadora: las agencias de Care donde trabaja ahora y si cada una puede ver su foto.
CREATE OR REPLACE FUNCTION public.app_care_photo_grants_me()
RETURNS TABLE (organization_id uuid, organization_name text, granted boolean, granted_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
-- Sin exigir el interruptor (revisión independiente L2): la persona siempre puede ver y revocar lo que autorizó.
DECLARE v_worker uuid := public.app_profile_photo_self_worker_any();
BEGIN
  RETURN QUERY
    SELECT o.id, o.name::text, g.id IS NOT NULL, g.granted_at
      FROM public.organization_worker_memberships owm
      JOIN public.organizations o ON o.id = owm.organization_id
      LEFT JOIN public.care_profile_photo_grants g
        ON g.worker_id = owm.worker_id AND g.organization_id = owm.organization_id AND g.revoked_at IS NULL
     -- Agencias con Care, y también cualquiera con una autorización abierta aunque haya perdido Care (revisión M2):
     -- así la persona la sigue viendo y puede revocarla.
     WHERE owm.worker_id = v_worker AND owm.status = 'active' AND (public.app_org_has_product(o.id, 'CARE') OR g.id IS NOT NULL)
     ORDER BY o.name;
END $$;

-- FOTO-219-A · Care · cuidadora: autorizar (con foto, relación activa y Care) o revocar (siempre, idempotente; también
-- con la función apagada). Mismo candado que subir, eliminar y compartir en Network.
CREATE OR REPLACE FUNCTION public.app_care_photo_grant_set(p_org uuid, p_grant boolean)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_uid uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  v_worker uuid;
BEGIN
  IF p_grant THEN v_worker := public.app_profile_photo_self_worker(); ELSE v_worker := public.app_profile_photo_self_worker_any(); END IF;
  PERFORM 1 FROM public.workers WHERE id = v_worker FOR UPDATE;
  IF p_grant THEN
    -- FOR SHARE sobre la relación laboral (revisión M1): una terminación simultánea espera a que esta autorización se
    -- confirme (y su disparador la revoca), o esta autorización espera a la terminación y entonces falla.
    PERFORM 1 FROM public.organization_worker_memberships owm
      WHERE owm.worker_id = v_worker AND owm.organization_id = p_org AND owm.status = 'active' FOR SHARE;
    IF NOT FOUND OR NOT public.app_org_has_product(p_org, 'CARE') THEN
      RAISE EXCEPTION 'PROFILE_PHOTO_CARE_RELATIONSHIP_REQUIRED' USING ERRCODE = 'P0002';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.caregiver_profile_photos WHERE worker_id = v_worker) THEN
      RAISE EXCEPTION 'PROFILE_PHOTO_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.care_profile_photo_grants
                    WHERE worker_id = v_worker AND organization_id = p_org AND revoked_at IS NULL) THEN
      INSERT INTO public.care_profile_photo_grants (worker_id, organization_id, granted_by_user_id) VALUES (v_worker, p_org, v_uid);
      PERFORM public.app_profile_photo_log(v_worker, 'CARE_GRANTED', p_org, NULL);
    END IF;
    RETURN 'GRANTED';
  END IF;
  UPDATE public.care_profile_photo_grants SET revoked_at = now(), revoked_by_user_id = v_uid, revoke_reason = 'CAREGIVER'
   WHERE worker_id = v_worker AND organization_id = p_org AND revoked_at IS NULL;
  IF FOUND THEN PERFORM public.app_profile_photo_log(v_worker, 'CARE_REVOKED', p_org, NULL); END IF;
  RETURN 'REVOKED';
END $$;

-- FOTO-219-A · Terminar la relación laboral (dejar de estar activa o borrarse) revoca la autorización de esa agencia.
-- Una reactivación posterior no la devuelve: la cuidadora tiene que volver a autorizar (igual que Wallet en la 192).
CREATE OR REPLACE FUNCTION public.app_care_photo_revoke_on_work_end()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Termina la relación de la pareja ANTERIOR si deja de estar activa o si la fila pasa a otra persona u organización
    -- (revisión L1). Si antes ya no estaba activa, sus autorizaciones se revocaron entonces.
    IF OLD.status IS DISTINCT FROM 'active' THEN RETURN NULL; END IF;
    IF NEW.status = 'active' AND NEW.worker_id = OLD.worker_id AND NEW.organization_id = OLD.organization_id THEN RETURN NULL; END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.organization_worker_memberships m
              WHERE m.worker_id = OLD.worker_id AND m.organization_id = OLD.organization_id AND m.status = 'active') THEN
    RETURN NULL;
  END IF;
  UPDATE public.care_profile_photo_grants SET revoked_at = now(), revoke_reason = 'WORK_RELATIONSHIP_ENDED'
   WHERE worker_id = OLD.worker_id AND organization_id = OLD.organization_id AND revoked_at IS NULL;
  IF FOUND THEN
    INSERT INTO public.caregiver_profile_photo_events (worker_id, actor_user_id, organization_id, event)
    VALUES (OLD.worker_id, NULLIF(current_setting('app.current_user_id', true), '')::uuid, OLD.organization_id, 'CARE_REVOKED');
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS organization_worker_memberships_revoke_profile_photo ON public.organization_worker_memberships;
CREATE TRIGGER organization_worker_memberships_revoke_profile_photo
  AFTER UPDATE OF status, worker_id, organization_id OR DELETE ON public.organization_worker_memberships
  FOR EACH ROW EXECUTE FUNCTION public.app_care_photo_revoke_on_work_end();

-- 4. Permisos: solo app_runtime ejecuta las funciones de entrada (self_worker solo devuelve la ficha de quien llama,
--    la usa el backend para la clave del archivo); el registro y el interruptor interno, nadie --------------------------------
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.app_profile_photo_log(uuid, text, uuid, uuid)', 'public.app_profile_photo_log_view(uuid, text, uuid, uuid)',
    'public.app_profile_photo_require_enabled()', 'public.app_profile_photo_self_worker_any()',
    'public.app_profile_photo_upload_check()',
    'public.app_profile_photo_self_worker()', 'public.app_profile_photo_me()',
    'public.app_profile_photo_set(text, text, integer, integer, integer)', 'public.app_profile_photo_delete()',
    'public.app_network_cg_photo_share(uuid, boolean)', 'public.app_network_cg_photo_shares()',
    'public.app_network_org_application_photo(uuid)', 'public.app_care_worker_profile_photo(uuid)',
    'public.app_care_photo_grants_me()', 'public.app_care_photo_grant_set(uuid, boolean)',
    'public.app_care_photo_revoke_on_work_end()', 'public.app_profile_photo_events_append_only()']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    FOREACH f IN ARRAY ARRAY[
      'public.app_profile_photo_self_worker()', 'public.app_profile_photo_upload_check()', 'public.app_profile_photo_me()',
      'public.app_profile_photo_set(text, text, integer, integer, integer)',
      'public.app_profile_photo_delete()', 'public.app_network_cg_photo_share(uuid, boolean)',
      'public.app_network_cg_photo_shares()', 'public.app_network_org_application_photo(uuid)',
      'public.app_care_worker_profile_photo(uuid)', 'public.app_care_photo_grants_me()',
      'public.app_care_photo_grant_set(uuid, boolean)']
    LOOP
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_runtime', f);
    END LOOP;
  END IF;
END $$;

-- 5. Comprobación final ---------------------------------------------------------------------------------------------
DO $$
BEGIN
  IF (SELECT enabled FROM public.platform_feature_switches WHERE code = 'CAREGIVER_PROFILE_PHOTO') IS NULL THEN
    RAISE EXCEPTION '219 final check: falta el interruptor CAREGIVER_PROFILE_PHOTO';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') AND (
       has_table_privilege('app_runtime', 'public.caregiver_profile_photos', 'SELECT')
    OR has_table_privilege('app_runtime', 'public.network_application_photo_shares', 'SELECT')
    OR has_table_privilege('app_runtime', 'public.caregiver_profile_photo_events', 'SELECT')
    OR has_table_privilege('app_runtime', 'public.care_profile_photo_grants', 'SELECT')
    OR has_function_privilege('app_runtime', 'public.app_profile_photo_log(uuid, text, uuid, uuid)', 'EXECUTE')
    OR has_function_privilege('app_runtime', 'public.app_profile_photo_log_view(uuid, text, uuid, uuid)', 'EXECUTE')) THEN
    RAISE EXCEPTION '219 final check: app_runtime no debe leer las tablas de la foto ni registrar eventos directamente';
  END IF;
END $$;
