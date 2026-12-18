-- Reversión ordinaria de la 215 (N5C): vuelve exactamente al estado de N5B (212 + 213 + 214).
-- Conserva el historial de decisiones de las organizaciones (tabla y su protección) y toda la evidencia anterior.
-- Se NIEGA mientras quede alguna oferta en pausa voluntaria (ORGANIZATION), visible o debajo de una retención de Central
-- o por reportes: la restricción de 198 no la admitiría, o se publicaría sola al liberar la retención.
-- IMPORTANTE (después de una apertura con usuarios reales): antes de revertir hay que SUSPENDER las operaciones afectadas
-- (liberar, pausar y reanudar en el portal de las organizaciones; acciones de Central) y volver el código a N5B.
BEGIN;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE filename = '215_network_liberacion_pausa.sql') THEN
    RAISE EXCEPTION '215 rollback: 215 is not applied';
  END IF;
  IF EXISTS (SELECT 1 FROM public.schema_migrations WHERE filename = '216_network_privacidad_horas.sql') THEN
    RAISE EXCEPTION '215 rollback: revert 216 (ops/216_network_privacidad_horas.rollback.sql) first';
  END IF;
  IF EXISTS (SELECT 1 FROM public.network_offers WHERE paused_reason = 'ORGANIZATION') THEN
    RAISE EXCEPTION '215 rollback: offers paused by their organization exist; resolve them first';
  END IF;
  -- Una retención de Central o por reportes con una pausa voluntaria debajo: sin la 215, al liberarla se publicaría.
  IF EXISTS (SELECT 1 FROM public.network_offers o WHERE o.status = 'PAUSED' AND o.paused_reason IN ('CENTRAL', 'REPORTS')
              AND (SELECT d.action FROM public.network_org_decisions d WHERE d.offer_id = o.id AND d.action IN ('PAUSE', 'RESUME')
                    ORDER BY d.occurred_at DESC, d.id DESC LIMIT 1) = 'PAUSE') THEN
    RAISE EXCEPTION '215 rollback: held offers with a voluntary pause underneath exist; resolve them first';
  END IF;
