import { sql, type Transaction } from "kysely";
import { db, type Database } from "../../config/db.js";
import { withUserContext } from "../../context/tenantContext.js";
import { verifyPassword } from "../../security/password.js";
import { StorageNotConfiguredError, createPrivateDownloadUrl, uploadPrivateObject } from "../storage/objectStorage.js";
import { WALLET_DOWNLOAD_URL_SECONDS, WALLET_MAX_CREDENTIALS, WALLET_MAX_DAILY_UPLOADS, WALLET_MAX_TOTAL_BYTES, type WALLET_UPLOAD_TYPES } from "./caregiverWallet.validation.js";
import { inspectWalletUpload } from "./walletFileInspection.js";

/**
 * Cartera de credenciales del cuidador (191). Siempre withUserContext: solo la persona autenticada, nunca una
 * organización. Lectura con RLS (solo el dueño); toda escritura por funciones SECURITY DEFINER que comprueban dueño,
 * interruptor, catálogo, cupos y retención. Ninguna organización, familia ni ETNARA Plataforma tiene una vía aquí.
 */

type Trx = Transaction<Database>;

const ERROR_STATUS: Record<string, number> = {
  WALLET_NOT_AVAILABLE: 404,
  WALLET_OWNER_REQUIRED: 403,
  ACCOUNT_CLOSURE_PENDING: 409,
  WALLET_TYPE_NOT_AVAILABLE: 422,
  WALLET_EXPIRY_REQUIRED: 422,
  WALLET_LIMIT_CREDENTIALS: 409,
  WALLET_LIMIT_STORAGE: 409,
  WALLET_LIMIT_DAILY_UPLOADS: 429,
  WALLET_CREDENTIAL_NOT_FOUND: 404,
  WALLET_FILE_NOT_FOUND: 404,
  WALLET_RETENTION_HOLD: 409,
  WALLET_FILE_TOO_LARGE: 413,
  CLOSURE_ACTIVE_MEMBERSHIPS: 409,
  CLOSURE_NOT_PENDING: 409,
  INVALID_PASSWORD: 403,
  STORAGE_UNAVAILABLE: 503,
  // 192 · consentimiento y acceso de la organización
  WALLET_CONSENT_NOT_APPROVED: 409,
  WALLET_CONSENT_VERSION_MISMATCH: 409,
  WALLET_GRANT_SCOPE_INVALID: 400,
  WALLET_GRANT_ORG_NOT_LINKED: 404,
  WALLET_GRANT_NOT_FOUND: 404,
  WALLET_GRANT_SCOPE_METADATA: 403,
  WALLET_ORG_VIEWER_REQUIRED: 403,
  WALLET_VIEWER_FORBIDDEN: 403,
  WALLET_VIEWER_NOT_MANAGER: 404,
  WALLET_VIEWER_NAME_REQUIRED: 400,
  WALLET_ORG_INACTIVE: 403,
  WALLET_DOWNLOAD_RATE_LIMIT: 429,
  // 193 · verificación documental
  WALLET_VERIFICATION_NOT_AVAILABLE: 404,
  WALLET_VERIFICATION_INVALID: 400,
  WALLET_VERIFICATION_DOCUMENT_NOT_OPENED: 409,
  WALLET_VERIFICATION_CREDENTIAL_EXPIRED: 409,
  WALLET_VERIFICATION_ANNUL_FORBIDDEN: 403,
  WALLET_VERIFICATION_NOT_FOUND: 404,
  WALLET_BASIS_INVALID: 409,
};

export class WalletError extends Error {
  constructor(public readonly code: string, public readonly status: number) { super(code); this.name = "WalletError"; }
}

/** Traduce un error de la base a un código de la cartera; cualquier otro error sigue su curso (500 genérico). */
export function mapDbError(error: unknown): never {
  const message = (error as { message?: string })?.message ?? "";
  if (Object.prototype.hasOwnProperty.call(ERROR_STATUS, message)) throw new WalletError(message, ERROR_STATUS[message]);
  throw error;
}

