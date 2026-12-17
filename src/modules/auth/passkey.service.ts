import { randomBytes } from "node:crypto";
import { sql } from "kysely";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { decodeClientDataJSON } from "@simplewebauthn/server/helpers";
import { env } from "../../config/env.js";
import { withUserContext } from "../../context/tenantContext.js";
import { verifyPassword } from "../../security/password.js";
import { createSession, type LoginResult, type MfaMethod, type SessionMeta } from "./session.js";
import {
  MFA_CHALLENGE_TTL_MINUTES,
  MFA_SETUP_CHALLENGE_TTL_MINUTES,
  MFA_CHALLENGE_MAX_ATTEMPTS,
  MfaChallengeInvalidError,
  MfaCodeInvalidError,
  MfaLockedError,
  MfaStateError,
  mfaInternals as m,
  mfaPolicy,
  pilotEnrollmentAllowed,
} from "./mfa.service.js";

/**
 * 3B-P · passkeys (WebAuthn/FIDO2) as the second factor, unlocked with Face ID, Touch ID, a fingerprint or the
 * device PIN. Nobody installs an app (F10).
 *
 * - RP ID and the ONLY accepted origin come from WEBAUTHN_RP_ID / WEBAUTHN_ORIGIN (D-PK2); unset → 503.
 * - User verification is required at registration and at every use (condition 3, PK07).
 * - Challenges live in PostgreSQL, bound to the account, a purpose and the login challenge or the session that
 *   asked for them; single use (consumed by one conditional UPDATE: of two simultaneous answers one wins), 5 min
 *   (use) / 10 min (registration); a new one retires the previous one of the same purpose (condition 4).
 * - The state of a key (pending approval, active, revoked…) is decided by the database functions of 217, never by
 *   this code (AP06): a privileged account's FIRST key waits for an independent approver (F2/A1).
 * - Counter (A9): the library rejects any counter that does not go up, before checking the signature. A key is
 *   revoked as a suspected copy ONLY if a second check by the library (stored counter taken as 0: it skips the
 *   counter comparison only, never the cryptography) proves the signature valid, and only if it is device-bound.
 *   That answer never opens a session.
 * - Failures count toward the per-account lock in PostgreSQL (user_mfa), like codes.
 */
export const STEP_UP_WINDOW_MINUTES = 10;
const RP_NAME = "ETNARA Care";

export class PasskeyNotConfiguredError extends Error { constructor() { super("MFA_PASSKEYS_NOT_CONFIGURED"); } }
export class MfaStepUpRequiredError extends Error { constructor() { super("MFA_STEP_UP_REQUIRED"); } }
/** The WebAuthn challenge is unknown, used, expired, or bound to another account, purpose or request (PK08–PK11). */
export class WebauthnChallengeInvalidError extends Error { constructor() { super("WEBAUTHN_CHALLENGE_INVALID"); } }
/** A rule enforced by the database (raised from a 217 function): its code is the message. */
export class MfaRuleError extends Error {}

type Trx = Parameters<Parameters<typeof withUserContext>[1]>[0];
type StepOutcome<T> = { ok: true; value: T } | { ok: false; error: Error };

function config(): { rpID: string; origin: string } {
  if (!env.WEBAUTHN_RP_ID || !env.WEBAUTHN_ORIGIN) throw new PasskeyNotConfiguredError();
  return { rpID: env.WEBAUTHN_RP_ID, origin: env.WEBAUTHN_ORIGIN };
}
export function passkeysConfigured(): boolean {
  return !!env.WEBAUTHN_RP_ID && !!env.WEBAUTHN_ORIGIN;
}

/** Turns a RAISE from a 217 function into MfaRuleError(code); anything else is rethrown untouched. */
async function rule<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const msg = (error as { message?: unknown } | null)?.message;
    if (typeof msg === "string" && /^(MFA|ORG)_[A-Z_]+$/.test(msg)) throw new MfaRuleError(msg);
    throw error;
  }
}

export function requireRecentStepUp(mfaVerifiedAt: Date | null | undefined): void {
  if (!mfaVerifiedAt || Date.now() - mfaVerifiedAt.getTime() > STEP_UP_WINDOW_MINUTES * 60 * 1000) throw new MfaStepUpRequiredError();
}

