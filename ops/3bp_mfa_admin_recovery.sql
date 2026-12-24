-- 3B-P · recuperación administrativa de una cuenta que perdió todas sus llaves y sus códigos (PK16).
-- Solo con el procedimiento documentado: identidad verificada por un aprobador distinto del titular, por teléfono
-- conocido, vídeo o en persona; respaldo previo; ejecución por superusuario en una sola transacción.
--
-- Parámetros (psql -v): target_user (uuid), operator_user (uuid, aprobador), expected_keys (llaves active +
-- pending_approval que se van a revocar), expected_sessions (sesiones abiertas que se van a cerrar).
-- Si cualquier conteo no coincide EXACTAMENTE, aborta y no cambia nada. Si coinciden: revoca las llaves
-- (admin_recovery), cierra todas las sesiones, retira los códigos de recuperación y los dispositivos reconocidos
-- y escribe el evento ADMIN_RECOVERY. La cuenta vuelve a la primera llave, que de nuevo necesita aprobación.
-- La salida son solo conteos.
BEGIN;
SELECT set_config('etnara.recovery_user', :'target_user', true),
       set_config('etnara.recovery_operator', :'operator_user', true),
       set_config('etnara.recovery_keys', :'expected_keys', true),
       set_config('etnara.recovery_sessions', :'expected_sessions', true);
DO $$
DECLARE
  v_user uuid := current_setting('etnara.recovery_user')::uuid;
  v_operator uuid := current_setting('etnara.recovery_operator')::uuid;
  v_keys integer; v_sessions integer; v_done integer;
BEGIN
  IF v_user = v_operator THEN RAISE EXCEPTION 'RECOVERY_SELF'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.mfa_approvers a WHERE a.user_id = v_operator AND a.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'RECOVERY_OPERATOR_NOT_APPROVER';
  END IF;
  PERFORM 1 FROM public.users u WHERE u.id = v_user FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RECOVERY_USER_NOT_FOUND'; END IF;
  SELECT count(*) INTO v_keys FROM public.webauthn_credentials c WHERE c.user_id = v_user AND c.status IN ('active', 'pending_approval');
  SELECT count(*) INTO v_sessions FROM public.sessions s WHERE s.user_id = v_user AND s.revoked_at IS NULL;
  IF v_keys <> current_setting('etnara.recovery_keys')::integer OR v_sessions <> current_setting('etnara.recovery_sessions')::integer THEN
    RAISE EXCEPTION 'RECOVERY_COUNTS_DIFFER keys=% sessions=%', v_keys, v_sessions;
  END IF;
  UPDATE public.webauthn_credentials c SET status = 'revoked', revoked_at = now(), revoked_reason = 'admin_recovery'
   WHERE c.user_id = v_user AND c.status IN ('active', 'pending_approval');
  GET DIAGNOSTICS v_done = ROW_COUNT;
  IF v_done <> v_keys THEN RAISE EXCEPTION 'RECOVERY_KEYS_CHANGED'; END IF;
  UPDATE public.sessions s SET revoked_at = now() WHERE s.user_id = v_user AND s.revoked_at IS NULL;
  GET DIAGNOSTICS v_done = ROW_COUNT;
  IF v_done <> v_sessions THEN RAISE EXCEPTION 'RECOVERY_SESSIONS_CHANGED'; END IF;
  DELETE FROM public.mfa_recovery_codes r WHERE r.user_id = v_user;
  UPDATE public.trusted_devices d SET revoked_at = now() WHERE d.user_id = v_user AND d.revoked_at IS NULL;
  INSERT INTO public.mfa_security_events (user_id, actor_user_id, kind) VALUES (v_user, v_operator, 'ADMIN_RECOVERY');
  RAISE NOTICE 'RECOVERY_DONE keys=% sessions=%', v_keys, v_sessions;
END $$;
COMMIT;
