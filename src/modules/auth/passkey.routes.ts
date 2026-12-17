import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { checkLimit, recordAttempt } from "./auth.rateLimit.js";
import { storableClientIp } from "../../security/clientIp.js";
import { requireAuth, type AuthenticatedRequest } from "../../middleware/auth.js";
import { sendMfaError } from "./mfa.routes.js";
import { MfaStateError } from "./mfa.service.js";
import {
  MfaRuleError,
  MfaStepUpRequiredError,
  PasskeyNotConfiguredError,
  WebauthnChallengeInvalidError,
  bootstrapOptions,
  bootstrapVote,
  decideApproval,
  enrollOptions,
  enrollVerify,
  grantDemoExemption,
  listKeys,
  loginOptions,
  loginVerify,
  pendingApprovals,
  registerOptions,
  registerVerify,
  revokeDemoExemption,
  revokeKey,
  setOrganizationReal,
  stepUpOptions,
  stepUpVerify,
} from "./passkey.service.js";

/**
 * 3B-P · passkeys. Nothing here is reachable in production until WEBAUTHN_RP_ID and WEBAUTHN_ORIGIN are set
 * (503 MFA_PASSKEYS_NOT_CONFIGURED); every rule on who may do what lives in the 217 database functions.
 *
 * Login, second step (challenge token from /auth/login):
 *   POST /auth/mfa/passkey/options          { challengeToken }                  -> WebAuthn request options
 *   POST /auth/mfa/passkey/verify           { challengeToken, response }        -> session (+ recoveryCodes the first time)
 *   POST /auth/mfa/enroll/passkey/options   { challengeToken }                  -> creation options; email code sent
 *   POST /auth/mfa/enroll/passkey/verify    { challengeToken, emailCode, response, label } -> { status } (+ session if active)
 * Own account (session):
 *   GET    /me/mfa/passkeys
 *   POST   /me/mfa/passkeys/options         { password? }   (pilot only; step-up if a key exists, else password)
 *   POST   /me/mfa/passkeys/verify          { response, label }
 *   DELETE /me/mfa/passkeys/:id                              (recent step-up)
 *   POST   /me/mfa/stepup/options
 *   POST   /me/mfa/stepup/verify            { response } | { recoveryCode }
 * Platform (the database checks the actor; every call needs a recent step-up):
 *   GET  /platform/mfa/approvals ; POST /platform/mfa/approvals/:credentialId { approve, method }
 *   POST /platform/mfa/bootstrap/options ; POST /platform/mfa/bootstrap/vote { response, targetCredentialId, method }
 *   POST /platform/mfa/demo-exemptions { userId, reason, days } ; DELETE /platform/mfa/demo-exemptions/:userId
 *   POST /platform/mfa/organizations/:id/set-real
 */
const router = Router();

const challengeToken = z.string().regex(/^[0-9a-f]{64}$/);
const uuid = z.string().uuid();
// The browser's JSON; the library validates its content. Bounded so nobody can send megabytes.
const webauthnJson = z.object({ id: z.string().min(1).max(1400), rawId: z.string().max(1400), type: z.literal("public-key") }).passthrough()
  .refine((v) => JSON.stringify(v).length <= 16_384);
const label = z.string().trim().max(60).default("");
const method = z.enum(["phone", "video", "in_person"]);

const challengeOnly = z.object({ challengeToken }).strict();
const loginVerifySchema = z.object({ challengeToken, response: webauthnJson }).strict();
const enrollVerifySchema = z.object({ challengeToken, emailCode: z.string().trim().regex(/^\d{8}$/), response: webauthnJson, label }).strict();
const registerOptionsSchema = z.object({ password: z.string().min(1).max(256).optional() }).strict();
const registerVerifySchema = z.object({ response: webauthnJson, label }).strict();
const stepUpSchema = z.union([z.object({ response: webauthnJson }).strict(), z.object({ recoveryCode: z.string().trim().min(10).max(20) }).strict()]);
const decideSchema = z.object({ approve: z.boolean(), method }).strict();
const voteSchema = z.object({ response: webauthnJson, targetCredentialId: uuid, method }).strict();
const exemptionSchema = z.object({ userId: uuid, reason: z.string().trim().min(5).max(200), days: z.number().int().min(1).max(90) }).strict();

