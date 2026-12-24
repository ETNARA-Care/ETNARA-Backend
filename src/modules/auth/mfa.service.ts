import { createHash, randomBytes, randomInt } from "node:crypto";
import { deriveEmailCode, emailCodeIdempotencyKey as idempotencyKeyFor, hashEmailCode as keyedEmailCodeHash, isCurrentEmailCodeHash, sameEmailCodeHash } from "../../security/mfaEmailCode.js";
import { sql, type Transaction } from "kysely";
import { db, type Database } from "../../config/db.js";
import { env } from "../../config/env.js";
import { withUserContext } from "../../context/tenantContext.js";
import { verifyPassword } from "../../security/password.js";
import { generateSessionToken, hashToken } from "../../security/sessionToken.js";
import { openSecret, parseMfaKey, sealSecret } from "../../security/mfaSecretBox.js";
import { generateTotpSecret, otpauthUri, verifyTotp } from "../../security/totp.js";
import { createSession, type LoginResult, type SessionMeta } from "./session.js";
import { mfaMailerAvailable, sendMfaMail, type MfaMailOutcome } from "./mfaMailer.js";
import type { MfaAccountEmail } from "../email/email.service.js";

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
/** Login challenge to enter a code from the app. */
export const MFA_CHALLENGE_TTL_MINUTES = 5;
/**
 * 3B-1 (caducidades alineadas): a challenge that has to wait for the emailed code (forced enrollment,
 * or replacing the app after a valid recovery code) lasts as long as that code. Same 5 attempts.
 */
export const MFA_SETUP_CHALLENGE_TTL_MINUTES = 10;
export const MFA_CHALLENGE_MAX_ATTEMPTS = 5;
/** Never longer than the email code it waits for. */
export const MFA_PENDING_ENROLL_TTL_MINUTES = 10;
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
/** 3B-P (D-PK1): the authenticator-app factor is switched off in the server (MFA_TOTP_ENABLED=off). */
export class MfaTotpDisabledError extends Error {
  constructor() { super("MFA_TOTP_DISABLED"); }
}
export function totpEnabled(): boolean {
  return env.MFA_TOTP_ENABLED === "on";
}
export function assertTotpEnabled(): void {
  if (!totpEnabled()) throw new MfaTotpDisabledError();
}

export class MfaStateError extends Error {
  constructor(public readonly code: "MFA_ALREADY_ENABLED" | "MFA_NOT_ENABLED" | "MFA_ENROLLMENT_NOT_STARTED" | "MFA_REQUIRED_FOR_ROLE" | "INVALID_CREDENTIALS" | "MFA_EMAIL_REQUIRED" | "MFA_EMAIL_CODE_EXPIRED" | "MFA_ENROLLMENT_NOT_OPEN" | "MFA_KEY_PENDING_APPROVAL") {
    super(code);
    this.name = "MfaStateError";
  }
}

function requireKey(): Buffer {
  if (!mfaKey) throw new MfaNotConfiguredError();
  return mfaKey;
}

/** 3B-1: the second factor can be offered (key + a way to send the email code). */
export function mfaAvailable(): boolean {
  return !!mfaKey && mfaMailerAvailable();
}

/** 3B (IC-3): voluntary enrollment is open only to the ids in MFA_PILOT_USER_IDS (read on every call). */
export function pilotEnrollmentAllowed(userId: string): boolean {
  return env.MFA_PILOT_USER_IDS.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean).includes(userId.toLowerCase());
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
  /** email_code_expires_at in milliseconds since the epoch, as text: the nonce the email code is derived from. */
  email_code_nonce: string | null;
}

