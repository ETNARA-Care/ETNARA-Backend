-- Reversión de 185 (reporte de incidentes en hogares). Ejecutar como propietario de las migraciones, solo con
-- autorización expresa y junto con la versión anterior del backend. Los incidentes y avisos ya creados se conservan.
BEGIN;
DROP FUNCTION IF EXISTS public.app_residential_notify_incident(uuid);
DROP FUNCTION IF EXISTS public.app_residential_incident_access(uuid);
DELETE FROM schema_migrations WHERE filename = '185_residential_incident_reporting.sql';
COMMIT;
