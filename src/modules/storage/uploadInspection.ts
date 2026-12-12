import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import sharp from "sharp";
import { detectKind, sanitizeImage, UnsupportedImageError } from "../activityPhotos/imageSanitizer.js";
import { WalletFileRejectedError, inspectPdf, sanitizeWalletImage } from "../caregiverWallet/walletFileInspection.js";

/**
 * Auditoría de seguridad de 14 puntos (8-dic-2026), punto 12: inspección común de archivos subidos.
 *
 * Reglas (falla cerrada):
 *  - El tipo lo decide el CONTENIDO (firma + estructura), nunca el Content-Type del navegador ni la extensión.
 *  - Lista explícita por endpoint. Fuera de ella: rechazo. HTML, SVG, XML, ejecutables, ZIP genéricos, Word antiguo
 *    (.doc, OLE con posibles macros), RTF y cualquier formato sin firma conocida no se aceptan nunca.
 *  - PDF: misma inspección estructural que la cartera (JavaScript, Launch, archivos incrustados, XFA, cifrado, bombas
 *    de compresión con tope de 40 MB descomprimidos).
 *  - Imágenes: se decodifican y se vuelven a codificar como JPEG (sharp, límite de píxeles). Lo que vaya detrás de
 *    los píxeles (políglotas, EXIF/GPS) desaparece.
 *  - Word (.docx): ZIP estricto sin datos antes ni después, sin ZIP64, sin cifrado, sin rutas raras, con límites de
 *    entradas, tamaño descomprimido declarado y ratio; sin macros, ActiveX ni objetos incrustados. El servidor solo
 *    descomprime [Content_Types].xml (máx. 1 MB); el resto nunca se descomprime aquí.
 *  - Concurrencia acotada: como mucho INSPECTION_SLOTS inspecciones a la vez y una cola corta; si se llena, 503.
 */

export type UploadKind = "pdf" | "jpeg" | "png" | "webp" | "heic" | "docx";

export type UploadRejectCode =
  | "UPLOAD_FILE_EMPTY" | "UPLOAD_FILE_TOO_LARGE" | "UPLOAD_TYPE_NOT_ALLOWED" | "UPLOAD_TYPE_MISMATCH"
  | "UPLOAD_FILE_UNREADABLE" | "UPLOAD_PDF_ENCRYPTED" | "UPLOAD_PDF_ACTIVE_CONTENT" | "UPLOAD_PDF_MALFORMED"
  | "UPLOAD_COMPRESSION_LIMIT" | "UPLOAD_IMAGE_TOO_SMALL" | "UPLOAD_DOCX_MALFORMED" | "UPLOAD_DOCX_ACTIVE_CONTENT"
  | "UPLOAD_BUSY";

export class UploadRejectedError extends Error {
  constructor(public readonly code: UploadRejectCode) { super(code); this.name = "UploadRejectedError"; }
}

/** HTTP para cada rechazo: 413 tamaño, 503 ocupado, 415 tipo, 422 contenido inaceptable. */
export function uploadRejectStatus(code: UploadRejectCode): number {
  if (code === "UPLOAD_FILE_TOO_LARGE") return 413;
  if (code === "UPLOAD_BUSY") return 503;
  if (code === "UPLOAD_TYPE_NOT_ALLOWED" || code === "UPLOAD_TYPE_MISMATCH") return 415;
  return 422;
}

export const DOCX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const CONTENT_TYPES: Record<UploadKind, string> = {
  pdf: "application/pdf", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic", docx: DOCX_CONTENT_TYPE,
};
export function contentTypeOfKind(kind: UploadKind): string { return CONTENT_TYPES[kind]; }

/** Tipos que el navegador puede mostrar dentro de la página sin ejecutar nada (visor de PDF o imagen). */
export const INLINE_SAFE_CONTENT_TYPES: ReadonlySet<string> = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);
/** Tipos que se entregan con su tipo real, pero siempre como descarga. */
const ATTACHMENT_CONTENT_TYPES: ReadonlySet<string> = new Set([DOCX_CONTENT_TYPE]);

/**
 * Política de entrega para un tipo GUARDADO (incluye registros antiguos que nunca pasaron por esta inspección):
 * solo los tipos seguros se muestran en línea; cualquier otro se fuerza a descarga como application/octet-stream,
 * así un HTML o SVG antiguo nunca se interpreta en el navegador.
 */
