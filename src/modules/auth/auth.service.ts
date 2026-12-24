import { mfaPolicy } from "./mfa.service.js";
import type { MfaMethod } from "./session.js";
import { env } from "../../config/env.js";
import { deviceRecognized, loginDelaySeconds, LoginDelayError, recordLoginFailure, resetRequestAllowed } from "./persistentLimits.js";
export { LoginDelayError };
import { sql } from "kysely";
import {
  withLoginLookupContext,
  withTokenLookupContext,
  withUserContext,
  withPasswordResetLookupContext,
} from "../../context/tenantContext.js";
import { randomBytes } from "node:crypto";
import { hashPassword, needsRehash, verifyPassword } from "../../security/password.js";
import { generateSessionToken, hashToken } from "../../security/sessionToken.js";
import { createSession, type LoginResult, type SessionMeta } from "./session.js";
import { secondFactorAfterPassword } from "./mfa.service.js";
import { loadEmailConfig, sendPasswordResetEmail } from "../email/email.service.js";

export class InvalidCredentialsError extends Error {
  constructor() {
    super("INVALID_CREDENTIALS");
    this.name = "InvalidCredentialsError";
  }
}
export class SessionInvalidError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "SessionInvalidError";
  }
}

interface UserRow {
  id: string;
  email: string | null;
  phone: string | null;
  password_hash: string | null;
  status: string;
}

/**
 * DUET-A-001: the dummy hash used when the account does not exist (or has no password) must
 * be a REAL hash in the current format, so verifyPassword() runs the full scrypt work and the
 * response takes as long as for an existing account. The old literal had 3 parts instead of 4
 * and verifyPassword() returned false at once (~6 ms against ~40 ms), which revealed which
 * e-mails and phones have an account. Generated once per process from random bytes.
 */
let dummyHashPromise: Promise<string> | null = null;
export function dummyPasswordHash(): Promise<string> {
  dummyHashPromise ??= hashPassword(randomBytes(32).toString("hex"));
  return dummyHashPromise;
}
void dummyPasswordHash().catch(() => { dummyHashPromise = null; });

async function findUserByIdentifier(identifier: string): Promise<UserRow | null> {
  return withLoginLookupContext(identifier, async (trx) => {
    const result = await sql<UserRow>`
      SELECT id, email, phone, password_hash, status
      FROM users
      WHERE lower(email) = ${identifier} OR phone = ${identifier}
      LIMIT 1
    `.execute(trx);
    return result.rows[0] ?? null;
  });
}

export type { LoginResult } from "./session.js";

/**
 * What a correct password leads to: a session, or (DUET-A-004) the second-factor step.
 * "verify": the account has an authenticator app; "enroll": the account must add one now
 * (platform or agency administration while MFA_ENFORCEMENT=on). No session exists yet.
 */
export type LoginOutcome =
  | ({ kind: "session" } & LoginResult)
  | { kind: "mfa"; purpose: "verify" | "enroll"; challengeToken: string; challengeExpiresAt: Date };

/**
 * DUET-A-005: needsRehash() existed but nothing called it, so raising the scrypt cost would
 * never reach existing hashes. After a correct password the hash is refreshed when it was made
 * with other parameters. Best effort: a failure here never blocks the login.
 */
async function rehashIfNeeded(userId: string, password: string, stored: string): Promise<void> {
  if (!needsRehash(stored)) return;
  try {
    const fresh = await hashPassword(password);
    await withUserContext(userId, async (trx) => {
      await sql`
        UPDATE users SET password_hash = ${fresh}, updated_at = now()
        WHERE id = ${userId} AND password_hash = ${stored}
      `.execute(trx);
    });
  } catch (error) {
    const e = error as { name?: string; code?: string };
    console.error("Password rehash failed", { name: e?.name ?? "Error", code: typeof e?.code === "string" ? e.code : undefined });
  }
}

/**
 * Corrección M3 (auditoría A): la ruta pregunta ANTES de reservar el intento si el token de dispositivo es real para
 * esta cuenta; solo entonces se salta el límite en memoria por cuenta. Una cabecera inventada ya no lo salta.
 */
export async function loginDeviceRecognized(identifierRaw: string, deviceToken: string | undefined): Promise<boolean> {
  if (!deviceToken) return false;
  const user = await findUserByIdentifier(identifierRaw.trim().toLowerCase());
  return user ? deviceRecognized(user.id, deviceToken) : false;
}

