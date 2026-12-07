-- 193: ETNARA Perfil Profesional · PR 3b — verificación documental por la organización y elegibilidad (7-dic-2026).
-- Plan aprobado por Rafa el 7-dic-2026 (09:48) con estas decisiones:
--   D1 · A: revocar el consentimiento NO cancela un turno ya asignado. Al asignar se guarda qué verificación sostuvo
--        cada requisito; el inicio de ESA asignación la sigue aceptando, salvo vencimiento, fraude confirmado o
--        impedimento legal. Se avisa a la administración. Las asignaciones nuevas nunca usan una verificación
--        que ya no está vigente.
--   D2 · solo personas expresamente autorizadas (192), con acceso vigente al documento (alcance DOCUMENT) y que
--        hayan abierto la versión vigente que verifican.
--   D3 · doble interruptor: CAREGIVER_WALLET_VERIFICATION (plataforma) y CARTERA_VERIFICACION (organización).
--        Ambos apagados.
--   D4 · independientes excluidos: la opción no se puede encender en esa modalidad y el motor no consulta la cartera.
--   D5 · cualquier cambio en el documento o en sus datos relevantes deja la verificación como histórica.
--
-- QUÉ ES Y QUÉ NO ES: una «verificación documental» es la revisión que hace una organización de un documento que la
-- cuidadora le compartió. NO es una acreditación profesional oficial, ni la emite, avala o comprueba ETNARA.
-- verification_kind = 'ORGANIZATION_DOCUMENT_REVIEW' lo deja explícito en los datos.
--
-- Vigente: aprobada, no invalidada, misma concesión activa con alcance DOCUMENT, relación laboral activa, mismo
-- archivo como versión vigente, credencial sin vencer y sin cambios, tipo habilitado, organización operativa y no
-- independiente, opción de la organización encendida y los dos interruptores de plataforma encendidos. Todo lo
-- demás es histórico: se conserva como evidencia y nunca cuenta para la elegibilidad ni para asignaciones nuevas.
--
-- No cambia ninguna política ni función existente. Añade disparadores y amplía dos restricciones CHECK
-- (organization_features y caregiver_wallet_events). Reversión: ops/193_caregiver_wallet_org_verification.rollback.sql.

-- ---------------------------------------------------------------------------------------------
-- 1) Interruptores (apagados)
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.platform_feature_switches DROP CONSTRAINT IF EXISTS platform_feature_switches_code_check;
ALTER TABLE public.platform_feature_switches ADD CONSTRAINT platform_feature_switches_code_check
  CHECK (code IN ('CAREGIVER_PROFILE_SIGNUP', 'SHIFT_BOARD', 'CAREGIVER_WALLET', 'CAREGIVER_WALLET_VERIFICATION'));
INSERT INTO public.platform_feature_switches (code, enabled, note, updated_at)
VALUES ('CAREGIVER_WALLET_VERIFICATION', false,
        '193: verificación documental por la organización y su uso en la elegibilidad. Apagada hasta el antivirus, la aprobación legal y la autorización de Rafa.',
        TIMESTAMPTZ '2026-12-07 00:00:00-04')
ON CONFLICT (code) DO NOTHING;

ALTER TABLE public.organization_features DROP CONSTRAINT IF EXISTS organization_features_feature_code_check;
ALTER TABLE public.organization_features ADD CONSTRAINT organization_features_feature_code_check
  CHECK (feature_code IN ('SMARTMATCH', 'EN_CAMINO', 'ACTIVITY_PHOTOS', 'FINANZAS', 'FACTURACION', 'SHIFT_REPORTS', 'PUSH_NOTIFICATIONS', 'CONTRACTS',
                          'HOGAR_CALENDARIO', 'HOGAR_ASIGNACIONES', 'HOGAR_PONCHES', 'DEMO_ENVIRONMENT', 'CARTERA_VERIFICACION'));
ALTER TABLE public.organization_feature_events DROP CONSTRAINT IF EXISTS organization_feature_events_feature_code_check;
ALTER TABLE public.organization_feature_events ADD CONSTRAINT organization_feature_events_feature_code_check
  CHECK (feature_code IN ('SMARTMATCH', 'EN_CAMINO', 'ACTIVITY_PHOTOS', 'FINANZAS', 'FACTURACION', 'SHIFT_REPORTS', 'PUSH_NOTIFICATIONS', 'CONTRACTS',
                          'HOGAR_CALENDARIO', 'HOGAR_ASIGNACIONES', 'HOGAR_PONCHES', 'DEMO_ENVIRONMENT', 'CARTERA_VERIFICACION'));

-- D4: CARTERA_VERIFICACION no se enciende en un proveedor independiente (apagar nunca se bloquea).
CREATE OR REPLACE FUNCTION public.app_wallet_verification_feature_guard()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.feature_code = 'CARTERA_VERIFICACION' AND NEW.enabled IS TRUE AND EXISTS (
       SELECT 1 FROM public.organizations o WHERE o.id = NEW.organization_id AND o.organization_type = 'INDEPENDENT_PROVIDER') THEN
    RAISE EXCEPTION 'FEATURE_NOT_AVAILABLE_FOR_MODALITY' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.app_wallet_verification_feature_guard() FROM PUBLIC;
DROP TRIGGER IF EXISTS organization_features_wallet_verification_guard ON public.organization_features;
CREATE TRIGGER organization_features_wallet_verification_guard
  BEFORE INSERT OR UPDATE OF enabled, feature_code, organization_id ON public.organization_features
  FOR EACH ROW EXECUTE FUNCTION public.app_wallet_verification_feature_guard();