export const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());
export const isoDay = (d: Date | string | null) => {
  if (d === null) return null;
  if (typeof d === "string") return d.slice(0, 10);
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, "0"), day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

export async function isWalletEnabled(): Promise<boolean> {
  const r = await sql<{ enabled: boolean }>`SELECT public.app_platform_feature_enabled('CAREGIVER_WALLET') AS enabled`.execute(db);
  return r.rows[0]?.enabled === true;
}

/** Dueño con identidad de cuidador y sin cierre pendiente (para las lecturas, que no pasan por funciones). */
async function assertOwnerCanRead(trx: Trx): Promise<void> {
  const r = await sql<{ worker_id: string | null; closure: string | null }>`
    SELECT public.app_profile_owner_worker_id() AS worker_id,
           (SELECT c.status FROM caregiver_account_closures c WHERE c.worker_id = public.app_profile_owner_worker_id()) AS closure`.execute(trx);
  if (!r.rows[0]?.worker_id) throw new WalletError("WALLET_OWNER_REQUIRED", 403);
  if (r.rows[0].closure === "pending") throw new WalletError("ACCOUNT_CLOSURE_PENDING", 409);
}

export async function listWalletTypes(userId: string) {
  return withUserContext(userId, async (trx) => {
    await assertOwnerCanRead(trx);
    const r = await sql<{ code: string; name: string; wallet_sensitivity: string; wallet_requires_expiry: boolean }>`
      SELECT code, name, wallet_sensitivity, wallet_requires_expiry FROM credential_types
      WHERE wallet_enabled ORDER BY name`.execute(trx);
    return r.rows.map((t) => ({ code: t.code, name: t.name, restricted: t.wallet_sensitivity === "restricted", requiresExpiry: t.wallet_requires_expiry }));
  });
}

interface CredentialRow {
  id: string; code: string; name: string; wallet_sensitivity: string; wallet_enabled: boolean;
  issuing_entity_name: string | null; issued_at: Date | string | null; expires_at: Date | string | null; status: string;
  created_at: Date; updated_at: Date;
}
interface FileRow {
  id: string; credential_id: string; version: number; content_type: string; original_filename: string;
  size_bytes: string; sha256: string; retention_hold_until: Date | string | null; activated_at: Date | null;
}

export async function getWallet(userId: string) {
  return withUserContext(userId, async (trx) => {
    await assertOwnerCanRead(trx);
    const creds = await sql<CredentialRow>`
      SELECT c.id, t.code, t.name, t.wallet_sensitivity, t.wallet_enabled, c.issuing_entity_name, c.issued_at, c.expires_at,
             c.status, c.created_at, c.updated_at
      FROM caregiver_wallet_credentials c JOIN credential_types t ON t.id = c.credential_type_id
      ORDER BY c.expires_at NULLS LAST, t.name`.execute(trx);
    const files = await sql<FileRow>`
      SELECT id, credential_id, version, content_type, original_filename, size_bytes, sha256, retention_hold_until, activated_at
      FROM caregiver_wallet_files ORDER BY version DESC`.execute(trx);
    const uploads = await sql<{ n: string }>`
      SELECT count(*) AS n FROM caregiver_wallet_events WHERE event = 'UPLOAD_STARTED' AND created_at > now() - interval '24 hours'`.execute(trx);
    const byCredential = new Map<string, FileRow[]>();
    for (const f of files.rows) byCredential.set(f.credential_id, [...(byCredential.get(f.credential_id) ?? []), f]);
    const usedBytes = files.rows.reduce((s, f) => s + Number(f.size_bytes), 0);
    return {
      credentials: creds.rows.map((c) => ({
        id: c.id, type: { code: c.code, name: c.name, restricted: c.wallet_sensitivity === "restricted", uploadsEnabled: c.wallet_enabled },
        issuingEntityName: c.issuing_entity_name, issuedAt: isoDay(c.issued_at), expiresAt: isoDay(c.expires_at), status: c.status,
        createdAt: iso(c.created_at), updatedAt: iso(c.updated_at),
        files: (byCredential.get(c.id) ?? []).map((f) => ({
          id: f.id, version: f.version, contentType: f.content_type, filename: f.original_filename, sizeBytes: Number(f.size_bytes),
          sha256: f.sha256, retentionHoldUntil: isoDay(f.retention_hold_until), uploadedAt: iso(f.activated_at),
        })),
      })),
      quota: {
        credentials: { used: creds.rows.length, max: WALLET_MAX_CREDENTIALS },
        storageBytes: { used: usedBytes, max: WALLET_MAX_TOTAL_BYTES },
        dailyUploads: { used: Number(uploads.rows[0]?.n ?? 0), max: WALLET_MAX_DAILY_UPLOADS },
      },
    };
  });
}