export async function login(
  identifierRaw: string,
  password: string,
  meta: SessionMeta = {},
  deviceToken?: string
): Promise<LoginOutcome> {
  const identifier = identifierRaw.trim().toLowerCase();

  // 3B-P (A2/A8): persistent per-account and global limits, checked FIRST: a request that must wait costs one
  // statement, no user lookup, no transaction and no scrypt work. Only a request that presents a device token
  // looks the account up to see whether that device completed a full login before (then it is never slowed down).
  let user: Awaited<ReturnType<typeof findUserByIdentifier>> | undefined;
  let recognized = false;
  if (deviceToken) {
    user = await findUserByIdentifier(identifier);
    recognized = user ? await deviceRecognized(user.id, deviceToken) : false;
  }
  const wait = await loginDelaySeconds(identifier, recognized);
  if (wait > 0) throw new LoginDelayError(wait);
  if (user === undefined) user = await findUserByIdentifier(identifier);

  // Same generic failure and same timing profile whether the account doesn't exist, has no
  // password set, the password is wrong, or the account is disabled -- never reveal which
  // case occurred. Every branch runs exactly one full scrypt verification.
  if (!user || !user.password_hash) {
    await verifyPassword(password, await dummyPasswordHash());
    await recordLoginFailure(identifier);
    throw new InvalidCredentialsError();
  }
  const validPassword = await verifyPassword(password, user.password_hash);
  if (!validPassword || user.status !== "active") {
    // L3 / DUET-B-003: the failure counts for the account (all its identifiers), not only for the typed text.
    await recordLoginFailure(identifier, [user.email, user.phone]);
    throw new InvalidCredentialsError();
  }

  await rehashIfNeeded(user.id, password, user.password_hash);

  // DUET-A-004 / B-004: a correct password alone no longer opens a session for accounts with
  // a second factor, nor for platform / agency administration when MFA_ENFORCEMENT=on.
  const step = await secondFactorAfterPassword(user.id);
  if (step.kind === "challenge") {
    return { kind: "mfa", purpose: step.purpose, challengeToken: step.token, challengeExpiresAt: step.expiresAt };
  }
  return { kind: "session", ...(await createSession(user.id, meta, { demoExempt: step.demoExempt })) };
}

interface SessionRow {
  id: string;
  user_id: string;
  expires_at: string;
  revoked_at: string | null;
  mfa_verified_at: string | null;
  mfa_verified_method: MfaMethod | null;
  demo_exempt: boolean;
}

export interface ValidatedSession {
  userId: string;
  sessionId: string;
  /** 3B-P: when the session passed a second factor (null = never). */
  mfaVerifiedAt: Date | null;
  /** Hallazgo B: the factor that verified the session (passkey, recovery_code, totp), or null. */
  mfaVerifiedMethod: MfaMethod | null;
  /** 3B-P (A12): every active membership of the account is in a demo organization. */
  demoOnly: boolean;
  /** 3B-P (RE02): privileged account, enforcement on, session without a second factor. */
  stepUpRequired: boolean;
}

export async function validateSessionToken(rawToken: string): Promise<ValidatedSession> {
  const tokenHash = hashToken(rawToken);

  const session = await withTokenLookupContext(tokenHash, async (trx) => {
    const result = await sql<SessionRow>`
      SELECT id, user_id, expires_at, revoked_at, mfa_verified_at, mfa_verified_method, demo_exempt
      FROM sessions
      WHERE token_hash = ${tokenHash}
      LIMIT 1
    `.execute(trx);
    return result.rows[0] ?? null;
  });

  if (!session) throw new SessionInvalidError("SESSION_NOT_FOUND");
  if (session.revoked_at) throw new SessionInvalidError("SESSION_REVOKED");
  if (new Date(session.expires_at).getTime() < Date.now()) {
    throw new SessionInvalidError("SESSION_EXPIRED");
  }

  // Re-check the user's current status on every request -- never trust a
  // snapshot taken at login time, since status can change afterward.
  const state = await withUserContext(session.user_id, async (trx) => {
    const result = await sql<{ status: string }>`
      SELECT status FROM users WHERE id = ${session.user_id} LIMIT 1
    `.execute(trx);
    if (result.rows[0]?.status !== "active") return null;
    return mfaPolicy(trx, session.user_id);
  });
  if (!state) throw new SessionInvalidError("USER_INACTIVE");

  // 3B-P (A5, A12): re-evaluated on every request, never trusted from login time.
  // - An exempt demo session dies as soon as the exemption expires or is revoked, or the account stops being
  //   demo-only (a real membership, platform administration, its organization set to real): revoked, 401.
  // - With MFA_ENFORCEMENT=on, a session of a privileged account that never passed a second factor (opened before
  //   enforcement) is kept but may only step up or log out: every other route answers 403 MFA_STEP_UP_REQUIRED (RE02).
  if (session.demo_exempt && !state.demo_exempt_ok) {
    await withUserContext(session.user_id, async (trx) => {
      await sql`SELECT app_mfa_demo_session_ended(${session.user_id}::uuid, ${session.id}::uuid)`.execute(trx);
    }).catch(() => undefined);
    throw new SessionInvalidError("DEMO_EXEMPTION_ENDED");
  }
  const stepUpRequired = env.MFA_ENFORCEMENT === "on" && state.privileged && !session.mfa_verified_at && !session.demo_exempt;

  // last_seen_at strategy: only write when the existing value is missing or
  // more than 5 minutes stale. Updating on literally every request would
  // turn every authenticated call into a write, which is unnecessary write
  // amplification for an MVP -- a 5-minute granularity is more than enough
  // to answer "is this session actually in use" without that cost. Runs
  // fire-and-forget so it never adds latency to the response.
  touchLastSeen(session).catch(() => {});

  return {
    userId: session.user_id, sessionId: session.id,
    mfaVerifiedAt: session.mfa_verified_at ? new Date(session.mfa_verified_at) : null,
    mfaVerifiedMethod: session.mfa_verified_at ? (session.mfa_verified_method ?? null) : null,
    demoOnly: state.demo_only,
    stepUpRequired,
  };
}

