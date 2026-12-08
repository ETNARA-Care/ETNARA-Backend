-- 197 · ETNARA Network N0: permisos de producto independientes por organización (Care y Network). 8-dic-2026.
--
-- Qué hace:
--   * organizations.care_enabled (por defecto true) y organizations.network_enabled (por defecto false), con la regla
--     de que al menos uno esté encendido. Toda organización actual queda exactamente igual: con Care y sin Network.
--     Añadir una columna con valor por defecto constante no reescribe la tabla (PostgreSQL >= 11).
--   * Los productos solo los cambia ETNARA Central (app_is_superadmin, que vuelve a comprobar platform_admins) a través
--     de app_platform_set_organization_products, que exige un motivo y deja cada cambio en organization_product_events
--     (solo se añade, nunca se edita ni se borra). Un disparador rechaza cualquier otro cambio de esas columnas,
--     también un UPDATE directo de app_runtime.
--   * Un cuidador independiente (INDEPENDENT_PROVIDER) siempre tiene Care y nunca Network en esta fase.
--   * Una organización sin Care solo admite el rol ORGANIZATION_ADMIN para roles nuevos (sin supervisión, personal ni
--     familia). Los roles que ya existieran no se tocan.
--   * app_org_has_product(org, producto) para el servidor.
--
-- Qué NO hace:
--   * No cambia ningún dato existente, ninguna política, ninguna función anterior ni ningún interruptor.
--   * No crea rutas de Network (llegan con N1) ni cobra, fija precios o crea suscripciones.
-- La barrera completa está en tres capas: esta migración (quién puede cambiar productos), withTenantContext
-- (toda transacción de organización exige Care salvo que pida otro producto) y productGate (rutas de organización
-- cerradas por defecto para quien no tiene Care). Ninguna depende de que la organización carezca de datos de Care.
-- Idempotente. Reversión: ops/197_organization_products_care_network.rollback.sql.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    RAISE EXCEPTION '197: app_runtime role is required';
  END IF;
  IF to_regclass('public.organizations') IS NULL OR to_regprocedure('public.app_is_superadmin()') IS NULL THEN
    RAISE EXCEPTION '197: organizations and app_is_superadmin() are required';
  END IF;
  IF to_regprocedure('public.app_org_is_independent(uuid)') IS NULL THEN
    RAISE EXCEPTION '197: migration 160 must be applied first';
  END IF;
END $$;

-- 1. Columnas y regla mínima -----------------------------------------------------------------------------------
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS care_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS network_enabled boolean NOT NULL DEFAULT false;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'organizations_has_product' AND conrelid = 'public.organizations'::regclass) THEN
    ALTER TABLE public.organizations ADD CONSTRAINT organizations_has_product CHECK (care_enabled OR network_enabled);
  END IF;
END $$;

-- 2. Historial de cambios (solo se añade) ------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.organization_product_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  product         text NOT NULL CHECK (product IN ('CARE', 'NETWORK')),
  enabled         boolean NOT NULL,
  reason          text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 300),
  actor_user_id   uuid NOT NULL REFERENCES public.users(id),
  occurred_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_org_product_events_org ON public.organization_product_events (organization_id, occurred_at DESC);
ALTER TABLE public.organization_product_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_product_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS organization_product_events_platform_read ON public.organization_product_events;
CREATE POLICY organization_product_events_platform_read ON public.organization_product_events
  FOR SELECT USING (public.app_is_superadmin());
REVOKE ALL ON public.organization_product_events FROM PUBLIC;
REVOKE ALL ON public.organization_product_events FROM app_runtime;
GRANT SELECT ON public.organization_product_events TO app_runtime;

CREATE OR REPLACE FUNCTION public.app_product_events_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION 'ORGANIZATION_PRODUCT_EVENTS_APPEND_ONLY' USING ERRCODE = '42501';
END;
$$;
DROP TRIGGER IF EXISTS organization_product_events_append_only ON public.organization_product_events;
CREATE TRIGGER organization_product_events_append_only
  BEFORE UPDATE OR DELETE ON public.organization_product_events
  FOR EACH ROW EXECUTE FUNCTION public.app_product_events_append_only();

