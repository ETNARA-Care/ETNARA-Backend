import { CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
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

export async function uploadPrivateObject(storageKey: string, contentType: string, body: Buffer) {
  const { s3, bucket } = client();
  await s3.send(new PutObjectCommand({
    Bucket: bucket,
    Key: storageKey,
    ContentType: contentType,
    ContentLength: body.byteLength,
    Body: body,
  }));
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
  const { s3, bucket } = client();
  await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: storageKey }));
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
