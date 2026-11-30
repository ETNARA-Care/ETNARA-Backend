-- 183 · Hogares: aviso a los familiares de las actividades nuevas (NEW_CARE_EVENT), con el sistema existente.
--
-- Defecto: en un hogar, la familia no recibía avisos de las actividades nuevas. Causa: el aviso se crea desde la sesión
-- del cuidador con INSERT … SELECT sobre family_relationships; la RLS solo deja ver esas relaciones a quien autoriza
-- app_user_authorized_for_recipient (038), que reconoce al cuidador de una agencia (residente en el turno o en la
-- asignación) pero no la asignación de residentes de un hogar (176). La selección quedaba vacía, sin error.
--
-- Cambio (solo hogares): una función SECURITY DEFINER crea los avisos de UNA actividad recién registrada, con las
-- mismas condiciones que el aviso de siempre (relación activa, can_receive_notifications, rol FAMILY activo) y solo si:
--   · la actividad es de la organización de la sesión, de un turno del establecimiento y de la propia persona;
--   · se registró hace menos de 5 minutos;
--   · la persona tiene ahora acceso a ese residente (176 + 182: asignación vigente y, con HOGAR_PONCHES, su sesión de
--     asistencia abierta). Una actividad sincronizada después de la salida no se anuncia (182).
-- Sin duplicados: nunca un segundo aviso de la misma actividad a la misma persona, tampoco con llamadas simultáneas
-- (bloqueo transaccional por actividad antes de comprobar e insertar). Tampoco avisa de una actividad tardía: la de una
-- sesión ya cerrada, aunque la persona haya vuelto a ponchar la entrada (182). El envío push y su agrupación siguen
-- siendo los de siempre (147). No amplía lo que el cuidador puede leer. Agencias e independientes: sin cambios.
-- No modifica estructura ni datos.

CREATE OR REPLACE FUNCTION public.app_residential_notify_family_care_event(p_care_event_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org uuid := NULLIF(current_setting('app.current_org_id', true), '')::uuid;
  v_user uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  ev record;
  v_count integer;
BEGIN
  IF v_org IS NULL OR v_user IS NULL OR public.app_is_superadmin() THEN RETURN 0; END IF;
  SELECT ce.id, ce.care_recipient_id, ce.shift_id, ce.organization_worker_membership_id AS owm, ce.occurred_at INTO ev
    FROM care_events ce
    JOIN shifts s ON s.id = ce.shift_id AND s.organization_id = ce.organization_id
    JOIN establishment_technical_rooms t ON t.room_id = s.room_id
    JOIN organization_worker_memberships m ON m.id = ce.organization_worker_membership_id AND m.organization_id = ce.organization_id AND m.status = 'active'
    JOIN workers w ON w.id = m.worker_id AND w.user_id = v_user
   WHERE ce.id = p_care_event_id AND ce.organization_id = v_org
     AND ce.created_at > now() - interval '5 minutes';
  IF ev.id IS NULL OR NOT public.app_residential_user_has_recipient_now(v_user, v_org, ev.care_recipient_id)
     OR public.app_residential_session_closed_since_internal(ev.shift_id, ev.owm, ev.occurred_at) THEN
    RETURN 0;
  END IF;
  -- Una sola creación a la vez por actividad: la siguiente espera y ya ve los avisos de la primera.
  PERFORM pg_advisory_xact_lock(hashtextextended('NEW_CARE_EVENT:' || ev.id::text, 0));
  INSERT INTO notifications (user_id, organization_id, notification_type, related_entity_type, related_entity_id, care_recipient_id, channel, status, sent_at)
  SELECT fr.user_id, v_org, 'NEW_CARE_EVENT', 'care_event', ev.id, ev.care_recipient_id, 'in_app', 'sent', now()
    FROM family_relationships fr
   WHERE fr.care_recipient_id = ev.care_recipient_id AND fr.organization_id = v_org
     AND fr.status = 'active' AND fr.can_receive_notifications = true
     AND EXISTS (SELECT 1 FROM user_roles ur
                 JOIN organization_memberships om ON ur.organization_membership_id = om.id
                 JOIN roles r ON ur.role_id = r.id
                 WHERE om.user_id = fr.user_id AND om.organization_id = v_org AND om.status = 'active' AND r.code = 'FAMILY')
     AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.user_id = fr.user_id AND n.notification_type = 'NEW_CARE_EVENT'
                     AND n.related_entity_type = 'care_event' AND n.related_entity_id = ev.id);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.app_residential_notify_family_care_event(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_residential_notify_family_care_event(uuid) TO app_runtime;