/** What the session proved and when (sessions.mfa_verified_at / mfa_verified_method). */
export interface StepUpProof { at: Date | null | undefined; method: MfaMethod | null | undefined }

/**
 * Hallazgo B (GPT, 17-dic): approver operations (list and decide key approvals, demo exemptions, demo→real) need the
 * approver's second factor in THIS session: a passkey verification in the last 10 minutes. A recovery code or a TOTP
 * code is not enough. For a privileged account (every approver is one) a passkey verification is only possible with
 * an anchored key (authKeysOf), and the database checks again that the approver holds an anchored active key.
 */
export function requireApproverStepUp(proof: StepUpProof): void {
  requireRecentStepUp(proof.at);
  if (proof.method !== "passkey") throw new MfaStepUpRequiredError();
}

// ------------------------------------------------------------------------------------------------ challenges
type Purpose = "register" | "authenticate" | "stepup" | "bootstrap";
interface Binding { mfaChallengeId?: string; sessionId?: string }

async function storeChallenge(trx: Trx, userId: string, purpose: Purpose, challenge: string, bind: Binding, ttlMinutes: number): Promise<void> {
  await sql`UPDATE webauthn_challenges SET consumed_at = now() WHERE user_id = ${userId} AND purpose = ${purpose} AND consumed_at IS NULL`.execute(trx);
  await sql`
    INSERT INTO webauthn_challenges (user_id, purpose, challenge, mfa_challenge_id, session_id, expires_at)
    VALUES (${userId}, ${purpose}, ${challenge}, ${bind.mfaChallengeId ?? null}, ${bind.sessionId ?? null}, now() + make_interval(mins => ${ttlMinutes}))
  `.execute(trx);
}

/** The challenge the browser signed, if it is open, unexpired and bound to this account, purpose and request. */
async function consumeChallenge(trx: Trx, userId: string, purpose: Purpose, clientDataJSON: string, bind: Binding): Promise<string | null> {
  let challenge: string;
  try {
    challenge = decodeClientDataJSON(clientDataJSON).challenge;
  } catch {
    return null;
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(challenge)) return null;
  const r = await sql<{ id: string }>`
    UPDATE webauthn_challenges SET consumed_at = now()
    WHERE user_id = ${userId} AND purpose = ${purpose} AND challenge = ${challenge}
      AND consumed_at IS NULL AND expires_at > now()
      AND ${bind.mfaChallengeId ? sql`mfa_challenge_id = ${bind.mfaChallengeId}` : sql`session_id = ${bind.sessionId ?? null}`}
    RETURNING id
  `.execute(trx);
  return r.rows.length === 1 ? challenge : null;
}

/** 32 random bytes; the library returns them as the 43-character base64url string the browser signs and we store. */
function newChallenge(): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(32));
  bytes.set(randomBytes(32));
  return bytes;
}

// ------------------------------------------------------------------------------------------------ keys
interface CredRow {
  id: string; credential_id: string; public_key: Buffer; sign_count: string; transports: string[];
  backup_eligible: boolean; status: string;
}

async function keysOf(trx: Trx, userId: string, statuses: string[]): Promise<CredRow[]> {
  const r = await sql<CredRow>`
    SELECT id, credential_id, public_key, sign_count::text AS sign_count, transports, backup_eligible, status
    FROM webauthn_credentials WHERE user_id = ${userId} AND status = ANY(${statuses}::text[])
  `.execute(trx);
  return r.rows;
}

/**
 * Corrección B-R1b (auditoría B): keys that may prove the second factor (login step and step-up). For a privileged
 * account only an anchored key counts, the same rule as app_mfa_session_policy, even if a promotion did not fire the
 * trigger that revokes the others.
 */
async function authKeysOf(trx: Trx, userId: string): Promise<CredRow[]> {
  const r = await sql<CredRow>`
    SELECT c.id, c.credential_id, c.public_key, c.sign_count::text AS sign_count, c.transports, c.backup_eligible, c.status
    FROM webauthn_credentials c
    WHERE c.user_id = ${userId} AND c.status = 'active'
      AND (c.anchored OR NOT (SELECT p.privileged FROM app_mfa_session_policy(${userId}::uuid) p))
  `.execute(trx);
  return r.rows;
}