export interface CredentialInput { issuingEntityName?: string | null; issuedAt?: string | null; expiresAt?: string | null }

export async function createWalletCredential(userId: string, typeCode: string, input: CredentialInput): Promise<string> {
  return withUserContext(userId, async (trx) => {
    try {
      const r = await sql<{ id: string }>`
        SELECT public.app_wallet_create_credential(${typeCode}, ${input.issuingEntityName ?? null},
          ${input.issuedAt ?? null}::date, ${input.expiresAt ?? null}::date) AS id`.execute(trx);
      return r.rows[0].id;
    } catch (error) { mapDbError(error); }
  });
}

/** PATCH: los campos que no llegan se conservan; null los borra. */
export async function updateWalletCredential(userId: string, credentialId: string, input: CredentialInput): Promise<void> {
  await withUserContext(userId, async (trx) => {
    const cur = await sql<{ issuing_entity_name: string | null; issued_at: Date | string | null; expires_at: Date | string | null }>`
      SELECT issuing_entity_name, issued_at, expires_at FROM caregiver_wallet_credentials WHERE id = ${credentialId}::uuid`.execute(trx);
    const row = cur.rows[0];
    if (!row) throw new WalletError("WALLET_CREDENTIAL_NOT_FOUND", 404);
    const issuer = input.issuingEntityName !== undefined ? input.issuingEntityName : row.issuing_entity_name;
    const issued = input.issuedAt !== undefined ? input.issuedAt : isoDay(row.issued_at);
    const expires = input.expiresAt !== undefined ? input.expiresAt : isoDay(row.expires_at);
    if (issued && expires && expires < issued) throw new WalletError("WALLET_DATES_OUT_OF_ORDER", 400);
    try {
      await sql`SELECT public.app_wallet_update_credential(${credentialId}::uuid, ${issuer ?? null},
        ${issued ?? null}::date, ${expires ?? null}::date)`.execute(trx);
    } catch (error) { mapDbError(error); }
  });
}

export async function deleteWalletCredential(userId: string, credentialId: string): Promise<void> {
  await withUserContext(userId, async (trx) => {
    try { await sql`SELECT public.app_wallet_delete_credential(${credentialId}::uuid)`.execute(trx); } catch (error) { mapDbError(error); }
  });
}

/**
 * Subida: 1) inspección y limpieza del archivo (antes de tocar la base), 2) reserva con cupos y dueño, 3) envío al
 * almacenamiento privado, 4) activación y poda de versiones. Si el almacenamiento falla, la reserva se descarta.
 */
