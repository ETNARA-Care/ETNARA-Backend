import { createHmac } from "node:crypto";
import { sql } from "kysely";
import { db } from "../../config/db.js";
import { env } from "../../config/env.js";
import { hashPassword } from "../../security/password.js";
import { generateSessionToken, hashToken } from "../../security/sessionToken.js";
import { idempotencyKeyFor, loadEmailConfig, sendCaregiverAlreadyRegisteredEmail, sendCaregiverSignupVerificationEmail } from "../email/email.service.js";
import { verifyTurnstile } from "./turnstile.js";

/**
 * ETNARA Perfil Profesional · PR 1 (migración 190): autorregistro gratuito del cuidador.
 * Toda alta pasa por app_caregiver_signup_request / app_caregiver_signup_complete (SECURITY DEFINER): el runtime no
 * tiene permisos sobre las tablas de solicitudes, interruptores ni versiones legales. Nunca se crea una organización,
 * una membresía ni un rol. Nunca se registra el correo, el token ni la dirección de red.
 */

export class SignupDisabledError extends Error { constructor() { super("SIGNUP_DISABLED"); this.name = "SignupDisabledError"; } }
export class SignupUnavailableError extends Error { constructor() { super("SIGNUP_UNAVAILABLE"); this.name = "SignupUnavailableError"; } }
export class InvalidSignupTokenError extends Error { constructor() { super("INVALID_SIGNUP_TOKEN"); this.name = "InvalidSignupTokenError"; } }
export class LegalVersionMismatchError extends Error { constructor() { super("LEGAL_VERSION_MISMATCH"); this.name = "LegalVersionMismatchError"; } }
export class AccountExistsError extends Error { constructor() { super("ACCOUNT_EXISTS"); this.name = "AccountExistsError"; } }
export class InvalidSignupDataError extends Error { constructor() { super("INVALID_SIGNUP_DATA"); this.name = "InvalidSignupDataError"; } }

export async function isSignupEnabled(): Promise<boolean> {
  const r = await sql<{ enabled: boolean }>`SELECT public.app_platform_feature_enabled('CAREGIVER_PROFILE_SIGNUP') AS enabled`.execute(db);
  return r.rows[0]?.enabled === true;
}

export interface LegalVersions {
  terms: string | null; privacy: string | null; marketing: string | null;
  termsUrl: string | null; privacyUrl: string | null; marketingUrl: string | null;
}

/** Lee versiones vigentes aprobadas y su dirección publicada (196: aprobada ⇒ publicada). */
export const LEGAL_VERSIONS_SQL = sql<{ terms: string | null; privacy: string | null; marketing: string | null; terms_url: string | null; privacy_url: string | null; marketing_url: string | null }>`
    SELECT public.app_caregiver_approved_legal_version('TERMS') AS terms,
           public.app_caregiver_approved_legal_version('PRIVACY') AS privacy,
           public.app_caregiver_approved_legal_version('MARKETING') AS marketing,
           public.app_caregiver_approved_legal_url('TERMS') AS terms_url,
           public.app_caregiver_approved_legal_url('PRIVACY') AS privacy_url,
           public.app_caregiver_approved_legal_url('MARKETING') AS marketing_url`;

export function toLegalVersions(row: { terms: string | null; privacy: string | null; marketing: string | null; terms_url: string | null; privacy_url: string | null; marketing_url: string | null } | undefined): LegalVersions {
  return {
    terms: row?.terms ?? null, privacy: row?.privacy ?? null, marketing: row?.marketing ?? null,
    termsUrl: row?.terms_url ?? null, privacyUrl: row?.privacy_url ?? null, marketingUrl: row?.marketing_url ?? null,
  };
}

/** Versiones vigentes con aprobación legal y su documento publicado (NULL mientras no la tengan). La base valida al aceptar. */
export async function currentLegalVersions(): Promise<LegalVersions> {
  const r = await LEGAL_VERSIONS_SQL.execute(db);
  return toLegalVersions(r.rows[0]);
}

