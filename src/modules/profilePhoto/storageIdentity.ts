import { randomUUID } from "node:crypto";
import { env } from "../../config/env.js";
import { deleteProfilePhotoObjectGuarded, getPrivateText, headPrivateBucket, headPrivateObject, listPrivateObjectsAfter, privateStorageFingerprint, putPrivateText } from "../storage/objectStorage.js";
import { withUserContext } from "../../context/tenantContext.js";
import { sql } from "kysely";

/**
 * 229 (laboratorio DUET-FOTO-219): identidad del almacenamiento de documentos y del entorno antes de borrar fotos de perfil.
 *
 * La base guarda un marcador aleatorio, el entorno y una huella del bucket (host + nombre). El bucket guarda el mismo
 * marcador y entorno en _etnara/profile-photo-storage-identity.json. Antes de cualquier borrado automático se compara todo:
 *  - bucket inaccesible o inexistente, marcador ausente o distinto, otro entorno u otra huella → se detiene sin borrar;
 *  - sin vincular todavía: se vincula SOLO en un despliegue nuevo (sin fotos, cola ni reservas en la base, sin marcador y
 *    sin ningún objeto profile-photos/ en el bucket); si no, es decisión del operador (ver la reversión de la 229).
 * Resultados: códigos fijos, nunca claves, nombres de bucket, URL ni credenciales.
 */
export const PROFILE_PHOTO_IDENTITY_KEY = "_etnara/profile-photo-storage-identity.json";
export type IdentityCheck =
  | "OK" | "ENVIRONMENT_UNKNOWN" | "STORAGE_ACCESS_DENIED" | "STORAGE_BUCKET_NOT_FOUND" | "STORAGE_UNREACHABLE"
  | "IDENTITY_UNBOUND" | "IDENTITY_MISSING" | "IDENTITY_MISMATCH" | "ENVIRONMENT_MISMATCH" | "BUCKET_MISMATCH" | "IDENTITY_UNKNOWN";

type Q = { query: <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<{ rows: T[] }> };
type Bound = { marker: string | null; environment: string | null; bucket_fingerprint: string | null };

export function currentEnvironment(): string | null {
  const v = env.ETNARA_ENVIRONMENT ?? env.RAILWAY_ENVIRONMENT_ID ?? null;
  return v && /^[A-Za-z0-9_.:-]{1,80}$/.test(v) ? v : null;
}

export function classifyBucketError(err: unknown): IdentityCheck {
  const e = err as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  const name = e?.name ?? e?.Code ?? ""; const status = e?.$metadata?.httpStatusCode;
  if (status === 403 || status === 401 || ["AccessDenied", "Forbidden", "InvalidAccessKeyId", "SignatureDoesNotMatch"].includes(name)) return "STORAGE_ACCESS_DENIED";
  if (status === 404 || name === "NoSuchBucket" || name === "NotFound") return "STORAGE_BUCKET_NOT_FOUND";
  return "STORAGE_UNREACHABLE";
}

function parseMarker(text: string | null): { marker: string; environment: string } | null | "INVALID" {
  if (text === null) return null;
  try {
    const v = JSON.parse(text) as { marker?: unknown; environment?: unknown };
    if (typeof v.marker === "string" && /^[0-9a-f-]{36}$/i.test(v.marker) && typeof v.environment === "string") return { marker: v.marker.toLowerCase(), environment: v.environment };
    return "INVALID";
  } catch { return "INVALID"; }
}

function compare(bound: Bound, stored: ReturnType<typeof parseMarker>, envNow: string): IdentityCheck {
  if (stored === null) return "IDENTITY_MISSING";
  if (stored === "INVALID") return "IDENTITY_MISMATCH";
  if (stored.marker !== String(bound.marker).toLowerCase()) return "IDENTITY_MISMATCH";
  if (bound.environment !== envNow || stored.environment !== envNow) return "ENVIRONMENT_MISMATCH";
  if (bound.bucket_fingerprint !== privateStorageFingerprint()) return "BUCKET_MISMATCH";
  return "OK";
}

