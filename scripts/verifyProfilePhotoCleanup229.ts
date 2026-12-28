/**
 * 229 (PROVISIONAL · LABORATORIO DUET-FOTO-219, cuarta entrega, 24-dic-2026) · Limpieza fiable de archivos de fotos de perfil.
 * Pruebas de regresión de los seis puntos de la revisión. Mismo escenario ficticio que verifyProfilePhoto219 (copiado abajo),
 * con dos proxys de fallos: uno delante del S3 local (moto) y otro delante de PostgreSQL (pierde o retiene un COMMIT).
 * Se puede ejecutar contra parches anteriores (LAB_PATCH=r2 o r3) para ver qué pruebas fallaban antes.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> npx tsx scripts/verifyProfilePhotoCleanup229.ts
 *
 * Escenario original de la 219 (17-dic-2026). Datos FICTICIOS, base PROPIA desechable y S3 local (moto).
 * Comprueba: interruptor apagado (nada responde y Network sigue igual); una sola foto por persona compartida entre Care y
 * Network; subir, cambiar y eliminar; contenido real validado y metadatos/GPS eliminados; almacenamiento privado sin URL;
 * compartir por solicitud (desmarcado por defecto), revocar, retirar, revocar el consentimiento y eliminar cortan el acceso
 * al momento; Care solo administración y supervisión de la agencia donde trabaja; familias, compañeras, otras agencias,
 * Central y personas sin sesión no la ven; Ana y Paz (independiente y empleada) con sus permisos separados; sin directorio;
 * la foto no interviene en ninguna otra función (SmartMatch, elegibilidad, ofertas); integridad; límite diario; registro.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> npx tsx scripts/verifyProfilePhoto219.ts
 */
