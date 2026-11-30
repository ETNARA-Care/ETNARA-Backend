-- 186 · Hogares: ETNARA Central no puede leer ni escribir los datos personales de los hogares.
--
-- Hallazgo (auditoría final de seguridad de Hogares, 30-nov): las tablas de Hogares con datos personales (170–176)
-- tienen en su política de lectura «… OR app_is_superadmin()», y no tienen la barrera restrictiva platform_phi_deny que
-- sí tienen las demás tablas con datos personales (078, 088, 107). En contexto de plataforma, ETNARA Central podía leer
-- ponches (con distancia y precisión GPS), consentimientos de geolocalización, asignaciones de residentes, traslados de
-- habitación, sustituciones, alertas, revisiones, correcciones, intentos de código y el horario de cada persona.
-- Ningún endpoint de Central las lee hoy: es defensa en profundidad.
--
-- Cambio: la misma barrera restrictiva de siempre (078) en esas 11 tablas. Una política RESTRICTIVE se combina con
-- AND con las permisivas, así que en contexto de plataforma no queda ninguna fila visible ni modificable, aunque la
-- política permisiva diga «OR app_is_superadmin()».
--
-- Se mantiene, sin cambios:
--   - la administración del hogar, la supervisión y el propio cuidador (app_is_superadmin() es falso en su sesión);
--   - los accesos operativos legítimos de Central: interruptores (organization_features y su historial), modalidades,
--     contrato, ciclo de vida de la organización y el indicador comercial de residentes activos (177), que es una
--     función con privilegios propios que devuelve solo un número;
--   - el trabajo de asistencia y los guardas y avisos de Hogares, que son funciones con privilegios propios;
--   - agencias e independientes (no usan estas tablas).
-- No modifica estructura, datos, permisos de tabla ni otras políticas.

DO $$
DECLARE
  target_table text;
BEGIN
  FOREACH target_table IN ARRAY ARRAY[
    'attendance_punches',
    'attendance_geo_consents',
    'attendance_correction_requests',
    'attendance_reviews',
    'attendance_alerts',
    'attendance_code_attempts',
    'shift_resident_assignments',
    'shift_substitutions',
    'shift_coverage_alerts',
    'care_recipient_room_events',
    'schedule_week_shifts'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS platform_phi_deny ON %I', target_table);
    EXECUTE format(
      'CREATE POLICY platform_phi_deny ON %I AS RESTRICTIVE FOR ALL TO app_runtime USING (NOT app_is_superadmin()) WITH CHECK (NOT app_is_superadmin())',
      target_table
    );
  END LOOP;
END $$;
