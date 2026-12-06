import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { walletCredentialCreateSchema, walletCredentialUpdateSchema } from "../src/modules/caregiverWallet/caregiverWallet.validation.js";
import {
  WalletFileRejectedError, inspectPdf, inspectWalletUpload, safeWalletFilename,
} from "../src/modules/caregiverWallet/walletFileInspection.js";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const m191 = read("migrations/191_caregiver_credential_wallet.sql");
const rollback = read("ops/191_caregiver_credential_wallet.rollback.sql");
const routes = read("src/modules/caregiverWallet/caregiverWallet.routes.ts");
const service = read("src/modules/caregiverWallet/caregiverWallet.service.ts");
const job = read("src/modules/caregiverWallet/walletJob.ts");
const email = read("src/modules/email/email.service.ts");
const env = read("src/config/env.ts");
const manifest = JSON.parse(read("src/config/runtimePrivileges.generated.json")) as { tables: Record<string, string[]>; functions: string[] };

function pdf(body: string): Buffer {
  return Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog ${body} >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`, "latin1");
}
function flatePdf(inner: Buffer): Buffer {
  const data = deflateSync(inner);
  return Buffer.concat([Buffer.from(`%PDF-1.5\n3 0 obj\n<< /Type /ObjStm /Filter /FlateDecode /Length ${data.length} >>\nstream\n`, "latin1"), data,
    Buffer.from("\nendstream\nendobj\ntrailer\n<< >>\n%%EOF\n", "latin1")]);
}
const rejectCode = (fn: () => unknown) => { try { fn(); return "OK"; } catch (e) { return e instanceof WalletFileRejectedError ? e.code : String(e); } };
const rejectCodeAsync = async (p: Promise<unknown>) => { try { await p; return "OK"; } catch (e) { return e instanceof WalletFileRejectedError ? e.code : String(e); } };

describe("191: la cartera es del cuidador y vive aparte del sistema de credenciales de las agencias", () => {
  it("no crea políticas ni modifica tablas existentes salvo el catálogo y el interruptor", () => {
    const policyTables = [...m191.matchAll(/CREATE POLICY \w+ ON (?:public\.)?(\w+)/g)].map((x) => x[1]);
    expect(new Set(policyTables)).toEqual(new Set(["caregiver_wallet_credentials", "caregiver_wallet_files", "caregiver_wallet_events", "caregiver_account_closures"]));
    const altered = new Set([...m191.matchAll(/ALTER TABLE (?:public\.)?(\w+)/g)].map((x) => x[1]).filter((t) => !t.startsWith("caregiver_")));
    expect(altered).toEqual(new Set(["credential_types", "platform_feature_switches"]));
    expect(m191).not.toMatch(/\b(INSERT INTO|UPDATE|DELETE FROM) (public\.)?(credentials|documents|document_versions|stored_files|organization_credential_reviews)\b/);
    expect(m191).not.toMatch(/CREATE OR REPLACE FUNCTION public\.app_(issue_credential|notify_credential|family_visible|activate_access)/);
  });
  it("las políticas solo dejan pasar al dueño: ninguna rama de organización, familia ni plataforma", () => {
    for (const p of m191.matchAll(/CREATE POLICY [^;]+;/g)) {
      expect(p[0]).toMatch(/worker_id = public\.app_profile_owner_worker_id\(\)/);
      expect(p[0]).not.toMatch(/current_org_id|superadmin|family|organization/i);
      expect(p[0]).toMatch(/FOR SELECT TO app_runtime/);
    }
  });
  it("interruptor apagado; Ley 300 y antecedentes restringidos, con vencimiento obligatorio y apagados", () => {
    expect(m191).toMatch(/\('CAREGIVER_WALLET', false,/);
    expect(m191).toMatch(/SET wallet_sensitivity = 'restricted', wallet_requires_expiry = true, wallet_enabled = false\s+WHERE code IN \('LEY_300', 'BACKGROUND_CHECK'\)/);
  });
  it("app_runtime solo lee (sin clave de almacenamiento) y nunca escribe directamente", () => {
    expect(m191).toMatch(/REVOKE ALL ON public\.caregiver_wallet_credentials[\s\S]+FROM app_runtime;/);
    expect(m191).not.toMatch(/GRANT (INSERT|UPDATE|DELETE)/);
    const filesGrant = /GRANT SELECT \(([^)]+)\) ON public\.caregiver_wallet_files TO app_runtime/.exec(m191)?.[1] ?? "";
    expect(filesGrant).not.toMatch(/storage_key|worker_id/);
  });
  it("cupos, versiones y gracia en la base", () => {
    expect(m191).toMatch(/>= 30 THEN\s+RAISE EXCEPTION 'WALLET_LIMIT_CREDENTIALS'/);
    expect(m191).toMatch(/> 104857600 THEN\s+RAISE EXCEPTION 'WALLET_LIMIT_STORAGE'/);
    expect(m191).toMatch(/>= 20 THEN\s+RAISE EXCEPTION 'WALLET_LIMIT_DAILY_UPLOADS'/);
    expect(m191).toMatch(/ORDER BY k\.version DESC LIMIT 3/);
    expect(m191).toMatch(/now\(\) \+ interval '30 days'/);
    expect(m191).toMatch(/pg_advisory_xact_lock/);
  });
  it("la reversión se niega sin confirmación y no toca el sistema de las agencias ni users/workers", () => {
    expect(rollback).toMatch(/etnara\.rollback_191_confirm', true\), ''\) <> 'BORRAR_CARTERA_191'/);
    expect(rollback).not.toMatch(/\b(DROP|DELETE FROM|UPDATE|ALTER TABLE) (public\.)?(credentials|documents|document_versions|stored_files|users|workers)\b/);
    expect(rollback).toMatch(/DELETE FROM schema_migrations WHERE filename = '191_caregiver_credential_wallet\.sql'/);
  });
});

describe("191: rutas, servicio y tarea", () => {
  it("todas las rutas son /me/*, con requireAuth, y las de cartera cortan con el interruptor antes de leer el cuerpo", () => {
    const defs = [...routes.matchAll(/router\.(get|post|patch|put|delete)\(\s*"([^"]+)",\s*([^)]*?walletRoute|[\s\S]*?walletRoute)/g)];
    expect(defs.length).toBe(11);
    for (const d of defs) {
      expect(d[2]).toMatch(/^\/me\//);
      expect(d[3]).toMatch(/requireAuth/);
      if (d[2].startsWith("/me/wallet")) expect(d[3]).toMatch(/walletEnabled/);
    }
    const upload = routes.slice(routes.indexOf('"/me/wallet/credentials/:credentialId/files"'));
    expect(upload.indexOf("walletEnabled")).toBeLessThan(upload.indexOf("express.raw"));
  });
  it("el servicio usa solo withUserContext (nunca una organización) y la descarga es de 60 s en modo attachment", () => {
    expect(service).not.toMatch(/withTenantContext|current_org_id|organizationId/);
    expect(service).toMatch(/expiresInSeconds: WALLET_DOWNLOAD_URL_SECONDS, disposition: "attachment"/);
    expect(read("src/modules/caregiverWallet/caregiverWallet.validation.ts")).toMatch(/WALLET_DOWNLOAD_URL_SECONDS = 60/);
  });
  it("la tarea está apagada por defecto y sus logs solo llevan conteos", () => {
    expect(env).toMatch(/CAREGIVER_WALLET_JOB: z\.enum\(\["off", "on"\]\)\.default\("off"\)/);
    expect(job).toMatch(/if \(env\.CAREGIVER_WALLET_JOB !== "on"\) return/);
    for (const m of job.matchAll(/console\.(log|error|warn)\(([^;]+)\);/g)) expect(m[2]).not.toMatch(/email|storage_key|filename|credential_id|worker_id/);
  });
  it("el correo de vencimiento no interpola tipo, emisor, archivo ni fecha", () => {
    const fn = email.slice(email.indexOf("export async function sendCaregiverCredentialExpiryEmail"));
    const body = fn.slice(0, fn.indexOf("\n}\n") + 2);
    const interpolations = [...body.matchAll(/\$\{([^}]+)\}/g)].map((m) => m[1].trim());
    const allowed = new Set(["config.activationBaseUrl", "threshold", "escapeHtml(config.senderName)", "when", "escapeHtml(walletLink)"]);
    expect(interpolations.length).toBeGreaterThan(0);
    for (const i of interpolations) expect(allowed.has(i)).toBe(true);
  });
  it("el manifiesto de privilegios incluye las funciones de la cartera que usa el backend", () => {
    for (const f of ["app_wallet_create_credential", "app_wallet_begin_upload", "app_wallet_issue_download", "app_wallet_job_alerts", "app_wallet_job_complete_closure"]) {
      expect(manifest.functions.some((x) => x.startsWith(f))).toBe(true);
    }
  });
});

describe("191: validación de datos", () => {
  it("fechas y emisor", () => {
    expect(walletCredentialCreateSchema.safeParse({ credentialTypeCode: "CPR", issuedAt: "2026-01-10", expiresAt: "2027-01-10" }).success).toBe(true);
    expect(walletCredentialCreateSchema.safeParse({ credentialTypeCode: "CPR", issuedAt: "2027-01-10", expiresAt: "2026-01-10" }).success).toBe(false);
    expect(walletCredentialCreateSchema.safeParse({ credentialTypeCode: "CPR", expiresAt: "2026-02-30" }).success).toBe(false);
    expect(walletCredentialCreateSchema.safeParse({ credentialTypeCode: "cpr" }).success).toBe(false);
    expect(walletCredentialCreateSchema.safeParse({ credentialTypeCode: "CPR", issuingEntityName: "https://x.example" }).success).toBe(false);
    expect(walletCredentialCreateSchema.safeParse({ credentialTypeCode: "CPR", extra: 1 }).success).toBe(false);
    expect(walletCredentialUpdateSchema.safeParse({ expiresAt: null }).success).toBe(true);
  });
});

describe("191: archivos", () => {
  it("acepta un PDF simple y uno con flujos comprimidos inocentes", () => {
    expect(rejectCode(() => inspectPdf(pdf("/Lang (es)")))).toBe("OK");
    expect(rejectCode(() => inspectPdf(flatePdf(Buffer.from("BT /F1 12 Tf (Hola) Tj ET"))))).toBe("OK");
  });
  it("rechaza contenido activo, también ofuscado o comprimido", () => {
    expect(rejectCode(() => inspectPdf(pdf("/OpenAction << /S /JavaScript /JS (x) >>")))).toBe("WALLET_PDF_ACTIVE_CONTENT");
    expect(rejectCode(() => inspectPdf(pdf("/OpenAction << /S /J#61va#53cript >>")))).toBe("WALLET_PDF_ACTIVE_CONTENT");
    expect(rejectCode(() => inspectPdf(pdf("/AA << /O << /S /Launch /F (calc) >> >>")))).toBe("WALLET_PDF_ACTIVE_CONTENT");
    expect(rejectCode(() => inspectPdf(pdf("/Names << /EmbeddedFiles 4 0 R >>")))).toBe("WALLET_PDF_ACTIVE_CONTENT");
    expect(rejectCode(() => inspectPdf(pdf("/AcroForm << /XFA 5 0 R >>")))).toBe("WALLET_PDF_ACTIVE_CONTENT");
    expect(rejectCode(() => inspectPdf(flatePdf(Buffer.from("<< /S /JavaScript /JS (app.alert(1)) >>"))))).toBe("WALLET_PDF_ACTIVE_CONTENT");
  });
  it("rechaza PDF cifrados, truncados, con cabecera falsa y bombas de compresión", () => {
    expect(rejectCode(() => inspectPdf(pdf("/Encrypt 7 0 R")))).toBe("WALLET_PDF_ENCRYPTED");
    expect(rejectCode(() => inspectPdf(pdf("").subarray(0, 40)))).toBe("WALLET_PDF_MALFORMED");
    expect(rejectCode(() => inspectPdf(Buffer.from("%PDF-9.9\n%%EOF")))).toBe("WALLET_PDF_MALFORMED");
    expect(rejectCode(() => inspectPdf(flatePdf(Buffer.alloc(60 * 1024 * 1024))))).toBe("WALLET_FILE_COMPRESSION_LIMIT");
  });
  it("decide por la firma real y exige que coincida con lo declarado", async () => {
    const jpg = await sharp({ create: { width: 32, height: 32, channels: 3, background: "#123456" } }).jpeg().toBuffer();
    expect(await rejectCodeAsync(inspectWalletUpload(Buffer.alloc(0), "application/pdf", "x.pdf"))).toBe("WALLET_FILE_EMPTY");
    expect(await rejectCodeAsync(inspectWalletUpload(Buffer.from("MZ\x90\x00"), "application/pdf", "x.pdf"))).toBe("WALLET_FILE_TYPE_NOT_ALLOWED");
    expect(await rejectCodeAsync(inspectWalletUpload(jpg, "application/pdf", "x.pdf"))).toBe("WALLET_FILE_TYPE_MISMATCH");
    expect(await rejectCodeAsync(inspectWalletUpload(pdf(""), "image/png", "x.png"))).toBe("WALLET_FILE_TYPE_MISMATCH");
    expect(await rejectCodeAsync(inspectWalletUpload(Buffer.concat([pdf(""), Buffer.alloc(10 * 1024 * 1024)]), "application/pdf", "x.pdf"))).toBe("WALLET_FILE_TOO_LARGE");
  });
  it("las imágenes salen como JPEG sin EXIF ni texto escondido", async () => {
    const withExif = await sharp({ create: { width: 48, height: 48, channels: 3, background: "#654321" } }).jpeg()
      .withMetadata({ exif: { IFD0: { Copyright: "LAT-18.4-LON-66.1" } } }).toBuffer();
    expect(withExif.includes(Buffer.from("LAT-18.4-LON-66.1"))).toBe(true);
    const out = await inspectWalletUpload(withExif, "image/jpeg", "foto.jpeg");
    const meta = await sharp(out.body).metadata();
    expect(out.contentType).toBe("image/jpeg");
    expect(meta.exif).toBeUndefined();
    expect(out.body.includes(Buffer.from("LAT-18.4-LON-66.1"))).toBe(false);
    expect(out.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
  it("nombres de archivo limpios y con la extensión del tipo real", () => {
    expect(safeWalletFilename("../../etc/passwd", "application/pdf")).toBe("passwd.pdf");
    expect(safeWalletFilename("C:\\docs\\Certificado <x>.exe", "application/pdf")).toBe("Certificado x.pdf");
    expect(safeWalletFilename("foto.png", "image/jpeg")).toBe("foto.jpg");
    expect(safeWalletFilename("", "image/jpeg")).toBe("documento.jpg");
    expect(safeWalletFilename("..", "application/pdf")).toBe("documento.pdf");
    expect(safeWalletFilename("a".repeat(300), "application/pdf").length).toBeLessThanOrEqual(124);
  });
});