export function deliveryPolicy(storedContentType: string, requested: "inline" | "attachment" = "inline"): { contentType: string; disposition: "inline" | "attachment" } {
  const type = String(storedContentType ?? "").trim().toLowerCase().split(";")[0].trim();
  if (INLINE_SAFE_CONTENT_TYPES.has(type)) return { contentType: type, disposition: requested };
  if (ATTACHMENT_CONTENT_TYPES.has(type)) return { contentType: type, disposition: "attachment" };
  return { contentType: "application/octet-stream", disposition: "attachment" };
}

// ---------------------------------------------------------------- DOCX

const DOCX_MAX_ENTRIES = 1000;
const DOCX_MAX_UNCOMPRESSED_TOTAL = 60 * 1024 * 1024;
const DOCX_MAX_RATIO = 150;
const DOCX_MAX_CONTENT_TYPES_XML = 1024 * 1024;
const DOCX_MAIN_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";

interface ZipEntry { name: string; method: number; flags: number; compressedSize: number; uncompressedSize: number; localOffset: number }

function rejectDocx(): never { throw new UploadRejectedError("UPLOAD_DOCX_MALFORMED"); }

function readZipEntries(buf: Buffer): ZipEntry[] {
  if (buf.length < 22 + 30 || buf.readUInt32LE(0) !== 0x04034b50) rejectDocx();
  // Fin del directorio central: sin comentario ni datos detrás (bloquea políglotas con carga al final).
  const eocd = buf.length - 22;
  if (buf.readUInt32LE(eocd) !== 0x06054b50) rejectDocx();
  const diskNo = buf.readUInt16LE(eocd + 4), cdDisk = buf.readUInt16LE(eocd + 6);
  const entriesHere = buf.readUInt16LE(eocd + 8), entriesTotal = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12), cdOffset = buf.readUInt32LE(eocd + 16), commentLen = buf.readUInt16LE(eocd + 20);
  if (diskNo !== 0 || cdDisk !== 0 || commentLen !== 0 || entriesHere !== entriesTotal) rejectDocx();
  if (entriesTotal === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) rejectDocx(); // ZIP64
  if (entriesTotal === 0 || entriesTotal > DOCX_MAX_ENTRIES) rejectDocx();
  if (cdOffset + cdSize !== eocd) rejectDocx(); // sin huecos entre el directorio central y su final

  const entries: ZipEntry[] = [];
  const names = new Set<string>();
  let p = cdOffset;
  let total = 0;
  for (let i = 0; i < entriesTotal; i++) {
    if (p + 46 > eocd || buf.readUInt32LE(p) !== 0x02014b50) rejectDocx();
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20), uncompressedSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), entryCommentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    if (p + 46 + nameLen + extraLen + entryCommentLen > eocd) rejectDocx();
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + entryCommentLen;

    if (flags & 0x0001) throw new UploadRejectedError("UPLOAD_DOCX_MALFORMED"); // cifrado
    if (method !== 0 && method !== 8) rejectDocx();
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) rejectDocx();
    if (!name || name.length > 255 || name.startsWith("/") || name.includes("\\") || name.includes("\0")
      || name.split("/").some((seg) => seg === ".." || seg === ".") || /^[a-zA-Z]:/.test(name)) rejectDocx();
    if (names.has(name.toLowerCase())) rejectDocx(); // nombres duplicados: cada lector elegiría uno distinto
    names.add(name.toLowerCase());
    if (localOffset + 30 > cdOffset || buf.readUInt32LE(localOffset) !== 0x04034b50) rejectDocx();
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    if (buf.toString("utf8", localOffset + 30, localOffset + 30 + localNameLen) !== name) rejectDocx();
    if (method === 0 && compressedSize !== uncompressedSize) rejectDocx();
    if (compressedSize > 0 && uncompressedSize / compressedSize > DOCX_MAX_RATIO) throw new UploadRejectedError("UPLOAD_COMPRESSION_LIMIT");
    if (compressedSize === 0 && uncompressedSize > 0) throw new UploadRejectedError("UPLOAD_COMPRESSION_LIMIT");
    total += uncompressedSize;
    if (total > DOCX_MAX_UNCOMPRESSED_TOTAL) throw new UploadRejectedError("UPLOAD_COMPRESSION_LIMIT");
    entries.push({ name, method, flags, compressedSize, uncompressedSize, localOffset });
  }
  if (p !== eocd) rejectDocx();
  return entries;
}

