import { z } from "zod";
import { OriginSecretConfigError, parseOriginSecrets } from "../security/originVerification.js";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z
    .string()
    .default("3000")
    .transform((val) => Number.parseInt(val, 10))
    .pipe(z.number().int().positive()),
  DATABASE_URL: z
    .string()
    .min(1, "DATABASE_URL is required")
    .refine((val) => val.startsWith("postgres://") || val.startsWith("postgresql://"), {
      message: "DATABASE_URL must be a valid postgres connection string",
    }),
  PGPOOL_MAX: z
    .string()
    .default("10")
    .transform((val) => Number.parseInt(val, 10))
    .pipe(z.number().int().positive()),
  SESSION_DURATION_HOURS: z
    .string()
    .default("12")
    .transform((val) => Number.parseInt(val, 10))
    .pipe(z.number().int().positive()),
  // Phase 12.4: caregiver-only accounts keep the session on the device for
  // up to 7 days so the app works where there is no signal.
  WORKER_SESSION_DURATION_HOURS: z
    .string()
    .default("168")
    .transform((val) => Number.parseInt(val, 10))
    .pipe(z.number().int().positive().max(168)),
  // DUET-A-004 / DUET-B-004: second factor (authenticator app). "on" makes it
  // mandatory for platform administration and ORGANIZATION_ADMIN; "off" keeps it
  // optional for everyone (accounts that enabled it still need it). Turn it on only
  // after the frontend with the code screens is live.
  MFA_ENFORCEMENT: z.enum(["off", "on"]).default("off"),
  // 32 random bytes, base64. Encrypts the authenticator secrets at rest.
  // Required when MFA_ENFORCEMENT=on (the app refuses to start without it).
  MFA_ENCRYPTION_KEY: z.string().min(1).optional(),
  // How the second-factor emails go out (code to prove the mailbox before adding an app,
  // notice when an app is added or removed). "resend" uses RESEND_API_KEY; "capture"
  // writes them to MFA_EMAIL_CAPTURE_FILE and is for the lab only (refused in production).
  MFA_EMAIL_TRANSPORT: z.enum(["resend", "capture"]).default("resend"),
  MFA_EMAIL_CAPTURE_FILE: z.string().min(1).optional(),
  // 3B (IC-3): comma-separated user ids allowed to turn the second factor on from their own account
  // while the voluntary rollout is limited. Empty (the default) = nobody can start a voluntary
  // enrollment (fails closed). Does not affect accounts that already have it, nor forced enrollment.
  MFA_PILOT_USER_IDS: z.string().default(""),
  // 3B-P (D-PK1, F10): the authenticator-app (TOTP) factor is switched off IN THE SERVER by default: its enrollment,
  // replacement and code proof answer 403 MFA_TOTP_DISABLED. Recovery codes keep working. Nobody is asked to install
  // an authentication app. The TOTP code stays in the repository, unused.
  MFA_TOTP_ENABLED: z.enum(["off", "on"]).default("off"),
  // Corrección M3 (auditoría A): esperas persistentes de inicio de sesión (por cuenta y global) apagadas por defecto.
  // Mientras el frontend no envíe X-ETNARA-Device, ningún navegador es "reconocido" y la espera global (300 fallos por
  // minuto → 5 s) alcanzaría también a los titulares. Encenderlas es una decisión explícita, después de publicar el
  // frontend que guarda y envía el token de dispositivo. El tope de correos de restablecimiento sigue siempre activo.
  AUTH_PERSISTENT_LIMITS: z.enum(["off", "on"]).default("off"),
  // 3B-P (D-PK2): passkeys are bound to this RP ID and accepted only from this exact origin. Both unset (default) →
  // every passkey route answers 503 MFA_PASSKEYS_NOT_CONFIGURED.
  WEBAUTHN_RP_ID: z.string().regex(/^[a-z0-9.-]{1,253}$/).optional(),
  WEBAUTHN_ORIGIN: z.string().regex(/^https:\/\/[a-z0-9.-]+$/).optional(),
  // Cloudflare Fase 0 · H14: extra exact https origins, comma-separated. https://app.etnaracare.com is
  // always allowed (src/security/cors.ts); nothing else is allowed by default.
  ALLOWED_ORIGIN: z.string().default(""),
  // Cloudflare Fase 0 · H18: origin check by secret header (src/security/originVerification.ts).
  // off (default) never refuses anything. report/enforce need ORIGIN_VERIFY_SECRETS.
  ORIGIN_VERIFY_MODE: z.enum(["off", "report", "enforce"]).default("off"),
  // One or two secrets (current,next) of 32-256 visible ASCII characters. Never logged.
  ORIGIN_VERIFY_SECRETS: z.string().optional().transform((value, ctx) => {
    try { return parseOriginSecrets(value); } catch (error) {
      ctx.addIssue({ code: "custom", message: error instanceof OriginSecretConfigError ? error.message : "invalid" });
      return z.NEVER;
    }
  }),
  // Cloudflare Fase 0 · H17: when set, /health/db needs `Authorization: Bearer <token>` (src/security/healthDbAccess.ts).
  HEALTH_DB_TOKEN: z.preprocess((v) => (v === "" ? undefined : v), z.string().min(32).max(512).optional()),
  STORAGE_ENDPOINT: z.string().url().optional(),
  STORAGE_REGION: z.string().min(1).optional(),
  STORAGE_BUCKET: z.string().min(1).optional(),
  STORAGE_ACCESS_KEY_ID: z.string().min(1).optional(),
  STORAGE_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  STORAGE_FORCE_PATH_STYLE: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  STORAGE_MAX_FILE_BYTES: z
    .string()
    .default("10485760")
    .transform((value) => Number.parseInt(value, 10))
    .pipe(z.number().int().positive()),
  // Activity photos (PR 2): a SEPARATE private bucket. Never falls back to STORAGE_*.
  PHOTO_STORAGE_ENDPOINT: z.string().url().optional(),
  PHOTO_STORAGE_REGION: z.string().min(1).optional(),
  PHOTO_STORAGE_BUCKET: z.string().min(1).optional(),
  PHOTO_STORAGE_ACCESS_KEY_ID: z.string().min(1).optional(),
  PHOTO_STORAGE_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  PHOTO_STORAGE_FORCE_PATH_STYLE: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  // Activity photos v2 (142): periodic expiry/purge job. off (default): never runs.
  // simulate: counts only (run log), never deletes or changes anything. on: records
  // lapsed holds, retries decided removals and reconciles; deleting EXPIRED photos
  // additionally needs the retention policy APPROVED with purge enabled (database).
  PHOTO_RETENTION_JOB: z.enum(["off", "simulate", "on"]).default("off"),
  // 229 (laboratorio DUET-FOTO-219): limpieza de archivos de fotos de perfil. off (por defecto): nunca corre. simulate: solo
  // cuenta (puede vincular la identidad en un despliegue nuevo). on: reintenta borrados pendientes, recoge subidas
  // abandonadas y, una vez por semana, busca archivos sin referencia. Nunca borra sin identidad de bucket y entorno.
  PROFILE_PHOTO_CLEANUP_JOB: z.enum(["off", "simulate", "on"]).default("off"),
  PROFILE_PHOTO_CLEANUP_INTERVAL_MINUTES: z.string().default("15").transform((value) => Number.parseInt(value, 10)).pipe(z.number().int().min(5).max(24 * 60)),
  // Entorno al que pertenece esta base. Railway define RAILWAY_ENVIRONMENT_ID; ETNARA_ENVIRONMENT lo sustituye si se fija.
  // Sin ninguno de los dos (o con un valor de formato no válido), la limpieza no borra nada (ENVIRONMENT_UNKNOWN).
  ETNARA_ENVIRONMENT: z.string().optional(),
  RAILWAY_ENVIRONMENT_ID: z.string().optional(),
  PHOTO_RETENTION_INTERVAL_MINUTES: z
    .string()
    .default("60")
    .transform((value) => Number.parseInt(value, 10))
    .pipe(z.number().int().min(5).max(24 * 60)),
  // Activity photos v2 (144, D2): daily in-app notice to each agency's administration when
  // photos under a LEGAL HOLD have an overdue review (count + link only). Independent of
  // PHOTO_RETENTION_JOB: it keeps working with the expiry job off. "off" only stops the notice.
  PHOTO_LEGAL_HOLD_NOTICE: z.enum(["on", "off"]).default("on"),
  // 145 (§4): notice when an agency has no active administrator (supervisors + ETNARA central). "off" stops it.
  AGENCY_ADMIN_GAP_NOTICE: z.enum(["on", "off"]).default("on"),
  // Web Push (146). off (default): no sending and /me/push/config answers enabled=false.
  // on: needs the VAPID keys below; each agency also needs PUSH_NOTIFICATIONS enabled by Central.
  PUSH_ENABLED: z.enum(["on", "off"]).default("off"),
  VAPID_PUBLIC_KEY: z.string().regex(/^[A-Za-z0-9_-]{86,88}$/).optional(),
  VAPID_PRIVATE_KEY: z.string().regex(/^[A-Za-z0-9_-]{42,44}$/).optional(),
  // Contact the push services may use (institutional support address, decision 6).
  VAPID_SUBJECT: z.string().regex(/^(mailto:[^@\s]+@[^@\s]+\.[a-z]{2,}|https:\/\/\S+)$/i).optional(),
  // Where /abrir?n=… lives (the portal). https only; http://localhost only outside production (local tests).
  PUSH_APP_BASE_URL: z.string().url().default("https://app.etnaracare.com").refine(
    (v) => v.startsWith("https://") || (process.env.NODE_ENV !== "production" && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(v)),
    { message: "must be https (http://localhost only outside production)" }),
  PHOTO_MAX_UPLOAD_BYTES: z
    .string()
    .default("15728640")
    .transform((value) => Number.parseInt(value, 10))
    .pipe(z.number().int().positive().max(20 * 1024 * 1024)),
  // Facturación F2.3: invoice PDFs and logos in their OWN private bucket (A6). Never falls back
  // to STORAGE_* or PHOTO_STORAGE_*; without it, issuing answers BILLING_STORAGE_NOT_CONFIGURED.
  BILLING_STORAGE_ENDPOINT: z.string().url().optional(),
  BILLING_STORAGE_REGION: z.string().min(1).optional(),
  BILLING_STORAGE_BUCKET: z.string().min(1).optional(),
  BILLING_STORAGE_ACCESS_KEY_ID: z.string().min(1).optional(),
  BILLING_STORAGE_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  BILLING_STORAGE_FORCE_PATH_STYLE: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  // 228: formulario público de demostración de etnaracare.com. Apagado por defecto: POST /public/demo-requests
  // responde 404 hasta que se encienda. El aviso de cada solicitud va a DEMO_REQUESTS_NOTIFY_TO.
  PUBLIC_DEMO_REQUESTS: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  DEMO_REQUESTS_NOTIFY_TO: z.string().email().default("contacto@etnaracare.com"),
  RESEND_API_KEY: z.string().optional(),
  EMAIL_SENDER_ADDRESS: z.string().email().default("invitations@etnara.care"),
  EMAIL_SENDER_NAME: z.string().default("ETNARA Care"),
  ACTIVATION_BASE_URL: z.string().url().default("https://app.etnara.care"),
  // 190 (Perfil Profesional, PR 1): autorregistro gratuito de cuidadores. Ambas son obligatorias cuando el interruptor
  // CAREGIVER_PROFILE_SIGNUP está encendido; sin ellas el registro responde 503 (falla cerrada). Turnstile verifica que
  // quien se registra es una persona; el secreto HMAC convierte la dirección de red en una huella para los límites
  // (la dirección nunca se guarda).
  TURNSTILE_SECRET_KEY: z.string().min(16).optional(),
  CAREGIVER_SIGNUP_HMAC_SECRET: z.string().min(32).optional(),
  // Cartera del cuidador (191): tarea de avisos de vencimiento, cola de borrado y cierres de cuenta. Apagada por
  // defecto; encender la cartera (CAREGIVER_WALLET) exige encender también esta tarea.
  CAREGIVER_WALLET_JOB: z.enum(["off", "on"]).default("off"),
  // 194: purga de solicitudes de alta de cuidadores vencidas. Apagada por defecto.
  CAREGIVER_SIGNUP_PURGE_JOB: z.enum(["off", "on"]).default("off"),
  // 198 · ETNARA Network: vencimientos de ofertas y selecciones. Apagada salvo NETWORK_JOB=on (y además SHIFT_BOARD).
  NETWORK_JOB: z.enum(["off", "on"]).default("off"),
  CAREGIVER_WALLET_JOB_INTERVAL_MINUTES: z
    .string()
    .default("30")
    .transform((value) => Number.parseInt(value, 10))
    .pipe(z.number().int().min(5).max(24 * 60)),
  // 173–175 (hogares F4, D4): secreto del servidor para derivar el QR y el código de 6 dígitos (HMAC-SHA256). No vive
  // en la base. Sin él, los ponches y la pantalla del QR responden 503 ATTENDANCE_UNAVAILABLE (nunca un código débil).
  // El identificador de clave permite rotarlo; la clave anterior solo sirve para verificar códigos ya emitidos con ella.
  ATTENDANCE_CODE_SECRET: z.string().min(32).optional(),
  ATTENDANCE_CODE_KEY_ID: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/).default("k1"),
  ATTENDANCE_CODE_PREVIOUS_SECRET: z.string().min(32).optional(),
  ATTENDANCE_CODE_PREVIOUS_KEY_ID: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/).optional(),
  // Trabajo programado de asistencia (códigos de la semana siguiente, aviso de disponibilidad, sesiones de 16 h). Solo
  // actúa en hogares con HOGAR_PONCHES encendido.
  ATTENDANCE_JOB: z.enum(["on", "off"]).default("on"),
}).superRefine((value, ctx) => {
  if (value.ORIGIN_VERIFY_MODE !== "off" && value.ORIGIN_VERIFY_SECRETS.length === 0) {
    ctx.addIssue({ code: "custom", path: ["ORIGIN_VERIFY_SECRETS"], message: "required when ORIGIN_VERIFY_MODE is report or enforce" });
  }
});

export type Env = z.infer<typeof envSchema>;

function loadEnv(): Env {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    console.error("Invalid environment configuration:");
    console.error(parsed.error.flatten().fieldErrors);
    throw new Error("Environment validation failed -- refusing to start.");
  }
  return parsed.data;
}

export const env = loadEnv();

