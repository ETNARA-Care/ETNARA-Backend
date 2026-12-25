-- Reversión de 227: quita la función. El código de R07-RESTO la necesita; revertir solo junto con ese código.
DROP FUNCTION IF EXISTS public.app_wallet_job_alert_created_at(uuid, text);
DELETE FROM schema_migrations WHERE filename = '227_wallet_alert_email_instance.sql';
