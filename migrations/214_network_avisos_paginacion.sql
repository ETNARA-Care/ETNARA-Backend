-- 214 · ETNARA Network N5B: avisos de identidad por vencer (A5), paginación de ofertas y reportes (A6), motivos por
-- categoría con texto libre limitado, nombres en motivos sin falsos positivos y cursor de auditoría coherente.
-- 15-dic-2026. Autorizado por Rafa (18:16) para implementar en rama aislada; sin fusionar ni desplegar.
--
-- Solo AÑADE, sobre 213 (N5A fase 2, motivo obligatorio). No toca 198 ni sus funciones (N1 congelado) ni ninguna
-- función de 212/213, salvo UNA: app_network_admin_reason (el filtro de motivos), que se redefine para resolver la
-- observación de N5A. La reversión ordinaria (ops/214_…rollback.sql) restaura su texto exacto de 212.
--   * A5: network_identity_expiry_alerts (una fila por verificación y umbral: 30 días, 7 días y vencida). La tarea
--     periódica avisa a ETNARA Central y, a 7 días, otra vez a la organización. Idempotente por clave primaria: dos
--     tareas a la vez o repetidas nunca duplican avisos. Días contados en la fecha de Puerto Rico.
--   * A6: lecturas paginadas con cursor (fecha con microsegundos + id) para ofertas y reportes; ninguna oferta queda
--     fuera por antigüedad.
--   * Motivos: funciones _v3 con categoría predefinida y nota opcional (obligatoria en «Otro motivo», máximo 200). Envuelven
--     a las _v2 de 212, así que la decisión se registra igual (y el trigger diferido de 213 la sigue exigiendo).
--   * Auditoría: _v2 con «hasta» fijo (asOf) y conteo para detectar filas que llegan tarde por transacciones largas.
-- app_runtime no recibe acceso a ninguna tabla nueva: todo pasa por funciones SECURITY DEFINER con search_path fijo.

-- 0. Requisito: 213 aplicada ---------------------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regprocedure('public.app_network_decision_audit_required()') IS NULL
     OR to_regprocedure('public.app_platform_network_audit(uuid, uuid, text[], timestamptz, timestamptz, timestamptz, integer, text, integer)') IS NULL THEN
    RAISE EXCEPTION '214 requires migrations 212 and 213 (N5A) to be applied first';
  END IF;
END $$;

