/**
 * 182 · Hogares: con HOGAR_PONCHES, ver a los residentes asignados y registrar actividades exige una sesión de
 * asistencia abierta. Datos FICTICIOS, base PROPIA desechable, aplicación real por HTTP como app_runtime.
 * Cubre: antes de la entrada, con la sesión abierta, después de la salida (API, RLS e inserción directa), pausa,
 * volver a ponchar la entrada, sincronización legítima sin conexión (dentro de la sesión) y la que no lo es (después de
 * la salida, antes de la entrada, sin identificador del teléfono, de otra persona), reenvío idempotente, historial
 * conservado (autora, administración y familia), hogar sin ponches, agencia sin cambios, aislamiento y reversión.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db>
 */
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

async function main() {
  const srv = new pg.Client({ connectionString: serverUrl }); await srv.connect();
  const dbName = `etnara_182_${randomBytes(4).toString("hex")}`;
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

  const { hashPassword } = await import("../src/security/password.js");
  const { createApp } = await import("../src/app.js");
  const { pool } = await import("../src/config/db.js");
  const { resetFeatureWriteLimitForTests } = await import("../src/middleware/featureWriteLimit.js").catch(() => ({ resetFeatureWriteLimitForTests: () => undefined }));
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const errors500: string[] = [];
  const call = async (method: string, path: string, token: string, body?: Json) => {
    (resetFeatureWriteLimitForTests as () => void)();
    const res = await realFetch(base + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json: Json = {}; try { json = JSON.parse(text); } catch { /* vacío */ }
    if (res.status >= 500) errors500.push(`${method} ${path} ${res.status} ${json.error ?? ""}`);
    return { status: res.status, body: json };
  };
  const password = randomBytes(18).toString("hex");
  const hash = await hashPassword(password);
  const tag = randomUUID().slice(0, 8).toLowerCase();
  const org = async (n: string, t: string) => (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,$2,'active') RETURNING id`, [n, t])).rows[0].id;
  const bls = (await q<{ id: string }>(`SELECT id FROM credential_types ORDER BY code LIMIT 1`)).rows[0].id;
  type P = { userId: string; token: string; owm?: string };
  const person = async (orgId: string, key: string, roles: string[], worker = false): Promise<P> => {
    const email = `s182-${key}-${tag}@example.invalid`;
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
  const H = await org(`Hogar 182 ${tag}`, "RESIDENTIAL_CARE_HOME"), H3 = await org(`Hogar 182 Sin Ponches ${tag}`, "RESIDENTIAL_CARE_HOME");
  const A = await org(`Agencia 182 ${tag}`, "HOME_CARE_AGENCY");
  for (const o of [H, H3, A]) {
    const rs = (await q<{ id: string }>(`INSERT INTO requirement_sets (organization_id,name) VALUES ($1,'Ficticia') RETURNING id`, [o])).rows[0].id;
    await q(`INSERT INTO requirements (requirement_set_id,credential_type_id,is_mandatory,requires_organization_review) VALUES ($1,$2,true,false)`, [rs, bls]);
    await q(`INSERT INTO organization_care_event_types (organization_id,care_event_type_id,is_enabled) SELECT $1,id,true FROM care_event_types WHERE code IN ('MOOD','MEAL','NOTE') ON CONFLICT DO NOTHING`, [o]);
  }
  const feature = async (o: string, f: string) => q(`INSERT INTO organization_features (organization_id, feature_code, enabled) VALUES ($1,$2,true)`, [o, f]);
  for (const f of ["HOGAR_CALENDARIO", "HOGAR_ASIGNACIONES", "HOGAR_PONCHES"]) await feature(H, f);
  for (const f of ["HOGAR_CALENDARIO", "HOGAR_ASIGNACIONES"]) await feature(H3, f);
  const loc = async (o: string, n: string) => (await q<{ id: string }>(`INSERT INTO locations (organization_id,name) VALUES ($1,$2) RETURNING id`, [o, n])).rows[0].id;
  const L = await loc(H, "Casa 182"), L3 = await loc(H3, "Casa 182 Tres");
  await q("BEGIN"); await q(`SELECT set_config('app.residential_change_reason','Centro ficticio de la prueba',true)`);
  await q(`UPDATE establishment_settings SET geofence_latitude=$2, geofence_longitude=$3, geofence_radius_m=100 WHERE location_id=$1`, [L, CENTER.lat, CENTER.lng]); await q("COMMIT");
  const tech = async (l: string) => (await q<{ room_id: string }>(`SELECT room_id FROM establishment_technical_rooms WHERE location_id=$1`, [l])).rows[0].room_id;
  const resident = async (o: string, l: string, n: string) => (await q<{ id: string }>(`INSERT INTO care_recipients (organization_id,location_id,first_name,last_name,status) VALUES ($1,$2,$3,'Ficticio','active') RETURNING id`, [o, l, n])).rows[0].id;
  const R1 = await resident(H, L, "Rosa"), R2 = await resident(H, L, "Ramón"), R3 = await resident(H3, L3, "Rita");
  const adminH = await person(H, "admin-h", ["ORGANIZATION_ADMIN"]), adminH3 = await person(H3, "admin-h3", ["ORGANIZATION_ADMIN"]);
  const w1 = await person(H, "w1", ["WORKER"], true), w2 = await person(H, "w2", ["WORKER"], true), w3 = await person(H3, "w3", ["WORKER"], true);
  const fam = await person(H, "fam", ["FAMILY"]);
  await q(`INSERT INTO family_relationships (user_id,organization_id,care_recipient_id,relationship_type,status,can_receive_notifications) VALUES ($1,$2,$3,'hija','active',true)`, [fam.userId, H, R1]);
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
  await call("POST", `${AS(H)}/shifts/${S1}/residents`, adminH.token, { membershipId: w1.owm, careRecipientIds: [R1] });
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

  // ---- Antes de la entrada ---------------------------------------------------------------------------------------------
  const pre = await mine(w1), preRls = await rlsCount(w1), preAct = await act(w1, R1), preDirect = await direct(w1, R1, new Date().toISOString(), randomUUID());
  check("G1. Asignada en un turno en curso pero sin ponchar la entrada: no ve a sus residentes (API y RLS) ni registra actividades (409 ATTENDANCE_SESSION_REQUIRED; tampoco por la base)",
    pre.length === 0 && preRls === 0 && preAct.status === 409 && preAct.body.error === "ATTENDANCE_SESSION_REQUIRED" && /row-level security/.test(preDirect),
    { pre, preRls, preAct: [preAct.status, preAct.body.error], preDirect });

  // ---- Sesión abierta --------------------------------------------------------------------------------------------------
  const in1 = await punch(w1, "in");
  const open = await mine(w1), openRls = await rlsCount(w1);
  const live = await act(w1, R1, { clientEventId: randomUUID(), occurredAt: new Date().toISOString() });
  const liveNoTime = await act(w1, R1);
  const other = await act(w1, R2);
  check("G2. Con la sesión abierta: ve solo a su residente asignado (API y RLS) y registra actividades (con y sin la hora del teléfono); un residente ajeno, no",
    in1.status === 201 && open.length === 1 && open[0].careRecipientId === R1 && openRls === 1 && live.status === 201 && liveNoTime.status === 201
    && other.status === 404, { in1: [in1.status, in1.body.error], open, openRls, live: [live.status, live.body.error], liveNoTime: liveNoTime.status, other: other.status });
  const br = await punch(w1, "break_start");
  const duringBreak = await act(w1, R1);
  await punch(w1, "break_end");
  check("G3. Una pausa no cierra la sesión: sigue viendo a sus residentes y registrando", br.status === 201 && duringBreak.status === 201 && (await mine(w1)).length === 1,
    [br.status, br.body.error, duringBreak.status]);

  // ---- Fuera de línea durante la sesión; después, la salida -----------------------------------------------------------
  const offlineId = randomUUID(), offlineAt = new Date().toISOString();
  await new Promise((r) => setTimeout(r, 1500));
  const out1 = await punch(w1, "out");
  await new Promise((r) => setTimeout(r, 300));
  const after = await mine(w1), afterRls = await rlsCount(w1), afterList = await call("GET", `/organizations/${H}/care-recipients`, w1.token);
  const afterAct = await act(w1, R1), afterActTimed = await act(w1, R1, { clientEventId: randomUUID(), occurredAt: new Date().toISOString() });
  const afterDirect = await direct(w1, R1, new Date().toISOString(), randomUUID());
  check("G4. Después de ponchar la salida (validada): deja de ver a sus residentes (API, lista y RLS) y no registra actividades nuevas (API ni base)",
    out1.status === 201 && out1.body.punch?.validation?.initial === "validated" && after.length === 0 && afterRls === 0
    && !((afterList.body.recipients ?? []) as Json[]).some((x) => x.id === R1) && afterAct.status === 409 && afterAct.body.error === "ATTENDANCE_SESSION_REQUIRED"
    && afterActTimed.status === 409 && /row-level security/.test(afterDirect),
    { out1: [out1.status, out1.body.punch?.validation], after, afterRls, afterAct: [afterAct.status, afterAct.body.error], afterActTimed: afterActTimed.status, afterDirect });

  const notesBeforeSync = await famNotes();
  const sync = await act(w1, R1, { clientEventId: offlineId, occurredAt: offlineAt });
  const syncAgain = await act(w1, R1, { clientEventId: offlineId, occurredAt: offlineAt });
  const syncRow = (await q<{ occurred_at: Date; owm: string }>(`SELECT occurred_at, organization_worker_membership_id owm FROM care_events WHERE id=$1`, [sync.body.event?.id])).rows[0];
  check("G5. Sincronización legítima: una actividad registrada sin conexión durante la sesión y enviada después de la salida se acepta con su hora y su autora; el reenvío no duplica; no genera avisos nuevos a la familia",
    sync.status === 201 && syncAgain.status === 200 && syncAgain.body.event?.id === sync.body.event?.id && syncRow?.owm === w1.owm
    && Math.abs(new Date(syncRow.occurred_at).getTime() - new Date(offlineAt).getTime()) < 1000 && await famNotes() === notesBeforeSync,
    { sync: [sync.status, sync.body.error], syncAgain: syncAgain.status, syncRow });
  const al = await alerts(), alNotes = await adminAlertNotes();
  const sync2 = await act(w1, R1, { clientEventId: randomUUID(), occurredAt: offlineAt });
  const al2 = await alerts();
  check("G5b. Control: la actividad llegada con la sesión cerrada genera UNA alerta «actividad después de la salida» ligada a esa salida y avisa a la administración; otra más de la misma sesión no duplica la alerta; las registradas con la sesión abierta, ninguna",
    al.length === 1 && al[0].punch_id === out1.body.punch?.id && al[0].owm === w1.owm && alNotes === 1 && sync2.status === 201 && al2.length === 1 && await adminAlertNotes() === 1,
    { al, alNotes, sync2: sync2.status, al2 });
  const lateSync = await act(w1, R1, { clientEventId: randomUUID(), occurredAt: new Date().toISOString() });
  const beforeIn = await act(w1, R1, { clientEventId: randomUUID(), occurredAt: ago(30) });
  const noClientId = await act(w1, R1, { occurredAt: offlineAt });
  const forged = await direct(w1, R2, offlineAt, randomUUID(), w2.owm);
  const forgedOwn = await direct(w1, R2, offlineAt, randomUUID());
  check("G6. No es sincronización legítima: hora posterior a la salida, anterior a la entrada, sin identificador del teléfono, a nombre de otra persona o de un residente no asignado",
    lateSync.status === 409 && beforeIn.status === 409 && noClientId.status === 409 && /row-level security/.test(forged) && /row-level security/.test(forgedOwn),
    { lateSync: [lateSync.status, lateSync.body.error], beforeIn: [beforeIn.status, beforeIn.body.error], noClientId: [noClientId.status, noClientId.body.error], forged, forgedOwn });

  // ---- Historial conservado ----------------------------------------------------------------------------------------------
  const ids = [live.body.event?.id, liveNoTime.body.event?.id, duringBreak.body.event?.id, sync.body.event?.id, sync2.body.event?.id];
  const adminList = await call("GET", `/organizations/${H}/care-recipients/${R1}/care-events`, adminH.token);
  const tl = await call("GET", `/organizations/${H}/care-recipients/${R1}/timeline`, fam.token);
  const ownRead = await (async () => {
    await rtClient.query("BEGIN");
    await rtClient.query(`SELECT set_config('app.current_user_id',$1,true), set_config('app.current_org_id',$2,true), set_config('app.is_superadmin','false',true)`, [w1.userId, H]);
    try { return (await rtClient.query(`SELECT count(*)::int n FROM care_events WHERE id = ANY($1)`, [ids])).rows[0].n as number; } finally { await rtClient.query("ROLLBACK"); }
  })();
  const adminIds = ((adminList.body.events ?? adminList.body.careEvents ?? []) as Json[]).map((e) => e.id);
  const tlIds = ((tl.body.items ?? []) as Json[]).map((i) => i.id);
  check("G7. Las actividades ya registradas se conservan: las ve la administración, la familia y su autora (después de la salida)",
    ids.every((id) => adminIds.includes(id)) && ids.every((id) => tlIds.includes(id)) && ownRead === 5 && (await q(`SELECT 1 FROM care_events WHERE id = ANY($1)`, [ids])).rows.length === 5,
    { adminStatus: adminList.status, adminIds: adminIds.length, tl: tl.status, tlIds: tlIds.length, ownRead });

  // ---- Volver a ponchar la entrada --------------------------------------------------------------------------------------
  const in2 = await punch(w1, "in");
  const again = await mine(w1), againAct = await act(w1, R1);
  check("G8. Puede volver a ponchar la entrada: vuelve a ver a su residente y a registrar actividades (su asignación sigue vigente)",
    in2.status === 201 && again.length === 1 && againAct.status === 201, [in2.status, in2.body.error, again.length, againAct.status, againAct.body.error]);
  // Salida y nueva entrada: una actividad de la sesión ANTERIOR enviada ahora sigue siendo tardía.
  await new Promise((r) => setTimeout(r, 300));
  const prevAt = new Date().toISOString();
  await new Promise((r) => setTimeout(r, 1200));
  const out2 = await punch(w1, "out");
  const in3 = await punch(w1, "in");
  const notesBeforeRe = await famNotes();
  const reSync = await act(w1, R1, { clientEventId: randomUUID(), occurredAt: prevAt });
  const reNoId = await act(w1, R1, { occurredAt: prevAt });
  const reAlerts = (await alerts()).filter((x) => x.punch_id === out2.body.punch?.id);
  const notesAfterRe = await famNotes();
  const reLive = await act(w1, R1);
  check("G8b. Salida y nueva entrada: una actividad con hora de la sesión anterior sigue siendo un registro tardío (solo con el identificador del teléfono), genera la alerta de esa salida y no avisa a la familia; las de la sesión nueva, normales",
    out2.status === 201 && in3.status === 201 && reSync.status === 201 && reNoId.status === 409 && reAlerts.length === 1 && notesAfterRe === notesBeforeRe
    && reLive.status === 201 && (await alerts()).length === 2,
    { out2: out2.status, in3: in3.status, reSync: [reSync.status, reSync.body.error], reNoId: [reNoId.status, reNoId.body.error], reAlerts, alerts: (await alerts()).length });
  const w2pre = await mine(w2), w2in = await punch(w2, "in"), w2post = await mine(w2);
  check("G9. Cada persona con su propia sesión: la entrada de una no abre la de otra", w2pre.length === 0 && w2in.status === 201 && w2post.length === 1 && w2post[0].careRecipientId === R2,
    { w2pre, w2in: w2in.status, w2post });

  // ---- Sin cambios fuera de los hogares con ponches ----------------------------------------------------------------------
  const h3 = await mine(w3, H3), h3Act = await act(w3, R3, {}, S3, H3);
  check("G10. Hogar sin HOGAR_PONCHES: sin ponches ve a sus residentes y registra como antes", h3.length === 1 && h3Act.status === 201, [h3.length, h3Act.status, h3Act.body.error]);
  const adminA = await person(A, "admin-a", ["ORGANIZATION_ADMIN"]), wA = await person(A, "wa", ["WORKER"], true);
  const rA = (await q<{ id: string }>(`INSERT INTO care_recipients (organization_id,first_name,last_name,status) VALUES ($1,'Cliente','Agencia','active') RETURNING id`, [A])).rows[0].id;
  const aShift = await call("POST", `/organizations/${A}/shifts`, adminA.token, { careRecipientId: rA, scheduledStart: new Date(Date.now() - 600_000).toISOString(), scheduledEnd: new Date(Date.now() + 7_200_000).toISOString() });
  const aId = aShift.body.shift?.id ?? aShift.body.id;
  await q(`INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, care_recipient_id, response_status, responded_at) VALUES ($1,$2,$3,$4,'accepted',now())`, [A, aId, wA.owm, rA]);
  const aNo = await act(wA, rA, {}, aId, A);
  const aCi = await call("POST", `/organizations/${A}/shifts/${aId}/check-in`, wA.token, { verificationMethodCode: "CAREGIVER_SESSION" });
  const aOk = await act(wA, rA, {}, aId, A);
  check("G11. Agencia sin cambios: sin «Comenzar turno» responde NO_ACTIVE_VISIT como siempre; con él, registra",
    aShift.status === 201 && aNo.status === 409 && aNo.body.error === "NO_ACTIVE_VISIT" && aCi.status === 201 && aOk.status === 201, [aShift.status, aNo.status, aNo.body.error, aCi.status, aOk.status]);
  const cross = await call("GET", `${AS(H3)}/me`, w1.token);
  check("G12. Aislamiento: la sesión de un hogar no da acceso en otro (403/404, nunca residentes)", cross.status >= 400 && cross.status < 500, cross.status);

  // ---- Límite: después del fin programado del turno no hay sincronización tardía -------------------------------------------
  const S4 = await shift(H, L, -60, 240, [w2]);
  await call("POST", `${AS(H)}/shifts/${S4}/residents`, adminH.token, { membershipId: w2.owm, careRecipientIds: [R2] });
  const in4 = await punch(w2, "in", { shiftId: S4 });
  await new Promise((r) => setTimeout(r, 300));
  const at4 = new Date().toISOString();
  await new Promise((r) => setTimeout(r, 300));
  const out4 = await punch(w2, "out", { shiftId: S4 });
  await q(`ALTER TABLE shifts DISABLE TRIGGER USER`);
  await q(`UPDATE shifts SET scheduled_end = now() - interval '1 minute' WHERE id = $1`, [S4]);
  await q(`ALTER TABLE shifts ENABLE TRIGGER USER`);
  const ended = await act(w2, R2, { clientEventId: randomUUID(), occurredAt: at4 }, S4);
  check("G13. Límite: terminado el turno programado, ni siquiera una actividad de dentro de la sesión se acepta",
    in4.status === 201 && out4.status === 201 && ended.status >= 400 && ended.status < 500, [in4.status, out4.status, ended.status, ended.body.error]);

  // ---- Reversión -----------------------------------------------------------------------------------------------------------
  await punch(w1, "out");
  const beforeRb = (await mine(w1)).length;
  const RB = readFileSync(join(process.cwd(), "ops", "182_residential_activity_session_gate.rollback.sql"), "utf8");
  let refused = "applied";
  try { await db.query(RB); } catch (e) { await db.query("ROLLBACK").catch(() => undefined); refused = (e as Error).message; }
  const alertsKept = (await alerts()).length;
  // Datos ficticios de la base desechable: sin alertas de la 182, la reversión procede.
  await q(`DELETE FROM notifications WHERE related_entity_id IN (SELECT id FROM attendance_alerts WHERE kind='activity_after_punch_out')`);
  await q(`ALTER TABLE attendance_alerts DISABLE TRIGGER USER`);
  await q(`DELETE FROM attendance_alerts WHERE kind='activity_after_punch_out'`);
  await q(`ALTER TABLE attendance_alerts ENABLE TRIGGER USER`);
  let rb = "OK";
  try { await db.query(RB); }
  catch (e) { await db.query("ROLLBACK").catch(() => undefined); rb = (e as Error).message; }
  const afterRb = (await mine(w1)).length;
  const kept = (await q(`SELECT 1 FROM care_events WHERE id = ANY($1)`, [ids])).rows.length;
  check("R1. La reversión se niega mientras haya alertas de la 182 (no las borra); sin ellas, deja el acceso como en la 176 y no borra actividades ni ponches",
    /ROLLBACK_182_REFUSED/.test(refused) && alertsKept === 2 && rb === "OK" && beforeRb === 0 && afterRb === 1 && kept === 5 && (await q(`SELECT 1 FROM schema_migrations WHERE filename='182_residential_activity_session_gate.sql'`)).rows.length === 0,
    { refused, alertsKept, rb, beforeRb, afterRb, kept });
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
