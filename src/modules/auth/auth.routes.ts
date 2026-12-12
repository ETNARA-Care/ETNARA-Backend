import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { checkLimit, recordAttempt } from "./auth.rateLimit.js";
import { login, logout, requestPasswordReset, confirmPasswordReset, InvalidCredentialsError, InvalidPasswordResetTokenError } from "./auth.service.js";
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
  if (!checkLimit(req, res, identifier)) return;
  try {
    const result = await login(identifier, parsed.data.password, { ipAddress: req.ip });
    recordAttempt(req, identifier, false);
    if (result.kind === "mfa") {
      // DUET-B-004: a correct password for an account with a second factor (or one that
      // must enroll) gives a short-lived challenge, never a session.
      res.status(200).json({ mfaRequired: true, mfa: result.purpose, challengeToken: result.challengeToken, challengeExpiresAt: result.challengeExpiresAt.toISOString() });
      return;
    }
    // Never echo back password_hash, token_hash, or any other internal
    // field -- only the one-time raw token and its expiration.
    res.status(200).json({ token: result.token, expiresAt: result.expiresAt.toISOString(), keepSignedIn: result.keepSignedIn });
  } catch (err) {
    if (err instanceof InvalidCredentialsError) {
      recordAttempt(req, identifier);
      res.status(401).json({ error: "INVALID_CREDENTIALS" });
      return;
    }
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
  // Own counter: reset requests for an address must never lock that person out of logging in.
  const limitKey = `reset:${parsed.data.email}`;
  if (!checkLimit(req, res, limitKey)) return;
  recordAttempt(req, limitKey);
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
  if (!parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  if (!checkLimit(req, res)) return;
  recordAttempt(req);
  try {
    await confirmPasswordReset(parsed.data.token, parsed.data.password);
    res.status(200).json({ ok: true });
  } catch (error) {
    if (error instanceof InvalidPasswordResetTokenError) {
      return void res.status(400).json({ error: "INVALID_OR_EXPIRED_RESET_TOKEN" });
    }
    res.status(500).json({ error: "INTERNAL_ERROR" });
  }
});
