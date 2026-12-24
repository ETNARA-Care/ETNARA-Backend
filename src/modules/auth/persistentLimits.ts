import { createHash, randomBytes } from "node:crypto";
import { sql } from "kysely";
import { db } from "../../config/db.js";
import { withUserContext } from "../../context/tenantContext.js";
import { env } from "../../config/env.js";

/**
 * 3B-P (condition 10, F6, A2, A8): login and password-reset limits that survive a restart, stored in PostgreSQL.
 * They complement the in-memory per-IP limits (auth.rateLimit.ts); they never replace them.
 *
 * - Never lock an account: past a threshold they only ask UNRECOGNIZED devices to wait (429 + Retry-After). The owner,
 *   on a device that completed a full login before (trusted device token, 30 days, hashed in the database), is not
 *   slowed down. A known IP is not enough.
 * - The server never waits: the answer is immediate (A8). No transaction, connection or CPU is held during a wait;
 *   the check runs BEFORE the password hash, in one statement, outside any long transaction.
 * - Keys are hashed (never an address, IP or id in clear); one row per key; rows expire after 24 h and are purged,
 *   with a cap on live rows.
 */
export const ACCOUNT_WINDOW_SECONDS = 15 * 60;
export const ACCOUNT_THRESHOLD = 10;
export const MAX_DELAY_SECONDS = 30;
export const GLOBAL_WINDOW_SECONDS = 60;
export const GLOBAL_THRESHOLD = 300;
export const GLOBAL_DELAY_SECONDS = 5;
export const RESET_WINDOW_SECONDS = 60 * 60;
export const RESET_MAX_PER_ADDRESS = 10;
export const COUNTER_ROW_CAP = 200_000;
const CLEANUP_EVERY = 500;

export class LoginDelayError extends Error {
  constructor(public readonly retryAfterSeconds: number) { super("LOGIN_RETRY_LATER"); }
}

function counterKey(kind: "acct" | "glob" | "rst", value: string): string {
  return `${kind}:${createHash("sha256").update(`etnara-auth-limit:${kind}:${value.trim().toLowerCase()}`).digest("hex")}`;
}

let hitsSinceCleanup = 0;
async function hit(key: string, windowSeconds: number): Promise<{ failures: number; lastFailureAt: Date }> {
  const r = await sql<{ failures: number; last_failure_at: string }>`SELECT * FROM app_auth_failure_hit(${key}, ${windowSeconds})`.execute(db);
  if (++hitsSinceCleanup >= CLEANUP_EVERY) {
    hitsSinceCleanup = 0;
    sql`SELECT app_auth_failure_cleanup(${COUNTER_ROW_CAP})`.execute(db).catch(() => undefined);
  }
  const row = r.rows[0];
  return { failures: row?.failures ?? 0, lastFailureAt: row ? new Date(row.last_failure_at) : new Date() };
}

function remaining(delaySeconds: number, since: Date): number {
  const left = delaySeconds - (Date.now() - since.getTime()) / 1000;
  return left > 0 ? Math.ceil(left) : 0;
}

/**
 * Local memory of waits already read from PostgreSQL: while a wait is running, the same identifier is answered
 * from here without a query (SR01). It can only make a request wait, never let one through: it holds nothing
 * but "wait until", and expires with the wait. Bounded; the oldest entries go first.
 */
const WAIT_CACHE_MAX = 50_000;
const waitUntil = new Map<string, number>();
let globalWaitUntil = 0;
function cachedWait(key: string, now: number): number {
  const until = Math.max(waitUntil.get(key) ?? 0, globalWaitUntil);
  if (until <= now) { waitUntil.delete(key); return 0; }
  return Math.ceil((until - now) / 1000);
}
function rememberWait(key: string, seconds: number, now: number): void {
  if (seconds <= 0) return;
  waitUntil.delete(key);
  waitUntil.set(key, now + seconds * 1000);
  while (waitUntil.size > WAIT_CACHE_MAX) waitUntil.delete(waitUntil.keys().next().value!);
}
/** Tests only: forget the local copy (as after a restart). */
export function resetWaitCacheForTests(): void { waitUntil.clear(); globalWaitUntil = 0; }

/** Concurrent checks of the same identifier share one query (a burst against one account costs one statement). */
const inFlight = new Map<string, Promise<number>>();

/** Seconds an unrecognized device must wait before trying this identifier again (0 = go ahead). */
export async function loginDelaySeconds(identifier: string, recognizedDevice: boolean): Promise<number> {
  if (env.AUTH_PERSISTENT_LIMITS !== "on" || recognizedDevice) return 0;
  const cacheKey = counterKey("acct", identifier);
  const cached = cachedWait(cacheKey, Date.now());
  if (cached > 0) return cached;
  const pending = inFlight.get(cacheKey);
  if (pending) return pending;
  const lookup = readDelay(identifier, cacheKey).finally(() => inFlight.delete(cacheKey));
  inFlight.set(cacheKey, lookup);
  return lookup;
}

