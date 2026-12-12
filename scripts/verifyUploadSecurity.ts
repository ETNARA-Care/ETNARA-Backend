/**
 * Auditoría de seguridad de 14 puntos (8-dic-2026), punto 12 — verificación de extremo a extremo. Datos ficticios,
 * base desechable, bucket S3 LOCAL (moto). App real por HTTP como app_runtime (RLS activo).
 *
 * Comprueba en documentos de establecimiento y de residentes:
 *  - HTML, SVG, Word antiguo (.doc), ejecutables y PDF con JavaScript se rechazan aunque el navegador declare PDF o
 *    imagen; NADA se guarda ni en la base ni en el bucket.
 *  - El tope de tamaño responde 413 sin guardar nada.
 *  - PDF limpio, imagen (reescrita como JPEG, sin lo que venía pegado detrás) y Word .docx real se aceptan.
 *  - La URL firmada entrega PDF en línea con su tipo; Word como descarga; y un registro ANTIGUO guardado como
 *    text/html se entrega como application/octet-stream y descarga forzada (no se interpreta en el navegador).
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> npx tsx scripts/verifyUploadSecurity.ts
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { CreateBucketCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import pg from "pg";
import {
  ELF_BINARY, HTML_PAGE, OLE_DOC, SVG_IMAGE, pdfWithCompressedJs, pngImage, validDocx, validPdf,
} from "../tests/fixtures/uploadFixtures.js";

const adminUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!adminUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(adminUrl)) throw new Error("Hosted database refused");

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail: unknown = "") => results.push({ check: name, pass, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });

async function main() {
  const s3Port = Number(process.env.UPLOAD_TEST_S3_PORT ?? 4573);
  const moto: ChildProcess = spawn(process.env.PHOTO_TEST_PYTHON ?? "python3", ["-m", "moto.server", "-H", "127.0.0.1", "-p", String(s3Port)], { stdio: "ignore" });
  const endpoint = `http://127.0.0.1:${s3Port}`;
  let s3Up = false;
  for (let i = 0; i < 360; i++) { try { await fetch(endpoint); s3Up = true; break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  if (!s3Up) { moto.kill(); throw new Error("Local S3 (moto) did not start"); }
  const bucket = `etnara-upload-sec-${randomBytes(4).toString("hex")}`;
  const s3 = new S3Client({ endpoint, region: "us-east-1", forcePathStyle: true, credentials: { accessKeyId: "test", secretAccessKey: "test" } });
  await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  Object.assign(process.env, { STORAGE_ENDPOINT: endpoint, STORAGE_REGION: "us-east-1", STORAGE_BUCKET: bucket, STORAGE_ACCESS_KEY_ID: "test", STORAGE_SECRET_ACCESS_KEY: "test", STORAGE_FORCE_PATH_STYLE: "true" });
  const objectBytes = async (key: string) => Buffer.from(await (await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }))).Body!.transformToByteArray());
  const objectCount = async () => ((await s3.send(new ListObjectsV2Command({ Bucket: bucket }))).Contents ?? []).length;

  const db = new pg.Client({ connectionString: adminUrl });
  await db.connect();
  const q = <T extends pg.QueryResultRow = pg.QueryResultRow>(s: string, p: unknown[] = []) => db.query<T>(s, p);
  const runtimePassword = randomBytes(24).toString("hex");
  await q(`ALTER ROLE app_runtime WITH LOGIN PASSWORD '${runtimePassword}'`);
  const u = new URL(adminUrl!); u.username = "app_runtime"; u.password = runtimePassword;
  process.env.DATABASE_URL = u.toString();

  const { hashPassword } = await import("../src/security/password.js");
  const { createApp } = await import("../src/app.js");
  const { pool } = await import("../src/config/db.js");
  const role = (await pool.query<{ r: string; bypass: boolean }>(`SELECT current_user AS r, (SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname=current_user) AS bypass`)).rows[0];
  check("La app de la prueba corre como app_runtime sin poder saltarse RLS", role.r === "app_runtime" && role.bypass === false, role);
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const password = randomBytes(18).toString("hex");
  const hash = await hashPassword(password);
  const tag = randomUUID().slice(0, 8);

  async function call(method: string, path: string, token: string, body?: Json | Buffer, contentType?: string) {
    const isBuf = Buffer.isBuffer(body);
    const res = await fetch(base + path, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": contentType ?? (isBuf ? "application/pdf" : "application/json") } : {}) },
      body: body === undefined ? undefined : isBuf ? new Uint8Array(body as Buffer) : JSON.stringify(body),
    });
    let json: Json = {};
    try { json = await res.json(); } catch { /* 204 */ }
    return { status: res.status, body: json };
  }

  // ---------------------------------------------------------------- datos ficticios
  const orgA = (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,'RESIDENTIAL_CARE_HOME','active') RETURNING id`, [`P12 Hogar ${tag}`])).rows[0].id;
  const est = (await q<{ id: string }>(`INSERT INTO locations (organization_id,name) VALUES ($1,$2) RETURNING id`, [orgA, `Sede ${tag}`])).rows[0].id;
  const resident = (await q<{ id: string }>(`INSERT INTO care_recipients (organization_id,first_name,last_name,status,location_id) VALUES ($1,'Sintetico',$2,'active',$3) RETURNING id`, [orgA, `P12-${tag}`, est])).rows[0].id;
  const email = `p12-admin-${tag}@example.invalid`;
  const userId = (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active') RETURNING id`, [email, hash])).rows[0].id;
  const membership = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [userId, orgA])).rows[0].id;
  await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code='ORGANIZATION_ADMIN'`, [membership, orgA]);
  const login = await call("POST", "/auth/login", "", { email, password });
  if (login.status !== 200) throw new Error(`login ${login.status}`);
  const token = login.body.token as string;
  await call("POST", "/me/active-organization", token, { organizationId: orgA });

  const ED = `/organizations/${orgA}/establishments/${est}/documents`;
  const RD = `/organizations/${orgA}/establishments/${est}/residents/${resident}/documents`;
  const up = (path: string, body: Buffer, contentType: string, fileName: string) =>
    call("POST", `${path}?${new URLSearchParams({ documentType: `Tipo ${randomUUID().slice(0, 6)}`, title: "Prueba P12", fileName })}`, token, body, contentType);
  const rowCount = async () => Number((await q<{ n: string }>(`SELECT (SELECT count(*) FROM establishment_documents WHERE organization_id=$1) + (SELECT count(*) FROM resident_documents WHERE organization_id=$1) AS n`, [orgA])).rows[0].n);
  const headersOf = async (url: string) => { const r = await fetch(url); await r.arrayBuffer(); return { status: r.status, type: r.headers.get("content-type"), disposition: r.headers.get("content-disposition"), cache: r.headers.get("cache-control") }; };

  // ---------------------------------------------------------------- 1. rechazos: nada se guarda
  for (const [label, path] of [["establecimiento", ED], ["residente", RD]] as const) {
    const rows0 = await rowCount(), objs0 = await objectCount();
    const attempts = [
      ["HTML declarado como PDF", await up(path, HTML_PAGE, "application/pdf", "informe.pdf"), 415, "UPLOAD_TYPE_NOT_ALLOWED"],
      ["HTML declarado como text/html", await up(path, HTML_PAGE, "text/html", "x.html"), 415, "UPLOAD_TYPE_NOT_ALLOWED"],
      ["SVG con script declarado como PNG", await up(path, SVG_IMAGE, "image/png", "foto.png"), 415, "UPLOAD_TYPE_NOT_ALLOWED"],
      ["Word antiguo (.doc, OLE)", await up(path, OLE_DOC, "application/msword", "carta.doc"), 415, "UPLOAD_TYPE_NOT_ALLOWED"],
      ["Ejecutable ELF como PDF", await up(path, ELF_BINARY, "application/pdf", "a.pdf"), 415, "UPLOAD_TYPE_NOT_ALLOWED"],
      ["PDF con JavaScript comprimido", await up(path, pdfWithCompressedJs(), "application/pdf", "js.pdf"), 422, "UPLOAD_PDF_ACTIVE_CONTENT"],
      ["PDF declarado como imagen", await up(path, validPdf(), "image/jpeg", "x.jpg"), 415, "UPLOAD_TYPE_MISMATCH"],
      ["Más de 10 MB", await up(path, Buffer.concat([validPdf(), Buffer.alloc(10 * 1024 * 1024 + 1)]), "application/pdf", "big.pdf"), 413, "FILE_TOO_LARGE"],
    ] as const;
    for (const [what, r, status, codeExpected] of attempts) check(`[${label}] ${what}: ${status} ${codeExpected}`, r.status === status && r.body.error === codeExpected, `${r.status} ${r.body.error}`);
    check(`[${label}] Ningún rechazo dejó fila ni objeto`, (await rowCount()) === rows0 && (await objectCount()) === objs0, { rows: [rows0, await rowCount()], objects: [objs0, await objectCount()] });
  }
  const noAuth = await call("POST", `${ED}?documentType=x&title=x&fileName=x.pdf`, "", validPdf());
  check("Sin sesión: 401 antes de leer el cuerpo", noAuth.status === 401, noAuth.status);

  // ---------------------------------------------------------------- 2. aceptados
  const okPdf = await up(ED, validPdf(), "application/pdf", "Licencia sanitaria.pdf");
  check("[establecimiento] PDF limpio: 201 con tipo application/pdf", okPdf.status === 201 && okPdf.body.document.content_type === "application/pdf", okPdf.status);
  const docxEst = await up(ED, validDocx(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "plan.docx");
  check("[establecimiento] Word no está en su lista: 415", docxEst.status === 415 && docxEst.body.error === "UPLOAD_TYPE_NOT_ALLOWED", docxEst.status);

  const polyglot = Buffer.concat([await pngImage(), HTML_PAGE]);
  const okImg = await up(RD, polyglot, "image/png", "receta.png.html");
  const imgRow = okImg.status === 201 ? (await q<{ storage_key: string; file_name: string; content_type: string }>(`SELECT storage_key,file_name,content_type FROM resident_documents WHERE id=$1`, [okImg.body.document.id])).rows[0] : undefined;
  const imgBytes = imgRow ? await objectBytes(imgRow.storage_key) : Buffer.alloc(0);
  check("[residente] Imagen con HTML pegado: 201, guardada como JPEG reescrito sin el HTML, nombre con extensión real",
    okImg.status === 201 && imgRow?.content_type === "image/jpeg" && imgRow.file_name === "receta.jpg" && imgBytes[0] === 0xff && !imgBytes.includes(Buffer.from("<script>")),
    { status: okImg.status, type: imgRow?.content_type, name: imgRow?.file_name });
  const okDocx = await up(RD, validDocx(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "plan de cuidado.docx");
  check("[residente] Word .docx real: 201", okDocx.status === 201 && okDocx.body.document.content_type.endsWith("wordprocessingml.document"), okDocx.status);

  // ---------------------------------------------------------------- 3. entrega
  const dlPdf = await call("GET", `${ED}/${okPdf.body.document.id}/download`, token);
  const hPdf = await headersOf(dlPdf.body.url);
  check("Entrega PDF: en línea con application/pdf y no-store", hPdf.status === 200 && hPdf.type === "application/pdf" && /^inline;/.test(hPdf.disposition ?? "") && /no-store/.test(hPdf.cache ?? ""), hPdf);
  const dlDocx = await call("GET", `${RD}/${okDocx.body.document.id}/download`, token);
  const hDocx = await headersOf(dlDocx.body.url);
  check("Entrega Word: siempre como descarga", hDocx.status === 200 && /^attachment;/.test(hDocx.disposition ?? ""), hDocx);

  // Registro ANTIGUO (anterior a la inspección): guardado como text/html. No se modifica; solo se entrega distinto.
  const legacyKey = `resident-documents/${orgA}/${est}/${resident}/${randomUUID()}/viejo.html`;
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: legacyKey, Body: HTML_PAGE, ContentType: "text/html" }));
  const legacyId = (await q<{ id: string }>(`INSERT INTO resident_documents (organization_id,establishment_id,care_recipient_id,document_type,title,file_name,content_type,size_bytes,storage_key,uploaded_by_user_id) VALUES ($1,$2,$3,'Antiguo','Antiguo','viejo.html','text/html',$4,$5,$6) RETURNING id`, [orgA, est, resident, HTML_PAGE.length, legacyKey, userId])).rows[0].id;
  const dlLegacy = await call("GET", `${RD}/${legacyId}/download`, token);
  const hLegacy = await headersOf(dlLegacy.body.url);
  check("Registro antiguo text/html: se entrega como application/octet-stream y descarga forzada", hLegacy.status === 200 && hLegacy.type === "application/octet-stream" && /^attachment;/.test(hLegacy.disposition ?? ""), hLegacy);
  const legacyAfter = (await q<{ content_type: string }>(`SELECT content_type FROM resident_documents WHERE id=$1`, [legacyId])).rows[0];
  check("El registro antiguo no se modificó (solo cambia cómo se entrega)", legacyAfter.content_type === "text/html", legacyAfter);

  server.close();
  await pool.end();
  await db.end();
  moto.kill();

  console.log("\n| Comprobación | Resultado | Detalle |\n|---|---|---|");
  for (const r of results) console.log(`| ${r.check} | ${r.pass ? "PASS" : "FAIL"} | ${r.detail.replace(/\|/g, "/")} |`);
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\n${results.length - failed}/${results.length} PASS`);
  if (failed) process.exit(1);
}

main().catch((err) => { console.error(err); process.exit(1); });
