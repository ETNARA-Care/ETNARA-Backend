import { Router, type NextFunction, type Request, type Response } from "express";
import { requireAuth, type AuthenticatedRequest } from "../../middleware/auth.js";
import { respondInternalError } from "../../observability/internalError.js";
import { checkLimit, recordAttempt } from "../auth/auth.rateLimit.js";
import { storableClientIp } from "../../security/clientIp.js";
import { hashToken } from "../../security/sessionToken.js";
import {
  existingProfileCreateSchema, experienceSchema, preferencesUpdateSchema, profileUpdateSchema, signupCompleteSchema,
  signupRequestSchema, uuidParam,
} from "./caregiverProfile.validation.js";
import {
  AccountExistsError, InvalidSignupDataError, InvalidSignupTokenError, LegalVersionMismatchError, SignupDisabledError,
  completeSignup, currentLegalVersions, isSignupEnabled, processSignupRequest, signupConfigured,
} from "./caregiverSignup.service.js";
import {
  AccountClosurePendingError, ExistingProfileDisabledError, ExperienceNotFoundError, InvalidProfileDataError,
  MarketingVersionMismatchError, NotACaregiverError, ProfessionalProfileNotFoundError, ProfileExistsError,
  ProfileLimitReachedError, createOwnExperience, createProfileFromAccount, deleteOwnExperience, existingProfileLegalVersions,
  exportOwnData, getOwnPreferences, getOwnProfile, getOwnProfileStatus, listOwnExperience, updateOwnExperience,
  updateOwnPreferences, updateOwnProfile,
} from "./caregiverProfile.service.js";

/**
 * ETNARA Perfil Profesional · PR 1 (migración 190).
 *   Públicas (autorregistro): interruptor CAREGIVER_PROFILE_SIGNUP apagado → 404 NOT_AVAILABLE para todos.
 *   /me/*: solo la persona autenticada (withUserContext), con perfil profesional. NO dependen del interruptor:
 *   apagarlo impide nuevas altas, no el acceso de quien ya se registró.
 */
const router = Router();
const notAvailable = (res: Response) => void res.status(404).json({ error: "NOT_AVAILABLE" });
const noStore = (_req: Request, res: Response, next: NextFunction) => { res.setHeader("Cache-Control", "no-store"); next(); };

router.get("/caregiver-signup/legal-versions", noStore, async (req: Request, res: Response) => {
  try {
    if (!(await isSignupEnabled())) return notAvailable(res);
    const v = await currentLegalVersions();
    res.status(200).json({ termsVersion: v.terms, privacyVersion: v.privacy, marketingVersion: v.marketing, termsUrl: v.termsUrl, privacyUrl: v.privacyUrl, marketingUrl: v.marketingUrl });
  } catch (err) { respondInternalError(res, "caregiver-signup-legal-versions", err, req); }
});

router.post("/caregiver-signup/request", noStore, async (req: Request, res: Response) => {
  try {
    if (!(await isSignupEnabled())) return notAvailable(res);
    if (!signupConfigured()) return void res.status(503).json({ error: "SIGNUP_UNAVAILABLE" });
  } catch (err) { return respondInternalError(res, "caregiver-signup-request", err, req); }
  const parsed = signupRequestSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  // Contador propio: pedir registro nunca bloquea el inicio de sesión de nadie.
  const limitKey = `signup:${parsed.data.email}`;
  if (!checkLimit(req, res, limitKey)) return;
  recordAttempt(req, limitKey);
  // Misma respuesta, al instante, exista o no la cuenta; el trabajo ocurre después (como restablecer contraseña).
  res.status(200).json({ ok: true });
  if (parsed.data.website && parsed.data.website.trim() !== "") {
    console.warn("Caregiver signup request discarded", { reason: "HONEYPOT" });
    return;
  }
  const { email, turnstileToken } = parsed.data;
  const ip = storableClientIp(req) ?? undefined;
  setImmediate(() => { void processSignupRequest(email, turnstileToken, ip); });
});

router.post("/caregiver-signup/complete", noStore, async (req: Request, res: Response) => {
  const parsed = signupCompleteSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  // La clave del limitador es una huella del token, nunca el token.
  const limitKey = `signup-complete:${hashToken(parsed.data.token).slice(0, 32)}`;
  if (!checkLimit(req, res, limitKey)) return;
  recordAttempt(req, limitKey);
  try {
    if (!(await isSignupEnabled())) return notAvailable(res);
    await completeSignup(parsed.data);
    res.status(201).json({ ok: true });
  } catch (err) {
    if (err instanceof SignupDisabledError) return notAvailable(res);
    if (err instanceof InvalidSignupTokenError) return void res.status(400).json({ error: "INVALID_OR_EXPIRED_SIGNUP_TOKEN" });
    if (err instanceof LegalVersionMismatchError) return void res.status(409).json({ error: "LEGAL_VERSION_MISMATCH" });
    if (err instanceof AccountExistsError) return void res.status(409).json({ error: "ACCOUNT_EXISTS" });
    if (err instanceof InvalidSignupDataError) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
    respondInternalError(res, "caregiver-signup-complete", err, req);
  }
});

