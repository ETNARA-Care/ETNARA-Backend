-- Reversión de 186 (barrera de ETNARA Central en las tablas de Hogares). Ejecutar como propietario de las migraciones,
-- solo con autorización expresa. Quita únicamente las 11 políticas añadidas; no toca datos ni otras políticas.
BEGIN;
DROP POLICY IF EXISTS platform_phi_deny ON attendance_punches;
DROP POLICY IF EXISTS platform_phi_deny ON attendance_geo_consents;
DROP POLICY IF EXISTS platform_phi_deny ON attendance_correction_requests;
DROP POLICY IF EXISTS platform_phi_deny ON attendance_reviews;
DROP POLICY IF EXISTS platform_phi_deny ON attendance_alerts;
DROP POLICY IF EXISTS platform_phi_deny ON attendance_code_attempts;
DROP POLICY IF EXISTS platform_phi_deny ON shift_resident_assignments;
DROP POLICY IF EXISTS platform_phi_deny ON shift_substitutions;
DROP POLICY IF EXISTS platform_phi_deny ON shift_coverage_alerts;
DROP POLICY IF EXISTS platform_phi_deny ON care_recipient_room_events;
DROP POLICY IF EXISTS platform_phi_deny ON schedule_week_shifts;
DELETE FROM schema_migrations WHERE filename = '186_residential_platform_phi_deny.sql';
COMMIT;
