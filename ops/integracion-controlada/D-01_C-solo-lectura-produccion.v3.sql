-- ETNARA Care · Consultas de SOLO LECTURA preparadas para autorización (NO EJECUTADAS).
-- Preparado: 2026-12-13. Ninguna se ha ejecutado contra producción.
-- v3 (Claude, 13-dic): copia literal de la v2 revisada por los auditores A y B; solo cambia el resultado esperado de
--        R3 porque #347 (migración 211) ya está en producción. Ningún otro bloque cambia.
-- Quién: Rafa o la persona que él designe, con el rol administrador de la base de Railway
--        (servicio etnara-care-staging-db). Nunca con app_runtime.
-- Cómo: psql desde dentro de la red privada de Railway, con
--        PGOPTIONS='-c default_transaction_read_only=on'
--        y pegando cada bloque por separado. Cada bloque abre una transacción
--        READ ONLY y termina en ROLLBACK: no puede escribir aunque se pegue mal.
-- Qué devuelven: solo recuentos y nombres de roles. Ningún nombre, correo ni dato clínico.
-- v2 (tras dictamen del auditor A, O-A1): cada bloque fija row_security = off. Con un rol que
--        no salta la RLS, el bloque FALLA («query would be affected by row-level security
--        policy») en vez de devolver ceros falsos. Si sale ese error, se usa otro rol; nunca se
--        leen los ceros como buena noticia. Con superusuario o BYPASSRLS, mismos números.
-- Probadas en laboratorio (PostgreSQL 16, datos ficticios): ver ../evidencias/consultas-lab.txt

-------------------------------------------------------------------------------
-- R1 · Quién soy y qué atributos tienen los roles (comprobación de Railway 6 y 7a)
--      Responde: ¿el administrador de la base es superusuario o tiene BYPASSRLS?
--      ¿app_runtime está sin superusuario y sin BYPASSRLS?
-------------------------------------------------------------------------------
BEGIN TRANSACTION READ ONLY; SET LOCAL row_security = off;
SET LOCAL statement_timeout = '15s';
SELECT current_user, session_user, current_setting('server_version') AS version_pg;
SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin,
       rolvaliduntil
FROM pg_roles
WHERE rolname IN (current_user, 'app_runtime', 'postgres')
ORDER BY rolname;
ROLLBACK;

-------------------------------------------------------------------------------
-- R2 · Con qué usuario se conecta de verdad la API (comprobación de Railway 7b)
--      Mira las conexiones vivas a esta base. No muestra contraseñas ni consultas.
--      Esperado: la API conectada como app_runtime. Si aparece el rol administrador
--      con application_name vacío o de Node desde la IP privada de la API,
--      la API está usando la credencial que salta RLS (relacionado con B-024).
-------------------------------------------------------------------------------
BEGIN TRANSACTION READ ONLY; SET LOCAL row_security = off;
SET LOCAL statement_timeout = '15s';
SELECT usename, application_name, client_addr, state, count(*) AS conexiones
FROM pg_stat_activity
WHERE datname = current_database() AND pid <> pg_backend_pid()
GROUP BY 1, 2, 3, 4
ORDER BY conexiones DESC;
ROLLBACK;