-- 1. Nombres en motivos SIN consultar quién está registrado ---------------------------------------------------------
-- Cualquier regla que dependa del registro (cuidadoras, residentes) se puede observar: probando nombres, quien escribe
-- sabría cuáles existen. Por eso el motivo administrativo se filtra con una regla FIJA, igual para cualquier texto:
-- una palabra (3+ letras) con mayúscula inicial a media frase es un posible nombre propio y se rechaza, salvo que sea un término
-- de una lista fija (ETNARA, meses, días, siglas de agencias…) o forme el nombre completo de un municipio de Puerto Rico.
-- Cuentan como inicio de frase: el principio, y lo que sigue a «.», «!», «?», «¡», «¿», «:», «;» o un salto de línea.
-- Al inicio de una frase la mayúscula no distingue un nombre (límite documentado: «Zuleika llamó» pasa; la interfaz
-- lo advierte y oculta lo que detecta al mostrar). La palabra devuelta es la que escribió Central, nunca un dato del registro.
CREATE OR REPLACE FUNCTION public.app_network_name_norm(p text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $$
  SELECT translate(lower(COALESCE(p, '')), 'áéíóúüàèìòùâêîôûäëïö', 'aeiouuaeiouaeiouaeio')
$$;

CREATE OR REPLACE FUNCTION public.app_network_reason_allowed_capitals()
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $$
  SELECT ARRAY[
    'etnara','central','network','care','smartmatch','wallet','puerto','rico','pr','ee','uu','usa',
    'enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','setiembre','octubre','noviembre','diciembre',
    'lunes','martes','miercoles','jueves','viernes','sabado','domingo',
    'dtop','crim','irs','ssa','osha','hipaa','adsef','ases','daco','id','ok','registro','comerciante','hacienda','departamento',
    'licencia','gobierno','estado','ley','salud','medicare','medicaid','cpr','hha','ath','cna','lpn'
  ]::text[]
$$;

-- Devuelve la palabra (tal como la escribió Central) que parece un nombre propio, o NULL. No lee ninguna tabla.
CREATE OR REPLACE FUNCTION public.app_network_reason_proper_name(p_text text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $$
  WITH toks AS (
    SELECT t.ord, m[1] AS sep, m[2] AS word
      FROM regexp_matches(COALESCE(p_text, ''), '([^[:alpha:]]*)([[:alpha:]]+)', 'g') WITH ORDINALITY AS t(m, ord)
  ), muni AS (
    -- Palabras que forman, con sus vecinas separadas solo por espacios, el nombre completo de un municipio (1 a 3 palabras).
    SELECT DISTINCT x.ord
      FROM toks a
     CROSS JOIN generate_series(0, 2) AS len
     CROSS JOIN LATERAL (SELECT string_agg(t2.word, ' ' ORDER BY t2.ord) AS span, bool_and(t2.ord = a.ord OR t2.sep ~ '^[[:space:]]+$') AS tight,
                                count(*) AS n
                           FROM toks t2 WHERE t2.ord BETWEEN a.ord AND a.ord + len) sp
     CROSS JOIN LATERAL generate_series(a.ord, a.ord + len) AS x(ord)
     WHERE sp.n = len + 1 AND sp.tight AND public.app_pr_municipality_valid(sp.span)
  )
  SELECT t.word FROM toks t
   WHERE left(t.word, 1) <> lower(left(t.word, 1))
     -- Letras sueltas o pares (códigos como «N5A», «R3-2», «Z») no son nombres.
     AND char_length(t.word) >= 3
     AND t.ord > 1 AND t.sep !~ '[.!?¡¿:;]' AND t.sep !~ E'\n'
     AND NOT (public.app_network_name_norm(t.word) = ANY (public.app_network_reason_allowed_capitals()))
     AND NOT EXISTS (SELECT 1 FROM muni WHERE muni.ord = t.ord)
   ORDER BY t.ord LIMIT 1
$$;

-- Redefinición (la única de una función de 212): mismo contrato. El filtro de 198 se usa SIN la organización (sin
-- comparar con nombres de residentes) y el de nombres es la regla fija anterior. Ninguna respuesta depende de quién
-- está registrado. La palabra detectada va en HINT (categoría NAME) para que Central sepa qué cambiar.
CREATE OR REPLACE FUNCTION public.app_network_admin_reason(p_reason text, p_org uuid, p_offer uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v text := btrim(COALESCE(p_reason, ''));
  c text;
  w text;
BEGIN
  IF char_length(v) NOT BETWEEN 10 AND 300 THEN RAISE EXCEPTION 'REASON_REQUIRED' USING ERRCODE = 'P0001'; END IF;
  c := public.app_network_text_problem(v, NULL);
  IF c IS NOT NULL THEN RAISE EXCEPTION 'NETWORK_REASON_NOT_ALLOWED' USING ERRCODE = 'P0001', DETAIL = c; END IF;
  w := public.app_network_reason_proper_name(v);
  IF w IS NOT NULL THEN
    RAISE EXCEPTION 'NETWORK_REASON_NOT_ALLOWED' USING ERRCODE = 'P0001', DETAIL = 'NAME', HINT = left(w, 60);
  END IF;
  RETURN v;
END $$;

-- 2. Motivos por categoría y nota limitada --------------------------------------------------------------------------
-- La categoría fija el texto inicial del motivo; la nota (opcional, obligatoria en OTRO) se añade detrás. El motivo
-- compuesto pasa por el mismo filtro y queda registrado por las _v2. La categoría se reconoce después por ese inicio.
CREATE OR REPLACE FUNCTION public.app_network_reason_label(p_code text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $$
  SELECT CASE p_code
    WHEN 'PAGO_ENGANOSO' THEN 'Pago o condiciones engañosas'
    WHEN 'CONTENIDO_INAPROPIADO' THEN 'Contenido inapropiado o discriminatorio'
    WHEN 'DATOS_CONTACTO' THEN 'Datos de contacto fuera de la plataforma'
    WHEN 'INFORMACION_FALSA' THEN 'Información falsa o incompleta'
    WHEN 'IDENTIDAD_EN_REVISION' THEN 'Identidad de la organización en revisión'
    WHEN 'A_PETICION_ORGANIZACION' THEN 'A petición de la organización'
    WHEN 'REVISION_SIN_PROBLEMAS' THEN 'Revisión completada sin problemas'
    WHEN 'CORREGIDA_POR_ORGANIZACION' THEN 'La organización corrigió la oferta'
    WHEN 'SIN_EVIDENCIA' THEN 'Sin evidencia suficiente tras revisar'
    WHEN 'NO_INCUMPLE' THEN 'La oferta no incumple las normas'
    WHEN 'REPORTE_DUPLICADO' THEN 'Reporte duplicado de otro ya revisado'
    WHEN 'AJUSTE_OPERATIVO' THEN 'Ajuste operativo de los límites'
    WHEN 'PREVENCION_ABUSO' THEN 'Prevención de abuso o uso indebido'
    WHEN 'OTRO' THEN 'Otro motivo'
  END
$$;

-- Categorías admitidas por tipo de decisión y acción.
CREATE OR REPLACE FUNCTION public.app_network_reason_allowed(p_kind text, p_action text, p_code text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $$
  SELECT CASE
    WHEN p_kind = 'OFFER_ACTION' AND p_action IN ('PAUSE', 'CLOSE') THEN p_code = ANY (ARRAY['PAGO_ENGANOSO', 'CONTENIDO_INAPROPIADO', 'DATOS_CONTACTO',
         'INFORMACION_FALSA', 'IDENTIDAD_EN_REVISION', 'A_PETICION_ORGANIZACION', 'OTRO'])
    WHEN p_kind = 'OFFER_ACTION' AND p_action = 'RESUME' THEN p_code = ANY (ARRAY['REVISION_SIN_PROBLEMAS', 'CORREGIDA_POR_ORGANIZACION',
         'A_PETICION_ORGANIZACION', 'OTRO'])
    WHEN p_kind = 'REPORT_REVIEW' AND p_action = 'UPHELD' THEN p_code = ANY (ARRAY['PAGO_ENGANOSO', 'CONTENIDO_INAPROPIADO', 'DATOS_CONTACTO',
         'INFORMACION_FALSA', 'OTRO'])
    WHEN p_kind = 'REPORT_REVIEW' AND p_action = 'DISMISSED' THEN p_code = ANY (ARRAY['SIN_EVIDENCIA', 'NO_INCUMPLE', 'REPORTE_DUPLICADO', 'OTRO'])
    WHEN p_kind = 'SETTINGS_CHANGE' AND p_action = 'SET' THEN p_code = ANY (ARRAY['AJUSTE_OPERATIVO', 'PREVENCION_ABUSO', 'OTRO'])
    ELSE false
  END
$$;

CREATE OR REPLACE FUNCTION public.app_network_reason_compose(p_kind text, p_action text, p_code text, p_note text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public AS $$
DECLARE
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
BEGIN
  IF p_code IS NULL OR NOT public.app_network_reason_allowed(p_kind, p_action, p_code) THEN
    RAISE EXCEPTION 'NETWORK_REASON_CODE_INVALID' USING ERRCODE = 'P0001';
  END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 200 THEN RAISE EXCEPTION 'REASON_REQUIRED' USING ERRCODE = 'P0001'; END IF;
  IF p_code = 'OTRO' AND (v_note IS NULL OR char_length(v_note) < 10) THEN RAISE EXCEPTION 'REASON_REQUIRED' USING ERRCODE = 'P0001'; END IF;
  RETURN public.app_network_reason_label(p_code) || CASE WHEN v_note IS NULL THEN '' ELSE '. ' || v_note END;
END $$;

-- Categoría de un motivo ya registrado (por su inicio exacto); NULL si es texto libre.
CREATE OR REPLACE FUNCTION public.app_network_reason_category(p_reason text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $$
  SELECT c FROM unnest(ARRAY['PAGO_ENGANOSO', 'CONTENIDO_INAPROPIADO', 'DATOS_CONTACTO', 'INFORMACION_FALSA', 'IDENTIDAD_EN_REVISION',
                             'A_PETICION_ORGANIZACION', 'REVISION_SIN_PROBLEMAS', 'CORREGIDA_POR_ORGANIZACION', 'SIN_EVIDENCIA', 'NO_INCUMPLE',
                             'REPORTE_DUPLICADO', 'AJUSTE_OPERATIVO', 'PREVENCION_ABUSO', 'OTRO']) AS c
   WHERE p_reason = public.app_network_reason_label(c) OR left(p_reason, char_length(public.app_network_reason_label(c)) + 2) = public.app_network_reason_label(c) || '. '
   LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.app_platform_network_offer_action_v3(p_offer uuid, p_action text, p_code text, p_note text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_network_require_central();
  RETURN public.app_platform_network_offer_action_v2(p_offer, p_action, public.app_network_reason_compose('OFFER_ACTION', p_action, p_code, p_note));
END $$;

CREATE OR REPLACE FUNCTION public.app_platform_network_review_report_v3(p_report uuid, p_decision text, p_code text, p_note text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_network_require_central();
  RETURN public.app_platform_network_review_report_v2(p_report, p_decision, public.app_network_reason_compose('REPORT_REVIEW', p_decision, p_code, p_note));
END $$;

CREATE OR REPLACE FUNCTION public.app_platform_network_set_settings_v3(p_offers integer, p_applications integer, p_threshold integer, p_code text,
                                                                     p_note text, p_expected timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.app_network_require_central();
  PERFORM public.app_platform_network_set_settings_v2(p_offers, p_applications, p_threshold,
                                                      public.app_network_reason_compose('SETTINGS_CHANGE', 'SET', p_code, p_note), p_expected);
END $$;

-- 3. A6 · ofertas y reportes paginados (cursor estable: instante con microsegundos + id) ----------------------------
-- published_at y created_at no cambian una vez fijados; con el id como desempate el orden es total: ninguna fila se
-- repite ni se salta. Una oferta o un reporte que cambia de estado mientras se pagina aparece según su estado al leer
-- cada página (el filtro es por estado actual).
CREATE OR REPLACE FUNCTION public.app_platform_network_offers_page(p_org uuid, p_status text, p_cursor_ts timestamptz, p_cursor_id uuid, p_limit integer)
RETURNS TABLE (id uuid, organization_id uuid, organization_name text, status text, title text, municipality text, starts_at timestamptz,
               pay_type text, pay_amount_cents integer, seats integer, applications integer, accepted_applications integer, pending_reports integer,
               paused_reason text, closed_reason text, published_at timestamptz, expires_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 101);
BEGIN
  PERFORM public.app_network_require_central();
  IF (p_cursor_ts IS NULL) <> (p_cursor_id IS NULL) THEN RAISE EXCEPTION 'INVALID_PAYLOAD' USING ERRCODE = '22023'; END IF;
  RETURN QUERY
  SELECT o.id, o.organization_id, org.name, o.status, o.title, o.municipality, o.starts_at, o.pay_type, o.pay_amount_cents, o.seats,
         (SELECT count(*)::integer FROM public.network_applications a WHERE a.offer_id = o.id),
         (SELECT count(*)::integer FROM public.network_applications a WHERE a.offer_id = o.id AND a.status = 'ACCEPTED'),
         (SELECT count(*)::integer FROM public.network_offer_reports r WHERE r.offer_id = o.id AND r.status = 'PENDING'),
         o.paused_reason, CASE WHEN o.status = 'CLOSED' THEN o.closed_reason END, o.published_at, o.expires_at
    FROM public.network_offers o JOIN public.organizations org ON org.id = o.organization_id
   WHERE (p_org IS NULL OR o.organization_id = p_org) AND (p_status IS NULL OR o.status = p_status) AND o.status <> 'DRAFT'
     AND (p_cursor_ts IS NULL OR (o.published_at, o.id) < (p_cursor_ts, p_cursor_id))
   ORDER BY o.published_at DESC, o.id DESC
   LIMIT v_limit;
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

CREATE INDEX IF NOT EXISTS network_offers_central_page_idx ON public.network_offers (published_at DESC, id DESC) WHERE status <> 'DRAFT';
CREATE INDEX IF NOT EXISTS network_offer_reports_central_page_idx ON public.network_offer_reports (created_at DESC, id DESC);

-- 4. A5 · avisos de identidad por vencer ----------------------------------------------------------------------------
-- Una fila por verificación y umbral (clave primaria): la misma verificación nunca recibe dos avisos del mismo umbral,
-- aunque la tarea corra dos veces a la vez, se repita o se revierta y reaplique esta migración (la tabla se conserva).
-- Solo se envía el umbral que toca hoy (si la tarea estuvo parada, no llegan de golpe los anteriores). Una verificación
-- nueva (renovación) empieza su propio ciclo; una revocada o reemplazada ya no recibe avisos.
CREATE TABLE IF NOT EXISTS public.network_identity_expiry_alerts (
  verification_id uuid NOT NULL,
  -- CENTRAL: D30, D7 y EXPIRED. ORGANIZATION: D7 (el de 30 días a la organización lo envía 198, una vez por verificación).
  audience        text NOT NULL CHECK (audience IN ('CENTRAL', 'ORGANIZATION')),
  threshold       text NOT NULL CHECK (threshold IN ('D30', 'D7', 'EXPIRED')),
  organization_id uuid NOT NULL,
  expires_on      date NOT NULL,
  pr_date         date NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (verification_id, audience, threshold),
  CHECK (audience = 'CENTRAL' OR threshold = 'D7')
);
ALTER TABLE public.network_identity_expiry_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.network_identity_expiry_alerts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.network_identity_expiry_alerts FROM PUBLIC;
REVOKE ALL ON TABLE public.network_identity_expiry_alerts FROM app_runtime;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'network_identity_expiry_alerts' AND policyname = 'platform_phi_deny') THEN
    CREATE POLICY platform_phi_deny ON public.network_identity_expiry_alerts AS RESTRICTIVE FOR ALL USING (false) WITH CHECK (false);
  END IF;
END $$;

-- Umbral que toca para p_days días restantes (fecha de Puerto Rico); NULL si ninguno.
CREATE OR REPLACE FUNCTION public.app_network_identity_threshold(p_days integer)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $$
  SELECT CASE WHEN p_days < -30 THEN NULL WHEN p_days < 0 THEN 'EXPIRED' WHEN p_days <= 7 THEN 'D7' WHEN p_days <= 30 THEN 'D30' END
$$;

-- Núcleo con el instante explícito (las pruebas lo usan para cruzar la medianoche de Puerto Rico). Sin permiso para
-- app_runtime: la tarea periódica llama a app_network_identity_expiry_tick(), que usa now().
CREATE OR REPLACE FUNCTION public.app_network_identity_expiry_tick_at(p_now timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_today date := (p_now AT TIME ZONE 'America/Puerto_Rico')::date;
  v record;
  v_th text;
  v_new boolean;
  n_central integer := 0; n_org integer := 0; n_expired integer := 0;
  v_central boolean;
BEGIN
  -- Dos destinatarios independientes: si uno no tiene a nadie activo, el otro recibe su aviso igual. A quien no tiene a
  -- nadie activo no se le registra nada: su aviso sale en la primera corrida en que lo haya (mientras siga en su umbral).
  v_central := EXISTS (SELECT 1 FROM public.platform_admins pa JOIN public.users u ON u.id = pa.user_id AND u.status = 'active' WHERE pa.revoked_at IS NULL);
  IF v_central THEN
    FOR v IN SELECT iv.id, iv.organization_id, iv.expires_on
               FROM public.organization_identity_verifications iv
              WHERE iv.revoked_at IS NULL AND iv.expires_on IS NOT NULL
                AND iv.expires_on BETWEEN v_today - 30 AND v_today + 30
                AND public.app_network_identity_threshold(iv.expires_on - v_today) IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM public.network_identity_expiry_alerts a
                                 WHERE a.verification_id = iv.id AND a.audience = 'CENTRAL'
                                   AND a.threshold = public.app_network_identity_threshold(iv.expires_on - v_today))
              ORDER BY iv.expires_on, iv.id LIMIT 500 LOOP
      v_th := public.app_network_identity_threshold(v.expires_on - v_today);
      INSERT INTO public.network_identity_expiry_alerts (verification_id, audience, threshold, organization_id, expires_on, pr_date)
      VALUES (v.id, 'CENTRAL', v_th, v.organization_id, v.expires_on, v_today)
      ON CONFLICT DO NOTHING RETURNING true INTO v_new;
      CONTINUE WHEN v_new IS NULL;
      v_new := NULL;
      INSERT INTO public.notifications (organization_id, user_id, notification_type, related_entity_type, related_entity_id, channel, status)
      SELECT v.organization_id, pa.user_id,
             CASE WHEN v_th = 'EXPIRED' THEN 'NETWORK_IDENTITY_EXPIRED_CENTRAL' ELSE 'NETWORK_IDENTITY_EXPIRING_CENTRAL' END,
             'organization', v.organization_id, 'in_app', 'pending'
        FROM public.platform_admins pa JOIN public.users u ON u.id = pa.user_id AND u.status = 'active'
       WHERE pa.revoked_at IS NULL;
      n_central := n_central + 1;
      IF v_th = 'EXPIRED' THEN n_expired := n_expired + 1; END IF;
    END LOOP;
  END IF;
  -- Organización: recordatorio de 7 días (del 7.º día al último vigente), solo si tiene administración activa.
  FOR v IN SELECT iv.id, iv.organization_id, iv.expires_on
             FROM public.organization_identity_verifications iv
            WHERE iv.revoked_at IS NULL AND iv.expires_on IS NOT NULL
              AND iv.expires_on BETWEEN v_today AND v_today + 7
              AND EXISTS (SELECT 1 FROM public.app_network_org_admin_users(iv.organization_id))
              AND NOT EXISTS (SELECT 1 FROM public.network_identity_expiry_alerts a
                               WHERE a.verification_id = iv.id AND a.audience = 'ORGANIZATION' AND a.threshold = 'D7')
            ORDER BY iv.expires_on, iv.id LIMIT 500 LOOP
    INSERT INTO public.network_identity_expiry_alerts (verification_id, audience, threshold, organization_id, expires_on, pr_date)
    VALUES (v.id, 'ORGANIZATION', 'D7', v.organization_id, v.expires_on, v_today)
    ON CONFLICT DO NOTHING RETURNING true INTO v_new;
    CONTINUE WHEN v_new IS NULL;
    v_new := NULL;
    PERFORM public.app_network_notify_admins(v.organization_id, 'NETWORK_IDENTITY_EXPIRING', 'organization', v.organization_id);
    n_org := n_org + 1;
  END LOOP;
  RETURN jsonb_build_object('identityAlertsCentral', n_central, 'identityRemindersOrg', n_org, 'identityExpiredAlerts', n_expired,
                            'noCentralAdmin', CASE WHEN v_central THEN 0 ELSE 1 END);
END $$;

CREATE OR REPLACE FUNCTION public.app_network_identity_expiry_tick()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  -- Como la tarea de 198: sin SHIFT_BOARD no hace nada, aunque la llame app_runtime directamente.
  IF NOT public.app_platform_feature_enabled('SHIFT_BOARD') THEN RETURN jsonb_build_object('skipped', true); END IF;
  RETURN public.app_network_identity_expiry_tick_at(now());
END $$;

-- Lista de Central: verificaciones vigentes por vencer (y vencidas hace ≤ 30 días), con los avisos ya enviados.
CREATE OR REPLACE FUNCTION public.app_platform_network_identity_expiring(p_days integer)
RETURNS TABLE (organization_id uuid, organization_name text, verification_id uuid, expires_on date, days_left integer,
               alerts text[], org_alerts text[], offers_paused_identity integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
DECLARE
  v_today date := (now() AT TIME ZONE 'America/Puerto_Rico')::date;
  v_days integer := LEAST(GREATEST(COALESCE(p_days, 30), 0), 90);
BEGIN
  PERFORM public.app_network_require_central();
  RETURN QUERY
  SELECT iv.organization_id, org.name, iv.id, iv.expires_on, (iv.expires_on - v_today)::integer,
         COALESCE((SELECT array_agg(a.threshold ORDER BY a.created_at) FROM public.network_identity_expiry_alerts a WHERE a.verification_id = iv.id AND a.audience = 'CENTRAL'), ARRAY[]::text[]),
         -- Organización: el de 30 días lo registra 198 (expiry_notice_sent_at); el de 7 días, esta tabla.
         (CASE WHEN iv.expiry_notice_sent_at IS NOT NULL THEN ARRAY['D30'] ELSE ARRAY[]::text[] END)
           || COALESCE((SELECT array_agg(a.threshold) FROM public.network_identity_expiry_alerts a WHERE a.verification_id = iv.id AND a.audience = 'ORGANIZATION'), ARRAY[]::text[]),
         (SELECT count(*)::integer FROM public.network_offers o WHERE o.organization_id = iv.organization_id AND o.status = 'PAUSED' AND o.paused_reason = 'IDENTITY')
    FROM public.organization_identity_verifications iv
    JOIN public.organizations org ON org.id = iv.organization_id
   WHERE iv.revoked_at IS NULL AND iv.expires_on BETWEEN v_today - 30 AND v_today + v_days
   ORDER BY iv.expires_on, org.name, iv.id
   LIMIT 200;
END $$;

-- 5. Auditoría coherente al paginar (residuales de N5A) --------------------------------------------------------------
-- (b) Retenciones por reportes «solo el día»: se ordenan al inicio del día y se incluyen por FECHA respecto de asOf (nunca
--     por su hora real, que no se muestra ni se puede deducir variando asOf). La clave es oferta + día + ordinal (como en
--     212); el ordinal crece al final. Una de hoy que llega a mitad de la navegación y cae en lo ya visto la señala el
--     conteo (abajo). asOf, además, solo vale 30 minutos (ruta y funciones): defensa adicional, no la protección principal.
-- (a) Transacciones largas: una fila con hora anterior a asOf puede confirmarse cuando ya pasó su página. No se puede
--     reordenar sin la hora de confirmación, así que se DETECTA: la función de conteo dice cuántas filas hay hasta la
--     última vista; si son más de las cargadas, la interfaz pide recargar. Nunca hay omisiones silenciosas.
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

CREATE OR REPLACE FUNCTION public.app_platform_network_audit_v2(p_org uuid, p_offer uuid, p_sources text[], p_from timestamptz, p_to timestamptz,
                                                               p_as_of timestamptz, p_cursor_ts timestamptz, p_cursor_src integer, p_cursor_key text,
                                                               p_limit integer)
RETURNS TABLE (sort_ts timestamptz, src integer, key text, source text, kind text, action text, result text, day_only boolean,
               organization_id uuid, organization_name text, offer_id uuid, offer_title text, report_id uuid, batch_of_report_id uuid,
               actor_email text, reason text, reason_code text, reason_missing boolean, before_values jsonb, after_values jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 101);
BEGIN
  PERFORM public.app_network_require_central();
  IF p_as_of IS NULL OR (p_cursor_ts IS NULL) <> (p_cursor_src IS NULL) OR (p_cursor_ts IS NULL) <> (p_cursor_key IS NULL) THEN
    RAISE EXCEPTION 'INVALID_PAYLOAD' USING ERRCODE = '22023';
  END IF;
  IF p_as_of > now() OR p_as_of < now() - interval '30 minutes' THEN RAISE EXCEPTION 'NETWORK_AUDIT_CURSOR_EXPIRED' USING ERRCODE = 'P0001'; END IF;
  RETURN QUERY
  SELECT r.sort_ts, r.src, r.key, r.source, r.kind, r.action, r.result, r.day_only, r.organization_id, org.name, r.offer_id, o.title,
         r.report_id, r.batch_of_report_id, u.email, r.reason,
         CASE WHEN r.source = 'DECISION' AND public.app_network_reason_allowed(r.kind, r.action, public.app_network_reason_category(r.reason))
              THEN public.app_network_reason_category(r.reason) END, r.reason_missing, r.before_values, r.after_values
    FROM public.app_network_audit_rows(p_org, p_offer, p_sources, p_as_of) r
    LEFT JOIN public.organizations org ON org.id = r.organization_id
    LEFT JOIN public.network_offers o ON o.id = r.offer_id
    LEFT JOIN public.users u ON u.id = r.actor
   WHERE (p_from IS NULL OR r.sort_ts >= p_from) AND (p_to IS NULL OR r.sort_ts < p_to)
     AND (p_cursor_ts IS NULL OR (r.sort_ts, r.src, r.key) < (p_cursor_ts, p_cursor_src, p_cursor_key))
   ORDER BY r.sort_ts DESC, r.src DESC, r.key DESC
   LIMIT v_limit;
END $$;

-- Cuántas filas hay desde la primera hasta (incluida) la última que vio la interfaz, con los mismos filtros y asOf.
CREATE OR REPLACE FUNCTION public.app_platform_network_audit_count(p_org uuid, p_offer uuid, p_sources text[], p_from timestamptz, p_to timestamptz,
                                                                  p_as_of timestamptz, p_through_ts timestamptz, p_through_src integer, p_through_key text)
RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v integer;
BEGIN
  PERFORM public.app_network_require_central();
  IF p_as_of IS NULL OR p_through_ts IS NULL OR p_through_src IS NULL OR p_through_key IS NULL THEN
    RAISE EXCEPTION 'INVALID_PAYLOAD' USING ERRCODE = '22023';
  END IF;
  IF p_as_of > now() OR p_as_of < now() - interval '30 minutes' THEN RAISE EXCEPTION 'NETWORK_AUDIT_CURSOR_EXPIRED' USING ERRCODE = 'P0001'; END IF;
  SELECT count(*)::integer INTO v
    FROM public.app_network_audit_rows(p_org, p_offer, p_sources, p_as_of) r
   WHERE (p_from IS NULL OR r.sort_ts >= p_from) AND (p_to IS NULL OR r.sort_ts < p_to)
     AND (r.sort_ts, r.src, r.key) >= (p_through_ts, p_through_src, p_through_key);
  RETURN v;
END $$;

-- 6. Permisos -------------------------------------------------------------------------------------------------------
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
      'public.app_network_reason_proper_name(text)', 'public.app_network_reason_allowed_capitals()', 'public.app_network_name_norm(text)', 'public.app_network_reason_label(text)',
      'public.app_network_reason_allowed(text, text, text)', 'public.app_network_reason_compose(text, text, text, text)',
      'public.app_network_reason_category(text)', 'public.app_network_identity_threshold(integer)',
      'public.app_network_identity_expiry_tick_at(timestamptz)', 'public.app_network_audit_rows(uuid, uuid, text[], timestamptz)',
      'public.app_network_admin_reason(text, uuid, uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM app_runtime', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
      'public.app_platform_network_offer_action_v3(uuid, text, text, text)', 'public.app_platform_network_review_report_v3(uuid, text, text, text)',
      'public.app_platform_network_set_settings_v3(integer, integer, integer, text, text, timestamptz)',
      'public.app_platform_network_offers_page(uuid, text, timestamptz, uuid, integer)',
      'public.app_platform_network_reports_page(text, uuid, uuid, timestamptz, uuid, integer)',
      'public.app_network_identity_expiry_tick()', 'public.app_platform_network_identity_expiring(integer)',
      'public.app_platform_network_audit_v2(uuid, uuid, text[], timestamptz, timestamptz, timestamptz, timestamptz, integer, text, integer)',
      'public.app_platform_network_audit_count(uuid, uuid, text[], timestamptz, timestamptz, timestamptz, timestamptz, integer, text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_runtime', f);
  END LOOP;
END $$;

-- 7. Comprobación final (falla cerrada) -----------------------------------------------------------------------------
DO $$
BEGIN
  -- La tabla de avisos debe tener la forma actual (con destinatario): una versión anterior de esta rama no lo tenía.
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'network_identity_expiry_alerts' AND column_name = 'audience') THEN
    RAISE EXCEPTION '214 final check: network_identity_expiry_alerts must have the audience column (drop the table from an earlier draft first)';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.role_table_grants
              WHERE grantee IN ('app_runtime', 'PUBLIC') AND table_schema = 'public' AND table_name = 'network_identity_expiry_alerts') THEN
    RAISE EXCEPTION '214 final check: no direct privileges on network_identity_expiry_alerts';
  END IF;
  IF has_function_privilege('app_runtime', 'public.app_network_identity_expiry_tick_at(timestamptz)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_network_audit_rows(uuid, uuid, text[], timestamptz)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_network_reason_proper_name(text)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_network_admin_reason(text, uuid, uuid)', 'EXECUTE')
     -- La fase 2 sigue intacta: sin permiso a las decisiones de 198 ni a las «_legacy».
     OR has_function_privilege('app_runtime', 'public.app_platform_network_offer_action(uuid, text, text)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_platform_network_review_report_legacy(uuid, text)', 'EXECUTE')
     OR to_regprocedure('public.app_network_decision_audit_required()') IS NULL THEN
    RAISE EXCEPTION '214 final check: unexpected function privileges or phase 2 missing';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public' AND p.proname IN ('app_network_admin_reason',
                     'app_platform_network_offer_action_v3', 'app_platform_network_review_report_v3', 'app_platform_network_set_settings_v3',
                     'app_platform_network_offers_page', 'app_platform_network_reports_page', 'app_network_identity_expiry_tick_at',
                     'app_network_identity_expiry_tick', 'app_platform_network_identity_expiring', 'app_network_audit_rows',
                     'app_platform_network_audit_v2', 'app_platform_network_audit_count')
                AND (NOT p.prosecdef OR p.proconfig IS NULL OR NOT ('search_path=pg_catalog, public' = ANY (p.proconfig)))) THEN
    RAISE EXCEPTION '214 final check: every new function must be SECURITY DEFINER with a fixed search_path';
  END IF;
END $$;
