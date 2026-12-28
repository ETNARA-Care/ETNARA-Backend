import { createHash, randomUUID } from "node:crypto";
import { sql, type Transaction } from "kysely";
import type { Database } from "../../config/db.js";
import { withTenantContext, withUserContext } from "../../context/tenantContext.js";
import { deletePrivateObject, openPrivateObjectStream, StorageNotConfiguredError, uploadPrivateObject } from "../storage/objectStorage.js";
import { processProfilePhoto, ProfilePhotoImageError } from "./profilePhotoImage.js";

/**
 * 219 · Foto de perfil profesional. Toda regla de acceso vive en la base (funciones SECURITY DEFINER de la 219): quién
 * llama, interruptor, a qué ficha pertenece, qué solicitud está activa y autorizada, qué agencia de Care la emplea. Aquí
 * solo se procesa la imagen, se guarda en el almacenamiento PRIVADO de documentos y se entrega el archivo después de que
 * la base lo autoriza: ninguna URL del almacenamiento llega al navegador.
 */
export class ProfilePhotoError extends Error {
  constructor(public readonly code: string, public readonly status: number) { super(code); this.name = "ProfilePhotoError"; }
}

const STATUS: Record<string, number> = {
  PROFILE_PHOTO_NOT_AVAILABLE: 404, PROFILE_PHOTO_FORBIDDEN: 403, PROFILE_PHOTO_WORKER_REQUIRED: 403,
  PROFILE_PHOTO_NOT_FOUND: 404, PROFILE_PHOTO_KEY_INVALID: 400, PROFILE_PHOTO_RATE_LIMITED: 429,
  PROFILE_PHOTO_EMPTY: 400, PROFILE_PHOTO_TOO_LARGE: 413, PROFILE_PHOTO_UNSUPPORTED_TYPE: 415, PROFILE_PHOTO_UNREADABLE: 422,
  PROFILE_PHOTO_TOO_SMALL: 422, PROFILE_PHOTO_METADATA_NOT_REMOVED: 422, PROFILE_PHOTO_BUSY: 503,
  PROFILE_PHOTO_CARE_RELATIONSHIP_REQUIRED: 404,
  // Network (las mismas reglas que el resto de rutas de la cuidadora y de la organización)
  NETWORK_NOT_AVAILABLE: 404, NETWORK_PROFILE_REQUIRED: 403, NETWORK_APPLICATION_NOT_FOUND: 404, NETWORK_APPLICATION_STATE: 409,
  NETWORK_FORBIDDEN: 403, PRODUCT_NOT_AVAILABLE: 403, NETWORK_ADMIN_REQUIRED: 403,
};

/** Error de la base → código fijo (nunca el texto de PostgreSQL). */
export function toProfilePhotoError(error: unknown): ProfilePhotoError | null {
  if (error instanceof ProfilePhotoError) return error;
  if (error instanceof ProfilePhotoImageError) return new ProfilePhotoError(error.code, STATUS[error.code] ?? 422);
  if (error instanceof StorageNotConfiguredError) return new ProfilePhotoError("PROFILE_PHOTO_STORAGE_NOT_CONFIGURED", 503);
  const e = error as { message?: unknown; code?: unknown } | null;
  if (e && typeof e.message === "string" && STATUS[e.message] !== undefined) return new ProfilePhotoError(e.message, STATUS[e.message]);
  if (e && (e.code === "23514" || e.code === "22P02")) return new ProfilePhotoError("INVALID_PAYLOAD", 400);
  return null;
}

async function run<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); } catch (err) {
    const mapped = toProfilePhotoError(err);
    if (mapped) throw mapped;
    throw err;
  }
}

