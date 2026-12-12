import { readdirSync, readFileSync } from "node:fs";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  DOCX_CONTENT_TYPE, UploadRejectedError, deliveryPolicy, inspectDocx, inspectUpload, safeUploadFilename, uploadRejectStatus,
  type InspectUploadOptions,
} from "../src/modules/storage/uploadInspection.js";
import { sanitizeConsentForm, UnsupportedImageError } from "../src/modules/activityPhotos/imageSanitizer.js";
import {
  ELF_BINARY, HTML_PAGE, OLE_DOC, RTF_DOC, SVG_IMAGE, WINDOWS_EXE, buildZip, docxFiles, jpegWithExif, pdfWithCompressedJs, pngImage,
  validDocx, validPdf,
} from "./fixtures/uploadFixtures.js";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const ALL: InspectUploadOptions = { allowed: ["pdf", "jpeg", "png", "webp", "heic", "docx"], maxBytes: 10 * 1024 * 1024 };
const code = async (p: Promise<unknown>) => { try { await p; return "OK"; } catch (e) { return e instanceof UploadRejectedError ? e.code : String(e); } };
const syncCode = (fn: () => unknown) => { try { fn(); return "OK"; } catch (e) { return e instanceof UploadRejectedError ? e.code : String(e); } };

describe("punto 12: el tipo lo decide el contenido, con lista explícita", () => {
  it("acepta PDF limpio, PNG, JPEG y Word .docx real", async () => {
    expect((await inspectUpload(validPdf(), ALL)).contentType).toBe("application/pdf");
    expect((await inspectUpload(validDocx(), ALL)).contentType).toBe(DOCX_CONTENT_TYPE);
    const png = await inspectUpload(await pngImage(), ALL);
    expect(png.contentType).toBe("image/jpeg"); // reescrita
    expect(png.body.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  });

  it("rechaza HTML, SVG, Word antiguo (.doc), RTF y ejecutables aunque el navegador diga que son PDF o imagen", async () => {
    for (const body of [HTML_PAGE, SVG_IMAGE, OLE_DOC, RTF_DOC, ELF_BINARY, WINDOWS_EXE]) {
      expect(await code(inspectUpload(body, { ...ALL, declaredContentType: "application/pdf" }))).toBe("UPLOAD_TYPE_NOT_ALLOWED");
      expect(await code(inspectUpload(body, { ...ALL, declaredContentType: "image/png" }))).toBe("UPLOAD_TYPE_NOT_ALLOWED");
    }
  });

  it("el tipo declarado debe coincidir con el real (octet-stream se acepta y se decide por contenido)", async () => {
    expect(await code(inspectUpload(validPdf(), { ...ALL, declaredContentType: "image/png" }))).toBe("UPLOAD_TYPE_MISMATCH");
    expect(await code(inspectUpload(validPdf(), { ...ALL, declaredContentType: "text/html" }))).toBe("UPLOAD_TYPE_MISMATCH");
    expect(await code(inspectUpload(validPdf(), { ...ALL, declaredContentType: "application/octet-stream" }))).toBe("OK");
    expect(await code(inspectUpload(validPdf(), { ...ALL, declaredContentType: "application/pdf; charset=binary" }))).toBe("OK");
  });

  it("respeta la lista de cada endpoint: un Word no entra donde solo se permite PDF/JPEG/PNG", async () => {
    expect(await code(inspectUpload(validDocx(), { allowed: ["pdf", "jpeg", "png"], maxBytes: 1e7 }))).toBe("UPLOAD_TYPE_NOT_ALLOWED");
  });

  it("vacío y demasiado grande se rechazan antes de inspeccionar", async () => {
    expect(await code(inspectUpload(Buffer.alloc(0), ALL))).toBe("UPLOAD_FILE_EMPTY");
    expect(await code(inspectUpload(validPdf(), { ...ALL, maxBytes: 50 }))).toBe("UPLOAD_FILE_TOO_LARGE");
    expect(uploadRejectStatus("UPLOAD_FILE_TOO_LARGE")).toBe(413);
    expect(uploadRejectStatus("UPLOAD_TYPE_NOT_ALLOWED")).toBe(415);
    expect(uploadRejectStatus("UPLOAD_BUSY")).toBe(503);
  });
});

describe("punto 12: PDF", () => {
  it("rechaza JavaScript (también comprimido y ofuscado), Launch, archivos incrustados y cifrado", async () => {
    expect(await code(inspectUpload(validPdf("4 0 obj\n<< /OpenAction << /S /JavaScript /JS (x) >> >>\nendobj\n"), ALL))).toBe("UPLOAD_PDF_ACTIVE_CONTENT");
    expect(await code(inspectUpload(validPdf("4 0 obj\n<< /S /J#61vaScript >>\nendobj\n"), ALL))).toBe("UPLOAD_PDF_ACTIVE_CONTENT");
    expect(await code(inspectUpload(pdfWithCompressedJs(), ALL))).toBe("UPLOAD_PDF_ACTIVE_CONTENT");
    expect(await code(inspectUpload(validPdf("4 0 obj\n<< /S /Launch /F (cmd.exe) >>\nendobj\n"), ALL))).toBe("UPLOAD_PDF_ACTIVE_CONTENT");
    expect(await code(inspectUpload(validPdf("4 0 obj\n<< /EmbeddedFiles 5 0 R >>\nendobj\n"), ALL))).toBe("UPLOAD_PDF_ACTIVE_CONTENT");
    expect(await code(inspectUpload(validPdf("4 0 obj\n<< /Encrypt 6 0 R >>\nendobj\n"), ALL))).toBe("UPLOAD_PDF_ENCRYPTED");
  });
  it("rechaza un PDF sin final (%%EOF) o con la firma desplazada (HTML delante)", async () => {
    expect(await code(inspectUpload(Buffer.from("%PDF-1.4\n1 0 obj << >> endobj\n"), ALL))).toBe("UPLOAD_PDF_MALFORMED");
    expect(await code(inspectUpload(Buffer.concat([HTML_PAGE, validPdf()]), ALL))).toBe("UPLOAD_TYPE_NOT_ALLOWED");
  });
  it("el formulario de consentimiento de fotos (PDF guardado tal cual) también pasa la inspección", async () => {
    await expect(sanitizeConsentForm(validPdf())).resolves.toMatchObject({ contentType: "application/pdf" });
    await expect(sanitizeConsentForm(pdfWithCompressedJs())).rejects.toBeInstanceOf(UnsupportedImageError);
  });
});

describe("punto 12: imágenes y políglotas", () => {
  it("una imagen con HTML pegado detrás sale reescrita y sin el HTML", async () => {
    const polyglot = Buffer.concat([await pngImage(), HTML_PAGE]);
    const out = await inspectUpload(polyglot, ALL);
    expect(out.body.includes(Buffer.from("<script>"))).toBe(false);
    expect(out.contentType).toBe("image/jpeg");
  });
  it("elimina EXIF/GPS", async () => {
    const out = await inspectUpload(await jpegWithExif(), ALL);
    const meta = await sharp(out.body).metadata();
    expect(meta.exif).toBeUndefined();
    expect(out.body.includes(Buffer.from("GPS-LEAK"))).toBe(false);
  });
  it("una cabecera PNG sin imagen real no pasa, ni reescribiendo ni sin reescribir", async () => {
    const fake = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), HTML_PAGE]);
    expect(await code(inspectUpload(fake, ALL))).toBe("UPLOAD_FILE_UNREADABLE");
    expect(await code(inspectUpload(fake, { ...ALL, reencodeImages: false }))).toBe("UPLOAD_FILE_UNREADABLE");
  });
  it("sin reescritura (credenciales) el archivo queda idéntico y se decodifica entero", async () => {
    const png = await pngImage();
    const out = await inspectUpload(png, { allowed: ["pdf", "jpeg", "png"], maxBytes: 1e7, declaredContentType: "image/png", reencodeImages: false });
    expect(out.body.equals(png)).toBe(true);
    expect(out.contentType).toBe("image/png");
  });
  it("imagen diminuta (píxel de rastreo) rechazada", async () => {
    expect(await code(inspectUpload(await pngImage(4, 4), ALL))).toBe("UPLOAD_IMAGE_TOO_SMALL");
  });
  it("bomba de píxeles (dimensiones enormes declaradas) rechazada sin agotar memoria", async () => {
    // PNG válido de 1x1 cuya cabecera IHDR dice 30000x30000 (900 MP > límite de 60 MP).
    const png = await pngImage(16, 16);
    const bomb = Buffer.from(png);
    bomb.writeUInt32BE(30000, 16); bomb.writeUInt32BE(30000, 20);
    expect(await code(inspectUpload(bomb, ALL))).toBe("UPLOAD_FILE_UNREADABLE");
  });
});

