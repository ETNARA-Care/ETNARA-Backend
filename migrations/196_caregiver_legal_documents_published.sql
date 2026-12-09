-- 196: ETNARA Perfil Profesional · ningún consentimiento sin documento publicado (8-dic-2026).
-- Pedido por Rafa el 8-dic-2026: no se puede completar el registro ni aceptar un consentimiento si el documento legal
-- correspondiente no está publicado y disponible.
--
-- Qué hace:
--   * caregiver_legal_document_versions.published_url: dirección https del texto oficial publicado de esa versión.
--   * CHECK caregiver_legal_approved_requires_published: una versión solo puede quedar con aprobación legal si tiene su
--     dirección publicada. Como TODA aceptación (registro y alta desde cuenta: términos y privacidad; novedades por
--     correo; consentimiento de la cartera) exige la versión vigente aprobada (app_caregiver_approved_legal_version),
--     ninguna puede aceptarse sin documento publicado. Una sola regla en la base, sin cambiar esas funciones.
--   * app_caregiver_approved_legal_url(kind): devuelve la dirección publicada de la versión vigente aprobada (NULL si no
--     hay), para que la app enlace exactamente el texto que se acepta.
--
-- Qué NO hace:
--   * No aprueba ni publica nada: todas las versiones siguen como borrador sin aprobación.
--   * No cambia interruptores, tablas de usuarios, cuidadores, organizaciones, políticas ni otras funciones.
-- Idempotente. Reversión: ops/196_caregiver_legal_documents_published.rollback.sql.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    RAISE EXCEPTION '196: app_runtime role is required';
  END IF;
  IF to_regclass('public.caregiver_legal_document_versions') IS NULL THEN
    RAISE EXCEPTION '196: migration 190 must be applied first';
  END IF;
  -- Falla cerrada si ya hubiera versiones aprobadas: habría que publicarlas antes de aplicar esta regla.
  IF EXISTS (SELECT 1 FROM public.caregiver_legal_document_versions WHERE legal_approved) THEN
    RAISE EXCEPTION '196: approved legal versions exist; publish them and re-run with their URLs';
  END IF;
END $$;

ALTER TABLE public.caregiver_legal_document_versions ADD COLUMN IF NOT EXISTS published_url text NULL;
ALTER TABLE public.caregiver_legal_document_versions DROP CONSTRAINT IF EXISTS caregiver_legal_published_url_https;
ALTER TABLE public.caregiver_legal_document_versions ADD CONSTRAINT caregiver_legal_published_url_https
  CHECK (published_url IS NULL OR (published_url ~ '^https://[A-Za-z0-9.-]+(:[0-9]{2,5})?(/[^[:space:]<>"]*)?$' AND char_length(published_url) <= 500));
ALTER TABLE public.caregiver_legal_document_versions DROP CONSTRAINT IF EXISTS caregiver_legal_approved_requires_published;
ALTER TABLE public.caregiver_legal_document_versions ADD CONSTRAINT caregiver_legal_approved_requires_published
  CHECK (NOT legal_approved OR published_url IS NOT NULL);

CREATE OR REPLACE FUNCTION public.app_caregiver_approved_legal_url(p_kind text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT v.published_url FROM public.caregiver_legal_document_versions AS v
  WHERE v.document_kind = p_kind AND v.is_current AND v.legal_approved AND v.published_url IS NOT NULL
$$;
REVOKE ALL ON FUNCTION public.app_caregiver_approved_legal_url(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_caregiver_approved_legal_url(text) TO app_runtime;

-- Comprobación final (falla cerrada)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.platform_feature_switches s WHERE s.enabled) THEN
    RAISE EXCEPTION '196: every platform switch must stay off';
  END IF;
  IF EXISTS (SELECT 1 FROM public.caregiver_legal_document_versions WHERE legal_approved AND published_url IS NULL) THEN
    RAISE EXCEPTION '196: approved version without published document';
  END IF;
  IF has_table_privilege('app_runtime', 'public.caregiver_legal_document_versions', 'SELECT')
     OR has_table_privilege('app_runtime', 'public.caregiver_legal_document_versions', 'UPDATE')
     OR has_function_privilege('public', 'public.app_caregiver_approved_legal_url(text)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'public.app_caregiver_approved_legal_url(text)', 'EXECUTE') THEN
    RAISE EXCEPTION '196: unexpected runtime privilege';
  END IF;
  IF (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.caregiver_legal_document_versions'::regclass
        AND conname IN ('caregiver_legal_published_url_https', 'caregiver_legal_approved_requires_published')) <> 2 THEN
    RAISE EXCEPTION '196: constraints missing';
  END IF;
END $$;
