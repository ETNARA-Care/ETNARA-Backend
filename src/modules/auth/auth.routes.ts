import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { attemptAborted, beginLogin, precheckLogin, beginPasswordResetConfirm, beginPasswordResetRequest, loginSucceeded, passwordResetConfirmSucceeded } from "./auth.rateLimit.js";
import { storableClientIp } from "../../security/clientIp.js";
import { MfaNotConfiguredError, MfaStateError } from "./mfa.service.js";
import { login, loginDeviceRecognized, logout, requestPasswordReset, confirmPasswordReset, InvalidCredentialsError, InvalidPasswordResetTokenError, LoginDelayError } from "./auth.service.js";
import { requireAuth, type AuthenticatedRequest } from "../../middleware/auth.js";

const router = Router();

const loginSchema = z
  .object({
    email: z.string().email().optional(),
    phone: z.string().min(3).optional(),
    password: z.string().min(1),
  })
  .refine((d) => d.email || d.phone, { message: "email or phone required" });

router.post("/auth/login", async (req: Request, res: Response) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "INVALID_PAYLOAD" });
    return;
  }
  const identifier = (parsed.data.email ?? parsed.data.phone) as string;
  const deviceHeader = req.headers["x-etnara-device"];
  const deviceToken = typeof deviceHeader === "string" && /^[A-Za-z0-9_-]{43}$/.test(deviceHeader) ? deviceHeader : undefined;
  // Corrección B-R2: the counters are looked at first, synchronously; the device is looked up in PostgreSQL only
  // when the per-account counter is the one that would block, and that lookup counts on the per-IP counter.
  const pre = precheckLogin(req, res, identifier, deviceToken !== undefined);
  if (pre === "blocked") return;
  let recognized = false;
  if (pre === "lookup") {
    try {
      recognized = await loginDeviceRecognized(identifier, deviceToken);
    } catch {
      res.status(500).json({ error: "INTERNAL_ERROR" });
      return;
    }
  }
  const attempt = beginLogin(req, res, identifier, recognized);
  if (!attempt) return;
  try {
    const result = await login(identifier, parsed.data.password, { ipAddress: storableClientIp(req) }, deviceToken);
    loginSucceeded(attempt);
    if (result.kind === "mfa") {
      // DUET-B-004: a correct password for an account with a second factor (or one that
      // must enroll) gives a short-lived challenge, never a session.
      res.status(200).json({ mfaRequired: true, mfa: result.purpose, challengeToken: result.challengeToken, challengeExpiresAt: result.challengeExpiresAt.toISOString() });
      return;
    }
    // Never echo back password_hash, token_hash, or any other internal
    // field -- only the one-time raw token and its expiration.
    res.status(200).json({ token: result.token, expiresAt: result.expiresAt.toISOString(), keepSignedIn: result.keepSignedIn, deviceToken: result.deviceToken });
  } catch (err) {
    if (err instanceof LoginDelayError) {
      // 3B-P (A8): answered at once; the screen counts down. The attempt is not counted again.
      attemptAborted(attempt);
      res.setHeader("Retry-After", String(err.retryAfterSeconds));
      res.status(429).json({ error: "LOGIN_RETRY_LATER", retryAfterSeconds: err.retryAfterSeconds });
      return;
    }
    if (err instanceof InvalidCredentialsError) {
      // The reserved attempt stays counted as a failure.
      res.status(401).json({ error: "INVALID_CREDENTIALS" });
      return;
    }
    // 3B-P: correct password, but the second factor cannot proceed yet (key waiting for approval, or not configured).
    if (err instanceof MfaStateError && err.code === "MFA_KEY_PENDING_APPROVAL") {
      loginSucceeded(attempt);
      res.status(403).json({ error: err.code });
      return;
    }
    if (err instanceof MfaNotConfiguredError) {
      attemptAborted(attempt);
      res.status(503).json({ error: "MFA_NOT_CONFIGURED" });
      return;
    }
    // A server error is not the user's fault: it does not count against them.
    attemptAborted(attempt);
    res.status(500).json({ error: "INTERNAL_ERROR" });
  }
});

router.post("/auth/logout", requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  await logout(req.auth!.sessionId, req.auth!.userId);
  res.status(200).json({ ok: true });
});

export default router;

const passwordResetRequestSchema = z.object({
  email: z.string().trim().email().max(254),
});
const passwordResetConfirmSchema = z.object({
  token: z.string().length(64),
  password: z.string().min(12).max(128),
});

router.post("/auth/password-reset/request", async (req: Request, res: Response) => {
  const parsed = passwordResetRequestSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  // Own counters: reset requests for an address never lock that person out of logging in, and
  // requests from one IP cannot use up the address's budget alone.
  if (!beginPasswordResetRequest(req, res, parsed.data.email)) return;
  // Answer at once, the same way for every address, and do the work afterwards:
  // waiting for the token + email only when the account exists would let the
  // response time reveal whether it does.
  res.status(200).json({ ok: true });
  setImmediate(() => {
    requestPasswordReset(parsed.data.email).catch((error: unknown) => {
      // Never log the address or the message; only the error class and SQLSTATE.
      const e = error as { name?: string; code?: string };
      console.error("Password reset request failed", { name: e?.name ?? "Error", code: typeof e?.code === "string" ? e.code : undefined });
    });
  });
});

router.post("/auth/password-reset/confirm", async (req: Request, res: Response) => {
  const parsed = passwordResetConfirmSchema.safeParse(req.body);
  if (!parsed.success) {
    // O-3B3-1: which field failed, as a controlled code (never its value). The answer stays generic.
    const fields = new Set(parsed.error.issues.map((i) => String(i.path[0] ?? "")));
    const reason = fields.has("token") ? "TOKEN_FORMAT" : fields.has("password") ? "PASSWORD_FORMAT" : "PAYLOAD_FORMAT";
    console.info("Password reset confirm rejected", { reason });
    return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  }
  const attempt = beginPasswordResetConfirm(req, res, parsed.data.token);
  if (!attempt) return;
  try {
    await confirmPasswordReset(parsed.data.token, parsed.data.password);
    passwordResetConfirmSucceeded(attempt);
    res.status(200).json({ ok: true });
  } catch (error) {
    if (error instanceof InvalidPasswordResetTokenError) {
      console.info("Password reset confirm rejected", { reason: error.reason });
      return void res.status(400).json({ error: "INVALID_OR_EXPIRED_RESET_TOKEN" });
    }
    attemptAborted(attempt);
    res.status(500).json({ error: "INTERNAL_ERROR" });
  }
});