describe("punto 12: Word .docx estricto", () => {
  it("acepta un .docx correcto", () => { expect(syncCode(() => inspectDocx(validDocx()))).toBe("OK"); });
  it("rechaza macros, ActiveX, objetos incrustados y ejecutables dentro del paquete", () => {
    for (const extra of ["word/vbaProject.bin", "word/activeX/activeX1.xml", "word/embeddings/oleObject1.bin", "word/media/run.exe"]) {
      expect(syncCode(() => inspectDocx(buildZip([...docxFiles(), { name: extra, data: "x" }])))).toBe("UPLOAD_DOCX_ACTIVE_CONTENT");
    }
    const macroTypes = docxFiles().map((f) => f.name === "[Content_Types].xml"
      ? { ...f, data: String(f.data).replace("document.main+xml", "document.macroEnabled.main+xml") } : f);
    expect(syncCode(() => inspectDocx(buildZip(macroTypes)))).toBe("UPLOAD_DOCX_ACTIVE_CONTENT");
  });
  it("rechaza ZIP que no es Word, cifrado, con rutas peligrosas o nombres duplicados", () => {
    expect(syncCode(() => inspectDocx(buildZip([{ name: "a.txt", data: "hola" }])))).toBe("UPLOAD_DOCX_MALFORMED");
    expect(syncCode(() => inspectDocx(buildZip(docxFiles().map((f) => ({ ...f, flags: 1 })))))).toBe("UPLOAD_DOCX_MALFORMED");
    expect(syncCode(() => inspectDocx(buildZip([...docxFiles(), { name: "../../etc/passwd", data: "x" }])))).toBe("UPLOAD_DOCX_MALFORMED");
    expect(syncCode(() => inspectDocx(buildZip([...docxFiles(), { name: "WORD/DOCUMENT.XML", data: "x" }])))).toBe("UPLOAD_DOCX_MALFORMED");
  });
  it("rechaza datos antes o después del ZIP y comentarios (políglotas)", () => {
    expect(syncCode(() => inspectDocx(buildZip(docxFiles(), { suffix: HTML_PAGE })))).toBe("UPLOAD_DOCX_MALFORMED");
    expect(syncCode(() => inspectDocx(buildZip(docxFiles(), { comment: "<script>" })))).toBe("UPLOAD_DOCX_MALFORMED");
    expect(syncCode(() => inspectDocx(buildZip(docxFiles(), { prefix: HTML_PAGE })))).toBe("UPLOAD_DOCX_MALFORMED");
  });
  it("bomba de compresión: ratio excesivo o tamaño declarado mentiroso", () => {
    const zeros = Buffer.alloc(5 * 1024 * 1024);
    expect(syncCode(() => inspectDocx(buildZip([...docxFiles(), { name: "word/media/big.bin.xml", data: zeros }])))).toBe("UPLOAD_COMPRESSION_LIMIT");
    const lying = docxFiles().map((f) => f.name === "[Content_Types].xml" ? { ...f, fakeUncompressed: 10 } : f);
    expect(syncCode(() => inspectDocx(buildZip(lying)))).not.toBe("OK");
  });
  it("un Word dentro de inspectUpload solo pasa si el endpoint lo permite", async () => {
    expect(await code(inspectUpload(buildZip([{ name: "x.txt", data: "hola" }]), ALL))).toBe("UPLOAD_DOCX_MALFORMED");
  });
});