-- 3. Guarda de las columnas de producto ------------------------------------------------------------------------
-- Solo app_platform_set_organization_products (Central) cambia productos. Al crear una organización sin ser Central,
-- quedan los valores por defecto (Care sí, Network no). Independiente: siempre Care, nunca Network.
CREATE OR REPLACE FUNCTION public.app_organization_products_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_central boolean := public.app_is_superadmin()
                       AND COALESCE(current_setting('etnara.organization_product_change', true), '') = 'platform-function';
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF (NOT NEW.care_enabled OR NEW.network_enabled) AND NOT v_central THEN
      RAISE EXCEPTION 'ORGANIZATION_PRODUCT_CHANGE_FORBIDDEN' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.care_enabled IS DISTINCT FROM OLD.care_enabled OR NEW.network_enabled IS DISTINCT FROM OLD.network_enabled THEN
    IF NOT v_central THEN
      RAISE EXCEPTION 'ORGANIZATION_PRODUCT_CHANGE_FORBIDDEN' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF NEW.organization_type = 'INDEPENDENT_PROVIDER' AND (NOT NEW.care_enabled OR NEW.network_enabled) THEN
    RAISE EXCEPTION 'PRODUCT_NOT_AVAILABLE_FOR_MODALITY' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS organizations_products_guard ON public.organizations;
CREATE TRIGGER organizations_products_guard
  BEFORE INSERT OR UPDATE OF care_enabled, network_enabled, organization_type ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION public.app_organization_products_guard();

-- 4. Roles nuevos en una organización sin Care: solo administración ---------------------------------------------
CREATE OR REPLACE FUNCTION public.app_network_only_roles_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_care boolean;
  v_code text;
BEGIN
  SELECT o.care_enabled INTO v_care FROM public.organizations o WHERE o.id = NEW.organization_id;
  IF v_care IS DISTINCT FROM false THEN RETURN NEW; END IF;
  SELECT r.code INTO v_code FROM public.roles r WHERE r.id = NEW.role_id;
  IF v_code IS DISTINCT FROM 'ORGANIZATION_ADMIN' THEN
    RAISE EXCEPTION 'NETWORK_ONLY_ADMIN_ROLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.app_network_only_roles_guard() FROM PUBLIC;
DROP TRIGGER IF EXISTS user_roles_network_only_guard ON public.user_roles;
CREATE TRIGGER user_roles_network_only_guard
  BEFORE INSERT OR UPDATE OF role_id, organization_id ON public.user_roles
  FOR EACH ROW EXECUTE FUNCTION public.app_network_only_roles_guard();

