-- Reversión ordinaria de la 216 (N5P): vuelve exactamente al estado de N5C (212–215).
-- 1. Entrega EN EL ACTO los avisos diferidos pendientes (una sola vez, con la hora de la reversión: no la del reporte), para
--    que ninguno se pierda. Si la reversión falla, la transacción se deshace y siguen pendientes (no hay duplicados).
-- 2. Quita el disparador de notifications y las funciones nuevas, restaura el texto exacto de las listas de reportes de
--    212 y 214 (con la hora exacta para Central) y devuelve a app_runtime la de 198.
-- 3. Conserva la cola (evidencia) con su protección.
-- El código de N5P funciona con o sin la 216 (la tarea periódica omite la entrega si no existe), así que no hace falta
-- volver el código antes. Después de una apertura con usuarios reales, suspender antes la moderación de reportes.
BEGIN;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE filename = '216_network_privacidad_horas.sql') THEN
    RAISE EXCEPTION '216 rollback: 216 is not applied';
  END IF;
  IF EXISTS (SELECT 1 FROM public.schema_migrations WHERE filename ~ '^(21[7-9]|2[2-9][0-9]|[3-9][0-9][0-9])_') THEN
    RAISE EXCEPTION '216 rollback: revert later migrations first';
  END IF;
END $$;

-- 1. Entrega de lo pendiente (esta transacción no tiene ninguna retención por reportes: el disparador no la difiere).
DO $$
DECLARE r record; n integer;
BEGIN
  FOR r IN SELECT * FROM public.network_deferred_org_notices d WHERE d.delivered_at IS NULL ORDER BY d.deliver_at, d.id FOR UPDATE LOOP
    INSERT INTO public.notifications (organization_id, user_id, notification_type, related_entity_type, related_entity_id, channel, status)
    SELECT r.organization_id, a, r.notice_type, r.entity_type, r.offer_id, 'in_app', 'pending' FROM public.app_network_org_admin_users(r.organization_id) a;
    GET DIAGNOSTICS n = ROW_COUNT;
    UPDATE public.network_deferred_org_notices SET delivered_at = now(), delivered_count = n WHERE id = r.id;
  END LOOP;
END $$;

-- 2. Objetos nuevos fuera; permisos anteriores de vuelta.
DROP TRIGGER IF EXISTS notifications_network_report_privacy ON public.notifications;
DROP FUNCTION IF EXISTS public.app_network_defer_report_notice();
DROP FUNCTION IF EXISTS public.app_network_deferred_notices_tick();
DROP FUNCTION IF EXISTS public.app_network_deferred_notices_overdue();
DROP INDEX IF EXISTS public.network_offer_reports_central_day_idx;
DROP FUNCTION IF EXISTS public.app_network_deferred_notices_deliver_at(timestamptz);
DROP FUNCTION IF EXISTS public.app_network_notice_window(timestamptz);
-- Listas de reportes de Central: texto EXACTO de 212 (v2) y 214 (página), con la hora real (estado de N5C).
CREATE OR REPLACE FUNCTION public.app_platform_network_reports_v2(p_status text, p_offer uuid)
RETURNS TABLE (id uuid, offer_id uuid, organization_name text, offer_title text, offer_status text, reason text, note text, status text,
               created_at timestamptz, pending_for_offer integer, counts_for_pause boolean, reviewed_at timestamptz, reviewer_email text,
               review_reason text, review_batch_of uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
BEGIN
  PERFORM public.app_network_require_central();
  RETURN QUERY
  SELECT r.id, r.offer_id, org.name, o.title, o.status, r.reason, r.note, r.status, r.created_at,
         (SELECT count(*)::integer FROM public.network_offer_reports x WHERE x.offer_id = r.offer_id AND x.status = 'PENDING'),
         r.counts_for_pause, r.reviewed_at, u.email, r.review_reason, r.review_batch_of
    FROM public.network_offer_reports r
    JOIN public.network_offers o ON o.id = r.offer_id
    JOIN public.organizations org ON org.id = r.organization_id
    LEFT JOIN public.users u ON u.id = r.reviewed_by_user_id
   WHERE (p_status IS NULL OR r.status = p_status) AND (p_offer IS NULL OR r.offer_id = p_offer)
   ORDER BY r.created_at DESC, r.id DESC LIMIT 200;
END $$;

CREATE OR REPLACE FUNCTION public.app_platform_network_reports_page(p_status text, p_offer uuid, p_org uuid, p_cursor_ts timestamptz, p_cursor_id uuid,
                                                                  p_limit integer)
RETURNS TABLE (id uuid, offer_id uuid, organization_name text, offer_title text, offer_status text, reason text, note text, status text,
               created_at timestamptz, pending_for_offer integer, counts_for_pause boolean, reviewed_at timestamptz, reviewer_email text,
               review_reason text, review_batch_of uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 101);
BEGIN
  PERFORM public.app_network_require_central();
  IF (p_cursor_ts IS NULL) <> (p_cursor_id IS NULL) THEN RAISE EXCEPTION 'INVALID_PAYLOAD' USING ERRCODE = '22023'; END IF;
  RETURN QUERY
  SELECT r.id, r.offer_id, org.name, o.title, o.status, r.reason, r.note, r.status, r.created_at,
         (SELECT count(*)::integer FROM public.network_offer_reports x WHERE x.offer_id = r.offer_id AND x.status = 'PENDING'),
         r.counts_for_pause, r.reviewed_at, u.email, r.review_reason, r.review_batch_of
    FROM public.network_offer_reports r
    JOIN public.network_offers o ON o.id = r.offer_id
    JOIN public.organizations org ON org.id = r.organization_id
    LEFT JOIN public.users u ON u.id = r.reviewed_by_user_id
   WHERE (p_status IS NULL OR r.status = p_status) AND (p_offer IS NULL OR r.offer_id = p_offer) AND (p_org IS NULL OR r.organization_id = p_org)
     AND (p_cursor_ts IS NULL OR (r.created_at, r.id) < (p_cursor_ts, p_cursor_id))
   ORDER BY r.created_at DESC, r.id DESC
   LIMIT v_limit;
END $$;

DROP FUNCTION IF EXISTS public.app_network_report_noon(timestamptz);
GRANT EXECUTE ON FUNCTION public.app_platform_network_reports(text) TO app_runtime;
DELETE FROM public.schema_migrations WHERE filename = '216_network_privacidad_horas.sql';

-- 3. Comprobaciones: la cola sigue protegida y sin pendientes; nada nuevo queda.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.network_deferred_org_notices WHERE delivered_at IS NULL) THEN
    RAISE EXCEPTION '216 rollback: pending deferred notices remain';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'network_deferred_org_notices_guard')
     OR to_regprocedure('public.app_network_defer_report_notice()') IS NOT NULL
     OR to_regprocedure('public.app_network_report_noon(timestamptz)') IS NOT NULL
     OR NOT has_function_privilege('app_runtime', 'public.app_platform_network_reports(text)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'public.app_platform_network_reports_page(text, uuid, uuid, timestamptz, uuid, integer)', 'EXECUTE') THEN
    RAISE EXCEPTION '216 rollback: unexpected final state';
  END IF;
END $$;
COMMIT;
