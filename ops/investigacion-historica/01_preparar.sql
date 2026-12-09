-- Investigación histórica de evidencia de servicio — PREPARACIÓN (9-dic-2026, revisión del 9-dic tarde). NO EJECUTADO.
-- Requiere la autorización expresa de Rafa. Lo ejecuta investigar.mjs DENTRO de una única transacción que SIEMPRE
-- termina en ROLLBACK: los roles, el esquema y la función existen solo dentro de esa transacción, ninguna otra sesión
-- puede verlos ni usarlos, y nada llega a confirmarse. Si la sesión se interrumpe, PostgreSQL deshace la transacción.
--
--   etnara_inv_owner   NOLOGIN, BYPASSRLS, solo SELECT en las 13 tablas leídas. Es el dueño de la función.
--                      BYPASSRLS es necesario: los conteos cruzan todas las organizaciones y tres de las tablas tienen
--                      FORCE ROW LEVEL SECURITY. No puede iniciar sesión ni escribir nada.
--   etnara_inv_reader  NOLOGIN, sin BYPASSRLS, sin ningún privilegio sobre tablas: solo EXECUTE de la función. La
--                      consulta se hace con SET LOCAL ROLE etnara_inv_reader: los permisos que cuentan son los suyos.
-- Ningún rol tiene contraseña ni puede iniciar sesión: no hay credencial que revocar.

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('etnara_inv_owner', 'etnara_inv_reader')) THEN
    RAISE EXCEPTION 'Ya existen roles etnara_inv_* confirmados: no debería ocurrir; revisar y ejecutar 03_eliminar.sql';
  END IF;
END $$;

CREATE ROLE etnara_inv_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION BYPASSRLS;
CREATE ROLE etnara_inv_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;

CREATE SCHEMA etnara_inv AUTHORIZATION etnara_inv_owner;
REVOKE ALL ON SCHEMA etnara_inv FROM PUBLIC;
GRANT USAGE ON SCHEMA etnara_inv TO etnara_inv_reader;

GRANT USAGE ON SCHEMA public TO etnara_inv_owner;
GRANT SELECT ON public.organizations, public.organization_memberships, public.users, public.verification_events,
  public.verification_overrides, public.assignments, public.assignment_removal_audit, public.shifts,
  public.shift_attention_closures, public.care_events, public.attendance_punches, public.organization_features,
  public.audit_log TO etnara_inv_owner;