-- ---------------------------------------------------------------------------------------------
-- 2) Tablas
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.caregiver_wallet_org_verifications (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  verification_kind     text NOT NULL DEFAULT 'ORGANIZATION_DOCUMENT_REVIEW' CHECK (verification_kind = 'ORGANIZATION_DOCUMENT_REVIEW'),
  organization_id       uuid NOT NULL REFERENCES public.organizations(id),
  worker_id             uuid NOT NULL REFERENCES public.workers(id),
  grant_id              uuid NOT NULL REFERENCES public.caregiver_wallet_grants(id),
  credential_id         uuid NOT NULL,
  credential_type_id    uuid NOT NULL REFERENCES public.credential_types(id),
  decision              text NOT NULL CHECK (decision IN ('approved', 'rejected')),
  rejection_reason      text NULL CHECK (rejection_reason IN ('ILLEGIBLE', 'EXPIRED', 'DATA_MISMATCH', 'INCOMPLETE', 'TYPE_NOT_ACCEPTED', 'OTHER')),
  org_notes             text NULL CHECK (org_notes IS NULL OR char_length(org_notes) <= 1000),
  verified_by_user_id   uuid NOT NULL REFERENCES public.users(id),
  verified_by_role      text NOT NULL CHECK (verified_by_role IN ('ORGANIZATION_ADMIN', 'SUPERVISOR')),
  verified_by_name      text NOT NULL,
  verified_at           timestamptz NOT NULL DEFAULT now(),
  -- Copia de lo verificado (D5).
  snap_issuing_entity_name text NULL,
  snap_issued_at        date NULL,
  snap_expires_at       date NULL,
  snap_file_id          uuid NOT NULL,
  snap_file_version     integer NOT NULL,
  snap_file_sha256      text NOT NULL CHECK (snap_file_sha256 ~ '^[0-9a-f]{64}$'),
  -- Paso a histórica (la fila nunca se borra).
  invalidated_at        timestamptz NULL,
  invalidation_reason   text NULL CHECK (invalidation_reason IN ('GRANT_REVOKED', 'WORK_RELATIONSHIP_ENDED', 'ACCOUNT_CLOSURE', 'CREDENTIAL_DELETED',
                                                                 'CREDENTIAL_CHANGED', 'FILE_REPLACED', 'SUPERSEDED',
                                                                 'FRAUD_CONFIRMED', 'LEGAL_IMPEDIMENT')),
  invalidated_by_user_id uuid NULL,
  -- D1: fraude confirmado o impedimento legal también anulan las asignaciones ya hechas con esta verificación.
  blocks_existing       boolean NOT NULL DEFAULT false,
  CONSTRAINT caregiver_wallet_org_verifications_reject_shape CHECK ((decision = 'rejected') = (rejection_reason IS NOT NULL)),
  CONSTRAINT caregiver_wallet_org_verifications_invalid_shape CHECK ((invalidated_at IS NULL) = (invalidation_reason IS NULL)),
  CONSTRAINT caregiver_wallet_org_verifications_blocks_shape CHECK (NOT blocks_existing OR invalidation_reason IN ('FRAUD_CONFIRMED', 'LEGAL_IMPEDIMENT'))
);
-- Como máximo una verificación no invalidada por concesión: una nueva sustituye (SUPERSEDED) a la anterior.
CREATE UNIQUE INDEX IF NOT EXISTS caregiver_wallet_org_verifications_open_unique
  ON public.caregiver_wallet_org_verifications (grant_id) WHERE invalidated_at IS NULL;
CREATE INDEX IF NOT EXISTS caregiver_wallet_org_verifications_org_worker_idx
  ON public.caregiver_wallet_org_verifications (organization_id, worker_id, invalidated_at);
CREATE INDEX IF NOT EXISTS caregiver_wallet_org_verifications_credential_idx
  ON public.caregiver_wallet_org_verifications (credential_id) WHERE invalidated_at IS NULL;

-- D1: qué verificación sostuvo cada requisito de una asignación en el momento de crearla.
CREATE TABLE IF NOT EXISTS public.assignment_wallet_basis (
  assignment_id       uuid NOT NULL REFERENCES public.assignments(id) ON DELETE CASCADE,
  organization_id     uuid NOT NULL REFERENCES public.organizations(id),
  credential_type_id  uuid NOT NULL REFERENCES public.credential_types(id),
  verification_id     uuid NOT NULL REFERENCES public.caregiver_wallet_org_verifications(id),
  recorded_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (assignment_id, credential_type_id)
);
CREATE INDEX IF NOT EXISTS assignment_wallet_basis_verification_idx ON public.assignment_wallet_basis (verification_id);

-- Eventos nuevos en la auditoría de la cartera.
ALTER TABLE public.caregiver_wallet_events DROP CONSTRAINT IF EXISTS caregiver_wallet_events_event_check;
ALTER TABLE public.caregiver_wallet_events ADD CONSTRAINT caregiver_wallet_events_event_check CHECK (event IN (
  'CREDENTIAL_CREATED', 'CREDENTIAL_UPDATED', 'CREDENTIAL_DELETED', 'CREDENTIAL_EXPIRED',
  'UPLOAD_STARTED', 'DOCUMENT_UPLOADED', 'UPLOAD_ABORTED', 'DOCUMENT_DOWNLOADED', 'DOCUMENT_DELETED',
  'VERSION_PRUNED', 'ALERT_CREATED', 'CLOSURE_REQUESTED', 'CLOSURE_CANCELLED', 'CLOSURE_COMPLETED',
  'GRANT_CREATED', 'GRANT_REVOKED', 'ORG_VIEWED', 'ORG_DOWNLOADED',
  'ORG_VERIFIED', 'ORG_VERIFICATION_REJECTED', 'ORG_VERIFICATION_ANNULLED'));

-- ---------------------------------------------------------------------------------------------
-- 3) RLS y permisos: ninguna lectura directa para app_runtime; todo por funciones
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.caregiver_wallet_org_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.caregiver_wallet_org_verifications FORCE ROW LEVEL SECURITY;
ALTER TABLE public.assignment_wallet_basis ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assignment_wallet_basis FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.caregiver_wallet_org_verifications, public.assignment_wallet_basis FROM PUBLIC;
REVOKE ALL ON public.caregiver_wallet_org_verifications, public.assignment_wallet_basis FROM app_runtime;
DROP POLICY IF EXISTS platform_phi_deny ON public.caregiver_wallet_org_verifications;
CREATE POLICY platform_phi_deny ON public.caregiver_wallet_org_verifications AS RESTRICTIVE FOR ALL TO app_runtime
  USING (NOT public.app_is_superadmin()) WITH CHECK (NOT public.app_is_superadmin());
DROP POLICY IF EXISTS platform_phi_deny ON public.assignment_wallet_basis;
CREATE POLICY platform_phi_deny ON public.assignment_wallet_basis AS RESTRICTIVE FOR ALL TO app_runtime
  USING (NOT public.app_is_superadmin()) WITH CHECK (NOT public.app_is_superadmin());