async function touchLastSeen(session: SessionRow): Promise<void> {
  await withUserContext(session.user_id, async (trx) => {
    await sql`
      UPDATE sessions
      SET last_seen_at = now()
      WHERE id = ${session.id}
        AND (last_seen_at IS NULL OR last_seen_at < now() - interval '5 minutes')
    `.execute(trx);
  });
}

export async function logout(sessionId: string, userId: string): Promise<void> {
  await withUserContext(userId, async (trx) => {
    await sql`
      UPDATE sessions
      SET revoked_at = now()
      WHERE id = ${sessionId} AND user_id = ${userId}
    `.execute(trx);
  });
}

// Re-exported for fixtures/tests that need to create demo users with a
// real hashed password rather than plaintext.
export { hashPassword };

/**
 * O-3B3-1: internal reason a password-reset confirmation was refused. Logged as a controlled code only (never the
 * token, the link, the password or the account); the user always gets the same generic 400.
 */
export type PasswordResetRejectReason =
  | "TOKEN_UNKNOWN"        // no such token (mistyped or altered link)
  | "TOKEN_ALREADY_USED"   // the link was used before
  | "TOKEN_SUPERSEDED"     // a newer link was requested (or a newer one completed the reset) — INFERRED, see rejectReason
  | "TOKEN_EXPIRED"        // past its 30 minutes
  | "ACCOUNT_INACTIVE";    // the account is no longer active

export class InvalidPasswordResetTokenError extends Error {
  constructor(public readonly reason: PasswordResetRejectReason = "TOKEN_UNKNOWN") {
    super("INVALID_OR_EXPIRED_RESET_TOKEN");
    this.name = "InvalidPasswordResetTokenError";
  }
}

const PASSWORD_RESET_TTL_MINUTES = 30;

export async function requestPasswordReset(emailRaw: string): Promise<void> {
  const email = emailRaw.trim().toLowerCase();
  // 3B-P (condition 10): persistent per-address cap; past it the answer is the same but nothing is sent.
  if (!(await resetRequestAllowed(email))) {
    console.info("Password reset skipped", { reason: "ADDRESS_CAP" });
    return;
  }
  const user = await findUserByIdentifier(email);

  // Deliberately return the same response for unknown/inactive accounts.
  // Log only a coarse diagnostic reason; never log the email, user id, or token.
  if (!user) {
    console.info("Password reset skipped", { reason: "ACCOUNT_NOT_FOUND" });
    return;
  }
  if (user.status !== "active") {
    console.info("Password reset skipped", { reason: "ACCOUNT_INACTIVE" });
    return;
  }
  if (!user.email) {
    console.info("Password reset skipped", { reason: "ACCOUNT_WITHOUT_EMAIL" });
    return;
  }

  const { rawToken, tokenHash } = generateSessionToken();
  const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MINUTES * 60 * 1000);

  await withUserContext(user.id, async (trx) => {
    await sql`
      UPDATE password_reset_tokens
      SET used_at = now()
      WHERE user_id = ${user.id} AND used_at IS NULL
    `.execute(trx);
    await sql`
      INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
      VALUES (${user.id}, ${tokenHash}, ${expiresAt.toISOString()})
    `.execute(trx);
  });

  console.info("Password reset token created");
  const delivery = await sendPasswordResetEmail(user.email, rawToken, loadEmailConfig());
  if (delivery.status !== "sent") {
    // Never expose provider details or the raw token to the caller.
    console.error("Password reset email delivery failed", { error: delivery.error });
    return;
  }
  console.info("Password reset email accepted by provider");
}

