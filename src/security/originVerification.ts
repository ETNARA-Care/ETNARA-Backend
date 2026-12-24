import { createHash, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

/**
 * Cloudflare remediation, Phase 0 · H18 (origin validation by secret header).
 *
 * When the API sits behind Cloudflare, a Request Header Transform Rule ("Set static") writes
 * X-Etnara-Origin: <secret> on every request it forwards to Railway. Cloudflare overwrites any value
 * the client sent, so only traffic that went through Cloudflare carries the right secret. Anyone who
 * calls the *.up.railway.app domain directly can send any header, but cannot know the secret.
 *
 * Modes (ORIGIN_VERIFY_MODE), OFF by default so merging this changes nothing in production:
 *   off     → nobody is refused and nothing is logged. If secrets are configured, a request that
 *             carries a valid one is still marked as verified (clientIp then trusts CF-Connecting-IP).
 *   report  → same as off, plus a count of requests WITHOUT a valid header, logged once a minute
 *             (no path, no IP, no header value). Used to confirm all traffic arrives through Cloudflare.
 *   enforce → requests without a valid header get 403 before any route, except the Railway
 *             healthchecks (/health, /health/db), which never go through Cloudflare.
 *
 * Rotation: ORIGIN_VERIFY_SECRETS accepts one or two comma-separated secrets. To rotate, add the new
 * secret next to the old one in Railway, change the Cloudflare rule to the new one, then remove the old.
 *
 * The header is removed from the request before any route or log can see it.
 */

export const ORIGIN_HEADER = "x-etnara-origin";
export type OriginVerifyMode = "off" | "report" | "enforce";

const MIN_SECRET_LENGTH = 32;
const MAX_SECRET_LENGTH = 256;
const MAX_PRESENTED_LENGTH = 512;
const SECRET_CHARSET = /^[\x21-\x7e]+$/; // visible ASCII, no spaces (a header value must survive proxies unchanged)
const EXEMPT_PATHS = new Set(["/health", "/health/db"]);

const verifiedRequests = new WeakSet<Request>();

export class OriginSecretConfigError extends Error {}

/** Parses ORIGIN_VERIFY_SECRETS. Throws on anything weak or malformed (never silently accepts a bad secret). */
export function parseOriginSecrets(raw: string | undefined): string[] {
  if (raw === undefined || raw.trim() === "") return [];
  const secrets = raw.split(",").map((s) => s.trim()).filter(Boolean);
  if (secrets.length > 2) throw new OriginSecretConfigError("at most two secrets (current and next)");
  for (const s of secrets) {
    if (s.length < MIN_SECRET_LENGTH || s.length > MAX_SECRET_LENGTH) {
      throw new OriginSecretConfigError(`each secret must be ${MIN_SECRET_LENGTH}-${MAX_SECRET_LENGTH} characters`);
    }
    if (!SECRET_CHARSET.test(s)) throw new OriginSecretConfigError("secrets must be visible ASCII without spaces or commas");
  }
  if (secrets.length === 2 && secrets[0] === secrets[1]) throw new OriginSecretConfigError("the two secrets must differ");
  return secrets;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Constant-time comparison: both sides are hashed to 32 bytes first, so the time does not depend on
 * where the strings differ or on their length, and every configured secret is always compared.
 */
export function matchesAnySecret(presented: unknown, secretDigests: readonly Buffer[]): boolean {
  if (typeof presented !== "string" || presented.length === 0 || presented.length > MAX_PRESENTED_LENGTH) return false;
  const d = digest(presented);
  let ok = false;
  for (const s of secretDigests) ok = timingSafeEqual(d, s) || ok;
  return ok;
}

/** True only when this request carried a valid origin secret (i.e. it came through Cloudflare). */
export function isOriginVerified(req: Request): boolean {
  return verifiedRequests.has(req);
}

export interface OriginVerificationOptions {
  mode: OriginVerifyMode;
  secrets: readonly string[];
  /** Called once a minute in report mode with the number of unverified requests. */
  report?: (unverified: number) => void;
}

export function createOriginVerification(options: OriginVerificationOptions) {
  if (options.mode !== "off" && options.secrets.length === 0) {
    throw new OriginSecretConfigError("ORIGIN_VERIFY_MODE report/enforce needs ORIGIN_VERIFY_SECRETS");
  }
  const digests = options.secrets.map(digest);
  const report = options.report ?? ((n: number) => console.warn("origin_verification_report", { unverified: n, windowSeconds: 60 }));
  let unverified = 0;
  if (options.mode === "report") {
    setInterval(() => {
      if (unverified > 0) report(unverified);
      unverified = 0;
    }, 60_000).unref();
  }

  return function originVerification(req: Request, res: Response, next: NextFunction): void {
    const presented = req.headers[ORIGIN_HEADER];
    // Never let the secret reach a route handler, an error report or a log line.
    delete req.headers[ORIGIN_HEADER];
    if (digests.length > 0 && matchesAnySecret(presented, digests)) {
      verifiedRequests.add(req);
      next();
      return;
    }
    if (options.mode === "enforce" && !EXEMPT_PATHS.has(req.path)) {
      res.status(403).json({ error: "FORBIDDEN" });
      return;
    }
    if (options.mode === "report") unverified++;
    next();
  };
}
