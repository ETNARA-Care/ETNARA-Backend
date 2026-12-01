/**
 * 184 · Hogares: fotografías de actividades con ACTIVITY_PHOTOS, reutilizando todo lo existente. Prueba de conjunto
 * del cierre de Hogares (182 sesión + 183 avisos + 184 fotos). Datos e imágenes FICTICIOS, base PROPIA desechable,
 * aplicación real por HTTP como app_runtime y un almacenamiento S3 LOCAL (moto) con su propio cubo privado.
 * Cubre: elegibilidad por residente (sin sesión, residente ajeno, sin consentimiento), subida durante la sesión,
 * imagen limpia (sin EXIF), envío directo con el consentimiento de compartir, una foto por actividad, la familia
 * autorizada la ve (otra familia no), aviso de la actividad una vez, la administración la revisa, después de la salida
 * no hay fotos nuevas (tampoco en lo sincronizado tarde), interruptor apagado, agencia sin cambios, reversión.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db>   (requiere moto)
 */
import { spawn, type ChildProcess } from "node:child_process";
import { CreateBucketCommand, S3Client } from "@aws-sdk/client-s3";
import sharp from "sharp";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import pg from "pg";
import { applyPendingMigrations } from "./lib/runMigrations.js";

const serverUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!serverUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(serverUrl)) throw new Error("Hosted database refused");

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail: unknown = "") => results.push({ check: name, pass, detail: typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 1500) });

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
process.env.ATTENDANCE_CODE_SECRET = randomBytes(32).toString("hex");
process.env.ATTENDANCE_CODE_KEY_ID = "k1";
process.env.ATTENDANCE_JOB = "off";

const CENTER = { lat: 18.401234, lng: -66.051234 };
const INSIDE = { latitude: 18.401534, longitude: -66.051234, accuracy: 15 };

const jpeg = (i: number) => sharp({ create: { width: 1200, height: 900, channels: 3, background: ["#5a8c78", "#c9a227", "#13294b", "#8a5a44"][i % 4] } })
  .withExif({ IFD0: { Make: "SyntheticCam", Model: "FakeModel" } }).jpeg().toBuffer();

