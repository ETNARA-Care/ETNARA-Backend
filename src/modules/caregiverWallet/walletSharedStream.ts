import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Response } from "express";
import { openPrivateObjectStream } from "../storage/objectStorage.js";
import { sql } from "kysely";
import { withTenantContext } from "../../context/tenantContext.js";
import { WalletError, mapDbError } from "./caregiverWallet.service.js";
import { walletDownloadLimiter } from "./walletDownloadLimiter.js";
import { GuardedStream, StreamAbort } from "./walletStreamGuard.js";

/**
 * 192 · Descarga de un documento compartido A TRAVÉS DEL BACKEND (opción B aprobada por Rafa el 7-dic-2026).
 *
 * 1) La base autoriza y audita (permiso, consentimiento, relación laboral, organización operativa, persona
 *    autorizada, tipo habilitado, alcance DOCUMENT, versión vigente).
 * 2) El backend lee el objeto de S3 en streaming y lo reenvía: la organización nunca recibe una URL firmada ni la
 *    clave del almacenamiento, y el archivo nunca se carga entero en memoria (búfer de ~64 KiB).
 * 3) Mientras transmite, repite la comprobación completa en la base como mucho cada RECHECK_MS. Si deja de
 *    cumplirse (p. ej., el cuidador revoca), corta la transmisión.
 * 4) El último fragmento se retiene hasta que (a) el hash sha256 coincide con el guardado al subir y (b) una
 *    comprobación final en la base confirma que el acceso sigue vigente. Si algo falla, el archivo llega incompleto
 *    (Content-Length no se cumple) y el cliente lo descarta.
 * 5) Sin caché en ningún punto: no-store, private, no-cache, max-age=0; Pragma y Expires; nosniff; CSP sandbox.
 */
export const STREAM_MAX_SECONDS = 120;

/** Autoriza (y audita) una descarga de la organización. Lo devuelto es interno del backend: nunca sale en la respuesta. */
export async function authorizeSharedDownload(userId: string, organizationId: string, workerId: string, grantId: string) {
  return withTenantContext({ userId, organizationId }, async (trx) => {
    try {
      const r = await sql<{ file_id: string; storage_key: string; original_filename: string; content_type: string; size_bytes: string; sha256: string }>`
        SELECT file_id, storage_key, original_filename, content_type, size_bytes, sha256
          FROM public.app_wallet_org_issue_download(${workerId}::uuid, ${grantId}::uuid)`.execute(trx);
      const f = r.rows[0];
      return { fileId: f.file_id, storageKey: f.storage_key, filename: f.original_filename, contentType: f.content_type,
        sizeBytes: Number(f.size_bytes), sha256: f.sha256 };
    } catch (error) { mapDbError(error); }
  });
}

/** Repite TODAS las comprobaciones durante la transmisión (sin registrar nada). */
export async function isSharedDownloadAllowed(userId: string, organizationId: string, workerId: string, grantId: string, fileId: string) {
  try {
    return await withTenantContext({ userId, organizationId }, async (trx) => {
      const r = await sql<{ ok: boolean }>`
        SELECT public.app_wallet_org_download_allowed(${workerId}::uuid, ${grantId}::uuid, ${fileId}::uuid) AS ok`.execute(trx);
      return r.rows[0]?.ok === true;
    });
  } catch {
    return false; // ante la duda (membresía perdida, base no disponible), se corta: falla cerrada
  }
}

/** Nombre seguro para Content-Disposition (ASCII de reserva + UTF-8 según RFC 6266/5987). */
export function attachmentDisposition(filename: string): string {
  const ascii = filename.normalize("NFKD").replace(/[^\x20-\x7e]/g, "_").replace(/["\\;\r\n]/g, "_").slice(0, 150) || "documento";
  const utf8 = encodeURIComponent(filename.slice(0, 150)).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

export function setNoStoreDocumentHeaders(res: Response, contentType: string, filename: string, size: number) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private, max-age=0");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  res.setHeader("Surrogate-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Content-Type", contentType);
  res.setHeader("Content-Disposition", attachmentDisposition(filename));
  res.setHeader("Content-Length", String(size));
  res.setHeader("Access-Control-Expose-Headers", "Content-Disposition, Content-Length");
}


export type StreamOutcome = "COMPLETED" | "REVOKED" | "INTEGRITY" | "LENGTH" | "TIMEOUT" | "CLIENT_GONE" | "STORAGE";

/**
 * Atiende GET …/shared-credentials/:grantId/download. Lanza WalletError antes de enviar cabeceras (la ruta responde
 * JSON); después de empezar a transmitir, cualquier fallo corta la conexión.
 */
export async function streamSharedDocument(res: Response, p: { userId: string; orgId: string; workerId: string; grantId: string }): Promise<StreamOutcome> {
  const release = walletDownloadLimiter.tryAcquire(p.userId);
  if (!release) throw new WalletError("WALLET_DOWNLOAD_BUSY", 429);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(new StreamAbort("TIMEOUT")), STREAM_MAX_SECONDS * 1000);
  try {
    const file = await authorizeSharedDownload(p.userId, p.orgId, p.workerId, p.grantId);
    let source: Awaited<ReturnType<typeof openPrivateObjectStream>>;
    try {
      source = await openPrivateObjectStream(file.storageKey, abort.signal);
    } catch {
      throw new WalletError("STORAGE_UNAVAILABLE", 503);
    }
    if (source.contentLength !== null && source.contentLength !== file.sizeBytes) {
      (source.body as Readable).destroy?.();
      throw new WalletError("STORAGE_UNAVAILABLE", 503);
    }
    const guard = new GuardedStream({
      expectedSize: file.sizeBytes, expectedSha256: file.sha256,
      stillAllowed: () => isSharedDownloadAllowed(p.userId, p.orgId, p.workerId, p.grantId, file.fileId),
    });
    setNoStoreDocumentHeaders(res, file.contentType, file.filename, file.sizeBytes);
    res.status(200);
    res.once("close", () => { if (!res.writableFinished) abort.abort(new Error("CLIENT_GONE")); });
    try {
      await pipeline(source.body as Readable, guard, res, { signal: abort.signal });
      return "COMPLETED";
    } catch (error) {
      if (!res.destroyed) res.destroy();
      const reason = error instanceof StreamAbort ? error.reason
        : abort.signal.reason instanceof StreamAbort ? abort.signal.reason.reason
        : res.writableFinished ? "COMPLETED" : abort.signal.aborted ? "CLIENT_GONE" : "STORAGE";
      return reason as StreamOutcome;
    }
  } finally {
    clearTimeout(timer);
    release();
  }
}
