import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { sql, type Transaction } from "kysely";
import { db, type Database } from "../../config/db.js";
import { env } from "../../config/env.js";
import { withUserContext } from "../../context/tenantContext.js";
import { verifyPassword } from "../../security/password.js";
import { generateSessionToken, hashToken } from "../../security/sessionToken.js";
import { openSecret, parseMfaKey, sealSecret } from "../../security/mfaSecretBox.js";
import { generateTotpSecret, otpauthUri, verifyTotp } from "../../security/totp.js";
import { createSession, type LoginResult, type SessionMeta } from "./session.js";
import { mfaMailerAvailable, sendMfaMail } from "./mfaMailer.js";

/**
 * DUET-A-004 / DUET-B-004: second factor with an authenticator app (TOTP).
 *
 * - Required for platform administration (ETNARA Central / Tower, platform_admins) and for
 *   agency administration (ORGANIZATION_ADMIN) when MFA_ENFORCEMENT=on. Optional for everyone
 *   else (they can turn it on from their account). Once an account has it, it always applies.
 * - A correct password returns a short-lived challenge, never a session. The session is issued
 *   only after a valid code (or a single-use recovery code).
 * - The code step has its own per-account lock in PostgreSQL (user_mfa.failed_count /
 *   locked_until / lock_count): 5 wrong codes lock the step 15 minutes, doubling on every
 *   further lock up to 24 h. It lives in the database, so it survives restarts and cannot be
 *   cleared by sending requests from many IP addresses (the weakness of DUET-A-002).
 * - Adding an app while the account has NO second factor (forced enrollment at login, or
 *   turning it on from the account) also needs a one-time code sent to the account's email
 *   (verification A, O-1): a password alone can no longer bind an attacker's app. The email
 *   code lasts 10 minutes, allows 5 tries and every wrong try counts toward the same lock.
 *   An email goes out when an app is added and when it is removed.
 */

export const MFA_REQUIRED_ROLE_CODES = ["ORGANIZATION_ADMIN"] as const;
export const MFA_MAX_FAILURES = 5;
export const MFA_BASE_LOCK_MINUTES = 15;
export const MFA_MAX_LOCK_MINUTES = 24 * 60;
export const MFA_CHALLENGE_TTL_MINUTES = 5;
export const MFA_CHALLENGE_MAX_ATTEMPTS = 5;
export const MFA_PENDING_ENROLL_TTL_MINUTES = 15;
export const RECOVERY_CODE_COUNT = 10;
export const MFA_EMAIL_CODE_TTL_MINUTES = 10;
export const MFA_EMAIL_CODE_MAX_ATTEMPTS = 5;
export const MFA_EMAIL_CODE_RESEND_SECONDS = 60;

const mfaKey = parseMfaKey(env.MFA_ENCRYPTION_KEY);
// Fail closed at startup: enforcing a second factor without the key to store it would lock
// every administrator out at their next login.
if (env.MFA_ENFORCEMENT === "on" && !mfaKey) {
  throw new Error("MFA_ENFORCEMENT=on requires MFA_ENCRYPTION_KEY (32 bytes, base64)");
}
// Same reason: forced enrollment needs the email code, so it needs a way to send it.
if (env.MFA_ENFORCEMENT === "on" && !mfaMailerAvailable()) {
  throw new Error("MFA_ENFORCEMENT=on requires an email transport (RESEND_API_KEY, or MFA_EMAIL_TRANSPORT=capture in the lab)");
}

