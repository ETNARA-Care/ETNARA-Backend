import type { NextFunction, Request, Response } from "express";
import { validateSessionToken } from "../modules/auth/auth.service.js";
import { blockedForDemoAccount } from "./demoAccountRules.js";

/**
 * 3B-P · A12: the demo-only gate, mounted BEFORE the product/feature gates so a demo-only account gets the same
 * 403 DEMO_ACCOUNT_RESTRICTED on SmartMatch, available shifts, commerce, invitations and platform routes whether
 * or not the feature is enabled for its organization. requireAuth applies the same rule again (defence in depth).
 * Only requests whose path is on the blocked list pay the session lookup. Any failure here hands over to the
 * route, whose requireAuth answers 401 for a bad session.
 */
export async function demoAccountGate(req: Request, res: Response, next: NextFunction): Promise<void> {
  const auth = req.headers.authorization ?? "";
  if (req.method === "OPTIONS" || !auth.startsWith("Bearer ") || !blockedForDemoAccount(req.path, req.method)) { next(); return; }
  try {
    const { demoOnly } = await validateSessionToken(auth.slice("Bearer ".length).trim());
    if (demoOnly) { res.status(403).json({ error: "DEMO_ACCOUNT_RESTRICTED" }); return; }
  } catch { /* the route's own requireAuth decides */ }
  next();
}
