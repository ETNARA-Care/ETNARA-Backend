import { z } from "zod";

/**
 * Cartera del cuidador (191). Primera barrera; la base de datos repite tipos, fechas, cupos y dueño en sus
 * funciones SECURITY DEFINER, así que este archivo no es la única defensa.
 */

export const WALLET_MAX_CREDENTIALS = 30;
export const WALLET_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
export const WALLET_MAX_DAILY_UPLOADS = 20;
export const WALLET_VERSIONS_KEPT = 3;
export const WALLET_DOWNLOAD_URL_SECONDS = 60;
export const WALLET_UPLOAD_TYPES = ["application/pdf", "image/jpeg", "image/png"] as const;

export const uuidParam = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s && s >= "1950-01-01" && s <= "2100-12-31";
}, "INVALID_DATE");

/** Emisor: texto corto sin marcado, enlaces ni contacto (no es un campo para datos personales). */
const issuer = z.string().trim().min(1).max(160)
  .refine((v) => !/[<>{}[\]\\|`]/.test(v) && !/\b(https?:\/\/|www\.)/i.test(v) && !/@/.test(v), "UNSAFE_TEXT");

const datesInOrder = (v: { issuedAt?: string | null; expiresAt?: string | null }) =>
  !v.issuedAt || !v.expiresAt || v.expiresAt >= v.issuedAt;

export const walletCredentialCreateSchema = z.object({
  credentialTypeCode: z.string().regex(/^[A-Z0-9_]{2,40}$/),
  issuingEntityName: issuer.nullish(),
  issuedAt: isoDate.nullish(),
  expiresAt: isoDate.nullish(),
}).strict().refine(datesInOrder, "DATES_OUT_OF_ORDER");

export const walletCredentialUpdateSchema = z.object({
  issuingEntityName: issuer.nullish(),
  issuedAt: isoDate.nullish(),
  expiresAt: isoDate.nullish(),
}).strict().refine(datesInOrder, "DATES_OUT_OF_ORDER");

export const walletUploadContentType = z.enum(WALLET_UPLOAD_TYPES);
export const walletFilenameParam = z.string().max(255).optional();

export const accountClosureRequestSchema = z.object({ password: z.string().min(1).max(256) }).strict();

// ------------------------------------------------------------------ 192 · compartir con organizaciones
export const WALLET_GRANT_SCOPES = ["METADATA", "DOCUMENT"] as const;
export const walletGrantCreateSchema = z.object({
  credentialId: z.string().uuid(),
  organizationId: z.string().uuid(),
  scope: z.enum(WALLET_GRANT_SCOPES),
  consentVersion: z.string().regex(/^[A-Za-z0-9._-]{1,40}$/),
}).strict();
/** Nombre profesional que verá el cuidador en su registro de accesos: texto corto, sin marcado, enlaces ni correo. */
export const professionalName = z.string().trim().min(2).max(120)
  .refine((v) => !/[<>{}[\]\\|`@]/.test(v) && !/\b(https?:\/\/|www\.)/i.test(v), "UNSAFE_TEXT");
export const walletViewerSchema = z.object({
  membershipId: z.string().uuid(),
  authorized: z.boolean(),
  professionalName: professionalName.optional(),
}).strict().refine((v) => !v.authorized || v.professionalName !== undefined, "PROFESSIONAL_NAME_REQUIRED");
export const accessLogLimit = z.coerce.number().int().min(1).max(500).default(100);

/** Aviso que acompaña a Ley 300 y antecedentes si algún día se habilitan (hoy siguen apagados en el catálogo). */
export const RESTRICTED_NOTICE = "La organización debe verificar el certificado con la fuente oficial.";

// ------------------------------------------------------------------ 193 · verificación documental por la organización
export const WALLET_REJECTION_REASONS = ["ILLEGIBLE", "EXPIRED", "DATA_MISMATCH", "INCOMPLETE", "TYPE_NOT_ACCEPTED", "OTHER"] as const;
export const walletVerifySchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  rejectionReason: z.enum(WALLET_REJECTION_REASONS).optional(),
  notes: z.string().trim().max(1000).optional(),
}).strict().refine((v) => (v.decision === "rejected") === (v.rejectionReason !== undefined), "REJECTION_REASON_MISMATCH");
export const walletAnnulSchema = z.object({ reason: z.enum(["FRAUD_CONFIRMED", "LEGAL_IMPEDIMENT"]) }).strict();
