-- Reversión de la 229 (provisional; propuesta de laboratorio DUET-FOTO-219, cuarta entrega). Revertir la 229 ANTES que la 219.
-- NO PIERDE OBLIGACIONES: antes de quitar la cola, copia cada borrado pendiente y cada subida pendiente a
-- ops_profile_photo_cleanup_preserved (y la identidad vinculada en ops_profile_photo_identity_preserved), que esta reversión
-- NO borra. Si la migración se vuelve a aplicar, las restaura (cola e identidad).
-- No borra ningún archivo del almacenamiento. Desregistra la 229 en schema_migrations dentro de la misma transacción.
--
-- Vincular la identidad de un despliegue que ya tiene fotos: ops/229_profile_photo_storage_identity.md.
-- ANTES de ejecutarla (ver ops/229_profile_photo_storage_identity.md, sección «Reversión»):
--   1) SELECT ops_profile_photo_cleanup_pause('reversión 229');  -- la base rechaza subir, cambiar y eliminar fotos
--   2) apagar CAREGIVER_PROFILE_PHOTO y poner PROFILE_PHOTO_CLEANUP_JOB=off en el backend
--   3) esperar a que venzan las reservas abiertas (15 min como mucho) y a que termine cualquier pasada en curso
-- La reversión COMPRUEBA en la base lo que puede comprobar y se niega a seguir si algo falla (no cambia nada):
--   pausa activa; interruptor CAREGIVER_PROFILE_PHOTO apagado; ninguna sesión con el candado de la tarea; ninguna otra
--   sesión ejecutando funciones de la foto; ninguna reserva sin vencer.
-- No puede comprobar desde la base: que ninguna instancia del backend vaya a arrancar la tarea más tarde (variable de
-- entorno), ni un PUT del almacenamiento que ya no tenga reserva (lo recoge la vigilancia o el barrido si se reaplica).
BEGIN;
DO $$
DECLARE v_problems text[] := '{}';
BEGIN
  IF to_regclass('public.profile_photo_cleanup_control') IS NOT NULL
     AND NOT COALESCE((SELECT paused FROM public.profile_photo_cleanup_control), false) THEN
    v_problems := array_append(v_problems, 'la pausa de mantenimiento no está activa (ops_profile_photo_cleanup_pause)');
  END IF;
  IF EXISTS (SELECT 1 FROM public.platform_feature_switches WHERE code = 'CAREGIVER_PROFILE_PHOTO' AND enabled) THEN
    v_problems := array_append(v_problems, 'el interruptor CAREGIVER_PROFILE_PHOTO sigue encendido');
  END IF;
  IF EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND classid = 0 AND objid = 219229 AND objsubid = 1 AND granted) THEN
    v_problems := array_append(v_problems, 'una pasada de la tarea de limpieza está en curso (candado tomado)');
  END IF;
  IF EXISTS (SELECT 1 FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND state <> 'idle' AND query ILIKE '%app_profile_photo_%') THEN
    v_problems := array_append(v_problems, 'otra sesión está ejecutando funciones de la foto de perfil');
  END IF;
  IF to_regclass('public.profile_photo_upload_intents') IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.profile_photo_upload_intents WHERE expires_at > clock_timestamp()) THEN
    v_problems := array_append(v_problems, 'hay subidas con reserva sin vencer (esperar como mucho 15 minutos)');
  END IF;
  IF array_length(v_problems, 1) > 0 THEN
    RAISE EXCEPTION 'PROFILE_PHOTO_229_ROLLBACK_REFUSED: %', array_to_string(v_problems, '; ');
  END IF;
END $$;
INSERT INTO public.ops_profile_photo_cleanup_preserved (object_key, worker_id, reason, kind)
SELECT d.object_key, d.worker_id, d.reason, 'DELETION' FROM public.profile_photo_storage_deletions d
 WHERE d.done_at IS NULL OR d.recheck_at IS NOT NULL  -- también las que siguen en vigilancia (PUT tardío posible)
ON CONFLICT (object_key) DO NOTHING;
INSERT INTO public.ops_profile_photo_cleanup_preserved (object_key, worker_id, reason, kind)
SELECT i.object_key, i.worker_id, 'UPLOAD_ABANDONED', 'INTENT' FROM public.profile_photo_upload_intents i
ON CONFLICT (object_key) DO NOTHING;
INSERT INTO public.ops_profile_photo_identity_preserved (marker, environment, bucket_fingerprint, bound_by)
SELECT i.marker, i.environment, i.bucket_fingerprint, i.bound_by FROM public.profile_photo_storage_identity i
ON CONFLICT (singleton) DO UPDATE SET marker = EXCLUDED.marker, environment = EXCLUDED.environment,
  bucket_fingerprint = EXCLUDED.bucket_fingerprint, bound_by = EXCLUDED.bound_by, preserved_at = now();
