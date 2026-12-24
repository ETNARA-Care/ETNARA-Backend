import type { NextFunction, Request, Response } from "express";

/**
 * Cloudflare remediation, Phase 0 · H14: CORS only for the official portal.
 *
 * Before: https://etnara-care.github.io was hard-coded (any GitHub Pages site of the organization was
 * trusted) and ALLOWED_ORIGIN defaulted to https://rafaelvegafigueroa-eng.github.io.
 * Now: https://app.etnaracare.com is always allowed, and ALLOWED_ORIGIN may ADD exact origins
 * (comma-separated). An entry that is not an exact https origin (path, wildcard, trailing text, http)
 * is ignored and reported at start-up, never treated as a pattern. http://localhost is accepted only
 * outside production, for local development.
 */

export const OFFICIAL_APP_ORIGIN = "https://app.etnaracare.com";

export interface AllowedOrigins { origins: ReadonlySet<string>; ignored: string[] }

function isLocalDevOrigin(url: URL): boolean {
  return url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
}

export function parseAllowedOrigins(raw: string | undefined, nodeEnv: string): AllowedOrigins {
  const origins = new Set<string>([OFFICIAL_APP_ORIGIN]);
  const ignored: string[] = [];
  for (const entry of (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    let url: URL | null = null;
    try { url = new URL(entry); } catch { url = null; }
    // Exact origin with a plain DNS name, IPv4 address or [IPv6] host: no wildcard or other characters.
    const exact = url !== null && url.origin === entry && /^(\[[0-9a-f:.]+\]|[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*)$/.test(url.hostname);
    const allowedScheme = url !== null && (url.protocol === "https:" || (nodeEnv !== "production" && isLocalDevOrigin(url)));
    if (exact && allowedScheme) origins.add(entry);
    else ignored.push(entry);
  }
  return { origins, ignored };
}

export function createCors(origins: ReadonlySet<string>) {
  return function cors(req: Request, res: Response, next: NextFunction): void {
    const origin = req.headers.origin;
    // The answer depends on Origin, so caches (Cloudflare included) must key on it.
    res.setHeader("Vary", "Origin");
    if (typeof origin === "string" && origins.has(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-ETNARA-Device, X-Document-Metadata");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  };
}