-------------------------------------------------------------------------------
-- R3 · Estado de migraciones antes de cualquier despliegue
--      Esperado (v3, 13-dic tras desplegar #347): última = 211_push_cleanup_inactive_reason.sql
--      (main 000af9c), total = 194 y ninguna de 199, 200 ni 210.
-------------------------------------------------------------------------------
BEGIN TRANSACTION READ ONLY; SET LOCAL row_security = off;
SELECT max(filename) AS ultima, count(*) AS total,
       count(*) FILTER (WHERE filename LIKE '199\_%' OR filename LIKE '200\_%' OR filename LIKE '210\_%') AS de_las_correcciones
FROM schema_migrations;
ROLLBACK;

-------------------------------------------------------------------------------
-- R4 · Control de visibilidad (para saber si los conteos de abajo son fiables)
--      Si el rol no ve las filas por RLS, los conteos saldrían 0 sin avisar.
--      filas_visibles debe ser parecido a estimacion_catalogo.
-------------------------------------------------------------------------------
BEGIN TRANSACTION READ ONLY; SET LOCAL row_security = off;
SELECT 'timesheets' AS tabla, (SELECT count(*) FROM timesheets) AS filas_visibles,
       (SELECT reltuples::bigint FROM pg_class WHERE oid = 'public.timesheets'::regclass) AS estimacion_catalogo
UNION ALL
SELECT 'organization_memberships', (SELECT count(*) FROM organization_memberships),
       (SELECT reltuples::bigint FROM pg_class WHERE oid = 'public.organization_memberships'::regclass);
ROLLBACK;

-------------------------------------------------------------------------------
-- K1 · Conteo de impacto B-007 (O-11): hojas de horas ya existentes que vienen de
--      un ponche retrodatado o adelantado, o con minutos registrados por encima
--      del turno + 30 min. El parche 200 NO recorta las ya existentes.
--      Ejecutar ANTES de desplegar B-007. Si pending/disputed > 0, revisión manual
--      antes de aprobarlas (decisión de Rafa).
-------------------------------------------------------------------------------
BEGIN TRANSACTION READ ONLY; SET LOCAL row_security = off;
SET LOCAL statement_timeout = '30s';
SELECT t.status,
       count(*) AS hojas,
       count(DISTINCT t.organization_id) AS agencias,
       sum(GREATEST(t.recorded_minutes
             - ceil(extract(epoch FROM (s.scheduled_end - s.scheduled_start)) / 60), 0))::bigint
         AS minutos_por_encima_del_turno,
       sum(COALESCE(t.pay_amount_cents, 0))::bigint  AS pago_guardado_cents,
       sum(COALESCE(t.bill_amount_cents, 0))::bigint AS factura_guardada_cents
FROM timesheets t
JOIN shifts s ON s.id = t.shift_id AND s.organization_id = t.organization_id
WHERE t.check_in_at < s.scheduled_start - interval '2 hours'
   OR t.recorded_minutes > ceil(extract(epoch FROM (s.scheduled_end - s.scheduled_start)) / 60) + 30
GROUP BY t.status
ORDER BY t.status;
ROLLBACK;

-------------------------------------------------------------------------------
-- K1b · Complemento de K1 (O-11, S18 de A): hojas ya APROBADAS antes de la 200
--      con más minutos aprobados que registrados. Tras la 200, la factura sale
--      con tope pero el cierre de nómina sigue pagando lo aprobado.
-------------------------------------------------------------------------------
BEGIN TRANSACTION READ ONLY; SET LOCAL row_security = off;
SET LOCAL statement_timeout = '30s';
SELECT count(*) AS hojas_aprobadas_por_encima_de_lo_registrado,
       count(DISTINCT organization_id) AS agencias,
       sum(approved_minutes - recorded_minutes)::bigint AS minutos_de_mas
FROM timesheets
WHERE status = 'approved' AND approved_minutes > recorded_minutes;
ROLLBACK;

-------------------------------------------------------------------------------
-- K2 · Conteo de impacto B-008 (O-7): filas que cambiaría el relleno de la 210.
--      Reproduce en solo lectura las dos condiciones de la migración 210 (§8),
--      sin crear funciones. Ejecutar ANTES de desplegar B-008 y avisar a las
--      agencias afectadas (solo recuentos por agencia, sin nombres).
-------------------------------------------------------------------------------
BEGIN TRANSACTION READ ONLY; SET LOCAL row_security = off;
SET LOCAL statement_timeout = '30s';
WITH standing AS (
  SELECT om.id AS membership_id,
         om.status = 'active' AND (
           EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                   WHERE ur.organization_membership_id = om.id AND ur.organization_id = om.organization_id
                     AND r.code IN ('ORGANIZATION_ADMIN', 'SUPERVISOR'))
           OR EXISTS (SELECT 1 FROM workers w
                      JOIN organization_worker_memberships owm ON owm.worker_id = w.id
                      WHERE w.user_id = om.user_id AND owm.organization_id = om.organization_id
                        AND owm.status = 'active'
                        AND upper(coalesce(owm.internal_role, '')) IN ('SUPERVISOR', 'ADMIN', 'ADMINISTRATOR'))
         ) AS has_standing
  FROM organization_memberships om
),
a_archivar AS (   -- §8 primer bloque: administraciones de hogar sin rol de gestión
  SELECT eaa.organization_id, eaa.id
  FROM establishment_admin_assignments eaa
  JOIN standing st ON st.membership_id = eaa.organization_membership_id
  WHERE eaa.archived_at IS NULL AND NOT st.has_standing
),
huerfanas AS (    -- §8 segundo bloque: membresías de excuidadoras o familiares sin vínculo activo
  SELECT om.organization_id, om.id
  FROM organization_memberships om
  WHERE om.status = 'active'
    AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                    WHERE ur.organization_membership_id = om.id AND ur.organization_id = om.organization_id
                      AND r.code IN ('ORGANIZATION_ADMIN', 'SUPERVISOR'))
    AND NOT EXISTS (SELECT 1 FROM workers w JOIN organization_worker_memberships owm ON owm.worker_id = w.id
                    WHERE w.user_id = om.user_id AND owm.organization_id = om.organization_id AND owm.status = 'active')
    AND NOT EXISTS (SELECT 1 FROM family_relationships fr
                    WHERE fr.user_id = om.user_id AND fr.organization_id = om.organization_id AND fr.status = 'active')
    AND (EXISTS (SELECT 1 FROM workers w JOIN organization_worker_memberships owm ON owm.worker_id = w.id
                 WHERE w.user_id = om.user_id AND owm.organization_id = om.organization_id AND owm.status <> 'active')
         OR EXISTS (SELECT 1 FROM family_relationships fr
                    WHERE fr.user_id = om.user_id AND fr.organization_id = om.organization_id AND fr.status <> 'active'))
)
SELECT 'administraciones_de_hogar_a_archivar' AS cambio, count(*) AS filas, count(DISTINCT organization_id) AS agencias FROM a_archivar
UNION ALL
SELECT 'membresias_a_revocar', count(*), count(DISTINCT organization_id) FROM huerfanas;
ROLLBACK;