type Handler = (req: AuthenticatedRequest, res: Response) => Promise<void>;
const profileRoute = (scope: string, handler: Handler) => async (req: AuthenticatedRequest, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  try { await handler(req, res); } catch (err) {
    if (err instanceof ProfessionalProfileNotFoundError) return void res.status(404).json({ error: "PROFESSIONAL_PROFILE_NOT_FOUND" });
    if (err instanceof ExperienceNotFoundError) return void res.status(404).json({ error: "EXPERIENCE_NOT_FOUND" });
    if (err instanceof ProfileLimitReachedError) return void res.status(409).json({ error: "PROFILE_LIMIT_REACHED" });
    if (err instanceof MarketingVersionMismatchError) return void res.status(409).json({ error: "LEGAL_VERSION_MISMATCH" });
    // 194: alta desde una cuenta existente (interruptor apagado = misma respuesta que una ruta inexistente).
    if (err instanceof ExistingProfileDisabledError) return void res.status(404).json({ error: "NOT_AVAILABLE" });
    if (err instanceof NotACaregiverError) return void res.status(403).json({ error: "NOT_A_CAREGIVER" });
    if (err instanceof ProfileExistsError) return void res.status(409).json({ error: "PROFILE_EXISTS" });
    if (err instanceof AccountClosurePendingError) return void res.status(409).json({ error: "ACCOUNT_CLOSURE_PENDING" });
    if (err instanceof InvalidProfileDataError) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
    respondInternalError(res, scope, err, req);
  }
};

// 194: estado para la interfaz (sin perfil también responde: decide la entrada y la tarjeta para existentes).
router.get("/me/professional-profile/status", requireAuth, profileRoute("caregiver-profile-status", async (req, res) => {
  res.status(200).json(await getOwnProfileStatus(req.auth!.userId));
}));

// 194 · P1: versiones legales y alta desde una cuenta de cuidadora existente (CAREGIVER_PROFILE_EXISTING).
router.get("/me/professional-profile/legal-versions", requireAuth, profileRoute("caregiver-profile-legal", async (req, res) => {
  res.status(200).json(await existingProfileLegalVersions(req.auth!.userId));
}));

router.post("/me/professional-profile", requireAuth, profileRoute("caregiver-profile-create-existing", async (req, res) => {
  const parsed = existingProfileCreateSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  res.status(201).json(await createProfileFromAccount(req.auth!.userId, parsed.data));
}));

// 194 · P5: exportación de los datos propios. Descarga sin caché; límite de intentos por persona.
// Limitador propio (no comparte el cupo de inicio de sesión de la IP): 5 exportaciones por hora y persona.
const EXPORT_LIMIT = 5, EXPORT_WINDOW_MS = 3_600_000;
const exportAttempts = new Map<string, number[]>();
function allowExport(userId: string): boolean {
  const now = Date.now();
  const recent = (exportAttempts.get(userId) ?? []).filter((t) => now - t < EXPORT_WINDOW_MS);
  if (recent.length >= EXPORT_LIMIT) { exportAttempts.set(userId, recent); return false; }
  recent.push(now);
  exportAttempts.set(userId, recent);
  if (exportAttempts.size > 10_000) for (const [k, v] of exportAttempts) if (v.every((t) => now - t >= EXPORT_WINDOW_MS)) exportAttempts.delete(k);
  return true;
}

router.get("/me/professional-profile/export", requireAuth, profileRoute("caregiver-profile-export", async (req, res) => {
  if (!allowExport(req.auth!.userId)) return void res.status(429).json({ error: "TOO_MANY_EXPORTS" });
  const data = await exportOwnData(req.auth!.userId);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="etnara-mis-datos.json"');
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.status(200).send(JSON.stringify(data, null, 2));
}));

router.get("/me/professional-profile", requireAuth, profileRoute("caregiver-profile-get", async (req, res) => {
  res.status(200).json(await getOwnProfile(req.auth!.userId));
}));

router.put("/me/professional-profile", requireAuth, profileRoute("caregiver-profile-put", async (req, res) => {
  const parsed = profileUpdateSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  res.status(200).json(await updateOwnProfile(req.auth!.userId, parsed.data));
}));

router.get("/me/experience", requireAuth, profileRoute("caregiver-experience-list", async (req, res) => {
  res.status(200).json({ items: await listOwnExperience(req.auth!.userId) });
}));

router.post("/me/experience", requireAuth, profileRoute("caregiver-experience-create", async (req, res) => {
  const parsed = experienceSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  res.status(201).json(await createOwnExperience(req.auth!.userId, parsed.data));
}));

router.put("/me/experience/:experienceId", requireAuth, profileRoute("caregiver-experience-update", async (req, res) => {
  const id = uuidParam.safeParse(req.params.experienceId);
  const parsed = experienceSchema.safeParse(req.body);
  if (!id.success || !parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  res.status(200).json(await updateOwnExperience(req.auth!.userId, id.data, parsed.data));
}));

router.delete("/me/experience/:experienceId", requireAuth, profileRoute("caregiver-experience-delete", async (req, res) => {
  const id = uuidParam.safeParse(req.params.experienceId);
  if (!id.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  await deleteOwnExperience(req.auth!.userId, id.data);
  res.status(204).end();
}));

router.get("/me/preferences", requireAuth, profileRoute("caregiver-preferences-get", async (req, res) => {
  res.status(200).json(await getOwnPreferences(req.auth!.userId));
}));

router.put("/me/preferences", requireAuth, profileRoute("caregiver-preferences-put", async (req, res) => {
  const parsed = preferencesUpdateSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  res.status(200).json(await updateOwnPreferences(req.auth!.userId, parsed.data));
}));

export default router;
