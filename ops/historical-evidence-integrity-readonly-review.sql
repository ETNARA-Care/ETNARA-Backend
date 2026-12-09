-- Investigación histórica de posibles usos indebidos (8-dic-2026) — SOLO LECTURA. NO EJECUTADO EN PRODUCCIÓN.
-- Requiere la autorización expresa de Rafa y el mismo protocolo que ops/upload-security-readonly-review.sql:
--   conexión con default_transaction_read_only=on, BEGIN READ ONLY ... ROLLBACK, statement_timeout 30 s,
--   lock_timeout 5 s. Solo devuelve CONTEOS por organización (ids), nunca nombres, notas, motivos ni contenido.
-- Un conteo distinto de cero no prueba un abuso: señala filas que una persona autorizada debe revisar en la app.

BEGIN READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';

-- Q1. Correcciones del supervisor (entrada o salida) sin asignación ACEPTADA de esa persona en ese turno hoy, y sin
--     un retiro auditado de esa asignación que lo explique. Fallo: corrección sin asignación (desde 17-ago-2026).
SELECT ve.organization_id, ve.event_type, count(*) AS n, min(ve.occurred_at)::date AS desde, max(ve.occurred_at)::date AS hasta
FROM verification_events ve
WHERE ve.actor_context IN ('supervisor_override', 'omitted_visit_correction')
  AND NOT EXISTS (SELECT 1 FROM assignments a WHERE a.shift_id = ve.shift_id
                    AND a.organization_worker_membership_id = ve.organization_worker_membership_id AND a.response_status = 'accepted')
  AND NOT EXISTS (SELECT 1 FROM assignment_removal_audit r WHERE r.shift_id = ve.shift_id
                    AND r.organization_worker_membership_id = ve.organization_worker_membership_id
                    AND r.previous_response_status = 'accepted' AND r.removed_at > ve.occurred_at)
GROUP BY 1, 2 ORDER BY 1, 2;

-- Q2. Salidas corregidas sin una entrada anterior de la misma persona en el turno (salida suelta).
SELECT ve.organization_id, count(*) AS n
FROM verification_events ve
WHERE ve.actor_context = 'supervisor_override' AND ve.event_type = 'check_out'
  AND NOT EXISTS (SELECT 1 FROM verification_events ci WHERE ci.shift_id = ve.shift_id
                    AND ci.organization_worker_membership_id = ve.organization_worker_membership_id
                    AND ci.event_type = 'check_in' AND ci.occurred_at < ve.occurred_at)
GROUP BY 1 ORDER BY 1;

-- Q3. Entradas corregidas en turnos cancelados o con un cierre sin servicio vigente.
SELECT ve.organization_id, s.status::text AS estado_turno, (c.id IS NOT NULL) AS cerrado_sin_servicio, count(*) AS n
FROM verification_events ve
JOIN shifts s ON s.id = ve.shift_id
LEFT JOIN shift_attention_closures c ON c.shift_id = ve.shift_id AND c.rectified_at IS NULL
WHERE ve.actor_context = 'supervisor_override' AND ve.event_type = 'check_in'
  AND (s.status = 'cancelled' OR c.id IS NOT NULL)
GROUP BY 1, 2, 3 ORDER BY 1;

-- Q4. Retiros de asignación con evidencia de servicio de esa persona en ese turno (backend #330: desde 29-sep-2026
--     se permitía borrar la asignación de una visita ya cerrada). La evidencia se conserva; la asignación no.
SELECT r.organization_id, count(*) AS retiros_con_evidencia, min(r.removed_at)::date AS desde, max(r.removed_at)::date AS hasta
FROM assignment_removal_audit r
WHERE EXISTS (SELECT 1 FROM verification_events ve WHERE ve.shift_id = r.shift_id
                AND ve.organization_worker_membership_id = r.organization_worker_membership_id)
   OR EXISTS (SELECT 1 FROM care_events ce WHERE ce.shift_id = r.shift_id
                AND ce.organization_worker_membership_id = r.organization_worker_membership_id)
   OR EXISTS (SELECT 1 FROM attendance_punches p WHERE p.shift_id = r.shift_id
                AND p.organization_worker_membership_id = r.organization_worker_membership_id)
GROUP BY 1 ORDER BY 1;

-- Q5. Evidencia huérfana en general: entradas o salidas de una persona sin ninguna asignación (de ningún estado) en
--     ese turno. Incluye lo que dejaban Q1 y Q4 y cualquier carrera entre un retiro y un registro.
SELECT ve.organization_id, ve.actor_context, count(*) AS n
FROM verification_events ve
WHERE NOT EXISTS (SELECT 1 FROM assignments a WHERE a.shift_id = ve.shift_id
                    AND a.organization_worker_membership_id = ve.organization_worker_membership_id)
GROUP BY 1, 2 ORDER BY 1, 2;

-- Q6. Ponches manuales de hogares sin asignación aceptada, en turnos cancelados o con hora posterior a su registro.
--     (Hogares F4, desplegado el 27-nov-2026 con HOGAR_PONCHES apagado; Q7 dice si alguna organización lo encendió.)
SELECT p.organization_id,
       count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM assignments a WHERE a.shift_id = p.shift_id
                          AND a.organization_worker_membership_id = p.organization_worker_membership_id AND a.response_status = 'accepted')) AS sin_asignacion,
       count(*) FILTER (WHERE s.status = 'cancelled') AS turno_cancelado,
       count(*) FILTER (WHERE p.effective_at > p.created_at + interval '5 minutes') AS hora_futura,
       count(*) AS manuales
FROM attendance_punches p JOIN shifts s ON s.id = p.shift_id
WHERE p.origin = 'manual'
GROUP BY 1 ORDER BY 1;

-- Q7. Exposición real: organizaciones con HOGAR_PONCHES encendido alguna vez (historial de interruptores).
SELECT organization_id, enabled, count(*) AS n FROM organization_features WHERE feature_code = 'HOGAR_PONCHES' GROUP BY 1, 2;

-- Q8. Rastro disponible: correcciones auditadas (audit_log desde la 154, 14-nov-2026) frente a correcciones
--     registradas. La diferencia anterior al 14-nov solo tiene verification_overrides (quién, cuándo y el motivo).
SELECT (SELECT count(*) FROM verification_overrides) AS overrides,
       (SELECT count(*) FROM audit_log WHERE action = 'VERIFICATION_OVERRIDE_RECORDED') AS overrides_en_audit_log,
       (SELECT min(created_at)::date FROM verification_overrides) AS primer_override;

ROLLBACK;
