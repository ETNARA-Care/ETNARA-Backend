import { createHash } from "node:crypto";
/**
 * Transactional email delivery via Resend.
 * Uses RESEND_API_KEY for authentication without exposing the key value.
 * Configuration variables control sender and base URL; email provider
 * failures do not corrupt invitation state (email is best-effort).
 */

import { createHash } from "node:crypto";

export interface EmailDeliveryResult {
  status: "sent" | "failed";
  messageId?: string;
  error?: string;
  /**
   * 3B-1 (R-07): what the provider's answer means for the caller.
   * - "sent": accepted (2xx with an id).
   * - "rejected": definitely not sent (not configured, 400/401/403/404/422/429…): safe to release and retry.
   * - "ambiguous": it may have been sent (5xx, timeout, cut connection, 409 concurrent_idempotent_requests,
   *   2xx without an id): keep any reservation; a retry must reuse the same Idempotency-Key and body.
   * - "mismatch": 409 invalid_idempotent_request (same key, different body): a programming error; never retried.
   */
  outcome?: EmailOutcome;
}

export type EmailOutcome = "sent" | "rejected" | "ambiguous" | "mismatch";

/** Resend calls never hang a request: they are cut after this long (3B-1, R-07). */
export const RESEND_TIMEOUT_MS = 10_000;
const RESEND_URL = "https://api.resend.com/emails";

/** Resend keeps an Idempotency-Key 24 h; it must be 1–256 characters. Never carries personal data. */
export function idempotencyKeyFor(kind: string, secretMaterial: string): string {
  return `${kind}/${createHash("sha256").update(`etnara-email-idem:${kind}:${secretMaterial}`).digest("hex").slice(0, 40)}`;
}

/**
 * One POST to Resend with a time limit and, when given, an Idempotency-Key. Classifies the answer
 * (see EmailDeliveryResult.outcome). Never logs the address, the body or the key.
 */
export async function postResendEmail(
  body: { from: string; to: string; subject: string; html: string },
  config: EmailConfig,
  opts: { idempotencyKey?: string; timeoutMs?: number } = {}
): Promise<EmailDeliveryResult> {
  if (!config.apiKey) return { status: "failed", error: "EMAIL_NOT_CONFIGURED", outcome: "rejected" };
  const headers: Record<string, string> = { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" };
  if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;
  let response: Response;
  try {
    response = await fetch(RESEND_URL, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? RESEND_TIMEOUT_MS),
    });
  } catch (error) {
    // Timeout or connection error: the request may have reached Resend.
    return { status: "failed", error: error instanceof Error ? error.message : String(error), outcome: "ambiguous" };
  }
  if (response.ok) {
    let id: string | undefined;
    try { id = ((await response.json()) as { id?: string }).id; } catch { id = undefined; }
    return id ? { status: "sent", messageId: id, outcome: "sent" } : { status: "failed", error: "INVALID_RESPONSE", outcome: "ambiguous" };
  }
  const error = `HTTP ${response.status}`;
  if (response.status === 409) {
    let name = "";
    try { name = String(((await response.json()) as { name?: unknown }).name ?? ""); } catch { name = ""; }
    if (name === "invalid_idempotent_request") return { status: "failed", error: "IDEMPOTENCY_MISMATCH", outcome: "mismatch" };
    return { status: "failed", error, outcome: "ambiguous" };
  }
  if (response.status >= 500) return { status: "failed", error, outcome: "ambiguous" };
  return { status: "failed", error, outcome: "rejected" };
}

/**
 * R07-RESTO: one POST with a time limit and an Idempotency-Key and, if the answer is ambiguous (it may have been sent),
 * ONE immediate retry with the SAME key and the SAME body. Resend answers a repeated key with the first result and
 * does not send again, so the retry can never produce a second email. Worst case: 2 × the time limit.
 * A definitive rejection or a key mismatch is never retried. Never called inside a database transaction.
 */
