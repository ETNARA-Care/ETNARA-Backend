import { appendFile } from "node:fs/promises";
import { env } from "../../config/env.js";
import { loadEmailConfig, renderMfaAccountEmail, sendMfaAccountEmail, type MfaAccountEmail } from "../email/email.service.js";

/**
 * DUET-B-004 (verificación A, O-1): transporte de los correos del segundo factor.
 *
 * - "resend" (por defecto): el mismo proveedor que ya usan las invitaciones (RESEND_API_KEY).
 * - "capture": SOLO laboratorio y pruebas. Escribe cada correo como una línea JSON en
 *   MFA_EMAIL_CAPTURE_FILE en vez de enviarlo. La API no arranca con "capture" en producción.
 * - Las pruebas en proceso pueden sustituirlo con setMfaMailerForTests().
 *
 * Nunca registra el destinatario ni el código en los logs.
 */
export type MfaMailer = (to: string, mail: MfaAccountEmail) => Promise<boolean>;

if (env.MFA_EMAIL_TRANSPORT === "capture") {
  if (env.NODE_ENV === "production") throw new Error("MFA_EMAIL_TRANSPORT=capture is not allowed in production");
  if (!env.MFA_EMAIL_CAPTURE_FILE) throw new Error("MFA_EMAIL_TRANSPORT=capture requires MFA_EMAIL_CAPTURE_FILE");
}

let override: MfaMailer | null = null;

/** Replaces the transport in tests (null restores the configured one). */
export function setMfaMailerForTests(mailer: MfaMailer | null): void {
  override = mailer;
}

/** True when a transport exists that can deliver the email code (needed before MFA_ENFORCEMENT=on). */
export function mfaMailerAvailable(): boolean {
  if (override) return true;
  if (env.MFA_EMAIL_TRANSPORT === "capture") return true;
  return !!loadEmailConfig().apiKey;
}

export async function sendMfaMail(to: string, mail: MfaAccountEmail): Promise<boolean> {
  if (override) return override(to, mail);
  if (env.MFA_EMAIL_TRANSPORT === "capture") {
    const rendered = renderMfaAccountEmail(mail);
    await appendFile(env.MFA_EMAIL_CAPTURE_FILE!, JSON.stringify({ at: new Date().toISOString(), to, kind: mail.kind, subject: rendered.subject, text: rendered.text }) + "\n", { mode: 0o600 });
    return true;
  }
  const result = await sendMfaAccountEmail(to, mail, loadEmailConfig());
  if (result.status !== "sent") console.warn("MFA email not delivered", { kind: mail.kind, error: result.error === "EMAIL_NOT_CONFIGURED" ? result.error : "SEND_FAILED" });
  return result.status === "sent";
}
