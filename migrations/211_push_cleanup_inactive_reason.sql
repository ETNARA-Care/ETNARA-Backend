-- 211 · Limpieza de Web Push: motivo de auditoría válido para los teléfonos sin uso en 30 días.
--
-- Defecto (desde 146, visible en producción desde el 10-dic-2026): app_push_cleanup() registraba el motivo
-- 'INACTIVE_30_DAYS', que incumple la restricción push_subscription_events.reason ~ '^[A-Z_]{3,40}$' (no admite
-- dígitos). En cuanto un teléfono llevaba 30 días sin uso, la función fallaba con 23514 y TODA la limpieza se deshacía
-- cada 15 minutos: ni sesiones cerradas, ni personas sin acceso, ni teléfonos inactivos, ni historial de 7 días.
--
-- Corrección mínima: el motivo pasa a 'INACTIVE_THIRTY_DAYS'. No se afloja la restricción ni cambia nada más de la
-- función (misma firma, SECURITY DEFINER, search_path y permisos: CREATE OR REPLACE los conserva).
-- No hay filas que migrar: la restricción nunca dejó guardar el motivo antiguo.
-- Riesgo: bajo (una función, sin cambios de esquema ni de datos). Reversión: ops/211_push_cleanup_inactive_reason.rollback.sql

CREATE OR REPLACE FUNCTION public.app_push_cleanup()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE v_session integer; v_access integer; v_stale integer; v_history integer;
BEGIN
  PERFORM public.app_assert_background_job();
  IF public.app_is_superadmin() THEN RAISE EXCEPTION 'BACKGROUND_JOB_ONLY' USING ERRCODE = '42501'; END IF;
  WITH gone AS (DELETE FROM public.push_subscriptions s USING public.sessions se
                 WHERE se.id = s.session_id AND se.revoked_at IS NOT NULL RETURNING s.user_id)
  SELECT count(*)::integer INTO v_session FROM gone;
  WITH gone AS (DELETE FROM public.push_subscriptions s WHERE NOT public.app_push_user_has_access(s.user_id) RETURNING s.user_id)
  SELECT count(*)::integer INTO v_access FROM gone;
  WITH gone AS (DELETE FROM public.push_subscriptions s
                 WHERE s.last_seen_at < now() - interval '30 days' RETURNING 1)
  SELECT count(*)::integer INTO v_stale FROM gone;
  IF v_session > 0 THEN INSERT INTO public.push_subscription_events (event, reason, subscription_count) VALUES ('removed', 'SESSION_ENDED', v_session); END IF;
  IF v_access > 0 THEN INSERT INTO public.push_subscription_events (event, reason, subscription_count) VALUES ('removed', 'NO_ACTIVE_ACCESS', v_access); END IF;
  IF v_stale > 0 THEN INSERT INTO public.push_subscription_events (event, reason, subscription_count) VALUES ('removed', 'INACTIVE_THIRTY_DAYS', v_stale); END IF;
  WITH old AS (DELETE FROM public.push_deliveries WHERE created_at < now() - interval '7 days' AND state NOT IN ('pending', 'sending') RETURNING 1)
  SELECT count(*)::integer INTO v_history FROM old;
  DELETE FROM public.push_outbox WHERE created_at < now() - interval '7 days' AND state <> 'pending';
  RETURN jsonb_build_object('session', v_session, 'noAccess', v_access, 'stale', v_stale, 'history', v_history);
END $$;
