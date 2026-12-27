-- 227 · R07-RESTO: identidad de cada aviso de vencimiento de la cartera, para la clave de idempotencia del correo.
--
-- El correo de un aviso lleva una clave de idempotencia (Resend la recuerda 24 h). La clave no puede ser solo
-- «credencial + umbral»: al cambiar la fecha de una credencial sus avisos se borran y se crean de nuevo (191), y un aviso
-- nuevo con el mismo umbral dentro de 24 h no llegaría. Esta función devuelve el momento de creación del aviso vigente,
-- que distingue cada aviso sin exponer nada más (ni correo, ni persona, ni credencial).
--
-- Solo añade una función (SECURITY DEFINER, como las demás de la tarea de la cartera); no cambia tablas, datos ni
-- permisos existentes. Idempotente (CREATE OR REPLACE). Reversión: ops/227_wallet_alert_email_instance.rollback.sql

CREATE OR REPLACE FUNCTION public.app_wallet_job_alert_created_at(p_credential uuid, p_threshold text)
RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT a.created_at FROM public.caregiver_credential_alerts a
   WHERE a.credential_id = p_credential AND a.threshold = p_threshold;
$$;
REVOKE ALL ON FUNCTION public.app_wallet_job_alert_created_at(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_wallet_job_alert_created_at(uuid, text) TO app_runtime;