function descriptors(keys: CredRow[]) {
  return keys.map((k) => ({ id: k.credential_id, transports: k.transports as never }));
}

async function authOptions(trx: Trx, userId: string, keys: CredRow[], purpose: Purpose, bind: Binding, ttl: number): Promise<PublicKeyCredentialRequestOptionsJSON> {
  const { rpID } = config();
  const options = await generateAuthenticationOptions({ rpID, allowCredentials: descriptors(keys), userVerification: "required", challenge: newChallenge(), timeout: ttl * 60 * 1000 });
  await storeChallenge(trx, userId, purpose, options.challenge, bind, ttl);
  return options;
}

/**
 * Checks an assertion against one of the account's keys with the given statuses. Returns the key id when the
 * signature, origin, RP ID, challenge, user verification and counter are all right; false otherwise.
 */
type Checked<T> = { ok: true; value: T } | { ok: false; error: Error };
const badProof = (): Checked<never> => ({ ok: false, error: new MfaCodeInvalidError() });
const badChallenge = (): Checked<never> => ({ ok: false, error: new WebauthnChallengeInvalidError() });

/** PK12: an origin or RP ID mismatch is logged by kind only, never with the values. */
function logMismatch(error: unknown): void {
  const msg = String((error as Error)?.message ?? "");
  if (/origin/i.test(msg)) console.warn("WEBAUTHN_ORIGIN_MISMATCH");
  else if (/RP ?ID/i.test(msg)) console.warn("WEBAUTHN_RPID_MISMATCH");
}

async function verifyAssertion(trx: Trx, userId: string, response: AuthenticationResponseJSON, purpose: Purpose, bind: Binding, statuses: string[]): Promise<Checked<string>> {
  const { rpID, origin } = config();
  const challenge = await consumeChallenge(trx, userId, purpose, response?.response?.clientDataJSON, bind);
  if (!challenge) return badChallenge();
  const candidates = statuses.length === 1 && statuses[0] === "active" ? await authKeysOf(trx, userId) : await keysOf(trx, userId, statuses);
  const key = candidates.find((k) => k.credential_id === response.id);
  if (!key) return badProof();
  const credential = { id: key.credential_id, publicKey: Uint8Array.from(key.public_key), counter: Number(key.sign_count), transports: key.transports as never };
  const args = { response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true };
  let result;
  try {
    result = await verifyAuthenticationResponse({ ...args, credential });
  } catch (error) {
    if (/counter value/i.test(String((error as Error)?.message))) {
      // A9: confirm the signature before acting on a counter that went back; only then a device-bound key is revoked.
      try {
        const second = await verifyAuthenticationResponse({ ...args, credential: { ...credential, counter: 0 } });
        if (second.verified && !key.backup_eligible) {
          await rule(() => sql`SELECT app_webauthn_mark_suspect(${userId}::uuid, ${key.id}::uuid)`.execute(trx));
          console.warn("Passkey revoked: counter went back with a valid signature");
        }
      } catch { /* invalid signature: nothing is revoked */ }
    } else logMismatch(error);
    return badProof();
  }
  if (!result.verified || !result.authenticationInfo.userVerified) return badProof();
  // The backup-eligible flag of a key never changes (A3).
  if ((result.authenticationInfo.credentialDeviceType === "multiDevice") !== key.backup_eligible) return badProof();
  await sql`
    UPDATE webauthn_credentials SET sign_count = ${result.authenticationInfo.newCounter}, backup_state = ${result.authenticationInfo.credentialBackedUp}, last_used_at = now()
    WHERE id = ${key.id}
  `.execute(trx);
  return { ok: true, value: key.id };
}

async function claimAttempt(trx: Trx, challengeId: string): Promise<boolean> {
  const claimed = await sql<{ id: string }>`
    UPDATE mfa_challenges SET attempts = attempts + 1
    WHERE id = ${challengeId} AND consumed_at IS NULL AND attempts < ${MFA_CHALLENGE_MAX_ATTEMPTS} AND expires_at > now()
    RETURNING id
  `.execute(trx);
  return claimed.rows.length === 1;
}

