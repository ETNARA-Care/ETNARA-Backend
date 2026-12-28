/**
 * 219 · Foto de perfil profesional (Care y Network). 17-dic-2026. Datos FICTICIOS, base PROPIA desechable y S3 local (moto).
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
  // Corrección R5 (CAMBIO A UNA PRUEBA EXISTENTE): con la 229, subir una foto exige conocer el entorno (ETNARA_ENVIRONMENT o
  // RAILWAY_ENVIRONMENT_ID; sin ninguno, 503 y no se borra nada). Railway fija la segunda; la CI no tiene ninguna.
  process.env.ETNARA_ENVIRONMENT ??= "lab-verify-219";
  Object.assign(process.env, { STORAGE_ENDPOINT: endpoint, STORAGE_REGION: "us-east-1", STORAGE_BUCKET: bucket,
    STORAGE_ACCESS_KEY_ID: "test", STORAGE_SECRET_ACCESS_KEY: "test", STORAGE_FORCE_PATH_STYLE: "true" });
  const objects = async (prefix = "profile-photos/") => ((await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix }))).Contents ?? []).map((o) => o.Key!);

  const own = `etnara_p219_${randomBytes(4).toString("hex")}`;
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
  process.env.DATABASE_URL = u.toString();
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

  // --- F0 · interruptor apagado: nada responde y Network funciona igual que antes ---------------------------------------
  const sw = (await q<{ enabled: boolean }>(`SELECT enabled FROM platform_feature_switches WHERE code = 'CAREGIVER_PROFILE_PHOTO'`)).rows[0];
  const off = [await call("GET", "/me/profile-photo/status", tAna), await call("POST", "/me/profile-photo", tAna, await jpegWithGps()),
    await call("GET", "/me/profile-photo", tAna), await call("DELETE", "/me/profile-photo", tAna), await call("GET", "/me/network/photo-shares", tAna),
    await carePhoto(A, anaInA, tA)];
  const offApply = await applyTo(offersA[4], tZoe, { sharePhoto: true });
  const plainApply = await applyTo(offersA[4], tZoe);
  check("F0. Interruptor APAGADO al migrar: todas las rutas de la foto responden 404 NOT_AVAILABLE (eliminar: «no hay foto»), compartir al solicitar se rechaza y solicitar sin foto funciona igual",
    // Eliminar funciona aunque la función esté apagada (revisión independiente, hallazgo 2): sin foto responde «no hay foto».
    sw?.enabled === false && off.every((r, i) => r.status === 404 && r.body.error === (i === 3 ? "PROFILE_PHOTO_NOT_FOUND" : "NOT_AVAILABLE"))
    && offApply.status === 409 && plainApply.status === 201
    && (await objects()).length === 0, { sw, off: off.map((r) => r.status), offApply: offApply.body, plain: plainApply.status });

  // --- F1 · permisos de la base ----------------------------------------------------------------------------------------
  const tablePriv = (await q<{ t: string; ok: boolean }>(`SELECT t, has_table_privilege('app_runtime', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE') ok FROM unnest(ARRAY['caregiver_profile_photos','network_application_photo_shares','caregiver_profile_photo_events','care_profile_photo_grants']) t`)).rows;
  const fnPriv = async (sig: string) => (await q<{ ok: boolean }>(`SELECT has_function_privilege('app_runtime', $1, 'EXECUTE') ok`, [sig])).rows[0].ok;
  const internal = [await fnPriv("public.app_profile_photo_log(uuid,text,uuid,uuid)"), await fnPriv("public.app_profile_photo_require_enabled()")];
  const entry = [await fnPriv("public.app_profile_photo_me()"), await fnPriv("public.app_care_worker_profile_photo(uuid)"), await fnPriv("public.app_network_org_application_photo(uuid)")];
  const definer = (await q<{ n: string }>(`SELECT count(*) n FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname ~ '^app_(profile_photo|network_cg_photo|network_org_application_photo|care_worker_profile_photo)'
      AND prokind = 'f' AND proname <> 'app_profile_photo_events_append_only' AND (NOT prosecdef OR NOT proconfig @> ARRAY['search_path=pg_catalog, public'])`)).rows[0].n;
  let rtDirect = "OK"; try { await rt.query(`SELECT count(*) FROM caregiver_profile_photos`); } catch (e) { rtDirect = (e as { code?: string }).code ?? "ERR"; }
  check("F1. app_runtime no lee ni escribe las tablas de la foto (solo funciones), no puede registrar eventos a mano; toda función es SECURITY DEFINER con search_path fijo",
    tablePriv.every((r) => !r.ok) && internal.every((x) => !x) && entry.every(Boolean) && Number(definer) === 0 && rtDirect === "42501", { tablePriv, internal, entry, definer, rtDirect });

  await setSwitch("CAREGIVER_PROFILE_PHOTO", true);
  await setSwitch("CAREGIVER_WALLET", true);

  // --- F2 · sin foto: iniciales (la aplicación) y 404 -------------------------------------------------------------------
  const st0 = await call("GET", "/me/profile-photo/status", tAna);
  const none = await call("GET", "/me/profile-photo", tAna);
  check("F2. Sin foto: estado hasPhoto=false y la imagen responde 404 (la aplicación muestra las iniciales)", st0.status === 200 && st0.body.hasPhoto === false && none.status === 404, { st0: st0.body, none: none.status });

  // --- F3 · contenido real validado -------------------------------------------------------------------------------------
  const pdf = Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n", "latin1");
  const bad = [
    await call("POST", "/me/profile-photo", tAna, Buffer.from("<script>alert(1)</script> no es una imagen"), "image/jpeg"),
    await call("POST", "/me/profile-photo", tAna, pdf, "image/jpeg"),
    await call("POST", "/me/profile-photo", tAna, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(4000)]), "image/jpeg"),
    await call("POST", "/me/profile-photo", tAna, await png(60, 60), "image/png"),
    await call("POST", "/me/profile-photo", tAna, Buffer.alloc(9 * 1024 * 1024, 7), "image/jpeg"),
    await call("POST", "/me/profile-photo", tAna, Buffer.from("{}"), "application/json"),
  ];
  check("F3. Se valida el contenido real, no el tipo declarado: texto, PDF y JPEG falso con cabecera de imagen se rechazan, una imagen de 60 px es muy pequeña, más de 8 MB se rechaza y sin imagen también; nada se guarda",
    bad[0].status === 415 && bad[1].status === 415 && bad[2].status === 422 && bad[3].status === 422 && bad[3].body.error === "PROFILE_PHOTO_TOO_SMALL"
    && bad[4].status === 413 && bad[5].status === 415 && (await objects()).length === 0, bad.map((r) => `${r.status}:${r.body.error ?? ""}`));

  // --- F4 · subir: metadatos y GPS eliminados, cuadrada, almacenamiento privado ----------------------------------------
  const original = await jpegWithGps();
  const origMeta = await sharp(original).metadata();
  const up1 = await call("POST", "/me/profile-photo", tAna, original, "image/jpeg");
  const keys1 = await objects();
  const mine1 = await call("GET", "/me/profile-photo", tAna);
  const m1 = await sharp(mine1.bytes).metadata();
  const raw = mine1.bytes.toString("latin1");
  check("F4. Subir: 200 versión 1; la original llevaba EXIF con GPS y la guardada no tiene EXIF, XMP, IPTC, ICC ni el texto del GPS; 512×512 JPEG; una sola clave privada bajo profile-photos/<ficha>/",
    up1.status === 200 && up1.body.version === 1 && !!origMeta.exif && !m1.exif && !m1.xmp && !m1.iptc && !m1.icc && !raw.includes(GPS_TEXT) && !raw.includes("Exif")
    && m1.width === 512 && m1.height === 512 && m1.format === "jpeg" && keys1.length === 1 && keys1[0].startsWith(`profile-photos/${ana.worker}/`),
    { up1: up1.body, exif: !!m1.exif, w: m1.width, h: m1.height, keys1 });
  const hdr = mine1.headers;
  check("F5. La imagen se entrega desde el backend: image/jpeg, nosniff, no-store; ninguna respuesta contiene la clave ni una URL del almacenamiento",
    hdr.get("content-type") === "image/jpeg" && hdr.get("x-content-type-options") === "nosniff" && (hdr.get("cache-control") ?? "").includes("no-store")
    && !dump(up1.body).includes("profile-photos/") && !dump(up1.body).includes(endpoint), { ct: hdr.get("content-type"), cc: hdr.get("cache-control"), body: up1.body });

  // --- F6 · cambiar: versión nueva, el archivo anterior desaparece ------------------------------------------------------
  const up2 = await call("POST", "/me/profile-photo", tAna, await png(), "image/png");
  const keys2 = await objects();
  const mine2 = await call("GET", "/me/profile-photo", tAna);
  check("F6. Cambiar: versión 2, el archivo anterior se borra (sigue habiendo uno solo) y la imagen nueva es otra",
    up2.status === 200 && up2.body.version === 2 && keys2.length === 1 && keys2[0] !== keys1[0] && !mine2.bytes.equals(mine1.bytes), { up2: up2.body, keys2 });
  const anaPhoto = mine2.bytes;

  // --- F7 · Care (FOTO-219-A): nada autorizado por defecto; luego Ana autoriza a Brisa ---------------------------------
  const grants0 = await careGrants(tAna);
  const unauth = [await carePhoto(A, anaInA, tA), await carePhoto(A, anaInA, tSup), await carePhoto(D, anaInD, tD)];
  check("F7a. Care: por defecto ninguna agencia está autorizada (Brisa y Delta aparecen desmarcadas) y ni administración ni supervisión ven la foto aunque Ana trabaje allí",
    grants0.length === 2 && grants0.every((g) => g.granted === false) && unauth.every((r) => r.status === 404), { grants0, unauth: unauth.map((r) => r.status) });
  const gA = await careGrant(A, tAna, true);
  const careA = await carePhoto(A, anaInA, tA), careSup = await carePhoto(A, anaInA, tSup), careBea = await carePhoto(A, anaInA, tBea);
  const careFam = await carePhoto(A, anaInA, tFam), careB = await carePhoto(A, anaInA, tB), careBown = await carePhoto(B, anaInA, tB);
  const careCentral = await carePhoto(A, anaInA, tCentral), noAuth = await carePhoto(A, anaInA, "");
  check("F7. Care: tras autorizar a Brisa, su administración y supervisión ven la MISMA foto de Ana (Delta sigue sin verla); una compañera (cuidadora), una familia, otra agencia (con la ruta de Brisa o la suya), Central y sin sesión no",
    gA.body.status === "GRANTED" && careA.status === 200 && careA.bytes.equals(anaPhoto) && careSup.status === 200 && careSup.bytes.equals(anaPhoto)
    && (await carePhoto(D, anaInD, tD)).status === 404 && careBea.status === 403 && careFam.status === 403 && careB.status === 403 && careBown.status === 404 && careCentral.status === 403 && noAuth.status === 401,
    [careA, careSup, careBea, careFam, careB, careBown, careCentral, noAuth].map((r) => r.status));

  const gD = await careGrant(D, tAna, true); const dOn = await carePhoto(D, anaInD, tD);
  const rD = await careGrant(D, tAna, false); const dOff = await carePhoto(D, anaInD, tD), aStill = await carePhoto(A, anaInA, tA);
  const gC = await careGrant(C, tAna, true), gZ = await careGrant(A, tZoe, true);
  check("F7b. Por agencia: autorizar Delta se la muestra; revocar Delta deja de mostrársela al momento sin afectar a Brisa; no se puede autorizar una agencia donde no trabaja (ni sin Care) ni a alguien ajeno",
    gD.body.status === "GRANTED" && dOn.status === 200 && rD.body.status === "REVOKED" && dOff.status === 404 && aStill.status === 200 && gC.status === 404 && gZ.status === 404,
    { gD: gD.body, dOn: dOn.status, rD: rD.body, dOff: dOff.status, aStill: aStill.status, gC: gC.body, gZ: gZ.body });

  // --- F8 · Network: desmarcado por defecto, compartir, revocar (con Care autorizado: son independientes) --------------
  const app1 = (await applyTo(offersA[0], tAna)).body.id as string;
  const n1 = await orgPhoto(A, app1, tA);
  const s1 = await share(app1, tAna, true);
  const n2 = await orgPhoto(A, app1, tA), n2b = await orgPhoto(B, app1, tB), n2bea = await orgPhoto(A, app1, tBea), n2sup = await orgPhoto(A, app1, tSup);
  const shares1 = (await call("GET", "/me/network/photo-shares", tAna)).body.applicationIds as string[];
  const s2 = await share(app1, tAna, false);
  const n3 = await orgPhoto(A, app1, tA);
  check("F8. Network es independiente de Care: con Care autorizado para Brisa, al solicitar sin marcar nada Brisa NO ve la foto en la solicitud; al compartir la ve (la misma); otra agencia, una cuidadora y supervisión (no es administración de Network) no; al revocar deja de verla al momento",
    n1.status === 404 && s1.body.status === "SHARED" && n2.status === 200 && n2.bytes.equals(anaPhoto) && n2b.status === 404 && n2bea.status === 403 && n2sup.status === 403
    && dump(shares1) === dump([app1]) && s2.body.status === "REVOKED" && n3.status === 404,
    { n1: n1.status, s1: s1.body, n2: n2.status, n2b: n2b.status, n2bea: n2bea.status, n2sup: n2sup.status, shares1, s2: s2.body, n3: n3.status });

  // --- F9 · compartir al solicitar (una transacción) y retirar ----------------------------------------------------------
  const app2 = (await applyTo(offersA[1], tAna, { sharePhoto: true })).body.id as string;
  const n4 = await orgPhoto(A, app2, tA);
  await call("POST", `/me/network/applications/${app2}/withdraw`, tAna, {});
  const n5 = await orgPhoto(A, app2, tA);
  const reshare = await share(app2, tAna, true);
  check("F9. Marcar la casilla al solicitar comparte la foto en la misma solicitud; al retirarla la agencia deja de verla y ya no se puede volver a compartir",
    !!app2 && n4.status === 200 && n5.status === 404 && reshare.status === 409, { n4: n4.status, n5: n5.status, reshare: reshare.body });

  // --- F10 · organización solo con Network (sin Care) ---------------------------------------------------------------------
  const appC = (await applyTo(offerC, tAna, { sharePhoto: true })).body.id as string;
  const nC = await orgPhoto(C, appC, tC), nCcare = await carePhoto(C, anaInA, tC);
  check("F10. Una organización solo con Network ve la foto autorizada en su solicitud, pero no tiene ruta de Care",
    nC.status === 200 && nC.bytes.equals(anaPhoto) && nCcare.status === 403, { nC: nC.status, nCcare: nCcare.status });

  // --- F11 · revocar el consentimiento también retira la foto ---------------------------------------------------------
  const app3 = (await applyTo(offersA[2], tAna, { sharePhoto: true })).body.id as string;
  await call("POST", `/organizations/${A}/network/applications/${app3}/decision`, tA, { action: "SELECT" });
  const acc = await call("POST", `/me/network/applications/${app3}/respond`, tAna, { accept: true, joinOrganization: true });
  const n6 = await orgPhoto(A, app3, tA);
  const rev = await call("POST", `/me/network/applications/${app3}/revoke-consent`, tAna, {});
  const n7 = await orgPhoto(A, app3, tA);
  const shareRow = (await q<{ revoked: boolean }>(`SELECT revoked_at IS NOT NULL revoked FROM network_application_photo_shares WHERE application_id = $1`, [app3])).rows[0];
  check("F11. Con la solicitud aceptada la agencia ve la foto; al revocar el consentimiento deja de verla y la autorización queda revocada",
    acc.status === 200 && n6.status === 200 && rev.status === 200 && n7.status === 404 && shareRow?.revoked === true, { acc: acc.body, n6: n6.status, rev: rev.body, n7: n7.status, shareRow });

  // --- F12 · Paz: independiente y empleada, una sola identidad y permisos separados -----------------------------------
  const pazUp = await call("POST", "/me/profile-photo", tPaz, await png(1000, 700, 90), "image/png");
  const pazPhoto = (await call("GET", "/me/profile-photo", tPaz)).bytes;
  const pazOwn0 = await carePhoto(P, pazInP, tPaz);
  await careGrant(P, tPaz, true);
  const pazOwn = await carePhoto(P, pazInP, tPaz);
  const pazSeesAna = await carePhoto(P, anaInA, tPaz);
  const pazNet = await orgPhoto(P, app1, tPaz);
  const appP = (await applyTo(offersA[3], tPaz, { sharePhoto: true })).body.id as string;
  const nP1 = await orgPhoto(A, appP, tA);
  await call("POST", `/organizations/${A}/network/applications/${appP}/decision`, tA, { action: "SELECT" });
  await call("POST", `/me/network/applications/${appP}/respond`, tPaz, { accept: true, joinOrganization: true });
  const hire = await call("POST", `/organizations/${A}/network/applications/${appP}/hire`, tA, {});
  const nP2 = await orgPhoto(A, appP, tA);
  const pazInA = (await q<{ id: string }>(`SELECT id FROM organization_worker_memberships WHERE worker_id = $1 AND organization_id = $2`, [paz.worker, A])).rows[0]?.id;
  const careP0 = pazInA ? await carePhoto(A, pazInA, tA) : { status: 0, bytes: Buffer.alloc(0) };
  const pazGrants = await careGrants(tPaz);
  await careGrant(A, tPaz, true);
  const careP = pazInA ? await carePhoto(A, pazInA, tA) : { status: 0, bytes: Buffer.alloc(0) };
  const pazWorkerSeesAna = await carePhoto(A, anaInA, tPaz);
  const pazOwnAfter = await carePhoto(P, pazInP, tPaz);
  const ident = (await q<Json>(`SELECT (SELECT count(*) FROM users WHERE id = $1)::int u, (SELECT count(*) FROM workers WHERE user_id = $1)::int w,
      (SELECT count(*) FROM caregiver_profile_photos p JOIN workers w ON w.id = p.worker_id WHERE w.user_id = $1)::int f`, [paz.id])).rows[0];
  check("F12. Paz sube su foto; en su práctica no se muestra hasta que la autoriza para su práctica; no ve la de Ana ni usa Network; la agencia la ve en su solicitud",
    pazUp.status === 200 && pazOwn0.status === 404 && pazOwn.status === 200 && pazOwn.bytes.equals(pazPhoto) && pazSeesAna.status === 404 && pazNet.status === 403 && nP1.status === 200 && nP1.bytes.equals(pazPhoto),
    { pazUp: pazUp.status, pazOwn: pazOwn.status, pazSeesAna: pazSeesAna.status, pazNet: pazNet.body, nP1: nP1.status });
  check("F13. Contratada: la contratación NO concede la foto en Care (compartida en Network o no); Brisa aparece desmarcada y solo tras autorizarla la ve, la misma foto; Paz en Brisa es cuidadora y no ve la de Ana; su práctica sigue igual; 1 usuario, 1 ficha y 1 foto",
    hire.status === 200 && nP2.status === 404 && careP0.status === 404
    && pazGrants.some((g) => g.organizationId === A && g.granted === false) && careP.status === 200 && careP.bytes.equals(pazPhoto) && pazWorkerSeesAna.status === 403 && pazOwnAfter.status === 200
    && ident.u === 1 && ident.w === 1 && ident.f === 1, { hire: hire.body, nP2: nP2.status, careP0: careP0.status, pazGrants, careP: careP.status, pazWorkerSeesAna: pazWorkerSeesAna.status, ident });

  // --- F14 · eliminar: revoca todo y borra el archivo; una foto nueva no reabre autorizaciones ----------------------------
  const appB = (await applyTo(offerB, tAna, { sharePhoto: true })).body.id as string;
  const nB1 = await orgPhoto(B, appB, tB);
  const keysBefore = await objects(`profile-photos/${ana.worker}/`);
  const del = await call("DELETE", "/me/profile-photo", tAna);
  const after = [await orgPhoto(B, appB, tB), await orgPhoto(C, appC, tC), await carePhoto(A, anaInA, tA), await call("GET", "/me/profile-photo", tAna)];
  const keysAfter = await objects(`profile-photos/${ana.worker}/`);
  const openShares = (await q<{ n: number }>(`SELECT count(*)::int n FROM network_application_photo_shares WHERE worker_id = $1 AND revoked_at IS NULL`, [ana.worker])).rows[0].n;
  const del2 = await call("DELETE", "/me/profile-photo", tAna);
  await call("POST", "/me/profile-photo", tAna, await png(800, 800, 30), "image/png");
  const afterNew = [await orgPhoto(B, appB, tB), await orgPhoto(C, appC, tC)];
  const careNew = await carePhoto(A, anaInA, tA);
  const openCare = (await q<{ n: number }>(`SELECT count(*)::int n FROM care_profile_photo_grants WHERE worker_id = $1 AND revoked_at IS NULL`, [ana.worker])).rows[0].n;
  await careGrant(A, tAna, true);
  const careRegrant = await carePhoto(A, anaInA, tA);
  check("F14. Eliminar: 204; ninguna agencia (Network ni Care) la ve, el archivo desaparece del almacenamiento y todas las autorizaciones quedan revocadas; una foto nueva NO reabre ni las solicitudes ni las agencias de Care (hay que volver a autorizar)",
    nB1.status === 200 && keysBefore.length === 1 && del.status === 204 && after.every((r) => r.status === 404) && keysAfter.length === 0 && openShares === 0
    && del2.status === 404 && afterNew.every((r) => r.status === 404) && careNew.status === 404 && openCare === 0 && careRegrant.status === 200,
    { nB1: nB1.status, del: del.status, after: after.map((r) => r.status), keysAfter, openShares, del2: del2.status, afterNew: afterNew.map((r) => r.status), careNew: careNew.status, openCare, careRegrant: careRegrant.status });

  // --- F15 · sin foto no se puede compartir; la solicitud no se envía a medias ------------------------------------------
  const zoeApps0 = Number((await q<{ n: string }>(`SELECT count(*) n FROM network_applications WHERE worker_id = $1`, [zoe.worker])).rows[0].n);
  const zoeApply = await applyTo(offersA[0], tZoe, { sharePhoto: true });
  const zoeApps1 = Number((await q<{ n: string }>(`SELECT count(*) n FROM network_applications WHERE worker_id = $1`, [zoe.worker])).rows[0].n);
  const zoeShare = await share(app1, tZoe, true);
  check("F15. Sin foto, marcar la casilla rechaza la solicitud entera (409 PROFILE_PHOTO_NOT_FOUND, no queda solicitud); nadie puede compartir la solicitud de otra persona",
    zoeApply.status === 409 && zoeApply.body.error === "PROFILE_PHOTO_NOT_FOUND" && zoeApps1 === zoeApps0 && zoeShare.status === 404, { zoeApply: zoeApply.body, zoeApps0, zoeApps1, zoeShare: zoeShare.body });

  // --- F16 · integridad: un archivo alterado en el almacenamiento no se entrega ------------------------------------------
  const [k] = await objects(`profile-photos/${ana.worker}/`);
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: k, Body: await png(512, 512, 255), ContentType: "image/jpeg" }));
  const tampered = await call("GET", "/me/profile-photo", tAna), tamperedCare = await carePhoto(A, anaInA, tA);
  check("F16. Si el archivo del almacenamiento no coincide con su SHA-256 registrado, no se entrega (404) ni a la persona ni a la agencia",
    tampered.status === 404 && tamperedCare.status === 404, { tampered: tampered.status, tamperedCare: tamperedCare.status });

  // --- F17 · límite diario de cambios -----------------------------------------------------------------------------------
  await q(`INSERT INTO caregiver_profile_photo_events (worker_id, event) SELECT $1, 'REPLACED' FROM generate_series(1, 20)`, [zoe.worker]);
  const limited = await call("POST", "/me/profile-photo", tZoe, await png(), "image/png");
  check("F17. Más de 20 subidas o cambios en 24 horas: 429 y el archivo no queda en el almacenamiento",
    limited.status === 429 && (await objects(`profile-photos/${zoe.worker}/`)).length === 0, { limited: limited.body });

  // --- F18 · sin directorio y sin uso en otras decisiones --------------------------------------------------------------
  const users219 = (await q<{ p: string }>(`SELECT DISTINCT proname p FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND prosrc ~ 'caregiver_profile_photos|network_application_photo_shares|care_profile_photo_grants' ORDER BY 1`)).rows.map((r) => r.p);
  const expected = ["app_care_photo_grant_set", "app_care_photo_grants_me", "app_care_photo_revoke_on_work_end", "app_care_worker_profile_photo",
    "app_network_cg_photo_share", "app_network_cg_photo_shares", "app_network_org_application_photo",
    // 229 (laboratorio, CAMBIO A UNA PRUEBA EXISTENTE): la limpieza solo comprueba si una clave sigue referenciada (para no
    // borrarla nunca) o cuenta fotos vivas; ninguna entrega una imagen, lista personas ni participa en otra decisión.
    "app_profile_photo_bind_storage_identity", "app_profile_photo_bind_storage_identity_first_upload", "app_profile_photo_cleanup_counts", "app_profile_photo_delete", "app_profile_photo_deletions_claim",
    "app_profile_photo_expire_intents", "app_profile_photo_identity_completion_allowed", "app_profile_photo_me", "app_profile_photo_queue_guard", "app_profile_photo_set",
    "app_profile_photo_storage_identity_state", "app_profile_photo_sweep_finish", "app_profile_photo_sweep_page", "app_profile_photo_upload_abandon", "app_profile_photo_upload_cancel_unsent"];
  const listing = [await call("GET", `/organizations/${A}/workers/profile-photos`, tA), await call("GET", `/organizations/${A}/network/photos`, tA), await call("GET", "/platform/profile-photos", tCentral)];
  const offersNoPhoto = (await call("GET", "/me/network/offers", tZoe)).body.items as Json[];
  check("F18. Sin directorio: solo las 10 funciones de la 219 leen las fotos y sus autorizaciones (ninguna de SmartMatch, elegibilidad, ofertas ni listados) y no hay rutas de listado; sin foto se ven las mismas ofertas",
    dump(users219) === dump(expected) && listing.every((r) => r.status === 404 || r.status === 400 || r.status === 403) && offersNoPhoto.length === 7,
    { users219, listing: listing.map((r) => r.status), offers: offersNoPhoto.length });

  // --- F19 · registro inalterable, sin claves --------------------------------------------------------------------------
  const ev = (await q<{ event: string; n: number }>(`SELECT event, count(*)::int n FROM caregiver_profile_photo_events WHERE worker_id = $1 GROUP BY 1 ORDER BY 1`, [ana.worker])).rows;
  const evMap = Object.fromEntries(ev.map((r) => [r.event, r.n]));
  let appendOnly = "OK"; try { await q(`UPDATE caregiver_profile_photo_events SET event = 'DELETED' WHERE worker_id = $1`, [ana.worker]); } catch (e) { appendOnly = (e as Error).message; }
  const leak = logged.filter((l) => l.includes("profile-photos/") || l.includes(GPS_TEXT));
  check("F19. Registro: subidas, cambios, eliminación, autorizaciones, revocaciones y vistas de Care y Network; no se puede modificar; ningún log contiene una clave ni el GPS",
    evMap.UPLOADED >= 2 && evMap.REPLACED >= 1 && evMap.DELETED === 1 && evMap.SHARED >= 4 && evMap.SHARE_REVOKED >= 2 && evMap.VIEWED_CARE >= 2 && evMap.VIEWED_NETWORK >= 3
    && appendOnly === "PROFILE_PHOTO_EVENTS_APPEND_ONLY" && leak.length === 0, { evMap, appendOnly, leak: leak.slice(0, 3) });

  // --- F20 · apagar el interruptor corta todo, también lo ya autorizado ------------------------------------------------
  await call("POST", "/me/profile-photo", tPaz, await png(700, 700, 10), "image/png");
  const appP2 = (await applyTo(offersA[4], tPaz, { sharePhoto: true })).body.id as string;
  const beforeOff = await orgPhoto(A, appP2, tA);
  await setSwitch("CAREGIVER_PROFILE_PHOTO", false);
  const afterOff = [await orgPhoto(A, appP2, tA), await carePhoto(A, pazInA!, tA), await call("GET", "/me/profile-photo", tPaz)];
  const revokeOff = await call("POST", `/me/network/applications/${appP2}/withdraw`, tPaz, {});
  const careRevokeOff = await careGrant(A, tPaz, false);
  check("F20. Apagar el interruptor corta al momento el acceso ya autorizado (Network y Care) y la propia vista; Network sigue funcionando y revocar Care también funciona apagado",
    beforeOff.status === 200 && afterOff.every((r) => r.status === 404) && revokeOff.status === 200 && careRevokeOff.status === 200 && careRevokeOff.body.status === "REVOKED", { beforeOff: beforeOff.status, afterOff: afterOff.map((r) => r.status), revokeOff: revokeOff.status });

  // --- F21 · revisión independiente (hallazgo 1): compartir y eliminar a la vez no deja una autorización huérfana -------
  await setSwitch("CAREGIVER_PROFILE_PHOTO", true);
  const eva = await caregiver("eva", "Eva Ficticia"); const tEva = await login(eva.email);
  await call("POST", "/me/profile-photo", tEva, await png(700, 700, 140), "image/png");
  const appE = (await applyTo(offerB, tEva)).body.id as string;
  const rt2 = new pg.Client({ connectionString: u.toString() }); await rt2.connect();
  const ctxSql = `SELECT set_config('app.current_user_id', $1, true), set_config('app.current_org_id', '', true), set_config('app.is_superadmin', 'false', true)`;
  await rt.query("BEGIN"); await rt.query(ctxSql, [eva.id]);
  await rt.query(`SELECT public.app_profile_photo_delete()`);                       // borra y retiene el candado sin confirmar
  await rt2.query("BEGIN"); await rt2.query(ctxSql, [eva.id]);
  let blocked = true;
  const racing = rt2.query(`SELECT public.app_network_cg_photo_share($1, true)`, [appE]).then(() => "SHARED", (e) => (e as Error).message).finally(() => { blocked = false; });
  await new Promise((r) => setTimeout(r, 400));
  const waited = blocked;
  await rt.query("COMMIT");
  const raceResult = await racing; await rt2.query("ROLLBACK").catch(() => undefined);
  const orphan = (await q<{ n: number }>(`SELECT count(*)::int n FROM network_application_photo_shares WHERE application_id = $1 AND revoked_at IS NULL`, [appE])).rows[0].n;
  await rt2.end();
  check("F21. Compartir mientras se elimina espera al candado y, tras eliminar, falla (sin foto); no queda ninguna autorización activa",
    waited && raceResult === "PROFILE_PHOTO_NOT_FOUND" && orphan === 0, { waited, raceResult, orphan });

  // --- F22 · (hallazgo 2) con la función APAGADA se puede eliminar, revocar y retirar el consentimiento ----------------
  await call("POST", "/me/profile-photo", tEva, await png(700, 700, 60), "image/png");
  const appE2 = (await applyTo(offersA[4], tEva, { sharePhoto: true })).body.id as string;
  const appE3 = (await applyTo(offerC, tEva, { sharePhoto: true })).body.id as string;
  await call("POST", `/organizations/${C}/network/applications/${appE3}/decision`, tC, { action: "SELECT" });
  const accE = await call("POST", `/me/network/applications/${appE3}/respond`, tEva, { accept: true, sharePhone: true });
  await setSwitch("CAREGIVER_PROFILE_PHOTO", false);
  const offRevokeConsent = await call("POST", `/me/network/applications/${appE3}/revoke-consent`, tEva, {});
  const offRevoke = await share(appE2, tEva, false);
  const offShare = await share(appE2, tEva, true);
  const evaKey = (await q<{ k: string }>(`SELECT object_key k FROM caregiver_profile_photos WHERE worker_id = $1`, [eva.worker])).rows[0]?.k;
  const offDelete = await call("DELETE", "/me/profile-photo", tEva);
  // (En F21 la eliminación se hizo directamente en SQL, sin el almacenamiento: ese archivo se ignora aquí.)
  const evaKeys = (await objects(`profile-photos/${eva.worker}/`)).filter((k) => k === evaKey);
  await setSwitch("CAREGIVER_PROFILE_PHOTO", true);
  const onAgain = [await orgPhoto(A, appE2, tA), await orgPhoto(C, appE3, tC)];
  const evaOpen = (await q<{ n: number }>(`SELECT count(*)::int n FROM network_application_photo_shares WHERE worker_id = $1 AND revoked_at IS NULL`, [eva.worker])).rows[0].n;
  check("F22. Con la función APAGADA: retirar el consentimiento revoca la foto, «dejar de compartir» funciona, compartir no; eliminar funciona y borra el archivo; al volver a encenderla nadie la ve",
    accE.status === 200 && offRevokeConsent.status === 200 && offRevoke.status === 200 && offRevoke.body.status === "REVOKED" && offShare.status === 404
    && offDelete.status === 204 && !!evaKey && evaKeys.length === 0 && onAgain.every((r) => r.status === 404) && evaOpen === 0,
    { accE: accE.status, offRevokeConsent: offRevokeConsent.body, offRevoke: offRevoke.body, offShare: offShare.status, offDelete: offDelete.status, evaKeys, onAgain: onAgain.map((r) => r.status), evaOpen });

  // --- F23 · (hallazgo 3) el límite diario se comprueba ANTES de procesar la imagen ------------------------------------
  const preLimited = await call("POST", "/me/profile-photo", tZoe, Buffer.from("no es una imagen"), "image/jpeg");
  check("F23. Con el límite diario alcanzado, la subida se rechaza (429) antes de procesar el archivo (aunque ni siquiera sea una imagen)",
    preLimited.status === 429 && preLimited.body.error === "PROFILE_PHOTO_RATE_LIMITED", preLimited.body);

  // --- F24 · (hallazgo 5) archivo borrado entre la autorización y la lectura: 404, no 500 -----------------------------
  const fe = await caregiver("fe", "Fe Ficticia"); const tFe = await login(fe.email);
  await call("POST", "/me/profile-photo", tFe, await png(700, 700, 200), "image/png");
  const { DeleteObjectCommand } = await import("@aws-sdk/client-s3");
  for (const key of await objects(`profile-photos/${fe.worker}/`)) await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  const gone = await call("GET", "/me/profile-photo", tFe);
  check("F24. Si el archivo ya no está en el almacenamiento, la respuesta es 404 (no 500)", gone.status === 404, gone.status);

  // --- F25 · (hallazgo 6) las vistas se registran como mucho una vez por hora por persona y foto ------------------------
  const appF = (await applyTo(offerB, tFe)).body.id as string; void appF;
  await call("POST", "/me/profile-photo", tPaz, await png(600, 600, 77), "image/png");
  await careGrant(A, tPaz, true);
  const viewsBefore = (await q<{ n: number }>(`SELECT count(*)::int n FROM caregiver_profile_photo_events WHERE worker_id = $1 AND event = 'VIEWED_CARE' AND actor_user_id = $2`, [paz.worker, supA.id])).rows[0].n;
  for (let i = 0; i < 4; i++) await carePhoto(A, pazInA!, tSup);
  const viewsAfter = (await q<{ n: number }>(`SELECT count(*)::int n FROM caregiver_profile_photo_events WHERE worker_id = $1 AND event = 'VIEWED_CARE' AND actor_user_id = $2`, [paz.worker, supA.id])).rows[0].n;
  check("F25. Cuatro vistas seguidas de la misma supervisora dejan un solo registro de vista", viewsBefore === 0 && viewsAfter === 1, { viewsBefore, viewsAfter });

  // --- F26 · FOTO-219-A: terminar la relación laboral revoca la autorización; reactivarla no la devuelve ---------------
  // (En F16 se alteró a propósito el archivo de Ana: sube una foto limpia; cambiarla conserva las autorizaciones.)
  await call("POST", "/me/profile-photo", tAna, await png(640, 640, 180), "image/png");
  await careGrant(D, tAna, true);
  const dBefore = await carePhoto(D, anaInD, tD);
  await q(`UPDATE organization_worker_memberships SET status = 'inactive', ended_at = now() WHERE id = $1`, [anaInD]);
  const dEnded = await carePhoto(D, anaInD, tD);
  const endRow = (await q<{ reason: string }>(`SELECT revoke_reason reason FROM care_profile_photo_grants WHERE worker_id = $1 AND organization_id = $2 ORDER BY granted_at DESC LIMIT 1`, [ana.worker, D])).rows[0];
  const listEnded = (await careGrants(tAna)).map((g) => g.organizationId);
  await q(`UPDATE organization_worker_memberships SET status = 'active', ended_at = NULL WHERE id = $1`, [anaInD]);
  const dRehired = await carePhoto(D, anaInD, tD);
  const listRehired = (await careGrants(tAna)).find((g) => g.organizationId === D);
  const aUnaffected = await carePhoto(A, anaInA, tA);
  check("F26. Terminar la relación con Delta revoca su autorización al momento (motivo WORK_RELATIONSHIP_ENDED) y Delta sale de la lista; al reactivarla vuelve desmarcada y sin acceso; Brisa no se ve afectada",
    dBefore.status === 200 && dEnded.status === 404 && endRow?.reason === "WORK_RELATIONSHIP_ENDED" && !listEnded.includes(D)
    && dRehired.status === 404 && listRehired?.granted === false && aUnaffected.status === 200,
    { dBefore: dBefore.status, dEnded: dEnded.status, endRow, listEnded, dRehired: dRehired.status, listRehired, aUnaffected: aUnaffected.status });

  // --- F27 · FOTO-219-A: identidad única y sin efecto en SmartMatch ni elegibilidad -------------------------------------
  const identAna = (await q<Json>(`SELECT (SELECT count(*) FROM workers WHERE user_id = $1)::int w, (SELECT count(*) FROM caregiver_profile_photos p JOIN workers w ON w.id = p.worker_id WHERE w.user_id = $1)::int f,
      (SELECT count(DISTINCT organization_id) FROM care_profile_photo_grants g JOIN workers w ON w.id = g.worker_id WHERE w.user_id = $1)::int agencias`, [ana.id])).rows[0];
  const smartFns = (await q<{ p: string }>(`SELECT proname p FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND (proname ~* 'smartmatch|eligib|match_score|ranking') AND prosrc ~ 'profile_photo|photo_shares|photo_grants'`)).rows.map((r) => r.p);
  check("F27. Ana: 1 ficha y 1 foto para todas sus agencias (una autorización por agencia, sin duplicar identidad); ninguna función de SmartMatch ni de elegibilidad lee la foto ni sus autorizaciones",
    identAna.w === 1 && identAna.f === 1 && identAna.agencias >= 2 && smartFns.length === 0, { identAna, smartFns });

  // --- F28 · revisión M1: autorizar y terminar la relación a la vez, en los dos órdenes -----------------------------------
  const rtA = new pg.Client({ connectionString: u.toString() }); await rtA.connect();
  const adm = new pg.Client({ connectionString: adminUrl }); await adm.connect();
  const ctxSql2 = `SELECT set_config('app.current_user_id', $1, true), set_config('app.current_org_id', '', true), set_config('app.is_superadmin', 'false', true)`;
  // Orden 1: la autorización va primero (sin confirmar); la terminación espera y, al confirmar, su disparador la revoca.
  await rtA.query("BEGIN"); await rtA.query(ctxSql2, [ana.id]); await rtA.query(`SELECT public.app_care_photo_grant_set($1, true)`, [D]);
  let endWaited = true;
  const ending = adm.query(`UPDATE organization_worker_memberships SET status = 'inactive', ended_at = now() WHERE id = $1`, [anaInD]).finally(() => { endWaited = false; });
  await new Promise((r) => setTimeout(r, 400)); const waited1 = endWaited;
  await rtA.query("COMMIT"); await ending;
  const open1 = (await q<{ n: number }>(`SELECT count(*)::int n FROM care_profile_photo_grants WHERE worker_id = $1 AND organization_id = $2 AND revoked_at IS NULL`, [ana.worker, D])).rows[0].n;
  await q(`UPDATE organization_worker_memberships SET status = 'active', ended_at = NULL WHERE id = $1`, [anaInD]);
  const after1 = await carePhoto(D, anaInD, tD);
  // Orden 2: la terminación va primero (sin confirmar); la autorización espera y, al confirmar la terminación, falla.
  await adm.query("BEGIN"); await adm.query(`UPDATE organization_worker_memberships SET status = 'inactive', ended_at = now() WHERE id = $1`, [anaInD]);
  await rtA.query("BEGIN"); await rtA.query(ctxSql2, [ana.id]);
  let grantWaited = true;
  const granting = rtA.query(`SELECT public.app_care_photo_grant_set($1, true)`, [D]).then(() => "GRANTED", (e) => (e as Error).message).finally(() => { grantWaited = false; });
  await new Promise((r) => setTimeout(r, 400)); const waited2 = grantWaited;
  await adm.query("COMMIT"); const res2 = await granting; await rtA.query("ROLLBACK").catch(() => undefined);
  await q(`UPDATE organization_worker_memberships SET status = 'active', ended_at = NULL WHERE id = $1`, [anaInD]);
  const after2 = await carePhoto(D, anaInD, tD);
  await rtA.end(); await adm.end();
  check("F28. Autorizar y terminar a la vez: en un orden la terminación espera y revoca la autorización recién confirmada; en el otro la autorización espera y falla. Tras reactivar, nunca hay acceso",
    waited1 && open1 === 0 && after1.status === 404 && waited2 && res2 === "PROFILE_PHOTO_CARE_RELATIONSHIP_REQUIRED" && after2.status === 404,
    { waited1, open1, after1: after1.status, waited2, res2, after2: after2.status });

  // --- F29 · revisión L5 y M2: ruta real de terminación, borrado de la relación, cambiar la foto y quitar Care --------
  await careGrant(D, tAna, true);
  const patchEnd = await call("PATCH", `/organizations/${D}/workers/${anaInD}`, tD, { status: "inactive" });
  const viaApi = await carePhoto(D, anaInD, tD);
  const reasonApi = (await q<{ r: string }>(`SELECT revoke_reason r FROM care_profile_photo_grants WHERE worker_id = $1 AND organization_id = $2 ORDER BY granted_at DESC LIMIT 1`, [ana.worker, D])).rows[0]?.r;
  await call("PATCH", `/organizations/${D}/workers/${anaInD}`, tD, { status: "active" });
  await careGrant(D, tAna, true);
  const newPhoto = await png(660, 660, 25);
  await call("POST", "/me/profile-photo", tAna, newPhoto, "image/png");
  const mineNow = (await call("GET", "/me/profile-photo", tAna)).bytes;
  const keptD = await carePhoto(D, anaInD, tD);
  await q(`DELETE FROM organization_worker_memberships WHERE id = $1`, [anaInD]);
  const delReason = (await q<{ r: string; open: number }>(`SELECT (SELECT revoke_reason FROM care_profile_photo_grants WHERE worker_id = $1 AND organization_id = $2 ORDER BY granted_at DESC LIMIT 1) r,
      (SELECT count(*)::int FROM care_profile_photo_grants WHERE worker_id = $1 AND organization_id = $2 AND revoked_at IS NULL) open`, [ana.worker, D])).rows[0];
  const prodOff = await call("PUT", `/platform/organizations/${A}/products`, tCentral, { care: false, network: true, reason: "Prueba 219: Care retirado temporalmente" });
  const listNoCare = (await careGrants(tAna)).find((g) => g.organizationId === A);
  const viewNoCare = await carePhoto(A, anaInA, tA);
  const revokeNoCare = await careGrant(A, tAna, false);
  const prodOn = await call("PUT", `/platform/organizations/${A}/products`, tCentral, { care: true, network: true, reason: "Prueba 219: Care restituido" });
  const viewBack = await carePhoto(A, anaInA, tA);
  check("F29. La ruta real de la agencia (PATCH status inactive) revoca; cambiar la foto conserva la autorización y la agencia ve la NUEVA; borrar la relación revoca; si la agencia pierde Care la autorización sigue visible y revocable para Ana, y al recuperar Care no hay acceso",
    patchEnd.status === 200 && viaApi.status === 404 && reasonApi === "WORK_RELATIONSHIP_ENDED" && keptD.status === 200 && keptD.bytes.equals(mineNow)
    && delReason?.r === "WORK_RELATIONSHIP_ENDED" && delReason.open === 0
    && prodOff.status === 200 && listNoCare?.granted === true && viewNoCare.status !== 200 && revokeNoCare.body.status === "REVOKED" && prodOn.status === 200 && viewBack.status === 404,
    { patchEnd: patchEnd.status, viaApi: viaApi.status, reasonApi, keptD: keptD.status, delReason, prodOff: prodOff.status, listNoCare, viewNoCare: viewNoCare.status, revokeNoCare: revokeNoCare.body, prodOn: prodOn.status, viewBack: viewBack.status });

  check("Z1. Ningún 500", errors500.length === 0, errors500.slice(0, 10));
  server.close(); await pool.end(); await rt.end(); await db.end();
  await srv.query(`DROP DATABASE ${own} WITH (FORCE)`); await srv.end();
  s3.destroy(); await stopChildProcess(moto);
  const failed = results.filter((r) => !r.pass);
  for (const r of results) process.stdout.write(`${r.pass ? "PASS" : "FAIL"} ${r.check}${r.pass ? "" : ` — ${r.detail}`}\n`);
  process.stdout.write(`${results.length - failed.length}/${results.length} PASS\n`);
  process.exit(failed.length ? 1 : 0);
}
main().catch(async (e) => {
  process.stdout.write(`ERROR ${(e as Error).stack}\n`);
  if (motoChild) await stopChildProcess(motoChild).catch(() => undefined);
  process.exit(1);
});