-- ---------------------------------------------------------------------------------------------
-- 4) Funciones internas (sin EXECUTE para app_runtime)
-- ---------------------------------------------------------------------------------------------
-- La verificación puede usarse en la organización (interruptores, opción, organización operativa, no independiente).
CREATE OR REPLACE FUNCTION public.app_wallet_verification_enabled_for(p_org uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT public.app_platform_feature_enabled('CAREGIVER_WALLET')
     AND public.app_platform_feature_enabled('CAREGIVER_WALLET_VERIFICATION')
     AND public.app_org_feature_enabled(p_org, 'CARTERA_VERIFICACION')
     AND public.app_wallet_org_operational(p_org)
     AND NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = p_org AND o.organization_type = 'INDEPENDENT_PROVIDER')
$$;
REVOKE ALL ON FUNCTION public.app_wallet_verification_enabled_for(uuid) FROM PUBLIC;

-- ¿Está vigente esta verificación? (todas las condiciones a la vez; ver cabecera)
CREATE OR REPLACE FUNCTION public.app_wallet_verification_is_current(p_verification uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.caregiver_wallet_org_verifications v
      JOIN public.caregiver_wallet_grants g ON g.id = v.grant_id AND g.revoked_at IS NULL AND g.scope = 'DOCUMENT'
                                           AND g.organization_id = v.organization_id AND g.worker_id = v.worker_id
      JOIN public.caregiver_wallet_credentials c ON c.id = v.credential_id AND c.worker_id = v.worker_id
                                                AND c.credential_type_id = v.credential_type_id
      JOIN public.credential_types t ON t.id = c.credential_type_id AND t.wallet_enabled
     WHERE v.id = p_verification
       AND v.decision = 'approved' AND v.invalidated_at IS NULL
       AND public.app_wallet_verification_enabled_for(v.organization_id)
       AND EXISTS (SELECT 1 FROM public.organization_worker_memberships owm
                    WHERE owm.worker_id = v.worker_id AND owm.organization_id = v.organization_id AND owm.status = 'active')
       AND NOT EXISTS (SELECT 1 FROM public.caregiver_account_closures x WHERE x.worker_id = v.worker_id AND x.status = 'pending')
       -- D5 (defensa adicional a los disparadores): datos y archivo idénticos a lo verificado.
       AND c.issuing_entity_name IS NOT DISTINCT FROM v.snap_issuing_entity_name
       AND c.issued_at IS NOT DISTINCT FROM v.snap_issued_at
       AND c.expires_at IS NOT DISTINCT FROM v.snap_expires_at
       AND v.snap_file_id = (SELECT f.id FROM public.caregiver_wallet_files f
                              WHERE f.credential_id = c.id AND f.worker_id = c.worker_id AND f.status = 'active'
                              ORDER BY f.version DESC LIMIT 1)
       -- Vencimiento.
       AND (c.expires_at IS NULL OR c.expires_at >= public.app_wallet_today())
  )
$$;
REVOKE ALL ON FUNCTION public.app_wallet_verification_is_current(uuid) FROM PUBLIC;

-- Pasa a histórica toda verificación abierta que cumpla el filtro; marca la elegibilidad guardada como pendiente y
-- avisa a la administración si afectaba a asignaciones futuras (sin cancelarlas: D1).
CREATE OR REPLACE FUNCTION public.app_wallet_invalidate_verifications(p_ids uuid[], p_reason text, p_blocks boolean)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  r record;
  v_n integer := 0;
  v_actor uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
BEGIN
  FOR r IN UPDATE public.caregiver_wallet_org_verifications v
              SET invalidated_at = now(), invalidation_reason = p_reason, invalidated_by_user_id = v_actor,
                  blocks_existing = p_blocks
            WHERE v.id = ANY(p_ids) AND v.invalidated_at IS NULL
           RETURNING v.id, v.organization_id, v.worker_id, v.decision
  LOOP
    v_n := v_n + 1;
    UPDATE public.worker_eligibility we SET eligibility_status = 'pending', computed_at = now()
     WHERE we.organization_id = r.organization_id
       AND we.organization_worker_membership_id IN (SELECT owm.id FROM public.organization_worker_memberships owm
                                                     WHERE owm.worker_id = r.worker_id AND owm.organization_id = r.organization_id);
    IF r.decision = 'approved' AND EXISTS (
         SELECT 1 FROM public.assignment_wallet_basis b
           JOIN public.assignments a ON a.id = b.assignment_id
           JOIN public.shifts s ON s.id = a.shift_id
          WHERE b.verification_id = r.id AND a.response_status IN ('pending', 'accepted')
            AND s.scheduled_end > now() AND s.status NOT IN ('cancelled', 'completed')) THEN
      -- Aviso persistente, identificable (apunta a la verificación; el detalle sale de
      -- app_wallet_org_affected_assignments) y sin duplicados: uno por persona, tipo y verificación.
      -- Tipo distinto si además bloquea las asignaciones existentes (fraude o impedimento legal).
      INSERT INTO public.notifications (organization_id, user_id, notification_type, related_entity_type, related_entity_id, channel, status)
      SELECT r.organization_id, n,
             CASE WHEN p_blocks THEN 'WALLET_VERIFICATION_EXISTING_BLOCKED' ELSE 'WALLET_VERIFICATION_ASSIGNMENTS_AFFECTED' END,
             'caregiver_wallet_org_verification', r.id, 'in_app', 'pending'
        FROM public.app_wallet_org_notify_users(r.organization_id) n
       WHERE NOT EXISTS (SELECT 1 FROM public.notifications x
                          WHERE x.user_id = n AND x.related_entity_type = 'caregiver_wallet_org_verification' AND x.related_entity_id = r.id
                            AND x.notification_type = CASE WHEN p_blocks THEN 'WALLET_VERIFICATION_EXISTING_BLOCKED'
                                                           ELSE 'WALLET_VERIFICATION_ASSIGNMENTS_AFFECTED' END);
    END IF;
  END LOOP;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.app_wallet_invalidate_verifications(uuid[], text, boolean) FROM PUBLIC;