// ------------------------------------------------------------------------------------------------ login step
/** Options for the second step of login of an account with an active passkey. */
export async function loginOptions(rawToken: string): Promise<PublicKeyCredentialRequestOptionsJSON> {
  config();
  const challenge = await m.resolveChallenge(rawToken, "verify");
  return withUserContext(challenge.user_id, async (trx) => {
    if (!(await m.userStillActive(trx, challenge.user_id))) throw new MfaChallengeInvalidError();
    const keys = await authKeysOf(trx, challenge.user_id);
    if (!keys.length) throw new MfaChallengeInvalidError();
    return authOptions(trx, challenge.user_id, keys, "authenticate", { mfaChallengeId: challenge.id }, MFA_CHALLENGE_TTL_MINUTES);
  });
}

/** Second step of login with a passkey. First successful use of an account without recovery codes issues them. */
export async function loginVerify(rawToken: string, response: AuthenticationResponseJSON, meta: SessionMeta = {}): Promise<LoginResult & { recoveryCodes?: string[] }> {
  config();
  const challenge = await m.resolveChallenge(rawToken, "verify");
  const codes = await m.inUserTransaction(challenge.user_id, async (trx): Promise<StepOutcome<string[] | undefined>> => {
    const row = await m.ensureMfaRow(trx, challenge.user_id);
    if (!(await m.userStillActive(trx, challenge.user_id))) return { ok: false, error: new MfaChallengeInvalidError() };
    const wait = m.secondsLocked(row);
    if (wait > 0) return { ok: false, error: new MfaLockedError(wait) };
    if (!(await claimAttempt(trx, challenge.id))) return { ok: false, error: new MfaChallengeInvalidError() };
    const checked = await verifyAssertion(trx, challenge.user_id, response, "authenticate", { mfaChallengeId: challenge.id }, ["active"]);
    if (!checked.ok) {
      await m.recordFailure(trx, row);
      return checked;
    }
    await m.recordSuccess(trx, challenge.user_id, null);
    await sql`UPDATE mfa_challenges SET consumed_at = now() WHERE id = ${challenge.id}`.execute(trx);
    const left = await sql<{ n: number }>`SELECT count(*)::int AS n FROM mfa_recovery_codes WHERE user_id = ${challenge.user_id}`.execute(trx);
    return { ok: true, value: (left.rows[0]?.n ?? 0) === 0 ? await m.issueRecoveryCodes(trx, challenge.user_id) : undefined };
  });
  const session = await createSession(challenge.user_id, meta, { mfaVerified: "passkey" });
  return codes ? { ...session, recoveryCodes: codes } : session;
}

// ------------------------------------------------------------------------------------------------ forced first key
/**
 * Forced enrollment at login (MFA_ENFORCEMENT=on, privileged account without a key): proof of the mailbox
 * (email code, R-07) + registration of the first passkey, which then WAITS for an independent approver.
 */
export async function enrollOptions(rawToken: string): Promise<{ options: PublicKeyCredentialCreationOptionsJSON; emailCodeSentTo: string; emailDelivery: "sent" | "unconfirmed" }> {
  const { rpID } = config();
  const challenge = await m.resolveChallenge(rawToken, "enroll");
  const prepared = await withUserContext(challenge.user_id, async (trx) => {
    if (!(await m.userStillActive(trx, challenge.user_id))) throw new MfaChallengeInvalidError();
    m.requireKey();
    const row = await m.ensureMfaRow(trx, challenge.user_id);
    const wait = m.secondsLocked(row);
    if (wait > 0) throw new MfaLockedError(wait);
    const email = await m.accountEmail(trx, challenge.user_id);
    if (!email) throw new MfaStateError("MFA_EMAIL_REQUIRED");
    const mail = await m.reserveEmailCode(trx, challenge.user_id, row, email);
    const options = await generateRegistrationOptions({
      rpName: RP_NAME, rpID, userName: email, userID: uuidBytes(challenge.user_id), attestationType: "none",
      excludeCredentials: descriptors(await keysOf(trx, challenge.user_id, ["active", "pending_approval"])),
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" }, challenge: newChallenge(),
      timeout: MFA_SETUP_CHALLENGE_TTL_MINUTES * 60 * 1000,
    });
    await storeChallenge(trx, challenge.user_id, "register", options.challenge, { mfaChallengeId: challenge.id }, MFA_SETUP_CHALLENGE_TTL_MINUTES);
    return { options, mail, sentTo: m.maskEmail(email) };
  });
  const emailDelivery = await m.deliverEmailCode(prepared.mail, "passkey");
  return { options: prepared.options, emailCodeSentTo: prepared.sentTo, emailDelivery };
}