describe("punto 12: entrega de documentos", () => {
  it("solo PDF y JPEG/PNG/WebP se muestran en línea; Word como descarga; todo lo demás neutro y descarga", () => {
    expect(deliveryPolicy("application/pdf")).toEqual({ contentType: "application/pdf", disposition: "inline" });
    expect(deliveryPolicy("image/png", "attachment")).toEqual({ contentType: "image/png", disposition: "attachment" });
    expect(deliveryPolicy(DOCX_CONTENT_TYPE)).toEqual({ contentType: DOCX_CONTENT_TYPE, disposition: "attachment" });
    for (const t of ["text/html", "image/svg+xml", "application/xhtml+xml", "text/xml", "application/javascript", "", "TEXT/HTML; charset=utf-8"]) {
      expect(deliveryPolicy(t)).toEqual({ contentType: "application/octet-stream", disposition: "attachment" });
    }
  });
  it("las URL firmadas usan la política (registros antiguos con text/html incluidos)", async () => {
    process.env.DATABASE_URL ??= "postgres://unused@127.0.0.1:1/unused"; // env.ts lo exige al importar; no se conecta
    const { signedDownloadResponseHeaders } = await import("../src/modules/storage/objectStorage.js");
    const html = signedDownloadResponseHeaders("ataque.html", "text/html");
    expect(html.ResponseContentType).toBe("application/octet-stream");
    expect(html.ResponseContentDisposition.startsWith("attachment;")).toBe(true);
    expect(html.ResponseCacheControl).toContain("no-store");
    const pdf = signedDownloadResponseHeaders('Certificación "Ley 300".pdf', "application/pdf");
    expect(pdf.ResponseContentDisposition).toBe(`inline; filename="Certificacion _Ley 300_.pdf"; filename*=UTF-8''Certificaci%C3%B3n%20%22Ley%20300%22.pdf`);
    expect(signedDownloadResponseHeaders("a\r\nX-Evil: 1.pdf", "application/pdf").ResponseContentDisposition).not.toMatch(/[\r\n]/);
  });
  it("nombre visible seguro con la extensión del tipo real", () => {
    expect(safeUploadFilename("../../evil.pdf.html", "pdf")).toBe("evil.pdf");
    expect(safeUploadFilename("foto.jpg.php", "jpeg")).toBe("foto.jpg");
    expect(safeUploadFilename("", "docx")).toBe("documento.docx");
  });
});