/** Para la tarea (conexión sin contexto de petición). Puede vincular en un despliegue nuevo. */
export async function verifyProfilePhotoStorageIdentity(db: Q, opts: { allowBind: boolean; timeoutMs?: number }): Promise<IdentityCheck> {
  const envNow = currentEnvironment();
  if (!envNow) return "ENVIRONMENT_UNKNOWN";
  try { await headPrivateBucket(opts.timeoutMs); } catch (err) { return classifyBucketError(err); }
  let state: (Bound & { live_photos: number; open_queue: number; open_intents: number }) | undefined;
  try { state = (await db.query<Bound & { live_photos: number; open_queue: number; open_intents: number }>(`SELECT * FROM app_profile_photo_storage_identity_state()`)).rows[0]; }
  catch { return "IDENTITY_UNKNOWN"; }
  let stored: ReturnType<typeof parseMarker>;
  try { stored = parseMarker(await getPrivateText(PROFILE_PHOTO_IDENTITY_KEY, opts.timeoutMs)); } catch (err) { return classifyBucketError(err); }
  if (!state?.marker) {
    if (!opts.allowBind) return "IDENTITY_UNBOUND";
    // Nunca adoptar un marcador que ya esté en el bucket (puede ser de otro entorno) ni vincular un bucket con fotos.
    if (stored !== null) return "IDENTITY_UNBOUND";
    let hasPhotos: boolean;
    try { hasPhotos = (await listPrivateObjectsAfter("profile-photos/", null, 1, opts.timeoutMs)).items.length > 0; } catch (err) { return classifyBucketError(err); }
    if (hasPhotos || state?.live_photos || state?.open_queue || state?.open_intents) return "IDENTITY_UNBOUND";
    const marker = randomUUID();
    try {
      const ok = (await db.query<{ ok: boolean }>(`SELECT app_profile_photo_bind_storage_identity($1::uuid, $2, $3) AS ok`, [marker, envNow, privateStorageFingerprint()])).rows[0]?.ok;
      if (!ok) return "IDENTITY_UNBOUND";
    } catch { return "IDENTITY_UNKNOWN"; }
    try {
      await putPrivateText(PROFILE_PHOTO_IDENTITY_KEY, JSON.stringify({ marker, environment: envNow, note: "ETNARA: identidad del almacenamiento de fotos de perfil. No borrar." }), opts.timeoutMs);
      stored = parseMarker(await getPrivateText(PROFILE_PHOTO_IDENTITY_KEY, opts.timeoutMs));
    } catch (err) { return classifyBucketError(err); }
    return compare({ marker, environment: envNow, bucket_fingerprint: privateStorageFingerprint() }, stored, envNow);
  }
  return compare(state, stored, envNow);
}

// ---------------------------------------------------------------- verificación de un borrado
/** Lo vinculado en la base (para el pedido se guarda unos minutos: no cambia). El marcador del BUCKET se lee siempre. */
let boundCache: { at: number; bound: Bound | null } | null = null;
const BOUND_TTL_MS = 10 * 60_000;
async function boundForRequest(userId: string): Promise<Bound | null> {
  if (boundCache && Date.now() - boundCache.at < BOUND_TTL_MS && boundCache.bound) return boundCache.bound;
  const bound = await withUserContext(userId, async (trx) =>
    (await sql<Bound>`SELECT * FROM public.app_profile_photo_storage_identity_for_requests()`.execute(trx)).rows[0] ?? null);
  boundCache = { at: Date.now(), bound };
  return bound;
}
export function resetProfilePhotoIdentityCacheForTests() { boundCache = null; }

/**
 * Antes de reservar (cuarta y quinta entrega): tiene que haber identidad vinculada, porque sin ella ningún borrado se envía.
 * En un despliegue nuevo la primera subida la vincula con las mismas condiciones que la tarea (sin marcador en el bucket, sin
 * objetos profile-photos/, sin fotos, cola ni reservas en la base). Esto NO autoriza el PUT: antes de él se comprueba la
 * identidad efectiva del bucket (verifyIdentityBeforePut), también cuando la base ya estaba vinculada.
 */