// ------------------------------------------------------------------------------ errors
export class MfaChallengeInvalidError extends Error {
  constructor() { super("MFA_CHALLENGE_INVALID"); this.name = "MfaChallengeInvalidError"; }
}
export class MfaCodeInvalidError extends Error {
  constructor() { super("INVALID_MFA_CODE"); this.name = "MfaCodeInvalidError"; }
}
export class MfaLockedError extends Error {
  constructor(public readonly retryAfterSeconds: number) { super("TOO_MANY_ATTEMPTS"); this.name = "MfaLockedError"; }
}
export class MfaEmailCodeInvalidError extends Error {
  constructor() { super("INVALID_EMAIL_CODE"); this.name = "MfaEmailCodeInvalidError"; }
}
/** The email code could not be sent (provider down or not configured): nothing was stored. */
export class MfaEmailUnavailableError extends Error {
  constructor() { super("MFA_EMAIL_UNAVAILABLE"); this.name = "MfaEmailUnavailableError"; }
}
export class MfaNotConfiguredError extends Error {
  constructor() { super("MFA_NOT_CONFIGURED"); this.name = "MfaNotConfiguredError"; }
}
/** A request that does not fit the account's current second-factor state (409/403). */
export class MfaStateError extends Error {
  constructor(public readonly code: "MFA_ALREADY_ENABLED" | "MFA_NOT_ENABLED" | "MFA_ENROLLMENT_NOT_STARTED" | "MFA_REQUIRED_FOR_ROLE" | "INVALID_CREDENTIALS" | "MFA_EMAIL_REQUIRED" | "MFA_EMAIL_CODE_EXPIRED") {
    super(code);
    this.name = "MfaStateError";
  }
}

function requireKey(): Buffer {
  if (!mfaKey) throw new MfaNotConfiguredError();
  return mfaKey;
}

// ------------------------------------------------------------------------------ helpers
type Trx = Transaction<Database>;

interface MfaRow {
  user_id: string;
  secret_sealed: string | null;
  enabled_at: string | null;
  pending_secret_sealed: string | null;
  pending_created_at: string | null;
  last_used_step: string | null;
  failed_count: number;
  lock_count: number;
  locked_until: string | null;
  email_code_hash: string | null;
  email_code_expires_at: string | null;
  email_code_sent_at: string | null;
  email_code_attempts: number;
}

async function lockedMfaRow(trx: Trx, userId: string): Promise<MfaRow | null> {
  const r = await sql<MfaRow>`
    SELECT user_id, secret_sealed, enabled_at, pending_secret_sealed, pending_created_at,
           last_used_step, failed_count, lock_count, locked_until,
           email_code_hash, email_code_expires_at, email_code_sent_at, email_code_attempts
    FROM user_mfa WHERE user_id = ${userId} FOR UPDATE
  `.execute(trx);
  return r.rows[0] ?? null;
}

function secondsLocked(row: MfaRow | null): number {
  if (!row?.locked_until) return 0;
  const ms = new Date(row.locked_until).getTime() - Date.now();
  return ms > 0 ? Math.ceil(ms / 1000) : 0;
}

/** Records a wrong code / password and, at the 5th, locks the step (doubling each time). */
async function recordFailure(trx: Trx, row: MfaRow): Promise<void> {
  const failures = row.failed_count + 1;
  if (failures >= MFA_MAX_FAILURES) {
    const minutes = Math.min(MFA_BASE_LOCK_MINUTES * 2 ** row.lock_count, MFA_MAX_LOCK_MINUTES);
    await sql`
      UPDATE user_mfa
      SET failed_count = 0, lock_count = lock_count + 1,
          locked_until = now() + make_interval(mins => ${minutes}), updated_at = now()
      WHERE user_id = ${row.user_id}
    `.execute(trx);
    console.warn("MFA step locked after repeated failures", { minutes });
  } else {
    await sql`UPDATE user_mfa SET failed_count = ${failures}, updated_at = now() WHERE user_id = ${row.user_id}`.execute(trx);
  }
}

async function recordSuccess(trx: Trx, userId: string, step: number | null): Promise<void> {
  await sql`
    UPDATE user_mfa
    SET failed_count = 0, lock_count = 0, locked_until = NULL,
        last_used_step = COALESCE(${step === null ? null : String(step)}::bigint, last_used_step),
        updated_at = now()
    WHERE user_id = ${userId}
  `.execute(trx);
}

async function ensureMfaRow(trx: Trx, userId: string): Promise<MfaRow> {
  await sql`INSERT INTO user_mfa (user_id) VALUES (${userId}) ON CONFLICT (user_id) DO NOTHING`.execute(trx);
  return (await lockedMfaRow(trx, userId))!;
}

