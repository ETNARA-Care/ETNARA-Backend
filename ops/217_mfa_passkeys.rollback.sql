-- Reversión de 217 (3B-P · llaves de acceso). Solo para deshacer 217 en una base donde las llaves NO se usan todavía:
-- borra las llaves registradas, las aprobaciones, la ceremonia de arranque, las exenciones demo, los contadores
-- persistentes y los dispositivos de confianza. Antes de ejecutarla en un entorno real: respaldo verificado y
-- MFA_ENFORCEMENT=off (si no, nadie privilegiado podría entrar). El código de 3B-P debe retirarse ANTES (el código
-- anterior no lee estas columnas ni tablas; el de 3B-P sí y fallaría sin ellas).
-- No toca users, sessions (salvo sus dos columnas nuevas), organizations (salvo is_demo) ni ningún dato clínico.
BEGIN;
DROP TRIGGER IF EXISTS user_roles_mfa_revoke ON public.user_roles;
DROP TRIGGER IF EXISTS platform_admins_mfa_revoke ON public.platform_admins;
DROP TRIGGER IF EXISTS memberships_mfa_revoke ON public.organization_memberships;
DROP TRIGGER IF EXISTS organizations_is_demo_guard ON public.organizations;
DROP TRIGGER IF EXISTS user_roles_mfa_unanchor ON public.user_roles;
DROP TRIGGER IF EXISTS platform_admins_mfa_unanchor ON public.platform_admins;
DROP TRIGGER IF EXISTS memberships_mfa_unanchor ON public.organization_memberships;
DROP INDEX IF EXISTS public.sessions_open_by_user_idx;

DROP FUNCTION IF EXISTS public.app_mfa_revoke_unverified_sessions();
DROP FUNCTION IF EXISTS public.app_webauthn_unanchor_on_privilege() CASCADE;
DROP FUNCTION IF EXISTS public.app_auth_failure_cleanup(integer);
DROP FUNCTION IF EXISTS public.app_auth_failure_peek(text, integer);
DROP FUNCTION IF EXISTS public.app_auth_failure_hit(text, integer);
DROP FUNCTION IF EXISTS public.app_mfa_org_set_real(uuid, uuid);
DROP FUNCTION IF EXISTS public.app_mfa_demo_session_ended(uuid, uuid);
DROP FUNCTION IF EXISTS public.app_mfa_demo_exemption_revoke(uuid, uuid);
DROP FUNCTION IF EXISTS public.app_mfa_demo_exemption_grant(uuid, uuid, text, integer);
DROP FUNCTION IF EXISTS public.app_webauthn_mark_suspect(uuid, uuid);
DROP FUNCTION IF EXISTS public.app_webauthn_revoke(uuid, uuid);
DROP FUNCTION IF EXISTS public.app_mfa_bootstrap_vote(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.app_webauthn_pending_approvals(uuid);
DROP FUNCTION IF EXISTS public.app_webauthn_decide(uuid, uuid, boolean, text);
DROP FUNCTION IF EXISTS public.app_webauthn_register(uuid, text, bytea, bigint, text[], uuid, boolean, boolean, text);
DROP FUNCTION IF EXISTS public.app_mfa_session_policy(uuid);
DROP FUNCTION IF EXISTS public.app_mfa_log(uuid, uuid, uuid, text);
DROP FUNCTION IF EXISTS public.app_mfa_is_privileged(uuid);
DROP FUNCTION IF EXISTS public.app_mfa_assert_self(uuid);

DROP TABLE IF EXISTS public.trusted_devices;
DROP TABLE IF EXISTS public.auth_failure_counters;
DROP TABLE IF EXISTS public.mfa_demo_exemptions;
DROP TABLE IF EXISTS public.mfa_bootstrap_votes;
DROP TABLE IF EXISTS public.mfa_bootstrap;
DROP TABLE IF EXISTS public.mfa_security_events;
DROP TABLE IF EXISTS public.webauthn_challenges;
DROP TABLE IF EXISTS public.webauthn_credentials;
DROP TABLE IF EXISTS public.mfa_approvers;
DROP FUNCTION IF EXISTS public.app_mfa_events_append_only();
DROP FUNCTION IF EXISTS public.app_org_is_demo_guard();

ALTER TABLE public.sessions DROP COLUMN IF EXISTS mfa_verified_method;
ALTER TABLE public.sessions DROP COLUMN IF EXISTS demo_exempt;
ALTER TABLE public.sessions DROP COLUMN IF EXISTS mfa_verified_at;
ALTER TABLE public.organizations DROP COLUMN IF EXISTS is_demo;

DELETE FROM public.schema_migrations WHERE filename = '217_mfa_passkeys.sql';
COMMIT;