export async function postResendEmailConfirmed(
  body: { from: string; to: string; subject: string; html: string },
  config: EmailConfig,
  idempotencyKey: string,
  opts: { timeoutMs?: number } = {}
): Promise<EmailDeliveryResult> {
  const first = await postResendEmail(body, config, { idempotencyKey, timeoutMs: opts.timeoutMs });
  if (first.outcome !== "ambiguous") return first;
  return postResendEmail(body, config, { idempotencyKey, timeoutMs: opts.timeoutMs });
}

export interface OrganizationAdminInvitationEmail {
  recipientEmail: string;
  organizationName: string;
  activationToken: string;
  invitedByEmail: string;
  /** Defaults to administrator; agencies can also invite supervisors. */
  staffRole?: "ORGANIZATION_ADMIN" | "SUPERVISOR";
}

export interface EmailConfig {
  apiKey: string | undefined;
  senderEmail: string;
  senderName: string;
  activationBaseUrl: string;
}

export function loadEmailConfig(): EmailConfig {
  const apiKey = process.env.RESEND_API_KEY;
  const senderEmail = process.env.EMAIL_SENDER_ADDRESS || "invitations@etnara.care";
  const senderName = process.env.EMAIL_SENDER_NAME || "ETNARA Care";
  const activationBaseUrl = process.env.ACTIVATION_BASE_URL || "https://app.etnara.care";

  return { apiKey, senderEmail, senderName, activationBaseUrl };
}

export async function sendOrganizationAdminInvitationEmail(
  payload: OrganizationAdminInvitationEmail,
  config: EmailConfig
): Promise<EmailDeliveryResult> {
  if (!config.apiKey) {
    console.warn(
      "RESEND_API_KEY not configured; organization admin invitation email skipped"
    );
    return {
      status: "failed",
      error: "EMAIL_NOT_CONFIGURED",
    };
  }

  const activationLink = `${config.activationBaseUrl}/invite/organization-admin?token=${encodeURIComponent(payload.activationToken)}`;

  const htmlContent = `
<html>
  <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.5; color: #333;">
    <div style="max-width: 600px; margin: 0 auto; padding: 20px;">
      <h1>${config.senderName}</h1>
      <p>Hola,</p>
      <p>${payload.staffRole === "SUPERVISOR" ? `Has sido invitado como supervisor de una organización en ${config.senderName}.` : `Has sido invitado a administrar una organización en ${config.senderName}.`}</p>
      <p><strong>Organización:</strong> ${escapeHtml(payload.organizationName)}</p>
      <p><strong>Invitado por:</strong> ${escapeHtml(payload.invitedByEmail)}</p>
      <p>Este token de invitación expira en 7 días.</p>
      <p>
        <a href="${escapeHtml(activationLink)}" style="display: inline-block; padding: 10px 20px; background-color: #007bff; color: white; text-decoration: none; border-radius: 4px;">
          Aceptar invitación
        </a>
      </p>
      <p>Si el botón anterior no funciona, copia y pega este enlace en tu navegador:</p>
      <p><code>${escapeHtml(activationLink)}</code></p>
      <hr style="border: none; border-top: 1px solid #eee; margin: 20px 0;" />
      <p style="font-size: 12px; color: #999;">
        Si no esperabas esta invitación, puedes ignorar este correo de forma segura.
      </p>
    </div>
  </body>
</html>
`.trim();

  // 3B-1: time limit and an Idempotency-Key derived from the activation token (never the token itself).
  const result = await postResendEmail({
    from: `${config.senderName} <${config.senderEmail}>`,
    to: payload.recipientEmail,
    subject: payload.staffRole === "SUPERVISOR" ? `Invitación de supervisor en ${config.senderName}` : `Invitación de administrador en ${config.senderName}`,
    html: htmlContent,
  }, config, { idempotencyKey: idempotencyKeyFor("invitation", payload.activationToken) });
  if (result.status !== "sent") {
    if (result.error?.startsWith("HTTP ")) console.error("Resend API error", { status: Number(result.error.slice(5)) });
    else console.error("Email delivery failed", { message: result.error });
  }
  return result;
}

