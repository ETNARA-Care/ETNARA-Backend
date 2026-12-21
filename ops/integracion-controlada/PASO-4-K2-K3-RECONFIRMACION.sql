-- ETNARA Care · Paso 4 (#346, migración 210) · Reconfirmación de K2, K2b, K2c y K3 en SOLO LECTURA · 21-dic-2026
--
-- Los bloques son copia literal de K2, K2b v3, K2c y K3 de D-01_C-solo-lectura-produccion.v3.sql, que revisaron los
-- auditores A y B. La 210 de #346 ef8d266 es idéntica a la de 81c178e, sobre la que se escribieron (git diff vacío).
-- Se añade una fila R3 para comprobar que la 210 sigue sin aplicar.
--
-- Hay dos maneras de ejecutarla:
--  · Consola Data de Railway (como el 13-dic). Solo muestra la ÚLTIMA sentencia, así que se pega SOLO el SELECT
--    (desde «WITH» hasta el «;» final), una sola vez. Es una única sentencia de lectura: no llama a ninguna función
--    que escriba. Con el usuario postgres (superusuario) la RLS no filtra; no se usa app_runtime.
--  · psql: se pega el archivo completo. Abre una transacción READ ONLY, desactiva la RLS (si el rol no la salta,
--    FALLA en vez de devolver ceros) y termina en ROLLBACK.
--
-- Devuelve solo recuentos, ids de agencia y textos de cargo interno. Ningún nombre, correo ni dato clínico.

BEGIN TRANSACTION READ ONLY; SET LOCAL row_security = off; SET LOCAL statement_timeout = '30s';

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
a_archivar AS (   -- 210 §8, primer bloque
  SELECT eaa.organization_id, st.user_id,
         CASE WHEN st.status = 'active' AND st.owm_activa THEN 'personal_en_funciones' ELSE 'exempleado_o_sin_vinculo' END AS situacion
  FROM establishment_admin_assignments eaa
  JOIN standing st ON st.membership_id = eaa.organization_membership_id
  WHERE eaa.archived_at IS NULL AND NOT st.has_standing
),
huerfanas AS (    -- 210 §8, segundo bloque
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
),
k3 AS (
  SELECT DISTINCT s.id, s.organization_id
  FROM shifts s
  JOIN assignments a ON a.shift_id = s.id AND a.organization_id = s.organization_id AND a.response_status = 'accepted'
  JOIN organization_worker_memberships owm ON owm.id = a.organization_worker_membership_id AND owm.organization_id = a.organization_id
  WHERE s.scheduled_start > now() AND s.status IN ('unassigned', 'confirmed')
    AND owm.status <> 'active'
    AND NOT EXISTS (SELECT 1 FROM assignments o
                    JOIN organization_worker_memberships ow2 ON ow2.id = o.organization_worker_membership_id AND ow2.organization_id = o.organization_id
                    WHERE o.shift_id = s.id AND o.organization_id = s.organization_id
                      AND o.response_status = 'accepted' AND ow2.status = 'active')
),
salida AS (
  SELECT 1 AS orden, 'R3' AS bloque, 'migraciones: ultima | total | 210 aplicada' AS detalle,
         (SELECT max(filename) FROM schema_migrations) || ' | ' || (SELECT count(*) FROM schema_migrations)::text
           || ' | ' || (SELECT count(*) FROM schema_migrations WHERE filename LIKE '210\_%')::text AS valor
  UNION ALL
  SELECT 2, 'K2', 'administraciones_de_hogar_a_archivar (filas | agencias)',
         (SELECT count(*) FROM a_archivar)::text || ' | ' || (SELECT count(DISTINCT organization_id) FROM a_archivar)::text
  UNION ALL
  SELECT 3, 'K2', 'membresias_a_revocar (filas | agencias)',
         (SELECT count(*) FROM huerfanas)::text || ' | ' || (SELECT count(DISTINCT organization_id) FROM huerfanas)::text
  UNION ALL
  SELECT 4, 'K2b', 'agencia ' || organization_id::text || ' · administracion_de_hogar_a_archivar · ' || situacion || ' (filas | personas)',
         count(*)::text || ' | ' || count(DISTINCT user_id)::text
  FROM a_archivar GROUP BY organization_id, situacion
  UNION ALL
  SELECT 5, 'K2b', 'agencia ' || organization_id::text || ' · membresia_a_revocar · exempleado_o_exfamiliar (filas | personas)',
         count(*)::text || ' | ' || count(DISTINCT user_id)::text
  FROM huerfanas GROUP BY organization_id
  UNION ALL
  SELECT 6, 'K2c', 'cargo interno de personal en funciones que perderia el hogar: ' || coalesce(owm.internal_role, '(sin cargo)') || ' (personas | agencias)',
         count(DISTINCT aa.user_id)::text || ' | ' || count(DISTINCT aa.organization_id)::text
  FROM a_archivar aa
  JOIN workers w ON w.user_id = aa.user_id
  JOIN organization_worker_memberships owm ON owm.worker_id = w.id AND owm.organization_id = aa.organization_id AND owm.status = 'active'
  WHERE aa.situacion = 'personal_en_funciones'
  GROUP BY owm.internal_role
  UNION ALL
  SELECT 7, 'K3', 'turnos_futuros_que_pasan_a_sin_cubrir (turnos | agencias)',
         (SELECT count(*) FROM k3)::text || ' | ' || (SELECT count(DISTINCT organization_id) FROM k3)::text
)
SELECT bloque, detalle, valor FROM salida ORDER BY orden, detalle;

ROLLBACK;