export async function ensureIdentityForUpload(userId: string, timeoutMs = 10_000): Promise<IdentityCheck> {
  let b: Bound | null;
  try { b = await boundForRequest(userId); } catch { return "IDENTITY_UNKNOWN"; }
  if (b?.marker) return "OK";
  boundCache = null;
  const envNow = currentEnvironment();
  if (!envNow) return "ENVIRONMENT_UNKNOWN";
  try { await headPrivateBucket(timeoutMs); } catch (err) { return classifyBucketError(err); }
  let stored: ReturnType<typeof parseMarker>;
  try { stored = parseMarker(await getPrivateText(PROFILE_PHOTO_IDENTITY_KEY, timeoutMs)); } catch (err) { return classifyBucketError(err); }
  // Otra subida simultánea pudo vincular y escribir su marcador entre la lectura de la base y la del bucket: se vuelve a leer
  // la base. Si ya hay vinculación, sigue (la comprobación previa al PUT compara el marcador); si no, no se vincula sola.
  const boundNow = async (): Promise<IdentityCheck> => { boundCache = null; try { return (await boundForRequest(userId))?.marker ? "OK" : "IDENTITY_UNBOUND"; } catch { return "IDENTITY_UNKNOWN"; } };
  if (stored !== null) return boundNow(); // un marcador que la base no conoce: puede ser de otro entorno
  try { if ((await listPrivateObjectsAfter("profile-photos/", null, 1, timeoutMs)).items.length > 0) return boundNow(); }
  catch (err) { return classifyBucketError(err); }
  const marker = randomUUID();
  let ok: boolean;
  try {
    ok = await withUserContext(userId, async (trx) => (await sql<{ ok: boolean }>`
      SELECT public.app_profile_photo_bind_storage_identity_first_upload(${marker}::uuid, ${envNow}, ${privateStorageFingerprint()}) AS ok`.execute(trx)).rows[0]?.ok === true);
  } catch { return "IDENTITY_UNKNOWN"; }
  boundCache = null;
  if (!ok) { // otra subida simultánea (de este u otro proceso) vinculó primero: su marcador es el único válido
    try { b = await boundForRequest(userId); } catch { return "IDENTITY_UNKNOWN"; }
    return b?.marker ? "OK" : "IDENTITY_UNBOUND";
  }
  // El marcador se escribe aquí; si falla (o se pierde la respuesta, o el proceso cae), la comprobación previa al PUT lo
  // completa con el MISMO marcador de la base, solo en las condiciones de completeFirstUploadMarker.
  try { await putPrivateText(PROFILE_PHOTO_IDENTITY_KEY, markerBody(marker, envNow), timeoutMs); }
  catch { /* se resuelve en verifyIdentityBeforePut */ }
  return "OK";
}

const markerBody = (marker: string, environment: string) =>
  JSON.stringify({ marker, environment, note: "ETNARA: identidad del almacenamiento de fotos de perfil. No borrar." });

/**
 * Quinta entrega: identidad efectiva del bucket inmediatamente antes de CADA PUT de una foto, aunque la base ya tenga marcador
 * (HeadBucket + marcador leído en ese momento + entorno + huella). Solo "OK" permite el PUT.
 * Si al bucket le falta el marcador de una vinculación de primera subida, lo completa con el de la base solo si la base sigue
 * sin fotos ni borrados pendientes, la huella y el entorno son los vinculados y el bucket no tiene ningún profile-photos/.
 * Nunca adopta un marcador ajeno ni sobrescribe uno existente.
 */
export async function verifyIdentityBeforePut(userId: string, timeoutMs = 10_000): Promise<IdentityCheck> {
  const bound = () => boundForRequest(userId);
  const c = await storageIdentityNow(bound, timeoutMs);
  if (c !== "IDENTITY_MISSING") return c;
  return completeFirstUploadMarker(userId, timeoutMs);
}

