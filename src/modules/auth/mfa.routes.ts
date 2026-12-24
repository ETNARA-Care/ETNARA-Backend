import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { checkLimit, recordAttempt } from "./auth.rateLimit.js";
import { storableClientIp } from "../../security/clientIp.js";
import { requireAuth, type AuthenticatedRequest } from "../../middleware/auth.js";
import {
  MfaChallengeInvalidError,
  MfaCodeInvalidError,
  MfaEmailCodeInvalidError,
  MfaEmailUnavailableError,
  MfaLockedError,
  MfaNotConfiguredError,
  MfaStateError,
  MfaTotpDisabledError,
  confirmEnrollmentForSelf,
  confirmEnrollmentFromChallenge,
  disableForSelf,
  mfaStatus,
  regenerateRecoveryCodes,
  startEnrollmentForSelf,
  confirmReplacementFromChallenge,
  startEnrollmentFromChallenge,
  startReplacementFromChallenge,
  verifyLoginChallenge,
} from "./mfa.service.js";

/**
 * DUET-A-004 / DUET-B-004: second factor endpoints.
 *
 * Public (second step of login, identified only by the short-lived challenge token):
 *   POST /auth/mfa/verify          { challengeToken, code } | { challengeToken, recoveryCode }
 *   POST /auth/mfa/enroll/start    { challengeToken }          -> { secret, otpauthUri, emailCodeSentTo }
 *   POST /auth/mfa/enroll/confirm  { challengeToken, code, emailCode } -> session + recoveryCodes (shown once)
 *   POST /auth/mfa/replace/start   { challengeToken, recoveryCode } -> { secret, otpauthUri, emailCodeSentTo }
 *   POST /auth/mfa/replace/confirm { challengeToken, code, emailCode, recoveryCode } -> session + new recoveryCodes
 *     (3B-1 IC-1: the recovery code is checked at start and spent only here)
 *     (lost phone: replace the app with one recovery code + the emailed code + the new app)
 * Own account (session):
 *   GET  /me/mfa
 *   POST /me/mfa/enroll/start      { password }                -> { secret, otpauthUri, emailCodeSentTo }
 *   POST /me/mfa/enroll/confirm    { code, emailCode }         -> { recoveryCodes }
 *
 * Adding an app needs emailCode, the 8-digit one-time code emailed by enroll/start to the
 * account's own address (DUET-B-004 verification A, O-1).
 *   POST /me/mfa/recovery-codes    { code }                    -> { recoveryCodes }
 *   POST /me/mfa/disable           { code }
 *
 * The real brake against guessing codes is the per-account lock in PostgreSQL (mfa.service);
 * the in-memory per-IP limiter here only slows a single source down.
 *
 * Sessions created here record the client IP from src/security/clientIp.ts (PR #344), the same
 * way /auth/login does; never the Express request IP (tests/noReqIp.test.ts).
 */

const router = Router();

const challengeToken = z.string().regex(/^[0-9a-f]{64}$/);
const totpCode = z.string().trim().regex(/^\d{6}$/);
const recoveryCode = z.string().trim().min(10).max(20);
const emailCode = z.string().trim().regex(/^\d{8}$/);

const verifySchema = z.union([
  z.object({ challengeToken, code: totpCode }).strict(),
  z.object({ challengeToken, recoveryCode }).strict(),
]);
const challengeOnlySchema = z.object({ challengeToken }).strict();
const replaceStartSchema = z.object({ challengeToken, recoveryCode }).strict();
const challengeEnrollSchema = z.object({ challengeToken, code: totpCode, emailCode }).strict();
// IC-1: the recovery code that started the replacement is sent again and spent only when the app changes.
const replaceConfirmSchema = z.object({ challengeToken, code: totpCode, emailCode, recoveryCode }).strict();
const selfEnrollSchema = z.object({ code: totpCode, emailCode }).strict();
const passwordSchema = z.object({ password: z.string().min(1).max(256) }).strict();
const codeSchema = z.object({ code: totpCode }).strict();

export function sendMfaError(res: Response, err: unknown, req: Request): void {
  if (err instanceof MfaTotpDisabledError) {
    // 3B-P (D-PK1/F10): no authenticator apps; the TOTP routes stay in code but answer this while MFA_TOTP_ENABLED=off.
    res.status(403).json({ error: "MFA_TOTP_DISABLED" });
  } else if (err instanceof MfaChallengeInvalidError) {
    recordAttempt(req);
    res.status(401).json({ error: "MFA_CHALLENGE_INVALID" });
  } else if (err instanceof MfaCodeInvalidError) {
    recordAttempt(req);
    res.status(401).json({ error: "INVALID_MFA_CODE" });
  } else if (err instanceof MfaEmailCodeInvalidError) {
    recordAttempt(req);
    res.status(401).json({ error: "INVALID_EMAIL_CODE" });
  } else if (err instanceof MfaEmailUnavailableError) {
    res.status(503).json({ error: "MFA_EMAIL_UNAVAILABLE" });
  } else if (err instanceof MfaLockedError) {
    res.setHeader("Retry-After", String(err.retryAfterSeconds));
    res.status(429).json({ error: "TOO_MANY_ATTEMPTS" });
  } else if (err instanceof MfaStateError) {
    if (err.code === "INVALID_CREDENTIALS") {
      recordAttempt(req);
      res.status(401).json({ error: "INVALID_CREDENTIALS" });
    } else if (err.code === "MFA_REQUIRED_FOR_ROLE" || err.code === "MFA_ENROLLMENT_NOT_OPEN") {
      res.status(403).json({ error: err.code });
    } else {
      res.status(409).json({ error: err.code });
    }
  } else if (err instanceof MfaNotConfiguredError) {
    res.status(503).json({ error: "MFA_NOT_CONFIGURED" });
  } else {
    console.error("MFA route failed", { name: (err as { name?: unknown })?.name });
    res.status(500).json({ error: "INTERNAL_ERROR" });
  }
}