export async function confirmPasswordReset(rawToken: string, newPassword: string): Promise<void> {
  const tokenHash = hashToken(rawToken);
  const passwordHash = await hashPassword(newPassword);
  let sessionsRevoked = 0;

  await withPasswordResetLookupContext(tokenHash, async (trx) => {
    const claimed = await sql<{ user_id: string }>`
      UPDATE password_reset_tokens
      SET used_at = now()
      WHERE token_hash = ${tokenHash}
        AND used_at IS NULL
        AND expires_at > now()
      RETURNING user_id
    `.execute(trx);

    const userId = claimed.rows[0]?.user_id;
    if (!userId) throw new InvalidPasswordResetTokenError(await rejectReason(trx, tokenHash));

    await sql`SELECT set_config('app.current_user_id', ${userId}, true)`.execute(trx);
    await sql`SELECT set_config('app.current_org_id', '', true)`.execute(trx);
    await sql`SELECT set_config('app.is_superadmin', 'false', true)`.execute(trx);

    const updated = await sql`
      UPDATE users SET password_hash = ${passwordHash}
      WHERE id = ${userId} AND status = 'active'
    `.execute(trx);
    if (Number(updated.numAffectedRows ?? 0) !== 1) throw new InvalidPasswordResetTokenError("ACCOUNT_INACTIVE");

    const revoked = await sql`
      UPDATE sessions SET revoked_at = now()
      WHERE user_id = ${userId} AND revoked_at IS NULL
    `.execute(trx);
    sessionsRevoked = Number(revoked.numAffectedRows ?? 0);

    // Corrección C-B5 (auditorías A y B): un dispositivo reconocido antes del cambio de contraseña deja de saltarse
    // el límite por cuenta; quien siga siendo la dueña lo vuelve a obtener al entrar con la contraseña nueva.
    await sql`
      UPDATE trusted_devices SET revoked_at = now()
      WHERE user_id = ${userId} AND revoked_at IS NULL
    `.execute(trx);

    await sql`
      UPDATE password_reset_tokens SET used_at = now()
      WHERE user_id = ${userId} AND used_at IS NULL
    `.execute(trx);
  });
  // O-3B3-1: counts only (no token, no account).
  console.info("Password reset completed", { sessionsRevoked });
}

/**
 * O-3B3-1: why a token could not be claimed. Read-only, in the same lookup transaction (RLS: the row by its hash,
 * then the account's own rows to see whether a newer link exists).
 */
async function rejectReason(trx: Parameters<Parameters<typeof withPasswordResetLookupContext>[1]>[0], tokenHash: string): Promise<PasswordResetRejectReason> {
  const row = (await sql<{ user_id: string; used: boolean; expired: boolean }>`
    SELECT user_id, used_at IS NOT NULL AS used, expires_at <= now() AS expired
    FROM password_reset_tokens WHERE token_hash = ${tokenHash} LIMIT 1
  `.execute(trx)).rows[0];
  if (!row) return "TOKEN_UNKNOWN";
  if (row.used) {
    // TOKEN_ALREADY_USED vs TOKEN_SUPERSEDED is an INFERENCE from timestamps, not a persisted reason: the table only
    // stores used_at, which is set both when a link is spent and when a newer request (or a completed reset) retires
    // it. Rule: if another link of the account was created after this one and no later than the moment this one
    // stopped working, it was superseded; otherwise it was spent (a spent link was the newest at that moment).
    // Timestamps are compared in SQL (microseconds). Recording the reason explicitly would need a column (migration),
    // out of the O-3B3-1 scope.
    await sql`SELECT set_config('app.current_user_id', ${row.user_id}, true)`.execute(trx);
    const newer = await sql<{ superseded: boolean }>`
      SELECT EXISTS (
        SELECT 1 FROM password_reset_tokens n, password_reset_tokens t
        WHERE t.token_hash = ${tokenHash} AND n.user_id = t.user_id AND n.id <> t.id
          AND n.created_at > t.created_at AND n.created_at <= t.used_at
      ) AS superseded
    `.execute(trx);
    return newer.rows[0]?.superseded ? "TOKEN_SUPERSEDED" : "TOKEN_ALREADY_USED";
  }
  return row.expired ? "TOKEN_EXPIRED" : "TOKEN_UNKNOWN";
}