async function lockedMfaRow(trx: Trx, userId: string): Promise<MfaRow | null> {
  const r = await sql<MfaRow>`
    SELECT user_id, secret_sealed, enabled_at, pending_secret_sealed, pending_created_at,
           last_used_step, failed_count, lock_count, locked_until,
           email_code_hash, email_code_expires_at, email_code_sent_at, email_code_attempts,
           (date_part('epoch', email_code_expires_at) * 1000)::bigint::text AS email_code_nonce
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
  if (!totpEnabled()) throw new MfaTotpDisabledError();
  if (!row.secret_sealed) return false;
  const secret = openSecret(requireKey(), row.user_id, row.secret_sealed);
  const step = verifyTotp(secret, proof.code, { lastUsedStep: row.last_used_step === null ? null : Number(row.last_used_step) });
  return step === null ? false : step;
}

/** IC-1: is this recovery code valid and unused? Checks without spending it (row locked by the caller). */
async function recoveryCodeUnused(trx: Trx, userId: string, recoveryCode: string): Promise<boolean> {
  const r = await sql<{ id: string }>`
    SELECT id FROM mfa_recovery_codes
    WHERE user_id = ${userId} AND code_hash = ${hashRecoveryCode(recoveryCode)} AND used_at IS NULL
    FOR UPDATE
  `.execute(trx);
  return r.rows.length === 1;
}

async function accountEmail(trx: Trx, userId: string): Promise<string | null> {
  const r = await sql<{ email: string | null }>`SELECT email FROM users WHERE id = ${userId}`.execute(trx);
  return r.rows[0]?.email ?? null;
}

/**
 * 3B-1 (R-07): the email code is DERIVED from the account and the moment it expires. Only a keyed hash of it is
 * stored. Deriving it lets a re-send inside the 60 s window repeat exactly the same email body, which Resend's
 * Idempotency-Key requires to deduplicate.
 *
 * 3B1-HKDF: subkeys through HKDF and a keyed stored hash (src/security/mfaEmailCode.ts). A pending code stored by
 * the previous version counts as expired; MFA is off in production with 0 rows (P1), so nothing in use is lost.
 */
function derivedEmailCode(userId: string, nonce: string): string {
  return deriveEmailCode(requireKey(), userId, nonce);
}
function emailCodeIdempotencyKey(userId: string, nonce: string): string {
  return idempotencyKeyFor(requireKey(), userId, nonce);
}
function hashEmailCode(userId: string, code: string): string {
  return keyedEmailCodeHash(requireKey(), userId, code);
}
const sameHash = sameEmailCodeHash;
const currentFormat = isCurrentEmailCodeHash;
/** "ad***@example.com": enough for the person to recognise the mailbox, not to read it out. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1) return "***";
  return `${email.slice(0, Math.min(2, at))}***${email.slice(at)}`;
}
function emailCodeOpen(row: MfaRow): boolean {
  return currentFormat(row.email_code_hash) && !!row.email_code_expires_at
    && new Date(row.email_code_expires_at).getTime() > Date.now()
    && row.email_code_attempts < MFA_EMAIL_CODE_MAX_ATTEMPTS;
}

/** Never throws: an exception from the transport counts as "it may have been sent". */
async function safeSend(to: string, mail: MfaAccountEmail, idempotencyKey: string): Promise<MfaMailOutcome> {
  try {
    return await sendMfaMail(to, mail, { idempotencyKey });
  } catch {
    return "ambiguous";
  }
}

/**
 * Best-effort notice after a committed change; never fails the request and never logs the address.
 * 3B-1: time limit and Idempotency-Key; one retry with the same key if the answer was ambiguous.
 */
type MfaNotice = "enabled" | "replaced" | "disabled" | "passkey_added" | "passkey_added_pending" | "passkey_removed";
async function notifyMfaChange(userId: string, kind: MfaNotice): Promise<void> {
  try {
    const email = await withUserContext(userId, (trx) => accountEmail(trx, userId));
    if (!email) return;
    const key = `mfa-notice/${createHash("sha256").update(`etnara-mfa-notice:${userId}:${kind}:${Date.now()}:${randomBytes(8).toString("hex")}`).digest("hex").slice(0, 40)}`;
    const body: MfaAccountEmail = kind === "passkey_added" || kind === "passkey_added_pending" ? { kind: "passkey_added", pending: kind === "passkey_added_pending" } : { kind };
    if ((await safeSend(email, body, key)) === "ambiguous") await safeSend(email, body, key);
  } catch {
    console.warn("MFA change notice failed", { kind });
  }
}

async function accountLabel(trx: Trx, userId: string): Promise<string> {
  const r = await sql<{ email: string | null; phone: string | null }>`SELECT email, phone FROM users WHERE id = ${userId}`.execute(trx);
  return r.rows[0]?.email ?? r.rows[0]?.phone ?? "ETNARA";
}

// ------------------------------------------------------------------------------ login step
export type SecondFactorStep =
  | { kind: "none"; demoExempt: boolean }
  | { kind: "challenge"; purpose: "verify" | "enroll"; token: string; expiresAt: Date };

/** 3B-P: what the database says about the account (privileged, keys, demo-only, demo exemption). */
export interface MfaPolicy { privileged: boolean; has_active_key: boolean; has_pending_key: boolean; demo_only: boolean; demo_exempt_ok: boolean }
export async function mfaPolicy(trx: Trx, userId: string): Promise<MfaPolicy> {
  const r = await sql<MfaPolicy>`SELECT * FROM app_mfa_session_policy(${userId}::uuid)`.execute(trx);
  return r.rows[0] ?? { privileged: false, has_active_key: false, has_pending_key: false, demo_only: false, demo_exempt_ok: false };
}

/** The account has a usable second factor: an active passkey, or (only while TOTP is on) an authenticator app. */
async function hasSecondFactor(trx: Trx, userId: string, policy: MfaPolicy): Promise<boolean> {
  if (policy.has_active_key) return true;
  if (!totpEnabled()) return false;
  const r = await sql<{ enabled: boolean }>`SELECT enabled_at IS NOT NULL AS enabled FROM user_mfa WHERE user_id = ${userId}`.execute(trx);
  return r.rows[0]?.enabled === true;
}

/** Called by login() after a correct password for an active account. Never issues a session. */
export async function secondFactorAfterPassword(userId: string): Promise<SecondFactorStep> {
  return withUserContext(userId, async (trx) => {
    const policy = await mfaPolicy(trx, userId);
    let purpose: "verify" | "enroll";
    if (await hasSecondFactor(trx, userId, policy)) purpose = "verify";
    else if (env.MFA_ENFORCEMENT === "on" && policy.privileged) {
      // A12: an AUTHORIZED demo account (exemption granted by an approver, every membership in a demo
      // organization, not a platform administrator) enters with the password only; its session is marked.
      if (policy.demo_exempt_ok) return { kind: "none", demoExempt: true } as const;
      // 3B-P (F2): the first key of a privileged account waits for an independent approver; until then there is
      // no second factor and no session. Registering another key is not offered (it would replace the request).
      if (policy.has_pending_key) throw new MfaStateError("MFA_KEY_PENDING_APPROVAL");
      // Email codes are derived from MFA_ENCRYPTION_KEY; the first key is a passkey unless TOTP is on.
      requireKey();
      if (!totpEnabled() && !(env.WEBAUTHN_RP_ID && env.WEBAUTHN_ORIGIN)) throw new MfaNotConfiguredError();
      purpose = "enroll";
    } else return { kind: "none", demoExempt: false } as const;

    // One open challenge per account: a new password login retires the previous ones.
    await sql`UPDATE mfa_challenges SET consumed_at = now() WHERE user_id = ${userId} AND consumed_at IS NULL`.execute(trx);
    const { rawToken, tokenHash } = generateSessionToken();
    const expiresAt = new Date(Date.now() + (purpose === "enroll" ? MFA_SETUP_CHALLENGE_TTL_MINUTES : MFA_CHALLENGE_TTL_MINUTES) * 60 * 1000);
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
    const row = await ensureMfaRow(trx, challenge.user_id);
    const policy = await mfaPolicy(trx, challenge.user_id);
    if (!(await hasSecondFactor(trx, challenge.user_id, policy)) || !(await userStillActive(trx, challenge.user_id))) return { ok: false, error: new MfaChallengeInvalidError() };
    const wait = secondsLocked(row);
    if (wait > 0) return { ok: false, error: new MfaLockedError(wait) };
    if ("code" in proof && !totpEnabled()) return { ok: false, error: new MfaTotpDisabledError() };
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
  return { ...(await createSession(challenge.user_id, meta, { mfaVerified: "code" in proof ? "totp" : "recovery_code" })), recoveryCodesRemaining: remaining };
}

export interface EnrollmentStart {
  secret: string;
  otpauthUri: string;
  emailCodeSentTo: string;
  /** 3B-1: "unconfirmed" when the provider's answer was ambiguous (the screen says: if it does not arrive in a minute, ask again). */
  emailDelivery: "sent" | "unconfirmed";
}

/** The email code to send AFTER the transaction commits (3B-1, R-07). */
interface PendingEmailCode {
  userId: string;
  to: string;
  code: string;
  codeHash: string;
  idempotencyKey: string;
  /** A new code reserved by this request (false: re-send of the code already reserved in the last 60 s). */
  fresh: boolean;
  /**
   * 3B1-CONC: the row's updated_at written by THIS reservation (text, exact). Only set for a fresh code. A re-send
   * of the same code by another request moves updated_at, so this request can no longer release a code that the
   * other request may already have delivered.
   */
  reservedAt?: string;
}

interface ReservedEnrollment { start: Omit<EnrollmentStart, "emailDelivery">; mail: PendingEmailCode }

/**
 * Starts adding an authenticator app, INSIDE the caller's transaction, without sending anything
 * (3B-1, R-07: no row stays locked while the email provider answers).
 * - Stores a new secret as PENDING (encrypted). A new secret on every start: reusing a pending one could
 *   hand a secret started by someone else (who knew the password) to the owner.
 * - Email code: if one was reserved less than 60 s ago and is still open, the SAME code is sent again with
 *   the same Idempotency-Key (Resend does not send it twice); otherwise a new code is reserved
 *   (email_code_sent_at = now()). Only its hash is stored.
 */
async function reserveEnrollment(trx: Trx, userId: string, opts: { replace?: boolean } = {}): Promise<ReservedEnrollment> {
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
  const start = { secret, otpauthUri: otpauthUri(secret, await accountLabel(trx, userId)), emailCodeSentTo: maskEmail(email) };
  return { start, mail: await reserveEmailCode(trx, userId, row, email) };
}

/**
 * Reserves (or re-sends within 60 s) the email code that proves the mailbox, inside the caller's transaction
 * (R-07: sent after the commit by deliverEmailCode). Shared by TOTP enrollment and the first passkey (3B-P).
 */
async function reserveEmailCode(trx: Trx, userId: string, row: MfaRow, email: string): Promise<PendingEmailCode> {
  const reservedRecently = emailCodeOpen(row) && !!row.email_code_sent_at && !!row.email_code_nonce
    && Date.now() - new Date(row.email_code_sent_at).getTime() < MFA_EMAIL_CODE_RESEND_SECONDS * 1000;
  if (reservedRecently) {
    const code = derivedEmailCode(userId, row.email_code_nonce!);
    if (sameHash(hashEmailCode(userId, code), row.email_code_hash!)) {
      // 3B1-CONC: this request is about to hand out the same code. Mark the row (still under FOR UPDATE) so that a
      // concurrent first request whose own send is rejected does not release it afterwards (see releaseEmailReservation).
      await sql`UPDATE user_mfa SET updated_at = clock_timestamp() WHERE user_id = ${userId}`.execute(trx);
      return { userId, to: email, code, codeHash: row.email_code_hash!, idempotencyKey: emailCodeIdempotencyKey(userId, row.email_code_nonce!), fresh: false };
    }
  }
  const expires = await sql<{ nonce: string }>`
    SELECT (date_part('epoch', date_trunc('milliseconds', now() + make_interval(mins => ${MFA_EMAIL_CODE_TTL_MINUTES}))) * 1000)::bigint::text AS nonce
  `.execute(trx);
  const nonce = expires.rows[0].nonce;
  const code = derivedEmailCode(userId, nonce);
  const codeHash = hashEmailCode(userId, code);
  const reserved = await sql<{ reserved_at: string }>`
    UPDATE user_mfa
    SET email_code_hash = ${codeHash},
        email_code_expires_at = to_timestamp(${nonce}::numeric / 1000),
        email_code_sent_at = now(), email_code_attempts = 0, updated_at = clock_timestamp()
    WHERE user_id = ${userId}
    RETURNING updated_at::text AS reserved_at
  `.execute(trx);
  return { userId, to: email, code, codeHash, idempotencyKey: emailCodeIdempotencyKey(userId, nonce), fresh: true, reservedAt: reserved.rows[0].reserved_at };
}

/**
 * Frees a reservation whose email was definitely NOT sent. Only if it is still this request's code (M29) AND nobody
 * touched the row since this request reserved it (3B1-CONC, DUET question 1): a concurrent re-send of the same code,
 * a failed attempt or a confirmation all move updated_at. Outcomes:
 *  - "released": freed, as before;
 *  - "replaced": another request already reserved a newer code; nothing is touched (M29, as before);
 *  - "shared": the SAME code was handed out or used by another request since; it is kept, because it may have
 *    reached the mailbox through that request. It still expires on its own (10 min) and keeps its attempt count.
 */
type ReleaseOutcome = "released" | "replaced" | "shared";
async function releaseEmailReservation(userId: string, codeHash: string, reservedAt: string | undefined): Promise<ReleaseOutcome> {
  return withUserContext(userId, async (trx) => {
    if (reservedAt) {
      const r = await sql`
        UPDATE user_mfa SET email_code_hash = NULL, email_code_expires_at = NULL, email_code_sent_at = NULL, updated_at = clock_timestamp()
        WHERE user_id = ${userId} AND email_code_hash = ${codeHash} AND updated_at = ${reservedAt}::timestamptz
      `.execute(trx);
      if (Number(r.numAffectedRows ?? 0) === 1) return "released";
    }
    const now = await sql<{ same: boolean }>`SELECT email_code_hash IS NOT DISTINCT FROM ${codeHash} AS same FROM user_mfa WHERE user_id = ${userId}`.execute(trx);
    return now.rows[0]?.same ? "shared" : "replaced";
  });
}

/**
 * Sends the reserved email code AFTER the commit (3B-1, R-07):
 * - accepted → "sent";
 * - definitely rejected (not configured, 4xx, 429) on a NEW code → reservation released, 503 MFA_EMAIL_UNAVAILABLE
 *   (an immediate retry is allowed); on a re-send of a code already reserved → "unconfirmed" (the first email
 *   may have arrived, so that code is kept);
 * - ambiguous (5xx, timeout, cut connection, 409 concurrent) → ONE immediate retry with the same key and body;
 *   then "sent" or "unconfirmed", never released;
 * - 409 invalid_idempotent_request → not retried, logged as IDEMPOTENCY_MISMATCH by the transport, "unconfirmed".
 */
async function deliverEmailCode(mail: PendingEmailCode, method: "app" | "passkey" = "app"): Promise<"sent" | "unconfirmed"> {
  const body: MfaAccountEmail = { kind: "email_code", code: mail.code, minutes: MFA_EMAIL_CODE_TTL_MINUTES, ...(method === "passkey" ? { method } : {}) };
  const first = await safeSend(mail.to, body, mail.idempotencyKey);
  if (first === "sent") return "sent";
  if (first === "rejected") {
    if (!mail.fresh) return "unconfirmed";
    // 3B1-CONC: if another request already handed out this same code, it is kept and this request reports
    // "unconfirmed" (the email may have arrived through the other request) instead of 503. A code already replaced
    // by a newer one, or released, answers 503 as before (M24, M29).
    if ((await releaseEmailReservation(mail.userId, mail.codeHash, mail.reservedAt)) === "shared") return "unconfirmed";
    throw new MfaEmailUnavailableError();
  }
  if (first === "mismatch") return "unconfirmed";
  const second = await safeSend(mail.to, body, mail.idempotencyKey);
  return second === "sent" ? "sent" : "unconfirmed";
}

async function completeStart(reserved: ReservedEnrollment): Promise<EnrollmentStart> {
  return { ...reserved.start, emailDelivery: await deliverEmailCode(reserved.mail) };
}

/** Confirms the pending secret with the email code and a first app code. Returns the recovery codes (shown once). */
/** Proof of the mailbox (shared by TOTP enrollment and the first passkey). Counts failures toward the lock. */
async function checkEmailCode(trx: Trx, userId: string, row: MfaRow, emailCode: string): Promise<Error | null> {
  if (!emailCodeOpen(row)) return new MfaStateError("MFA_EMAIL_CODE_EXPIRED");
  if (!/^\d{8}$/.test(emailCode.trim()) || !sameHash(hashEmailCode(userId, emailCode), row.email_code_hash!)) {
    await sql`UPDATE user_mfa SET email_code_attempts = email_code_attempts + 1, updated_at = now() WHERE user_id = ${userId}`.execute(trx);
    await recordFailure(trx, row);
    return new MfaEmailCodeInvalidError();
  }
  await sql`UPDATE user_mfa SET email_code_hash = NULL, email_code_expires_at = NULL, email_code_sent_at = NULL, email_code_attempts = 0, updated_at = now() WHERE user_id = ${userId}`.execute(trx);
  return null;
}

async function finishEnrollment(trx: Trx, userId: string, code: string, emailCode: string, opts: { replace?: boolean; consumeRecoveryCode?: string } = {}): Promise<StepOutcome<string[]>> {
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
  if (opts.consumeRecoveryCode !== undefined) {
    // IC-1: the recovery code that authorised the replacement is spent HERE, in the same transaction that
    // changes the app. Throwing rolls everything back (the code stays unused).
    const used = await sql<{ id: string }>`
      UPDATE mfa_recovery_codes SET used_at = now()
      WHERE user_id = ${userId} AND code_hash = ${hashRecoveryCode(opts.consumeRecoveryCode)} AND used_at IS NULL
      RETURNING id
    `.execute(trx);
    if (used.rows.length !== 1) throw new MfaCodeInvalidError();
  }
  console.info(opts.replace ? "MFA app replaced for an account" : "MFA enabled for an account");
  return { ok: true, value: await issueRecoveryCodes(trx, userId) };
}

/** Forced enrollment during login (privileged account without a second factor). */
export async function startEnrollmentFromChallenge(rawToken: string): Promise<EnrollmentStart> {
  assertTotpEnabled();
  const challenge = await resolveChallenge(rawToken, "enroll");
  const reserved = await withUserContext(challenge.user_id, async (trx) => {
    if (!(await userStillActive(trx, challenge.user_id))) throw new MfaChallengeInvalidError();
    return reserveEnrollment(trx, challenge.user_id);
  });
  return completeStart(reserved);
}

export async function confirmEnrollmentFromChallenge(rawToken: string, code: string, emailCode: string, meta: SessionMeta = {}): Promise<LoginResult & { recoveryCodes: string[] }> {
  assertTotpEnabled();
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
  return { ...(await createSession(challenge.user_id, meta, { mfaVerified: "totp" })), recoveryCodes };
}

/**
 * Lost phone, still has recovery codes (procedure in docs/security/mfa-b004-second-factor.md):
 * from the login challenge (so the password was already right), one recovery code starts
 * replacing the app. The current app keeps working until the new one is confirmed with the
 * emailed code and a first code from the new app. Confirming replaces every recovery code.
 * No database access and no support needed.
 */
export async function startReplacementFromChallenge(rawToken: string, recoveryCode: string): Promise<EnrollmentStart> {
  assertTotpEnabled();
  const challenge = await resolveChallenge(rawToken, "verify");
  const reserved = await inUserTransaction(challenge.user_id, async (trx): Promise<StepOutcome<ReservedEnrollment>> => {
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
    // IC-1: the recovery code is only CHECKED here (wrong ones count toward the lock); it is spent at confirm,
    // so a failed or lost email never costs a recovery code.
    if (!(await recoveryCodeUnused(trx, row.user_id, recoveryCode))) {
      await recordFailure(trx, row);
      return { ok: false, error: new MfaCodeInvalidError() };
    }
    await recordSuccess(trx, row.user_id, null);
    // Caducidades alineadas: from here the challenge waits for the emailed code, so it lasts as long as that
    // code, counted from when it was created (5 attempts, never extended further).
    await sql`
      UPDATE mfa_challenges SET expires_at = GREATEST(expires_at, created_at + make_interval(mins => ${MFA_SETUP_CHALLENGE_TTL_MINUTES}))
      WHERE id = ${challenge.id}
    `.execute(trx);
    console.warn("MFA recovery code checked to start replacing the app");
    return { ok: true, value: await reserveEnrollment(trx, challenge.user_id, { replace: true }) };
  });
  return completeStart(reserved);
}

export async function confirmReplacementFromChallenge(rawToken: string, code: string, emailCode: string, recoveryCode: string, meta: SessionMeta = {}): Promise<LoginResult & { recoveryCodes: string[] }> {
  assertTotpEnabled();
  const challenge = await resolveChallenge(rawToken, "verify");
  const recoveryCodes = await inUserTransaction(challenge.user_id, async (trx) => {
    if (!(await userStillActive(trx, challenge.user_id))) return { ok: false, error: new MfaChallengeInvalidError() };
    const claimed = await sql<{ id: string }>`
      UPDATE mfa_challenges SET attempts = attempts + 1
      WHERE id = ${challenge.id} AND consumed_at IS NULL AND attempts < ${MFA_CHALLENGE_MAX_ATTEMPTS} AND expires_at > now()
      RETURNING id
    `.execute(trx);
    if (claimed.rows.length !== 1) return { ok: false, error: new MfaChallengeInvalidError() };
    // IC-1: the same recovery code that started the replacement must still be unused. The account row is
    // locked first, so two confirmations with the same code are serialised: exactly one can win (M40).
    const row = await lockedMfaRow(trx, challenge.user_id);
    if (!row?.enabled_at) return { ok: false, error: new MfaChallengeInvalidError() };
    const wait = secondsLocked(row);
    if (wait > 0) return { ok: false, error: new MfaLockedError(wait) };
    if (!(await recoveryCodeUnused(trx, row.user_id, recoveryCode))) {
      await recordFailure(trx, row);
      return { ok: false, error: new MfaCodeInvalidError() };
    }
    const result = await finishEnrollment(trx, challenge.user_id, code, emailCode, { replace: true, consumeRecoveryCode: recoveryCode });
    if (result.ok) {
      await sql`UPDATE mfa_challenges SET consumed_at = now() WHERE id = ${challenge.id}`.execute(trx);
      // Verification A v3 (O-16): the lost phone may still hold an open session. Every session of the
      // account opened before the change is revoked; only the session created below stays.
      await sql`UPDATE sessions SET revoked_at = now() WHERE user_id = ${challenge.user_id} AND revoked_at IS NULL`.execute(trx);
    }
    return result;
  });
  await notifyMfaChange(challenge.user_id, "replaced");
  return { ...(await createSession(challenge.user_id, meta, { mfaVerified: "totp" })), recoveryCodes };
}

// ------------------------------------------------------------------------------ own account (/me/mfa)
export interface MfaStatus {
  enabled: boolean;
  required: boolean;
  recoveryCodesRemaining: number;
  /** 3B-1: the second factor can be turned on here (key and email transport configured). */
  available: boolean;
  /** 3B (IC-3): this account may start a voluntary enrollment now. */
  enrollmentOpen: boolean;
  /** 3B-P: passkeys of the account (active and waiting for approval) and whether TOTP is switched on. */
  passkeys: { active: number; pendingApproval: boolean };
  totpEnabled: boolean;
}

export async function mfaStatus(userId: string): Promise<MfaStatus> {
  return withUserContext(userId, async (trx) => {
    const r = await sql<{ enabled: boolean }>`SELECT enabled_at IS NOT NULL AS enabled FROM user_mfa WHERE user_id = ${userId}`.execute(trx);
    const left = await sql<{ n: number }>`SELECT count(*)::int AS n FROM mfa_recovery_codes WHERE user_id = ${userId} AND used_at IS NULL`.execute(trx);
    const policy = await mfaPolicy(trx, userId);
    const keys = await sql<{ n: number }>`SELECT count(*)::int AS n FROM webauthn_credentials WHERE user_id = ${userId} AND status = 'active'`.execute(trx);
    const enabled = (totpEnabled() && r.rows[0]?.enabled === true) || policy.has_active_key;
    const available = mfaAvailable();
    return {
      enabled, required: await isRequired(trx, userId), recoveryCodesRemaining: left.rows[0]?.n ?? 0,
      available, enrollmentOpen: available && !enabled && pilotEnrollmentAllowed(userId),
      passkeys: { active: keys.rows[0]?.n ?? 0, pendingApproval: policy.has_pending_key }, totpEnabled: totpEnabled(),
    };
  });
}

/** Voluntary enrollment from a session: asks for the password again, so a stolen session cannot bind its own app. */
export async function startEnrollmentForSelf(userId: string, password: string): Promise<EnrollmentStart> {
  assertTotpEnabled();
  requireKey();
  if (!pilotEnrollmentAllowed(userId)) throw new MfaStateError("MFA_ENROLLMENT_NOT_OPEN");
  const outcome = await withUserContext(userId, async (trx): Promise<StepOutcome<ReservedEnrollment>> => {
    const row = await ensureMfaRow(trx, userId);
    const wait = secondsLocked(row);
    if (wait > 0) return { ok: false, error: new MfaLockedError(wait) };
    const r = await sql<{ password_hash: string | null }>`SELECT password_hash FROM users WHERE id = ${userId}`.execute(trx);
    const stored = r.rows[0]?.password_hash;
    if (!stored || !(await verifyPassword(password, stored))) {
      await recordFailure(trx, row);
      return { ok: false, error: new MfaStateError("INVALID_CREDENTIALS") };
    }
    return { ok: true, value: await reserveEnrollment(trx, userId) };
  });
  if (!outcome.ok) throw outcome.error;
  return completeStart(outcome.value);
}

export async function confirmEnrollmentForSelf(userId: string, code: string, emailCode: string): Promise<string[]> {
  assertTotpEnabled();
  if (!pilotEnrollmentAllowed(userId)) throw new MfaStateError("MFA_ENROLLMENT_NOT_OPEN");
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
  assertTotpEnabled();
  return withEnabledProof(userId, { code }, (trx) => issueRecoveryCodes(trx, userId));
}

/** Turns the second factor off. Not allowed while the account's role requires it. */
export async function disableForSelf(userId: string, code: string): Promise<void> {
  assertTotpEnabled();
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

/**
 * 3B-P: building blocks the passkey service reuses (challenge, lock, recovery codes, mailbox proof, notices).
 * Not an HTTP surface; only passkey.service.ts imports it.
 */
export const mfaInternals = {
  lockedMfaRow, ensureMfaRow, secondsLocked, recordFailure, recordSuccess, resolveChallenge, userStillActive,
  inUserTransaction, issueRecoveryCodes, hashRecoveryCode, accountEmail, maskEmail, reserveEmailCode, checkEmailCode,
  deliverEmailCode, requireKey, notifyMfaChange,
};
