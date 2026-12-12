import { createHash, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";

/**
 * Cloudflare remediation, Phase 0 · H17: /health/db is no longer public once HEALTH_DB_TOKEN is set.
 *
 * With HEALTH_DB_TOKEN set, /health/db answers only to `Authorization: Bearer <token>` and gives a
 * plain 404 to anyone else (as if the route did not exist). The external uptime monitor sends the
 * token from the GitHub secret of the same name. Without HEALTH_DB_TOKEN nothing changes, so the
 * token can be set in Railway and in GitHub at the same time without an outage of the monitor.
 * /health (Railway's own healthcheck) is untouched and never touches the database.
 */

const digest = (v: string) => createHash("sha256").update(v, "utf8").digest();

export function healthDbAuthorized(req: Request, token: string | undefined): boolean {
  if (!token) return true;
  const header = req.headers.authorization;
  if (typeof header !== "string" || !header.startsWith("Bearer ") || header.length > 600) return false;
  return timingSafeEqual(digest(header.slice(7)), digest(token));
}

export function createHealthDbHandler(token: string | undefined, check: () => Promise<boolean>) {
  return async function healthDb(req: Request, res: Response): Promise<void> {
    res.setHeader("Cache-Control", "no-store");
    if (!healthDbAuthorized(req, token)) {
      res.status(404).json({ error: "NOT_FOUND" });
      return;
    }
    const ok = await check();
    res.status(ok ? 200 : 503).json({ status: ok ? "ok" : "unavailable" });
  };
}