async function main() {
  const s3Port = Number(process.env.PHOTO_TEST_S3_PORT ?? 4571);
  const moto: ChildProcess = spawn(process.env.PHOTO_TEST_PYTHON ?? "python3", ["-m", "moto.server", "-H", "127.0.0.1", "-p", String(s3Port)], { stdio: "ignore" });
  const motoUrl = `http://127.0.0.1:${s3Port}`;
  let up = false;
  for (let i = 0; i < 240; i++) { try { await realFetch(motoUrl); up = true; break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  if (!up) { moto.kill(); throw new Error("local S3 (moto) did not start"); }
  try { await run(motoUrl); } finally { moto.kill(); }
}

async function run(motoUrl: string) {
  const bucket = `etnara-photos-184-${randomBytes(4).toString("hex")}`;
  const s3 = new S3Client({ endpoint: motoUrl, region: "us-east-1", forcePathStyle: true, credentials: { accessKeyId: "test", secretAccessKey: "test" } });
  await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  Object.assign(process.env, {
    PHOTO_STORAGE_ENDPOINT: motoUrl, PHOTO_STORAGE_REGION: "us-east-1", PHOTO_STORAGE_BUCKET: bucket,
    PHOTO_STORAGE_ACCESS_KEY_ID: "test", PHOTO_STORAGE_SECRET_ACCESS_KEY: "test", PHOTO_STORAGE_FORCE_PATH_STYLE: "true",
    PHOTO_MAX_UPLOAD_BYTES: String(6 * 1024 * 1024),
  });
  delete process.env.STORAGE_ENDPOINT; delete process.env.STORAGE_BUCKET;
  const srv = new pg.Client({ connectionString: serverUrl }); await srv.connect();
  const dbName = `etnara_184_${randomBytes(4).toString("hex")}`;
  await srv.query(`CREATE DATABASE ${dbName}`);
  const su = new URL(serverUrl!); su.pathname = `/${dbName}`;
  const db = new pg.Client({ connectionString: su.toString() }); await db.connect();
  { const log = console.log; console.log = () => undefined; try { await applyPendingMigrations(db, join(process.cwd(), "migrations")); } finally { console.log = log; } }
  const q = <T extends pg.QueryResultRow = pg.QueryResultRow>(s: string, p: unknown[] = []) => db.query<T>(s, p);
  const runtimePassword = randomBytes(24).toString("hex");
  await q(`ALTER ROLE app_runtime WITH LOGIN PASSWORD '${runtimePassword}'`);
  const rt = new URL(su.toString()); rt.username = "app_runtime"; rt.password = runtimePassword;
  process.env.DATABASE_URL = rt.toString();
  const rtClient = new pg.Client({ connectionString: rt.toString() }); await rtClient.connect();

  await (await import("./lib/photoStorageTestIdentity.js")).bindTestPhotoBucket(db, s3, bucket);
  const { hashPassword } = await import("../src/security/password.js");
  const { createApp } = await import("../src/app.js");
  const { pool } = await import("../src/config/db.js");
  const { resetFeatureWriteLimitForTests } = await import("../src/middleware/featureWriteLimit.js").catch(() => ({ resetFeatureWriteLimitForTests: () => undefined }));
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const errors500: string[] = [];
  const call = async (method: string, path: string, token: string, body?: Json | Buffer, contentType?: string) => {
    (resetFeatureWriteLimitForTests as () => void)();
    const isBuf = Buffer.isBuffer(body);
    const res = await realFetch(base + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": contentType ?? (isBuf ? "image/jpeg" : "application/json") } : {}) },
      body: body === undefined ? undefined : isBuf ? new Uint8Array(body as Buffer) : JSON.stringify(body) });
    const bytes = Buffer.from(await res.arrayBuffer());
    let json: Json = {}; try { json = JSON.parse(bytes.toString("utf8")); } catch { /* imagen o vacío */ }
    if (res.status >= 500) errors500.push(`${method} ${path} ${res.status} ${json.error ?? ""}`);
    return { status: res.status, body: json, bytes, type: res.headers.get("content-type") ?? "" };
  };
  const password = randomBytes(18).toString("hex");
  const hash = await hashPassword(password);
  const tag = randomUUID().slice(0, 8).toLowerCase();
  const org = async (n: string, t: string) => (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,$2,'active') RETURNING id`, [n, t])).rows[0].id;
  const bls = (await q<{ id: string }>(`SELECT id FROM credential_types ORDER BY code LIMIT 1`)).rows[0].id;
  type P = { userId: string; token: string; owm?: string };
  const person = async (orgId: string, key: string, roles: string[], worker = false): Promise<P> => {
    const email = `s184-${key}-${tag}@example.invalid`;
    const userId = (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active') RETURNING id`, [email, hash])).rows[0].id;
    const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [userId, orgId])).rows[0].id;
    await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code = ANY($3)`, [m, orgId, roles]);
    let owm: string | undefined;
    if (worker) {
      const workerId = (await q<{ id: string }>(`INSERT INTO workers (user_id,display_name) VALUES ($1,$2) RETURNING id`, [userId, `Ficticia ${key}`])).rows[0].id;
      owm = (await q<{ id: string }>(`INSERT INTO organization_worker_memberships (worker_id,organization_id,status,internal_role) VALUES ($1,$2,'active','caregiver') RETURNING id`, [workerId, orgId])).rows[0].id;
      await q(`INSERT INTO credentials (worker_id,credential_type_id,issuing_entity_type,status,expires_at) VALUES ($1,$2,'external_provider','active',current_date+365)`, [workerId, bls]);
    }
    const t = (await call("POST", "/auth/login", "", { email, password })).body.token as string;
    await call("POST", "/me/active-organization", t, { organizationId: orgId });
    return { userId, token: t, owm };
  };

  // Hogar con ponches (H), hogar con asignaciones pero sin ponches (H3), agencia (A).
  const H = await org(`Hogar 184 ${tag}`, "RESIDENTIAL_CARE_HOME"), H3 = await org(`Hogar 184 Sin Ponches ${tag}`, "RESIDENTIAL_CARE_HOME");
  const A = await org(`Agencia 184 ${tag}`, "HOME_CARE_AGENCY");
  for (const o of [H, H3, A]) {
    const rs = (await q<{ id: string }>(`INSERT INTO requirement_sets (organization_id,name) VALUES ($1,'Ficticia') RETURNING id`, [o])).rows[0].id;
    await q(`INSERT INTO requirements (requirement_set_id,credential_type_id,is_mandatory,requires_organization_review) VALUES ($1,$2,true,false)`, [rs, bls]);
    await q(`INSERT INTO organization_care_event_types (organization_id,care_event_type_id,is_enabled) SELECT $1,id,true FROM care_event_types WHERE code IN ('MOOD','MEAL','NOTE') ON CONFLICT DO NOTHING`, [o]);
  }
  const feature = async (o: string, f: string) => q(`INSERT INTO organization_features (organization_id, feature_code, enabled) VALUES ($1,$2,true)`, [o, f]);
  for (const f of ["HOGAR_CALENDARIO", "HOGAR_ASIGNACIONES", "HOGAR_PONCHES", "ACTIVITY_PHOTOS"]) await feature(H, f);
  await feature(A, "ACTIVITY_PHOTOS");
  for (const f of ["HOGAR_CALENDARIO", "HOGAR_ASIGNACIONES"]) await feature(H3, f);
  const loc = async (o: string, n: string) => (await q<{ id: string }>(`INSERT INTO locations (organization_id,name) VALUES ($1,$2) RETURNING id`, [o, n])).rows[0].id;
  const L = await loc(H, "Casa 184"), L3 = await loc(H3, "Casa 184 Tres");
  await q("BEGIN"); await q(`SELECT set_config('app.residential_change_reason','Centro ficticio de la prueba',true)`);
  await q(`UPDATE establishment_settings SET geofence_latitude=$2, geofence_longitude=$3, geofence_radius_m=100 WHERE location_id=$1`, [L, CENTER.lat, CENTER.lng]); await q("COMMIT");
  const tech = async (l: string) => (await q<{ room_id: string }>(`SELECT room_id FROM establishment_technical_rooms WHERE location_id=$1`, [l])).rows[0].room_id;
  const resident = async (o: string, l: string, n: string) => (await q<{ id: string }>(`INSERT INTO care_recipients (organization_id,location_id,first_name,last_name,status) VALUES ($1,$2,$3,'Ficticio','active') RETURNING id`, [o, l, n])).rows[0].id;
  const R1 = await resident(H, L, "Rosa"), R2 = await resident(H, L, "Ramón"), R3 = await resident(H3, L3, "Rita"), R4 = await resident(H, L, "Rafael");
  const adminH = await person(H, "admin-h", ["ORGANIZATION_ADMIN"]), adminH3 = await person(H3, "admin-h3", ["ORGANIZATION_ADMIN"]);
  const w1 = await person(H, "w1", ["WORKER"], true), w2 = await person(H, "w2", ["WORKER"], true), w3 = await person(H3, "w3", ["WORKER"], true);
  const fam = await person(H, "fam", ["FAMILY"]), famNoPhotos = await person(H, "fam-nophotos", ["FAMILY"]), famR2 = await person(H, "fam-r2", ["FAMILY"]);
  const rel = (f: P, o: string, r: string, photos: boolean) => q(`INSERT INTO family_relationships (user_id,organization_id,care_recipient_id,relationship_type,status,can_receive_notifications,can_view_photos) VALUES ($1,$2,$3,'hija','active',true,$4)`, [f.userId, o, r, photos]);
  await rel(fam, H, R1, true); await rel(famNoPhotos, H, R1, false); await rel(famR2, H, R2, true);
  for (const k of [w1, w2]) await q(`INSERT INTO establishment_worker_assignments (organization_id,location_id,organization_worker_membership_id) VALUES ($1,$2,$3)`, [H, L, k.owm]);
  await q(`INSERT INTO establishment_worker_assignments (organization_id,location_id,organization_worker_membership_id) VALUES ($1,$2,$3)`, [H3, L3, w3.owm]);
  const shift = async (o: string, l: string, startMin: number, endMin: number, people: P[]) => {
    const s = (await q<{ id: string }>(`INSERT INTO shifts (organization_id, room_id, scheduled_start, scheduled_end, required_role)
      VALUES ($1,$2, date_trunc('minute', now()) + make_interval(mins => $3), date_trunc('minute', now()) + make_interval(mins => $4), 'Cuidador/a') RETURNING id`, [o, await tech(l), startMin, endMin])).rows[0].id;
    for (const p of people) await q(`INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, response_status, responded_at) VALUES ($1,$2,$3,'accepted',now())`, [o, s, p.owm]);
    return s;
  };
  const S1 = await shift(H, L, -120, 360, [w1, w2]);
  const S3 = await shift(H3, L3, -60, 360, [w3]);
  const AS = (o: string) => `/organizations/${o}/residential/assignments`;
  // Asignaciones abiertas hace 90 min (como si la administración las hubiera hecho al empezar el turno).
  await call("POST", `${AS(H)}/shifts/${S1}/residents`, adminH.token, { membershipId: w1.owm, careRecipientIds: [R1, R4] });
  await call("POST", `${AS(H)}/shifts/${S1}/residents`, adminH.token, { membershipId: w2.owm, careRecipientIds: [R2] });
  await call("POST", `${AS(H3)}/shifts/${S3}/residents`, adminH3.token, { membershipId: w3.owm, careRecipientIds: [R3] });
  await q(`ALTER TABLE shift_resident_assignments DISABLE TRIGGER USER`);
  await q(`UPDATE shift_resident_assignments SET effective_from = now() - interval '90 minutes' WHERE shift_id = ANY($1)`, [[S1, S3]]);
  await q(`ALTER TABLE shift_resident_assignments ENABLE TRIGGER USER`);

  const PUN = `/organizations/${H}/residential/attendance`;
  await call("GET", `${PUN}/establishments/${L}/codes`, adminH.token);
  const week = (await call("GET", `${PUN}/establishments/${L}/codes`, adminH.token)).body.codes.current.weekStart as string;
  const PIN = (await call("POST", `${PUN}/establishments/${L}/codes/print`, adminH.token, { weekStart: week })).body.print.pin as string;
  for (const w of [w1, w2]) await call("PUT", `${PUN}/me/consent`, w.token, { version: "geo-1", accept: true });
  const punch = (w: P, type: string, extra: Json = {}) => call("POST", `${PUN}/me/punch`, w.token, { clientEventId: randomUUID(), shiftId: S1, type, method: "pin", pin: PIN, location: INSIDE, ...extra });
  const alerts = async () => (await q<{ kind: string; punch_id: string; owm: string }>(`SELECT kind, punch_id, organization_worker_membership_id owm FROM attendance_alerts WHERE organization_id=$1 AND kind='activity_after_punch_out'`, [H])).rows;
  const adminAlertNotes = async () => (await q<{ n: number }>(`SELECT count(*)::int n FROM notifications n JOIN attendance_alerts a ON a.id = n.related_entity_id WHERE n.user_id=$1 AND n.notification_type='ATTENDANCE_ALERT' AND a.kind='activity_after_punch_out'`, [adminH.userId])).rows[0].n;
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const mine = async (w: P, o = H) => ((await call("GET", `${AS(o)}/me`, w.token)).body.residents ?? []) as Json[];
  const rlsCount = async (w: P, o = H) => {
    await rtClient.query("BEGIN");
    await rtClient.query(`SELECT set_config('app.current_user_id',$1,true), set_config('app.current_org_id',$2,true), set_config('app.is_superadmin','false',true)`, [w.userId, o]);
    try { return (await rtClient.query(`SELECT count(*)::int n FROM care_recipients`)).rows[0].n as number; } finally { await rtClient.query("ROLLBACK"); }
  };
  const act = (w: P, r: string, extra: Json = {}, shiftId = S1, o = H) => call("POST", `/organizations/${o}/shifts/${shiftId}/care-events`, w.token, { typeCode: "MOOD", careRecipientId: r, payload: { mood: "Tranquilo" }, ...extra });
  const direct = async (w: P, r: string, occurredAt: string, clientEventId: string | null, owm = w.owm) => {
    await rtClient.query("BEGIN");
    await rtClient.query(`SELECT set_config('app.current_user_id',$1,true), set_config('app.current_org_id',$2,true), set_config('app.is_superadmin','false',true)`, [w.userId, H]);
    try {
      await rtClient.query(`INSERT INTO care_events (organization_id, shift_id, care_recipient_id, organization_worker_membership_id, care_event_type_id, client_event_id, occurred_at)
        SELECT $1,$2,$3,$4,id,$5,$6 FROM care_event_types WHERE code='MOOD'`, [H, S1, r, owm, clientEventId, occurredAt]);
      return "OK";
    } catch (e) { return (e as Error).message; } finally { await rtClient.query("ROLLBACK"); }
  };
  const famNotes = async () => (await q<{ n: number }>(`SELECT count(*)::int n FROM notifications WHERE user_id=$1 AND notification_type='NEW_CARE_EVENT'`, [fam.userId])).rows[0].n;

  const notes = async (f: P, eventId?: string) => (await q<{ n: number }>(`SELECT count(*)::int n FROM notifications WHERE user_id=$1 AND notification_type='NEW_CARE_EVENT' AND ($2::uuid IS NULL OR related_entity_id=$2)`, [f.userId, eventId ?? null])).rows[0].n;


  const form = () => sharp({ create: { width: 400, height: 500, channels: 3, background: "#ffffff" } }).jpeg().toBuffer();
  const consent = async (o: string, admin: P, rec: string, type: string) => call("POST", `/organizations/${o}/care-recipients/${rec}/photo-consents?type=${type}&signerRole=LEGAL_REPRESENTATIVE`, admin.token, await form(), "image/jpeg");
  const elig = (w: P, r: string, shiftId = S1, o = H) => call("GET", `/organizations/${o}/shifts/${shiftId}/photo-eligibility?careRecipientId=${r}`, w.token);
  let n = 0;
  const upload = async (w: P, ev: string, o = H) => call("POST", `/organizations/${o}/care-events/${ev}/photo`, w.token, await jpeg(n++));
  const image = (who: P, id: string, o = H) => call("GET", `/organizations/${o}/activity-photos/${id}/image`, who.token);

  // Consentimientos (capturar y compartir) de R1; R4 sin consentimiento; la familia autoriza recibir fotos.
  const c1 = await consent(H, adminH, R1, "PHOTO_CAPTURE"), c2 = await consent(H, adminH, R1, "PHOTO_SHARE_FAMILY");
  const rcpt = await call("PUT", `/organizations/${H}/care-recipients/${R1}/photo-receipt`, fam.token, { decision: "accepted", textVersion: "autorizacion-v1" });
  check("F0. Lo existente funciona en un hogar: consentimientos de captura y de compartir, y la autorización de la familia",
    c1.status === 201 && c2.status === 201 && rcpt.status === 200, [c1.status, c1.body.error, c2.status, rcpt.status, rcpt.body.error]);

  // ---- Elegibilidad por residente ------------------------------------------------------------------------------------------
  const eNo = await elig(w1, R1);
  await punch(w1, "in");
  const eYes = await elig(w1, R1), eNoConsent = await elig(w1, R4), eOther = await elig(w1, R2), eBad = await call("GET", `/organizations/${H}/shifts/${S1}/photo-eligibility?careRecipientId=x`, w1.token);
  check("F1. Elegibilidad por residente: sin sesión, no (404); con sesión, sí para su residente con consentimiento; no para el que no lo tiene; nada para un residente ajeno; identificador inválido 400",
    eNo.status === 404 && eYes.status === 200 && eYes.body.canAttach === true && eNoConsent.status === 200 && eNoConsent.body.canAttach === false
    && eOther.status === 404 && eBad.status === 400 && JSON.stringify(eYes.body) === '{"canAttach":true}',
    { eNo: eNo.status, eYes: [eYes.status, eYes.body], eNoConsent: [eNoConsent.status, eNoConsent.body], eOther: eOther.status, eBad: eBad.status });

  // ---- Subida durante la sesión ------------------------------------------------------------------------------------------
  const a1 = await act(w1, R1, { typeCode: "NOTE", payload: undefined, note: "Paseo por el patio" });
  const a1b = a1.status === 201 ? a1 : await act(w1, R1);
  const ev1 = a1b.body.event?.id as string;
  const up1 = await upload(w1, ev1);
  const photoId = up1.body.photo?.id as string;
  const again = await upload(w1, ev1);
  const meta = await sharp((await image(adminH, photoId)).bytes).metadata();
  check("F2. Durante la sesión, la cuidadora adjunta la foto a la actividad de su residente; con el consentimiento de compartir se envía a la familia; una sola foto por actividad; la imagen sale sin EXIF",
    up1.status === 201 && up1.body.photo?.sharedWithFamily === true && again.status === 409 && !meta.exif,
    { up1: [up1.status, up1.body.error, up1.body.photo?.sharedWithFamily], again: [again.status, again.body.error], exif: !!meta.exif });
  const a4 = await act(w1, R4);
  const up4 = await upload(w1, a4.body.event?.id);
  check("F3. Sin consentimiento de captura vigente, no hay foto (PHOTO_CONSENT_REQUIRED)", a4.status === 201 && up4.status >= 400 && up4.status < 500 && /CONSENT/.test(String(up4.body.error)),
    [a4.status, up4.status, up4.body.error]);
  await punch(w2, "in");
  const a2 = await act(w2, R2);
  const upForeign = await upload(w1, a2.body.event?.id);
  check("F4. No puede adjuntar fotos a actividades de otra persona ni de residentes no asignados", a2.status === 201 && upForeign.status >= 400 && upForeign.status < 500,
    [a2.status, upForeign.status, upForeign.body.error]);

  // ---- La familia autorizada la ve; aviso; revisión --------------------------------------------------------------------------
  const tl = await call("GET", `/organizations/${H}/care-recipients/${R1}/timeline`, fam.token);
  const item = ((tl.body.items ?? []) as Json[]).find((i) => i.id === ev1);
  const famImg = await image(fam, photoId), noPhotosImg = await image(famNoPhotos, photoId), r2Img = await image(famR2, photoId);
  const tlNo = await call("GET", `/organizations/${H}/care-recipients/${R1}/timeline`, famNoPhotos.token);
  const itemNo = ((tlNo.body.items ?? []) as Json[]).find((i) => i.id === ev1);
  check("F5. La familia autorizada ve la foto en el historial de su residente (imagen JPEG privada); quien no tiene permiso de fotos o es de otro residente, no",
    item?.photo?.visible === true && item?.photo?.reference === photoId && famImg.status === 200 && /image\/jpeg/.test(famImg.type)
    && noPhotosImg.status === 404 && r2Img.status === 404 && itemNo?.photo?.reference === undefined,
    { item: item?.photo, famImg: [famImg.status, famImg.type], noPhotosImg: noPhotosImg.status, r2Img: r2Img.status, itemNo: itemNo?.photo });
  check("F6. La familia recibe el aviso de la actividad una sola vez (183)", await notes(fam, ev1) === 1 && await notes(famR2, ev1) === 0, [await notes(fam, ev1)]);
  const list = await call("GET", `/organizations/${H}/activity-photos`, adminH.token);
  const cgList = await call("GET", `/organizations/${H}/activity-photos`, w1.token);
  check("F7. La administración la ve en la revisión de fotos (con las reglas de siempre); el cuidador no tiene esa lista",
    list.status === 200 && JSON.stringify(list.body).includes(photoId) && cgList.status >= 400, [list.status, cgList.status]);

  // ---- Después de la salida: sin fotos nuevas ---------------------------------------------------------------------------------
  const a5 = await act(w1, R1);
  const offAt = new Date().toISOString();
  await new Promise((r) => setTimeout(r, 1200));
  await punch(w1, "out");
  const upAfter = await upload(w1, a5.body.event?.id);
  const late = await act(w1, R1, { clientEventId: randomUUID(), occurredAt: offAt });
  const upLate = await upload(w1, late.body.event?.id);
  const eAfter = await elig(w1, R1);
  check("F8. Después de ponchar la salida: ni foto en una actividad anterior, ni en una sincronizada tarde, ni elegibilidad",
    a5.status === 201 && upAfter.status >= 400 && upAfter.status < 500 && late.status === 201 && upLate.status >= 400 && upLate.status < 500 && eAfter.status === 404,
    { upAfter: [upAfter.status, upAfter.body.error], late: late.status, upLate: [upLate.status, upLate.body.error], eAfter: eAfter.status });

  // ---- Salida y nueva entrada: lo de la sesión anterior no admite foto ---------------------------------------------------------
  await punch(w1, "in");
  await new Promise((r) => setTimeout(r, 300));
  const prevAt = new Date().toISOString();
  await new Promise((r) => setTimeout(r, 1200));
  await punch(w1, "out"); await punch(w1, "in");
  const re = await act(w1, R1, { clientEventId: randomUUID(), occurredAt: prevAt });
  const upRe = await upload(w1, re.body.event?.id);
  const reLive = await act(w1, R1);
  const upReLive = await upload(w1, reLive.body.event?.id);
  const reAlert = (await q(`SELECT 1 FROM attendance_alerts WHERE organization_id=$1 AND kind='activity_after_punch_out'`, [H])).rows.length;
  check("F8b. Tras salida y nueva entrada, una actividad de la sesión anterior queda como tardía (alerta) y no admite foto; las de la sesión nueva sí",
    re.status === 201 && upRe.status >= 400 && upRe.status < 500 && reLive.status === 201 && upReLive.status === 201 && reAlert >= 2,
    { re: re.status, upRe: [upRe.status, upRe.body.error], upReLive: [upReLive.status, upReLive.body.error], reAlert });
  await punch(w1, "out");

  // ---- Interruptor apagado; hogar sin ponches -------------------------------------------------------------------------------
  await punch(w1, "in");
  await q(`UPDATE organization_features SET enabled=false WHERE organization_id=$1 AND feature_code='ACTIVITY_PHOTOS'`, [H]);
  const a6 = await act(w1, R1);
  const upOff = await upload(w1, a6.body.event?.id), eOff = await elig(w1, R1);
  await q(`UPDATE organization_features SET enabled=true WHERE organization_id=$1 AND feature_code='ACTIVITY_PHOTOS'`, [H]);
  check("F9. Con ACTIVITY_PHOTOS apagado no hay fotos en el hogar", upOff.status >= 400 && upOff.status < 500 && eOff.status >= 400 && eOff.status < 500, [upOff.status, eOff.status]);
  const e3 = await elig(w3, R3, S3, H3);
  check("F10. Hogar sin el interruptor de fotos: nada cambia (no hay fotos)", e3.status >= 400 && e3.status < 500, e3.status);

  // ---- Agencia sin cambios -------------------------------------------------------------------------------------------------
  const adminA = await person(A, "admin-a", ["ORGANIZATION_ADMIN"]), wA = await person(A, "wa", ["WORKER"], true);
  const rA = (await q<{ id: string }>(`INSERT INTO care_recipients (organization_id,first_name,last_name,status) VALUES ($1,'Cliente','Agencia','active') RETURNING id`, [A])).rows[0].id;
  await consent(A, adminA, rA, "PHOTO_CAPTURE");
  const aShift = await call("POST", `/organizations/${A}/shifts`, adminA.token, { careRecipientId: rA, scheduledStart: new Date(Date.now() - 600_000).toISOString(), scheduledEnd: new Date(Date.now() + 7_200_000).toISOString() });
  const aId = aShift.body.shift?.id ?? aShift.body.id;
  await q(`INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, care_recipient_id, response_status, responded_at) VALUES ($1,$2,$3,$4,'accepted',now())`, [A, aId, wA.owm, rA]);
  await call("POST", `/organizations/${A}/shifts/${aId}/check-in`, wA.token, { verificationMethodCode: "CAREGIVER_SESSION" });
  const aElig = await call("GET", `/organizations/${A}/shifts/${aId}/photo-eligibility`, wA.token);
  const eA = await act(wA, rA, {}, aId, A);
  const upA = await upload(wA, eA.body.event?.id, A);
  check("F11. Agencia sin cambios: elegibilidad por turno y foto como siempre", aElig.status === 200 && aElig.body.canAttach === true && eA.status === 201 && upA.status === 201,
    [aElig.status, aElig.body, eA.status, upA.status, upA.body.error]);

  // ---- Reversión -----------------------------------------------------------------------------------------------------------
  const a7 = await act(w1, R1);
  let rb = "OK";
  try { await db.query(readFileSync(join(process.cwd(), "ops", "184_residential_activity_photos.rollback.sql"), "utf8")); }
  catch (e) { await db.query("ROLLBACK").catch(() => undefined); rb = (e as Error).message; }
  const upRb = await upload(w1, a7.body.event?.id);
  const famAfterRb = await image(fam, photoId);
  check("R1. La reversión vuelve a rechazar fotos nuevas en el hogar y conserva las ya enviadas (la familia la sigue viendo)",
    rb === "OK" && upRb.status >= 400 && upRb.status < 500 && famAfterRb.status === 200 && (await q(`SELECT 1 FROM schema_migrations WHERE filename='184_residential_activity_photos.sql'`)).rows.length === 0,
    { rb, upRb: upRb.status, famAfterRb: famAfterRb.status });
  check("Z1. Nunca un 500 en todo el recorrido", errors500.length === 0, errors500);

  server.close(); await pool.end(); await rtClient.end(); await db.end();
  await srv.query(`DROP DATABASE ${dbName} WITH (FORCE)`); await srv.end();
}

main().then(() => {
  const failed = results.filter((r) => !r.pass);
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.check}${r.pass ? "" : `\n      ${r.detail.slice(0, 1500)}`}`);
  console.log(`\n${results.length - failed.length}/${results.length} comprobaciones superadas`);
  process.exit(failed.length ? 1 : 0);
}).catch((e) => { for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.check}${r.pass ? "" : `\n      ${r.detail.slice(0, 1500)}`}`); console.error(e); process.exit(1); });