describe("punto 12: inventario de endpoints de subida (cada uno pasa por una inspección por contenido)", () => {
  const resident = read("src/modules/residentDocuments/residentDocuments.routes.ts");
  const establishment = read("src/modules/establishmentDocuments/establishmentDocuments.routes.ts");
  const credentialing = read("src/modules/credentialing/credentialing.routes.ts");
  const contracts = read("src/modules/contracts/contractsOfficial.service.ts");
  const wallet = read("src/modules/caregiverWallet/caregiverWallet.routes.ts") + read("src/modules/caregiverWallet/caregiverWallet.service.ts");
  const photos = read("src/modules/activityPhotos/activityPhotos.service.ts");
  const billing = read("src/modules/billing/issue.service.ts");
  it("documentos de residentes y de establecimientos: cuerpo con tope después de la sesión e inspección", () => {
    for (const src of [resident, establishment]) {
      expect(src).toMatch(/requireAuth,rawUpload\(/);
      expect(src).toContain("inspectUpload(req.body as Buffer");
      expect(src).toContain("contentType:file.contentType");
      expect(src).not.toContain('req.on("data"');
    }
  });
  it("credenciales (cuidador y agencia): inspección sin reescritura en las dos rutas", () => {
    // 8-dic-2026: tipos y reescritura vienen del registro único (uploadEntryPoints.ts).
    expect(credentialing.match(/await inspectUpload\(req\.body, \{ allowed: CREDENTIAL_POLICY\.allowed[^}]*reencodeImages: CREDENTIAL_POLICY\.reencodeImages \}\)/g)?.length).toBe(2);
    expect(read("src/modules/storage/uploadEntryPoints.ts")).toMatch(/credentialDocument: \{[^}]*reencodeImages: false/);
  });
  it("Word original de contratos, cartera, fotos y logo de facturación ya inspeccionan por contenido", () => {
    expect(contracts).toContain("inspectDocx(content)");
    expect(wallet).toContain("inspectWalletUpload(");
    expect(photos).toMatch(/sanitizeConsentForm\(body\)/);
    expect(photos).toMatch(/sanitizeImage\(/);
    expect(billing).toMatch(/magic bytes/i);
  });
  it("ningún otro módulo escribe en el almacenamiento general con un tipo sin inspeccionar", () => {
    const walk = (dir: string): string[] => readdirSync(new URL(`../${dir}`, import.meta.url), { withFileTypes: true })
      .flatMap((d) => d.isDirectory() ? walk(`${dir}/${d.name}`) : d.name.endsWith(".ts") ? [`${dir}/${d.name}`] : []);
    const callers = walk("src").filter((f) => !f.endsWith("objectStorage.ts") && /\buploadPrivateObject\(/.test(read(f))).sort();
    expect(callers).toEqual([
      "src/modules/caregiverWallet/caregiverWallet.service.ts", // inspectWalletUpload antes (191)
      "src/modules/credentialing/credentialing.service.ts", // inspectUpload en credentialing.routes.ts
      "src/modules/establishmentDocuments/establishmentDocuments.service.ts", // inspectUpload en la ruta
      "src/modules/residentDocuments/residentDocuments.service.ts", // inspectUpload en la ruta
    ]);
  });
});
