import { createHash } from "node:crypto";
import { CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { env } from "../../config/env.js";

export class StorageNotConfiguredError extends Error {
  constructor() {
    super("STORAGE_NOT_CONFIGURED");
    this.name = "StorageNotConfiguredError";
  }
}

function config() {
  const values = [env.STORAGE_ENDPOINT, env.STORAGE_REGION, env.STORAGE_BUCKET, env.STORAGE_ACCESS_KEY_ID, env.STORAGE_SECRET_ACCESS_KEY];
  if (values.some(Boolean) && !values.every(Boolean)) throw new StorageNotConfiguredError();
  if (!values.every(Boolean)) throw new StorageNotConfiguredError();
  return {
    endpoint: env.STORAGE_ENDPOINT!,
    region: env.STORAGE_REGION!,
    bucket: env.STORAGE_BUCKET!,
    accessKeyId: env.STORAGE_ACCESS_KEY_ID!,
    secretAccessKey: env.STORAGE_SECRET_ACCESS_KEY!,
  };
}

function client() {
  const storage = config();
  return {
    bucket: storage.bucket,
    s3: new S3Client({
      endpoint: storage.endpoint,
      region: storage.region,
      forcePathStyle: env.STORAGE_FORCE_PATH_STYLE,
      credentials: { accessKeyId: storage.accessKeyId, secretAccessKey: storage.secretAccessKey },
    }),
  };
}

export async function createPrivateUploadUrl(storageKey: string, contentType: string) {
  const { s3, bucket } = client();
  return getSignedUrl(s3, new PutObjectCommand({ Bucket: bucket, Key: storageKey, ContentType: contentType }), { expiresIn: 300 });
}

export async function uploadPrivateObject(storageKey: string, contentType: string, body: Buffer, timeoutMs?: number) {
  const { s3, bucket } = client();
  await s3.send(new PutObjectCommand({
    Bucket: bucket,
    Key: storageKey,
    ContentType: contentType,
    ContentLength: body.byteLength,
    Body: body,
  }), timeoutMs ? { abortSignal: AbortSignal.timeout(timeoutMs) } : undefined);
}

/**
 * Server-side copy inside the same private bucket (the bytes never pass through the app).
 * Used when a document version keeps its file but changes metadata: every version row owns
 * its own key (storage_key is UNIQUE), and the source object is never modified or deleted.
 */
export async function copyPrivateObject(sourceKey: string, targetKey: string) {
  const { s3, bucket } = client();
  const encoded = sourceKey.split("/").map(encodeURIComponent).join("/");
  await s3.send(new CopyObjectCommand({ Bucket: bucket, CopySource: `${bucket}/${encoded}`, Key: targetKey, MetadataDirective: "COPY" }));
}

/** Removes one object. Only used to undo an upload whose database row was never written. */
export async function deletePrivateObject(storageKey: string) {
  // 229 (laboratorio): las fotos de perfil y el marcador de identidad solo se borran con deleteProfilePhotoObjectGuarded.
  if (storageKey.startsWith("profile-photos/") || storageKey.startsWith("_etnara/")) throw new Error("PROFILE_PHOTO_DELETE_REQUIRES_IDENTITY_CHECK");
  const { s3, bucket } = client();
  await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: storageKey }));
}

// ------------------------------------------------------------------ 229 (laboratorio DUET-FOTO-219): limpieza de fotos de perfil
// Cada llamada lleva un plazo (AbortSignal): una llamada colgada no puede bloquear la tarea indefinidamente.
const DEFAULT_STORAGE_TIMEOUT_MS = 30_000;
const sendOpts = (timeoutMs?: number) => ({ abortSignal: AbortSignal.timeout(timeoutMs ?? DEFAULT_STORAGE_TIMEOUT_MS) });

/** Huella del bucket configurado (host del punto de acceso + nombre), sin revelar ninguno de los dos. */
export function privateStorageFingerprint(): string {
  const storage = config();
  let host = storage.endpoint;
  try { host = new URL(storage.endpoint).host.toLowerCase(); } catch { /* se usa tal cual */ }
  return createHash("sha256").update(`${host}|${storage.bucket}`).digest("hex").slice(0, 32);
}

/** Una página de claves bajo un prefijo, en orden, a partir de una clave (cursor estable entre pasadas). */
export async function listPrivateObjectsAfter(prefix: string, startAfter: string | null, maxKeys = 1000, timeoutMs?: number):
  Promise<{ items: { key: string; lastModified: Date | null }[]; truncated: boolean; lastKey: string | null }> {
  const { s3, bucket } = client();
  const r = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, StartAfter: startAfter ?? undefined, MaxKeys: maxKeys }), sendOpts(timeoutMs));
  const items = (r.Contents ?? []).map((o) => ({ key: o.Key ?? "", lastModified: o.LastModified ?? null })).filter((o) => o.key);
  return { items, truncated: !!r.IsTruncated, lastKey: items.length ? items[items.length - 1].key : startAfter };
}

