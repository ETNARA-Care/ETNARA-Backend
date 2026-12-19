/**
 * DUET-B-013 (also DUET-A-011). Ficha checks: an upload of `text/html` gets 415; the download carries
 * `Content-Disposition: attachment`. Also: no title, notes or file name in the object key or the signed URL,
 * the type comes from the content, and the legacy query form keeps working during the transition.
 */
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const uploads: Array<{ kind: string; input: Record<string, unknown>; size: number }> = [];
vi.mock("../src/middleware/auth.js", () => ({
  requireAuth: (req: { auth?: unknown }, _res: unknown, next: () => void) => { req.auth = { userId: "00000000-0000-4000-8000-0000000000aa" }; next(); },
}));
vi.mock("../src/modules/residentDocuments/residentDocuments.service.js", () => ({
  ResidentDocumentForbiddenError: class extends Error {}, ResidentDocumentNotFoundError: class extends Error {},
  listResidentDocuments: vi.fn(), getResidentDocumentDownload: vi.fn(), archiveResidentDocument: vi.fn(),
  uploadResidentDocument: vi.fn(async (_u: string, _o: string, _e: string, _r: string, input: Record<string, unknown>, body: Buffer) => {
    uploads.push({ kind: "resident", input, size: body.length }); return { id: "doc" };
  }),
}));
vi.mock("../src/modules/establishmentDocuments/establishmentDocuments.service.js", () => ({
  EstablishmentDocumentNotCurrentError: class extends Error {}, EstablishmentDocumentForbiddenError: class extends Error {}, EstablishmentDocumentNotFoundError: class extends Error {},
  archiveEstablishmentDocument: vi.fn(), correctEstablishmentDocumentDates: vi.fn(), getEstablishmentDocumentDownload: vi.fn(),
  listEstablishmentDocumentHistory: vi.fn(), listEstablishmentDocuments: vi.fn(),
  uploadEstablishmentDocument: vi.fn(async (_u: string, _o: string, _e: string, input: Record<string, unknown>, body: Buffer) => {
    uploads.push({ kind: "establishment", input, size: body.length }); return { id: "doc" };
  }),
}));
// Synthetic, unreachable values: signing happens offline and nothing is ever sent.
Object.assign(process.env, {
  DATABASE_URL: "postgres://lab:lab@127.0.0.1:1/none", STORAGE_ENDPOINT: "http://127.0.0.1:9", STORAGE_REGION: "us-east-1",
  STORAGE_BUCKET: "lab-bucket", STORAGE_ACCESS_KEY_ID: "LABKEYLABKEYLABKEY00", STORAGE_SECRET_ACCESS_KEY: "lab-secret-lab-secret-lab-secret-lab-0",
  STORAGE_FORCE_PATH_STYLE: "true",
});

const { default: residentRoutes } = await import("../src/modules/residentDocuments/residentDocuments.routes.js");
const { default: establishmentRoutes } = await import("../src/modules/establishmentDocuments/establishmentDocuments.routes.js");
const policy = await import("../src/modules/storage/documentUploadPolicy.js");
const { createPrivateDownloadUrl } = await import("../src/modules/storage/objectStorage.js");

const O = "11111111-1111-4111-8111-111111111111", E = "22222222-2222-4222-8222-222222222222", R = "33333333-3333-4333-8333-333333333333";
const PDF = Buffer.from("%PDF-1.4 sintético\n%%EOF");
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
const HTML = Buffer.from("<html><script>alert(1)</script></html>");
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const META = { title: "Plan de cuidado", documentType: "care_plan", fileName: "Dx diabetes Residente.pdf", notes: "Dx: diabetes tipo 2" };
const header = (m: object) => Buffer.from(JSON.stringify(m), "utf8").toString("base64url");

