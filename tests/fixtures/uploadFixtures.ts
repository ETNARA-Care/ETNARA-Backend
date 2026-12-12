import { deflateRawSync, deflateSync } from "node:zlib";
import sharp from "sharp";

/** Archivos de prueba para la inspección de subidas (auditoría 8-dic-2026, punto 12). Se generan en memoria. */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipFile { name: string; data: Buffer | string; store?: boolean; flags?: number; fakeUncompressed?: number }

/** ZIP mínimo y correcto (o deliberadamente roto mediante las opciones). */
export function buildZip(files: ZipFile[], opts: { comment?: string; prefix?: Buffer; suffix?: Buffer } = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = opts.prefix?.length ?? 0;
  for (const f of files) {
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, "utf8");
    const comp = f.store ? data : deflateRawSync(data);
    const name = Buffer.from(f.name, "utf8");
    const method = f.store ? 0 : 8;
    const flags = f.flags ?? 0;
    const crc = crc32(data);
    const uncompressed = f.fakeUncompressed ?? data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(flags, 6); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(uncompressed, 22); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10); central.writeUInt32LE(crc, 16); central.writeUInt32LE(comp.length, 20); central.writeUInt32LE(uncompressed, 24);
    central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, name, comp);
    centrals.push(central, name);
    offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const comment = Buffer.from(opts.comment ?? "", "utf8");
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16); eocd.writeUInt16LE(comment.length, 20);
  return Buffer.concat([opts.prefix ?? Buffer.alloc(0), ...locals, cd, eocd, comment, opts.suffix ?? Buffer.alloc(0)]);
}

const CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
const RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
const DOCUMENT_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Documento de prueba ETNARA</w:t></w:r></w:p></w:body></w:document>`;

export function docxFiles(): ZipFile[] {
  return [
    { name: "[Content_Types].xml", data: CONTENT_TYPES_XML },
    { name: "_rels/.rels", data: RELS_XML },
    { name: "word/document.xml", data: DOCUMENT_XML },
  ];
}
export const validDocx = (): Buffer => buildZip(docxFiles());

export const validPdf = (extra = ""): Buffer =>
  Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n${extra}trailer\n<< /Root 1 0 R >>\n%%EOF\n`, "latin1");

export function pdfWithCompressedJs(): Buffer {
  const data = deflateSync(Buffer.from("<< /S /JavaScript /JS (app.alert(1)) >>", "latin1"));
  return Buffer.concat([Buffer.from(`%PDF-1.5\n3 0 obj\n<< /Type /ObjStm /Filter /FlateDecode /Length ${data.length} >>\nstream\n`, "latin1"), data,
    Buffer.from("\nendstream\nendobj\ntrailer\n<< >>\n%%EOF\n", "latin1")]);
}

export async function pngImage(width = 64, height = 48): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 200, g: 120, b: 40 } } }).png().toBuffer();
}
export async function jpegWithExif(): Promise<Buffer> {
  return sharp({ create: { width: 64, height: 64, channels: 3, background: "#336699" } })
    .withExif({ IFD0: { Make: "ETNARA-TEST", Model: "GPS-LEAK" } }).jpeg().toBuffer();
}

export const HTML_PAGE = Buffer.from("<!doctype html><html><body><script>alert(document.domain)</script></body></html>");
export const SVG_IMAGE = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>');
export const OLE_DOC = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(504)]);
export const ELF_BINARY = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]), Buffer.alloc(120)]);
export const WINDOWS_EXE = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(200)]);
export const RTF_DOC = Buffer.from("{\\rtf1\\ansi {\\object\\objemb} }");