// Database rules answered with 403; every other rule (state conflicts such as MFA_LAST_FACTOR) is 409.
const FORBIDDEN_RULES = new Set([
  "MFA_NOT_APPROVER", "MFA_APPROVER_WITHOUT_KEY", "MFA_SELF_APPROVAL", "MFA_SELF_EXEMPTION", "MFA_FIRST_KEY_COOLDOWN",
  "MFA_EXEMPTION_NOT_DEMO_ONLY", "MFA_BOOTSTRAP_CLOSED", "MFA_BOOTSTRAP_NEEDS_TWO_APPROVERS", "MFA_BOOTSTRAP_TARGET_NOT_APPROVER",
  "MFA_BOOTSTRAP_ACTOR_WITHOUT_PENDING_KEY", "MFA_CONTEXT_MISMATCH",
]);

function sendPasskeyError(res: Response, err: unknown, req: Request): void {
  if (err instanceof PasskeyNotConfiguredError) return void res.status(503).json({ error: "MFA_PASSKEYS_NOT_CONFIGURED" });
  if (err instanceof MfaStepUpRequiredError) return void res.status(401).json({ error: "MFA_STEP_UP_REQUIRED" });
  if (err instanceof WebauthnChallengeInvalidError) {
    recordAttempt(req);
    return void res.status(401).json({ error: "WEBAUTHN_CHALLENGE_INVALID" });
  }
  if (err instanceof MfaStateError && err.code === "MFA_NOT_ENABLED") return void res.status(403).json({ error: "MFA_NOT_ENABLED" });
  if (err instanceof MfaRuleError) {
    const forbidden = FORBIDDEN_RULES.has(err.message);
    return void res.status(forbidden ? 403 : 409).json({ error: err.message });
  }
  sendMfaError(res, err, req);
}

function sessionJson(r: { token: string; expiresAt: Date; keepSignedIn: boolean; deviceToken?: string }) {
  return { token: r.token, expiresAt: r.expiresAt.toISOString(), keepSignedIn: r.keepSignedIn };
}