let base = "";
let server: ReturnType<express.Express["listen"]>;
beforeAll(async () => {
  const app = express(); app.use(residentRoutes); app.use(establishmentRoutes);
  server = app.listen(0, "127.0.0.1"); await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const residentUrl = `/organizations/${O}/establishments/${E}/residents/${R}/documents`;
const establishmentUrl = `/organizations/${O}/establishments/${E}/documents`;
async function post(path: string, body: Buffer, contentType: string, headers: Record<string, string> = {}) {
  const r = await fetch(base + path, { method: "POST", body: new Uint8Array(body), headers: { "Content-Type": contentType, ...headers } });
  return { status: r.status, body: await r.json().catch(() => null) };
}

describe("DUET-B-013 uploads", () => {
  for (const [kind, url] of [["resident", residentUrl], ["establishment", establishmentUrl]] as const) {
    it(`${kind}: text/html and SVG with script get 415 and nothing reaches the service`, async () => {
      const before = uploads.length;
      expect((await post(url, HTML, "text/html", { "X-Document-Metadata": header(META) })).status).toBe(415);
      expect((await post(url, SVG, "image/svg+xml", { "X-Document-Metadata": header(META) })).status).toBe(415);
      // Lying about the type does not help: HTML declared as PDF is refused by its content.
      const lie = await post(url, HTML, "application/pdf", { "X-Document-Metadata": header(META) });
      expect(lie).toEqual({ status: 415, body: { error: "UNSUPPORTED_DOCUMENT_TYPE" } });
      // Nor does a real PNG declared as PDF (declared and real type must agree).
      expect((await post(url, PNG, "application/pdf", { "X-Document-Metadata": header(META) })).status).toBe(415);
      expect(uploads.length).toBe(before);
    });
    it(`${kind}: a PDF with metadata in the header is accepted with the verified type and every field`, async () => {
      const r = await post(url, PDF, "application/pdf", { "X-Document-Metadata": header({ ...META, issuedOn: "2026-12-01" }) });
      expect(r.status).toBe(201);
      expect(uploads.at(-1)).toMatchObject({ kind, size: PDF.length, input: { ...META, issuedOn: "2026-12-01", contentType: "application/pdf" } });
    });
    it(`${kind}: the legacy query form still works during the transition (deploy order does not matter)`, async () => {
      const q = new URLSearchParams({ title: "x", documentType: "y", fileName: "a.png" });
      expect((await post(`${url}?${q}`, PNG, "image/png")).status).toBe(201);
      expect(uploads.at(-1)?.input).toMatchObject({ title: "x", fileName: "a.png", contentType: "image/png" });
    });
    it(`${kind}: malformed or incomplete metadata gets 400`, async () => {
      expect((await post(url, PDF, "application/pdf", { "X-Document-Metadata": "no-es-json" })).status).toBe(400);
      expect((await post(url, PDF, "application/pdf", { "X-Document-Metadata": header({ title: "solo título" }) })).status).toBe(400);
      expect((await post(url, PDF, "application/pdf", { "X-Document-Metadata": header({ ...META, notes: 42 }) })).status).toBe(400);
    });
  }
});

describe("DUET-B-013 storage keys and downloads", () => {
  const id = "44444444-4444-4444-8444-444444444444";
  it("the object key carries no file name, title or notes", () => {
    expect(policy.documentStorageKey(`resident-documents/${O}/${E}/${R}`, id)).toBe(`resident-documents/${O}/${E}/${R}/${id}/file`);
    expect(() => policy.documentStorageKey("x", "../../etc")).toThrow();
  });
  it("the signed download URL is attachment, with a neutral name and no clinical text", async () => {
    const { filename, contentType } = policy.documentDownloadParams(id, "application/pdf");
    const url = await createPrivateDownloadUrl(`resident-documents/${O}/${E}/${R}/${id}/file`, filename, contentType, { disposition: "attachment" });
    const params = new URL(url).searchParams;
    expect(params.get("response-content-disposition")).toBe('attachment; filename="documento-44444444.pdf"');
    expect(params.get("response-content-type")).toBe("application/pdf");
    expect(decodeURIComponent(url)).not.toMatch(/diabetes|Dx|Plan de cuidado|Residente/);
    expect(params.get("X-Amz-Expires")).toBe("300");
  });
  it("an older document stored as HTML is still downloadable, but as octet-stream attachment (never inline)", () => {
    expect(policy.documentDownloadParams(id, "text/html")).toEqual({ filename: "documento-44444444", contentType: "application/octet-stream" });
    expect(policy.documentDownloadParams(id, "image/svg+xml").contentType).toBe("application/octet-stream");
  });
  it("both services build keys and downloads through the policy (old keys are still read from storage_key)", () => {
    for (const f of ["src/modules/residentDocuments/residentDocuments.service.ts", "src/modules/establishmentDocuments/establishmentDocuments.service.ts"]) {
      const s = readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
      expect(s).not.toMatch(/fileName\.replace|file_name\)\.replace/);
      expect(s).toMatch(/documentStorageKey\(/);
      expect(s).toMatch(/disposition:"attachment"/);
      expect(s).not.toMatch(/createPrivateDownloadUrl\([^)]*file_name/);
    }
  });
  it("CORS allows the metadata header", () => {
    // Token by token, not the exact string: #357 adds X-ETNARA-Device to the same list, and both must survive together.
    const src = readFileSync(new URL("../src/security/cors.ts", import.meta.url), "utf8");
    const allowed = /"Access-Control-Allow-Headers",\s*"([^"]+)"/.exec(src)?.[1].split(",").map((h) => h.trim()) ?? [];
    expect(allowed).toEqual(expect.arrayContaining(["Content-Type", "Authorization", "X-Document-Metadata"]));
  });
});
