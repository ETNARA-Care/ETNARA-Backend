-- Investigación histórica de evidencia de servicio — PREPARACIÓN (9-dic-2026). NO EJECUTADO.
-- Requiere la autorización expresa de Rafa. Lo ejecuta la conexión de migraciones (administración) UNA vez, dentro de
-- una transacción. Crea dos roles temporales y una única función que devuelve conteos agregados:
--
--   etnara_inv_owner   NOLOGIN, BYPASSRLS, solo SELECT en las 13 tablas leídas. Es el dueño de la función.
--                      BYPASSRLS es necesario: los conteos cruzan todas las organizaciones y tres de las tablas tienen
--                      FORCE ROW LEVEL SECURITY. No puede iniciar sesión ni escribir nada.
--   etnara_inv_reader  LOGIN, sin BYPASSRLS, sin ningún privilegio sobre tablas: solo EXECUTE de la función.
--                      Solo lectura forzada, 1 conexión, caduca a las 2 horas, tiempos máximos por sentencia.
--
-- No se ejecuta a mano: lo ejecuta investigar.mjs dentro de su transacción, que además fija la contraseña aleatoria,
-- la caducidad y el permiso de conexión, crea la función de 02_funcion.sql y elimina todo al final (03_eliminar.sql).

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('etnara_inv_owner', 'etnara_inv_reader')) THEN
    RAISE EXCEPTION 'Ya existen los roles de investigación: ejecuta 03_eliminar.sql antes de volver a preparar';
  END IF;
END $$;

CREATE ROLE etnara_inv_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION BYPASSRLS;
CREATE ROLE etnara_inv_reader LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS
  CONNECTION LIMIT 1;
ALTER ROLE etnara_inv_reader SET default_transaction_read_only = on;
ALTER ROLE etnara_inv_reader SET statement_timeout = '30s';
ALTER ROLE etnara_inv_reader SET lock_timeout = '5s';
ALTER ROLE etnara_inv_reader SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE etnara_inv_reader SET idle_session_timeout = '300s';
ALTER ROLE etnara_inv_reader SET work_mem = '16MB';

CREATE SCHEMA etnara_inv AUTHORIZATION etnara_inv_owner;
REVOKE ALL ON SCHEMA etnara_inv FROM PUBLIC;
GRANT USAGE ON SCHEMA etnara_inv TO etnara_inv_reader;

GRANT USAGE ON SCHEMA public TO etnara_inv_owner;
GRANT SELECT ON public.organizations, public.organization_memberships, public.users, public.verification_events,
  public.verification_overrides, public.assignments, public.assignment_removal_audit, public.shifts,
  public.shift_attention_closures, public.care_events, public.attendance_punches, public.organization_features,
  public.audit_log TO etnara_inv_owner;