/** Platform administration or agency administration (active membership). */
async function holdsPrivilegedRole(trx: Trx, userId: string): Promise<boolean> {
  const r = await sql<{ privileged: boolean }>`
    SELECT
      EXISTS (SELECT 1 FROM platform_admins pa WHERE pa.user_id = ${userId} AND pa.revoked_at IS NULL)
      OR EXISTS (
        SELECT 1
        FROM organization_memberships om
        JOIN user_roles ur ON ur.organization_membership_id = om.id
        JOIN roles r ON r.id = ur.role_id
        WHERE om.user_id = ${userId} AND om.status = 'active'
          AND r.code = ANY(${[...MFA_REQUIRED_ROLE_CODES]}::text[])
      ) AS privileged
  `.execute(trx);
  return r.rows[0]?.privileged === true;
}

async function isRequired(trx: Trx, userId: string): Promise<boolean> {
  return env.MFA_ENFORCEMENT === "on" && (await holdsPrivilegedRole(trx, userId));
}

const RECOVERY_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L
function newRecoveryCode(): string {
  let s = "";
  for (let i = 0; i < 10; i++) s += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)];
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}
export function normalizeRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}
function hashRecoveryCode(code: string): string {
  return createHash("sha256").update(`etnara-mfa-recovery:${normalizeRecoveryCode(code)}`).digest("hex");
}

/** Replaces every recovery code of the account; the plain codes are returned once and never stored. */
async function issueRecoveryCodes(trx: Trx, userId: string): Promise<string[]> {
  await sql`DELETE FROM mfa_recovery_codes WHERE user_id = ${userId}`.execute(trx);
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
  for (const code of codes) {
    await sql`INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES (${userId}, ${hashRecoveryCode(code)})`.execute(trx);
  }
  return codes;
}

type Proof = { code: string } | { recoveryCode: string };

/** Checks a code or recovery code against an ENABLED second factor. Returns the TOTP step (null for a recovery code) or false. */
async function checkProof(trx: Trx, row: MfaRow, proof: Proof): Promise<number | null | false> {
  if ("recoveryCode" in proof) {
    const used = await sql<{ id: string }>`
      UPDATE mfa_recovery_codes SET used_at = now()
      WHERE user_id = ${row.user_id} AND code_hash = ${hashRecoveryCode(proof.recoveryCode)} AND used_at IS NULL
      RETURNING id
    `.execute(trx);
    return used.rows.length === 1 ? null : false;
  }
  if (!row.secret_sealed) return false;
  const secret = openSecret(requireKey(), row.user_id, row.secret_sealed);
  const step = verifyTotp(secret, proof.code, { lastUsedStep: row.last_used_step === null ? null : Number(row.last_used_step) });
  return step === null ? false : step;
}

async function accountEmail(trx: Trx, userId: string): Promise<string | null> {
  const r = await sql<{ email: string | null }>`SELECT email FROM users WHERE id = ${userId}`.execute(trx);
  return r.rows[0]?.email ?? null;
}

function newEmailCode(): string {
  return String(randomInt(0, 100_000_000)).padStart(8, "0");
}
function hashEmailCode(userId: string, code: string): string {
  return createHash("sha256").update(`etnara-mfa-email:${userId}:${code.trim()}`).digest("hex");
}
function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}
/** "ad***@example.com": enough for the person to recognise the mailbox, not to read it out. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1) return "***";
  return `${email.slice(0, Math.min(2, at))}***${email.slice(at)}`;
}
function emailCodeOpen(row: MfaRow): boolean {
  return !!row.email_code_hash && !!row.email_code_expires_at
    && new Date(row.email_code_expires_at).getTime() > Date.now()
    && row.email_code_attempts < MFA_EMAIL_CODE_MAX_ATTEMPTS;
}

/** Best-effort notice after a committed change; never fails the request and never logs the address. */
async function notifyMfaChange(userId: string, kind: "enabled" | "replaced" | "disabled"): Promise<void> {
  try {
    const email = await withUserContext(userId, (trx) => accountEmail(trx, userId));
    if (email) await sendMfaMail(email, { kind });
  } catch {
    console.warn("MFA change notice failed", { kind });
  }
}

