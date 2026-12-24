-- Migration 199: second factor (TOTP authenticator app) for ETNARA accounts.
-- Fixes DUET-A-004 / DUET-B-004 (Duet integral audit, 12-dic-2026).
--
-- * user_mfa: one row per account that enrolled (or is enrolling). The secret is stored
--   ENCRYPTED by the backend (AES-256-GCM, key outside the database); the database never
--   sees it in clear. failed_count/locked_until are the per-account lock of the code step:
--   it lives in PostgreSQL, so it survives restarts and cannot be evicted by sending
--   requests from many IP addresses (the weakness of DUET-A-002).
--   email_code_*: proof that whoever adds an app also holds the account's mailbox
--   (DUET-B-004 verification O-1). Only the SHA-256 of the one-time email code is stored,
--   with its expiry and a per-code attempt counter.
-- * mfa_recovery_codes: single-use recovery codes, SHA-256 only (never the code itself).
-- * mfa_challenges: the short-lived step between a correct password and a session.
--   Only the SHA-256 of the challenge token is stored, like sessions.token_hash.
--
-- RLS: every row is visible and writable ONLY by its own account (app.current_user_id).
-- No agency, supervisor or platform context can read another person's second factor.
-- Additive only: no existing table, policy or row changes. Revert: see the end of file.

CREATE TABLE IF NOT EXISTS public.user_mfa (
    user_id                uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
    secret_sealed          text NULL,
    enabled_at             timestamptz NULL,
    pending_secret_sealed  text NULL,
    pending_created_at     timestamptz NULL,
    last_used_step         bigint NULL,
    failed_count           integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
    lock_count             integer NOT NULL DEFAULT 0 CHECK (lock_count >= 0),
    locked_until           timestamptz NULL,
    email_code_hash        text NULL,
    email_code_expires_at  timestamptz NULL,
    email_code_sent_at     timestamptz NULL,
    email_code_attempts    integer NOT NULL DEFAULT 0 CHECK (email_code_attempts >= 0),
    created_at             timestamptz NOT NULL DEFAULT now(),
    updated_at             timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT user_mfa_enabled_has_secret CHECK (enabled_at IS NULL OR secret_sealed IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS public.mfa_recovery_codes (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    code_hash   text NOT NULL UNIQUE,
    used_at     timestamptz NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mfa_recovery_codes_user_unused
    ON public.mfa_recovery_codes (user_id) WHERE used_at IS NULL;

CREATE TABLE IF NOT EXISTS public.mfa_challenges (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    token_hash   text NOT NULL UNIQUE,
    purpose      text NOT NULL CHECK (purpose IN ('verify', 'enroll')),
    expires_at   timestamptz NOT NULL,
    attempts     integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    consumed_at  timestamptz NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mfa_challenges_user_open
    ON public.mfa_challenges (user_id, expires_at DESC) WHERE consumed_at IS NULL;

ALTER TABLE public.user_mfa ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_mfa FORCE ROW LEVEL SECURITY;
ALTER TABLE public.mfa_recovery_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mfa_recovery_codes FORCE ROW LEVEL SECURITY;
ALTER TABLE public.mfa_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mfa_challenges FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_mfa_self ON public.user_mfa;
CREATE POLICY user_mfa_self ON public.user_mfa
    FOR ALL
    USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)
    WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid);

DROP POLICY IF EXISTS mfa_recovery_codes_self ON public.mfa_recovery_codes;
CREATE POLICY mfa_recovery_codes_self ON public.mfa_recovery_codes
    FOR ALL
    USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)
    WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid);

DROP POLICY IF EXISTS mfa_challenges_self ON public.mfa_challenges;
CREATE POLICY mfa_challenges_self ON public.mfa_challenges
    FOR ALL
    USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)
    WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid);

-- Before the account is known, a challenge resolves only by the exact SHA-256 the backend
-- computed from the token the client presents (same trust model as sessions_token_lookup).
DROP POLICY IF EXISTS mfa_challenges_hash_lookup ON public.mfa_challenges;
CREATE POLICY mfa_challenges_hash_lookup ON public.mfa_challenges
    FOR SELECT
    USING (token_hash = NULLIF(current_setting('app.lookup_mfa_challenge_hash', true), ''));

REVOKE ALL ON public.user_mfa, public.mfa_recovery_codes, public.mfa_challenges FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_mfa, public.mfa_recovery_codes, public.mfa_challenges TO app_runtime;

-- Revert (only if the backend change is reverted too; deletes every enrolled second factor):
--   DROP TABLE public.mfa_challenges, public.mfa_recovery_codes, public.user_mfa;
--   DELETE FROM schema_migrations WHERE filename = '199_mfa_totp_privileged.sql';
