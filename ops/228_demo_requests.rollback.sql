-- Reversión de 228. ATENCIÓN: borra las solicitudes de demostración guardadas.
-- Antes de ejecutarla, apagar PUBLIC_DEMO_REQUESTS en el servicio y exportar las filas si hacen falta.
DROP FUNCTION IF EXISTS public.app_public_demo_request_claim_unnotified();
DROP FUNCTION IF EXISTS public.app_public_demo_request_mark_notified(uuid);
DROP FUNCTION IF EXISTS public.app_public_demo_request_create(text, text, text, text, text, text, text, text, boolean);
DROP TABLE IF EXISTS public.demo_requests;