async function accountLabel(trx: Trx, userId: string): Promise<string> {
  const r = await sql<{ email: string | null; phone: string | null }>`SELECT email, phone FROM users WHERE id = ${userId}`.execute(trx);
  return r.rows[0]?.email ?? r.rows[0]?.phone ?? "ETNARA";
}

// ------------------------------------------------------------------------------ login step
export type SecondFactorStep = { kind: "none" } | { kind: "challenge"; purpose: "verify" | "enroll"; token: string; expiresAt: Date };

/** Called by login() after a correct password for an active account. Never issues a session. */
export async function secondFactorAfterPassword(userId: string): Promise<SecondFactorStep> {
  return withUserContext(userId, async (trx) => {
    const r = await sql<{ enabled: boolean }>`SELECT enabled_at IS NOT NULL AS enabled FROM user_mfa WHERE user_id = ${userId}`.execute(trx);
    const enabled = r.rows[0]?.enabled === true;
    let purpose: "verify" | "enroll";
    if (enabled) purpose = "verify";
    else if (await isRequired(trx, userId)) {
      requireKey();
      purpose = "enroll";
    } else return { kind: "none" } as const;

    // One open challenge per account: a new password login retires the previous ones.
    await sql`UPDATE mfa_challenges SET consumed_at = now() WHERE user_id = ${userId} AND consumed_at IS NULL`.execute(trx);
    const { rawToken, tokenHash } = generateSessionToken();
    const expiresAt = new Date(Date.now() + MFA_CHALLENGE_TTL_MINUTES * 60 * 1000);
    await sql`
      INSERT INTO mfa_challenges (user_id, token_hash, purpose, expires_at)
      VALUES (${userId}, ${tokenHash}, ${purpose}, ${expiresAt.toISOString()})
    `.execute(trx);
    return { kind: "challenge", purpose, token: rawToken, expiresAt } as const;
  });
}

interface ChallengeRow { id: string; user_id: string; purpose: "verify" | "enroll"; expires_at: string; attempts: number; consumed_at: string | null }

/** Resolves a challenge token to its account (open, unexpired, attempts left, expected purpose). */
async function resolveChallenge(rawToken: string, purpose: "verify" | "enroll"): Promise<ChallengeRow> {
  if (!/^[0-9a-f]{64}$/.test(rawToken)) throw new MfaChallengeInvalidError();
  const tokenHash = hashToken(rawToken);
  const row = await db.transaction().execute(async (trx) => {
    await sql`SELECT set_config('app.lookup_mfa_challenge_hash', ${tokenHash}, true)`.execute(trx);
    const r = await sql<ChallengeRow>`
      SELECT id, user_id, purpose, expires_at, attempts, consumed_at
      FROM mfa_challenges WHERE token_hash = ${tokenHash} LIMIT 1
    `.execute(trx);
    return r.rows[0] ?? null;
  });
  if (!row || row.consumed_at || row.purpose !== purpose || row.attempts >= MFA_CHALLENGE_MAX_ATTEMPTS || new Date(row.expires_at).getTime() <= Date.now()) {
    throw new MfaChallengeInvalidError();
  }
  return row;
}

async function userStillActive(trx: Trx, userId: string): Promise<boolean> {
  const r = await sql<{ status: string }>`SELECT status FROM users WHERE id = ${userId}`.execute(trx);
  return r.rows[0]?.status === "active";
}

type StepOutcome<T> = { ok: true; value: T } | { ok: false; error: Error };

/**
 * Runs a code check in one transaction and COMMITS the failure counters before the error is
 * raised (throwing inside the transaction would roll the counters back).
 */
async function inUserTransaction<T>(userId: string, work: (trx: Trx) => Promise<StepOutcome<T>>): Promise<T> {
  const outcome = await withUserContext(userId, work);
  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}

