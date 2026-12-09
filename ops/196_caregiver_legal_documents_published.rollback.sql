-- Reversión de 196 (manual). Quita la dirección publicada, su regla y la función de lectura. Deja todo como en la 195.
-- Se niega si alguna versión tiene dirección publicada, salvo SET etnara.rollback_196_confirm = 'QUITAR_PUBLICACION_196'.
-- Antes: desplegar el backend anterior (el de la 196 llama a app_caregiver_approved_legal_url).
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.caregiver_legal_document_versions WHERE published_url IS NOT NULL)
     AND coalesce(current_setting('etnara.rollback_196_confirm', true), '') <> 'QUITAR_PUBLICACION_196' THEN
    RAISE EXCEPTION '196 rollback: published legal URLs exist; SET etnara.rollback_196_confirm = ''QUITAR_PUBLICACION_196'' to proceed';
  END IF;
END $$;
DROP FUNCTION IF EXISTS public.app_caregiver_approved_legal_url(text);
ALTER TABLE public.caregiver_legal_document_versions DROP CONSTRAINT IF EXISTS caregiver_legal_approved_requires_published;
ALTER TABLE public.caregiver_legal_document_versions DROP CONSTRAINT IF EXISTS caregiver_legal_published_url_https;
ALTER TABLE public.caregiver_legal_document_versions DROP COLUMN IF EXISTS published_url;
DELETE FROM public.schema_migrations WHERE filename = '196_caregiver_legal_documents_published.sql';
COMMIT;
