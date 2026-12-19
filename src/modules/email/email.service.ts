import { createHash } from "node:crypto";
/**
 * Transactional email delivery via Resend.
 * Uses RESEND_API_KEY for authentication without exposing the key value.
 * Configuration variables control sender and base URL; email provider
 * failures do not corrupt invitation state (email is best-effort).
 */

export interface EmailDeliveryResult {
  status: "sent" | "failed";
  messageId?: string;
  error?: string;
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

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: `${config.senderName} <${config.senderEmail}>`,
        to: payload.recipientEmail,
        subject: payload.staffRole === "SUPERVISOR" ? `Invitación de supervisor en ${config.senderName}` : `Invitación de administrador en ${config.senderName}`,
        html: htmlContent,
      }),
    });

    if (!response.ok) {
      console.error("Resend API error", { status: response.status });
      return {
        status: "failed",
        error: `HTTP ${response.status}`,
      };
    }

    const result = await response.json() as { id?: string };
    if (!result.id) {
      console.error("Resend response missing message id");
      return {
        status: "failed",
        error: "INVALID_RESPONSE",
      };
    }

    return {
      status: "sent",
      messageId: result.id,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("Email delivery failed", { message });
    return {
      status: "failed",
      error: message,
    };
  }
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
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: `${config.senderName} <${config.senderEmail}>`,
        to: recipientEmail,
        subject: `Establece tu contraseña de ${config.senderName}`,
        html,
      }),
    });
    if (!response.ok) return { status: "failed", error: `HTTP ${response.status}` };
    const result = await response.json() as { id?: string };
    return result.id ? { status: "sent", messageId: result.id } : { status: "failed", error: "INVALID_RESPONSE" };
  } catch (error) {
    return { status: "failed", error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Código de verificación para firmar un documento contractual (módulo contractual, Etapa 2).
 * Solo el código, la agencia y el documento: ningún dato de residentes ni del personal.
 */
export async function sendContractSignatureCodeEmail(
  payload: { recipientEmail: string; code: string; organizationName: string; documentTitle: string; versionLabel: string },
  config: EmailConfig
): Promise<EmailDeliveryResult> {
  if (!config.apiKey) return { status: "failed", error: "EMAIL_NOT_CONFIGURED" };
  const html = `<html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;line-height:1.5;color:#333"><div style="max-width:600px;margin:0 auto;padding:20px"><h1>${escapeHtml(config.senderName)}</h1><p>Tu código para firmar <strong>${escapeHtml(payload.documentTitle)}</strong> (versión ${escapeHtml(payload.versionLabel)}) en nombre de <strong>${escapeHtml(payload.organizationName)}</strong> es:</p><p style="font-size:28px;letter-spacing:6px;font-weight:bold">${escapeHtml(payload.code)}</p><p>Vence en 10 minutos y solo puede usarse una vez. Nadie de ETNARA te lo pedirá.</p><p>Si no estás firmando un documento en este momento, no lo compartas y avisa a soporte.</p></div></body></html>`;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: `${config.senderName} <${config.senderEmail}>`,
        to: payload.recipientEmail,
        subject: `Tu código para firmar en ${config.senderName}`,
        html,
      }),
    });
    if (!response.ok) return { status: "failed", error: `HTTP ${response.status}` };
    const result = await response.json() as { id?: string };
    return result.id ? { status: "sent", messageId: result.id } : { status: "failed", error: "INVALID_RESPONSE" };
  } catch (error) {
    return { status: "failed", error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * ETNARA Perfil Profesional (190): correos del autorregistro gratuito de cuidadores. Solo el enlace y textos fijos;
 * ningún dato de organizaciones, pacientes ni residentes. El token viaja solo en el enlace y nunca se registra.
 */
async function sendResendEmail(recipientEmail: string, subject: string, html: string, config: EmailConfig): Promise<EmailDeliveryResult> {
  if (!config.apiKey) return { status: "failed", error: "EMAIL_NOT_CONFIGURED" };
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: `${config.senderName} <${config.senderEmail}>`, to: recipientEmail, subject, html }),
    });
    if (!response.ok) return { status: "failed", error: `HTTP ${response.status}` };
    const result = await response.json() as { id?: string };
    return result.id ? { status: "sent", messageId: result.id } : { status: "failed", error: "INVALID_RESPONSE" };
  } catch (error) {
    return { status: "failed", error: error instanceof Error ? error.message : String(error) };
  }
}