type Handler = (req: AuthenticatedRequest, res: Response) => Promise<void>;
function guarded(schema: z.ZodTypeAny | null, limited: boolean, handler: (req: AuthenticatedRequest, res: Response, body: never) => Promise<void>): Handler {
  return async (req, res) => {
    let body: unknown = undefined;
    if (schema) {
      const parsed = schema.safeParse(req.body ?? {});
      if (!parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
      body = parsed.data;
    }
    if (limited && !checkLimit(req, res)) return;
    try {
      res.setHeader("Cache-Control", "no-store");
      await handler(req, res, body as never);
    } catch (err) {
      sendPasskeyError(res, err, req);
    }
  };
}
const me = (req: AuthenticatedRequest) => req.auth!;
const proofOf = (a: NonNullable<AuthenticatedRequest["auth"]>) => ({ at: a.mfaVerifiedAt ?? null, method: a.mfaVerifiedMethod ?? null });

// ---- login
router.post("/auth/mfa/passkey/options", guarded(challengeOnly, true, async (_req, res, b: z.infer<typeof challengeOnly>) => {
  res.status(200).json(await loginOptions(b.challengeToken));
}));
router.post("/auth/mfa/passkey/verify", guarded(loginVerifySchema, true, async (req, res, b: z.infer<typeof loginVerifySchema>) => {
  const r = await loginVerify(b.challengeToken, b.response as never, { ipAddress: storableClientIp(req) });
  res.status(200).json({ ...sessionJson(r), deviceToken: r.deviceToken, ...(r.recoveryCodes ? { recoveryCodes: r.recoveryCodes } : {}) });
}));
router.post("/auth/mfa/enroll/passkey/options", guarded(challengeOnly, true, async (_req, res, b: z.infer<typeof challengeOnly>) => {
  res.status(200).json(await enrollOptions(b.challengeToken));
}));
router.post("/auth/mfa/enroll/passkey/verify", guarded(enrollVerifySchema, true, async (req, res, b: z.infer<typeof enrollVerifySchema>) => {
  const r = await enrollVerify(b.challengeToken, { emailCode: b.emailCode, response: b.response as never, label: b.label }, { ipAddress: storableClientIp(req) });
  if (!r.session) return void res.status(202).json({ status: r.status });
  res.status(200).json({ status: r.status, ...sessionJson(r.session), deviceToken: r.session.deviceToken, recoveryCodes: r.session.recoveryCodes });
}));

// ---- own account
router.get("/me/mfa/passkeys", requireAuth, guarded(null, false, async (req, res) => {
  res.status(200).json({ passkeys: await listKeys(me(req).userId) });
}));
router.post("/me/mfa/passkeys/options", requireAuth, guarded(registerOptionsSchema, true, async (req, res, b: z.infer<typeof registerOptionsSchema>) => {
  const a = me(req);
  res.status(200).json(await registerOptions(a.userId, a.sessionId, a.mfaVerifiedAt ?? null, b.password));
}));
router.post("/me/mfa/passkeys/verify", requireAuth, guarded(registerVerifySchema, true, async (req, res, b: z.infer<typeof registerVerifySchema>) => {
  const a = me(req);
  res.status(200).json(await registerVerify(a.userId, a.sessionId, { response: b.response as never, label: b.label }));
}));
router.delete("/me/mfa/passkeys/:id", requireAuth, guarded(null, true, async (req, res) => {
  const id = uuid.safeParse(req.params.id);
  if (!id.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  const a = me(req);
  await revokeKey(a.userId, a.sessionId, a.mfaVerifiedAt ?? null, id.data);
  res.status(204).end();
}));
router.post("/me/mfa/stepup/options", requireAuth, guarded(null, true, async (req, res) => {
  const a = me(req);
  res.status(200).json(await stepUpOptions(a.userId, a.sessionId));
}));
router.post("/me/mfa/stepup/verify", requireAuth, guarded(stepUpSchema, true, async (req, res, b: z.infer<typeof stepUpSchema>) => {
  const a = me(req);
  await stepUpVerify(a.userId, a.sessionId, "response" in b ? { response: b.response as never } : { recoveryCode: b.recoveryCode });
  res.status(204).end();
}));

// ---- platform
router.get("/platform/mfa/approvals", requireAuth, guarded(null, false, async (req, res) => {
  const a = me(req);
  res.status(200).json({ pending: await pendingApprovals(a.userId, proofOf(a)) });
}));
router.post("/platform/mfa/approvals/:credentialId", requireAuth, guarded(decideSchema, true, async (req, res, b: z.infer<typeof decideSchema>) => {
  const id = uuid.safeParse(req.params.credentialId);
  if (!id.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  const a = me(req);
  res.status(200).json({ status: await decideApproval(a.userId, proofOf(a), id.data, b.approve, b.method) });
}));
router.post("/platform/mfa/bootstrap/options", requireAuth, guarded(null, true, async (req, res) => {
  const a = me(req);
  res.status(200).json(await bootstrapOptions(a.userId, a.sessionId));
}));
router.post("/platform/mfa/bootstrap/vote", requireAuth, guarded(voteSchema, true, async (req, res, b: z.infer<typeof voteSchema>) => {
  const a = me(req);
  res.status(200).json({ status: await bootstrapVote(a.userId, a.sessionId, { response: b.response as never, targetCredentialId: b.targetCredentialId, method: b.method }) });
}));
router.post("/platform/mfa/demo-exemptions", requireAuth, guarded(exemptionSchema, true, async (req, res, b: z.infer<typeof exemptionSchema>) => {
  const a = me(req);
  res.status(201).json({ expiresAt: await grantDemoExemption(a.userId, proofOf(a), b.userId, b.reason, b.days) });
}));
router.delete("/platform/mfa/demo-exemptions/:userId", requireAuth, guarded(null, true, async (req, res) => {
  const id = uuid.safeParse(req.params.userId);
  if (!id.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  const a = me(req);
  await revokeDemoExemption(a.userId, proofOf(a), id.data);
  res.status(204).end();
}));
router.post("/platform/mfa/organizations/:id/set-real", requireAuth, guarded(null, true, async (req, res) => {
  const id = uuid.safeParse(req.params.id);
  if (!id.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  const a = me(req);
  await setOrganizationReal(a.userId, proofOf(a), id.data);
  res.status(204).end();
}));

export default router;