// Como mucho 2 imágenes procesándose a la vez y 8 en espera; más allá, 503 PROFILE_PHOTO_BUSY (decodificar es costoso).
const MAX_ACTIVE = 2, MAX_QUEUED = 8;
let active = 0;
const queue: Array<() => void> = [];
async function limited<T>(work: () => Promise<T>): Promise<T> {
  if (active >= MAX_ACTIVE) {
    if (queue.length >= MAX_QUEUED) throw new ProfilePhotoError("PROFILE_PHOTO_BUSY", 503);
    await new Promise<void>((resolve) => queue.push(resolve));
  }
  active++;
  try { return await work(); } finally { active--; queue.shift()?.(); }
}

export interface PhotoRef { objectKey: string; sha256: string; version: number }
const MAX_STORED_BYTES = 2_000_000;

/** Lee el archivo del almacenamiento y lo rechaza si su SHA-256 no es el registrado (o si es más grande de lo admitido). */
export async function readVerified(ref: PhotoRef): Promise<Buffer> {
  let body: Awaited<ReturnType<typeof openPrivateObjectStream>>["body"];
  try { ({ body } = await openPrivateObjectStream(ref.objectKey)); } catch (e) {
    // Borrada entre la autorización y la lectura (la persona la eliminó en ese instante): 404, no 500 (hallazgo 5).
    const name = (e as { name?: string; Code?: string } | null)?.name ?? (e as { Code?: string } | null)?.Code;
    if (name === "NoSuchKey" || name === "NotFound") throw new ProfilePhotoError("PROFILE_PHOTO_INTEGRITY", 404);
    throw e;
  }
  const chunks: Buffer[] = []; let total = 0;
  for await (const chunk of body as AsyncIterable<Buffer>) {
    total += chunk.length;
    if (total > MAX_STORED_BYTES) { body.destroy?.(); throw new ProfilePhotoError("PROFILE_PHOTO_INTEGRITY", 404); }
    chunks.push(Buffer.from(chunk));
  }
  const data = Buffer.concat(chunks);
  if (createHash("sha256").update(data).digest("hex") !== ref.sha256) throw new ProfilePhotoError("PROFILE_PHOTO_INTEGRITY", 404);
  return data;
}

type Row = { object_key: string; sha256: string; version: number };
const toRef = (r: Row | undefined): PhotoRef | null => (r ? { objectKey: r.object_key, sha256: r.sha256, version: Number(r.version) } : null);

async function bestEffortDelete(key: string | null) {
  if (!key) return;
  // El archivo ya no está referenciado (la base confirmó). Un fallo aquí deja un objeto huérfano en el almacenamiento
  // privado, sin ninguna ruta que lo sirva; se registra sin la clave.
  try { await deletePrivateObject(key); } catch { console.warn("[profile-photo] no se pudo borrar un archivo ya desreferenciado"); }
}

// ------------------------------------------------------------------------------------------------ la propia persona
export function myStatus(userId: string) {
  return run(() => withUserContext(userId, async (trx) => {
    const r = (await sql<Row & { updated_at: Date }>`SELECT * FROM public.app_profile_photo_me()`.execute(trx)).rows[0];
    return r ? { hasPhoto: true, version: Number(r.version), updatedAt: r.updated_at } : { hasPhoto: false, version: null, updatedAt: null };
  }));
}

export function myPhotoRef(userId: string) {
  return run(() => withUserContext(userId, async (trx) => toRef((await sql<Row>`SELECT * FROM public.app_profile_photo_me()`.execute(trx)).rows[0])));
}

/**
 * Subir o cambiar. Orden: 1) la base confirma que la persona puede (interruptor, ficha) antes de procesar nada;
 * 2) se procesa la imagen; 3) se sube con una clave nueva; 4) la base registra la referencia (y el límite diario);
 * 5) tras confirmar, se borra el archivo anterior. Si 4 falla, se borra el archivo recién subido.
 */