-------------------------------------------------------------------------------
-- K2b · v3 (O-B4 y O-B5 del auditor B). Desglose por agencia de las DOS cosas que cambia
--       la 210, con filas y PERSONAS distintas, y separando en las administraciones de hogar
--       a quien sigue trabajando (membresía activa con relación de cuidador activa: la 210
--       también le quita el hogar si su cargo interno no es SUPERVISOR/ADMIN/ADMINISTRATOR)
--       de exempleados. Solo ids de agencia y recuentos. Ejecutar si K2 > 0.
-------------------------------------------------------------------------------
BEGIN TRANSACTION READ ONLY; SET LOCAL row_security = off;
SET LOCAL statement_timeout = '30s';
WITH standing AS (
  SELECT om.id AS membership_id, om.organization_id, om.user_id, om.status,
         om.status = 'active' AND (
           EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                   WHERE ur.organization_membership_id = om.id AND ur.organization_id = om.organization_id
                     AND r.code IN ('ORGANIZATION_ADMIN', 'SUPERVISOR'))
           OR EXISTS (SELECT 1 FROM workers w
                      JOIN organization_worker_memberships owm ON owm.worker_id = w.id
                      WHERE w.user_id = om.user_id AND owm.organization_id = om.organization_id
                        AND owm.status = 'active'
                        AND upper(coalesce(owm.internal_role, '')) IN ('SUPERVISOR', 'ADMIN', 'ADMINISTRATOR'))
         ) AS has_standing,
         EXISTS (SELECT 1 FROM workers w JOIN organization_worker_memberships owm ON owm.worker_id = w.id
                 WHERE w.user_id = om.user_id AND owm.organization_id = om.organization_id AND owm.status = 'active') AS owm_activa
  FROM organization_memberships om
),
a_archivar AS (
  SELECT eaa.organization_id, st.user_id,
         CASE WHEN st.status = 'active' AND st.owm_activa THEN 'personal_en_funciones' ELSE 'exempleado_o_sin_vinculo' END AS situacion
  FROM establishment_admin_assignments eaa
  JOIN standing st ON st.membership_id = eaa.organization_membership_id
  WHERE eaa.archived_at IS NULL AND NOT st.has_standing
),
huerfanas AS (
  SELECT om.organization_id, om.user_id
  FROM organization_memberships om
  WHERE om.status = 'active'
    AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                    WHERE ur.organization_membership_id = om.id AND ur.organization_id = om.organization_id
                      AND r.code IN ('ORGANIZATION_ADMIN', 'SUPERVISOR'))
    AND NOT EXISTS (SELECT 1 FROM workers w JOIN organization_worker_memberships owm ON owm.worker_id = w.id
                    WHERE w.user_id = om.user_id AND owm.organization_id = om.organization_id AND owm.status = 'active')
    AND NOT EXISTS (SELECT 1 FROM family_relationships fr
                    WHERE fr.user_id = om.user_id AND fr.organization_id = om.organization_id AND fr.status = 'active')
    AND (EXISTS (SELECT 1 FROM workers w JOIN organization_worker_memberships owm ON owm.worker_id = w.id
                 WHERE w.user_id = om.user_id AND owm.organization_id = om.organization_id AND owm.status <> 'active')
         OR EXISTS (SELECT 1 FROM family_relationships fr
                    WHERE fr.user_id = om.user_id AND fr.organization_id = om.organization_id AND fr.status <> 'active'))
)
SELECT organization_id, 'administracion_de_hogar_a_archivar' AS cambio, situacion,
       count(*) AS filas, count(DISTINCT user_id) AS personas
