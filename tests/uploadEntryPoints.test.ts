import { readdirSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { STORAGE_WRITER_MODULES, UPLOAD_ENTRY_POINTS, UPLOAD_POLICIES } from "../src/modules/storage/uploadEntryPoints.js";
import { inspectDocx, inspectUpload } from "../src/modules/storage/uploadInspection.js";
import { inspectWalletUpload } from "../src/modules/caregiverWallet/walletFileInspection.js";
import { sanitizeConsentForm, sanitizeImage } from "../src/modules/activityPhotos/imageSanitizer.js";
import { processLogo } from "../src/modules/images/logoImage.js";
import {
  ELF_BINARY, HTML_PAGE, OLE_DOC, RTF_DOC, SVG_IMAGE, WINDOWS_EXE, buildZip, jpegWithExif, pdfWithCompressedJs, pngImage, validDocx, validPdf,
} from "./fixtures/uploadFixtures.js";

/**
 * Validación transversal de archivos (8-dic-2026). Dos partes:
 *  1. Cobertura (estática): cada lector de cuerpo binario del backend está en el registro único, con su ruta y la
 *     inspección que se llama; nadie más escribe en el almacenamiento; no hay URL firmada de subida.
 *  2. Matriz (ejecutada): la inspección REAL de cada punto de entrada rechaza el mismo corpus de ataques y acepta
 *     sus tipos legítimos. Un control negativo demuestra que la matriz detecta una inspección permisiva.
 * Es validación estructural, no antivirus.
 */

const ROOT = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");
function walk(dir: string): string[] {
  return readdirSync(new URL(dir, ROOT)).flatMap((name) => {
    const path = `${dir}/${name}`;
    return statSync(new URL(path, ROOT)).isDirectory() ? walk(path) : path.endsWith(".ts") ? [path] : [];
  });
}
const SRC = walk("src");

/** Bloques de rutas: desde cada `router.<método>(` hasta el siguiente. */
function routeBlocks(source: string): string[] {
  const idx = [...source.matchAll(/router\.(get|post|put|patch|delete)\(/g)].map((m) => m.index!);
  return idx.map((start, i) => source.slice(start, idx[i + 1] ?? source.length));
}
/** Nombres de constantes que son lectores binarios (const imageBody = express.raw(...)). */
function rawReaderNames(source: string): string[] {
  return [...source.matchAll(/const\s+(\w+)\s*=\s*(?:express\.raw|rawUpload)\(/g)].map((m) => m[1]);
}
const usesRawReader = (block: string, names: string[]) =>
  /express\.raw\(|rawUpload\(/.test(block) || names.some((n) => new RegExp(`[,(]\\s*${n}\\s*,`).test(block));

describe("cobertura: cada punto de entrada de archivos está registrado y protegido", () => {
  const entries = Object.entries(UPLOAD_ENTRY_POINTS);

  it("las rutas con cuerpo binario del backend son exactamente las del registro", () => {
    const found: string[] = [];
    for (const file of SRC.filter((f) => f.endsWith(".routes.ts"))) {
      const source = read(file);
      const names = rawReaderNames(source);
      // Las declaraciones `const x = express.raw(...)` no son rutas: se quitan antes de partir en bloques.
      const routesOnly = source.replace(/const\s+\w+\s*=\s*(?:express\.raw|rawUpload)\([^;]*;/g, "");
      for (const block of routeBlocks(routesOnly)) {
        if (!usesRawReader(block, names)) continue;
        const method = /router\.(\w+)\(/.exec(block)![1].toUpperCase();
        const base = /const base = "([^"]+)"/.exec(source)?.[1] ?? "";
        const path = /\(\s*[`"]([^`"]+)[`"]/.exec(block)![1].replace("${base}", base);
        found.push(`${method} ${path} @ ${file}`);
      }
    }
    const registered = entries.map(([, e]) => `${e.route} @ ${e.routerFile}`);
    expect(found.sort()).toEqual(registered.sort());
  });

  it("ningún otro archivo lee cuerpos binarios (fuera de los routers y del middleware que lo implementa)", () => {
    const readers = SRC.filter((f) => /express\.raw\(|bodyParser\.raw\(/.test(read(f)) && !f.endsWith(".routes.ts") && f !== "src/middleware/rawUpload.ts");
    expect(readers).toEqual([]);
  });

  it("la inspección declarada de cada entrada se llama en el archivo indicado", () => {
    for (const [id, e] of entries) {
      expect(read(e.inspectorCallFile), `${id}: ${e.inspector}`).toMatch(new RegExp(`\\b${e.inspector}\\(`));
    }
  });

  it("las rutas comunes toman tipos y topes del registro, no de listas propias", () => {
    expect(read("src/modules/establishmentDocuments/establishmentDocuments.routes.ts")).toContain("UPLOAD_POLICIES.establishmentDocument");
    expect(read("src/modules/residentDocuments/residentDocuments.routes.ts")).toContain("UPLOAD_POLICIES.residentDocument");
    expect(read("src/modules/credentialing/credentialing.routes.ts")).toContain("UPLOAD_POLICIES.credentialDocument");
    for (const f of SRC.filter((x) => x.endsWith(".routes.ts"))) expect(read(f), f).not.toMatch(/:\s*readonly UploadKind\[\]\s*=/);
  });

  it("solo los módulos permitidos escriben en el almacenamiento de objetos", () => {
    const writers = SRC.filter((f) => /new PutObjectCommand\(|new CopyObjectCommand\(|CreateMultipartUploadCommand|new Upload\(/.test(read(f)));
    expect(writers.filter((f) => !(STORAGE_WRITER_MODULES as readonly string[]).includes(f))).toEqual([]);
  });

  it("no existe ninguna URL firmada de SUBIDA ni formulario de subida directa al bucket", () => {
    for (const f of SRC) {
      const s = read(f);
      expect(s, f).not.toMatch(/getSignedUrl\([^;]*PutObjectCommand/s);
      expect(s, f).not.toMatch(/createPresignedPost|PostObjectCommand/);
      expect(s, f).not.toContain("createPrivateUploadUrl");
    }
  });

  it("no hay bibliotecas de formularios multiparte ni archivos en base64 dentro de JSON", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies?: Record<string, string> };
    for (const lib of ["multer", "busboy", "formidable", "multiparty", "express-fileupload"]) expect(pkg.dependencies ?? {}).not.toHaveProperty(lib);
    const decoders = SRC.filter((f) => /Buffer\.from\([^)]*,\s*["']base64["']\)/.test(read(f)));
    expect(decoders).toEqual([]);
  });
});

// ---------------------------------------------------------------- matriz ejecutada

type Verdict = { accepted: boolean; contentType?: string; body?: Buffer };
type Inspector = (body: Buffer, declared: string) => Promise<Verdict>;
const wrap = (fn: () => Promise<{ contentType: string; body: Buffer }> | { contentType: string; body: Buffer }): Promise<Verdict> =>
  Promise.resolve().then(fn).then((r) => ({ accepted: true, contentType: r.contentType, body: r.body }), () => ({ accepted: false }));

const INSPECTORS: Record<keyof typeof UPLOAD_ENTRY_POINTS, Inspector> = {
  establishmentDocument: (b, d) => wrap(() => inspectUpload(b, { ...UPLOAD_POLICIES.establishmentDocument, declaredContentType: d })),
  residentDocument: (b, d) => wrap(() => inspectUpload(b, { ...UPLOAD_POLICIES.residentDocument, declaredContentType: d })),
  credentialDocumentSelf: (b, d) => wrap(() => inspectUpload(b, { ...UPLOAD_POLICIES.credentialDocument, maxBytes: 10 * 1024 * 1024, declaredContentType: d })),
  credentialDocumentAgency: (b, d) => wrap(() => inspectUpload(b, { ...UPLOAD_POLICIES.credentialDocument, maxBytes: 10 * 1024 * 1024, declaredContentType: d })),
  contractSourceFile: (b) => wrap(() => { inspectDocx(b); return { contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", body: b }; }),
  caregiverWalletFile: (b, d) => wrap(() => inspectWalletUpload(b, (["application/pdf", "image/jpeg", "image/png"].includes(d) ? d : "application/pdf") as "application/pdf", "archivo")),
  activityPhoto: (b) => wrap(() => sanitizeImage(b)),
  photoConsentForm: (b) => wrap(() => sanitizeConsentForm(b)),
  billingLogo: (b) => wrap(() => processLogo(b)),
};

/** Lo que puede guardar cada punto de entrada. Nada fuera de esta lista. */
const SAFE_OUTPUT = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"]);

async function attackCorpus() {
  const png = await pngImage();
  return [
    { name: "HTML declarado como PDF", body: HTML_PAGE, declared: "application/pdf" },
    { name: "HTML declarado como imagen", body: HTML_PAGE, declared: "image/png" },
    { name: "SVG con script", body: SVG_IMAGE, declared: "image/png" },
    { name: "Word antiguo .doc (OLE)", body: OLE_DOC, declared: "application/pdf" },
    { name: "RTF con objeto", body: RTF_DOC, declared: "application/pdf" },
    { name: "ejecutable ELF", body: ELF_BINARY, declared: "application/pdf" },
    { name: "ejecutable Windows", body: WINDOWS_EXE, declared: "image/jpeg" },
    { name: "ZIP genérico", body: buildZip([{ name: "a.txt", data: "hola" }]), declared: "application/pdf" },
    { name: "PDF con JavaScript comprimido", body: pdfWithCompressedJs(), declared: "application/pdf" },
    { name: "vacío", body: Buffer.alloc(0), declared: "application/pdf" },
    { name: "imagen de 4 × 4 px", body: await pngImage(4, 4), declared: "image/png" },
    { name: "PNG truncado", body: png.subarray(0, Math.floor(png.length / 2)), declared: "image/png" },
  ];
}

/** Evalúa una inspección contra el corpus: devuelve las comprobaciones que NO cumple. */
async function matrixFailures(inspect: Inspector): Promise<string[]> {
  const failures: string[] = [];
  for (const a of await attackCorpus()) {
    const v = await inspect(a.body, a.declared);
    if (v.accepted) failures.push(`aceptó: ${a.name}`);
  }
  return failures;
}

describe("matriz: la inspección real de cada punto de entrada rechaza el mismo corpus de ataques", () => {
  for (const id of Object.keys(UPLOAD_ENTRY_POINTS) as Array<keyof typeof UPLOAD_ENTRY_POINTS>) {
    it(`${id}: rechaza HTML, SVG, .doc, RTF, ejecutables, ZIP genérico, PDF con JavaScript, vacío, diminuto y truncado`, async () => {
      expect(await matrixFailures(INSPECTORS[id])).toEqual([]);
    });
  }

  it("cada punto de entrada acepta sus tipos legítimos y guarda solo tipos seguros, sin metadatos en las imágenes reescritas", async () => {
    const png = await pngImage(), exif = await jpegWithExif(), pdf = validPdf(), docx = validDocx();
    const legit: Record<keyof typeof UPLOAD_ENTRY_POINTS, Array<[Buffer, string]>> = {
      establishmentDocument: [[pdf, "application/pdf"], [png, "image/png"], [exif, "image/jpeg"]],
      residentDocument: [[pdf, "application/pdf"], [png, "image/png"], [docx, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"]],
      credentialDocumentSelf: [[pdf, "application/pdf"], [png, "image/png"]],
      credentialDocumentAgency: [[pdf, "application/pdf"], [png, "image/png"]],
      contractSourceFile: [[docx, ""]],
      caregiverWalletFile: [[pdf, "application/pdf"], [png, "image/png"], [exif, "image/jpeg"]],
      activityPhoto: [[png, "image/png"], [exif, "image/jpeg"]],
      photoConsentForm: [[pdf, "application/pdf"], [png, "image/png"]],
      billingLogo: [[png, "image/png"], [exif, "image/jpeg"]],
    };
    const problems: string[] = [];
    for (const [id, samples] of Object.entries(legit) as Array<[keyof typeof UPLOAD_ENTRY_POINTS, Array<[Buffer, string]>]>) {
      for (const [body, declared] of samples) {
        const v = await INSPECTORS[id](body, declared);
        if (!v.accepted) { problems.push(`${id} rechazó ${declared || "docx"}`); continue; }
        if (!SAFE_OUTPUT.has(v.contentType!)) problems.push(`${id} guardaría ${v.contentType}`);
        // Las entradas que reescriben imágenes no conservan EXIF (la marca de la cámara ficticia de la prueba).
        const rewrites = !id.startsWith("credentialDocument");
        if (rewrites && body === exif && v.body!.includes(Buffer.from("GPS-LEAK"))) problems.push(`${id} conservó EXIF`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("control negativo: la matriz detecta una inspección que lo acepta todo", async () => {
    const permissive: Inspector = async (body) => ({ accepted: true, contentType: "application/pdf", body });
    const failures = await matrixFailures(permissive);
    expect(failures.length).toBe((await attackCorpus()).length);
  });

  it("control negativo: la matriz detecta una inspección que solo mira el tipo declarado", async () => {
    const declaredOnly: Inspector = async (body, declared) => ({ accepted: ["application/pdf", "image/png", "image/jpeg"].includes(declared), contentType: declared, body });
    expect((await matrixFailures(declaredOnly)).length).toBeGreaterThan(5);
  });
});
