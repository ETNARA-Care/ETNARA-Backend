-- Reversión de la 198 (ETNARA Network · N1, ofertas de trabajo). Deja el esquema idéntico al de la 197.
-- Se niega si hay cualquier dato de Network (ofertas, solicitudes, verificaciones de identidad, reportes, historial,
-- ajustes cambiados o un documento legal NETWORK_APPLICATIONS), salvo SET etnara.rollback_198_confirm = 'BORRAR_NETWORK_198'.
-- Con la confirmación se borra todo lo de Network. Las membresías creadas al confirmar una contratación (Care y Network) se conservan:
-- son relaciones de la organización y se gestionan con los flujos de Care.
BEGIN;
DO $$
BEGIN
  IF (EXISTS (SELECT 1 FROM public.network_offers) OR EXISTS (SELECT 1 FROM public.organization_identity_verifications)
      OR EXISTS (SELECT 1 FROM public.network_offer_reports) OR EXISTS (SELECT 1 FROM public.network_events)
      OR EXISTS (SELECT 1 FROM public.network_settings WHERE max_active_offers_per_org <> 30 OR max_active_applications_per_caregiver <> 20
                                                          OR report_pause_threshold <> 3 OR updated_by_user_id IS NOT NULL)
      OR EXISTS (SELECT 1 FROM public.caregiver_legal_document_versions WHERE document_kind = 'NETWORK_APPLICATIONS'))
     AND coalesce(current_setting('etnara.rollback_198_confirm', true), '') <> 'BORRAR_NETWORK_198' THEN
    RAISE EXCEPTION '198 rollback: Network has data; SET etnara.rollback_198_confirm = ''BORRAR_NETWORK_198'' to proceed';
  END IF;
END $$;
DROP TRIGGER IF EXISTS organizations_network_off_pause ON public.organizations;
DROP FUNCTION IF EXISTS public.app_network_tick();
DROP FUNCTION IF EXISTS public.app_platform_network_offer_action(uuid, text, text);
DROP FUNCTION IF EXISTS public.app_platform_network_review_report(uuid, text);
DROP FUNCTION IF EXISTS public.app_platform_network_reports(text);
DROP FUNCTION IF EXISTS public.app_platform_network_offers(uuid, text);
DROP FUNCTION IF EXISTS public.app_platform_network_set_settings(integer, integer, integer);
DROP FUNCTION IF EXISTS public.app_platform_network_settings();
DROP FUNCTION IF EXISTS public.app_platform_network_identity(uuid);
DROP FUNCTION IF EXISTS public.app_platform_network_revoke_identity(uuid, text);
DROP FUNCTION IF EXISTS public.app_platform_network_verify_identity(uuid, jsonb, date);
DROP FUNCTION IF EXISTS public.app_network_require_central();
DROP FUNCTION IF EXISTS public.app_network_offer_logo(uuid);
DROP FUNCTION IF EXISTS public.app_network_cg_report(uuid, text, text);
DROP FUNCTION IF EXISTS public.app_network_cg_applications();
DROP FUNCTION IF EXISTS public.app_network_cg_revoke_consent(uuid);
DROP FUNCTION IF EXISTS public.app_network_cg_respond(uuid, boolean, boolean, boolean, boolean);
DROP FUNCTION IF EXISTS public.app_network_cg_withdraw(uuid);
DROP FUNCTION IF EXISTS public.app_network_cg_apply(uuid, uuid[], text);
DROP FUNCTION IF EXISTS public.app_network_cg_offers(uuid, text[], text, timestamptz, timestamptz, boolean, integer, integer);
DROP FUNCTION IF EXISTS public.app_network_org_contact(uuid);
DROP FUNCTION IF EXISTS public.app_network_org_confirm_hire(uuid);
DROP FUNCTION IF EXISTS public.app_network_org_decide(uuid, text);
DROP FUNCTION IF EXISTS public.app_network_org_application_credentials(uuid);
DROP FUNCTION IF EXISTS public.app_wallet_org_credential_verified(uuid, uuid);
DROP FUNCTION IF EXISTS public.app_network_org_applications(uuid);
DROP FUNCTION IF EXISTS public.app_network_org_offers(uuid);
DROP FUNCTION IF EXISTS public.app_network_org_close(uuid);
DROP FUNCTION IF EXISTS public.app_network_close_offer_internal(uuid, text);
DROP FUNCTION IF EXISTS public.app_network_expire_offer_internal(uuid);
DROP FUNCTION IF EXISTS public.app_network_org_resume(uuid);
DROP FUNCTION IF EXISTS public.app_network_org_publish(uuid, timestamptz);
DROP FUNCTION IF EXISTS public.app_network_org_save_offer(uuid, text, text, text, text, text, timestamptz, timestamptz, text, integer, integer, text[]);
DROP FUNCTION IF EXISTS public.app_network_on_product_change();
DROP FUNCTION IF EXISTS public.app_network_pause_org_offers(uuid, text);
DROP FUNCTION IF EXISTS public.app_network_end_application(uuid, text, text);
DROP FUNCTION IF EXISTS public.app_network_offer_block(uuid, boolean);
DROP FUNCTION IF EXISTS public.app_network_email_verified(uuid);
DROP FUNCTION IF EXISTS public.app_network_seats_taken(uuid);
DROP FUNCTION IF EXISTS public.app_network_text_problem(text, uuid);
DROP FUNCTION IF EXISTS public.app_org_identity_verified(uuid);
DROP FUNCTION IF EXISTS public.app_network_require_caregiver();
DROP FUNCTION IF EXISTS public.app_network_require_org_admin();
DROP FUNCTION IF EXISTS public.app_network_notify_admins(uuid, text, text, uuid);
DROP FUNCTION IF EXISTS public.app_network_org_admin_users(uuid);
DROP FUNCTION IF EXISTS public.app_network_notify(uuid, uuid, text, text, uuid);
DROP FUNCTION IF EXISTS public.app_network_log(uuid, uuid, uuid, text);
DROP FUNCTION IF EXISTS public.app_network_uid();
DROP TABLE IF EXISTS public.network_events;
DROP FUNCTION IF EXISTS public.app_network_events_append_only();
DROP TABLE IF EXISTS public.network_offer_reports;
DROP TABLE IF EXISTS public.network_application_credentials;
DROP TABLE IF EXISTS public.network_applications;
DROP TABLE IF EXISTS public.network_offers;
DROP TABLE IF EXISTS public.organization_identity_verifications;
DROP TABLE IF EXISTS public.network_settings;
DELETE FROM public.notifications WHERE notification_type LIKE 'NETWORK\_%';
DELETE FROM public.caregiver_legal_document_versions WHERE document_kind = 'NETWORK_APPLICATIONS';
ALTER TABLE public.caregiver_legal_document_versions DROP CONSTRAINT IF EXISTS caregiver_legal_document_versions_document_kind_check;
ALTER TABLE public.caregiver_legal_document_versions ADD CONSTRAINT caregiver_legal_document_versions_document_kind_check
  CHECK (document_kind IN ('TERMS', 'PRIVACY', 'MARKETING', 'WALLET_SHARING'));
DELETE FROM public.schema_migrations WHERE filename = '198_network_job_offers.sql';
COMMIT;