-- 5. Consulta para el servidor ----------------------------------------------------------------------------------
-- NULL si la organización no existe (la ruta responde como siempre); nunca revela nada más que un booleano.
CREATE OR REPLACE FUNCTION public.app_org_has_product(p_organization_id uuid, p_product text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT CASE p_product WHEN 'CARE' THEN o.care_enabled WHEN 'NETWORK' THEN o.network_enabled END
  FROM public.organizations o WHERE o.id = p_organization_id
$$;
REVOKE ALL ON FUNCTION public.app_org_has_product(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_org_has_product(uuid, text) TO app_runtime;

-- 6. Cambio de productos por ETNARA Central ----------------------------------------------------------------------
-- Devuelve cuántos productos cambiaron (0 si ya estaban así). Exige Central, motivo y al menos un producto.
-- 6a. Apagar Care no deja operaciones a medias (en silencio) ---------------------------------------------------------
-- Cuenta lo que seguiría vivo en Care: turnos en curso o por venir, campañas de cobertura abiertas, oportunidades de
-- SmartMatch publicadas, hojas de horas sin revisar, horarios de hogar por venir y ponches activos (HOGAR_PONCHES).
-- Con alguno pendiente, apagar Care se rechaza (CARE_HAS_ACTIVE_OPERATIONS) y Central ve qué cerrar primero.
-- Así ningún trabajo programado (cobertura, llegadas tarde, informes, asistencia) sigue corriendo para una
-- organización que ya no puede ver ni atender lo que produce. Solo Central; devuelve conteos, nunca datos.
CREATE OR REPLACE FUNCTION public.app_org_care_pending_operations(p_organization_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_shifts integer; v_campaigns integer; v_smartmatch integer; v_timesheets integer; v_home integer; v_punches integer;
BEGIN
  IF NOT public.app_is_superadmin() THEN
    RAISE EXCEPTION 'PLATFORM_ADMIN_REQUIRED' USING ERRCODE = '42501';
  END IF;
  SELECT count(*) INTO v_shifts FROM public.shifts s
   WHERE s.organization_id = p_organization_id
     AND (s.status = 'in_progress' OR (s.status IN ('unassigned', 'confirmed') AND s.scheduled_end > now()));
  SELECT count(*) INTO v_campaigns FROM public.coverage_campaigns c WHERE c.organization_id = p_organization_id AND c.status = 'open';
  SELECT count(*) INTO v_smartmatch FROM public.smartmatch_opportunities o WHERE o.organization_id = p_organization_id AND o.status = 'PUBLISHED';
  SELECT count(*) INTO v_timesheets FROM public.timesheets t WHERE t.organization_id = p_organization_id AND t.status IN ('pending', 'disputed');
  SELECT count(*) INTO v_home FROM public.schedule_week_shifts w WHERE w.organization_id = p_organization_id AND w.removed_at IS NULL AND w.ends_at > now();
  v_punches := CASE WHEN public.app_org_feature_enabled(p_organization_id, 'HOGAR_PONCHES') THEN 1 ELSE 0 END;
  RETURN jsonb_build_object('shifts', v_shifts, 'coverageCampaigns', v_campaigns, 'smartmatchOpportunities', v_smartmatch,
    'timesheets', v_timesheets, 'homeSchedules', v_home, 'attendanceEnabled', v_punches,
    'total', v_shifts + v_campaigns + v_smartmatch + v_timesheets + v_home + v_punches);
END;
$$;
REVOKE ALL ON FUNCTION public.app_org_care_pending_operations(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_org_care_pending_operations(uuid) TO app_runtime;

CREATE OR REPLACE FUNCTION public.app_platform_set_organization_products(
  p_organization_id uuid, p_care boolean, p_network boolean, p_reason text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_actor uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  v_old record;
  v_changed integer := 0;
  v_pending jsonb;
BEGIN
  IF NOT public.app_is_superadmin() OR v_actor IS NULL THEN
    RAISE EXCEPTION 'PLATFORM_ADMIN_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 10 AND 300 THEN
    RAISE EXCEPTION 'PRODUCT_CHANGE_REASON_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  IF p_care IS NULL OR p_network IS NULL OR NOT (p_care OR p_network) THEN
    RAISE EXCEPTION 'ORGANIZATION_PRODUCT_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  SELECT o.care_enabled, o.network_enabled INTO v_old FROM public.organizations o WHERE o.id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORGANIZATION_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF v_old.care_enabled = p_care AND v_old.network_enabled = p_network THEN
    RETURN 0;
  END IF;
  IF v_old.care_enabled AND NOT p_care THEN
    v_pending := public.app_org_care_pending_operations(p_organization_id);
    IF (v_pending->>'total')::integer > 0 THEN
      RAISE EXCEPTION 'CARE_HAS_ACTIVE_OPERATIONS' USING ERRCODE = 'P0001', DETAIL = v_pending::text;
    END IF;
  END IF;
  PERFORM set_config('etnara.organization_product_change', 'platform-function', true);
  UPDATE public.organizations SET care_enabled = p_care, network_enabled = p_network, updated_at = now()
   WHERE id = p_organization_id;
  PERFORM set_config('etnara.organization_product_change', '', true);
  IF v_old.care_enabled IS DISTINCT FROM p_care THEN
    INSERT INTO public.organization_product_events (organization_id, product, enabled, reason, actor_user_id)
    VALUES (p_organization_id, 'CARE', p_care, btrim(p_reason), v_actor);
    v_changed := v_changed + 1;
  END IF;
  IF v_old.network_enabled IS DISTINCT FROM p_network THEN
    INSERT INTO public.organization_product_events (organization_id, product, enabled, reason, actor_user_id)
    VALUES (p_organization_id, 'NETWORK', p_network, btrim(p_reason), v_actor);
    v_changed := v_changed + 1;
  END IF;
  RETURN v_changed;
END;
$$;
REVOKE ALL ON FUNCTION public.app_platform_set_organization_products(uuid, boolean, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_platform_set_organization_products(uuid, boolean, boolean, text) TO app_runtime;

-- 7. Comprobación final (falla cerrada) ---------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.organizations WHERE NOT care_enabled OR network_enabled) THEN
    RAISE EXCEPTION '197 final check: existing organizations must keep Care and no Network';
  END IF;
  IF has_function_privilege('app_runtime', 'public.app_network_only_roles_guard()', 'EXECUTE')
     OR has_table_privilege('app_runtime', 'public.organization_product_events', 'INSERT')
     OR has_table_privilege('app_runtime', 'public.organization_product_events', 'UPDATE')
     OR has_table_privilege('app_runtime', 'public.organization_product_events', 'DELETE') THEN
    RAISE EXCEPTION '197 final check: app_runtime has unexpected privileges';
  END IF;
  IF NOT has_function_privilege('app_runtime', 'public.app_org_has_product(uuid, text)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'public.app_platform_set_organization_products(uuid, boolean, boolean, text)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'public.app_org_care_pending_operations(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '197 final check: app_runtime is missing required functions';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgname IN ('organizations_products_guard', 'user_roles_network_only_guard', 'organization_product_events_append_only') AND NOT tgisinternal) <> 3 THEN
    RAISE EXCEPTION '197 final check: guard triggers are missing';
  END IF;
END $$;