export async function enrollVerify(rawToken: string, input: { emailCode: string; response: RegistrationResponseJSON; label: string }, meta: SessionMeta = {}): Promise<{ status: string; session?: LoginResult & { recoveryCodes: string[] } }> {
  config();
  const challenge = await m.resolveChallenge(rawToken, "enroll");
  const result = await m.inUserTransaction(challenge.user_id, async (trx): Promise<StepOutcome<{ status: string; codes?: string[] }>> => {
    const row = await m.lockedMfaRow(trx, challenge.user_id);
    if (!row || !(await m.userStillActive(trx, challenge.user_id))) return { ok: false, error: new MfaChallengeInvalidError() };
    const wait = m.secondsLocked(row);
    if (wait > 0) return { ok: false, error: new MfaLockedError(wait) };
    if (!(await claimAttempt(trx, challenge.id))) return { ok: false, error: new MfaChallengeInvalidError() };
    const emailError = await m.checkEmailCode(trx, challenge.user_id, row, input.emailCode);
    if (emailError) return { ok: false, error: emailError };
    const checked = await verifyRegistration(trx, challenge.user_id, input.response, input.label, { mfaChallengeId: challenge.id });
    if (!checked.ok) {
      await m.recordFailure(trx, row);
      return checked;
    }
    const registered = checked.value;
    await sql`UPDATE mfa_challenges SET consumed_at = now() WHERE id = ${challenge.id}`.execute(trx);
    return { ok: true, value: { status: registered.status, codes: registered.status === "active" ? await m.issueRecoveryCodes(trx, challenge.user_id) : undefined } };
  });
  await m.notifyMfaChange(challenge.user_id, result.status === "active" ? "passkey_added" : "passkey_added_pending");
  if (result.status !== "active") return { status: result.status };
  const session = await createSession(challenge.user_id, meta, { mfaVerified: "passkey" });
  return { status: result.status, session: { ...session, recoveryCodes: result.codes ?? [] } };
}

function uuidBytes(id: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(16));
  bytes.set(Buffer.from(id.replace(/-/g, ""), "hex"));
  return bytes;
}