function escapeHtml(text: string): string {
  const map: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  return text.replace(/[&<>"']/g, (c) => map[c] || c);
}


export async function sendPasswordResetEmail(
  recipientEmail: string,
  resetToken: string,
  config: EmailConfig
): Promise<EmailDeliveryResult> {
  if (!config.apiKey) return { status: "failed", error: "EMAIL_NOT_CONFIGURED" };
  const resetLink = `${config.activationBaseUrl}/reset-password?token=${encodeURIComponent(resetToken)}`;
  const html = `<html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;line-height:1.5;color:#333"><div style="max-width:600px;margin:0 auto;padding:20px"><h1>${escapeHtml(config.senderName)}</h1><p>Recibimos una solicitud para establecer o cambiar tu contraseña.</p><p><a href="${escapeHtml(resetLink)}">Establecer contraseña</a></p><p>Este enlace expira en 30 minutos y solo puede utilizarse una vez.</p><p>Si no solicitaste este cambio, ignora este correo.</p></div></body></html>`;
  // 3B-1: time limit and an Idempotency-Key derived from the reset token (never the token itself).
  return postResendEmail({
    from: `${config.senderName} <${config.senderEmail}>`,
    to: recipientEmail,
    subject: `Establece tu contraseña de ${config.senderName}`,
    html,
  }, config, { idempotencyKey: idempotencyKeyFor("password-reset", resetToken) });
}

/**
 * Código de verificación para firmar un documento contractual (módulo contractual, Etapa 2).
 * Solo el código, la agencia y el documento: ningún dato de residentes ni del personal.
 */
export async function sendContractSignatureCodeEmail(
  payload: { recipientEmail: string; code: string; organizationName: string; documentTitle: string; versionLabel: string },
  config: EmailConfig,
  idempotencyKey: string
): Promise<EmailDeliveryResult> {
  if (!config.apiKey) return { status: "failed", error: "EMAIL_NOT_CONFIGURED", outcome: "rejected" };
  const html = `<html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;line-height:1.5;color:#333"><div style="max-width:600px;margin:0 auto;padding:20px"><h1>${escapeHtml(config.senderName)}</h1><p>Tu código para firmar <strong>${escapeHtml(payload.documentTitle)}</strong> (versión ${escapeHtml(payload.versionLabel)}) en nombre de <strong>${escapeHtml(payload.organizationName)}</strong> es:</p><p style="font-size:28px;letter-spacing:6px;font-weight:bold">${escapeHtml(payload.code)}</p><p>Vence en 10 minutos y solo puede usarse una vez. Nadie de ETNARA te lo pedirá.</p><p>Si no estás firmando un documento en este momento, no lo compartas y avisa a soporte.</p></div></body></html>`;
  // R07-RESTO: time limit, Idempotency-Key (derived from the challenge, never the code) and one safe retry.
  return postResendEmailConfirmed({
    from: `${config.senderName} <${config.senderEmail}>`,
    to: payload.recipientEmail,
    subject: `Tu código para firmar en ${config.senderName}`,
    html,
  }, config, idempotencyKey);
}

/**
 * ETNARA Perfil Profesional (190): correos del autorregistro gratuito de cuidadores. Solo el enlace y textos fijos;
 * ningún dato de organizaciones, pacientes ni residentes. El token viaja solo en el enlace y nunca se registra.
 */
async function sendResendEmail(recipientEmail: string, subject: string, html: string, config: EmailConfig, idempotencyKey: string): Promise<EmailDeliveryResult> {
  if (!config.apiKey) return { status: "failed", error: "EMAIL_NOT_CONFIGURED", outcome: "rejected" };
  // R07-RESTO: time limit, Idempotency-Key and one safe retry (same key and body).
  return postResendEmailConfirmed({ from: `${config.senderName} <${config.senderEmail}>`, to: recipientEmail, subject, html }, config, idempotencyKey);
}

const caregiverEmailShell = (config: EmailConfig, body: string) =>
  `<html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;line-height:1.5;color:#333"><div style="max-width:600px;margin:0 auto;padding:20px"><h1>${escapeHtml(config.senderName)}</h1>${body}</div></body></html>`;

export async function sendCaregiverSignupVerificationEmail(
  recipientEmail: string,
  signupToken: string,
  config: EmailConfig,
  idempotencyKey: string
): Promise<EmailDeliveryResult> {
  const link = `${config.activationBaseUrl}/cuidadores/registro/verificar?token=${encodeURIComponent(signupToken)}`;
  const html = caregiverEmailShell(config,
    `<p>Recibimos una solicitud para crear tu cuenta gratuita de cuidador en ETNARA Perfil Profesional.</p>` +
    `<p><a href="${escapeHtml(link)}">Confirmar mi correo y crear mi cuenta</a></p>` +
    `<p>Este enlace expira en 24 horas y solo puede utilizarse una vez.</p>` +
    `<p>Si no solicitaste esta cuenta, ignora este correo: no se creará nada.</p>`);
  return sendResendEmail(recipientEmail, `Confirma tu correo en ${config.senderName}`, html, config, idempotencyKey);
}

export async function sendCaregiverAlreadyRegisteredEmail(
  recipientEmail: string,
  config: EmailConfig,
  idempotencyKey: string
): Promise<EmailDeliveryResult> {
  const loginLink = `${config.activationBaseUrl}/login`;
  const resetLink = `${config.activationBaseUrl}/forgot-password`;
  const html = caregiverEmailShell(config,
    `<p>Recibimos una solicitud para crear una cuenta con este correo, pero ya tienes una cuenta en ${escapeHtml(config.senderName)}.</p>` +
    `<p>No creamos una cuenta nueva. Puedes <a href="${escapeHtml(loginLink)}">iniciar sesión</a> o, si no recuerdas tu contraseña, <a href="${escapeHtml(resetLink)}">restablecerla</a>.</p>` +
    `<p>Si no hiciste esta solicitud, ignora este correo.</p>`);
  return sendResendEmail(recipientEmail, `Ya tienes una cuenta en ${config.senderName}`, html, config, idempotencyKey);
}

/**
 * Cartera del cuidador (191): aviso de vencimiento. Texto fijo y genérico: NUNCA el tipo de credencial, el nombre
 * del archivo, el emisor ni la fecha exacta (un correo puede leerlo otra persona). El detalle está dentro de la app.
 */
export type WalletExpiryThreshold = "60" | "30" | "7" | "EXPIRED";
export async function sendCaregiverCredentialExpiryEmail(
  recipientEmail: string,
  threshold: WalletExpiryThreshold,
  config: EmailConfig,
  idempotencyKey: string
): Promise<EmailDeliveryResult> {
  const walletLink = `${config.activationBaseUrl}/cuidadores/cartera`;
  const when = threshold === "EXPIRED" ? "ya venció" : `vence en ${threshold} días o menos`;
  const html = caregiverEmailShell(config,
    `<p>Una de las credenciales de tu cartera en ${escapeHtml(config.senderName)} ${when}.</p>` +
    `<p><a href="${escapeHtml(walletLink)}">Entra a tu cartera</a> para revisarla y subir la versión vigente.</p>` +
    `<p>Por tu privacidad, este correo no incluye el nombre del documento.</p>`);
  const subject = threshold === "EXPIRED" ? "Una credencial de tu cartera venció" : "Una credencial de tu cartera vence pronto";
  return sendResendEmail(recipientEmail, subject, html, config, idempotencyKey);
}

/**
 * DUET-B-004 (verificación A, O-1): correos del segundo factor. Solo textos fijos y, en el
 * primero, el código de un solo uso; nunca el secreto de la app ni códigos de recuperación.
 */
export type MfaAccountEmail = { kind: "email_code"; code: string; minutes: number; method?: "app" | "passkey" } | { kind: "enabled" } | { kind: "replaced" } | { kind: "disabled" }
  // 3B-P: notices about passkeys (never the device name or any key data).
  | { kind: "passkey_added"; pending: boolean } | { kind: "passkey_removed" };

export function renderMfaAccountEmail(mail: MfaAccountEmail, senderName = "ETNARA Care"): { subject: string; html: string; text: string } {
  const warn = "Si no fuiste tú, cambia tu contraseña de inmediato y avisa a soporte. Nadie de ETNARA te pedirá este código.";
  if (mail.kind === "email_code") {
    const how = mail.method === "passkey" ? "llave de acceso" : "app autenticadora";
    const text = `Alguien con tu contraseña está activando la verificación en dos pasos (${how}) en tu cuenta de ${senderName}. Tu código de correo es ${mail.code}. Vence en ${mail.minutes} minutos y solo sirve una vez. ${warn}`;
    const html = caregiverEmailShellFor(senderName,
      `<p>Alguien con tu contraseña está activando la verificación en dos pasos (${how}) en tu cuenta.</p>` +
      `<p>Tu código de correo es:</p><p style="font-size:28px;letter-spacing:6px;font-weight:bold">${escapeHtml(mail.code)}</p>` +
      `<p>Vence en ${mail.minutes} minutos y solo sirve una vez.</p><p>${escapeHtml(warn)}</p>`);
    return { subject: `Tu código para activar la verificación en dos pasos en ${senderName}`, html, text };
  }
  if (mail.kind === "passkey_added" || mail.kind === "passkey_removed") {
    const plain = warn.replace(" Nadie de ETNARA te pedirá este código.", "");
    const line = mail.kind === "passkey_removed" ? "se quitó una llave de acceso"
      : mail.pending ? "se registró una llave de acceso nueva, pendiente de aprobación por otra persona de ETNARA" : "se añadió una llave de acceso nueva";
    const subject = mail.kind === "passkey_removed" ? `Se quitó una llave de acceso de tu cuenta de ${senderName}` : `Nueva llave de acceso en tu cuenta de ${senderName}`;
    const text = `En tu cuenta de ${senderName} ${line}. ${plain}`;
    const html = caregiverEmailShellFor(senderName, `<p>En tu cuenta ${escapeHtml(line)}.</p><p>Si fuiste tú, no tienes que hacer nada.</p><p>${escapeHtml(plain)}</p>`);
    return { subject, html, text };
  }
  const what = mail.kind === "enabled" ? "se activó" : mail.kind === "replaced" ? "se cambió la app de" : "se desactivó";
  const text = `En tu cuenta de ${senderName} ${what} la verificación en dos pasos (app autenticadora). ${warn.replace(" Nadie de ETNARA te pedirá este código.", "")}`;
  const html = caregiverEmailShellFor(senderName,
    `<p>En tu cuenta ${what} la verificación en dos pasos (app autenticadora).</p>` +
    `<p>Si fuiste tú, no tienes que hacer nada.</p><p>${escapeHtml(warn.replace(" Nadie de ETNARA te pedirá este código.", ""))}</p>`);
  const subject = mail.kind === "enabled" ? `Se activó la verificación en dos pasos en ${senderName}`
    : mail.kind === "replaced" ? `Se cambió la app de verificación en dos pasos en ${senderName}`
    : `Se desactivó la verificación en dos pasos en ${senderName}`;
  return { subject, html, text };
}

function caregiverEmailShellFor(senderName: string, body: string): string {
  return `<html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;line-height:1.5;color:#333"><div style="max-width:600px;margin:0 auto;padding:20px"><h1>${escapeHtml(senderName)}</h1>${body}</div></body></html>`;
}

export async function sendMfaAccountEmail(recipientEmail: string, mail: MfaAccountEmail, config: EmailConfig, idempotencyKey?: string): Promise<EmailDeliveryResult> {
  const { subject, html } = renderMfaAccountEmail(mail, config.senderName);
  return postResendEmail({ from: `${config.senderName} <${config.senderEmail}>`, to: recipientEmail, subject, html }, config, { idempotencyKey });
}

// ------------------------------------------------------------------------------------------------------------------
// DUET-B-025: family and caregiver access invitations travel ONLY to the invited address. The manager who invites
// never receives the token, so activating the account requires control of that mailbox.
// Sent after the transaction commits, with a time limit and an idempotency key derived from the token (a retry of the
// same token never sends twice). When main's R-07 helper (postResendEmail) is in this branch, this uses it instead.
// ------------------------------------------------------------------------------------------------------------------
export const ACCESS_INVITATION_EMAIL_TIMEOUT_MS = 10_000;

export interface AccessInvitationEmail {
  recipientEmail: string;
  organizationName: string;
  invitationType: "worker" | "family";
  activationToken: string;
}

export function accessInvitationActivationLink(token: string, config: EmailConfig): string {
  return `${config.activationBaseUrl.replace(/\/+$/, "")}/activate#token=${encodeURIComponent(token)}`;
}

export async function sendAccessInvitationEmail(
  payload: AccessInvitationEmail,
  config: EmailConfig,
  timeoutMs = ACCESS_INVITATION_EMAIL_TIMEOUT_MS
): Promise<EmailDeliveryResult> {
  if (!config.apiKey) return { status: "failed", error: "EMAIL_NOT_CONFIGURED" };
  const link = accessInvitationActivationLink(payload.activationToken, config);
  const what = payload.invitationType === "family" ? "acceder como familiar" : "acceder como cuidador o cuidadora";
  const html = `
<html>
  <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.5; color: #333;">
    <div style="max-width: 600px; margin: 0 auto; padding: 20px;">
      <h1>${escapeHtml(config.senderName)}</h1>
      <p>Hola,</p>
      <p>${escapeHtml(payload.organizationName)} te invita a ${what} en ${escapeHtml(config.senderName)}.</p>
      <p>Para activar tu cuenta, abre este enlace y elige tu contraseña. Caduca en 7 días y solo sirve una vez.</p>
      <p><a href="${escapeHtml(link)}" style="display: inline-block; padding: 10px 20px; background-color: #007bff; color: white; text-decoration: none; border-radius: 4px;">Activar mi cuenta</a></p>
      <p>Si el botón no funciona, copia este enlace en tu navegador:</p>
      <p><code>${escapeHtml(link)}</code></p>
      <hr style="border: none; border-top: 1px solid #eee; margin: 20px 0;" />
      <p style="font-size: 12px; color: #999;">Si no esperabas esta invitación, ignora este correo: nadie podrá activar la cuenta sin este enlace.</p>
    </div>
  </body>
</html>`.trim();
  const idempotencyKey = `access-invitation-${createHash("sha256").update(`etnara-access-invitation:${payload.activationToken}`).digest("hex").slice(0, 48)}`;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
      body: JSON.stringify({
        from: `${config.senderName} <${config.senderEmail}>`,
        to: payload.recipientEmail,
        subject: `Invitación a ${config.senderName}`,
        html,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      console.error("Access invitation email: provider error", { status: response.status });
      return { status: "failed", error: `HTTP ${response.status}` };
    }
    const result = (await response.json()) as { id?: string };
    return result.id ? { status: "sent", messageId: result.id } : { status: "failed", error: "INVALID_RESPONSE" };
  } catch (error) {
    const name = error instanceof Error ? error.name : "Error";
    console.error("Access invitation email: delivery failed", { name });
    return { status: "failed", error: name === "TimeoutError" ? "TIMEOUT" : "DELIVERY_FAILED" };
  }
}