END $$;
DROP TRIGGER IF EXISTS network_offer_reports_over_org_pause ON public.network_offer_reports;
DROP TRIGGER IF EXISTS network_offers_keep_org_pause ON public.network_offers;
DROP FUNCTION IF EXISTS public.app_network_keep_org_pause();
DROP FUNCTION IF EXISTS public.app_network_reports_over_org_pause();
DROP FUNCTION IF EXISTS public.app_network_cg_releases();
DROP FUNCTION IF EXISTS public.app_network_org_decisions(uuid);
DROP FUNCTION IF EXISTS public.app_network_org_resume_v2(uuid);
DROP FUNCTION IF EXISTS public.app_network_org_pause(uuid, text, text);
DROP FUNCTION IF EXISTS public.app_network_org_release(uuid, text, text);
DROP FUNCTION IF EXISTS public.app_network_org_rate_check(uuid);
DROP FUNCTION IF EXISTS public.app_network_notify_once(uuid, text, uuid);
-- Texto exacto de 214 (sin la fuente ORGANIZATION). Se reemplaza antes de quitar la función de categorías que usaba.
CREATE OR REPLACE FUNCTION public.app_network_audit_rows(p_org uuid, p_offer uuid, p_sources text[], p_as_of timestamptz)
RETURNS TABLE (sort_ts timestamptz, src integer, key text, source text, kind text, action text, result text, day_only boolean,
               organization_id uuid, offer_id uuid, report_id uuid, batch_of_report_id uuid, actor uuid, reason text, reason_missing boolean,
               before_values jsonb, after_values jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
DECLARE
  v_all boolean := p_sources IS NULL OR cardinality(p_sources) = 0;
BEGIN
  IF NOT v_all AND EXISTS (SELECT 1 FROM unnest(p_sources) s WHERE s NOT IN ('DECISION', 'EVENT', 'IDENTITY', 'PRODUCT')) THEN
    RAISE EXCEPTION 'INVALID_PAYLOAD' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT d.occurred_at, 4, lpad(d.id::text, 20, '0'), 'DECISION'::text, d.kind, d.action, d.result, false, d.organization_id, d.offer_id,
         d.report_id, d.batch_of_report_id, d.actor_user_id, d.reason, d.reason_missing, d.before_values, d.after_values
    FROM public.network_admin_decisions d
   WHERE (v_all OR 'DECISION' = ANY (p_sources)) AND (p_as_of IS NULL OR d.occurred_at <= p_as_of)
     AND (p_org IS NULL OR d.organization_id = p_org) AND (p_offer IS NULL OR d.offer_id = p_offer)
  UNION ALL
  SELECT CASE WHEN e.event = 'OFFER_PAUSED_REPORTS'
              THEN (date_trunc('day', e.occurred_at AT TIME ZONE 'America/Puerto_Rico')) AT TIME ZONE 'America/Puerto_Rico'
              ELSE e.occurred_at END,
         -- Solo el día: como en 212, oferta + día + ordinal por id (el id acotaría la hora). Las nuevas solo se añaden al final.
         3, CASE WHEN e.event = 'OFFER_PAUSED_REPORTS'
                 THEN 'd' || md5(COALESCE(e.offer_id::text, '') || ':' || (e.occurred_at AT TIME ZONE 'America/Puerto_Rico')::date::text) || ':'
                      || lpad((row_number() OVER (PARTITION BY e.event, e.offer_id, (e.occurred_at AT TIME ZONE 'America/Puerto_Rico')::date ORDER BY e.id))::text, 4, '0')
                 ELSE lpad(e.id::text, 20, '0') END,
         'EVENT', e.event, NULL, NULL, e.event = 'OFFER_PAUSED_REPORTS', e.organization_id, e.offer_id, NULL, NULL,
         CASE WHEN e.event = 'OFFER_PAUSED_REPORTS' THEN NULL ELSE e.actor_user_id END, NULL, false, NULL, NULL
    FROM public.network_events e
   WHERE (v_all OR 'EVENT' = ANY (p_sources))
     -- «Solo el día»: se incluye por FECHA (de Puerto Rico), nunca comparando su hora real con asOf: ningún asOf del mismo
     -- día cambia el resultado, así que no se puede deducir la hora. Una de hoy que llega a mitad de la navegación se
     -- coloca al inicio del día; si cae en lo ya visto, el conteo la señala. El resto, por su hora real.
     AND (p_as_of IS NULL OR CASE WHEN e.event = 'OFFER_PAUSED_REPORTS'
                                  THEN (e.occurred_at AT TIME ZONE 'America/Puerto_Rico')::date <= (p_as_of AT TIME ZONE 'America/Puerto_Rico')::date
                                  ELSE e.occurred_at <= p_as_of END)
     AND (p_org IS NULL OR e.organization_id = p_org) AND (p_offer IS NULL OR e.offer_id = p_offer)
     AND (e.event IN ('OFFER_CREATED', 'OFFER_UPDATED', 'OFFER_PUBLISHED', 'OFFER_RESUMED', 'OFFER_FILLED', 'OFFER_EXPIRED',
                      'OFFER_PAUSED_IDENTITY', 'OFFER_PAUSED_REPORTS', 'IDENTITY_EXPIRY_NOTICE',
                      'APPLICATION_SHORTLIST', 'APPLICATION_SELECT', 'APPLICATION_REJECT', 'APPLICATION_REJECTED',
                      'APPLICATION_EXPIRED', 'APPLICATION_CLOSED',
                      'CENTRAL_PAUSE', 'CENTRAL_RESUME', 'CENTRAL_CLOSE', 'REPORT_UPHELD', 'REPORT_DISMISSED', 'SETTINGS_UPDATED')
          OR e.event LIKE 'OFFER\_CLOSED\_%' OR e.event LIKE 'OFFERS\_PAUSED\_%' OR e.event LIKE 'APPLICATION\_HIRED\_%')
     AND NOT EXISTS (SELECT 1 FROM public.network_applications a JOIN public.workers w ON w.id = a.worker_id
                      WHERE a.id = e.application_id AND w.user_id = e.actor_user_id)
     AND NOT ((v_all OR 'DECISION' = ANY (p_sources)) AND e.event IN ('CENTRAL_PAUSE', 'CENTRAL_RESUME', 'CENTRAL_CLOSE', 'REPORT_UPHELD', 'REPORT_DISMISSED', 'SETTINGS_UPDATED')
              AND EXISTS (SELECT 1 FROM public.network_admin_decisions d
                           WHERE d.occurred_at = e.occurred_at AND d.actor_user_id = e.actor_user_id
                             AND d.kind = CASE WHEN e.event LIKE 'CENTRAL\_%' THEN 'OFFER_ACTION' WHEN e.event LIKE 'REPORT\_%' THEN 'REPORT_REVIEW' ELSE 'SETTINGS_CHANGE' END)
              AND (p_org IS NULL OR EXISTS (SELECT 1 FROM public.network_admin_decisions d2 WHERE d2.occurred_at = e.occurred_at AND d2.actor_user_id = e.actor_user_id
                                               AND (d2.organization_id = p_org OR d2.kind = 'SETTINGS_CHANGE'))))
  UNION ALL
  SELECT v.verified_at, 2, v.id::text || ':V', 'IDENTITY', 'IDENTITY_VERIFIED', NULL, NULL, false, v.organization_id, NULL, NULL, NULL,
         v.verified_by_user_id, NULL, false, NULL, NULL
    FROM public.organization_identity_verifications v
   WHERE (v_all OR 'IDENTITY' = ANY (p_sources)) AND p_offer IS NULL AND (p_org IS NULL OR v.organization_id = p_org)
     AND (p_as_of IS NULL OR v.verified_at <= p_as_of)
  UNION ALL
  SELECT v.revoked_at, 2, v.id::text || ':R', 'IDENTITY', 'IDENTITY_REVOKED', NULL, NULL, false, v.organization_id, NULL, NULL, NULL,
         v.revoked_by_user_id, v.revoke_reason, v.revoke_reason IS NULL, NULL, NULL
    FROM public.organization_identity_verifications v
   WHERE v.revoked_at IS NOT NULL AND (v_all OR 'IDENTITY' = ANY (p_sources)) AND p_offer IS NULL AND (p_org IS NULL OR v.organization_id = p_org)
     AND (p_as_of IS NULL OR v.revoked_at <= p_as_of)
  UNION ALL
  SELECT pe.occurred_at, 1, pe.id::text, 'PRODUCT', 'PRODUCT_' || pe.product, CASE WHEN pe.enabled THEN 'ENABLED' ELSE 'DISABLED' END, NULL, false,
         pe.organization_id, NULL, NULL, NULL, pe.actor_user_id, pe.reason, false, NULL, NULL
    FROM public.organization_product_events pe
   WHERE (v_all OR 'PRODUCT' = ANY (p_sources)) AND p_offer IS NULL AND (p_org IS NULL OR pe.organization_id = p_org)
     AND (p_as_of IS NULL OR pe.occurred_at <= p_as_of);
END $$;
DROP FUNCTION IF EXISTS public.app_network_org_note(text, text, text);
DROP FUNCTION IF EXISTS public.app_network_org_reason_allowed(text, text);
DROP FUNCTION IF EXISTS public.app_network_org_reason_label(text);
-- Texto exacto de 212.
CREATE OR REPLACE FUNCTION public.app_platform_network_offer_action_v2(p_offer uuid, p_action text, p_reason text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_actor uuid := public.app_network_require_central();
  v_reason text;
  v_org uuid;
  v_result text;
BEGIN
  IF char_length(btrim(COALESCE(p_reason, ''))) NOT BETWEEN 10 AND 300 THEN RAISE EXCEPTION 'REASON_REQUIRED' USING ERRCODE = 'P0001'; END IF;
  SELECT organization_id INTO v_org FROM public.network_offers WHERE id = p_offer FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NETWORK_OFFER_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  v_reason := public.app_network_admin_reason(p_reason, v_org, p_offer);
  PERFORM public.app_platform_network_offer_action(p_offer, p_action, v_reason);
  SELECT status INTO v_result FROM public.network_offers WHERE id = p_offer;
  INSERT INTO public.network_admin_decisions (actor_user_id, kind, organization_id, offer_id, action, result, reason)
  VALUES (v_actor, 'OFFER_ACTION', v_org, p_offer, p_action, v_result, v_reason);
  RETURN v_result;
END $$;
REVOKE ALL ON FUNCTION public.app_network_audit_rows(uuid, uuid, text[], timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_network_audit_rows(uuid, uuid, text[], timestamptz) FROM app_runtime;
ALTER TABLE public.network_offers DROP CONSTRAINT IF EXISTS network_offers_paused_reason_check;
ALTER TABLE public.network_offers ADD CONSTRAINT network_offers_paused_reason_check CHECK (
  paused_reason IS NULL OR paused_reason = ANY (ARRAY['REPORTS', 'CENTRAL', 'IDENTITY', 'NETWORK_OFF', 'SUSPENDED']));
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'network_org_decisions_append_only' AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'network_admin_decisions_append_only' AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'network_events_decision_audit_required' AND NOT tgisinternal) THEN
    RAISE EXCEPTION '215 rollback: evidence protection and phase 2 must remain';
  END IF;
END $$;
DELETE FROM public.schema_migrations WHERE filename = '215_network_liberacion_pausa.sql';
COMMIT;