export async function upload(userId: string, input: Buffer) {
  // Interruptor, ficha y límite diario ANTES de procesar nada (revisión independiente, hallazgo 3).
  const workerId = await run(() => withUserContext(userId, async (trx) =>
    (await sql<{ id: string }>`SELECT public.app_profile_photo_upload_check() AS id`.execute(trx)).rows[0].id));
  const photo = await run(() => limited(() => processProfilePhoto(input)));
  const key = `profile-photos/${workerId}/${randomUUID()}.jpg`;
  await run(() => uploadPrivateObject(key, "image/jpeg", photo.body));
  let result: { previous_key: string | null; version: number };
  try {
    result = await run(() => withUserContext(userId, async (trx) => (await sql<{ previous_key: string | null; version: number }>`
      SELECT * FROM public.app_profile_photo_set(${key}, ${photo.sha256}, ${photo.width}, ${photo.height}, ${photo.body.byteLength})`.execute(trx)).rows[0]));
  } catch (err) {
    await bestEffortDelete(key);
    throw err;
  }
  await bestEffortDelete(result.previous_key);
  return { version: Number(result.version), width: photo.width, height: photo.height, bytes: photo.body.byteLength };
}

export async function remove(userId: string) {
  const key = await run(() => withUserContext(userId, async (trx) =>
    (await sql<{ key: string }>`SELECT public.app_profile_photo_delete() AS key`.execute(trx)).rows[0].key));
  await bestEffortDelete(key);
}

// ------------------------------------------------------------------------------------------------ Network · cuidadora
/** Dentro de la transacción de la solicitud: comparte la foto o revoca. */
export async function sharePhotoInTrx(trx: Transaction<Database>, applicationId: string, share: boolean) {
  return (await sql<{ status: string }>`SELECT public.app_network_cg_photo_share(${applicationId}::uuid, ${share}) AS status`.execute(trx)).rows[0].status;
}

export function setApplicationPhotoShare(userId: string, applicationId: string, share: boolean) {
  return run(() => withUserContext(userId, (trx) => sharePhotoInTrx(trx, applicationId, share)));
}

export function mySharedApplications(userId: string) {
  return run(() => withUserContext(userId, async (trx) =>
    (await sql<{ application_id: string }>`SELECT * FROM public.app_network_cg_photo_shares()`.execute(trx)).rows.map((r) => r.application_id)));
}

// ------------------------------------------------------------------------------------------------ Care · cuidadora (FOTO-219-A)
export interface CarePhotoGrant { organizationId: string; organizationName: string; granted: boolean; grantedAt: Date | null }

/** Las agencias de Care donde trabaja ahora y si cada una puede ver la foto (sin autorizar por defecto). */
export function myCareGrants(userId: string): Promise<CarePhotoGrant[]> {
  return run(() => withUserContext(userId, async (trx) =>
    (await sql<{ organization_id: string; organization_name: string; granted: boolean; granted_at: Date | null }>`
      SELECT * FROM public.app_care_photo_grants_me()`.execute(trx)).rows.map((r) => ({
      organizationId: r.organization_id, organizationName: r.organization_name, granted: r.granted, grantedAt: r.granted_at,
    }))));
}

/** Autorizar (requiere foto y relación activa con una agencia de Care) o revocar (siempre). */
export function setCareGrant(userId: string, organizationId: string, grant: boolean) {
  return run(() => withUserContext(userId, async (trx) =>
    (await sql<{ status: string }>`SELECT public.app_care_photo_grant_set(${organizationId}::uuid, ${grant}) AS status`.execute(trx)).rows[0].status));
}

// ------------------------------------------------------------------------------------------------ organizaciones
export function networkApplicationPhotoRef(userId: string, organizationId: string, applicationId: string) {
  return run(() => withTenantContext({ userId, organizationId, product: "NETWORK" }, async (trx) =>
    toRef((await sql<Row>`SELECT * FROM public.app_network_org_application_photo(${applicationId}::uuid)`.execute(trx)).rows[0])));
}

export function careWorkerPhotoRef(userId: string, organizationId: string, membershipId: string) {
  return run(() => withTenantContext({ userId, organizationId }, async (trx) =>
    toRef((await sql<Row>`SELECT * FROM public.app_care_worker_profile_photo(${membershipId}::uuid)`.execute(trx)).rows[0])));
}