function readEntry(buf: Buffer, e: ZipEntry, maxBytes: number): Buffer {
  if (e.uncompressedSize > maxBytes) throw new UploadRejectedError("UPLOAD_COMPRESSION_LIMIT");
  const nameLen = buf.readUInt16LE(e.localOffset + 26), extraLen = buf.readUInt16LE(e.localOffset + 28);
  const start = e.localOffset + 30 + nameLen + extraLen;
  if (start + e.compressedSize > buf.length) rejectDocx();
  const raw = buf.subarray(start, start + e.compressedSize);
  if (e.method === 0) return raw;
  try {
    const out = inflateRawSync(raw, { maxOutputLength: maxBytes });
    if (out.length !== e.uncompressedSize) rejectDocx(); // el tamaño declarado mentía
    return out;
  } catch (error) {
    if (error instanceof UploadRejectedError) throw error;
    throw new UploadRejectedError("UPLOAD_COMPRESSION_LIMIT");
  }
}

const DOCX_FORBIDDEN_NAME = /(^|\/)(vbaproject\.bin|vbadata\.xml)$|(^|\/)activex\/|(^|\/)embeddings\/|oleobject[^/]*$|\.(exe|dll|js|vbs|hta|bat|cmd|ps1|scr|jar|msi|lnk|sh)$/i;

/** Inspección estructural de un .docx. Lanza UploadRejectedError si no es aceptable. */
export function inspectDocx(buf: Buffer): void {
  const entries = readZipEntries(buf);
  const byName = new Map(entries.map((e) => [e.name, e]));
  for (const e of entries) if (DOCX_FORBIDDEN_NAME.test(e.name)) throw new UploadRejectedError("UPLOAD_DOCX_ACTIVE_CONTENT");
  const ct = byName.get("[Content_Types].xml");
  if (!ct || !byName.has("word/document.xml")) rejectDocx();
  const xml = readEntry(buf, ct, DOCX_MAX_CONTENT_TYPES_XML).toString("utf8");
  if (/macroEnabled|vbaProject|activeX|oleObject/i.test(xml)) throw new UploadRejectedError("UPLOAD_DOCX_ACTIVE_CONTENT");
  const main = /<Override\b[^>]*PartName="\/word\/document\.xml"[^>]*>/i.exec(xml)?.[0] ?? "";
  if (!main.includes(`ContentType="${DOCX_MAIN_TYPE}"`)) rejectDocx();
}

// ---------------------------------------------------------------- concurrencia

const INSPECTION_SLOTS = 3;
const INSPECTION_MAX_QUEUED = 12;
let activeInspections = 0;
const waiting: Array<() => void> = [];

