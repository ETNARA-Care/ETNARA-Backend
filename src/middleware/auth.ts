import type { Request, Response, NextFunction } from "express";
import { validateSessionToken, SessionInvalidError } from "../modules/auth/auth.service.js";
import { blockedForDemoAccount } from "./demoAccountRules.js";
import type { MfaMethod } from "../modules/auth/session.js";

const STEP_UP_OPEN = new Set(["POST /me/mfa/stepup/options", "POST /me/mfa/stepup/verify", "POST /auth/logout", "GET /me/mfa", "GET /me/mfa/passkeys"]);

export interface AuthenticatedRequest extends Request {
  auth?: { userId: string; sessionId: string; mfaVerifiedAt?: Date | null; mfaVerifiedMethod?: MfaMethod | null; demoOnly?: boolean };
}

/**
 * Authenticates identity only. Does NOT determine organization/tenant
 * context (that is organizationContext's job) and does NOT attach roles,
 * permissions, or an isSuperadmin flag from anywhere client-controlled --
 * those responsibilities stay deliberately separate.
 */
export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    res.status(401).json({ error: "NOT_AUTHENTICATED" });
    return;
  }
  const rawToken = header.slice("Bearer ".length).trim();
  if (!rawToken) {
    res.status(401).json({ error: "NOT_AUTHENTICATED" });
    return;
  }
  try {
    const { userId, sessionId, mfaVerifiedAt, mfaVerifiedMethod, demoOnly, stepUpRequired } = await validateSessionToken(rawToken);
    // 3B-P (RE02): only the way out (step-up with a passkey or a recovery code, logout, own MFA status) stays open.
    if (stepUpRequired && !STEP_UP_OPEN.has(`${req.method.toUpperCase()} ${req.path.replace(/\/+$/, "")}`)) {
      res.status(403).json({ error: "MFA_STEP_UP_REQUIRED" });
      return;
    }
    // 3B-P · A12: a demo-only account never reaches marketplaces, commerce, invitations or platform administration.
    if (demoOnly && blockedForDemoAccount(req.path, req.method)) {
      res.status(403).json({ error: "DEMO_ACCOUNT_RESTRICTED" });
      return;
    }
    req.auth = { userId, sessionId, mfaVerifiedAt, mfaVerifiedMethod, demoOnly };
    next();
  } catch (error) {
    // 3B-P: the session was closed because it lacks the second factor the account now needs.
    if (error instanceof SessionInvalidError && error.message === "DEMO_EXEMPTION_ENDED") {
      res.status(401).json({ error: "MFA_STEP_UP_REQUIRED" });
      return;
    }
    res.status(401).json({ error: "INVALID_SESSION" });
  }
}