export async function uploadWalletFile(
  userId: string, credentialId: string, body: Buffer, declared: (typeof WALLET_UPLOAD_TYPES)[number], filename: string | undefined,
) {
  const file = await inspectWalletUpload(body, declared, filename);
  const reserved = await withUserContext(userId, async (trx) => {
    try {
      const r = await sql<{ file_id: string; storage_key: string; version: number }>`
        SELECT file_id, storage_key, version FROM public.app_wallet_begin_upload(${credentialId}::uuid, ${file.filename},
          ${file.contentType}, ${file.body.length}::bigint, ${file.sha256})`.execute(trx);
      return r.rows[0];
    } catch (error) { mapDbError(error); }
  });
  try {
    await uploadPrivateObject(reserved.storage_key, file.contentType, file.body);
  } catch (error) {
    await withUserContext(userId, (trx) => sql`SELECT public.app_wallet_abort_upload(${reserved.file_id}::uuid)`.execute(trx)).catch(() => undefined);
    if (error instanceof StorageNotConfiguredError) throw new WalletError("STORAGE_UNAVAILABLE", 503);
    throw new WalletError("STORAGE_UNAVAILABLE", 503);
  }
  try {
    await withUserContext(userId, (trx) => sql`SELECT public.app_wallet_complete_upload(${reserved.file_id}::uuid)`.execute(trx));
  } catch (error) {
    await withUserContext(userId, (trx) => sql`SELECT public.app_wallet_abort_upload(${reserved.file_id}::uuid)`.execute(trx)).catch(() => undefined);
    mapDbError(error);
  }
  return { id: reserved.file_id, version: reserved.version, contentType: file.contentType, sizeBytes: file.body.length, sha256: file.sha256, filename: file.filename };
}

/** URL firmada de 60 s, en modo descarga (no se muestra dentro del navegador); la emisión queda auditada. */
export async function walletDownloadUrl(userId: string, fileId: string) {
  const row = await withUserContext(userId, async (trx) => {
    try {
      const r = await sql<{ storage_key: string; original_filename: string; content_type: string }>`
        SELECT storage_key, original_filename, content_type FROM public.app_wallet_issue_download(${fileId}::uuid)`.execute(trx);
      return r.rows[0];
    } catch (error) { mapDbError(error); }
  });
  try {
    const url = await createPrivateDownloadUrl(row.storage_key, row.original_filename, row.content_type,
      { expiresInSeconds: WALLET_DOWNLOAD_URL_SECONDS, disposition: "attachment" });
    return { url, expiresInSeconds: WALLET_DOWNLOAD_URL_SECONDS };
  } catch {
    throw new WalletError("STORAGE_UNAVAILABLE", 503);
  }
}

export async function deleteWalletFile(userId: string, fileId: string): Promise<void> {
  await withUserContext(userId, async (trx) => {
    try { await sql`SELECT public.app_wallet_delete_file(${fileId}::uuid)`.execute(trx); } catch (error) { mapDbError(error); }
  });
}

export async function getAccountClosure(userId: string) {
  return withUserContext(userId, async (trx) => {
    const r = await sql<{ worker_id: string | null }>`SELECT public.app_profile_owner_worker_id() AS worker_id`.execute(trx);
    if (!r.rows[0]?.worker_id) throw new WalletError("WALLET_OWNER_REQUIRED", 403);
    const c = await sql<{ status: string; requested_at: Date; purge_after: Date; cancelled_at: Date | null }>`
      SELECT status, requested_at, purge_after, cancelled_at FROM caregiver_account_closures`.execute(trx);
    const row = c.rows[0];
    return row ? { status: row.status, requestedAt: iso(row.requested_at), purgeAfter: iso(row.purge_after), cancelledAt: iso(row.cancelled_at) } : { status: "none" };
  });
}

/** Cierre de cuenta: exige la contraseña actual. Cierra todas las sesiones (también la que hace la petición). */
export async function requestAccountClosure(userId: string, password: string) {
  return withUserContext(userId, async (trx) => {
    const u = await sql<{ password_hash: string | null }>`SELECT password_hash FROM users WHERE id = ${userId}::uuid`.execute(trx);
    const hash = u.rows[0]?.password_hash;
    if (!hash || !(await verifyPassword(password, hash))) throw new WalletError("INVALID_PASSWORD", 403);
    try {
      const r = await sql<{ purge_after: Date }>`SELECT public.app_wallet_request_closure() AS purge_after`.execute(trx);
      return { status: "pending", purgeAfter: iso(r.rows[0].purge_after) };
    } catch (error) { mapDbError(error); }
  });
}

export async function cancelAccountClosure(userId: string): Promise<void> {
  await withUserContext(userId, async (trx) => {
    try { await sql`SELECT public.app_wallet_cancel_closure()`.execute(trx); } catch (error) { mapDbError(error); }
  });
}
