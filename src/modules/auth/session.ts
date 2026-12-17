import { sql } from "kysely";
import { withUserContext } from "../../context/tenantContext.js";
import { generateSessionToken } from "../../security/sessionToken.js";
import { env } from "../../config/env.js";
import { issueDeviceToken } from "./persistentLimits.js";

export interface LoginResult {
  token: string;
  userId: string;
  expiresAt: Date;
  /** Caregiver-only account: the app may keep the session on the device. */
  keepSignedIn: boolean;
  /** 3B-P (A2): proof that this device completed a full login; sent back as X-ETNARA-Device on later logins. */
  deviceToken: string;
}

export interface SessionMeta {
  ipAddress?: string | null;
  deviceMetadata?: unknown;
}

/**
 * 3B-P: how the session was opened.
 * - mfaVerified: a second factor (passkey or recovery code) was checked → sessions.mfa_verified_at = now().
 * - demoExempt: an authorized demo account entered with password only (A12) → sessions.demo_exempt = true.
 *   Such a session only works while the account stays demo-only and the exemption is in force (checked on every
 *   request in validateSessionToken).
 */
/** Hallazgo B (GPT): the factor that verified the session, stored in sessions.mfa_verified_method. */
export type MfaMethod = "passkey" | "recovery_code" | "totp";
export interface SessionKind {
  mfaVerified?: MfaMethod;
  demoExempt?: boolean;
}

/**
 * True when every active role of the user, in every organization, is WORKER.
 * Staff, family and platform accounts keep the short session.
 */
async function isCaregiverOnly(trx: unknown, userId: string): Promise<boolean> {
  const result = await sql<{ codes: string[] | null }>`
    SELECT array_agg(DISTINCT r.code) AS codes
    FROM organization_memberships om
    JOIN user_roles ur ON ur.organization_membership_id = om.id
    JOIN roles r ON r.id = ur.role_id
    WHERE om.user_id = ${userId} AND om.status = 'active'
  `.execute(trx as never);
  const codes = result.rows[0]?.codes ?? [];
  // Platform administrators have no organization memberships (078), so they
  // never match here.
  return codes.length === 1 && codes[0] === "WORKER";
}

/**
 * Issues a session (the only place that inserts into sessions). Called by login() when no
 * second factor applies, and by the second-factor step once the code is accepted.
 */
export async function createSession(userId: string, meta: SessionMeta = {}, kind: SessionKind = {}): Promise<LoginResult> {
  const { rawToken, tokenHash } = generateSessionToken();
  let keepSignedIn = false;
  let deviceToken = "";
  let expiresAt = new Date(Date.now() + env.SESSION_DURATION_HOURS * 3600 * 1000);

  await withUserContext(userId, async (trx) => {
    keepSignedIn = await isCaregiverOnly(trx, userId);
    if (keepSignedIn) expiresAt = new Date(Date.now() + env.WORKER_SESSION_DURATION_HOURS * 3600 * 1000);
    await sql`
      INSERT INTO sessions (user_id, token_hash, expires_at, ip_address, device_metadata, mfa_verified_at, mfa_verified_method, demo_exempt)
      VALUES (
        ${userId},
        ${tokenHash},
        ${expiresAt.toISOString()},
        ${meta.ipAddress ?? null},
        ${meta.deviceMetadata ? JSON.stringify(meta.deviceMetadata) : null},
        ${kind.mfaVerified ? sql`now()` : null},
        ${kind.mfaVerified ?? null},
        ${kind.demoExempt === true && !kind.mfaVerified}
      )
    `.execute(trx);
    deviceToken = await issueDeviceToken(trx, userId);
  });

  return { token: rawToken, userId, expiresAt, keepSignedIn, deviceToken };
}