const caregiverEmailShell = (config: EmailConfig, body: string) =>
  `<html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;line-height:1.5;color:#333"><div style="max-width:600px;margin:0 auto;padding:20px"><h1>${escapeHtml(config.senderName)}</h1>${body}</div></body></html>`;

export async function sendCaregiverSignupVerificationEmail(
  recipientEmail: string,
  signupToken: string,
  config: EmailConfig
): Promise<EmailDeliveryResult> {
  const link = `${config.activationBaseUrl}/cuidadores/registro/verificar?token=${encodeURIComponent(signupToken)}`;
  const html = caregiverEmailShell(config,
    `<p>Recibimos una solicitud para crear tu cuenta gratuita de cuidador en ETNARA Perfil Profesional.</p>` +
    `<p><a href="${escapeHtml(link)}">Confirmar mi correo y crear mi cuenta</a></p>` +
    `<p>Este enlace expira en 24 horas y solo puede utilizarse una vez.</p>` +
    `<p>Si no solicitaste esta cuenta, ignora este correo: no se creará nada.</p>`);
  return sendResendEmail(recipientEmail, `Confirma tu correo en ${config.senderName}`, html, config);
}

export async function sendCaregiverAlreadyRegisteredEmail(
  recipientEmail: string,
  config: EmailConfig
): Promise<EmailDeliveryResult> {
  const loginLink = `${config.activationBaseUrl}/login`;
  const resetLink = `${config.activationBaseUrl}/forgot-password`;
  const html = caregiverEmailShell(config,
    `<p>Recibimos una solicitud para crear una cuenta con este correo, pero ya tienes una cuenta en ${escapeHtml(config.senderName)}.</p>` +
    `<p>No creamos una cuenta nueva. Puedes <a href="${escapeHtml(loginLink)}">iniciar sesión</a> o, si no recuerdas tu contraseña, <a href="${escapeHtml(resetLink)}">restablecerla</a>.</p>` +
    `<p>Si no hiciste esta solicitud, ignora este correo.</p>`);
  return sendResendEmail(recipientEmail, `Ya tienes una cuenta en ${config.senderName}`, html, config);
}

/**
 * Cartera del cuidador (191): aviso de vencimiento. Texto fijo y genérico: NUNCA el tipo de credencial, el nombre
 * del archivo, el emisor ni la fecha exacta (un correo puede leerlo otra persona). El detalle está dentro de la app.
 */
export type WalletExpiryThreshold = "60" | "30" | "7" | "EXPIRED";
export async function sendCaregiverCredentialExpiryEmail(
  recipientEmail: string,
  threshold: WalletExpiryThreshold,
  config: EmailConfig
): Promise<EmailDeliveryResult> {
  const walletLink = `${config.activationBaseUrl}/cuidadores/cartera`;
  const when = threshold === "EXPIRED" ? "ya venció" : `vence en ${threshold} días o menos`;
  const html = caregiverEmailShell(config,
    `<p>Una de las credenciales de tu cartera en ${escapeHtml(config.senderName)} ${when}.</p>` +
    `<p><a href="${escapeHtml(walletLink)}">Entra a tu cartera</a> para revisarla y subir la versión vigente.</p>` +
    `<p>Por tu privacidad, este correo no incluye el nombre del documento.</p>`);
  const subject = threshold === "EXPIRED" ? "Una credencial de tu cartera venció" : "Una credencial de tu cartera vence pronto";
  return sendResendEmail(recipientEmail, subject, html, config);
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
