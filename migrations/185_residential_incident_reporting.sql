-- 185 · Hogares: el cuidador puede reportar incidentes de sus residentes asignados, con avisos a la administración y a
-- los familiares autorizados.
--
-- Defecto (revisión de fallos silenciosos, 30-nov): en un hogar, POST /incidents respondía 500 y el incidente se
-- perdía. El aviso NEW_INCIDENT se crea desde la sesión del cuidador; la política de inserción de avisos (042) exige
-- app_user_authorized_for_recipient (038), que no reconoce la asignación de residentes de un hogar (176), así que el
-- aviso a la administración se rechazaba y arrastraba todo; el de la familia habría quedado en cero (la RLS de
-- family_relationships tampoco la reconoce). La 183 corrigió lo mismo para las actividades.
--
-- Cambio (solo hogares; no amplía lo que el cuidador puede leer ni toca políticas):
--   1. app_residential_incident_access(residente): «ok», «session_required» o «not_assigned» para la persona de la
--      sesión, para explicar el rechazo (el permiso lo sigue decidiendo la RLS de incidents: asignación vigente y, con
--      HOGAR_PONCHES, sesión de asistencia abierta, 176 + 182).
--   2. app_residential_notify_incident(incidente): crea los avisos NEW_INCIDENT de UN incidente recién reportado
--      (menos de 5 minutos) por la propia persona, con acceso ahora al residente: a la administración y supervisión
--      activas y a los familiares autorizados (relación activa, can_receive_notifications, rol FAMILY activo).
--      Sin duplicados: bloqueo transaccional por incidente y nunca un segundo aviso a la misma persona.
-- La aplicación llama al aviso dentro de un punto de guardado: si el aviso falla, el incidente se conserva.
-- Agencias e independientes: sin cambios (siguen con la inserción de siempre). No modifica estructura ni datos.

CREATE OR REPLACE FUNCTION public.app_residential_incident_access(p_care_recipient_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org uuid := NULLIF(current_setting('app.current_org_id', true), '')::uuid;
  v_user uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  v_assigned boolean := false;
  v_ok boolean := false;
  x record;
BEGIN
  IF v_org IS NULL OR v_user IS NULL THEN RETURN 'not_assigned'; END IF;
  FOR x IN
    SELECT a.shift_id, a.organization_worker_membership_id AS owm
      FROM shift_resident_assignments a
      JOIN organization_worker_memberships m ON m.id = a.organization_worker_membership_id AND m.organization_id = a.organization_id AND m.status = 'active'
      JOIN workers w ON w.id = m.worker_id AND w.user_id = v_user
     WHERE a.organization_id = v_org AND a.care_recipient_id = p_care_recipient_id
  LOOP
    IF public.app_residential_assignment_at_internal(x.shift_id, x.owm, p_care_recipient_id, now()) THEN
      v_assigned := true;
      IF public.app_residential_activity_gate_internal(x.shift_id, x.owm, now()) THEN v_ok := true; END IF;
    END IF;
  END LOOP;
  RETURN CASE WHEN v_ok THEN 'ok' WHEN v_assigned THEN 'session_required' ELSE 'not_assigned' END;
END;
$$;
REVOKE ALL ON FUNCTION public.app_residential_incident_access(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_residential_incident_access(uuid) TO app_runtime;

CREATE OR REPLACE FUNCTION public.app_residential_notify_incident(p_incident_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org uuid := NULLIF(current_setting('app.current_org_id', true), '')::uuid;
  v_user uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  inc record;
  v_count integer;
BEGIN
  IF v_org IS NULL OR v_user IS NULL OR public.app_is_superadmin() THEN RETURN 0; END IF;
  SELECT i.id, i.care_recipient_id INTO inc
    FROM incidents i
    JOIN organizations o ON o.id = i.organization_id AND o.organization_type = 'RESIDENTIAL_CARE_HOME'
    JOIN organization_worker_memberships m ON m.id = i.organization_worker_membership_id AND m.organization_id = i.organization_id AND m.status = 'active'
    JOIN workers w ON w.id = m.worker_id AND w.user_id = v_user
   WHERE i.id = p_incident_id AND i.organization_id = v_org
     AND i.created_at > now() - interval '5 minutes';
  IF inc.id IS NULL OR NOT public.app_residential_user_has_recipient_now(v_user, v_org, inc.care_recipient_id) THEN
    RETURN 0;
  END IF;
  -- Una sola creación a la vez por incidente: la siguiente espera y ya ve los avisos de la primera.
  PERFORM pg_advisory_xact_lock(hashtextextended('NEW_INCIDENT:' || inc.id::text, 0));
  INSERT INTO notifications (user_id, organization_id, notification_type, related_entity_type, related_entity_id, care_recipient_id, channel, status, sent_at)
  SELECT t.user_id, v_org, 'NEW_INCIDENT', 'incident', inc.id, inc.care_recipient_id, 'in_app', 'sent', now()
    FROM (
      SELECT DISTINCT om.user_id
        FROM organization_memberships om
        JOIN user_roles ur ON ur.organization_membership_id = om.id
        JOIN roles r ON r.id = ur.role_id AND r.code IN ('ORGANIZATION_ADMIN', 'SUPERVISOR')
       WHERE om.organization_id = v_org AND om.status = 'active'
      UNION
      SELECT fr.user_id
        FROM family_relationships fr
       WHERE fr.care_recipient_id = inc.care_recipient_id AND fr.organization_id = v_org
         AND fr.status = 'active' AND fr.can_receive_notifications = true
         AND EXISTS (SELECT 1 FROM user_roles ur
                     JOIN organization_memberships om ON ur.organization_membership_id = om.id
                     JOIN roles r ON ur.role_id = r.id
                     WHERE om.user_id = fr.user_id AND om.organization_id = v_org AND om.status = 'active' AND r.code = 'FAMILY')
    ) t
   WHERE t.user_id <> v_user
     AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.user_id = t.user_id AND n.notification_type = 'NEW_INCIDENT'
                     AND n.related_entity_type = 'incident' AND n.related_entity_id = inc.id);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.app_residential_notify_incident(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_residential_notify_incident(uuid) TO app_runtime;
