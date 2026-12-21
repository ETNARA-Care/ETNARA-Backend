-- 228 · Solicitudes de demostración del sitio etnaracare.com (formulario público).
--
-- Número 228 reservado en el mismo PR que añade este archivo (212–227 y 300–302 en uso o reservados por otras ramas).
--
-- Qué añade: una tabla aislada (sin organization_id, fuera de los datos de las agencias) y tres funciones.
-- app_runtime NO recibe ningún privilegio sobre la tabla: no puede leerla, cambiarla ni borrarla. Solo puede
-- ejecutar las funciones, que validan longitudes, aplican un tope global diario y borran lo que tenga más de 12 meses.
-- La aplicación no lee la tabla: el aviso llega por correo a ETNARA. Central no tiene pantalla ni política.
-- Única lectura posible: la tercera función entrega, para reintentar el aviso, las solicitudes que siguen SIN avisar
-- (como mucho 10 por llamada, 12 intentos por solicitud, 7 días). Una solicitud ya avisada no vuelve a salir de la base.
--
-- Datos: nombre, organización, teléfono, correo opcional y un mensaje libre de quien pide la demostración.
-- No guarda dirección de red, agente de usuario ni ningún dato de personas atendidas.
-- Riesgo: bajo (objetos nuevos; no toca tablas ni funciones existentes). Reversión: ops/228_demo_requests.rollback.sql

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    RAISE EXCEPTION 'app_runtime role missing: refusing to apply 228 without the restricted runtime role';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.demo_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  contact_name text NOT NULL CHECK (char_length(contact_name) BETWEEN 1 AND 120),
  organization_name text NOT NULL CHECK (char_length(organization_name) BETWEEN 1 AND 160),
  phone text NOT NULL CHECK (char_length(phone) BETWEEN 1 AND 30),
  email text CHECK (email IS NULL OR (char_length(email) BETWEEN 3 AND 254 AND email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')),
  team_size text NOT NULL CHECK (char_length(team_size) BETWEEN 1 AND 40),
  organization_type text NOT NULL CHECK (char_length(organization_type) BETWEEN 1 AND 60),
  plan_interest text CHECK (plan_interest IS NULL OR char_length(plan_interest) BETWEEN 1 AND 60),
  message text CHECK (message IS NULL OR char_length(message) BETWEEN 1 AND 1000),
  founding_program boolean NOT NULL DEFAULT false,
  notified_at timestamptz,
  notify_attempts integer NOT NULL DEFAULT 0 CHECK (notify_attempts BETWEEN 0 AND 12),
  last_notify_attempt_at timestamptz
);

CREATE INDEX IF NOT EXISTS demo_requests_created_idx ON public.demo_requests (created_at DESC);
CREATE INDEX IF NOT EXISTS demo_requests_unnotified_idx ON public.demo_requests (created_at) WHERE notified_at IS NULL;

ALTER TABLE public.demo_requests ENABLE ROW LEVEL SECURITY;
-- Sin políticas a propósito: aunque un día alguien concediera un privilegio por error, RLS no dejaría ver ni tocar
-- filas. No se usa FORCE porque las dos funciones corren como el dueño de la tabla y deben funcionar también si
-- ese dueño no es superusuario.
REVOKE ALL ON TABLE public.demo_requests FROM PUBLIC;
REVOKE ALL ON TABLE public.demo_requests FROM app_runtime;

-- Alta de una solicitud. Tope global de 300 en 24 h (además de los límites por dirección del servidor), para que
-- una avalancha no llene la tabla. Devuelve el id; no devuelve ningún dato de otras solicitudes.
CREATE OR REPLACE FUNCTION public.app_public_demo_request_create(
  p_contact_name text, p_organization_name text, p_phone text, p_email text, p_team_size text,
  p_organization_type text, p_plan_interest text, p_message text, p_founding_program boolean)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE v_id uuid; v_recent integer;
BEGIN
  DELETE FROM public.demo_requests WHERE created_at < now() - interval '12 months';
  SELECT count(*)::integer INTO v_recent FROM public.demo_requests WHERE created_at > now() - interval '24 hours';
  IF v_recent >= 300 THEN RAISE EXCEPTION 'DEMO_REQUESTS_DAILY_CAP' USING ERRCODE = 'P0001'; END IF;
  INSERT INTO public.demo_requests (contact_name, organization_name, phone, email, team_size, organization_type,
                                    plan_interest, message, founding_program)
  VALUES (btrim(p_contact_name), btrim(p_organization_name), btrim(p_phone), nullif(btrim(coalesce(p_email, '')), ''),
          btrim(p_team_size), btrim(p_organization_type), nullif(btrim(coalesce(p_plan_interest, '')), ''),
          nullif(btrim(coalesce(p_message, '')), ''), coalesce(p_founding_program, false))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- Marca una solicitud como avisada por correo. Idempotente; no revela si el id existe.
CREATE OR REPLACE FUNCTION public.app_public_demo_request_mark_notified(p_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  UPDATE public.demo_requests SET notified_at = now() WHERE id = p_id AND notified_at IS NULL;
$$;

-- Reintento del aviso: toma las solicitudes sin avisar (creadas hace más de 10 minutos y menos de 7 días, con menos
-- de 12 intentos y sin intento en los últimos 50 minutos), les suma un intento y las devuelve para enviar el correo.
-- SKIP LOCKED: dos procesos a la vez no toman la misma. Es la única vía por la que la aplicación lee solicitudes.
CREATE OR REPLACE FUNCTION public.app_public_demo_request_claim_unnotified()
RETURNS TABLE (id uuid, contact_name text, organization_name text, phone text, email text, team_size text,
               organization_type text, plan_interest text, message text, founding_program boolean)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  UPDATE public.demo_requests d
     SET notify_attempts = d.notify_attempts + 1, last_notify_attempt_at = now()
   WHERE d.id IN (
     SELECT q.id FROM public.demo_requests q
      WHERE q.notified_at IS NULL
        AND q.created_at < now() - interval '10 minutes'
        AND q.created_at > now() - interval '7 days'
        AND q.notify_attempts < 12
        AND (q.last_notify_attempt_at IS NULL OR q.last_notify_attempt_at < now() - interval '50 minutes')
      ORDER BY q.created_at
      LIMIT 10
      FOR UPDATE SKIP LOCKED)
  RETURNING d.id, d.contact_name, d.organization_name, d.phone, d.email, d.team_size, d.organization_type,
            d.plan_interest, d.message, d.founding_program;
$$;

REVOKE ALL ON FUNCTION public.app_public_demo_request_create(text, text, text, text, text, text, text, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_public_demo_request_mark_notified(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_public_demo_request_create(text, text, text, text, text, text, text, text, boolean) TO app_runtime;
GRANT EXECUTE ON FUNCTION public.app_public_demo_request_mark_notified(uuid) TO app_runtime;
REVOKE ALL ON FUNCTION public.app_public_demo_request_claim_unnotified() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_public_demo_request_claim_unnotified() TO app_runtime;