/** Second step of login for an account WITH a second factor. */
export async function verifyLoginChallenge(rawToken: string, proof: Proof, meta: SessionMeta = {}): Promise<LoginResult & { recoveryCodesRemaining: number }> {
  const challenge = await resolveChallenge(rawToken, "verify");
  const remaining = await inUserTransaction(challenge.user_id, async (trx) => {
    const row = await lockedMfaRow(trx, challenge.user_id);
    if (!row?.enabled_at || !(await userStillActive(trx, challenge.user_id))) return { ok: false, error: new MfaChallengeInvalidError() };
    const wait = secondsLocked(row);
    if (wait > 0) return { ok: false, error: new MfaLockedError(wait) };
    const claimed = await sql<{ id: string }>`
      UPDATE mfa_challenges SET attempts = attempts + 1
      WHERE id = ${challenge.id} AND consumed_at IS NULL AND attempts < ${MFA_CHALLENGE_MAX_ATTEMPTS} AND expires_at > now()
      RETURNING id
    `.execute(trx);
    if (claimed.rows.length !== 1) return { ok: false, error: new MfaChallengeInvalidError() };
    const step = await checkProof(trx, row, proof);
    if (step === false) {
      await recordFailure(trx, row);
      return { ok: false, error: new MfaCodeInvalidError() };
    }
    await recordSuccess(trx, row.user_id, step);
    await sql`UPDATE mfa_challenges SET consumed_at = now() WHERE id = ${challenge.id}`.execute(trx);
    const left = await sql<{ n: number }>`SELECT count(*)::int AS n FROM mfa_recovery_codes WHERE user_id = ${row.user_id} AND used_at IS NULL`.execute(trx);
    if ("recoveryCode" in proof) console.warn("MFA recovery code used", { remaining: left.rows[0]?.n ?? 0 });
    return { ok: true, value: left.rows[0]?.n ?? 0 };
  });
  return { ...(await createSession(challenge.user_id, meta)), recoveryCodesRemaining: remaining };
}

export interface EnrollmentStart { secret: string; otpauthUri: string; emailCodeSentTo: string }

/**
 * Starts adding an authenticator app. Stores the new secret as PENDING (encrypted) and emails
 * a one-time code to the account's address (proof of the mailbox, checked at confirm). Within
 * 60 s of the last email no new one is sent: the code already sent stays valid.
 * Throws (and the transaction rolls back) if the email cannot be sent.
 */
async function beginEnrollment(trx: Trx, userId: string, opts: { replace?: boolean } = {}): Promise<EnrollmentStart> {
  const key = requireKey();
  const row = await ensureMfaRow(trx, userId);
  if (row.enabled_at && !opts.replace) throw new MfaStateError("MFA_ALREADY_ENABLED");
  if (!row.enabled_at && opts.replace) throw new MfaStateError("MFA_NOT_ENABLED");
  const wait = secondsLocked(row);
  if (wait > 0) throw new MfaLockedError(wait);
  const email = await accountEmail(trx, userId);
  if (!email) throw new MfaStateError("MFA_EMAIL_REQUIRED");
  const secret = generateTotpSecret();
  await sql`
    UPDATE user_mfa SET pending_secret_sealed = ${sealSecret(key, userId, secret)}, pending_created_at = now(), updated_at = now()
    WHERE user_id = ${userId}
  `.execute(trx);
  const recentlySent = emailCodeOpen(row) && !!row.email_code_sent_at
    && Date.now() - new Date(row.email_code_sent_at).getTime() < MFA_EMAIL_CODE_RESEND_SECONDS * 1000;
  if (!recentlySent) {
    const code = newEmailCode();
    await sql`
      UPDATE user_mfa
      SET email_code_hash = ${hashEmailCode(userId, code)},
          email_code_expires_at = now() + make_interval(mins => ${MFA_EMAIL_CODE_TTL_MINUTES}),
          email_code_sent_at = now(), email_code_attempts = 0, updated_at = now()
      WHERE user_id = ${userId}
    `.execute(trx);
    if (!(await sendMfaMail(email, { kind: "email_code", code, minutes: MFA_EMAIL_CODE_TTL_MINUTES }))) throw new MfaEmailUnavailableError();
  }
  return { secret, otpauthUri: otpauthUri(secret, await accountLabel(trx, userId)), emailCodeSentTo: maskEmail(email) };
}