FROM a_archivar GROUP BY organization_id, situacion
UNION ALL
SELECT organization_id, 'membresia_a_revocar', 'exempleado_o_exfamiliar', count(*), count(DISTINCT user_id)
FROM huerfanas GROUP BY organization_id
ORDER BY 1, 2, 3;
ROLLBACK;

-------------------------------------------------------------------------------
-- K2c · (O-B5) Cargos internos de quienes siguen trabajando y perderían la administración
--       de hogar. Un cargo como «Supervisora» o «Coordinadora» no cuenta para la 210.
--       Solo el texto del cargo y recuentos. Sirve para decidir antes de desplegar.
-------------------------------------------------------------------------------
BEGIN TRANSACTION READ ONLY; SET LOCAL row_security = off;
SET LOCAL statement_timeout = '30s';
WITH standing AS (
  SELECT om.id AS membership_id, om.organization_id, om.user_id, om.status,
         om.status = 'active' AND (
           EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                   WHERE ur.organization_membership_id = om.id AND ur.organization_id = om.organization_id
                     AND r.code IN ('ORGANIZATION_ADMIN', 'SUPERVISOR'))
           OR EXISTS (SELECT 1 FROM workers w
                      JOIN organization_worker_memberships owm ON owm.worker_id = w.id
                      WHERE w.user_id = om.user_id AND owm.organization_id = om.organization_id
                        AND owm.status = 'active'
                        AND upper(coalesce(owm.internal_role, '')) IN ('SUPERVISOR', 'ADMIN', 'ADMINISTRATOR'))
         ) AS has_standing,
         EXISTS (SELECT 1 FROM workers w JOIN organization_worker_memberships owm ON owm.worker_id = w.id
                 WHERE w.user_id = om.user_id AND owm.organization_id = om.organization_id AND owm.status = 'active') AS owm_activa
  FROM organization_memberships om
),
a_archivar AS (
  SELECT eaa.organization_id, st.user_id,
         CASE WHEN st.status = 'active' AND st.owm_activa THEN 'personal_en_funciones' ELSE 'exempleado_o_sin_vinculo' END AS situacion
  FROM establishment_admin_assignments eaa
  JOIN standing st ON st.membership_id = eaa.organization_membership_id
  WHERE eaa.archived_at IS NULL AND NOT st.has_standing
),
huerfanas AS (
  SELECT om.organization_id, om.user_id
  FROM organization_memberships om
  WHERE om.status = 'active'
    AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                    WHERE ur.organization_membership_id = om.id AND ur.organization_id = om.organization_id
                      AND r.code IN ('ORGANIZATION_ADMIN', 'SUPERVISOR'))
    AND NOT EXISTS (SELECT 1 FROM workers w JOIN organization_worker_memberships owm ON owm.worker_id = w.id
                    WHERE w.user_id = om.user_id AND owm.organization_id = om.organization_id AND owm.status = 'active')
    AND NOT EXISTS (SELECT 1 FROM family_relationships fr
                    WHERE fr.user_id = om.user_id AND fr.organization_id = om.organization_id AND fr.status = 'active')
    AND (EXISTS (SELECT 1 FROM workers w JOIN organization_worker_memberships owm ON owm.worker_id = w.id
                 WHERE w.user_id = om.user_id AND owm.organization_id = om.organization_id AND owm.status <> 'active')
         OR EXISTS (SELECT 1 FROM family_relationships fr
                    WHERE fr.user_id = om.user_id AND fr.organization_id = om.organization_id AND fr.status <> 'active'))
)
SELECT coalesce(owm.internal_role, '(sin cargo)') AS cargo_interno,
       count(DISTINCT aa.user_id) AS personas, count(DISTINCT aa.organization_id) AS agencias
FROM a_archivar aa
JOIN workers w ON w.user_id = aa.user_id
JOIN organization_worker_memberships owm ON owm.worker_id = w.id AND owm.organization_id = aa.organization_id AND owm.status = 'active'
WHERE aa.situacion = 'personal_en_funciones'
GROUP BY 1 ORDER BY 2 DESC;
ROLLBACK;

-------------------------------------------------------------------------------
-- K3 · Informativo B-008/A-006: turnos futuros que hoy cuentan como cubiertos
--      y que tras la 210 aparecerán «sin cubrir» (la cuidadora aceptada ya no
--      está activa y nadie más los cubre). La 210 no cambia estos datos ni
--      envía avisos por ellos; solo cambia cómo se muestran.
-------------------------------------------------------------------------------
BEGIN TRANSACTION READ ONLY; SET LOCAL row_security = off;
SET LOCAL statement_timeout = '30s';
SELECT count(DISTINCT s.id) AS turnos_futuros_que_pasan_a_sin_cubrir,
       count(DISTINCT s.organization_id) AS agencias