async function withInspectionSlot<T>(work: () => Promise<T>): Promise<T> {
  if (activeInspections >= INSPECTION_SLOTS) {
    if (waiting.length >= INSPECTION_MAX_QUEUED) throw new UploadRejectedError("UPLOAD_BUSY");
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else {
    activeInspections++;
  }
  try { return await work(); }
  finally {
    const next = waiting.shift();
    if (next) next(); else activeInspections--;
  }
}

// ---------------------------------------------------------------- entrada única

export interface InspectUploadOptions {
  allowed: readonly UploadKind[];
  maxBytes: number;
  /** Tipo declarado por el cliente; si se da, debe coincidir con el real (después de normalizar). */
  declaredContentType?: string;
  filename?: string;
  /** false: las imágenes se validan (decodificación completa con límite) sin reescribirse. Para flujos que ya
   *  registraron el tamaño exacto del archivo antes de subirlo (credenciales). Por defecto se reescriben. */
  reencodeImages?: boolean;
}

export interface InspectedUpload { body: Buffer; kind: UploadKind; contentType: string; sha256: string; filename: string }

const EXTENSIONS: Record<UploadKind, string> = { pdf: ".pdf", jpeg: ".jpg", png: ".png", webp: ".webp", heic: ".heic", docx: ".docx" };

/** Nombre visible seguro: sin rutas ni caracteres de control, acotado y con la extensión del tipo real. */
export function safeUploadFilename(raw: string | undefined, kind: UploadKind): string {
  const base = String(raw ?? "")
    .split(/[\\/]/).pop()!
    .normalize("NFC")
    .replace(/(\.[A-Za-z0-9]{1,5})+$/, "")
    .replace(/[^\p{L}\p{N} ._()-]/gu, "")
    .replace(/\s+/g, " ")
    .replace(/^[ .]+|[ .]+$/g, "")
    .slice(0, 120);
  return (base || "documento") + EXTENSIONS[kind];
}

function detectUploadKind(buf: Buffer): UploadKind | null {
  const kind = detectKind(buf);
  if (kind === "pdf" || kind === "jpeg" || kind === "png" || kind === "webp" || kind === "heic") return kind;
  if (buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50) return "docx"; // ZIP: solo vale si pasa inspectDocx
  return null;
}

function normalizeDeclared(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const t = value.trim().toLowerCase().split(";")[0].trim();
  return t === "image/jpg" || t === "image/pjpeg" ? "image/jpeg" : t === "image/heif" ? "image/heic" : t;
}

function mapWallet(error: unknown): never {
  if (error instanceof WalletFileRejectedError) {
    const map: Record<string, UploadRejectCode> = {
      WALLET_PDF_ENCRYPTED: "UPLOAD_PDF_ENCRYPTED", WALLET_PDF_ACTIVE_CONTENT: "UPLOAD_PDF_ACTIVE_CONTENT",
      WALLET_PDF_MALFORMED: "UPLOAD_PDF_MALFORMED", WALLET_FILE_COMPRESSION_LIMIT: "UPLOAD_COMPRESSION_LIMIT",
      WALLET_IMAGE_TOO_SMALL: "UPLOAD_IMAGE_TOO_SMALL",
    };
    throw new UploadRejectedError(map[error.code] ?? "UPLOAD_FILE_UNREADABLE");
  }
  if (error instanceof UnsupportedImageError) {
    throw new UploadRejectedError(error.message === "PHOTO_BUSY" ? "UPLOAD_BUSY" : error.message === "PHOTO_TOO_SMALL" ? "UPLOAD_IMAGE_TOO_SMALL" : "UPLOAD_FILE_UNREADABLE");
  }
  throw error;
}

async function validateImageWithoutRewrite(body: Buffer): Promise<void> {
  try {
    // Decodificación completa (no solo la cabecera) con límite de píxeles: un archivo que solo "parece" imagen falla.
    const { info } = await sharp(body, { failOn: "error", limitInputPixels: 60_000_000, animated: false }).raw().toBuffer({ resolveWithObject: true });
    if (info.width < 16 || info.height < 16) throw new UploadRejectedError("UPLOAD_IMAGE_TOO_SMALL");
  } catch (error) {
    if (error instanceof UploadRejectedError) throw error;
    throw new UploadRejectedError("UPLOAD_FILE_UNREADABLE");
  }
}

export async function inspectUpload(body: Buffer, opts: InspectUploadOptions): Promise<InspectedUpload> {
  if (!Buffer.isBuffer(body) || body.length === 0) throw new UploadRejectedError("UPLOAD_FILE_EMPTY");
  if (body.length > opts.maxBytes) throw new UploadRejectedError("UPLOAD_FILE_TOO_LARGE");
  const kind = detectUploadKind(body);
  if (!kind || !opts.allowed.includes(kind)) throw new UploadRejectedError("UPLOAD_TYPE_NOT_ALLOWED");
  const declared = normalizeDeclared(opts.declaredContentType);
  if (declared !== undefined && declared !== "application/octet-stream" && declared !== CONTENT_TYPES[kind]) {
    throw new UploadRejectedError("UPLOAD_TYPE_MISMATCH");
  }

  return withInspectionSlot(async () => {
    let out = body;
    let outKind: UploadKind = kind;
    if (kind === "pdf") {
      try { inspectPdf(body); } catch (e) { mapWallet(e); }
    } else if (kind === "docx") {
      inspectDocx(body);
    } else if (opts.reencodeImages === false) {
      if (kind === "heic") throw new UploadRejectedError("UPLOAD_TYPE_NOT_ALLOWED"); // sin reescritura no hay forma segura de validarla
      await validateImageWithoutRewrite(body);
    } else {
      try { out = kind === "heic" ? (await sanitizeImage(body)).body : await sanitizeWalletImage(body); } catch (e) { mapWallet(e); }
      outKind = "jpeg";
    }
    if (out.length > opts.maxBytes) throw new UploadRejectedError("UPLOAD_FILE_TOO_LARGE");
    return {
      body: out, kind: outKind, contentType: CONTENT_TYPES[outKind],
      sha256: createHash("sha256").update(out).digest("hex"), filename: safeUploadFilename(opts.filename, outKind),
    };
  });
}