async function readDelay(identifier: string, cacheKey: string): Promise<number> {
  const now = Date.now();
  // One statement, one round trip, no transaction.
  const r = await sql<{ af: number | null; al: string | null; gf: number | null; gl: string | null }>`
    SELECT a.failures AS af, a.last_failure_at AS al, g.failures AS gf, g.last_failure_at AS gl
    FROM (SELECT 1) one
    LEFT JOIN app_auth_failure_peek(${cacheKey}, ${ACCOUNT_WINDOW_SECONDS}) a ON true
    LEFT JOIN app_auth_failure_peek(${counterKey("glob", "all")}, ${GLOBAL_WINDOW_SECONDS}) g ON true
  `.execute(db);
  const row = r.rows[0];
  const account = row?.af != null ? { failures: row.af, lastFailureAt: new Date(row.al!) } : null;
  const global = row?.gf != null ? { failures: row.gf, lastFailureAt: new Date(row.gl!) } : null;
  let wait = 0;
  if (account && account.failures >= ACCOUNT_THRESHOLD) {
    wait = remaining(Math.min(MAX_DELAY_SECONDS, 2 ** (account.failures - ACCOUNT_THRESHOLD)), account.lastFailureAt);
  }
  let globalWait = 0;
  if (global && global.failures >= GLOBAL_THRESHOLD) globalWait = remaining(GLOBAL_DELAY_SECONDS, global.lastFailureAt);
  if (globalWait > 0) globalWaitUntil = Math.max(globalWaitUntil, now + globalWait * 1000);
  wait = Math.max(wait, globalWait);
  rememberWait(cacheKey, wait, now);
  return wait;
}

/**
 * A failed password for this identifier (existing account or not: the key never reveals which).
 *
 * L3 / DUET-B-003: the limit is per ACCOUNT, not per typed text. When the account exists, the failure also counts on
 * every other identifier of that account (its email and its phone), so an account with email and phone no longer
 * gets one budget for each. The check stays as it was (one look by the typed identifier, before any user lookup):
 * the counters it reads are now shared by all identifiers of the account.
 *
 * Always ONE statement, whether the account exists or not, so the response time does not tell which.
 */
export async function recordLoginFailure(identifier: string, accountIdentifiers: ReadonlyArray<string | null | undefined> = []): Promise<void> {
  if (env.AUTH_PERSISTENT_LIMITS !== "on") return;
  const keys = [...new Set([identifier, ...accountIdentifiers].filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => counterKey("acct", v)))];
  const allKeys = [...keys, counterKey("glob", "all")];
  const windows = [...keys.map(() => ACCOUNT_WINDOW_SECONDS), GLOBAL_WINDOW_SECONDS];
  await sql`
    SELECT h.failures FROM unnest(${allKeys}::text[], ${windows}::int[]) AS t(k, w), LATERAL app_auth_failure_hit(t.k, t.w) h
  `.execute(db);
  for (const k of keys) waitUntil.delete(k);
  if (++hitsSinceCleanup >= CLEANUP_EVERY) {
    hitsSinceCleanup = 0;
    sql`SELECT app_auth_failure_cleanup(${COUNTER_ROW_CAP})`.execute(db).catch(() => undefined);
  }
}

/** Password-reset requests for one address in the last hour; past the cap the request is answered the same but not sent. */
export async function resetRequestAllowed(email: string): Promise<boolean> {
  const r = await hit(counterKey("rst", email), RESET_WINDOW_SECONDS);
  return r.failures <= RESET_MAX_PER_ADDRESS;
}

// ------------------------------------------------------------------------------------------- trusted devices
function hashDeviceToken(token: string): string {
  return createHash("sha256").update(`etnara-trusted-device:${token}`).digest("hex");
}

/** Issued after a complete login (password and, when it applies, second factor). The raw token is returned once. */
export async function issueDeviceToken(trx: unknown, userId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await sql`INSERT INTO trusted_devices (user_id, token_hash) VALUES (${userId}, ${hashDeviceToken(token)})`.execute(trx as never);
  // At most 20 recognized devices per account: older ones are retired (and purged a day later by the cleanup).
  await sql`
    UPDATE trusted_devices SET revoked_at = now()
    WHERE user_id = ${userId} AND revoked_at IS NULL
      AND id NOT IN (SELECT id FROM trusted_devices WHERE user_id = ${userId} AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 20)
  `.execute(trx as never);
  return token;
}

/** True when this device token belongs to this account, is not revoked and has not expired. */
export async function deviceRecognized(userId: string, token: string | undefined): Promise<boolean> {
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
  return withUserContext(userId, async (trx) => {
    const r = await sql<{ id: string }>`
      UPDATE trusted_devices SET last_used_at = now()
      WHERE user_id = ${userId} AND token_hash = ${hashDeviceToken(token)} AND revoked_at IS NULL AND expires_at > now()
      RETURNING id
    `.execute(trx);
    return r.rows.length === 1;
  });
}