function sessionJson(result: { token: string; expiresAt: Date; keepSignedIn: boolean }) {
  return { token: result.token, expiresAt: result.expiresAt.toISOString(), keepSignedIn: result.keepSignedIn };
}

router.post("/auth/mfa/verify", async (req: Request, res: Response) => {
  const parsed = verifySchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  if (!checkLimit(req, res)) return;
  try {
    const proof = "code" in parsed.data ? { code: parsed.data.code } : { recoveryCode: parsed.data.recoveryCode };
    const result = await verifyLoginChallenge(parsed.data.challengeToken, proof, { ipAddress: storableClientIp(req) });
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({ ...sessionJson(result), recoveryCodesRemaining: result.recoveryCodesRemaining });
  } catch (err) {
    sendMfaError(res, err, req);
  }
});

router.post("/auth/mfa/enroll/start", async (req: Request, res: Response) => {
  const parsed = challengeOnlySchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  if (!checkLimit(req, res)) return;
  try {
    const result = await startEnrollmentFromChallenge(parsed.data.challengeToken);
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json(result);
  } catch (err) {
    sendMfaError(res, err, req);
  }
});

router.post("/auth/mfa/enroll/confirm", async (req: Request, res: Response) => {
  const parsed = challengeEnrollSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  if (!checkLimit(req, res)) return;
  try {
    const result = await confirmEnrollmentFromChallenge(parsed.data.challengeToken, parsed.data.code, parsed.data.emailCode, { ipAddress: storableClientIp(req) });
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({ ...sessionJson(result), recoveryCodes: result.recoveryCodes });
  } catch (err) {
    sendMfaError(res, err, req);
  }
});

router.post("/auth/mfa/replace/start", async (req: Request, res: Response) => {
  const parsed = replaceStartSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  if (!checkLimit(req, res)) return;
  try {
    const result = await startReplacementFromChallenge(parsed.data.challengeToken, parsed.data.recoveryCode);
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json(result);
  } catch (err) {
    sendMfaError(res, err, req);
  }
});

router.post("/auth/mfa/replace/confirm", async (req: Request, res: Response) => {
  const parsed = replaceConfirmSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  if (!checkLimit(req, res)) return;
  try {
    const result = await confirmReplacementFromChallenge(parsed.data.challengeToken, parsed.data.code, parsed.data.emailCode, parsed.data.recoveryCode, { ipAddress: storableClientIp(req) });
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({ ...sessionJson(result), recoveryCodes: result.recoveryCodes });
  } catch (err) {
    sendMfaError(res, err, req);
  }
});

router.get("/me/mfa", requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    res.status(200).json(await mfaStatus(req.auth!.userId));
  } catch (err) {
    sendMfaError(res, err, req);
  }
});

router.post("/me/mfa/enroll/start", requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = passwordSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  if (!checkLimit(req, res)) return;
  try {
    const result = await startEnrollmentForSelf(req.auth!.userId, parsed.data.password);
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json(result);
  } catch (err) {
    sendMfaError(res, err, req);
  }
});

router.post("/me/mfa/enroll/confirm", requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = selfEnrollSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  if (!checkLimit(req, res)) return;
  try {
    const recoveryCodes = await confirmEnrollmentForSelf(req.auth!.userId, parsed.data.code, parsed.data.emailCode);
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({ recoveryCodes });
  } catch (err) {
    sendMfaError(res, err, req);
  }
});

router.post("/me/mfa/recovery-codes", requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = codeSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  if (!checkLimit(req, res)) return;
  try {
    const recoveryCodes = await regenerateRecoveryCodes(req.auth!.userId, parsed.data.code);
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({ recoveryCodes });
  } catch (err) {
    sendMfaError(res, err, req);
  }
});

router.post("/me/mfa/disable", requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = codeSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  if (!checkLimit(req, res)) return;
  try {
    await disableForSelf(req.auth!.userId, parsed.data.code);
    res.status(200).json({ ok: true });
  } catch (err) {
    sendMfaError(res, err, req);
  }
});

export default router;
