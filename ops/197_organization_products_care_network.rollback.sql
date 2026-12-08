-- Reversión de la 197 (productos por organización). Deja el esquema idéntico al de la 196/195.
-- Se niega si alguna organización ya no tiene Care o tiene Network (se perdería esa decisión de ETNARA Central),
-- salvo SET etnara.rollback_197_confirm = 'VOLVER_A_SOLO_CARE_197'. Con la confirmación, toda organización vuelve a
-- tener Care (como antes de la 197) y el historial de productos se borra con la tabla.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.organizations WHERE NOT care_enabled OR network_enabled)
     AND coalesce(current_setting('etnara.rollback_197_confirm', true), '') <> 'VOLVER_A_SOLO_CARE_197' THEN
    RAISE EXCEPTION '197 rollback: some organizations have no Care or have Network; SET etnara.rollback_197_confirm = ''VOLVER_A_SOLO_CARE_197'' to proceed';
  END IF;
END $$;
DROP TRIGGER IF EXISTS user_roles_network_only_guard ON public.user_roles;
DROP TRIGGER IF EXISTS organizations_products_guard ON public.organizations;
DROP FUNCTION IF EXISTS public.app_platform_set_organization_products(uuid, boolean, boolean, text);
DROP FUNCTION IF EXISTS public.app_org_care_pending_operations(uuid);
DROP FUNCTION IF EXISTS public.app_org_has_product(uuid, text);
DROP FUNCTION IF EXISTS public.app_network_only_roles_guard();
DROP FUNCTION IF EXISTS public.app_organization_products_guard();
DROP TABLE IF EXISTS public.organization_product_events;
DROP FUNCTION IF EXISTS public.app_product_events_append_only();
ALTER TABLE public.organizations DROP CONSTRAINT IF EXISTS organizations_has_product;
ALTER TABLE public.organizations DROP COLUMN IF EXISTS network_enabled;
ALTER TABLE public.organizations DROP COLUMN IF EXISTS care_enabled;
DELETE FROM public.schema_migrations WHERE filename = '197_organization_products_care_network.sql';
COMMIT;