import { randomBytes, randomUUID } from "node:crypto";
import http from "node:http";
import net from "node:net";
import { readdirSync, readFileSync, mkdtempSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { HeadObjectCommand, DeleteObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { CreateBucketCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import pg from "pg";
import sharp from "sharp";
import { startLocalS3, stopChildProcess } from "./lib/closeTestResources.js";
import { applyPendingMigrations } from "./lib/runMigrations.js";

const serverUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!serverUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(serverUrl)) throw new Error("Hosted database refused");

// Modo hijo: un proceso NUEVO que solo ejecuta una pasada de la tarea (para probar que el estado sobrevive a un reinicio).
if (process.argv.includes("--job-once")) {
  const arg = JSON.parse(process.argv[process.argv.indexOf("--job-once") + 1] ?? "{}");
  void (async () => {
    const job = await import("../src/modules/profilePhoto/storageCleanupJob.js");
    const { pool: p } = await import("../src/config/db.js");
    const r = await job.runProfilePhotoCleanup(arg);
    process.stdout.write(`JOBONCE ${JSON.stringify(r)}\n`);
    await p.end(); process.exit(0);
  })().catch((e) => { process.stdout.write(`JOBONCE_ERROR ${(e as Error).message}\n`); process.exit(1); });
}
// Modo hijo (quinta entrega): un proceso NUEVO que solo sube una foto con el servicio real (subidas simultáneas desde dos
// procesos y caída del proceso a mitad de la vinculación).
if (process.argv.includes("--upload-once")) {
  const arg = JSON.parse(process.argv[process.argv.indexOf("--upload-once") + 1] ?? "{}");
  void (async () => {
    const svc = await import("../src/modules/profilePhoto/profilePhoto.service.js") as unknown as { upload: (u: string, b: Buffer) => Promise<{ version?: number }> };
    const { pool: p } = await import("../src/config/db.js");
    const img = await sharp({ create: { width: 700, height: 700, channels: 3, background: { r: arg.r ?? 90, g: 30, b: 160 } } }).png().toBuffer();
    let out: Record<string, unknown>;
    try { const r = await svc.upload(arg.userId, img); out = { ok: true, version: r?.version ?? null }; }
    catch (e) { out = { ok: false, code: (e as { code?: string }).code ?? (e as Error).message }; }
    process.stdout.write(`UPLOADONCE ${JSON.stringify(out)}\n`);
    await p.end(); process.exit(0);
  })().catch((e) => { process.stdout.write(`UPLOADONCE_ERROR ${(e as Error).message}\n`); process.exit(1); });
}
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail: unknown = "") => results.push({ check: name, pass, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
const logged: string[] = [];
for (const k of ["log", "warn", "error", "info"] as const) {
  const orig = console[k].bind(console);
  console[k] = (...args: unknown[]) => { logged.push(args.map((a) => { try { return typeof a === "string" ? a : JSON.stringify(a); } catch { return String(a); } }).join(" ")); if (k === "error") orig(...args); };
}
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://api.resend.com/")) return new Response(JSON.stringify({ id: randomUUID() }), { status: 200, headers: { "content-type": "application/json" } });
  if (!/^https?:\/\/127\.0\.0\.1:/.test(url)) throw new Error(`Salida de red bloqueada en la prueba: ${url}`);
  return realFetch(input as never, init);
}) as typeof fetch;
process.env.RESEND_API_KEY = "test-only-not-a-key";
process.env.EMAIL_SENDER_ADDRESS ??= "pruebas@example.invalid";
process.env.ACTIVATION_BASE_URL ??= "https://portal.example.invalid";

// ------------------------------------------------------------------ imágenes ficticias (nunca una cara)
const GPS_TEXT = "ETNARA-GPS-FICTICIO";
async function jpegWithGps(w = 1200, h = 800): Promise<Buffer> {
  return sharp({ create: { width: w, height: h, channels: 3, background: { r: 40, g: 120, b: 200 } } })
    .withExif({ IFD0: { ImageDescription: GPS_TEXT, Artist: "Persona ficticia" },
      IFD3: { GPSLatitudeRef: "N", GPSLatitude: "18/1 27/1 0/1", GPSLongitudeRef: "W", GPSLongitude: "66/1 6/1 0/1" } })
    .jpeg().toBuffer();
}
const png = (w = 900, h = 900, r = 220) => sharp({ create: { width: w, height: h, channels: 3, background: { r, g: 180, b: 60 } } }).png().toBuffer();

let motoChild: Awaited<ReturnType<typeof startLocalS3>>["child"] | null = null;
async function main() {
  // ------------------------------------------------------------ S3 local (moto) y base propia
  const { child: moto, endpoint } = await startLocalS3(Number(process.env.PHOTO219_TEST_S3_PORT ?? 4579));
  motoChild = moto;
  const bucket = `etnara-foto219-${randomBytes(4).toString("hex")}`;
  const s3 = new S3Client({ endpoint, region: "us-east-1", forcePathStyle: true, credentials: { accessKeyId: "test", secretAccessKey: "test" } });
  await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  const otherBucket = `${bucket}-otro-entorno`;
  await s3.send(new CreateBucketCommand({ Bucket: otherBucket }));
  // Proxy de fallos delante de moto. Modos (se combinan): deleteFail = 503 a DELETE de profile-photos/; deleteNoop = DELETE
  // responde 204 sin borrar; stallDelete = DELETE se queda colgado; redirect = todo va a OTRO bucket (otro entorno);
  // denyHead = HEAD responde 403; denyAll = todo responde 403.
  const s3f = { deleteFail: false, deleteNoop: false, stallDelete: false, redirect: false, denyHead: false, denyAll: false, deleteHits: 0, stalled: [] as http.ServerResponse[],
    // Cuarta entrega: redirectNonPut = DELETE/HEAD/GET/LIST van al otro bucket y PUT al propio; mirrorPut = cada PUT de una foto
    // se copia también al otro bucket; latePut = el PUT de una foto responde 503 al backend y se guarda para completarlo más
    // tarde (releaseLatePuts); redirectAfterMarkerGets = activa redirect tras N lecturas del marcador; deletesToOther = DELETE
    // que llegaron al otro bucket.
    redirectNonPut: false, mirrorPut: false, latePut: false, redirectAfterMarkerGets: 0, markerGets: 0, deletesToOther: 0,
    held: [] as Array<{ path: string; headers: http.IncomingHttpHeaders; body: Buffer }>, mirrored: new Map<string, Buffer>(),
    // Quinta entrega: putsToOther = PUT que llegaron al otro bucket; markerPut = qué hacer con el PUT del marcador:
    // "fail" (503 sin escribir), "lose" (se escribe y se responde 503: respuesta perdida), "hold" (se retiene sin escribir).
    putsToOther: 0, markerPut: "ok" as "ok" | "fail" | "lose" | "hold", markerPutsHeld: 0, markerPuts: 0,
    // redirectAfterPhotoPut = activa redirectNonPut en cuanto termina el PUT de una foto (la comprobación previa al PUT ya pasó).
    redirectAfterPhotoPut: false };
  const target = new URL(endpoint);
  const s3err = (res: http.ServerResponse, status: number, code: string) => { res.writeHead(status, { "content-type": "application/xml" }); res.end(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>LAB</Message></Error>`); };
  const s3proxy = http.createServer((req, res) => {
    let path = req.url ?? "/";
    const isPhoto = path.includes("/profile-photos/");
    const isPhotoDelete = req.method === "DELETE" && isPhoto;
    if (isPhotoDelete) s3f.deleteHits++;
    if (req.method === "GET" && path.includes("/_etnara/profile-photo-storage-identity.json")) {
      s3f.markerGets++;
      if (s3f.redirectAfterMarkerGets > 0 && s3f.markerGets >= s3f.redirectAfterMarkerGets) { s3f.redirectAfterMarkerGets = 0; res.once("finish", () => { s3f.redirect = true; }); }
    }
    if (s3f.denyAll || (s3f.denyHead && req.method === "HEAD")) { req.resume(); return s3err(res, 403, "AccessDenied"); }
    if (isPhotoDelete && s3f.deleteFail) { req.resume(); return s3err(res, 503, "ServiceUnavailable"); }
    if (isPhotoDelete && s3f.stallDelete) { req.resume(); s3f.stalled.push(res); return; }
    if (isPhotoDelete && s3f.deleteNoop) { req.resume(); res.writeHead(204); res.end(); return; }
    const toOther = s3f.redirect || (s3f.redirectNonPut && req.method !== "PUT");
    if (toOther && (path === `/${bucket}` || path.startsWith(`/${bucket}/`) || path.startsWith(`/${bucket}?`))) path = `/${otherBucket}` + path.slice(bucket.length + 1);
    if (req.method === "DELETE" && path.startsWith(`/${otherBucket}/`)) s3f.deletesToOther++;
    if (req.method === "PUT" && path.startsWith(`/${otherBucket}/`)) s3f.putsToOther++;
    if (req.method === "PUT" && path.includes("/_etnara/profile-photo-storage-identity.json")) {
      s3f.markerPuts++;
      if (s3f.markerPut === "fail") { req.resume(); return s3err(res, 503, "ServiceUnavailable"); }
      if (s3f.markerPut === "hold") { req.resume(); s3f.markerPutsHeld++; return; } // nunca se escribe ni se responde
      if (s3f.markerPut === "lose") {
        const chunks: Buffer[] = []; req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const up = http.request({ host: target.hostname, port: target.port, method: "PUT", path, headers: req.headers }, (r) => { r.resume(); r.on("end", () => s3err(res, 503, "ServiceUnavailable")); });
          up.on("error", () => s3err(res, 503, "ServiceUnavailable")); up.end(Buffer.concat(chunks));
        });
        return;
      }
    }
    const forward = (body: Buffer | null, p = path, done?: () => void) => {
      const up = http.request({ host: target.hostname, port: target.port, method: req.method, path: p, headers: req.headers }, (r) => {
        if (done) { r.resume(); r.on("end", done); return; }
        res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); });
      up.on("error", () => { if (!done) { if (!res.headersSent) res.writeHead(502); res.end(); } });
      if (body) up.end(body); else req.pipe(up);
    };
    if (req.method === "PUT" && isPhoto && (s3f.latePut || s3f.mirrorPut)) {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        if (s3f.latePut) { s3f.held.push({ path, headers: { ...req.headers }, body }); return s3err(res, 503, "ServiceUnavailable"); }
        s3f.mirrored.set(decodeURIComponent(path.slice(bucket.length + 2).split("?")[0]), body);
        if (s3f.redirectAfterPhotoPut) { s3f.redirectAfterPhotoPut = false; res.once("finish", () => { s3f.redirectNonPut = true; }); }
        forward(body, `/${otherBucket}` + path.slice(bucket.length + 1), () => forward(body));
      });
      return;
    }
    forward(null);
  });
  // Completa ahora los PUT retenidos (el almacenamiento «termina» la subida tarde). Devuelve las claves.
  const releaseLatePuts = async () => {
    const keys: string[] = [];
    for (const h of s3f.held.splice(0)) {
      await new Promise<void>((resolve) => {
        const up = http.request({ host: target.hostname, port: target.port, method: "PUT", path: h.path, headers: h.headers }, (r) => { r.resume(); r.on("end", () => resolve()); });
        up.on("error", () => resolve()); up.end(h.body);
      });
      keys.push(decodeURIComponent(h.path.slice(bucket.length + 2).split("?")[0]));
    }
    return [...new Set(keys)];
  };
  s3proxy.listen(0, "127.0.0.1"); await new Promise((r) => s3proxy.once("listening", r));
  const releaseStalled = () => { for (const r of s3f.stalled.splice(0)) { try { r.destroy(); } catch { /* ya cerrado */ } } };
  const faultEndpoint = `http://127.0.0.1:${(s3proxy.address() as AddressInfo).port}`;
  Object.assign(process.env, { ETNARA_ENVIRONMENT: "lab-duet-foto-219", STORAGE_ENDPOINT: faultEndpoint, STORAGE_REGION: "us-east-1", STORAGE_BUCKET: bucket,
    STORAGE_ACCESS_KEY_ID: "test", STORAGE_SECRET_ACCESS_KEY: "test", STORAGE_FORCE_PATH_STYLE: "true" });
  const objects = async (prefix = "profile-photos/") => ((await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix }))).Contents ?? []).map((o) => o.Key!);

  const own = `etnara_lab229_${randomBytes(4).toString("hex")}`;
  const srv = new pg.Client({ connectionString: serverUrl }); await srv.connect();
  await srv.query(`CREATE DATABASE ${own}`);
  const ownUrl = new URL(serverUrl!); ownUrl.pathname = `/${own}`; const adminUrl = ownUrl.toString();
  { const m = new pg.Client({ connectionString: adminUrl }); await m.connect(); const log = console.log; console.log = () => undefined;
    try { await applyPendingMigrations(m, join(process.cwd(), "migrations")); } finally { console.log = log; await m.end(); } }
  const db = new pg.Client({ connectionString: adminUrl }); await db.connect();
  const q = <T extends pg.QueryResultRow = pg.QueryResultRow>(s: string, p: unknown[] = []) => db.query<T>(s, p);
  const runtimePassword = randomBytes(24).toString("hex");
  await q(`ALTER ROLE app_runtime WITH LOGIN PASSWORD '${runtimePassword}'`);
  const u = new URL(adminUrl); u.username = "app_runtime"; u.password = runtimePassword;
  // Proxy de PostgreSQL delante del backend: puede perder la respuesta de un COMMIT (ya confirmado en la base), cortar la
  // conexión antes de que el COMMIT llegue (la base deshace) o retenerlo unos segundos. Solo afecta a la transacción que
  // llamó a app_profile_photo_set. Las consultas de la propia prueba van directas a la base.
  const pgf = { mode: "off" as "off" | "lose-after" | "lose-before" | "hold", holdMs: 0, fired: 0, holding: false };
  const pgUp = new URL(adminUrl);
  const pgproxy = net.createServer((cli) => {
    const srvSock = net.connect(Number(pgUp.port || 5432), pgUp.hostname);
    let buf = Buffer.alloc(0); let started = false; let marked = false; let commitPending = false; let blackhole = false; let queue: Buffer[] = [];
    srvSock.on("data", (d) => { if (!blackhole) cli.write(d); });
    const kill = () => { cli.destroy(); srvSock.destroy(); };
    srvSock.on("error", kill); cli.on("error", kill); srvSock.on("close", () => cli.destroy()); cli.on("close", () => srvSock.destroy());
    const act = async (msgs: Buffer) => {
      const mode = pgf.mode; pgf.mode = "off"; pgf.fired++;
      if (mode === "lose-before") { kill(); return; }
      if (mode === "lose-after") { srvSock.write(msgs); blackhole = true; setTimeout(kill, 400); return; }
      if (mode === "hold") { pgf.holding = true; await new Promise((r) => setTimeout(r, pgf.holdMs)); pgf.holding = false; srvSock.write(msgs); return; }
      srvSock.write(msgs);
    };
    cli.on("data", (d: Buffer) => { // corrección R5 (solo tipos): el socket entrega Buffer
      buf = Buffer.concat([buf, d]);
      const out: Buffer[] = [];
      for (;;) {
        if (!started) { if (buf.length < 4) break; const len = buf.readInt32BE(0); if (buf.length < len) break; out.push(buf.subarray(0, len)); buf = buf.subarray(len); started = true; continue; }
        if (buf.length < 5) break;
        const len = buf.readInt32BE(1); if (buf.length < len + 1) break;
        const msg = buf.subarray(0, len + 1); buf = buf.subarray(len + 1);
        const type = String.fromCharCode(msg[0]); const body = msg.subarray(5).toString("utf8");
        if ((type === "Q" || type === "P") && body.includes("app_profile_photo_set")) marked = true;
        const isCommit = (type === "Q" || type === "P") && /^\s*(commit|end)\b/i.test(body.replace(/^[^a-zA-Z]*/, ""));
        if (isCommit && marked && pgf.mode !== "off") { commitPending = true; marked = false; }
        else if (isCommit || ((type === "Q" || type === "P") && /^\s*rollback\b/i.test(body.replace(/^[^a-zA-Z]*/, "")))) marked = false;
        if (commitPending) { queue.push(msg); if (type === "Q" || type === "S") { commitPending = false; const all = Buffer.concat([...out.splice(0), ...queue.splice(0)]); void act(all); } continue; }
        out.push(msg);
      }
      if (out.length) srvSock.write(Buffer.concat(out));
    });
  });
  pgproxy.listen(0, "127.0.0.1"); await new Promise((r) => pgproxy.once("listening", r));
  const viaProxy = new URL(u.toString()); viaProxy.host = `127.0.0.1:${(pgproxy.address() as AddressInfo).port}`;
  process.env.DATABASE_URL = viaProxy.toString();
  const rt = new pg.Client({ connectionString: u.toString() }); await rt.connect();

  const { hashPassword } = await import("../src/security/password.js");
  const { createApp } = await import("../src/app.js");
  const { pool } = await import("../src/config/db.js");
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const password = randomBytes(18).toString("hex");
  const hash = await hashPassword(password);
  const tag = randomUUID().slice(0, 8).toLowerCase();
  const errors500: string[] = [];
  type Res = { status: number; body: Json; bytes: Buffer; headers: Headers };
  async function call(method: string, path: string, token: string, body?: Json | Buffer, contentType?: string): Promise<Res> {
    const isBin = Buffer.isBuffer(body);
    const res = await realFetch(base + path, { method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": contentType ?? (isBin ? "image/jpeg" : "application/json") } : {}) },
      body: body === undefined ? undefined : isBin ? new Uint8Array(body as Buffer) : JSON.stringify(body) });
    const bytes = Buffer.from(await res.arrayBuffer());
    let json: Json = {}; if ((res.headers.get("content-type") ?? "").includes("json")) { try { json = JSON.parse(bytes.toString("utf8")); } catch { /* vacío */ } }
    if (res.status >= 500) errors500.push(`${method} ${path.replace(/[0-9a-f-]{36}/g, ":id")} ${res.status} ${bytes.toString("utf8").slice(0, 80)}`);
    return { status: res.status, body: json, bytes, headers: res.headers };
  }
  const email = (k: string) => `p219-${k}-${tag}@example.invalid`;
  const org = async (name: string, type = "HOME_CARE_AGENCY") => (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,$2,'active') RETURNING id`, [name, type])).rows[0].id;
  const user = async (key: string) => { const e = email(key); return { email: e, id: (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active') RETURNING id`, [e, hash])).rows[0].id }; };
  const member = async (x: { id: string }, o: string, roles: string[]) => { const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [x.id, o])).rows[0].id;
    if (roles.length) await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code = ANY($3)`, [m, o, roles]); return m; };
  const login = async (e: string) => ((await call("POST", "/auth/login", "", { email: e, password })).body.token as string | undefined) ?? "";
  const caregiver = async (key: string, name: string) => {
    const x = await user(key);
    const w = (await q<{ id: string }>(`INSERT INTO workers (user_id, display_name) VALUES ($1,$2) RETURNING id`, [x.id, name])).rows[0].id;
    await q(`INSERT INTO worker_professional_profiles (worker_id, origin, residence_municipality, headline_role, terms_version, terms_accepted_at, privacy_version, privacy_accepted_at, contact_phone)
             VALUES ($1,'SELF_SIGNUP','Ponce','Cuidador/a','t',now(),'p',now(),$2)`, [w, `787555${Math.floor(1000 + Math.random() * 8999)}`]);
    await q(`UPDATE users SET created_at = now() - interval '3 days' WHERE id = $1`, [x.id]);
    await q(`INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, used_at) VALUES ($1, $2, now() + interval '1 hour', now())`, [x.id, randomBytes(32).toString("hex")]);
    return { ...x, worker: w };
  };
  const workerIn = async (worker: string, o: string) => (await q<{ id: string }>(`INSERT INTO organization_worker_memberships (worker_id, organization_id, internal_role) VALUES ($1,$2,'Cuidadora') RETURNING id`, [worker, o])).rows[0].id;
  const setSwitch = (code: string, on: boolean) => q(`UPDATE platform_feature_switches SET enabled = $1 WHERE code = $2`, [on, code]);
  const day = (n: number, hour = 8) => { const d = new Date(Date.now() + n * 86400000); d.setUTCHours(hour + 4, 0, 0, 0); return d.toISOString(); };
  let offerN = 0;
  const offerBody = () => ({ title: `Cuidado diurno ficticio ${++offerN}`, description: "Acompañamiento en actividades diarias.",
    role: "Cuidador/a", careSetting: "DOMICILIO", municipality: "Ponce", startsAt: day(3 + offerN, 8), endsAt: day(3 + offerN, 16), payType: "HOURLY", payAmountCents: 1500, seats: 2 });
  const dump = (x: unknown) => JSON.stringify(x);

  // --- Escenario (todo FICTICIO) --------------------------------------------------------------------------------------
  const A = await org(`Agencia Ficticia Brisa ${tag}`), B = await org(`Agencia Ficticia Otra ${tag}`), C = await org(`Red Ficticia Solo Network ${tag}`);
  // Modalidad independiente con el candado de la 163 (mismo método que verifyNetworkOffers198).
  await q(`SELECT app_ops_authorize_modality_activation('INDEPENDENT_PROVIDER','Prueba 219','Prueba ficticia de la foto de perfil (219)',5)`);
  await q(`UPDATE platform_modalities SET enabled = true WHERE code = 'INDEPENDENT_PROVIDER'`);
  const P = await org(`Práctica Ficticia Paz ${tag}`, "INDEPENDENT_PROVIDER");
  const adminA = await user("admina"); await member(adminA, A, ["ORGANIZATION_ADMIN"]);
  const supA = await user("supa"); await member(supA, A, ["SUPERVISOR"]);
  const famA = await user("fama"); await member(famA, A, ["FAMILY"]);
  const adminB = await user("adminb"); await member(adminB, B, ["ORGANIZATION_ADMIN"]);
  const adminC = await user("adminc"); await member(adminC, C, ["ORGANIZATION_ADMIN"]);
  // FOTO-219-A: segunda agencia de Care (solo Care) donde también trabaja Ana, para autorizar y revocar por agencia.
  const D = await org(`Agencia Ficticia Delta ${tag}`);
  const adminD = await user("admind"); await member(adminD, D, ["ORGANIZATION_ADMIN"]);
  const central = await user("central"); await q(`INSERT INTO platform_admins (user_id) VALUES ($1)`, [central.id]);
  const ana = await caregiver("ana", "Ana Ficticia"); await member(ana, A, ["WORKER"]); const anaInA = await workerIn(ana.worker, A);
  await member(ana, D, ["WORKER"]); const anaInD = await workerIn(ana.worker, D);
  const bea = await caregiver("bea", "Bea Ficticia"); await member(bea, A, ["WORKER"]); await workerIn(bea.worker, A);
  const paz = await caregiver("paz", "Paz Ficticia"); await member(paz, P, ["ORGANIZATION_ADMIN", "WORKER"]); const pazInP = await workerIn(paz.worker, P);
  const zoe = await caregiver("zoe", "Zoe Ficticia");
  const [tA, tSup, tFam, tB, tC, tCentral, tAna, tBea, tPaz, tZoe, tD] = await Promise.all([adminA, supA, famA, adminB, adminC, central, ana, bea, paz, zoe, adminD].map((x) => login(x.email)));
  check("D1. Inicios de sesión de prueba", [tA, tSup, tFam, tB, tC, tCentral, tAna, tBea, tPaz, tZoe, tD].every(Boolean));
  const careGrants = async (t: string) => ((await call("GET", "/me/care/photo-grants", t)).body.agencies ?? []) as Json[];
  const careGrant = (o: string, t: string, on: boolean) => call("POST", "/me/care/photo-grants", t, { organizationId: o, grant: on });
  await call("PUT", `/platform/organizations/${A}/products`, tCentral, { care: true, network: true, reason: "Agencia de prueba con Care y Network" });
  await call("PUT", `/platform/organizations/${B}/products`, tCentral, { care: true, network: true, reason: "Otra agencia de prueba con Network" });
  await call("PUT", `/platform/organizations/${C}/products`, tCentral, { care: false, network: true, reason: "Organización de prueba solo con Network" });
  await setSwitch("SHIFT_BOARD", true);
  const evidence = [{ type: "MERCHANT_REGISTRY", issuer: "Hacienda", refLast4: "1234", expiresOn: "2030-06-30" }, { type: "REPRESENTATIVE_ID", issuer: "DTOP", refLast4: "9876" }];
  for (const o of [A, B, C]) await call("POST", `/platform/organizations/${o}/network-identity`, tCentral, { evidence });
  const publish = async (o: string, t: string) => {
    const id = (await call("POST", `/organizations/${o}/network/offers`, t, offerBody())).body.id as string;
    const p = await call("POST", `/organizations/${o}/network/offers/${id}/publish`, t, {});
    if (p.status !== 200) throw new Error(`publish ${p.status} ${dump(p.body)}`);
    return id;
  };
  const offersA = [await publish(A, tA), await publish(A, tA), await publish(A, tA), await publish(A, tA), await publish(A, tA)];
  const offerB = await publish(B, tB), offerC = await publish(C, tC);
  const applyTo = (o: string, t: string, body: Json = {}) => call("POST", `/me/network/offers/${o}/applications`, t, body);
  const orgPhoto = (o: string, app: string, t: string) => call("GET", `/organizations/${o}/network/applications/${app}/photo`, t);
  const carePhoto = (o: string, m: string, t: string) => call("GET", `/organizations/${o}/workers/${m}/profile-photo`, t);
  const share = (app: string, t: string, on: boolean) => call("POST", `/me/network/applications/${app}/photo`, t, { share: on });


  // =====================================================================================================================
  // 229 · PRUEBAS DE LA TERCERA RONDA. LAB_PATCH=r2 ejecuta lo mismo contra el parche anterior (segunda ronda).
  // =====================================================================================================================
  const PATCH = process.env.LAB_PATCH === "r2" ? "r2" : process.env.LAB_PATCH === "r3" ? "r3" : process.env.LAB_PATCH === "r4" ? "r4" : "r5";
  // HALLAZGO (fuera de la foto): si se corta la conexión de un cliente PRESTADO por el pool (transacción en curso), node-pg
  // emite 'error' y nadie lo escucha (pg-pool solo escucha a los inactivos): el proceso del backend termina. Para poder
  // seguir probando, la prueba añade un oyente a cada cliente (equivale a la corrección opcional de src/config/db.ts).
  // Corrección R5 (solo tipos): el oyente acepta un PoolClient (su .on("error") recibe el error, que aquí se ignora).
  const silence = (c: { on(e: "error", f: (err: Error) => void): unknown }) => { c.on("error", () => undefined); };
  if (process.env.LAB_NO_CLIENT_LISTENER !== "1") pool.on("connect", silence);
  if (process.env.LAB_NO_CLIENT_LISTENER !== "1") for (const c of ((pool as unknown as { _clients?: Array<{ on(e: "error", f: (err: Error) => void): unknown }> })._clients ?? [])) silence(c);
  const tres: Array<{ id: string; title: string; status: "PASS" | "FAIL" | "N/A"; detail: string }> = [];
  const T = (id: string, title: string, pass: boolean, detail: unknown = "", applies = true) =>
    tres.push({ id, title, status: applies ? (pass ? "PASS" : "FAIL") : "N/A", detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const r3only = PATCH !== "r2"; // tiene la 229 (reservas, identidad, reclamos…): r3 o r4
  const isR4 = PATCH === "r4" || PATCH === "r5"; // tiene lo de la cuarta entrega (r4 o r5)
  await setSwitch("CAREGIVER_PROFILE_PHOTO", true);
  const jobMod = await import("../src/modules/profilePhoto/storageCleanupJob.js") as unknown as {
    runProfilePhotoCleanup: (o: { mode: "on" | "simulate"; sweep?: boolean | "auto"; testOverrides?: Json }) => Promise<Json> };
  const runJob = (o: { mode?: "on" | "simulate"; sweep?: boolean; testOverrides?: Json } = {}) =>
    jobMod.runProfilePhotoCleanup({ mode: o.mode ?? "on", sweep: o.sweep ?? false, testOverrides: { storageTimeoutMs: 1500, ...(o.testOverrides ?? {}) } });
  const head = async (k: string, b = bucket) => { try { await s3.send(new HeadObjectCommand({ Bucket: b, Key: k })); return true; } catch { return false; } };
  const ref = async (w: string) => (await q<{ k: string }>(`SELECT object_key k FROM caregiver_profile_photos WHERE worker_id = $1`, [w])).rows[0]?.k ?? null;
  const referenced = async () => new Set((await q<{ k: string }>(`SELECT object_key k FROM caregiver_profile_photos`)).rows.map((r) => r.k));
  const orphans = async () => { const r = await referenced(); return (await objects()).filter((k) => /^profile-photos\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.jpg$/.test(k) && !r.has(k)); };
  const row = async (k: string) => (await q<Json>(`SELECT * FROM profile_photo_storage_deletions WHERE object_key = $1`, [k])).rows[0] ?? null;
  const dueNow = () => q(`UPDATE profile_photo_storage_deletions SET next_attempt_at = now() WHERE done_at IS NULL`);
  const mine = (t: string) => call("GET", "/me/profile-photo", t);
  const putObj = async (k: string, b = bucket) => s3.send(new PutObjectCommand({ Bucket: b, Key: k, Body: await png(512, 512, 33), ContentType: "image/jpeg" }));
  const fakeKey = (w: string) => `profile-photos/${w}/${randomUUID()}.jpg`;
  const enqueueFake = async (w: string) => { const k = fakeKey(w); await putObj(k); await q(`INSERT INTO profile_photo_storage_deletions (object_key, worker_id, reason) VALUES ($1, $2, 'ORPHAN_FOUND')`, [k, w]); return k; };
  const cleanJob = async () => { await dueNow(); return runJob(); };
  const expected500: string[] = [];
  const envMod = await import("../src/config/env.js") as unknown as { env: Record<string, unknown> };
  const storageIdentityMod = await import("../src/modules/profilePhoto/storageIdentity.js") as unknown as Record<string, unknown>;

  // --- T0 · identidad vinculada en un despliegue nuevo ------------------------------------------------------------------
  const j0 = await runJob();
  const marker0 = await head("_etnara/profile-photo-storage-identity.json");
  T("T0", "Despliegue nuevo: la primera pasada vincula la identidad (marcador en el bucket y en la base, con entorno y huella)",
    j0.identity === "OK" && marker0, { identity: j0.identity, marker0 }, r3only);

  await call("POST", "/me/profile-photo", tAna, await png(800, 800, 10), "image/png");
  await call("POST", "/me/profile-photo", tBea, await png(800, 800, 20), "image/png");

  // --- Punto 2 · COMMIT con resultado desconocido y referencias confirmadas tarde ----------------------------------------
  {
    const k1 = await ref(ana.worker);
    const n500 = errors500.length;
    pgf.mode = "lose-after";
    const up = await call("POST", "/me/profile-photo", tAna, await png(700, 700, 11), "image/png");
    expected500.push(...errors500.slice(n500));
    const k2 = await ref(ana.worker);
    const served = await mine(tAna);
    const k2exists = k2 ? await head(k2) : false;
    const j = await cleanJob();
    const after = await mine(tAna), orph = await orphans();
    T("T2a", "COMMIT confirmado en la base y desconocido para la aplicación (se pierde la respuesta al cambiar la foto): la foto nueva queda registrada, su archivo NO se borra y se sigue sirviendo; la anterior se limpia",
      pgf.fired >= 1 && !!k2 && k2 !== k1 && k2exists && served.status === 200 && after.status === 200 && orph.length === 0,
      { userStatus: up.status, changed: k2 !== k1, k2exists, served: served.status, after: after.status, orphans: orph.length, job: { deleted: j.deletedVerified } });
    T("T2a-ux", "En ese caso la persona recibe éxito (la base confirma que quedó registrada)", up.status === 200, { userStatus: up.status }, r3only);
  }
  // Independencia de las pruebas: si T2a dejó a Ana sin archivo (r2), sube otra foto para que las siguientes no arrastren el fallo.
  if ((await mine(tAna)).status !== 200) await call("POST", "/me/profile-photo", tAna, await png(700, 700, 14), "image/png");
  {
    const kBefore = await ref(ana.worker);
    const bytesBefore = (await mine(tAna)).bytes;
    const n500 = errors500.length;
    pgf.mode = "lose-before";
    const up = await call("POST", "/me/profile-photo", tAna, await png(700, 700, 12), "image/png");
    expected500.push(...errors500.slice(n500));
    const kAfter = await ref(ana.worker);
    await cleanJob();
    const still = await mine(tAna), orph = await orphans();
    const openIntents = r3only ? (await q<{ n: number }>(`SELECT count(*)::int n FROM profile_photo_upload_intents`)).rows[0].n : 0;
    T("T2b", "Caso contrario: el COMMIT no llega a la base (se deshace) y la aplicación no lo sabe: la persona recibe error, conserva su foto anterior y el archivo nuevo no queda huérfano",
      up.status >= 500 && kAfter === kBefore && still.status === 200 && still.bytes.equals(bytesBefore) && orph.length === 0 && openIntents === 0,
      { userStatus: up.status, same: kAfter === kBefore, still: still.status, orphans: orph.length, openIntents });
  }
  {
    const before = new Set(await objects(`profile-photos/${ana.worker}/`));
    pgf.mode = "hold"; pgf.holdMs = 4000;
    const pending = call("POST", "/me/profile-photo", tAna, await png(700, 700, 13), "image/png");
    for (let i = 0; i < 100 && !pgf.holding; i++) await sleep(50);
    const kHeld = (await objects(`profile-photos/${ana.worker}/`)).find((k) => !before.has(k)) ?? "";
    const j1 = await runJob({ sweep: true, testOverrides: { orphanMinAgeMs: 0 } });
    await dueNow();
    const j2 = await runJob();
    const up = await pending;
    const kNow = await ref(ana.worker), served = await mine(tAna);
    T("T2c", "Referencia confirmada tarde: mientras el registro de una subida está a medio confirmar, el barrido más agresivo (sin margen de tiempo) y la cola no la encolan ni la borran; al confirmarse, la foto se sirve",
      pgf.fired >= 3 && !!kHeld && up.status === 200 && kNow === kHeld && served.status === 200 && await head(kHeld),
      { held: !!kHeld, userStatus: up.status, isCurrent: kNow === kHeld, served: served.status, exists: kHeld ? await head(kHeld) : false, j1: { enq: j1.sweepEnqueued }, j2: { del: j2.deletedVerified } });
  }
  if ((await mine(tAna)).status !== 200) await call("POST", "/me/profile-photo", tAna, await png(700, 700, 15), "image/png"); // independencia (r2)
  if (r3only) {
    // DB: reserva que vence mientras su registro está abierto; la tarea de vencimientos espera al candado.
    const c1 = new pg.Client({ connectionString: u.toString() }); await c1.connect();
    const c2 = new pg.Client({ connectionString: u.toString() }); await c2.connect();
    const sha = randomBytes(32).toString("hex");
    const reserve = async () => { await c1.query("BEGIN"); await c1.query(`SELECT set_config('app.current_user_id', $1, true)`, [zoe.id]);
      const k = (await c1.query<{ k: string }>(`SELECT app_profile_photo_upload_reserve() k`)).rows[0].k; await c1.query("COMMIT"); return k; };
    const lateCase = async (finish: "COMMIT" | "ROLLBACK") => {
      const k = await reserve();
      await q(`UPDATE profile_photo_upload_intents SET expires_at = clock_timestamp() + interval '1.5 seconds' WHERE object_key = $1`, [k]);
      await c1.query("BEGIN"); await c1.query(`SELECT set_config('app.current_user_id', $1, true)`, [zoe.id]);
      await c1.query(`SELECT * FROM app_profile_photo_set($1, $2, 512, 512, 1000)`, [k, sha]);
      await sleep(2000);
      let settled = false;
      const p = c2.query<{ n: number }>(`SELECT app_profile_photo_expire_intents(10) n`).then((r) => { settled = true; return r.rows[0].n; });
      await sleep(600);
      const blocked = !settled;
      await c1.query(finish);
      const n = await p;
      return { k, blocked, n, isRef: (await ref(zoe.worker)) === k, queued: await row(k) };
    };
    const a = await lateCase("COMMIT");
    T("T2d", "La reserva vence mientras su registro sigue abierto: la recogida de vencidas ESPERA al candado; si el registro se confirma, no encola nada y la foto queda vigente",
      a.blocked && a.n === 0 && a.isRef && a.queued === null, { blocked: a.blocked, n: a.n, isRef: a.isRef, queued: !!a.queued });
    // Para el caso contrario Zoe necesita no tener foto con la misma clave: se elimina con la función de la 219.
    await c1.query("BEGIN"); await c1.query(`SELECT set_config('app.current_user_id', $1, true)`, [zoe.id]); await c1.query(`SELECT app_profile_photo_delete()`); await c1.query("COMMIT");
    const b = await lateCase("ROLLBACK");
    let retire = "OK";
    try { await c1.query("BEGIN"); await c1.query(`SELECT set_config('app.current_user_id', $1, true)`, [zoe.id]); await c1.query(`SELECT * FROM app_profile_photo_set($1, $2, 512, 512, 1000)`, [b.k, sha]); await c1.query("COMMIT"); }
    catch (e) { retire = (e as Error).message; await c1.query("ROLLBACK"); }
    T("T2e", "Si ese registro se deshace, la recogida encola la clave (subida abandonada) y ya nunca se puede registrar",
      b.blocked && b.n === 1 && b.queued?.reason === "UPLOAD_ABANDONED" && /RETIRED|INTENT_REQUIRED/.test(retire), { blocked: b.blocked, n: b.n, reason: b.queued?.reason, retire });
    await c1.end(); await c2.end();
  } else {
    T("T2d", "La reserva vence mientras su registro sigue abierto (no existe en r2: no hay reservas)", false, "", false);
    T("T2e", "Registro deshecho: la clave se encola y no se puede registrar (no existe en r2)", false, "", false);
  }
  if (r3only) {
    const c = new pg.Client({ connectionString: u.toString() }); await c.connect();
    await c.query("BEGIN"); await c.query(`SELECT set_config('app.current_user_id', $1, true)`, [ana.id]);
    const k = (await c.query<{ k: string }>(`SELECT app_profile_photo_upload_reserve() k`)).rows[0].k; await c.query("COMMIT"); await c.end();
    await putObj(k);
    const early = await runJob({ sweep: true, testOverrides: { orphanMinAgeMs: 0 } });
    const stillEarly = await head(k);
    await q(`UPDATE profile_photo_upload_intents SET expires_at = clock_timestamp() - interval '1 second' WHERE object_key = $1`, [k]);
    const j = await runJob();
    T("T2g", "El proceso del backend cae entre subir el archivo y registrarlo (nunca llega a abandonar): mientras la reserva está vigente nadie lo toca; al vencer, la tarea la recoge y borra el archivo",
      stillEarly && early.sweepEnqueued === 0 && j.intentsExpired === 1 && j.deletedVerified >= 1 && !(await head(k)), { stillEarly, expired: j.intentsExpired, deleted: j.deletedVerified });
  } else T("T2g", "Caída del proceso entre subir y registrar (en r2 no hay reserva: el archivo solo lo encuentra el barrido semanal pasada 1 h)", false, "", false);
  {
    const live = await ref(bea.worker);
    // Cada intento dentro de una transacción que se deshace: la prueba no cambia nada aunque la base lo permita (r2).
    const tryTx = async (sqlText: string, params: unknown[]) => { await db.query("BEGIN"); try { await db.query(sqlText, params); return "OK"; } catch (e) { return (e as Error).message; } finally { await db.query("ROLLBACK"); } };
    const guard = await tryTx(`INSERT INTO profile_photo_storage_deletions (object_key, worker_id, reason) VALUES ($1, $2, 'ORPHAN_FOUND')`, [live, bea.worker]);
    const done = (await q<{ k: string }>(`SELECT object_key k FROM profile_photo_storage_deletions WHERE done_at IS NOT NULL LIMIT 1`)).rows[0]?.k;
    const retired = await tryTx(`UPDATE caregiver_profile_photos SET object_key = $1 WHERE worker_id = $2`, [done, bea.worker]);
    T("T2f", "La base impide, por cualquier camino, poner en la cola una clave vigente y volver a registrar una clave retirada",
      /KEY_IN_USE/.test(guard) && /KEY_RETIRED/.test(retired), { guard, retired });
  }

  // --- Punto 3 · identidad del bucket y del entorno antes de borrar (cada prueba con su propia fila pendiente) ----------
  {
    const keys: string[] = [];
    const caseRun = async (arm: () => void, disarm: () => void) => {
      const k = await enqueueFake(zoe.worker); keys.push(k);
      arm(); const j = await runJob(); disarm();
      return { k, j, done: (await row(k))?.done_at != null, still: await head(k) };
    };
    const a = await caseRun(() => { s3f.redirect = true; }, () => { s3f.redirect = false; });
    T("T3a", "Bucket equivocado (el almacenamiento apunta a otro bucket, sin marcador): la tarea no borra ni da nada por borrado; se detiene y lo registra",
      !a.done && a.still && (PATCH === "r2" || (a.j.outcome === "HALTED_IDENTITY" && a.j.identity === "IDENTITY_MISSING")), { done: a.done, still: a.still, outcome: a.j.outcome, identity: a.j.identity });
    await s3.send(new PutObjectCommand({ Bucket: otherBucket, Key: "_etnara/profile-photo-storage-identity.json", Body: JSON.stringify({ marker: randomUUID(), environment: "lab-duet-foto-219" }) }));
    const b = await caseRun(() => { s3f.redirect = true; }, () => { s3f.redirect = false; });
    T("T3b", "Bucket de otro entorno (con su propio marcador): se detiene sin borrar (marcador distinto)", !b.done && b.still && (PATCH === "r2" || b.j.identity === "IDENTITY_MISMATCH"), { done: b.done, still: b.still, identity: b.j.identity });
    const c = await caseRun(() => { envMod.env.ETNARA_ENVIRONMENT = "otro-entorno"; }, () => { envMod.env.ETNARA_ENVIRONMENT = "lab-duet-foto-219"; });
    T("T3c", "Mismo bucket pero el backend dice ser de otro entorno: se detiene sin borrar", !c.done && c.still && c.j.identity === "ENVIRONMENT_MISMATCH", { done: c.done, still: c.still, identity: c.j.identity });
    const d = await caseRun(() => { s3f.denyAll = true; }, () => { s3f.denyAll = false; });
    T("T3d", "Bucket inaccesible (403): se detiene sin borrar y lo registra como tal", !d.done && d.still && d.j.identity === "STORAGE_ACCESS_DENIED" && d.j.outcome === "HALTED_IDENTITY", { done: d.done, still: d.still, identity: d.j.identity, outcome: d.j.outcome });
    if (r3only) {
      const idRow = (await q<Json>(`SELECT * FROM profile_photo_storage_identity`)).rows[0];
      const e = await caseRun(() => undefined, () => undefined).catch(() => null);
      void e;
      const k = await enqueueFake(zoe.worker); keys.push(k);
      await q(`DELETE FROM profile_photo_storage_identity`);
      const je = await runJob();
      await q(`INSERT INTO profile_photo_storage_identity (marker, environment, bucket_fingerprint, bound_by) VALUES ($1, $2, $3, $4)`, [idRow.marker, idRow.environment, idRow.bucket_fingerprint, idRow.bound_by]);
      T("T3e", "Una base sin vincular que encuentra un bucket ya vinculado (con fotos y marcador) no lo adopta ni borra: queda para el operador",
        je.identity === "IDENTITY_UNBOUND" && (await row(k))?.done_at == null && await head(k), { identity: je.identity });
    } else T("T3e", "Base sin vincular frente a un bucket ya vinculado (no existe en r2)", false, "", false);
    const jf = await cleanJob();
    const left = (await Promise.all(keys.map((k) => head(k)))).filter(Boolean).length;
    const open = (await Promise.all(keys.map((k) => row(k)))).filter((r) => r && r.done_at == null).length;
    T("T3f", "Con todo en orden otra vez, la tarea borra, verifica y cierra todas las filas pendientes (también las que el parche anterior dio por borradas sin estarlo)",
      left === 0 && open === 0, { deleted: jf.deletedVerified, objectsLeft: left, rowsOpen: open });
  }

  // --- Punto 4 · verificación con HeadObject también en el borrado inmediato --------------------------------------------
  {
    const imm = async (label: string, arm: () => void, disarm: () => void) => {
      await call("POST", "/me/profile-photo", tBea, await png(640, 640, 40 + label.length), "image/png");
      const k = (await ref(bea.worker))!;
      arm(); const del = await call("DELETE", "/me/profile-photo", tBea); disarm();
      return { k, del: del.status, r: await row(k), present: await head(k) };
    };
    const a = await imm("noop", () => { s3f.deleteNoop = true; }, () => { s3f.deleteNoop = false; });
    T("T4a", "El almacenamiento acepta el DELETE pero no borra: el pedido lo detecta con HeadObject y deja la fila pendiente (no la da por borrada)",
      a.del === 204 && a.present && a.r && a.r.done_at == null, { del: a.del, present: a.present, done: a.r?.done_at != null });
    const b = await imm("redirect", () => { s3f.redirect = true; }, () => { s3f.redirect = false; });
    T("T4b", "El borrado inmediato va a otro bucket (que responde 404 a todo): no se confunde «no existe el objeto» con «bucket equivocado»; la fila sigue pendiente",
      b.del === 204 && b.present && b.r && b.r.done_at == null, { del: b.del, present: b.present, done: b.r?.done_at != null });
    const c = await imm("denyhead", () => { s3f.denyHead = true; }, () => { s3f.denyHead = false; });
    T("T4c", "HeadObject sin permiso (403) tras borrar: no se da por verificado; la tarea lo comprueba después",
      c.del === 204 && c.r && c.r.done_at == null, { del: c.del, present: c.present, done: c.r?.done_at != null });
    const d = await imm("ok", () => undefined, () => undefined);
    T("T4d", "Borrado inmediato normal: borrado y verificado al momento (fila cerrada)", d.del === 204 && !d.present && d.r?.done_at != null, { del: d.del, present: d.present, done: d.r?.done_at != null });
    const j = await cleanJob();
    T("T4e", "La tarea cierra después las filas que el pedido no pudo verificar y borra lo que quedó", [a, b, c].every((x) => true) && !(await head(a.k)) && !(await head(b.k)) && (await row(a.k))?.done_at != null && (await row(b.k))?.done_at != null && (await row(c.k))?.done_at != null,
      { deleted: j.deletedVerified });
  }

  // --- Punto 5 · pasadas colgadas o abandonadas, alertas, barrido paginado y reversión ---------------------------------
  {
    const k = await enqueueFake(zoe.worker);
    s3f.stallDelete = true;
    const A = runJob({ testOverrides: { storageTimeoutMs: 1000 } });
    await sleep(300);
    const B = await runJob();
    const finished = await Promise.race([A.then(() => true), sleep(8000).then(() => false)]);
    s3f.stallDelete = false; releaseStalled();
    await A.catch(() => undefined);
    const C = await cleanJob();
    T("T5a", "Almacenamiento colgado: la pasada termina sola por plazo (no bloquea la limpieza para siempre) y la siguiente borra",
      finished && (await row(k))?.done_at != null && !(await head(k)), { finishedWithin8s: finished, secondWhileRunning: B.skipped ?? B.outcome, later: C.deletedVerified });
  }
  if (r3only) {
    const k = await enqueueFake(zoe.worker);
    const claimed = (await rt.query<{ id: string; claim_token: string }>(`SELECT id, claim_token FROM app_profile_photo_deletions_claim(10, 5) WHERE object_key = $1`, [k])).rows[0]
      ?? (await rt.query<{ id: string; claim_token: string }>(`SELECT id, claim_token FROM app_profile_photo_deletions_claim(50, 5)`)).rows.find(() => true);
    const j1 = await runJob();
    await sleep(5500);
    const j2 = await runJob();
    const stale = claimed ? (await rt.query<{ s: string }>(`SELECT app_profile_photo_deletion_result($1::uuid, $2::uuid, true, null) s`, [claimed.id, claimed.claim_token])).rows[0].s : "NONE";
    const alerts = (await rt.query<{ code: string }>(`SELECT code FROM app_profile_photo_cleanup_alerts()`)).rows.map((r) => r.code);
    const r = await row(k);
    T("T5b", "Pasada abandonada: una fila reclamada por una pasada que murió no se toca mientras dura el plazo, después se recupera y se borra; el reclamo viejo ya no puede cerrarla; queda la alerta",
      j1.claimed === 0 && r?.done_at != null && r?.abandoned_claims >= 1 && stale === "STALE_CLAIM" && alerts.includes("CLAIMS_ABANDONED") && !(await head(k)),
      { firstRunClaimed: j1.claimed, recovered: r?.done_at != null, abandonedClaims: r?.abandoned_claims, stale, alerts });
    const g = await enqueueFake(zoe.worker);
    await q(`UPDATE profile_photo_storage_deletions SET attempts = 11 WHERE object_key = $1`, [g]);
    s3f.deleteFail = true; const jg = await runJob(); s3f.deleteFail = false;
    const alerts2 = (await rt.query<{ code: string }>(`SELECT code FROM app_profile_photo_cleanup_alerts()`)).rows.map((x) => x.code);
    const requeued = (await q<{ n: number }>(`SELECT ops_profile_photo_requeue_gave_up() n`)).rows[0].n;
    const jg2 = await runJob();
    const runs = (await q<{ outcome: string; n: number }>(`SELECT outcome, count(*)::int n FROM profile_photo_cleanup_runs GROUP BY 1`)).rows;
    T("T5c", "Alertas: 12 intentos fallidos dejan la fila abandonada con alerta GAVE_UP; el operador la devuelve a la cola y se borra; la detención por identidad deja LAST_RUN_HALTED en el registro de pasadas",
      jg.gaveUp === 1 && alerts2.includes("GAVE_UP") && requeued === 1 && (await row(g))?.done_at != null && runs.some((x) => x.outcome === "HALTED_IDENTITY"),
      { gaveUp: jg.gaveUp, alerts2, requeued, deleted: jg2.deletedVerified, runs });
  } else {
    T("T5b", "Recuperar una fila reclamada por una pasada que murió (no existen reclamos en r2)", false, "", false);
    T("T5c", "Alertas y registro de pasadas (no existen en r2: solo una línea de log)", false, "", false);
  }
  {
    const orphanKeys = Array.from({ length: 12 }, () => fakeKey(zoe.worker));
    const foreignKeys = Array.from({ length: 30 }, () => fakeKey(randomUUID()));
    for (const k of [...orphanKeys, ...foreignKeys]) await putObj(k);
    const runsOut: Json[] = [];
    for (let i = 0; i < 30; i++) {
      const j = await runJob({ sweep: true, testOverrides: { orphanMinAgeMs: 0, pageSize: 5, maxPagesPerRun: 2 } });
      runsOut.push({ pages: j.sweepPages, done: j.sweepCycleDone, enq: j.sweepEnqueued });
      if (j.sweepCycleDone || j.sweepCycleDone === undefined) break;
    }
    const jq = await cleanJob();
    const orphLeft = (await Promise.all(orphanKeys.map((k) => head(k)))).filter(Boolean).length;
    const foreignLeft = (await Promise.all(foreignKeys.map((k) => head(k)))).filter(Boolean).length;
    T("T5d", "Barrido paginado y reanudable: con páginas de 5 y 2 páginas por pasada, el ciclo avanza en varias pasadas sin encolar nada hasta terminar; entonces encola exactamente los 12 huérfanos y la cola los borra; ningún otro archivo se toca",
      runsOut.length > 1 && runsOut.slice(0, -1).every((x) => x.enq === 0 && x.done === false) && runsOut[runsOut.length - 1].enq === 12 && orphLeft === 0 && foreignLeft === 30
      && (await mine(tAna)).status === 200, { runs: runsOut.length, first: runsOut[0], last: runsOut[runsOut.length - 1], deleted: jq.deletedVerified, orphLeft, foreignLeft });
    for (const k of foreignKeys) await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: k }));
    const many = Array.from({ length: 25 }, () => fakeKey(zoe.worker));
    for (const k of many) await putObj(k);
    let last: Json = {};
    for (let i = 0; i < 30; i++) { last = await runJob({ sweep: true, testOverrides: { orphanMinAgeMs: 0, pageSize: 5, maxPagesPerRun: 2 } }); if (last.sweepCycleDone || last.sweepCycleDone === undefined) break; }
    T("T5e", "Disyuntor a lo largo de varias páginas: 25 huérfanos (más de 20) detienen el ciclo al final sin encolar ni borrar ninguno",
      last.sweepHalted === "TOO_MANY_ORPHANS" && last.sweepEnqueued === 0 && (await Promise.all(many.map((k) => head(k)))).every(Boolean), { halted: last.sweepHalted, enq: last.sweepEnqueued });
    for (const k of many) await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: k }));
  }

  // =====================================================================================================================
  // CUARTA ENTREGA · bloqueo 1: identidad ANTES de cada DeleteObject
  // =====================================================================================================================
  // Corrección R5: volver a aplicar la 229 SIEMPRE con el mecanismo oficial (scripts/lib/runMigrations.ts, el del preDeploy),
  // nunca ejecutando el archivo a mano: solo así se prueba que la reversión la desregistra y que el runner la restaura.
  const reapplyOfficial = async () => { const m = new pg.Client({ connectionString: adminUrl }); await m.connect(); const log = console.log; console.log = () => undefined;
    try { await applyPendingMigrations(m, join(process.cwd(), "migrations")); } finally { console.log = log; await m.end(); } };
  const registered229 = async () => (await q<{ n: number }>(`SELECT count(*)::int n FROM schema_migrations WHERE filename ~ '^[0-9]{3}_profile_photo_storage_cleanup\\.sql$'`)).rows[0].n;
  const getBytes = async (k: string, b = bucket) => { try { const r = await s3.send(new GetObjectCommand({ Bucket: b, Key: k })); return Buffer.from(await r.Body!.transformToByteArray()); } catch { return null; } };
  {
    await call("POST", "/me/profile-photo", tAna, await png(620, 620, 71), "image/png");
    const k = (await ref(ana.worker))!;
    const x = randomBytes(3000);
    await s3.send(new PutObjectCommand({ Bucket: otherBucket, Key: k, Body: x, ContentType: "image/jpeg" }));
    const d0 = s3f.deletesToOther;
    s3f.redirectNonPut = true; const del = await call("DELETE", "/me/profile-photo", tAna); s3f.redirectNonPut = false;
    const otherAfter = await getBytes(k, otherBucket);
    const r = await row(k);
    T("U1a", "Borrado inmediato con el almacenamiento apuntando a otro bucket que tiene un objeto con la MISMA clave: ese objeto queda idéntico byte a byte y no le llega ningún DELETE; la fila queda pendiente",
      del.status === 204 && !!otherAfter && otherAfter.equals(x) && s3f.deletesToOther === d0 && r?.done_at == null && await head(k),
      { del: del.status, otherIntact: !!otherAfter && otherAfter.equals(x), deletesToOther: s3f.deletesToOther - d0, pending: r?.done_at == null, realStill: await head(k) });
    await cleanJob();
  }
  {
    const n500 = errors500.length;
    const d0 = s3f.deletesToOther;
    // Quinta entrega (CAMBIO A UNA PRUEBA EXISTENTE): el desvío empieza en cuanto termina el PUT, porque con r5 la comprobación
    // previa al PUT ya rechaza la subida si el almacenamiento está desviado desde antes (eso lo prueban U6a–U6d).
    s3f.mirrorPut = true; s3f.redirectAfterPhotoPut = true; pgf.mode = "lose-before";
    const up = await call("POST", "/me/profile-photo", tAna, await png(620, 620, 72), "image/png");
    s3f.mirrorPut = false; s3f.redirectNonPut = false; s3f.redirectAfterPhotoPut = false; pgf.mode = "off";
    expected500.push(...errors500.slice(n500));
    const [mk, mb] = [...s3f.mirrored.entries()].pop() ?? ["", Buffer.alloc(0)];
    s3f.mirrored.clear();
    const otherAfter = mk ? await getBytes(mk, otherBucket) : null;
    T("U1b", "Subida abandonada (COMMIT perdido) con el borrado apuntando a otro bucket que tiene una copia con la misma clave: la copia queda intacta byte a byte y no le llega ningún DELETE",
      up.status >= 500 && !!mk && !!otherAfter && otherAfter.equals(mb) && s3f.deletesToOther === d0, { userStatus: up.status, mirrored: !!mk, otherIntact: !!otherAfter && otherAfter.equals(mb), deletesToOther: s3f.deletesToOther - d0 });
    await cleanJob();
    if ((await mine(tAna)).status !== 200) await call("POST", "/me/profile-photo", tAna, await png(700, 700, 16), "image/png");
  }
  {
    const k = await enqueueFake(zoe.worker);
    const z = randomBytes(2500);
    await s3.send(new PutObjectCommand({ Bucket: otherBucket, Key: k, Body: z, ContentType: "image/jpeg" }));
    await dueNow();
    const d0 = s3f.deletesToOther;
    s3f.markerGets = 0; s3f.redirectAfterMarkerGets = 1; // el almacenamiento «cambia» justo DESPUÉS de la comprobación inicial de la pasada
    const j = await runJob();
    s3f.redirect = false; s3f.redirectAfterMarkerGets = 0;
    const otherAfter = await getBytes(k, otherBucket);
    T("U1c", "La tarea: si el almacenamiento cambia después de la comprobación inicial de la pasada, la comprobación previa a CADA DeleteObject lo detecta; el objeto del otro bucket con la misma clave queda intacto y no le llega ningún DELETE",
      !!otherAfter && otherAfter.equals(z) && s3f.deletesToOther === d0 && (await row(k))?.done_at == null && await head(k),
      { otherIntact: !!otherAfter && otherAfter.equals(z), deletesToOther: s3f.deletesToOther - d0, outcome: j.outcome, pending: (await row(k))?.done_at == null });
    await cleanJob();
  }
  {
    const dir = join(process.cwd(), "src", "modules", "profilePhoto");
    const hits: string[] = [];
    for (const f of readdirSync(dir)) { const t = readFileSync(join(dir, f), "utf8"); if (/deletePrivateObject\b|DeleteObjectCommand|deletePrivateObjectTimed/.test(t)) hits.push(f); }
    const os = readFileSync(join(process.cwd(), "src", "modules", "storage", "objectStorage.ts"), "utf8");
    // Y el borrado genérico (el que usan otros módulos) se niega a borrar fotos de perfil o el marcador.
    const osMod = await import("../src/modules/storage/objectStorage.js") as unknown as { deletePrivateObject: (k: string) => Promise<void> };
    const kg = fakeKey(zoe.worker); await putObj(kg);
    let generic = "SENT"; try { await osMod.deletePrivateObject(kg); } catch (e) { generic = (e as Error).message; }
    let marker = "SENT"; try { await osMod.deletePrivateObject("_etnara/profile-photo-storage-identity.json"); } catch (e) { marker = (e as Error).message; }
    const kgStill = await head(kg);
    T("U1d", "En el código de la foto no queda ninguna llamada directa a DeleteObject: todo pasa por deleteProfilePhotoObjectGuarded, que comprueba la identidad antes de enviarlo; el borrado genérico de otros módulos se niega a borrar profile-photos/ y el marcador",
      hits.length === 0 && /export async function deleteProfilePhotoObjectGuarded/.test(os) && generic === "PROFILE_PHOTO_DELETE_REQUIRES_IDENTITY_CHECK" && marker === generic && kgStill,
      { directCallsIn: hits, genericDelete: generic, markerDelete: marker, objectStillThere: kgStill });
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: kg })); // limpieza del laboratorio (cliente S3 propio de la prueba)
  }

  // =====================================================================================================================
  // CUARTA ENTREGA · bloqueo 2: PUT tardío y claves retiradas
  // =====================================================================================================================
  const reserveAs = async (userId: string) => { const c = new pg.Client({ connectionString: u.toString() }); await c.connect();
    try { await c.query("BEGIN"); await c.query(`SELECT set_config('app.current_user_id', $1, true)`, [userId]);
      const k = (await c.query<{ k: string }>(`SELECT app_profile_photo_upload_reserve() k`)).rows[0].k; await c.query("COMMIT"); return k; }
    finally { await c.end(); } };
  const watchDue = (k: string) => q(`UPDATE profile_photo_storage_deletions SET recheck_at = now() WHERE object_key = $1 AND recheck_at IS NOT NULL`, [k]).catch(() => undefined); // r3: no existe la columna
  if (r3only) {
    // U2a: la reserva vence, se encola, se borra (404 verificado) y se cierra; DESPUÉS termina el PUT.
    const k = await reserveAs(ana.id);
    await q(`UPDATE profile_photo_upload_intents SET expires_at = clock_timestamp() - interval '1 second' WHERE object_key = $1`, [k]);
    const j1 = await runJob();
    const closed = (await row(k))?.done_at != null;
    await putObj(k); // el PUT tardío termina ahora
    const passes: Json[] = [];
    for (let i = 0; i < 3; i++) passes.push(await runJob()); // pasadas normales: la vigilancia aún no toca (5 min)
    const afterPasses = await head(k);
    await watchDue(k);
    const j2 = await runJob();
    await runJob({ sweep: true, testOverrides: { orphanMinAgeMs: 0 } }); // y un barrido sin margen, por si acaso (r3)
    const gone = !(await head(k));
    const r = await row(k);
    T("U2a", "PUT tardío que termina DESPUÉS de vencer la reserva, de borrar con 404 verificado y de cerrar la fila: el archivo reaparece; en la siguiente vigilancia (aquí adelantada) se reabre la fila y se borra; no queda huérfano",
      j1.intentsExpired === 1 && closed && afterPasses && gone && r?.done_at != null && (r?.reappeared ?? 0) >= 1,
      { expired: j1.intentsExpired, closedBeforePut: closed, presentAfter3Passes: afterPasses, gone, reappeared: r?.reappeared, j2: { rechecked: j2.rechecked, reopened: j2.reopened, deleted: j2.deletedVerified } });
    // U2b: reaparece después de varias vigilancias ausentes y se detecta tras REINICIAR el proceso (pasada en un proceso nuevo).
    const k2 = await reserveAs(ana.id);
    await q(`UPDATE profile_photo_upload_intents SET expires_at = clock_timestamp() - interval '1 second' WHERE object_key = $1`, [k2]);
    await runJob();
    for (let i = 0; i < 2; i++) { await watchDue(k2); await runJob(); } // dos vigilancias: ausente
    const rechecksBefore = (await row(k2))?.rechecks;
    await putObj(k2);
    await watchDue(k2);
    // spawn asíncrono: el proxy del almacenamiento vive en este proceso y tiene que seguir atendiendo al hijo.
    const { spawn } = await import("node:child_process");
    const child = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const cp = spawn("npx", ["tsx", "scripts/verifyProfilePhotoCleanup229.ts", "--job-once", JSON.stringify({ mode: "on", testOverrides: { storageTimeoutMs: 3000 } })],
        { env: { ...process.env, DATABASE_URL: u.toString() } });
      let out = "", err = ""; cp.stdout.on("data", (d) => { out += d; }); cp.stderr.on("data", (d) => { err += d; });
      const t = setTimeout(() => cp.kill(), 120_000);
      cp.on("close", (code) => { clearTimeout(t); resolve({ status: code, stdout: out, stderr: err }); });
    });
    const line = (child.stdout ?? "").split("\n").find((l) => l.startsWith("JOBONCE"));
    let childRes: Json = {}; try { childRes = JSON.parse((line ?? "JOBONCE {}").slice(8)); } catch { childRes = { raw: line }; }
    T("U2b", "Reaparece después de varias pasadas (dos vigilancias ausentes) y lo detecta una pasada en un PROCESO NUEVO (reinicio): el estado de la vigilancia está en la base",
      rechecksBefore === 2 && (childRes.reopened ?? 0) >= 1 && !(await head(k2)) && (await row(k2))?.done_at != null,
      { rechecksBefore, child: { status: child.status, reopened: childRes.reopened, deleted: childRes.deletedVerified, outcome: childRes.outcome, identity: childRes.identity, errors: childRes.errorCodes, stderr: (child.stderr ?? "").slice(-300) }, gone: !(await head(k2)) });
    // U2c: el backend abandona por un PUT que el almacenamiento completa después (503 al backend, escrito más tarde).
    const n500 = errors500.length;
    s3f.latePut = true;
    const up = await call("POST", "/me/profile-photo", tAna, await png(610, 610, 73), "image/png");
    s3f.latePut = false;
    expected500.push(...errors500.slice(n500));
    const [k3] = await releaseLatePuts();
    const r3a = k3 ? await row(k3) : null;
    await runJob(); const stillAfterPass = k3 ? await head(k3) : false;
    if (k3) await watchDue(k3);
    const j3 = await runJob();
    T("U2c", "El backend recibe error en el PUT, abandona la subida (borra, verifica y cierra) y el almacenamiento completa el PUT después: la vigilancia lo encuentra y lo borra",
      up.status >= 500 && !!k3 && r3a?.reason === "UPLOAD_ABANDONED" && r3a?.done_at != null && stillAfterPass && !(await head(k3)) && j3.reopened >= 1,
      { userStatus: up.status, key: !!k3, closedBeforeRelease: r3a?.done_at != null, presentAfterFirstPass: stillAfterPass, reopened: j3.reopened, gone: k3 ? !(await head(k3)) : null });
    // U2d: reaparece cuando la vigilancia ya terminó (pasadas las 24 h) y la ficha ya no existe: lo encuentra el barrido.
    const k4 = fakeKey(randomUUID());
    if (isR4) await q(`INSERT INTO profile_photo_storage_deletions (object_key, worker_id, reason, done_at, rechecks, recheck_at) VALUES ($1, $2, 'UPLOAD_ABANDONED', now() - interval '3 days', 4, NULL)`, [k4, k4.split("/")[1]]);
    else await q(`INSERT INTO profile_photo_storage_deletions (object_key, worker_id, reason, done_at) VALUES ($1, $2, 'UPLOAD_ABANDONED', now() - interval '3 days')`, [k4, k4.split("/")[1]]);
    await putObj(k4);
    const sw = await runJob({ sweep: true, testOverrides: { orphanMinAgeMs: 0 } });
    const j4 = await cleanJob();
    T("U2d", "Fuera de la ventana de vigilancia y con la ficha ya borrada: el barrido semanal reconoce la clave retirada, reabre la fila y se borra (ninguna clave retirada queda huérfana para siempre)",
      !(await head(k4)) && (await row(k4))?.reappeared >= 1 && (await row(k4))?.done_at != null, { sweepReopened: sw.reopened, deleted: j4.deletedVerified, gone: !(await head(k4)) });
  } else {
    for (const id of ["U2a", "U2b", "U2c", "U2d"]) T(id, "PUT tardío y claves retiradas (en r2 no hay reservas)", false, "", false);
  }

  // --- Seguridad general (regresión de la segunda ronda) ---------------------------------------------------------------
  {
    await call("POST", "/me/profile-photo", tBea, await png(600, 600, 66), "image/png");
    const kb = (await ref(bea.worker))!;
    s3f.deleteFail = true; const del = await call("DELETE", "/me/profile-photo", tBea); s3f.deleteFail = false;
    const st = (await call("GET", "/me/profile-photo/status", tBea)).body;
    const stillBefore = await head(kb);
    const j = await cleanJob();
    const foreign = ["profile-photos/notas.txt", `wallet/${randomUUID()}/doc.pdf`];
    for (const k of foreign) await s3.send(new PutObjectCommand({ Bucket: bucket, Key: k, Body: Buffer.from("ficticio") }));
    const js = await runJob({ sweep: true, testOverrides: { orphanMinAgeMs: 0 } });
    const foreignOk = (await Promise.all(foreign.map((k) => head(k)))).every(Boolean);
    let guard = "OK"; try { await rt.query("BEGIN"); await rt.query(`SELECT set_config('app.current_user_id', $1, true)`, [ana.id]); await rt.query(`SELECT * FROM app_profile_photo_cleanup_counts()`); } catch (e) { guard = (e as { code?: string }).code ?? "ERR"; } finally { await rt.query("ROLLBACK"); }
    let direct = "OK"; try { await rt.query(`SELECT count(*) FROM profile_photo_storage_deletions`); } catch (e) { direct = (e as { code?: string }).code ?? "ERR"; }
    const leak = logged.some((l) => l.includes("profile-photos/") && !l.includes("notas.txt"));
    T("T7", "Regresión: eliminar con el almacenamiento caído da 204 y «sin foto»; al recuperarse la tarea borra el archivo; no toca otros formatos ni la Cartera; rechaza contexto de usuario; app_runtime no lee la cola; ningún registro lleva una clave; la foto vigente de Ana sigue",
      del.status === 204 && st.hasPhoto === false && stillBefore && !(await head(kb)) && foreignOk && js.sweepEnqueued === 0 && guard === "42501" && direct === "42501" && !leak && (await mine(tAna)).status === 200,
      { del: del.status, st: st.hasPhoto, deleted: j.deletedVerified, foreignOk, guard, direct, leak });
  }

  // --- CUARTA ENTREGA · la reversión exige escrituras y tarea detenidas; la limpieza está apagada por defecto -------------
  {
    const rb = readdirSync(join(process.cwd(), "ops")).find((f) => /^\d{3}_profile_photo_storage_cleanup\.rollback\.sql$/.test(f))!;
    const mig = readdirSync(join(process.cwd(), "migrations")).find((f) => /^\d{3}_profile_photo_storage_cleanup\.sql$/.test(f))!;
    const rbSql = readFileSync(join(process.cwd(), "ops", rb), "utf8");
    const exists = async () => (await q<{ ok: boolean }>(`SELECT to_regclass('public.profile_photo_storage_deletions') IS NOT NULL ok`)).rows[0].ok;
    const tryRollback = async () => { try { await db.query(rbSql); return "RAN"; } catch (e) { await db.query("ROLLBACK").catch(() => undefined); return (e as Error).message; } };
    const pending0 = (await q<{ n: number }>(`SELECT count(*)::int n FROM profile_photo_storage_deletions`)).rows[0].n;
    const a = await tryRollback(); // tarea y escrituras activas: sin pausa, interruptor encendido
    const aIntact = await exists();
    const pendingA = aIntact ? (await q<{ n: number }>(`SELECT count(*)::int n FROM profile_photo_storage_deletions`)).rows[0].n : -1;
    if (!aIntact) await reapplyOfficial();
    let b = "N/A", c = "N/A", d = "N/A", blocked: Json = {};
    if (isR4) {
      await q(`SELECT ops_profile_photo_cleanup_pause('prueba U3')`);
      const n500p = errors500.length;
      const upP = await call("POST", "/me/profile-photo", tBea, await png(600, 600, 80), "image/png");
      const delP = await call("DELETE", "/me/profile-photo", tAna);
      expected500.push(...errors500.slice(n500p)); // 503 esperados: la base está en pausa
      const jobP = await runJob();
      blocked = { upload: upP.status, uploadCode: upP.body.error, del: delP.status, delCode: delP.body.error, job: jobP.outcome, anaStill: (await mine(tAna)).status };
      await setSwitch("CAREGIVER_PROFILE_PHOTO", false);
      const lock = new pg.Client({ connectionString: adminUrl }); await lock.connect(); await lock.query(`SELECT pg_advisory_lock(219229)`);
      b = await tryRollback(); await lock.end();
      const kOpen = await reserveAs(zoe.id).catch((e) => (e as Error).message);
      void kOpen;
      // con la pausa la base no deja reservar: se crea una reserva sin vencer a mano para probar esa comprobación
      await q(`INSERT INTO profile_photo_upload_intents (object_key, worker_id, expires_at) VALUES ($1, $2, clock_timestamp() + interval '10 minutes')`, [fakeKey(zoe.worker), zoe.worker]);
      c = await tryRollback();
      await q(`UPDATE profile_photo_upload_intents SET expires_at = clock_timestamp() - interval '1 second'`);
      d = await tryRollback(); // todo detenido: no se ejecuta aquí para no romper la prueba siguiente; ver T5f
      const regAfterD = await registered229();
      if (d === "RAN") await reapplyOfficial();
      blocked.unregisteredByRollback = regAfterD === 0; blocked.reRegistered = (await registered229()) === 1;
      await setSwitch("CAREGIVER_PROFILE_PHOTO", true);
      await q(`SELECT ops_profile_photo_cleanup_resume()`).catch(() => undefined);
      await cleanJob();
    }
    T("U3a", "La reversión se niega (y no cambia nada) mientras la tarea y las escrituras siguen activas: sin pausa y con el interruptor encendido",
      /ROLLBACK_REFUSED/.test(a) && aIntact && pendingA === pending0, { result: a.slice(0, 300), intact: aIntact, rowsBefore: pending0, rowsAfter: pendingA });
    T("U3b", "En pausa, la base rechaza subir y eliminar fotos (503 PROFILE_PHOTO_MAINTENANCE) y la tarea no toca nada (PAUSED)",
      blocked.upload === 503 && blocked.del === 503 && blocked.job === "PAUSED" && blocked.anaStill === 200, blocked, isR4 || PATCH === "r3");
    T("U3c", "Se niega también con la pausa puesta si una pasada tiene el candado de la tarea, o si queda una reserva sin vencer; con todo detenido, se ejecuta",
      /ROLLBACK_REFUSED.*pasada/.test(b) && /ROLLBACK_REFUSED.*reserva/.test(c) && d === "RAN" && blocked.unregisteredByRollback === true && blocked.reRegistered === true,
      { lock: b.slice(0, 120), intent: c.slice(0, 120), stopped: d, unregistered: blocked.unregisteredByRollback, reRegistered: blocked.reRegistered }, isR4 || PATCH === "r3");
    const runs0 = (await q<{ n: number }>(`SELECT count(*)::int n FROM profile_photo_cleanup_runs`)).rows[0]?.n ?? 0;
    const stop = (jobMod as unknown as { startProfilePhotoCleanupWorker: () => () => void }).startProfilePhotoCleanupWorker();
    await sleep(1500); stop();
    const runs1 = (await q<{ n: number }>(`SELECT count(*)::int n FROM profile_photo_cleanup_runs`)).rows[0]?.n ?? 0;
    T("U4", "La limpieza está apagada por defecto: sin PROFILE_PHOTO_CLEANUP_JOB el valor es off y arrancar el worker no ejecuta ninguna pasada",
      envMod.env.PROFILE_PHOTO_CLEANUP_JOB === "off" && process.env.PROFILE_PHOTO_CLEANUP_JOB === undefined && runs1 === runs0, { value: envMod.env.PROFILE_PHOTO_CLEANUP_JOB, runs0, runs1 }, r3only);
  }

  // --- Cuarta entrega · sin identidad vinculada no se sube nada ----------------------------------------------------------
  {
    let u5: Json = {};
    if (isR4) {
      const saved = (await q<Json>(`SELECT * FROM profile_photo_storage_identity`)).rows;
      await q(`DELETE FROM profile_photo_storage_identity`);
      (storageIdentityMod as unknown as { resetProfilePhotoIdentityCacheForTests: () => void }).resetProfilePhotoIdentityCacheForTests();
      const objs0 = (await objects()).length;
      const int0 = (await q<{ n: number }>(`SELECT count(*)::int n FROM profile_photo_upload_intents`)).rows[0].n;
      const n500u = errors500.length;
      const up = await call("POST", "/me/profile-photo", tBea, await png(600, 600, 80), "image/png");
      expected500.push(...errors500.slice(n500u)); // 503 esperado: sin identidad
      const objs1 = (await objects()).length;
      const int1 = (await q<{ n: number }>(`SELECT count(*)::int n FROM profile_photo_upload_intents`)).rows[0].n;
      const bound = (await q<{ n: number }>(`SELECT count(*)::int n FROM profile_photo_storage_identity`)).rows[0].n;
      for (const r of saved) await q(`INSERT INTO profile_photo_storage_identity (marker, environment, bucket_fingerprint, bound_by, bound_at) VALUES ($1, $2, $3, $4, $5)`, [r.marker, r.environment, r.bucket_fingerprint, r.bound_by, r.bound_at]);
      (storageIdentityMod as unknown as { resetProfilePhotoIdentityCacheForTests: () => void }).resetProfilePhotoIdentityCacheForTests();
      u5 = { status: up.status, code: up.body.error, objectsBefore: objs0, objectsAfter: objs1, intentsBefore: int0, intentsAfter: int1, boundAfter: bound };
    }
    T("U5", "Sin identidad vinculada y con fotos ya en el bucket (no es un despliegue nuevo), la subida se rechaza (503 PROFILE_PHOTO_STORAGE_UNBOUND) sin escribir nada ni vincular sola; un despliegue nuevo lo vincula la primera subida (verificador de la 219)",
      u5.status === 503 && u5.code === "PROFILE_PHOTO_STORAGE_UNBOUND" && u5.objectsBefore === u5.objectsAfter && u5.intentsBefore === u5.intentsAfter && u5.boundAfter === 0, u5, isR4 || PATCH === "r3");
  }

  // --- Punto 5 · reversión de la migración sin perder obligaciones ------------------------------------------------------
  {
    const mig = readdirSync(join(process.cwd(), "migrations")).find((f) => /^\d{3}_profile_photo_storage_cleanup\.sql$/.test(f))!;
    const rb = readdirSync(join(process.cwd(), "ops")).find((f) => /^\d{3}_profile_photo_storage_cleanup\.rollback\.sql$/.test(f))!;
    const kq = await enqueueFake(zoe.worker);
    // Corrección R5: también una clave ya borrada y cerrada pero aún EN VIGILANCIA (un PUT tardío la hace reaparecer).
    const kw = fakeKey(zoe.worker);
    await q(`INSERT INTO profile_photo_storage_deletions (object_key, worker_id, reason, done_at, recheck_at) VALUES ($1, $2, 'UPLOAD_ABANDONED', now(), now() + interval '5 minutes')`, [kw, zoe.worker]);
    await putObj(kw);
    const idBefore = (await q<Json>(`SELECT marker::text, environment, bucket_fingerprint, bound_by FROM profile_photo_storage_identity`)).rows[0] ?? null;
    let ki: string | null = null;
    if (r3only) {
      const c = new pg.Client({ connectionString: u.toString() }); await c.connect();
      await c.query("BEGIN"); await c.query(`SELECT set_config('app.current_user_id', $1, true)`, [ana.id]);
      ki = (await c.query<{ k: string }>(`SELECT app_profile_photo_upload_reserve() k`)).rows[0].k; await c.query("COMMIT"); await c.end();
      await putObj(ki);
    }
    // Cuarta entrega: la reversión exige pausa, interruptor apagado y reservas vencidas (en r3 estas llamadas no existen).
    await q(`SELECT ops_profile_photo_cleanup_pause('prueba T5f')`).catch(() => undefined);
    await setSwitch("CAREGIVER_PROFILE_PHOTO", false);
    if (ki) await q(`UPDATE profile_photo_upload_intents SET expires_at = clock_timestamp() - interval '1 second' WHERE object_key = $1`, [ki]);
    try { await db.query(readFileSync(join(process.cwd(), "ops", rb), "utf8")); } catch (e) {
      await db.query("ROLLBACK").catch(() => undefined);
      const act = (await q<Json>(`SELECT pid, state, application_name, left(query, 120) q FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND state <> 'idle' AND query ILIKE '%app_profile_photo_%'`)).rows;
      process.stdout.write(`DEBUG T5f ${(e as Error).message} ${JSON.stringify(act)}\n`); throw e;
    }
    const regAfterRollback = await registered229();
    const gone = !(await q<{ ok: boolean }>(`SELECT to_regclass('public.profile_photo_storage_deletions') IS NOT NULL ok`)).rows[0].ok;
    const preservedKeys = r3only ? new Set((await q<{ k: string }>(`SELECT object_key k FROM ops_profile_photo_cleanup_preserved`)).rows.map((r) => r.k)) : new Set<string>();
    const preserved = preservedKeys.size;
    const idPreserved = (await q<Json>(`SELECT marker::text, environment, bucket_fingerprint, bound_by FROM ops_profile_photo_identity_preserved`)).rows[0] ?? null;
    await setSwitch("CAREGIVER_PROFILE_PHOTO", true);
    await reapplyOfficial(); // el mecanismo oficial, como el preDeploy
    const regAfterReapply = await registered229();
    const restoredKeys = { kq: !!(await row(kq)), ki: ki ? !!(await row(ki)) : true, kw: (await row(kw))?.done_at === null };
    const restored = restoredKeys.kq && restoredKeys.ki && restoredKeys.kw;
    const idAfter = (await q<Json>(`SELECT marker::text, environment, bucket_fingerprint, bound_by FROM profile_photo_storage_identity`)).rows[0] ?? null;
    const leftoverPreserved = (await q<{ n: number }>(`SELECT (SELECT count(*) FROM ops_profile_photo_cleanup_preserved) + (SELECT count(*) FROM ops_profile_photo_identity_preserved) AS n`)).rows[0].n;
    const pausedAfter = (await q<{ p: boolean }>(`SELECT paused p FROM profile_photo_cleanup_control`)).rows[0]?.p;
    const j = await cleanJob();
    T("T5f", "Revertir la 229 con obligaciones pendientes (borrado en cola, subida a medias y clave cerrada aún en vigilancia): la reversión la DESREGISTRA en su misma transacción; el mecanismo OFICIAL de migraciones la vuelve a aplicar y restaura TODAS las obligaciones y la identidad; la tarea las borra; no queda ningún huérfano",
      (!r3only || (preserved >= 3 && preservedKeys.has(kq) && preservedKeys.has(kw) && (!ki || preservedKeys.has(ki))))
        && gone && regAfterRollback === 0 && regAfterReapply === 1 && restored && Number(leftoverPreserved) === 0 && pausedAfter === false
        && JSON.stringify(idPreserved) === JSON.stringify(idBefore) && JSON.stringify(idAfter) === JSON.stringify(idBefore)
        && !(await head(kq)) && (ki ? !(await head(ki)) : true) && !(await head(kw)) && (await orphans()).length === 0 && (PATCH === "r2" || j.identity === "OK"),
      { preserved, gone, regAfterRollback, regAfterReapply, restoredKeys, identityKept: JSON.stringify(idAfter) === JSON.stringify(idBefore), leftoverPreserved, pausedAfter,
        identity: j.identity, deleted: j.deletedVerified, orphans: (await orphans()).length });
  }

  // --- Dependencia de la 219 -------------------------------------------------------------------------------------------
  {
    const dep = `etnara_lab229dep_${randomBytes(3).toString("hex")}`;
    await srv.query(`CREATE DATABASE ${dep}`);
    const dUrl = new URL(serverUrl!); dUrl.pathname = `/${dep}`;
    const tmp = mkdtempSync(join(tmpdir(), "mig229-"));
    const mig = readdirSync(join(process.cwd(), "migrations")).find((f) => /^\d{3}_profile_photo_storage_cleanup\.sql$/.test(f))!;
    for (const f of readdirSync(join(process.cwd(), "migrations"))) if (f.endsWith(".sql") && !f.startsWith("219_") && f !== mig) copyFileSync(join(process.cwd(), "migrations", f), join(tmp, f));
    const dc = new pg.Client({ connectionString: dUrl.toString() }); await dc.connect();
    { const log = console.log; console.log = () => undefined; try { await applyPendingMigrations(dc, tmp); } finally { console.log = log; } }
    let inTx = "OK"; try { await dc.query("BEGIN"); await dc.query(readFileSync(join(process.cwd(), "migrations", mig), "utf8")); await dc.query("COMMIT"); } catch (e) { inTx = (e as Error).message; await dc.query("ROLLBACK"); }
    const left1 = (await dc.query<{ n: number }>(`SELECT count(*)::int n FROM pg_class WHERE relname LIKE 'profile_photo_%' OR relname LIKE 'ops_profile_photo_%'`)).rows[0].n;
    const { spawnSync } = await import("node:child_process");
    const ps = spawnSync("psql", [dUrl.toString(), "-q", "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "migrations", mig)], { encoding: "utf8" });
    const left2 = (await dc.query<{ n: number }>(`SELECT count(*)::int n FROM pg_class WHERE relname LIKE 'profile_photo_%' OR relname LIKE 'ops_profile_photo_%'`)).rows[0].n;
    await dc.end(); await srv.query(`DROP DATABASE ${dep} WITH (FORCE)`);
    T("T8", "Sin la 219: la migración se detiene con un mensaje claro y no deja nada a medias, ni dentro de una transacción ni con psql instrucción a instrucción (-v ON_ERROR_STOP=1, como indica el repositorio)",
      /REQUIRES_219/.test(inTx) && left1 === 0 && left2 === 0 && /REQUIRES_219/.test(ps.stderr ?? ""), { inTx: inTx.slice(0, 90), left1, left2, psqlErr: (ps.stderr ?? "").split("\n").find((l) => l.includes("ERROR"))?.slice(0, 120) });
  }

  // =====================================================================================================================
  // QUINTA ENTREGA · identidad efectiva del bucket antes de CADA subida (también con la base ya vinculada)
  // =====================================================================================================================
  {
    const applies5 = PATCH === "r4" || PATCH === "r5"; // LAB_PATCH=r4 ejecuta lo mismo contra el parche anterior
    const markerKey = "_etnara/profile-photo-storage-identity.json";
    const resetCache = () => (storageIdentityMod as unknown as { resetProfilePhotoIdentityCacheForTests?: () => void }).resetProfilePhotoIdentityCacheForTests?.();
    const delRaw = (k: string, b = bucket) => s3.send(new DeleteObjectCommand({ Bucket: b, Key: k })).catch(() => undefined);
    const putRaw = (k: string, body: string | Buffer, b = bucket) => s3.send(new PutObjectCommand({ Bucket: b, Key: k, Body: body }));
    const intentsOf = async (w: string) => (await q<{ n: number }>(`SELECT count(*)::int n FROM profile_photo_upload_intents WHERE worker_id = $1`, [w])).rows[0].n;
    const otherPhotos = async (w: string) => ((await s3.send(new ListObjectsV2Command({ Bucket: otherBucket, Prefix: `profile-photos/${w}/` }))).Contents ?? []).length;
    const up5 = async (t: string, r = 70) => { const n = errors500.length; const x = await call("POST", "/me/profile-photo", t, await png(640, 640, r), "image/png"); expected500.push(...errors500.slice(n)); return x; };
    const dbMarker = async () => (await q<{ marker: string; bound_by: string }>(`SELECT marker::text, bound_by FROM profile_photo_storage_identity`)).rows;
    const bucketMarker = async (b = bucket) => { const x = await getBytes(markerKey, b); if (!x) return null; try { return String(JSON.parse(x.toString("utf8")).marker); } catch { return "INVALID"; } };
    const consistent = async () => { const d = await dbMarker(); const m = await bucketMarker(); return { rows: d.length, boundBy: d[0]?.bound_by ?? null, same: d.length === 1 && m === d[0].marker, bucketMarker: m === null ? "AUSENTE" : m === d[0]?.marker ? "IGUAL" : "DISTINTO" }; };
    const fresh = async (k: string) => { const c = await caregiver(k, `Persona Ficticia ${k}`); return { ...c, t: await login(c.email) }; };
    const foreign = JSON.stringify({ marker: randomUUID(), environment: "otro-entorno-ficticio" });

    // --- U6 · base ya vinculada y almacenamiento desviado ------------------------------------------------------------
    const x1 = await fresh("x1"), x2 = await fresh("x2");
    await delRaw(markerKey, otherBucket); resetCache();
    const p0 = s3f.putsToOther;
    s3f.redirect = true; const a = await up5(x1.t); s3f.redirect = false;
    const aState = { status: a.status, code: a.body.error, putsToOther: s3f.putsToOther - p0, registered: !!(await ref(x1.worker)), intents: await intentsOf(x1.worker), inOther: await otherPhotos(x1.worker) };
    T("U6a", "Base ya vinculada y almacenamiento desviado a otro bucket SIN marcador: la comprobación previa a la subida lo detecta; no sale ningún PUT al otro bucket, no queda foto registrada ni reserva, y la persona recibe 503 PROFILE_PHOTO_STORAGE_IDENTITY",
      aState.status === 503 && aState.code === "PROFILE_PHOTO_STORAGE_IDENTITY" && aState.putsToOther === 0 && !aState.registered && aState.intents === 0 && aState.inOther === 0, aState, applies5);
    await putRaw(markerKey, foreign, otherBucket); resetCache();
    const p1 = s3f.putsToOther;
    s3f.redirect = true; const b = await up5(x1.t); s3f.redirect = false;
    const bState = { status: b.status, code: b.body.error, putsToOther: s3f.putsToOther - p1, registered: !!(await ref(x1.worker)), intents: await intentsOf(x1.worker), inOther: await otherPhotos(x1.worker), foreignMarkerIntact: (await getBytes(markerKey, otherBucket))?.toString("utf8") === foreign };
    T("U6b", "Base ya vinculada y almacenamiento desviado a otro bucket con un marcador AJENO: no sale ningún PUT, el marcador ajeno queda intacto, sin foto ni reserva, 503",
      bState.status === 503 && bState.code === "PROFILE_PHOTO_STORAGE_IDENTITY" && bState.putsToOther === 0 && !bState.registered && bState.intents === 0 && bState.foreignMarkerIntact, bState, applies5);
    await delRaw(markerKey, otherBucket); resetCache();
    const pp0 = s3f.markerPuts;
    s3f.denyAll = true; const c = await up5(x1.t); s3f.denyAll = false;
    const cState = { status: c.status, code: c.body.error, registered: !!(await ref(x1.worker)), intents: await intentsOf(x1.worker), objects: (await objects(`profile-photos/${x1.worker}/`)).length, markerWrites: s3f.markerPuts - pp0 };
    T("U6c", "Base ya vinculada y el almacenamiento responde 403 (sin permiso): no se sube nada, sin foto ni reserva, 503",
      cState.status === 503 && cState.code === "PROFILE_PHOTO_STORAGE_IDENTITY" && !cState.registered && cState.intents === 0 && cState.objects === 0, cState, applies5);
    resetCache();
    const p2 = s3f.putsToOther;
    const d1 = await up5(x2.t, 71); const k1 = await ref(x2.worker);
    s3f.redirect = true; const d2 = await up5(x2.t, 72); s3f.redirect = false; const kMid = await ref(x2.worker);
    resetCache(); const d3 = await up5(x2.t, 73); const k3 = await ref(x2.worker);
    const dState = { first: d1.status, during: d2.status, duringCode: d2.body.error, after: d3.status, putsToOther: s3f.putsToOther - p2, keptPhotoDuring: !!k1 && kMid === k1, newPhotoAfter: !!k3 && k3 !== k1, intents: await intentsOf(x2.worker), inOther: await otherPhotos(x2.worker) };
    T("U6d", "El desvío ocurre ENTRE dos subidas de la misma persona: la primera sube, la segunda (desviada) se rechaza sin PUT y conserva la foto anterior, y al corregirse la siguiente sube; 0 PUT al otro bucket en total",
      dState.first === 200 && dState.during === 503 && dState.duringCode === "PROFILE_PHOTO_STORAGE_IDENTITY" && dState.after === 200 && dState.putsToOther === 0 && dState.keptPhotoDuring && dState.newPhotoAfter && dState.intents === 0 && dState.inOther === 0, dState, applies5);
    await cleanJob();

    // --- U7 · despliegue nuevo: vinculaciones simultáneas y fallos al crear el marcador ----------------------------------
    const pristine = async () => {
      await q(`TRUNCATE caregiver_profile_photos CASCADE`);
      await q(`DELETE FROM profile_photo_storage_deletions`); await q(`DELETE FROM profile_photo_upload_intents`); await q(`DELETE FROM profile_photo_storage_identity`);
      for (const k of [...await objects("profile-photos/"), ...await objects("_etnara/")]) await delRaw(k);
      for (const k of [...((await s3.send(new ListObjectsV2Command({ Bucket: otherBucket }))).Contents ?? []).map((o) => o.Key!)]) await delRaw(k, otherBucket);
      s3f.markerPut = "ok"; s3f.markerPutsHeld = 0; resetCache();
    };
    const { spawn } = await import("node:child_process");
    const childUpload = (userId: string, r: number) => {
      // detached: grupo de procesos propio, para poder matar de golpe npx y el proceso de Node que lanza (caída real).
      const cp = spawn("npx", ["tsx", "scripts/verifyProfilePhotoCleanup229.ts", "--upload-once", JSON.stringify({ userId, r })], { env: { ...process.env, DATABASE_URL: u.toString() }, detached: true });
      const done = new Promise<{ code: number | null; res: Json | null }>((resolve) => {
        let out = ""; cp.stdout.on("data", (d) => { out += d; }); cp.stderr.on("data", () => undefined);
        const t = setTimeout(() => cp.kill("SIGKILL"), 120_000);
        cp.on("close", (code) => { clearTimeout(t); const line = out.split("\n").find((l) => l.startsWith("UPLOADONCE ")); resolve({ code, res: line ? JSON.parse(line.slice(11)) : null }); });
      });
      return { cp, done };
    };
    const noOrphans = async () => (await orphans()).length === 0;

    await pristine();
    const cc = [await fresh("c1"), await fresh("c2"), await fresh("c3")];
    const mp0 = s3f.markerPuts;
    const kids = cc.map((x, i) => childUpload(x.id, 100 + i));
    const outs = await Promise.all(kids.map((k) => k.done));
    const e1 = { results: outs.map((o) => o.res), ...(await consistent()), markerWrites: s3f.markerPuts - mp0, registered: (await Promise.all(cc.map((x) => ref(x.worker)))).filter(Boolean).length, orphansNone: await noOrphans() };
    T("U7a", "Despliegue nuevo, tres primeras subidas a la vez desde TRES PROCESOS: una sola vinculación, un solo marcador válido (el de la base, también en el bucket), todas suben y no queda ningún archivo sin registrar",
      e1.rows === 1 && e1.same && e1.results.every((r) => r?.ok === true) && e1.registered === 3 && e1.orphansNone, e1, applies5);

    await pristine();
    const c4 = await fresh("c4"), c5 = await fresh("c5");
    s3f.markerPut = "fail"; const f1 = await up5(c4.t, 81); const f1State = { status: f1.status, code: f1.body.error, ...(await consistent()), objects: (await objects("profile-photos/")).length, intents: await intentsOf(c4.worker) };
    s3f.markerPut = "ok"; resetCache(); const f2 = await up5(c5.t, 82);
    const f = { failed: f1State, retry: f2.status, after: await consistent(), orphansNone: await noOrphans() };
    T("U7b", "Fallo al crear el marcador ANTES de escribirlo (la base ya quedó vinculada): esa subida se rechaza sin PUT de la foto; un reintento posterior completa el MISMO marcador de la base y sube; un solo marcador válido",
      f1State.status === 503 && f1State.objects === 0 && f1State.intents === 0 && f2.status === 200 && f.after.rows === 1 && f.after.same && f.orphansNone, f, applies5);

    await pristine();
    const c6 = await fresh("c6"), c7 = await fresh("c7");
    s3f.markerPut = "lose"; const g1 = await up5(c6.t, 83); s3f.markerPut = "ok"; resetCache();
    const g1State = { status: g1.status, code: g1.body.error, ...(await consistent()) };
    const g2 = await up5(c7.t, 84);
    const g = { first: g1State, retry: g2.status, after: await consistent(), orphansNone: await noOrphans() };
    T("U7c", "El marcador SE ESCRIBE pero se pierde la respuesta: la comprobación lee el marcador del bucket, coincide con la base y la subida sigue (o, si se rechaza, sin PUT); el reintento sube; un solo marcador válido",
      (g1.status === 200 || (g1.status === 503 && !(await ref(c6.worker)))) && g2.status === 200 && g.after.rows === 1 && g.after.same && g.orphansNone, g, applies5);

    await pristine();
    const c8 = await fresh("c8"), c9 = await fresh("c9");
    s3f.markerPut = "hold";
    const kid = childUpload(c8.id, 85);
    for (let i = 0; i < 240 && s3f.markerPutsHeld === 0; i++) await sleep(250);
    const held = s3f.markerPutsHeld;
    try { process.kill(-(kid.cp.pid as number), "SIGKILL"); } catch { kid.cp.kill("SIGKILL"); }
    const kidOut = await kid.done; s3f.markerPut = "ok";
    const hMid = await consistent();
    resetCache(); const h2 = await up5(c9.t, 86);
    const h = { heldMarkerPut: held, childResult: kidOut.res, betweenState: hMid, childPhoto: !!(await ref(c8.worker)), childIntents: await intentsOf(c8.worker), retry: h2.status, after: await consistent(), orphansNone: await noOrphans() };
    T("U7d", "El proceso CAE entre la base y el bucket (vinculado en la base, marcador sin escribir): no queda foto ni reserva de esa subida; la siguiente subida, en otro proceso, completa el marcador de la base y sube",
      held > 0 && kidOut.res === null && hMid.rows === 1 && hMid.bucketMarker === "AUSENTE" && !h.childPhoto && h.childIntents === 0 && h2.status === 200 && h.after.rows === 1 && h.after.same && h.orphansNone, h, applies5);

    await pristine();
    const c10 = await fresh("c10");
    s3f.markerPut = "fail"; const i0 = await up5(c10.t, 87); s3f.markerPut = "ok"; // base vinculada, marcador sin escribir
    await putRaw(markerKey, foreign, otherBucket); resetCache();
    const pa = s3f.putsToOther;
    s3f.redirect = true; const i1 = await up5(c10.t, 88); s3f.redirect = false;
    const i1State = { status: i1.status, code: i1.body.error, putsToOther: s3f.putsToOther - pa, foreignMarkerIntact: (await getBytes(markerKey, otherBucket))?.toString("utf8") === foreign };
    await delRaw(markerKey, otherBucket); await putRaw(`profile-photos/${randomUUID()}/${randomUUID()}.jpg`, await png(512, 512, 5), otherBucket); resetCache();
    const pb = s3f.putsToOther;
    s3f.redirect = true; const i2 = await up5(c10.t, 89); s3f.redirect = false;
    const i2State = { status: i2.status, code: i2.body.error, putsToOther: s3f.putsToOther - pb, otherHasMarker: (await bucketMarker(otherBucket)) !== null };
    resetCache(); const i3 = await up5(c10.t, 90);
    const iRes = { firstStatus: i0.status, foreignMarker: i1State, foreignPhotos: i2State, retry: i3.status, after: await consistent(), registered: !!(await ref(c10.worker)) };
    T("U7e", "Un reintento NO adopta un bucket ajeno: con la base vinculada y el marcador pendiente, si el almacenamiento apunta a otro bucket con marcador ajeno o con fotos, no se escribe ningún marcador ni foto allí (0 PUT); de vuelta al propio, se completa y sube",
      i0.status === 503 && i1State.status === 503 && i1State.putsToOther === 0 && i1State.foreignMarkerIntact && i2State.status === 503 && i2State.putsToOther === 0 && !i2State.otherHasMarker
      && i3.status === 200 && iRes.after.rows === 1 && iRes.after.same && iRes.registered, iRes, applies5);
    await pristine();
  }

  const unexpected500 = errors500.filter((e) => !expected500.includes(e));
  T("Z1", "Ningún 500 inesperado (los únicos 500 son los de las pruebas que cortan la conexión a la base a propósito)", unexpected500.length === 0, { unexpected500: unexpected500.slice(0, 5), expected: expected500.length });
  const pgVersion = (await q<{ v: string }>(`SELECT current_setting('server_version') v`)).rows[0].v;
  server.close(); await pool.end().catch(() => undefined); await rt.end(); await db.end(); s3proxy.close(); pgproxy.close();
  await srv.query(`DROP DATABASE ${own} WITH (FORCE)`); await srv.end();
  s3.destroy(); await stopChildProcess(moto);
  process.stdout.write(`Parche: ${PATCH} · PostgreSQL ${pgVersion}\n`);
  for (const r of tres) process.stdout.write(`${r.status} ${r.id}. ${r.title}${r.status === "PASS" ? "" : ` — ${r.detail}`}\n`);
  const counted = tres.filter((r) => r.status !== "N/A");
  process.stdout.write(`${counted.filter((r) => r.status === "PASS").length}/${counted.length} PASS (${tres.length - counted.length} N/A)\n`);
  if (process.env.LAB_EVIDENCE) (await import("node:fs")).writeFileSync(process.env.LAB_EVIDENCE, JSON.stringify({ patch: PATCH, pg: pgVersion, results: tres }, null, 2));
  process.exit(counted.some((r) => r.status === "FAIL") ? 1 : 0);
}
if (!process.argv.includes("--job-once") && !process.argv.includes("--upload-once")) main().catch(async (e) => {
  process.stdout.write(`ERROR ${(e as Error).stack}\n`);
  if (motoChild) await stopChildProcess(motoChild).catch(() => undefined);
  process.exit(1);
});