-- Quién verifica (D2): persona autorizada con rol de gestión en la organización activa (192).
CREATE OR REPLACE FUNCTION public.app_wallet_org_actor_is_admin()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT public.app_wallet_org_actor_role() = 'ORGANIZATION_ADMIN'
$$;
REVOKE ALL ON FUNCTION public.app_wallet_org_actor_is_admin() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 5) Disparadores: paso automático a histórica (D5 y revocación)
-- ---------------------------------------------------------------------------------------------
-- Concesión revocada (por la cuidadora, cambio de alcance, fin de la relación, cierre o borrado de la credencial).
CREATE OR REPLACE FUNCTION public.app_wallet_verifications_on_grant_revoked()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN
    PERFORM public.app_wallet_invalidate_verifications(
      ARRAY(SELECT v.id FROM public.caregiver_wallet_org_verifications v WHERE v.grant_id = NEW.id AND v.invalidated_at IS NULL),
      CASE NEW.revoke_reason WHEN 'WORK_RELATIONSHIP_ENDED' THEN 'WORK_RELATIONSHIP_ENDED'
                             WHEN 'ACCOUNT_CLOSURE' THEN 'ACCOUNT_CLOSURE'
                             WHEN 'CREDENTIAL_DELETED' THEN 'CREDENTIAL_DELETED'
                             ELSE 'GRANT_REVOKED' END,
      false);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.app_wallet_verifications_on_grant_revoked() FROM PUBLIC;
DROP TRIGGER IF EXISTS caregiver_wallet_grants_invalidate_verifications ON public.caregiver_wallet_grants;
CREATE TRIGGER caregiver_wallet_grants_invalidate_verifications
  AFTER UPDATE OF revoked_at ON public.caregiver_wallet_grants
  FOR EACH ROW EXECUTE FUNCTION public.app_wallet_verifications_on_grant_revoked();

-- D5: cambio de tipo, emisor o fechas.
CREATE OR REPLACE FUNCTION public.app_wallet_verifications_on_credential_changed()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.credential_type_id IS DISTINCT FROM OLD.credential_type_id
     OR NEW.issuing_entity_name IS DISTINCT FROM OLD.issuing_entity_name
     OR NEW.issued_at IS DISTINCT FROM OLD.issued_at
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    PERFORM public.app_wallet_invalidate_verifications(
      ARRAY(SELECT v.id FROM public.caregiver_wallet_org_verifications v WHERE v.credential_id = NEW.id AND v.invalidated_at IS NULL),
      'CREDENTIAL_CHANGED', false);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.app_wallet_verifications_on_credential_changed() FROM PUBLIC;
DROP TRIGGER IF EXISTS caregiver_wallet_credentials_invalidate_verifications ON public.caregiver_wallet_credentials;
CREATE TRIGGER caregiver_wallet_credentials_invalidate_verifications
  AFTER UPDATE ON public.caregiver_wallet_credentials
  FOR EACH ROW EXECUTE FUNCTION public.app_wallet_verifications_on_credential_changed();

-- D5: una versión nueva activa del documento, o el archivo verificado se borra.
CREATE OR REPLACE FUNCTION public.app_wallet_verifications_on_file_changed()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_credential uuid := COALESCE(NEW.credential_id, OLD.credential_id);
BEGIN
  IF TG_OP = 'UPDATE' AND NOT (NEW.status = 'active' AND OLD.status IS DISTINCT FROM 'active') THEN
    RETURN NULL;
  END IF;
  PERFORM public.app_wallet_invalidate_verifications(
    ARRAY(SELECT v.id FROM public.caregiver_wallet_org_verifications v
           WHERE v.credential_id = v_credential AND v.invalidated_at IS NULL
             AND (TG_OP = 'DELETE' AND v.snap_file_id = OLD.id OR TG_OP = 'UPDATE' AND v.snap_file_id <> NEW.id)),
    'FILE_REPLACED', false);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.app_wallet_verifications_on_file_changed() FROM PUBLIC;
DROP TRIGGER IF EXISTS caregiver_wallet_files_invalidate_verifications ON public.caregiver_wallet_files;
CREATE TRIGGER caregiver_wallet_files_invalidate_verifications
  AFTER UPDATE OF status OR DELETE ON public.caregiver_wallet_files
  FOR EACH ROW EXECUTE FUNCTION public.app_wallet_verifications_on_file_changed();

