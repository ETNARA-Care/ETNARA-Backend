import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import sharp, { type OutputInfo } from "sharp";
import { detectKind } from "../activityPhotos/imageSanitizer.js";

/**
 * Cartera del cuidador (191): validación de archivos ANTES de guardar nada.
 *   - El tipo se decide por la firma real del archivo (no por la extensión ni por lo que diga el cliente) y debe
 *     coincidir con el Content-Type declarado. Solo PDF, JPEG y PNG.
 *   - Imágenes: se decodifican y se vuelven a codificar como JPEG (sharp) con límite de píxeles. Eso elimina EXIF,
 *     GPS, XMP, ICC y cualquier carga escondida detrás de los píxeles (políglotas).
 *   - PDF: se rechaza el contenido activo o peligroso (JavaScript, Launch, archivos incrustados, XFA, envío de
 *     formularios, RichMedia) también dentro de flujos comprimidos y con nombres ofuscados (#xx), y los PDF cifrados.
 *     La descompresión tiene tope (defensa ante bombas de compresión).
 *   - Nunca se guarda el nombre original tal cual: se limpia y se fuerza la extensión del tipo real.
 * Es una defensa heurística; un antivirus dedicado (p. ej. ClamAV) queda evaluado aparte, sin contratar.
 */

export const WALLET_MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_EDGE = 4000;
const MAX_INPUT_PIXELS = 60_000_000;
const MAX_INFLATED_TOTAL = 40 * 1024 * 1024;
const MAX_STREAMS = 10_000;

export type WalletRejectCode =
  | "WALLET_FILE_EMPTY" | "WALLET_FILE_TOO_LARGE" | "WALLET_FILE_TYPE_NOT_ALLOWED" | "WALLET_FILE_TYPE_MISMATCH"
  | "WALLET_FILE_UNREADABLE" | "WALLET_PDF_ENCRYPTED" | "WALLET_PDF_ACTIVE_CONTENT" | "WALLET_PDF_MALFORMED"
  | "WALLET_FILE_COMPRESSION_LIMIT" | "WALLET_IMAGE_TOO_SMALL";

export class WalletFileRejectedError extends Error {
  constructor(public readonly code: WalletRejectCode) { super(code); this.name = "WalletFileRejectedError"; }
}

export type WalletDeclaredType = "application/pdf" | "image/jpeg" | "image/png";

export interface InspectedWalletFile {
  body: Buffer;
  contentType: "application/pdf" | "image/jpeg";
  sha256: string;
  filename: string;
}

/** Nombres PDF que nunca se aceptan (comparados ya decodificados y en minúsculas). */
const FORBIDDEN_PDF_NAMES = new Set([
  "javascript", "js", "launch", "embeddedfile", "embeddedfiles", "richmedia", "xfa", "submitform", "importdata", "gotoe",
]);

/** Decodifica los escapes #xx de un nombre PDF (/J#61vaScript → /JavaScript). */
function decodePdfName(raw: string): string {
  return raw.replace(/#([0-9a-fA-F]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

function scanPdfNames(text: string): "ENCRYPT" | "ACTIVE" | null {
  const re = /\/([^\s/[\]<>(){}%]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const name = decodePdfName(m[1]).toLowerCase();
    if (name === "encrypt") return "ENCRYPT";
    if (FORBIDDEN_PDF_NAMES.has(name)) return "ACTIVE";
  }
  return null;
}

/** ¿El diccionario del flujo declara exactamente un filtro FlateDecode? (Cadenas de filtros: no se leen.) */
function isSingleFlate(dict: string): boolean {
  const arr = /\/Filter\s*\[([^\]]*)\]/.exec(dict);
  if (arr) {
    const names = arr[1].match(/\/[A-Za-z0-9]+/g) ?? [];
    return names.length === 1 && (names[0] === "/FlateDecode" || names[0] === "/Fl");
  }
  return /\/Filter\s*\/(FlateDecode|Fl)\b/.test(dict);
}

/** Inspección estructural de un PDF. Lanza WalletFileRejectedError si no es aceptable. */
export function inspectPdf(buf: Buffer): void {
  const head = buf.toString("latin1", 0, Math.min(buf.length, 16));
  if (!/^%PDF-(1\.[0-7]|2\.0)/.test(head)) throw new WalletFileRejectedError("WALLET_PDF_MALFORMED");
  if (!buf.toString("latin1", Math.max(0, buf.length - 2048)).includes("%%EOF")) throw new WalletFileRejectedError("WALLET_PDF_MALFORMED");

  const text = buf.toString("latin1");
  const direct = scanPdfNames(text);
  if (direct === "ENCRYPT") throw new WalletFileRejectedError("WALLET_PDF_ENCRYPTED");
  if (direct === "ACTIVE") throw new WalletFileRejectedError("WALLET_PDF_ACTIVE_CONTENT");

  // Flujos comprimidos con FlateDecode (incluidos los flujos de objetos /ObjStm, donde se esconden diccionarios).
  const streamRe = /stream\r?\n/g;
  let inflatedTotal = 0;
  let streams = 0;
  let m: RegExpExecArray | null;
  while ((m = streamRe.exec(text)) !== null) {
    if (++streams > MAX_STREAMS) throw new WalletFileRejectedError("WALLET_PDF_MALFORMED");
    const start = m.index + m[0].length;
    const end = text.indexOf("endstream", start);
    if (end < 0) break;
    const dictStart = text.lastIndexOf("<<", m.index);
    const dict = dictStart >= 0 ? text.slice(dictStart, m.index) : "";
    if (isSingleFlate(dict)) {
      const remaining = MAX_INFLATED_TOTAL - inflatedTotal;
      if (remaining <= 0) throw new WalletFileRejectedError("WALLET_FILE_COMPRESSION_LIMIT");
      let out: Buffer | null = null;
      try {
        out = inflateSync(buf.subarray(start, end), { maxOutputLength: remaining });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE" || /maxOutputLength|buffer/i.test((error as Error).message)) {
          throw new WalletFileRejectedError("WALLET_FILE_COMPRESSION_LIMIT");
        }
        out = null; // flujo dañado o no Flate en realidad: no se puede leer, no aporta nombres
      }
      if (out) {
        inflatedTotal += out.length;
        const inner = scanPdfNames(out.toString("latin1"));
        if (inner === "ENCRYPT") throw new WalletFileRejectedError("WALLET_PDF_ENCRYPTED");
        if (inner === "ACTIVE") throw new WalletFileRejectedError("WALLET_PDF_ACTIVE_CONTENT");
      }
    }
    streamRe.lastIndex = end + 9;
  }
}