/** La configuración obligatoria existe (Turnstile y huella de origen). Sin ella, el registro falla cerrado. */
export function signupConfigured(): boolean {
  return Boolean(env.TURNSTILE_SECRET_KEY && env.CAREGIVER_SIGNUP_HMAC_SECRET);
}

function originHmac(ip: string | undefined): string | null {
  if (!ip || !env.CAREGIVER_SIGNUP_HMAC_SECRET) return null;
  return createHmac("sha256", env.CAREGIVER_SIGNUP_HMAC_SECRET).update(`caregiver-signup-origin:${ip}`).digest("hex");
}

function logFailure(stage: string, error: unknown): void {
  const e = error as { name?: string; code?: string };
  console.error("Caregiver signup request failed", { stage, name: e?.name ?? "Error", code: typeof e?.code === "string" ? e.code : undefined });
}

/**
 * Trabajo de una solicitud de alta, SIEMPRE después de responder al cliente (misma respuesta y mismo tiempo exista o
 * no la cuenta). Turnstile inválido o ausente: se descarta sin registrar nada.
 */
export async function processSignupRequest(email: string, turnstileToken: string | undefined, ip: string | undefined): Promise<void> {
  try {
    const human = await verifyTurnstile(env.TURNSTILE_SECRET_KEY, turnstileToken, ip);
    if (!human) { console.warn("Caregiver signup request discarded", { reason: "TURNSTILE_FAILED" }); return; }
    const { rawToken, tokenHash } = generateSessionToken();
    const r = await sql<{ outcome: string }>`
      SELECT public.app_caregiver_signup_request(${email}, ${tokenHash}, ${originHmac(ip)}) AS outcome`.execute(db);
    const outcome = r.rows[0]?.outcome;
    const config = loadEmailConfig();
    // R07-RESTO: one key per request, derived from its single-use token (never the token itself).
    const idempotencyKey = idempotencyKeyFor("caregiver-signup", rawToken);
    if (outcome === "NEW") {
      const delivery = await sendCaregiverSignupVerificationEmail(email, rawToken, config, idempotencyKey);
      if (delivery.status !== "sent") console.error("Caregiver signup email delivery failed", { kind: "VERIFY", error: delivery.error });
    } else if (outcome === "EXISTING") {
      const delivery = await sendCaregiverAlreadyRegisteredEmail(email, config, idempotencyKey);
      if (delivery.status !== "sent") console.error("Caregiver signup email delivery failed", { kind: "EXISTING", error: delivery.error });
    } else {
      console.warn("Caregiver signup request not processed", { reason: outcome === "THROTTLED" ? "THROTTLED" : "DISABLED" });
    }
  } catch (error) {
    logFailure("request", error);
  }
}

export interface SignupCompleteInput {
  token: string; password: string; displayName: string; residenceMunicipality: string; termsVersion: string; privacyVersion: string;
}

/** Crea la cuenta (usuario + perfil de cuidador sin organización). No inicia sesión: se entra por el login actual. */
export async function completeSignup(input: SignupCompleteInput): Promise<void> {
  const passwordHash = await hashPassword(input.password);
  try {
    await sql`
      SELECT public.app_caregiver_signup_complete(
        ${hashToken(input.token)}, ${passwordHash}, ${input.displayName.trim()}, ${input.residenceMunicipality},
        ${input.termsVersion}, ${input.privacyVersion}) AS user_id`.execute(db);
  } catch (error) {
    const message = (error as { message?: string })?.message ?? "";
    if (message.includes("SIGNUP_DISABLED")) throw new SignupDisabledError();
    if (message.includes("INVALID_SIGNUP_TOKEN")) throw new InvalidSignupTokenError();
    if (message.includes("LEGAL_VERSION_MISMATCH")) throw new LegalVersionMismatchError();
    if (message.includes("ACCOUNT_EXISTS")) throw new AccountExistsError();
    if (message.includes("INVALID_SIGNUP_DATA")) throw new InvalidSignupDataError();
    throw error;
  }
}
