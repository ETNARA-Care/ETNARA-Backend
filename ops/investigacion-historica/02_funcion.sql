-- Función única de la investigación histórica (la crea 01_preparar.sql con el rol etnara_inv_owner). NO EJECUTADO.
-- Devuelve SOLO conteos agregados por clase de organización (real, demostración, ficticia) y el número de
-- organizaciones afectadas por clase. Nunca ids, nombres, correos, notas, motivos ni contenido.
-- La clase es heurística y se informa junto con el número de organizaciones de cada clase para poder contrastarla:
--   ficticia: ningún miembro tiene un correo fuera de los dominios reservados para pruebas (RFC 2606/6761: *.example,
--             *.test, *.invalid, localhost, example.com/.org/.net) ni del dominio de demostración demo.etnara.care;
--   demostración: igual, pero con «demo» en el nombre o algún miembro de demo.etnara.care; o con miembros reales y
--             «demo» en el nombre;
--   real: el resto (en caso de duda, real: así no se esconde nada en las otras clases).
CREATE FUNCTION etnara_inv.resumen()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
WITH clase AS (
  SELECT o.id AS organization_id,
         CASE
           -- Sin ningún miembro fuera de los dominios de prueba o de demostración: ficticia o demostración.
           WHEN NOT EXISTS (SELECT 1 FROM organization_memberships m JOIN users u ON u.id = m.user_id
                             WHERE m.organization_id = o.id
                               AND u.email !~* '@([a-z0-9-]+\.)*(example|test|invalid|localhost|example\.(com|org|net)|demo\.etnara\.care)$')
             THEN CASE WHEN o.name ILIKE '%demo%' OR EXISTS (SELECT 1 FROM organization_memberships m JOIN users u ON u.id = m.user_id
                                                            WHERE m.organization_id = o.id AND u.email ILIKE '%@demo.etnara.care')
                       THEN 'demostracion' ELSE 'ficticia' END
           -- Con algún miembro real: real, salvo que el nombre diga expresamente «demo».
           WHEN o.name ILIKE '%demo%' THEN 'demostracion'
           ELSE 'real' END AS clase
  FROM organizations o
),
-- Q1 · correcciones (supervisor u «omitida») sin asignación aceptada hoy y sin un retiro auditado posterior que lo explique
q1 AS (
  SELECT c.clase, ve.event_type, count(*) AS n, count(DISTINCT ve.organization_id) AS orgs,
         min(ve.occurred_at)::date AS desde, max(ve.occurred_at)::date AS hasta
  FROM verification_events ve JOIN clase c ON c.organization_id = ve.organization_id
  WHERE ve.actor_context IN ('supervisor_override', 'omitted_visit_correction')
    AND NOT EXISTS (SELECT 1 FROM assignments a WHERE a.shift_id = ve.shift_id
                      AND a.organization_worker_membership_id = ve.organization_worker_membership_id AND a.response_status = 'accepted')
    AND NOT EXISTS (SELECT 1 FROM assignment_removal_audit r WHERE r.shift_id = ve.shift_id
                      AND r.organization_worker_membership_id = ve.organization_worker_membership_id
                      AND r.previous_response_status = 'accepted' AND r.removed_at > ve.occurred_at)
  GROUP BY 1, 2
),
-- Q2 · salidas corregidas sin entrada anterior de la misma persona en el turno
q2 AS (
  SELECT c.clase, count(*) AS n, count(DISTINCT ve.organization_id) AS orgs
  FROM verification_events ve JOIN clase c ON c.organization_id = ve.organization_id
  WHERE ve.actor_context = 'supervisor_override' AND ve.event_type = 'check_out'
    AND NOT EXISTS (SELECT 1 FROM verification_events ci WHERE ci.shift_id = ve.shift_id
                      AND ci.organization_worker_membership_id = ve.organization_worker_membership_id
                      AND ci.event_type = 'check_in' AND ci.occurred_at < ve.occurred_at)
  GROUP BY 1
),
-- Q3 · entradas corregidas en turnos cancelados o con cierre sin servicio vigente
q3 AS (
  SELECT c.clase, (s.status::text = 'cancelled') AS turno_cancelado, (cl.id IS NOT NULL) AS cerrado_sin_servicio,
         count(*) AS n, count(DISTINCT ve.organization_id) AS orgs
  FROM verification_events ve JOIN clase c ON c.organization_id = ve.organization_id
  JOIN shifts s ON s.id = ve.shift_id
  LEFT JOIN shift_attention_closures cl ON cl.shift_id = ve.shift_id AND cl.rectified_at IS NULL
  WHERE ve.actor_context = 'supervisor_override' AND ve.event_type = 'check_in'
    AND (s.status::text = 'cancelled' OR cl.id IS NOT NULL)
  GROUP BY 1, 2, 3
),
-- Q4 · retiros de asignación con evidencia de servicio de esa persona en ese turno (backend #330)
q4 AS (
  SELECT c.clase, count(*) AS n, count(DISTINCT r.organization_id) AS orgs,
         min(r.removed_at)::date AS desde, max(r.removed_at)::date AS hasta
  FROM assignment_removal_audit r JOIN clase c ON c.organization_id = r.organization_id
  WHERE EXISTS (SELECT 1 FROM verification_events ve WHERE ve.shift_id = r.shift_id
                  AND ve.organization_worker_membership_id = r.organization_worker_membership_id)
     OR EXISTS (SELECT 1 FROM care_events ce WHERE ce.shift_id = r.shift_id
                  AND ce.organization_worker_membership_id = r.organization_worker_membership_id)
     OR EXISTS (SELECT 1 FROM attendance_punches p WHERE p.shift_id = r.shift_id
                  AND p.organization_worker_membership_id = r.organization_worker_membership_id)
  GROUP BY 1
),
-- Q5 · evidencia huérfana: entradas o salidas sin ninguna asignación (de ningún estado) de esa persona en ese turno
q5 AS (
  SELECT c.clase, ve.actor_context, count(*) AS n, count(DISTINCT ve.organization_id) AS orgs
  FROM verification_events ve JOIN clase c ON c.organization_id = ve.organization_id
  WHERE NOT EXISTS (SELECT 1 FROM assignments a WHERE a.shift_id = ve.shift_id
                      AND a.organization_worker_membership_id = ve.organization_worker_membership_id)
  GROUP BY 1, 2
),
-- Q6 · ponches manuales de hogares sin asignación aceptada, en turnos cancelados o con hora posterior a su registro
q6 AS (
  SELECT c.clase,
         count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM assignments a WHERE a.shift_id = p.shift_id
                            AND a.organization_worker_membership_id = p.organization_worker_membership_id AND a.response_status = 'accepted')) AS sin_asignacion,
         count(*) FILTER (WHERE s.status::text = 'cancelled') AS turno_cancelado,
         count(*) FILTER (WHERE p.effective_at > p.created_at + interval '5 minutes') AS hora_futura,
         count(*) AS manuales, count(DISTINCT p.organization_id) AS orgs
  FROM attendance_punches p JOIN clase c ON c.organization_id = p.organization_id JOIN shifts s ON s.id = p.shift_id
  WHERE p.origin = 'manual'
  GROUP BY 1
),
-- Q7 · exposición real del ponche manual: organizaciones con HOGAR_PONCHES encendido
q7 AS (
  SELECT c.clase, f.enabled, count(*) AS orgs
  FROM organization_features f JOIN clase c ON c.organization_id = f.organization_id
  WHERE f.feature_code = 'HOGAR_PONCHES'
  GROUP BY 1, 2
),
-- Q8 · rastro disponible: correcciones registradas frente a las auditadas en audit_log (desde la 154)
q8 AS (
  SELECT c.clase, count(*) AS overrides, min(vo.created_at)::date AS primera,
         (SELECT count(*) FROM audit_log al JOIN clase c2 ON c2.organization_id = al.organization_id
           WHERE al.action = 'VERIFICATION_OVERRIDE_RECORDED' AND c2.clase = c.clase) AS en_audit_log
  FROM verification_overrides vo JOIN clase c ON c.organization_id = vo.organization_id
  GROUP BY 1
)
SELECT jsonb_build_object(
  'generado', now(),
  'organizaciones_por_clase', (SELECT jsonb_object_agg(clase, n) FROM (SELECT clase, count(*) n FROM clase GROUP BY 1) x),
  'q1_correcciones_sin_asignacion', COALESCE((SELECT jsonb_agg(to_jsonb(q1)) FROM q1), '[]'),
  'q2_salidas_sueltas', COALESCE((SELECT jsonb_agg(to_jsonb(q2)) FROM q2), '[]'),
  'q3_correcciones_en_turnos_cancelados_o_cerrados', COALESCE((SELECT jsonb_agg(to_jsonb(q3)) FROM q3), '[]'),
  'q4_retiros_con_evidencia', COALESCE((SELECT jsonb_agg(to_jsonb(q4)) FROM q4), '[]'),
  'q5_evidencia_huerfana', COALESCE((SELECT jsonb_agg(to_jsonb(q5)) FROM q5), '[]'),
  'q6_ponches_manuales_irregulares', COALESCE((SELECT jsonb_agg(to_jsonb(q6)) FROM q6), '[]'),
  'q7_hogar_ponches', COALESCE((SELECT jsonb_agg(to_jsonb(q7)) FROM q7), '[]'),
  'q8_rastro_de_correcciones', COALESCE((SELECT jsonb_agg(to_jsonb(q8)) FROM q8), '[]')
)
$fn$;
