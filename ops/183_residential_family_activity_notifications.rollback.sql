-- Reversión de 183 (avisos de actividades a familiares de hogares). Ejecutar como propietario de las migraciones, solo
-- con autorización expresa y junto con la versión anterior del backend. Los avisos ya creados se conservan.
BEGIN;
DROP FUNCTION IF EXISTS public.app_residential_notify_family_care_event(uuid);
DELETE FROM schema_migrations WHERE filename = '183_residential_family_activity_notifications.sql';
COMMIT;