const PROFILE_PHOTO_KEY_RE = /^profile-photos\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.jpg$/;
/**
 * 229 (cuarta entrega): ÚNICO camino para borrar un archivo de foto de perfil. Antes de enviar el DeleteObject ejecuta
 * `checkIdentity` (identidad del bucket y del entorno, leída del bucket en ese momento) y solo borra si devuelve "OK".
 * Entre esa comprobación y el DeleteObject media una sola petición HTTP; ver el anexo sobre ese margen.
 */
export async function deleteProfilePhotoObjectGuarded(storageKey: string, checkIdentity: () => Promise<string>, timeoutMs?: number): Promise<string> {
  if (!PROFILE_PHOTO_KEY_RE.test(storageKey)) return "KEY_INVALID";
  const identity = await checkIdentity();
  if (identity !== "OK") return identity;
  const { s3, bucket } = client();
  await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: storageKey }), sendOpts(timeoutMs));
  return "SENT";
}

export async function headPrivateBucket(timeoutMs?: number) {
  const { s3, bucket } = client();
  await s3.send(new HeadBucketCommand({ Bucket: bucket }), sendOpts(timeoutMs));
}

/** Texto pequeño (el marcador de identidad). null si no existe. */
export async function getPrivateText(storageKey: string, timeoutMs?: number): Promise<string | null> {
  const { s3, bucket } = client();
  try {
    const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: storageKey }), sendOpts(timeoutMs));
    return (await r.Body?.transformToString("utf-8")) ?? "";
  } catch (err) {
    const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (e?.name === "NoSuchKey") return null;
    throw err;
  }
}

export async function putPrivateText(storageKey: string, text: string, timeoutMs?: number) {
  const { s3, bucket } = client();
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: storageKey, Body: text, ContentType: "application/json" }), sendOpts(timeoutMs));
}

export type HeadResult = "PRESENT" | "ABSENT" | "ACCESS_DENIED" | "UNREACHABLE";
/** HeadObject de una clave. Un 404 de HEAD no distingue «no existe el objeto» de «no existe el bucket»: quien
 * necesite saberlo debe comprobar además el marcador de identidad (ver verifyProfilePhotoAbsent). */
export async function headPrivateObject(storageKey: string, timeoutMs?: number): Promise<HeadResult> {
  const { s3, bucket } = client();
  try { await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: storageKey }), sendOpts(timeoutMs)); return "PRESENT"; } catch (err) {
    const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
    const status = e?.$metadata?.httpStatusCode;
    if (status === 404 || e?.name === "NotFound" || e?.name === "NoSuchKey") return "ABSENT";
    if (status === 403 || status === 401 || e?.name === "AccessDenied" || e?.name === "Forbidden") return "ACCESS_DENIED";
    return "UNREACHABLE";
  }
}

export async function inspectPrivateObject(storageKey: string) {
  const { s3, bucket } = client();
  const result = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: storageKey }));
  return { sizeBytes: result.ContentLength ?? 0, contentType: result.ContentType ?? "" };
}

export async function createPrivateDownloadUrl(
  storageKey: string,
  filename: string,
  contentType: string,
  options: { expiresInSeconds?: number; disposition?: "inline" | "attachment" } = {},
) {
  const { s3, bucket } = client();
  const safeFilename = filename.replace(/["\\\r\n]/g, "_");
  return getSignedUrl(s3, new GetObjectCommand({
    Bucket: bucket,
    Key: storageKey,
    ResponseContentType: contentType,
    ResponseContentDisposition: `${options.disposition ?? "inline"}; filename="${safeFilename}"`,
  }), { expiresIn: options.expiresInSeconds ?? 300 });
}

/**
 * Lectura en streaming de un objeto privado (192): el backend transmite el archivo sin cargarlo entero en memoria y
 * sin entregar una URL firmada. `signal` corta la descarga desde S3 si el cliente se va o si se revoca el acceso.
 */
export async function openPrivateObjectStream(storageKey: string, signal?: AbortSignal) {
  const { s3, bucket } = client();
  const out = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: storageKey }), { abortSignal: signal });
  const body = out.Body as NodeJS.ReadableStream & { destroy?: (error?: Error) => void } | undefined;
  if (!body) throw new Error("STORAGE_EMPTY_BODY");
  return { body, contentLength: typeof out.ContentLength === "number" ? out.ContentLength : null };
}
