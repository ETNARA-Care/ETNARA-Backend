import { appendFile, readFile } from "node:fs/promises";
import { env } from "../../config/env.js";
import { loadEmailConfig, renderMfaAccountEmail, sendMfaAccountEmail, type EmailOutcome, type MfaAccountEmail } from "../email/email.service.js";

/**
 * DUET-B-004 (verificación A, O-1): transporte de los correos del segundo factor.
 *
 * - "resend" (por defecto): el mismo proveedor que ya usan las invitaciones (RESEND_API_KEY).
 * - "capture": SOLO laboratorio y pruebas. Escribe cada correo como una línea JSON en
 *   MFA_EMAIL_CAPTURE_FILE en vez de enviarlo. La API no arranca con "capture" en producción.
 *   Imita la idempotencia de Resend: una clave ya escrita no se vuelve a escribir.
 * - Las pruebas en proceso pueden sustituirlo con setMfaMailerForTests().
 *
 * 3B-1 (R-07): cada envío lleva una clave de idempotencia y devuelve un resultado clasificado
 * ("sent", "rejected", "ambiguous" o "mismatch"; ver email.service.ts).
 *
 * Nunca registra el destinatario, el código ni la clave en los logs.
 */
export type MfaMailOutcome = EmailOutcome;
export type MfaMailer = (to: string, mail: MfaAccountEmail, opts: { idempotencyKey: string }) => Promise<MfaMailOutcome>;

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

async function captureMail(to: string, mail: MfaAccountEmail, idempotencyKey: string): Promise<MfaMailOutcome> {
  const file = env.MFA_EMAIL_CAPTURE_FILE!;
  const seen = (await readFile(file, "utf8").catch(() => "")).split("\n").some((line) => line.includes(`"key":${JSON.stringify(idempotencyKey)}`));
  if (seen) return "sent";
  const rendered = renderMfaAccountEmail(mail);
  await appendFile(file, JSON.stringify({ at: new Date().toISOString(), to, kind: mail.kind, key: idempotencyKey, subject: rendered.subject, text: rendered.text }) + "\n", { mode: 0o600 });
  return "sent";
}

export async function sendMfaMail(to: string, mail: MfaAccountEmail, opts: { idempotencyKey: string }): Promise<MfaMailOutcome> {
  if (override) return override(to, mail, opts);
  if (env.MFA_EMAIL_TRANSPORT === "capture") return captureMail(to, mail, opts.idempotencyKey);
  const result = await sendMfaAccountEmail(to, mail, loadEmailConfig(), opts.idempotencyKey);
  const outcome = result.outcome ?? (result.status === "sent" ? "sent" : "rejected");
  if (outcome !== "sent") {
    const error = result.error === "EMAIL_NOT_CONFIGURED" ? "EMAIL_NOT_CONFIGURED" : outcome === "mismatch" ? "IDEMPOTENCY_MISMATCH" : outcome === "ambiguous" ? "SEND_UNCONFIRMED" : "SEND_REJECTED";
    console.warn("MFA email not delivered", { kind: mail.kind, error });
  }
  return outcome;
}