FROM shifts s
JOIN assignments a ON a.shift_id = s.id AND a.organization_id = s.organization_id AND a.response_status = 'accepted'
JOIN organization_worker_memberships owm ON owm.id = a.organization_worker_membership_id AND owm.organization_id = a.organization_id
WHERE s.scheduled_start > now() AND s.status IN ('unassigned', 'confirmed')
  AND owm.status <> 'active'
  AND NOT EXISTS (SELECT 1 FROM assignments o
                  JOIN organization_worker_memberships ow2 ON ow2.id = o.organization_worker_membership_id AND ow2.organization_id = o.organization_id
                  WHERE o.shift_id = s.id AND o.organization_id = s.organization_id
                    AND o.response_status = 'accepted' AND ow2.status = 'active');
ROLLBACK;

-------------------------------------------------------------------------------
-- K4 · B-004: cuántas cuentas quedarán obligadas al segundo factor al encender
--      MFA_ENFORCEMENT=on (plataforma + ORGANIZATION_ADMIN activos). Sirve para
--      el paso «cada administrador tiene un correo que lee». Solo recuentos.
-------------------------------------------------------------------------------
BEGIN TRANSACTION READ ONLY; SET LOCAL row_security = off;
SELECT (SELECT count(*) FROM platform_admins WHERE revoked_at IS NULL) AS cuentas_plataforma,  -- v2 (O-A4): solo vigentes
       (SELECT count(DISTINCT om.user_id)
          FROM organization_memberships om
          JOIN user_roles ur ON ur.organization_membership_id = om.id AND ur.organization_id = om.organization_id
          JOIN roles r ON r.id = ur.role_id
         WHERE om.status = 'active' AND r.code = 'ORGANIZATION_ADMIN') AS administradores_de_agencia;
ROLLBACK;

-------------------------------------------------------------------------------
-- K4b · B-004 (O-A3 del auditor A): de las personas que quedarán obligadas, cuántas
--       NO tienen correo. Sin correo no pueden inscribirse (MFA_EMAIL_REQUIRED) y con
--       MFA_ENFORCEMENT=on se quedarían sin acceso administrativo. Si sin_correo > 0,
--       resolverlo antes de encender on.
-------------------------------------------------------------------------------
BEGIN TRANSACTION READ ONLY; SET LOCAL row_security = off;
WITH priv AS (
  SELECT user_id FROM platform_admins WHERE revoked_at IS NULL
  UNION
  SELECT om.user_id
    FROM organization_memberships om
    JOIN user_roles ur ON ur.organization_membership_id = om.id
    JOIN roles r ON r.id = ur.role_id
   WHERE om.status = 'active' AND r.code = 'ORGANIZATION_ADMIN'
)
SELECT count(*) AS obligadas,
       count(*) FILTER (WHERE u.email IS NULL OR btrim(u.email) = '') AS sin_correo
  FROM priv JOIN users u ON u.id = priv.user_id;
ROLLBACK;

-------------------------------------------------------------------------------
-- K1c · B-007 (O-A7 del auditor A): regla EXACTA de la 200. Minutos registrados que la
--       200 no pagaría (fuera de [inicio − 15 min, fin + 15 min]), por estado. Dimensiona
--       O-11 mejor que K1, que es una aproximación.
-------------------------------------------------------------------------------
BEGIN TRANSACTION READ ONLY; SET LOCAL row_security = off;
SET LOCAL statement_timeout = '30s';
WITH v AS (
  SELECT t.status, t.organization_id, t.recorded_minutes,
         GREATEST(1, round(extract(epoch FROM (
             LEAST(t.check_out_at, s.scheduled_end + interval '15 minutes')
           - GREATEST(t.check_in_at, s.scheduled_start - interval '15 minutes'))) / 60)::integer) AS minutos_pagables_200
  FROM timesheets t
  JOIN shifts s ON s.id = t.shift_id AND s.organization_id = t.organization_id
)
SELECT status, count(*) AS hojas, count(DISTINCT organization_id) AS agencias,
       sum(recorded_minutes - minutos_pagables_200)::bigint AS minutos_que_la_200_no_pagaria
FROM v WHERE recorded_minutes > minutos_pagables_200
GROUP BY status ORDER BY status;
ROLLBACK;