async function completeFirstUploadMarker(userId: string, timeoutMs: number): Promise<IdentityCheck> {
  const envNow = currentEnvironment();
  if (!envNow) return "ENVIRONMENT_UNKNOWN";
  boundCache = null;
  let b: Bound | null;
  try { b = await boundForRequest(userId); } catch { return "IDENTITY_UNKNOWN"; }
  if (!b?.marker) return "IDENTITY_UNBOUND";
  if (b.environment !== envNow) return "ENVIRONMENT_MISMATCH";
  if (b.bucket_fingerprint !== privateStorageFingerprint()) return "BUCKET_MISMATCH";
  let allowed: boolean;
  try {
    allowed = await withUserContext(userId, async (trx) =>
      (await sql<{ ok: boolean }>`SELECT public.app_profile_photo_identity_completion_allowed() AS ok`.execute(trx)).rows[0]?.ok === true);
  } catch { return "IDENTITY_UNKNOWN"; }
  if (!allowed) return "IDENTITY_MISSING";
  try {
    if ((await listPrivateObjectsAfter("profile-photos/", null, 1, timeoutMs)).items.length > 0) return "IDENTITY_MISSING";
    if (parseMarker(await getPrivateText(PROFILE_PHOTO_IDENTITY_KEY, timeoutMs)) !== null) return storageIdentityNow(() => Promise.resolve(b), timeoutMs);
    await putPrivateText(PROFILE_PHOTO_IDENTITY_KEY, markerBody(String(b.marker), envNow), timeoutMs);
  } catch (err) { return classifyBucketError(err); }
  return storageIdentityNow(() => Promise.resolve(b), timeoutMs);
}

export type AbsentCheck = "ABSENT" | "PRESENT" | IdentityCheck;

/**
 * Identidad AHORA: el bucket responde, su marcador (leído en este momento, nunca de una caché) coincide con lo vinculado
 * en la base, el entorno del proceso es el vinculado y la huella del bucket configurado también. Se ejecuta inmediatamente
 * antes de cada DeleteObject y otra vez al verificar el borrado.
 */
export async function storageIdentityNow(bound: () => Promise<Bound | null>, timeoutMs?: number): Promise<IdentityCheck> {
  const envNow = currentEnvironment();
  if (!envNow) return "ENVIRONMENT_UNKNOWN";
  let b: Bound | null;
  try { b = await bound(); } catch { return "IDENTITY_UNKNOWN"; }
  if (!b?.marker) return "IDENTITY_UNBOUND";
  try { await headPrivateBucket(timeoutMs); } catch (err) { return classifyBucketError(err); }
  let stored: ReturnType<typeof parseMarker>;
  try { stored = parseMarker(await getPrivateText(PROFILE_PHOTO_IDENTITY_KEY, timeoutMs)); } catch (err) { return classifyBucketError(err); }
  return compare(b, stored, envNow);
}

/**
 * ¿Está de verdad borrado? Solo "ABSENT" cuenta: HeadObject 404 de la clave y, en esa misma comprobación, la identidad
 * leída del bucket es la correcta (un HEAD 404 no distingue «no existe el objeto» de «otro bucket» o «no existe el bucket»).
 */
export async function verifyProfilePhotoAbsent(key: string, bound: () => Promise<Bound | null>, timeoutMs?: number): Promise<AbsentCheck> {
  const h = await headPrivateObject(key, timeoutMs);
  if (h === "PRESENT") return "PRESENT";
  if (h === "ACCESS_DENIED") return "STORAGE_ACCESS_DENIED";
  if (h === "UNREACHABLE") return "STORAGE_UNREACHABLE";
  const c = await storageIdentityNow(bound, timeoutMs);
  return c === "OK" ? "ABSENT" : c;
}

/**
 * Borrar y verificar con identidad: identidad → DeleteObject → HeadObject + identidad. Si la identidad no cuadra no se envía
 * ningún DeleteObject. Devuelve "ABSENT" solo si está verificado.
 */
export async function deleteAndVerifyProfilePhoto(key: string, bound: () => Promise<Bound | null>, timeoutMs?: number): Promise<AbsentCheck | "KEY_INVALID"> {
  const sent = await deleteProfilePhotoObjectGuarded(key, () => storageIdentityNow(bound, timeoutMs), timeoutMs);
  if (sent !== "SENT") return sent as IdentityCheck | "KEY_INVALID";
  return verifyProfilePhotoAbsent(key, bound, timeoutMs);
}

export const deleteAndVerifyForRequest = (userId: string, key: string) => deleteAndVerifyProfilePhoto(key, () => boundForRequest(userId));
export const boundForJob = (db: Q) => async (): Promise<Bound | null> =>
  (await db.query<Bound>(`SELECT marker, environment, bucket_fingerprint FROM app_profile_photo_storage_identity_state()`)).rows[0] ?? null;