DO $$ BEGIN RAISE NOTICE 'Obligaciones conservadas: %', (SELECT count(*) FROM public.ops_profile_photo_cleanup_preserved); END $$;

DROP TRIGGER IF EXISTS caregiver_profile_photos_require_intent ON public.caregiver_profile_photos;
DROP TRIGGER IF EXISTS caregiver_profile_photos_enqueue_old_key ON public.caregiver_profile_photos;
DROP FUNCTION IF EXISTS public.app_profile_photo_require_intent();
DROP FUNCTION IF EXISTS public.app_profile_photo_enqueue_old_key();
DROP FUNCTION IF EXISTS public.app_profile_photo_queue_guard() CASCADE;
DROP FUNCTION IF EXISTS public.app_profile_photo_upload_reserve();
DROP FUNCTION IF EXISTS public.app_profile_photo_upload_abandon(text);
DROP FUNCTION IF EXISTS public.app_profile_photo_deletion_done_me(text);
DROP FUNCTION IF EXISTS public.app_profile_photo_storage_identity_state();
DROP FUNCTION IF EXISTS public.app_profile_photo_storage_identity_for_requests();
DROP FUNCTION IF EXISTS public.app_profile_photo_bind_storage_identity(uuid, text, text);
DROP FUNCTION IF EXISTS public.app_profile_photo_bind_storage_identity_first_upload(uuid, text, text);
DROP FUNCTION IF EXISTS public.app_profile_photo_identity_completion_allowed();
DROP FUNCTION IF EXISTS public.app_profile_photo_upload_cancel_unsent(text);
DROP FUNCTION IF EXISTS public.app_profile_photo_expire_intents(integer);
DROP FUNCTION IF EXISTS public.app_profile_photo_deletions_claim(integer, integer);
DROP FUNCTION IF EXISTS public.app_profile_photo_deletion_result(uuid, uuid, boolean, text);
DROP FUNCTION IF EXISTS public.app_profile_photo_sweep_begin();
DROP FUNCTION IF EXISTS public.app_profile_photo_sweep_page(uuid, text[], text);
DROP FUNCTION IF EXISTS public.app_profile_photo_sweep_finish(uuid, integer);
DROP FUNCTION IF EXISTS public.app_profile_photo_sweep_abort(uuid);
DROP FUNCTION IF EXISTS public.app_profile_photo_cleanup_log_run(timestamptz, text, text, jsonb, text[]);
DROP FUNCTION IF EXISTS public.app_profile_photo_cleanup_alerts();
DROP FUNCTION IF EXISTS public.app_profile_photo_cleanup_counts();
DROP FUNCTION IF EXISTS public.ops_profile_photo_requeue_gave_up();
DROP FUNCTION IF EXISTS public.app_profile_photo_key_lock(text);
DROP FUNCTION IF EXISTS public.app_profile_photo_rechecks_due(integer);
DROP FUNCTION IF EXISTS public.app_profile_photo_recheck_result(uuid, boolean);
DROP FUNCTION IF EXISTS public.app_profile_photo_cleanup_paused();
DROP FUNCTION IF EXISTS public.ops_profile_photo_cleanup_pause(text);
DROP FUNCTION IF EXISTS public.ops_profile_photo_cleanup_resume();
DROP FUNCTION IF EXISTS public.ops_profile_photo_bind_identity(uuid, text, text);
DROP FUNCTION IF EXISTS public.app_profile_photo_maintenance_guard();
DROP FUNCTION IF EXISTS public.app_profile_photo_cleanup_guard();
DROP TABLE IF EXISTS public.profile_photo_cleanup_control;
DROP TABLE IF EXISTS public.profile_photo_sweep_candidates;
DROP TABLE IF EXISTS public.profile_photo_sweep_state;
DROP TABLE IF EXISTS public.profile_photo_cleanup_runs;
DROP TABLE IF EXISTS public.profile_photo_storage_identity;
DROP TABLE IF EXISTS public.profile_photo_upload_intents;
DROP TABLE IF EXISTS public.profile_photo_storage_deletions;
-- public.ops_profile_photo_cleanup_preserved y public.ops_profile_photo_identity_preserved se conservan a propósito.
-- Corrección R5 (24-dic): se desregistra la 229 en la MISMA transacción, para que el mecanismo oficial de migraciones
-- (scripts/lib/runMigrations.ts) la vuelva a aplicar y restaure las obligaciones conservadas. Si cambia el número
-- provisional, cambia también este nombre de archivo.
DELETE FROM public.schema_migrations WHERE filename = '229_profile_photo_storage_cleanup.sql';
COMMIT;