/** Confirms the pending secret with the email code and a first app code. Returns the recovery codes (shown once). */
async function finishEnrollment(trx: Trx, userId: string, code: string, emailCode: string, opts: { replace?: boolean } = {}): Promise<StepOutcome<string[]>> {
  const key = requireKey();
  const row = await lockedMfaRow(trx, userId);
  if (!row) return { ok: false, error: new MfaStateError("MFA_ENROLLMENT_NOT_STARTED") };
  // A pending secret on an account that already has an app is a replacement: it can only be
  // confirmed through the replacement route (password + recovery code + mailbox + new app).
  if (row.enabled_at && !opts.replace) return { ok: false, error: new MfaStateError("MFA_ALREADY_ENABLED") };
  if (!row.enabled_at && opts.replace) return { ok: false, error: new MfaStateError("MFA_NOT_ENABLED") };
  const wait = secondsLocked(row);
  if (wait > 0) return { ok: false, error: new MfaLockedError(wait) };
  if (!row.pending_secret_sealed || !row.pending_created_at
      || Date.now() - new Date(row.pending_created_at).getTime() > MFA_PENDING_ENROLL_TTL_MINUTES * 60 * 1000) {
    return { ok: false, error: new MfaStateError("MFA_ENROLLMENT_NOT_STARTED") };
  }
  // Proof of the mailbox first: without it the app code is not even looked at.
  if (!emailCodeOpen(row)) return { ok: false, error: new MfaStateError("MFA_EMAIL_CODE_EXPIRED") };
  if (!/^\d{8}$/.test(emailCode.trim()) || !sameHash(hashEmailCode(userId, emailCode), row.email_code_hash!)) {
    await sql`UPDATE user_mfa SET email_code_attempts = email_code_attempts + 1, updated_at = now() WHERE user_id = ${userId}`.execute(trx);
    await recordFailure(trx, row);
    return { ok: false, error: new MfaEmailCodeInvalidError() };
  }
  const secret = openSecret(key, userId, row.pending_secret_sealed);
  const step = verifyTotp(secret, code);
  if (step === null) {
    await recordFailure(trx, row);
    return { ok: false, error: new MfaCodeInvalidError() };
  }
  await sql`
    UPDATE user_mfa
    SET secret_sealed = pending_secret_sealed, enabled_at = now(),
        pending_secret_sealed = NULL, pending_created_at = NULL,
        last_used_step = ${String(step)}::bigint, failed_count = 0, lock_count = 0, locked_until = NULL,
        email_code_hash = NULL, email_code_expires_at = NULL, email_code_sent_at = NULL, email_code_attempts = 0,
        updated_at = now()
    WHERE user_id = ${userId}
  `.execute(trx);
  console.info(opts.replace ? "MFA app replaced for an account" : "MFA enabled for an account");
  return { ok: true, value: await issueRecoveryCodes(trx, userId) };
}

/** Forced enrollment during login (privileged account without a second factor). */
export async function startEnrollmentFromChallenge(rawToken: string): Promise<EnrollmentStart> {
  const challenge = await resolveChallenge(rawToken, "enroll");
  return withUserContext(challenge.user_id, async (trx) => {
    if (!(await userStillActive(trx, challenge.user_id))) throw new MfaChallengeInvalidError();
    return beginEnrollment(trx, challenge.user_id);
  });
}

export async function confirmEnrollmentFromChallenge(rawToken: string, code: string, emailCode: string, meta: SessionMeta = {}): Promise<LoginResult & { recoveryCodes: string[] }> {
  const challenge = await resolveChallenge(rawToken, "enroll");
  const recoveryCodes = await inUserTransaction(challenge.user_id, async (trx) => {
    if (!(await userStillActive(trx, challenge.user_id))) return { ok: false, error: new MfaChallengeInvalidError() };
    const claimed = await sql<{ id: string }>`
      UPDATE mfa_challenges SET attempts = attempts + 1
      WHERE id = ${challenge.id} AND consumed_at IS NULL AND attempts < ${MFA_CHALLENGE_MAX_ATTEMPTS} AND expires_at > now()
      RETURNING id
    `.execute(trx);
    if (claimed.rows.length !== 1) return { ok: false, error: new MfaChallengeInvalidError() };
    const result = await finishEnrollment(trx, challenge.user_id, code, emailCode);
    if (result.ok) await sql`UPDATE mfa_challenges SET consumed_at = now() WHERE id = ${challenge.id}`.execute(trx);
    return result;
  });
  await notifyMfaChange(challenge.user_id, "enabled");
  return { ...(await createSession(challenge.user_id, meta)), recoveryCodes };
}

