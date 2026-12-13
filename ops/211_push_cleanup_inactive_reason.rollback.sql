-- Reversión de 211: vuelve a la definición de 146. ATENCIÓN: restaura el defecto (la limpieza vuelve a fallar con
-- 23514 en cuanto haya un teléfono con 30 días sin uso). Solo para deshacer 211 si causara un problema distinto.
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
  IF v_stale > 0 THEN INSERT INTO public.push_subscription_events (event, reason, subscription_count) VALUES ('removed', 'INACTIVE_30_DAYS', v_stale); END IF;
  WITH old AS (DELETE FROM public.push_deliveries WHERE created_at < now() - interval '7 days' AND state NOT IN ('pending', 'sending') RETURNING 1)
  SELECT count(*)::integer INTO v_history FROM old;
  DELETE FROM public.push_outbox WHERE created_at < now() - interval '7 days' AND state <> 'pending';
  RETURN jsonb_build_object('session', v_session, 'noAccess', v_access, 'stale', v_stale, 'history', v_history);
END $$;
DELETE FROM schema_migrations WHERE filename = '211_push_cleanup_inactive_reason.sql';
