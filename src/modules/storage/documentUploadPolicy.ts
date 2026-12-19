/**
 * DUET-B-013 (also absorbs DUET-A-011): rules for resident and establishment documents.
 *
 * - Closed list of types (the same as credentials: PDF, JPEG, PNG). The type is taken from the CONTENT (magic bytes),
 *   and the declared Content-Type must agree with it. Anything else (HTML, SVG, scripts, unknown) is refused with 415.
 * - Metadata (title, notes, file name, dates) travels in a request header (base64url JSON), never in the URL. The old
 *   query form is still read during the transition so the deploy order between backend and frontend does not matter;
 *   it is removed once the frontend that sends the header is published (see the PR).
 * - The object key no longer contains the original file name: `<prefix>/<id>/file`. Existing objects keep their keys.
 * - Downloads are always `attachment`, with a neutral name (`documento-<id8>.<ext>`) so the signed URL carries no
 *   clinical text, and a content type from the closed list (anything older and outside it goes as octet-stream).
 */
export const ALLOWED_DOCUMENT_TYPES = ["application/pdf", "image/jpeg", "image/png"] as const;
export type AllowedDocumentType = (typeof ALLOWED_DOCUMENT_TYPES)[number];
export const DOCUMENT_METADATA_HEADER = "x-document-metadata";
const EXTENSION: Record<AllowedDocumentType, string> = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" };

export class UnsupportedDocumentTypeError extends Error {
  constructor() { super("UNSUPPORTED_DOCUMENT_TYPE"); this.name = "UnsupportedDocumentTypeError"; }
}

/** Type from the first bytes of the file, or null when it is not one of the allowed types. */
export function detectDocumentType(body: Buffer): AllowedDocumentType | null {
  if (body.length >= 5 && body.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) return "image/jpeg";
  if (body.length >= 8 && body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  return null;
}

/** Declared type (header) and real type (content) must both be allowed and agree. Returns the verified type. */
export function verifiedDocumentType(declared: string, body: Buffer): AllowedDocumentType {
  const normalized = declared.split(";")[0]!.trim().toLowerCase();
  const declaredType = normalized === "image/jpg" ? "image/jpeg" : normalized;
  const real = detectDocumentType(body);
  if (!real || real !== declaredType) throw new UnsupportedDocumentTypeError();
  return real;
}

export interface DocumentUploadMeta { title: string; documentType: string; fileName: string; issuedOn?: string; expiresOn?: string; notes?: string }

const LIMITS = { title: 200, documentType: 100, fileName: 255, date: 20, notes: 4000 };
function text(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") return undefined;
  const t = value.trim();
  return t && t.length <= max ? t : undefined;
}

/**
 * Metadata from the header (preferred) or, only when the header is absent, from the legacy query.
 * Returns null when it is incomplete or malformed (the route answers 400 INVALID_PAYLOAD).
 */
export function readDocumentUploadMeta(headers: Record<string, unknown>, query: Record<string, unknown>): DocumentUploadMeta | null {
  const raw = headers[DOCUMENT_METADATA_HEADER];
  let source: Record<string, unknown>;
  if (raw !== undefined) {
    if (typeof raw !== "string" || raw.length > 12_000 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
    try {
      const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      source = parsed as Record<string, unknown>;
    } catch { return null; }
  } else {
    source = Object.fromEntries(Object.entries(query).map(([k, v]) => [k, typeof v === "string" ? v : undefined]));
  }
  const title = text(source.title, LIMITS.title), documentType = text(source.documentType, LIMITS.documentType), fileName = text(source.fileName, LIMITS.fileName);
  if (!title || !documentType || !fileName) return null;
  const meta: DocumentUploadMeta = { title, documentType, fileName };
  for (const [key, max] of [["issuedOn", LIMITS.date], ["expiresOn", LIMITS.date], ["notes", LIMITS.notes]] as const) {
    if (source[key] === undefined || source[key] === null || source[key] === "") continue;
    const value = text(source[key], max);
    if (!value) return null;
    meta[key] = value;
  }
  return meta;
}

/** New object key: no original file name, no title or notes. */
export function documentStorageKey(prefix: string, id: string): string {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("INVALID_DOCUMENT_ID");
  return `${prefix}/${id}/file`;
}

/** What the signed download URL may carry: a neutral file name and a type from the closed list. */
export function documentDownloadParams(documentId: string, storedContentType: string): { filename: string; contentType: string } {
  const type = (ALLOWED_DOCUMENT_TYPES as readonly string[]).includes(storedContentType) ? (storedContentType as AllowedDocumentType) : null;
  const id8 = documentId.replace(/[^0-9a-f]/gi, "").slice(0, 8) || "archivo";
  return type ? { filename: `documento-${id8}.${EXTENSION[type]}`, contentType: type } : { filename: `documento-${id8}`, contentType: "application/octet-stream" };
}