/**
 * Lost phone, still has recovery codes (procedure in docs/security/mfa-b004-second-factor.md):
 * from the login challenge (so the password was already right), one recovery code starts
 * replacing the app. The current app keeps working until the new one is confirmed with the
 * emailed code and a first code from the new app. Confirming replaces every recovery code.
 * No database access and no support needed.
 */
export async function startReplacementFromChallenge(rawToken: string, recoveryCode: string): Promise<EnrollmentStart> {
  const challenge = await resolveChallenge(rawToken, "verify");
  return inUserTransaction(challenge.user_id, async (trx): Promise<StepOutcome<EnrollmentStart>> => {
    const row = await lockedMfaRow(trx, challenge.user_id);
    if (!row?.enabled_at || !(await userStillActive(trx, challenge.user_id))) return { ok: false, error: new MfaChallengeInvalidError() };
    const wait = secondsLocked(row);
    if (wait > 0) return { ok: false, error: new MfaLockedError(wait) };
    const claimed = await sql<{ id: string }>`
      UPDATE mfa_challenges SET attempts = attempts + 1
      WHERE id = ${challenge.id} AND consumed_at IS NULL AND attempts < ${MFA_CHALLENGE_MAX_ATTEMPTS} AND expires_at > now()
      RETURNING id
    `.execute(trx);
    if (claimed.rows.length !== 1) return { ok: false, error: new MfaChallengeInvalidError() };
    const step = await checkProof(trx, row, { recoveryCode });
    if (step === false) {
      await recordFailure(trx, row);
      return { ok: false, error: new MfaCodeInvalidError() };
    }
    await recordSuccess(trx, row.user_id, null);
    console.warn("MFA recovery code used to start replacing the app");
    // If the email cannot be sent this throws and everything above rolls back (the recovery code stays unused).
    return { ok: true, value: await beginEnrollment(trx, challenge.user_id, { replace: true }) };
  });
}

export async function confirmReplacementFromChallenge(rawToken: string, code: string, emailCode: string, meta: SessionMeta = {}): Promise<LoginResult & { recoveryCodes: string[] }> {
  const challenge = await resolveChallenge(rawToken, "verify");
  const recoveryCodes = await inUserTransaction(challenge.user_id, async (trx) => {
    if (!(await userStillActive(trx, challenge.user_id))) return { ok: false, error: new MfaChallengeInvalidError() };
    const claimed = await sql<{ id: string }>`
      UPDATE mfa_challenges SET attempts = attempts + 1
      WHERE id = ${challenge.id} AND consumed_at IS NULL AND attempts < ${MFA_CHALLENGE_MAX_ATTEMPTS} AND expires_at > now()
      RETURNING id
    `.execute(trx);
    if (claimed.rows.length !== 1) return { ok: false, error: new MfaChallengeInvalidError() };
    const result = await finishEnrollment(trx, challenge.user_id, code, emailCode, { replace: true });
    if (result.ok) {
      await sql`UPDATE mfa_challenges SET consumed_at = now() WHERE id = ${challenge.id}`.execute(trx);
      // Verification A v3 (O-16): the lost phone may still hold an open session. Every session of the
      // account opened before the change is revoked; only the session created below stays.
      await sql`UPDATE sessions SET revoked_at = now() WHERE user_id = ${challenge.user_id} AND revoked_at IS NULL`.execute(trx);
    }
    return result;
  });
  await notifyMfaChange(challenge.user_id, "replaced");
  return { ...(await createSession(challenge.user_id, meta)), recoveryCodes };
}