/** Verifies a registration response and stores the key through the database function (which decides its state). */
async function verifyRegistration(trx: Trx, userId: string, response: RegistrationResponseJSON, label: string, bind: Binding): Promise<Checked<{ id: string; status: string }>> {
  const { rpID, origin } = config();
  const challenge = await consumeChallenge(trx, userId, "register", response?.response?.clientDataJSON, bind);
  if (!challenge) return badChallenge();
  let verification;
  try {
    verification = await verifyRegistrationResponse({ response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
  } catch (error) {
    logMismatch(error);
    return badProof();
  }
  if (!verification.verified || !verification.registrationInfo?.userVerified) return badProof();
  const info = verification.registrationInfo;
  const cleanLabel = (label ?? "").trim().slice(0, 60) || "Llave de acceso";
  const r = await rule(() => sql<{ id: string; status: string }>`
    SELECT * FROM app_webauthn_register(${userId}::uuid, ${info.credential.id}, ${Buffer.from(info.credential.publicKey)}, ${info.credential.counter},
      ${(info.credential.transports ?? []) as string[]}::text[], ${info.aaguid && info.aaguid !== "00000000-0000-0000-0000-000000000000" ? info.aaguid : null}::uuid,
      ${info.credentialDeviceType === "multiDevice"}, ${info.credentialBackedUp}, ${cleanLabel})
  `.execute(trx));
  return r.rows[0] ? { ok: true, value: r.rows[0] } : badProof();
}

// ------------------------------------------------------------------------------------------------ session step-up
/** Step-up inside a session: a passkey (or a recovery code) marks the session as verified for 10 minutes. */
export async function stepUpOptions(userId: string, sessionId: string): Promise<PublicKeyCredentialRequestOptionsJSON> {
  config();
  return withUserContext(userId, async (trx) => {
    const keys = await authKeysOf(trx, userId);
    if (!keys.length) throw new MfaStateError("MFA_NOT_ENABLED");
    return authOptions(trx, userId, keys, "stepup", { sessionId }, MFA_CHALLENGE_TTL_MINUTES);
  });
}

/**
 * Corrección B-R1b: a privileged account steps up with a recovery code only if it has a second factor that counts for
 * it (an anchored key or the TOTP app). Codes issued with a key that was never approved do not lift privileges.
 */
async function recoveryMayStepUp(trx: Trx, userId: string): Promise<boolean> {
  const r = await sql<{ ok: boolean }>`
    SELECT (NOT p.privileged OR p.has_active_key
            OR EXISTS (SELECT 1 FROM user_mfa u WHERE u.user_id = ${userId} AND u.enabled_at IS NOT NULL)) AS ok
    FROM app_mfa_session_policy(${userId}::uuid) p
  `.execute(trx);
  return r.rows[0]?.ok === true;
}

export async function stepUpVerify(userId: string, sessionId: string, proof: { response: AuthenticationResponseJSON } | { recoveryCode: string }): Promise<void> {
  if ("response" in proof) config();
  await m.inUserTransaction(userId, async (trx): Promise<StepOutcome<true>> => {
    const row = await m.ensureMfaRow(trx, userId);
    const wait = m.secondsLocked(row);
    if (wait > 0) return { ok: false, error: new MfaLockedError(wait) };
    let ok = false;
    let failure: Error = new MfaCodeInvalidError();
    if ("response" in proof) {
      const checked = await verifyAssertion(trx, userId, proof.response, "stepup", { sessionId }, ["active"]);
      ok = checked.ok;
      if (!checked.ok) failure = checked.error;
    } else if (!(await recoveryMayStepUp(trx, userId))) {
      ok = false;
    } else {
      const used = await sql<{ id: string }>`
        UPDATE mfa_recovery_codes SET used_at = now()
        WHERE user_id = ${userId} AND code_hash = ${m.hashRecoveryCode(proof.recoveryCode)} AND used_at IS NULL RETURNING id
      `.execute(trx);
      ok = used.rows.length === 1;
    }
    if (!ok) {
      await m.recordFailure(trx, row);
      return { ok: false, error: failure };
    }
    await m.recordSuccess(trx, userId, null);
    await sql`
      UPDATE sessions SET mfa_verified_at = now(), mfa_verified_method = ${"response" in proof ? "passkey" : "recovery_code"}
      WHERE id = ${sessionId} AND user_id = ${userId} AND revoked_at IS NULL
    `.execute(trx);
    return { ok: true, value: true };
  });
}

// ------------------------------------------------------------------------------------------------ own keys
export interface PasskeyItem { id: string; label: string; status: string; createdAt: string; lastUsedAt: string | null; synced: boolean }

export async function listKeys(userId: string): Promise<PasskeyItem[]> {
  return withUserContext(userId, async (trx) => {
    const r = await sql<{ id: string; device_label: string; status: string; created_at: string; last_used_at: string | null; backup_eligible: boolean }>`
      SELECT id, device_label, status, created_at, last_used_at, backup_eligible FROM webauthn_credentials
      WHERE user_id = ${userId} AND status IN ('active', 'pending_approval') ORDER BY created_at
    `.execute(trx);
    return r.rows.map((k) => ({ id: k.id, label: k.device_label, status: k.status, createdAt: new Date(k.created_at).toISOString(), lastUsedAt: k.last_used_at ? new Date(k.last_used_at).toISOString() : null, synced: k.backup_eligible }));
  });
}

/**
 * Registration from the profile (pilot accounts only, F5). With an active key already: a recent step-up is
 * required (PK04). Without one: the password again, so a stolen session cannot bind its own key.
 */
export async function registerOptions(userId: string, sessionId: string, mfaVerifiedAt: Date | null, password: string | undefined): Promise<PublicKeyCredentialCreationOptionsJSON> {
  const { rpID } = config();
  if (!pilotEnrollmentAllowed(userId)) throw new MfaStateError("MFA_ENROLLMENT_NOT_OPEN");
  const outcome = await withUserContext(userId, async (trx): Promise<StepOutcome<PublicKeyCredentialCreationOptionsJSON>> => {
    const row = await m.ensureMfaRow(trx, userId);
    const wait = m.secondsLocked(row);
    if (wait > 0) return { ok: false, error: new MfaLockedError(wait) };
    const policy = await mfaPolicy(trx, userId);
    if (policy.has_active_key) {
      try { requireRecentStepUp(mfaVerifiedAt); } catch (e) { return { ok: false, error: e as Error }; }
    } else {
      const r = await sql<{ password_hash: string | null }>`SELECT password_hash FROM users WHERE id = ${userId}`.execute(trx);
      const stored = r.rows[0]?.password_hash;
      if (!password || !stored || !(await verifyPassword(password, stored))) {
        await m.recordFailure(trx, row);
        return { ok: false, error: new MfaStateError("INVALID_CREDENTIALS") };
      }
    }
    const email = (await m.accountEmail(trx, userId)) ?? "cuenta";
    const options = await generateRegistrationOptions({
      rpName: RP_NAME, rpID, userName: email, userID: uuidBytes(userId), attestationType: "none",
      excludeCredentials: descriptors(await keysOf(trx, userId, ["active", "pending_approval"])),
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" }, challenge: newChallenge(),
      timeout: MFA_SETUP_CHALLENGE_TTL_MINUTES * 60 * 1000,
    });
    await storeChallenge(trx, userId, "register", options.challenge, { sessionId }, MFA_SETUP_CHALLENGE_TTL_MINUTES);
    return { ok: true, value: options };
  });
  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}

export async function registerVerify(userId: string, sessionId: string, input: { response: RegistrationResponseJSON; label: string }): Promise<{ status: string; recoveryCodes?: string[] }> {
  config();
  if (!pilotEnrollmentAllowed(userId)) throw new MfaStateError("MFA_ENROLLMENT_NOT_OPEN");
  const result = await m.inUserTransaction(userId, async (trx): Promise<StepOutcome<{ status: string; recoveryCodes?: string[] }>> => {
    const row = await m.ensureMfaRow(trx, userId);
    const checked = await verifyRegistration(trx, userId, input.response, input.label, { sessionId });
    if (!checked.ok) {
      await m.recordFailure(trx, row);
      return checked;
    }
    const registered = checked.value;
    const left = await sql<{ n: number }>`SELECT count(*)::int AS n FROM mfa_recovery_codes WHERE user_id = ${userId}`.execute(trx);
    const codes = registered.status === "active" && (left.rows[0]?.n ?? 0) === 0 ? await m.issueRecoveryCodes(trx, userId) : undefined;
    return { ok: true, value: { status: registered.status, recoveryCodes: codes } };
  });
  await m.notifyMfaChange(userId, result.status === "active" ? "passkey_added" : "passkey_added_pending");
  return result;
}

/** Removes one of the account's keys (recent step-up needed); the account's other sessions are closed. */
export async function revokeKey(userId: string, sessionId: string, mfaVerifiedAt: Date | null, credentialId: string): Promise<void> {
  if (!pilotEnrollmentAllowed(userId)) throw new MfaStateError("MFA_ENROLLMENT_NOT_OPEN");
  requireRecentStepUp(mfaVerifiedAt);
  await withUserContext(userId, async (trx) => {
    await rule(() => sql`SELECT app_webauthn_revoke(${userId}::uuid, ${credentialId}::uuid)`.execute(trx));
    await sql`UPDATE sessions SET revoked_at = now() WHERE user_id = ${userId} AND id <> ${sessionId} AND revoked_at IS NULL`.execute(trx);
  });
  await m.notifyMfaChange(userId, "passkey_removed");
}

// ------------------------------------------------------------------------------------------------ approvals
// The database rules run first (a non-approver always gets 403), then the recent step-up; when it is missing the
// error rolls the transaction back, so nothing changes.
export async function pendingApprovals(approverId: string, proof: StepUpProof) {
  return withUserContext(approverId, async (trx) => {
    const r = await rule(() => sql<{ credential_id: string; user_id: string; device_label: string; requested_at: string; expires_at: string }>`
      SELECT * FROM app_webauthn_pending_approvals(${approverId}::uuid)
    `.execute(trx));
    requireApproverStepUp(proof);
    return r.rows.map((p) => ({ credentialId: p.credential_id, userId: p.user_id, label: p.device_label, requestedAt: new Date(p.requested_at).toISOString(), expiresAt: new Date(p.expires_at).toISOString() }));
  });
}

export async function decideApproval(approverId: string, proof: StepUpProof, credentialId: string, approve: boolean, method: string): Promise<string> {
  const outcome = await withUserContext(approverId, async (trx) => {
    const r = await rule(() => sql<{ app_webauthn_decide: string }>`
      SELECT app_webauthn_decide(${approverId}::uuid, ${credentialId}::uuid, ${approve}, ${method})
    `.execute(trx));
    const status = r.rows[0].app_webauthn_decide;
    // Hallazgo C: a refused self-approval changed nothing but its audit row; commit it, then answer 403.
    if (status === "self_approval_refused") return status;
    requireApproverStepUp(proof);
    return status;
  });
  if (outcome === "self_approval_refused") throw new MfaRuleError("MFA_SELF_APPROVAL");
  return outcome;
}

// ------------------------------------------------------------------------------------------------ bootstrap (A7)
/** Options to sign with the approver's OWN pending key (proof of possession for the one-time ceremony). */
export async function bootstrapOptions(userId: string, sessionId: string): Promise<PublicKeyCredentialRequestOptionsJSON> {
  config();
  return withUserContext(userId, async (trx) => {
    const keys = await keysOf(trx, userId, ["pending_approval"]);
    if (!keys.length) throw new MfaRuleError("MFA_BOOTSTRAP_ACTOR_WITHOUT_PENDING_KEY");
    return authOptions(trx, userId, keys, "bootstrap", { sessionId }, MFA_CHALLENGE_TTL_MINUTES);
  });
}

export async function bootstrapVote(userId: string, sessionId: string, input: { response: AuthenticationResponseJSON; targetCredentialId: string; method: string }): Promise<string> {
  config();
  return m.inUserTransaction(userId, async (trx): Promise<StepOutcome<string>> => {
    const row = await m.ensureMfaRow(trx, userId);
    const wait = m.secondsLocked(row);
    if (wait > 0) return { ok: false, error: new MfaLockedError(wait) };
    const signed = await verifyAssertion(trx, userId, input.response, "bootstrap", { sessionId }, ["pending_approval"]);
    if (!signed.ok) {
      await m.recordFailure(trx, row);
      return signed;
    }
    try {
      const r = await rule(() => sql<{ app_mfa_bootstrap_vote: string }>`
        SELECT app_mfa_bootstrap_vote(${userId}::uuid, ${input.targetCredentialId}::uuid, ${input.method})
      `.execute(trx));
      // Hallazgo C: a refused self-vote stores nothing but its audit row, which this failed outcome still commits.
      if (r.rows[0].app_mfa_bootstrap_vote === "self_approval_refused") return { ok: false, error: new MfaRuleError("MFA_SELF_APPROVAL") };
      return { ok: true, value: r.rows[0].app_mfa_bootstrap_vote };
    } catch (error) {
      return { ok: false, error: error as Error };
    }
  });
}

// ------------------------------------------------------------------------------------------------ demo (A12)
export async function grantDemoExemption(actorId: string, proof: StepUpProof, userId: string, reason: string, days: number): Promise<string> {
  return withUserContext(actorId, async (trx) => {
    const r = await rule(() => sql<{ app_mfa_demo_exemption_grant: string }>`
      SELECT app_mfa_demo_exemption_grant(${actorId}::uuid, ${userId}::uuid, ${reason}, ${days})
    `.execute(trx));
    requireApproverStepUp(proof);
    return new Date(r.rows[0].app_mfa_demo_exemption_grant).toISOString();
  });
}

export async function revokeDemoExemption(actorId: string, proof: StepUpProof, userId: string): Promise<void> {
  await withUserContext(actorId, async (trx) => {
    await rule(() => sql`SELECT app_mfa_demo_exemption_revoke(${actorId}::uuid, ${userId}::uuid)`.execute(trx));
    requireApproverStepUp(proof);
  });
}

export async function setOrganizationReal(actorId: string, proof: StepUpProof, organizationId: string): Promise<void> {
  await withUserContext(actorId, async (trx) => {
    await rule(() => sql`SELECT app_mfa_org_set_real(${actorId}::uuid, ${organizationId}::uuid)`.execute(trx));
    requireApproverStepUp(proof);
  });
}