/** Reescribe una imagen como JPEG limpio: sin metadatos, orientación aplicada, tamaño acotado. */
export async function sanitizeWalletImage(input: Buffer): Promise<Buffer> {
  let out: { data: Buffer; info: OutputInfo };
  try {
    out = await sharp(input, { failOn: "error", limitInputPixels: MAX_INPUT_PIXELS, animated: false })
      .rotate()
      .resize({ width: MAX_IMAGE_EDGE, height: MAX_IMAGE_EDGE, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 88, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
  } catch {
    throw new WalletFileRejectedError("WALLET_FILE_UNREADABLE");
  }
  if (out.info.width < 16 || out.info.height < 16) throw new WalletFileRejectedError("WALLET_IMAGE_TOO_SMALL");
  const meta = await sharp(out.data).metadata();
  if (meta.exif || meta.xmp || meta.iptc || meta.icc) throw new WalletFileRejectedError("WALLET_FILE_UNREADABLE");
  return out.data;
}

/** Nombre visible seguro: sin rutas ni caracteres de control, acotado y con la extensión del tipo real. */
export function safeWalletFilename(raw: string | undefined, contentType: "application/pdf" | "image/jpeg"): string {
  const ext = contentType === "application/pdf" ? ".pdf" : ".jpg";
  const base = String(raw ?? "")
    .split(/[\\/]/).pop()!
    .normalize("NFC")
    .replace(/\.[A-Za-z0-9]{1,5}$/, "")
    .replace(/[^\p{L}\p{N} ._()-]/gu, "")
    .replace(/\s+/g, " ")
    .replace(/^[ .]+|[ .]+$/g, "")
    .slice(0, 120);
  return (base || "documento") + ext;
}

export async function inspectWalletUpload(body: Buffer, declared: WalletDeclaredType, filename: string | undefined): Promise<InspectedWalletFile> {
  if (!Buffer.isBuffer(body) || body.length === 0) throw new WalletFileRejectedError("WALLET_FILE_EMPTY");
  if (body.length > WALLET_MAX_FILE_BYTES) throw new WalletFileRejectedError("WALLET_FILE_TOO_LARGE");
  const kind = detectKind(body);
  if (kind !== "pdf" && kind !== "jpeg" && kind !== "png") throw new WalletFileRejectedError("WALLET_FILE_TYPE_NOT_ALLOWED");
  const declaredKind = declared === "application/pdf" ? "pdf" : declared === "image/jpeg" ? "jpeg" : "png";
  if (kind !== declaredKind) throw new WalletFileRejectedError("WALLET_FILE_TYPE_MISMATCH");

  let out: Buffer;
  let contentType: "application/pdf" | "image/jpeg";
  if (kind === "pdf") {
    inspectPdf(body);
    out = body;
    contentType = "application/pdf";
  } else {
    out = await sanitizeWalletImage(body);
    contentType = "image/jpeg";
  }
  if (out.length > WALLET_MAX_FILE_BYTES) throw new WalletFileRejectedError("WALLET_FILE_TOO_LARGE");
  return { body: out, contentType, sha256: createHash("sha256").update(out).digest("hex"), filename: safeWalletFilename(filename, contentType) };
}