// ------------------------------------------------------------------------------ own account (/me/mfa)
export interface MfaStatus { enabled: boolean; required: boolean; recoveryCodesRemaining: number }

export async function mfaStatus(userId: string): Promise<MfaStatus> {
  return withUserContext(userId, async (trx) => {
    const r = await sql<{ enabled: boolean }>`SELECT enabled_at IS NOT NULL AS enabled FROM user_mfa WHERE user_id = ${userId}`.execute(trx);
    const left = await sql<{ n: number }>`SELECT count(*)::int AS n FROM mfa_recovery_codes WHERE user_id = ${userId} AND used_at IS NULL`.execute(trx);
    return { enabled: r.rows[0]?.enabled === true, required: await isRequired(trx, userId), recoveryCodesRemaining: left.rows[0]?.n ?? 0 };
  });
}

/** Voluntary enrollment from a session: asks for the password again, so a stolen session cannot bind its own app. */
export async function startEnrollmentForSelf(userId: string, password: string): Promise<EnrollmentStart> {
  requireKey();
  const outcome = await withUserContext(userId, async (trx): Promise<StepOutcome<EnrollmentStart>> => {
    const row = await ensureMfaRow(trx, userId);
    const wait = secondsLocked(row);
    if (wait > 0) return { ok: false, error: new MfaLockedError(wait) };
    const r = await sql<{ password_hash: string | null }>`SELECT password_hash FROM users WHERE id = ${userId}`.execute(trx);
    const stored = r.rows[0]?.password_hash;
    if (!stored || !(await verifyPassword(password, stored))) {
      await recordFailure(trx, row);
      return { ok: false, error: new MfaStateError("INVALID_CREDENTIALS") };
    }
    return { ok: true, value: await beginEnrollment(trx, userId) };
  });
  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}

export async function confirmEnrollmentForSelf(userId: string, code: string, emailCode: string): Promise<string[]> {
  const codes = await inUserTransaction(userId, (trx) => finishEnrollment(trx, userId, code, emailCode));
  await notifyMfaChange(userId, "enabled");
  return codes;
}

async function withEnabledProof<T>(userId: string, proof: Proof, then: (trx: Trx, row: MfaRow) => Promise<T>): Promise<T> {
  return inUserTransaction(userId, async (trx) => {
    const row = await lockedMfaRow(trx, userId);
    if (!row?.enabled_at) return { ok: false, error: new MfaStateError("MFA_NOT_ENABLED") };
    const wait = secondsLocked(row);
    if (wait > 0) return { ok: false, error: new MfaLockedError(wait) };
    const step = await checkProof(trx, row, proof);
    if (step === false) {
      await recordFailure(trx, row);
      return { ok: false, error: new MfaCodeInvalidError() };
    }
    await recordSuccess(trx, userId, step);
    return { ok: true, value: await then(trx, row) };
  });
}

/** New recovery codes (the old ones stop working). Needs a current code from the app. */
export async function regenerateRecoveryCodes(userId: string, code: string): Promise<string[]> {
  return withEnabledProof(userId, { code }, (trx) => issueRecoveryCodes(trx, userId));
}

/** Turns the second factor off. Not allowed while the account's role requires it. */
export async function disableForSelf(userId: string, code: string): Promise<void> {
  const required = await withUserContext(userId, (trx) => isRequired(trx, userId));
  if (required) throw new MfaStateError("MFA_REQUIRED_FOR_ROLE");
  await withEnabledProof(userId, { code }, async (trx) => {
    await sql`DELETE FROM mfa_recovery_codes WHERE user_id = ${userId}`.execute(trx);
    await sql`
      UPDATE user_mfa SET secret_sealed = NULL, enabled_at = NULL, pending_secret_sealed = NULL,
             pending_created_at = NULL, last_used_step = NULL, updated_at = now()
      WHERE user_id = ${userId}
    `.execute(trx);
    console.info("MFA disabled for an account");
  });
  await notifyMfaChange(userId, "disabled");
}

/** Test helper: a random 32-byte key in base64 (never used outside tests and the lab). */
export function generateMfaKeyForTests(): string {
  return randomBytes(32).toString("base64");
}