-- ---------------------------------------------------------------------------------------------
-- 6) Operaciones de la organización (EXECUTE para app_runtime)
-- ---------------------------------------------------------------------------------------------
-- Verificar (aprobar o rechazar) la versión vigente de una credencial compartida con alcance DOCUMENT.
CREATE OR REPLACE FUNCTION public.app_wallet_org_verify(p_worker uuid, p_grant uuid, p_decision text, p_rejection_reason text, p_notes text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org uuid := NULLIF(current_setting('app.current_org_id', true), '')::uuid;
  v_user uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  v_role text;
  v_name text;
  g record;
  c record;
  f record;
  v_id uuid;
  v_worker_user uuid;
BEGIN
  IF v_org IS NULL OR NOT public.app_wallet_verification_enabled_for(v_org) THEN
    RAISE EXCEPTION 'WALLET_VERIFICATION_NOT_AVAILABLE' USING ERRCODE = '42501';
  END IF;
  v_role := public.app_wallet_org_actor_role();
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'WALLET_ORG_VIEWER_REQUIRED' USING ERRCODE = '42501';
  END IF;
  v_name := public.app_wallet_org_actor_name();
  IF p_decision IS NULL OR p_decision NOT IN ('approved', 'rejected')
     OR (p_decision = 'rejected') <> (p_rejection_reason IS NOT NULL)
     OR (p_rejection_reason IS NOT NULL AND p_rejection_reason NOT IN ('ILLEGIBLE', 'EXPIRED', 'DATA_MISMATCH', 'INCOMPLETE', 'TYPE_NOT_ACCEPTED', 'OTHER'))
     OR char_length(COALESCE(p_notes, '')) > 1000 THEN
    RAISE EXCEPTION 'WALLET_VERIFICATION_INVALID' USING ERRCODE = 'P0001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('wallet-verify:' || p_grant::text, 193));
  -- D2: acceso VIGENTE al documento (concesión activa con alcance DOCUMENT, relación activa, tipo habilitado).
  SELECT x.id, x.credential_id, x.scope INTO g FROM public.caregiver_wallet_grants x
   WHERE x.id = p_grant AND x.worker_id = p_worker AND x.organization_id = v_org AND x.revoked_at IS NULL FOR SHARE;
  IF NOT FOUND
     OR NOT EXISTS (SELECT 1 FROM public.organization_worker_memberships owm
                     WHERE owm.worker_id = p_worker AND owm.organization_id = v_org AND owm.status = 'active')
     OR EXISTS (SELECT 1 FROM public.caregiver_account_closures x WHERE x.worker_id = p_worker AND x.status = 'pending') THEN
    RAISE EXCEPTION 'WALLET_GRANT_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF g.scope <> 'DOCUMENT' THEN
    RAISE EXCEPTION 'WALLET_GRANT_SCOPE_METADATA' USING ERRCODE = '42501';
  END IF;
  SELECT cc.id, cc.credential_type_id, cc.issuing_entity_name, cc.issued_at, cc.expires_at INTO c
    FROM public.caregiver_wallet_credentials cc JOIN public.credential_types t ON t.id = cc.credential_type_id AND t.wallet_enabled
   WHERE cc.id = g.credential_id AND cc.worker_id = p_worker FOR SHARE OF cc;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'WALLET_GRANT_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  SELECT x.id, x.version, x.sha256 INTO f FROM public.caregiver_wallet_files x
   WHERE x.credential_id = c.id AND x.worker_id = p_worker AND x.status = 'active' ORDER BY x.version DESC LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'WALLET_FILE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  -- D2: quien verifica tiene que haber abierto ESTA versión con ESTA concesión.
  IF NOT EXISTS (SELECT 1 FROM public.caregiver_wallet_events e
                  WHERE e.event = 'ORG_DOWNLOADED' AND e.actor_user_id = v_user AND e.organization_id = v_org
                    AND e.file_id = f.id AND e.detail->>'grantId' = p_grant::text) THEN
    RAISE EXCEPTION 'WALLET_VERIFICATION_DOCUMENT_NOT_OPENED' USING ERRCODE = 'P0001';
  END IF;
  -- Aprobar algo ya vencido no tiene sentido: se rechaza con EXPIRED.
  IF p_decision = 'approved' AND c.expires_at IS NOT NULL AND c.expires_at < public.app_wallet_today() THEN
    RAISE EXCEPTION 'WALLET_VERIFICATION_CREDENTIAL_EXPIRED' USING ERRCODE = 'P0001';
  END IF;
  PERFORM public.app_wallet_invalidate_verifications(
    ARRAY(SELECT v.id FROM public.caregiver_wallet_org_verifications v WHERE v.grant_id = p_grant AND v.invalidated_at IS NULL),
    'SUPERSEDED', false);
  INSERT INTO public.caregiver_wallet_org_verifications (
    organization_id, worker_id, grant_id, credential_id, credential_type_id, decision, rejection_reason, org_notes,
    verified_by_user_id, verified_by_role, verified_by_name,
    snap_issuing_entity_name, snap_issued_at, snap_expires_at, snap_file_id, snap_file_version, snap_file_sha256)
  VALUES (v_org, p_worker, p_grant, c.id, c.credential_type_id, p_decision, p_rejection_reason, NULLIF(btrim(p_notes), ''),
          v_user, v_role, COALESCE(v_name, 'Persona autorizada'),
          c.issuing_entity_name, c.issued_at, c.expires_at, f.id, f.version, f.sha256)
  RETURNING id INTO v_id;
  INSERT INTO public.caregiver_wallet_events (worker_id, actor_user_id, event, credential_id, file_id, organization_id, actor_role, actor_name, detail)
  VALUES (p_worker, v_user, CASE WHEN p_decision = 'approved' THEN 'ORG_VERIFIED' ELSE 'ORG_VERIFICATION_REJECTED' END,
          c.id, f.id, v_org, v_role, v_name,
          jsonb_build_object('grantId', p_grant, 'verificationId', v_id, 'kind', 'ORGANIZATION_DOCUMENT_REVIEW', 'reason', p_rejection_reason));
  SELECT w.user_id INTO v_worker_user FROM public.workers w WHERE w.id = p_worker;
  IF v_worker_user IS NOT NULL THEN
    INSERT INTO public.notifications (organization_id, user_id, notification_type, related_entity_type, related_entity_id, channel, status)
    VALUES (NULL, v_worker_user, CASE WHEN p_decision = 'approved' THEN 'WALLET_VERIFICATION_APPROVED' ELSE 'WALLET_VERIFICATION_REJECTED' END,
            'caregiver_wallet_org_verification', v_id, 'in_app', 'pending');
  END IF;
  RETURN v_id;
END;
$$;

-- D1 · excepciones: anular por fraude confirmado o impedimento legal (solo ORGANIZATION_ADMIN autorizada). También
-- deja de valer para las asignaciones ya hechas. Funciona aunque la verificación esté apagada (es una medida de
-- seguridad), siempre que la persona siga autorizada.
CREATE OR REPLACE FUNCTION public.app_wallet_org_annul_verification(p_verification uuid, p_reason text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org uuid := NULLIF(current_setting('app.current_org_id', true), '')::uuid;
  v_user uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  v record;
  v_worker_user uuid;
BEGIN
  IF v_org IS NULL OR NOT public.app_wallet_org_actor_is_admin() IS TRUE THEN
    RAISE EXCEPTION 'WALLET_VERIFICATION_ANNUL_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR p_reason NOT IN ('FRAUD_CONFIRMED', 'LEGAL_IMPEDIMENT') THEN
    RAISE EXCEPTION 'WALLET_VERIFICATION_INVALID' USING ERRCODE = 'P0001';
  END IF;
  SELECT x.* INTO v FROM public.caregiver_wallet_org_verifications x
   WHERE x.id = p_verification AND x.organization_id = v_org AND x.decision = 'approved' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'WALLET_VERIFICATION_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF v.blocks_existing THEN
    RETURN false;
  END IF;
  IF v.invalidated_at IS NULL THEN
    PERFORM public.app_wallet_invalidate_verifications(ARRAY[v.id], p_reason, true);
  ELSE
    -- Ya histórica (p. ej. por revocación): se marca además como bloqueante para las asignaciones existentes.
    UPDATE public.caregiver_wallet_org_verifications
       SET blocks_existing = true, invalidation_reason = p_reason, invalidated_by_user_id = v_user
     WHERE id = v.id;
    IF EXISTS (SELECT 1 FROM public.assignment_wallet_basis b JOIN public.assignments a ON a.id = b.assignment_id
                JOIN public.shifts s ON s.id = a.shift_id
               WHERE b.verification_id = v.id AND a.response_status IN ('pending', 'accepted')
                 AND s.scheduled_end > now() AND s.status NOT IN ('cancelled', 'completed')) THEN
      INSERT INTO public.notifications (organization_id, user_id, notification_type, related_entity_type, related_entity_id, channel, status)
      SELECT v_org, n, 'WALLET_VERIFICATION_EXISTING_BLOCKED', 'caregiver_wallet_org_verification', v.id, 'in_app', 'pending'
        FROM public.app_wallet_org_notify_users(v_org) n
       WHERE NOT EXISTS (SELECT 1 FROM public.notifications x
                          WHERE x.user_id = n AND x.related_entity_type = 'caregiver_wallet_org_verification' AND x.related_entity_id = v.id
                            AND x.notification_type = 'WALLET_VERIFICATION_EXISTING_BLOCKED');
    END IF;
  END IF;
  INSERT INTO public.caregiver_wallet_events (worker_id, actor_user_id, event, credential_id, file_id, organization_id, actor_role, actor_name, detail)
  VALUES (v.worker_id, v_user, 'ORG_VERIFICATION_ANNULLED', v.credential_id, v.snap_file_id, v_org, 'ORGANIZATION_ADMIN',
          public.app_wallet_org_actor_name(), jsonb_build_object('verificationId', v.id, 'reason', p_reason));
  INSERT INTO public.audit_log (actor_user_id, organization_id, target_organization_id, action, entity_type, entity_id, new_value)
  VALUES (v_user, v_org, v_org, 'CAREGIVER_WALLET_VERIFICATION_ANNULLED', 'caregiver_wallet_org_verification', v.id,
          jsonb_build_object('reason', p_reason));
  SELECT w.user_id INTO v_worker_user FROM public.workers w WHERE w.id = v.worker_id;
  IF v_worker_user IS NOT NULL THEN
    INSERT INTO public.notifications (organization_id, user_id, notification_type, related_entity_type, related_entity_id, channel, status)
    VALUES (NULL, v_worker_user, 'WALLET_VERIFICATION_ANNULLED', 'caregiver_wallet_org_verification', v.id, 'in_app', 'pending');
  END IF;
  RETURN true;
END;
$$;

-- Historial de verificaciones de una cuidadora en la organización activa (evidencia; no exige los interruptores).
CREATE OR REPLACE FUNCTION public.app_wallet_org_verifications(p_worker uuid)
RETURNS TABLE (verification_id uuid, verification_kind text, grant_id uuid, credential_id uuid, type_code text, type_name text,
               decision text, rejection_reason text, org_notes text, verified_by_role text, verified_by_name text,
               verified_at timestamptz, snap_expires_at date, snap_file_version integer, state text,
               invalidated_at timestamptz, invalidation_reason text, blocks_existing boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org uuid := NULLIF(current_setting('app.current_org_id', true), '')::uuid;
BEGIN
  IF v_org IS NULL OR NOT public.app_wallet_org_operational(v_org) THEN
    RAISE EXCEPTION 'WALLET_ORG_INACTIVE' USING ERRCODE = '42501';
  END IF;
  IF public.app_wallet_org_actor_role() IS NULL THEN
    RAISE EXCEPTION 'WALLET_ORG_VIEWER_REQUIRED' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT v.id, v.verification_kind, v.grant_id, v.credential_id, t.code, t.name, v.decision, v.rejection_reason, v.org_notes,
           v.verified_by_role, v.verified_by_name, v.verified_at, v.snap_expires_at, v.snap_file_version,
           CASE WHEN v.decision = 'rejected' THEN 'REJECTED'
                WHEN public.app_wallet_verification_is_current(v.id) THEN 'CURRENT'
                ELSE 'HISTORICAL' END,
           v.invalidated_at, v.invalidation_reason, v.blocks_existing
      FROM public.caregiver_wallet_org_verifications v
      JOIN public.credential_types t ON t.id = v.credential_type_id
     WHERE v.organization_id = v_org AND v.worker_id = p_worker
     ORDER BY v.verified_at DESC, v.id;
END;
$$;

-- Pendientes de verificar en la organización activa: concesiones DOCUMENT activas sin verificación abierta.
CREATE OR REPLACE FUNCTION public.app_wallet_org_pending_verifications()
RETURNS TABLE (grant_id uuid, worker_id uuid, credential_id uuid, type_code text, type_name text, granted_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org uuid := NULLIF(current_setting('app.current_org_id', true), '')::uuid;
BEGIN
  IF v_org IS NULL OR NOT public.app_wallet_verification_enabled_for(v_org) THEN
    RAISE EXCEPTION 'WALLET_VERIFICATION_NOT_AVAILABLE' USING ERRCODE = '42501';
  END IF;
  IF public.app_wallet_org_actor_role() IS NULL THEN
    RAISE EXCEPTION 'WALLET_ORG_VIEWER_REQUIRED' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT g.id, g.worker_id, g.credential_id, t.code, t.name, g.granted_at
      FROM public.caregiver_wallet_grants g
      JOIN public.caregiver_wallet_credentials c ON c.id = g.credential_id AND c.worker_id = g.worker_id
      JOIN public.credential_types t ON t.id = c.credential_type_id AND t.wallet_enabled
     WHERE g.organization_id = v_org AND g.revoked_at IS NULL AND g.scope = 'DOCUMENT'
       AND EXISTS (SELECT 1 FROM public.organization_worker_memberships owm
                    WHERE owm.worker_id = g.worker_id AND owm.organization_id = v_org AND owm.status = 'active')
       AND NOT EXISTS (SELECT 1 FROM public.caregiver_wallet_org_verifications v WHERE v.grant_id = g.id AND v.invalidated_at IS NULL)
     ORDER BY g.granted_at;
END;
$$;

-- ---------------------------------------------------------------------------------------------
-- 7) Motor de elegibilidad y asignaciones (EXECUTE para app_runtime)
-- ---------------------------------------------------------------------------------------------
-- Verificaciones VIGENTES de una relación laboral de la organización activa. Vacío si algo está apagado, si la
-- organización es independiente o si la relación no es de esta organización: con todo apagado, el motor da
-- exactamente el resultado de siempre. Solo tipos, fechas e ids: nunca documentos ni notas.
CREATE OR REPLACE FUNCTION public.app_wallet_eligibility_basis(p_membership uuid)
RETURNS TABLE (credential_type_id uuid, verification_id uuid, credential_id uuid, expires_at date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT DISTINCT ON (v.credential_type_id) v.credential_type_id, v.id, v.credential_id, v.snap_expires_at
    FROM public.organization_worker_memberships owm
    JOIN public.caregiver_wallet_org_verifications v ON v.worker_id = owm.worker_id AND v.organization_id = owm.organization_id
   WHERE owm.id = p_membership
     AND owm.organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
     AND owm.status = 'active'
     AND COALESCE(current_setting('app.is_superadmin', true), 'false') <> 'true'
     AND public.app_wallet_verification_enabled_for(owm.organization_id)
     AND v.decision = 'approved' AND v.invalidated_at IS NULL
     AND public.app_wallet_verification_is_current(v.id)
   ORDER BY v.credential_type_id, v.snap_expires_at DESC NULLS FIRST, v.verified_at DESC
$$;

-- D1: guarda la base de la cartera de una asignación recién creada. Solo acepta verificaciones vigentes de ESA
-- cuidadora en ESA organización y del mismo tipo.
CREATE OR REPLACE FUNCTION public.app_wallet_record_assignment_basis(p_assignment uuid, p_types uuid[], p_verifications uuid[])
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org uuid := NULLIF(current_setting('app.current_org_id', true), '')::uuid;
  a record;
  i integer;
  v_n integer := 0;
BEGIN
  IF p_types IS NULL OR p_verifications IS NULL OR cardinality(p_types) <> cardinality(p_verifications) THEN
    RAISE EXCEPTION 'WALLET_BASIS_INVALID' USING ERRCODE = 'P0001';
  END IF;
  SELECT x.id, x.organization_worker_membership_id, owm.worker_id INTO a
    FROM public.assignments x JOIN public.organization_worker_memberships owm ON owm.id = x.organization_worker_membership_id
   WHERE x.id = p_assignment AND x.organization_id = v_org;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'WALLET_BASIS_INVALID' USING ERRCODE = 'P0002';
  END IF;
  FOR i IN 1 .. COALESCE(cardinality(p_types), 0) LOOP
    IF NOT EXISTS (SELECT 1 FROM public.caregiver_wallet_org_verifications v
                    WHERE v.id = p_verifications[i] AND v.organization_id = v_org AND v.worker_id = a.worker_id
                      AND v.credential_type_id = p_types[i] AND public.app_wallet_verification_is_current(v.id)) THEN
      RAISE EXCEPTION 'WALLET_BASIS_INVALID' USING ERRCODE = 'P0001';
    END IF;
    INSERT INTO public.assignment_wallet_basis (assignment_id, organization_id, credential_type_id, verification_id)
    VALUES (p_assignment, v_org, p_types[i], p_verifications[i])
    ON CONFLICT (assignment_id, credential_type_id) DO NOTHING;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$$;

-- D1: requisitos que la base de una asignación EXISTENTE sigue cumpliendo al iniciarla, aunque la verificación ya
-- no esté vigente (p. ej. por revocación). Excepciones: vencimiento (fecha copiada al verificar), fraude confirmado
-- o impedimento legal (blocks_existing), o los interruptores/opción apagados (freno de emergencia).
CREATE OR REPLACE FUNCTION public.app_wallet_assignment_basis_honored(p_assignment uuid)
RETURNS TABLE (credential_type_id uuid, verification_id uuid, expires_at date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT b.credential_type_id, v.id, v.snap_expires_at
    FROM public.assignment_wallet_basis b
    JOIN public.assignments a ON a.id = b.assignment_id
    JOIN public.caregiver_wallet_org_verifications v ON v.id = b.verification_id
   WHERE b.assignment_id = p_assignment
     AND a.organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
     AND b.organization_id = a.organization_id
     AND a.response_status IN ('pending', 'accepted')
     AND COALESCE(current_setting('app.is_superadmin', true), 'false') <> 'true'
     AND public.app_wallet_verification_enabled_for(a.organization_id)
     AND v.decision = 'approved'
     AND NOT v.blocks_existing
     AND (v.snap_expires_at IS NULL OR v.snap_expires_at >= public.app_wallet_today())
$$;

-- ---------------------------------------------------------------------------------------------
-- 8) Cuidadora: estado de sus verificaciones (sin notas privadas de la organización)
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_wallet_my_verifications()
RETURNS TABLE (verification_id uuid, verification_kind text, organization_id uuid, organization_name text, credential_id uuid,
               type_code text, type_name text, decision text, rejection_reason text, verified_by_role text, verified_by_name text,
               verified_at timestamptz, state text, invalidation_reason text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT v.id, v.verification_kind, v.organization_id, o.name, v.credential_id, t.code, t.name, v.decision, v.rejection_reason,
         v.verified_by_role, v.verified_by_name, v.verified_at,
         CASE WHEN v.decision = 'rejected' THEN 'REJECTED'
              WHEN v.blocks_existing THEN 'ANNULLED'
              WHEN public.app_wallet_verification_is_current(v.id) THEN 'CURRENT'
              ELSE 'HISTORICAL' END,
         v.invalidation_reason
    FROM public.caregiver_wallet_org_verifications v
    JOIN public.organizations o ON o.id = v.organization_id
    JOIN public.credential_types t ON t.id = v.credential_type_id
   WHERE v.worker_id = public.app_profile_owner_worker_id()
   ORDER BY v.verified_at DESC, v.id
   LIMIT 500
$$;

-- Aviso identificable (punto 3 de la revisión del 7-dic): para la administración autorizada, qué cuidadora y qué
-- asignaciones futuras dependían de una verificación. Sin datos del documento; aislada por organización.
CREATE OR REPLACE FUNCTION public.app_wallet_org_affected_assignments(p_verification uuid)
RETURNS TABLE (worker_id uuid, worker_name text, invalidation_reason text, blocks_existing boolean, assignment_id uuid,
               shift_id uuid, scheduled_start timestamptz, scheduled_end timestamptz, response_status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org uuid := NULLIF(current_setting('app.current_org_id', true), '')::uuid;
BEGIN
  IF v_org IS NULL OR NOT public.app_wallet_org_operational(v_org) THEN
    RAISE EXCEPTION 'WALLET_ORG_INACTIVE' USING ERRCODE = '42501';
  END IF;
  IF public.app_wallet_org_actor_role() IS NULL THEN
    RAISE EXCEPTION 'WALLET_ORG_VIEWER_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.caregiver_wallet_org_verifications v WHERE v.id = p_verification AND v.organization_id = v_org) THEN
    RAISE EXCEPTION 'WALLET_VERIFICATION_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  RETURN QUERY
    SELECT v.worker_id, w.display_name, v.invalidation_reason, v.blocks_existing, a.id, s.id, s.scheduled_start, s.scheduled_end,
           a.response_status::text
      FROM public.caregiver_wallet_org_verifications v
      JOIN public.workers w ON w.id = v.worker_id
      LEFT JOIN public.assignment_wallet_basis b ON b.verification_id = v.id AND b.organization_id = v_org
      LEFT JOIN public.assignments a ON a.id = b.assignment_id AND a.organization_id = v_org
                                    AND a.response_status IN ('pending', 'accepted')
      LEFT JOIN public.shifts s ON s.id = a.shift_id AND s.scheduled_end > now() AND s.status NOT IN ('cancelled', 'completed')
     WHERE v.id = p_verification AND v.organization_id = v_org
       AND (b.assignment_id IS NULL OR s.id IS NOT NULL OR a.id IS NULL)
     ORDER BY s.scheduled_start NULLS LAST, a.id;
END;
$$;

-- Freno de las excepciones de D1 en los ponches de hogares (que no reevalúan la elegibilidad): ¿la asignación de esta
-- persona en este turno se apoyó en una verificación que ahora bloquea lo existente (fraude o impedimento legal) o que
-- venció? Sin base guardada devuelve false: el comportamiento de los hogares no cambia. No depende de los interruptores.
CREATE OR REPLACE FUNCTION public.app_wallet_shift_basis_blocked(p_shift uuid, p_membership uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.assignments a
      JOIN public.assignment_wallet_basis b ON b.assignment_id = a.id AND b.organization_id = a.organization_id
      JOIN public.caregiver_wallet_org_verifications v ON v.id = b.verification_id
     WHERE a.shift_id = p_shift AND a.organization_worker_membership_id = p_membership
       AND a.organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
       AND a.response_status IN ('pending', 'accepted')
       AND (v.blocks_existing OR (v.snap_expires_at IS NOT NULL AND v.snap_expires_at < public.app_wallet_today())))
$$;

-- ---------------------------------------------------------------------------------------------
-- 9) Permisos de ejecución
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.app_wallet_org_verify(uuid, uuid, text, text, text)',
    'public.app_wallet_org_annul_verification(uuid, text)',
    'public.app_wallet_org_verifications(uuid)',
    'public.app_wallet_org_pending_verifications()',
    'public.app_wallet_eligibility_basis(uuid)',
    'public.app_wallet_record_assignment_basis(uuid, uuid[], uuid[])',
    'public.app_wallet_assignment_basis_honored(uuid)',
    'public.app_wallet_my_verifications()',
    'public.app_wallet_org_affected_assignments(uuid)',
    'public.app_wallet_shift_basis_blocked(uuid, uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_runtime', f);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 10) Comprobación final (falla cerrada)
-- ---------------------------------------------------------------------------------------------
DO $$
BEGIN
  IF has_table_privilege('app_runtime', 'public.caregiver_wallet_org_verifications', 'SELECT')
     OR has_table_privilege('app_runtime', 'public.caregiver_wallet_org_verifications', 'INSERT')
     OR has_table_privilege('app_runtime', 'public.caregiver_wallet_org_verifications', 'UPDATE')
     OR has_table_privilege('app_runtime', 'public.caregiver_wallet_org_verifications', 'DELETE')
     OR has_table_privilege('app_runtime', 'public.assignment_wallet_basis', 'SELECT')
     OR has_table_privilege('app_runtime', 'public.assignment_wallet_basis', 'INSERT')
     OR has_table_privilege('app_runtime', 'public.assignment_wallet_basis', 'UPDATE')
     OR has_table_privilege('app_runtime', 'public.assignment_wallet_basis', 'DELETE')
     OR has_function_privilege('app_runtime', 'public.app_wallet_verification_is_current(uuid)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_wallet_verification_enabled_for(uuid)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_wallet_invalidate_verifications(uuid[], text, boolean)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'public.app_wallet_org_actor_is_admin()', 'EXECUTE')
     OR has_function_privilege('public', 'public.app_wallet_org_verify(uuid, uuid, text, text, text)', 'EXECUTE')
     OR has_function_privilege('public', 'public.app_wallet_eligibility_basis(uuid)', 'EXECUTE')
     OR has_function_privilege('public', 'public.app_wallet_org_affected_assignments(uuid)', 'EXECUTE')
     OR has_function_privilege('public', 'public.app_wallet_shift_basis_blocked(uuid, uuid)', 'EXECUTE')
     OR EXISTS (SELECT 1 FROM public.platform_feature_switches s WHERE s.enabled)
     OR EXISTS (SELECT 1 FROM public.organization_features f WHERE f.feature_code = 'CARTERA_VERIFICACION' AND f.enabled)
     OR EXISTS (SELECT 1 FROM public.caregiver_legal_document_versions v WHERE v.document_kind = 'WALLET_SHARING' AND v.legal_approved)
     OR EXISTS (SELECT 1 FROM public.credential_types t WHERE t.code IN ('LEY_300', 'BACKGROUND_CHECK')
                 AND (t.wallet_enabled OR t.wallet_sensitivity <> 'restricted' OR NOT t.wallet_requires_expiry)) THEN
    RAISE EXCEPTION '193: unexpected runtime privilege or default';
  END IF;
END $$;
