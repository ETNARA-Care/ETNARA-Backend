/**
 * 183 · Hogares: aviso a la familia de cada actividad nueva (NEW_CARE_EVENT), con el sistema existente.
 * Datos FICTICIOS, base PROPIA desechable, aplicación real por HTTP como app_runtime.
 * Cubre: familiares autorizados (y no los que no reciben avisos, inactivos o de otro residente), sin duplicados
 * (reenvío y llamada repetida), sin aviso de una actividad sincronizada después de la salida, la función no sirve
 * para actividades ajenas ni antiguas, hogar sin ponches, agencia sin cambios, el cuidador no ve más relaciones,
 * aislamiento y reversión.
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
  const dbName = `etnara_183_${randomBytes(4).toString("hex")}`;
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
    const email = `s183-${key}-${tag}@example.invalid`;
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
  const H = await org(`Hogar 183 ${tag}`, "RESIDENTIAL_CARE_HOME"), H3 = await org(`Hogar 183 Sin Ponches ${tag}`, "RESIDENTIAL_CARE_HOME");
  const A = await org(`Agencia 183 ${tag}`, "HOME_CARE_AGENCY");
  for (const o of [H, H3, A]) {
    const rs = (await q<{ id: string }>(`INSERT INTO requirement_sets (organization_id,name) VALUES ($1,'Ficticia') RETURNING id`, [o])).rows[0].id;
    await q(`INSERT INTO requirements (requirement_set_id,credential_type_id,is_mandatory,requires_organization_review) VALUES ($1,$2,true,false)`, [rs, bls]);
    await q(`INSERT INTO organization_care_event_types (organization_id,care_event_type_id,is_enabled) SELECT $1,id,true FROM care_event_types WHERE code IN ('MOOD','MEAL','NOTE') ON CONFLICT DO NOTHING`, [o]);
  }
  const feature = async (o: string, f: string) => q(`INSERT INTO organization_features (organization_id, feature_code, enabled) VALUES ($1,$2,true)`, [o, f]);
  for (const f of ["HOGAR_CALENDARIO", "HOGAR_ASIGNACIONES", "HOGAR_PONCHES"]) await feature(H, f);
  for (const f of ["HOGAR_CALENDARIO", "HOGAR_ASIGNACIONES"]) await feature(H3, f);
  const loc = async (o: string, n: string) => (await q<{ id: string }>(`INSERT INTO locations (organization_id,name) VALUES ($1,$2) RETURNING id`, [o, n])).rows[0].id;
  const L = await loc(H, "Casa 183"), L3 = await loc(H3, "Casa 183 Tres");
  await q("BEGIN"); await q(`SELECT set_config('app.residential_change_reason','Centro ficticio de la prueba',true)`);
  await q(`UPDATE establishment_settings SET geofence_latitude=$2, geofence_longitude=$3, geofence_radius_m=100 WHERE location_id=$1`, [L, CENTER.lat, CENTER.lng]); await q("COMMIT");
  const tech = async (l: string) => (await q<{ room_id: string }>(`SELECT room_id FROM establishment_technical_rooms WHERE location_id=$1`, [l])).rows[0].room_id;
  const resident = async (o: string, l: string, n: string) => (await q<{ id: string }>(`INSERT INTO care_recipients (organization_id,location_id,first_name,last_name,status) VALUES ($1,$2,$3,'Ficticio','active') RETURNING id`, [o, l, n])).rows[0].id;
  const R1 = await resident(H, L, "Rosa"), R2 = await resident(H, L, "Ramón"), R3 = await resident(H3, L3, "Rita");
  const adminH = await person(H, "admin-h", ["ORGANIZATION_ADMIN"]), adminH3 = await person(H3, "admin-h3", ["ORGANIZATION_ADMIN"]);
  const w1 = await person(H, "w1", ["WORKER"], true), w2 = await person(H, "w2", ["WORKER"], true), w3 = await person(H3, "w3", ["WORKER"], true);
  const fam = await person(H, "fam", ["FAMILY"]), fam2 = await person(H, "fam2", ["FAMILY"]), famMuted = await person(H, "fam-muted", ["FAMILY"]);
  const famOff = await person(H, "fam-off", ["FAMILY"]), famR2 = await person(H, "fam-r2", ["FAMILY"]), fam3 = await person(H3, "fam3", ["FAMILY"]);
  const rel = (f: P, o: string, r: string, status: string, notify: boolean) => q(`INSERT INTO family_relationships (user_id,organization_id,care_recipient_id,relationship_type,status,can_receive_notifications) VALUES ($1,$2,$3,'hija',$4,$5)`, [f.userId, o, r, status, notify]);
  await rel(fam, H, R1, "active", true); await rel(fam2, H, R1, "active", true); await rel(famMuted, H, R1, "active", false);
  await rel(famOff, H, R1, "revoked", true); await rel(famR2, H, R2, "active", true); await rel(fam3, H3, R3, "active", true);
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

  const notes = async (f: P, eventId?: string) => (await q<{ n: number }>(`SELECT count(*)::int n FROM notifications WHERE user_id=$1 AND notification_type='NEW_CARE_EVENT' AND ($2::uuid IS NULL OR related_entity_id=$2)`, [f.userId, eventId ?? null])).rows[0].n;
  const callFn = async (w: P, o: string, eventId: string) => {
    await rtClient.query("BEGIN");
    await rtClient.query(`SELECT set_config('app.current_user_id',$1,true), set_config('app.current_org_id',$2,true), set_config('app.is_superadmin','false',true)`, [w.userId, o]);
    try { return (await rtClient.query(`SELECT public.app_residential_notify_family_care_event($1::uuid) n`, [eventId])).rows[0].n as number; }
    catch (e) { return (e as Error).message; } finally { await rtClient.query("COMMIT"); }
  };

  // ---- Avisos de una actividad nueva ---------------------------------------------------------------------------------------
  await punch(w1, "in");
  const id1 = randomUUID();
  const e1 = await act(w1, R1, { clientEventId: id1, occurredAt: new Date().toISOString() });
  const ev1 = e1.body.event?.id as string;
  check("N1. Hogar con ponches y sesión abierta: la actividad avisa una vez a cada familiar autorizado del residente; no al que no recibe avisos, al inactivo ni al familiar de otro residente",
    e1.status === 201 && await notes(fam, ev1) === 1 && await notes(fam2, ev1) === 1 && await notes(famMuted) === 0 && await notes(famOff) === 0 && await notes(famR2) === 0,
    { e1: [e1.status, e1.body.error], fam: await notes(fam, ev1), fam2: await notes(fam2, ev1), muted: await notes(famMuted), off: await notes(famOff), r2: await notes(famR2) });
  const replay = await act(w1, R1, { clientEventId: id1, occurredAt: new Date().toISOString() });
  const again = await callFn(w1, H, ev1);
  check("N2. Sin duplicados: el reenvío del mismo registro del teléfono y una segunda llamada no crean otro aviso",
    replay.status === 200 && again === 0 && await notes(fam, ev1) === 1 && await notes(fam2, ev1) === 1, { replay: replay.status, again });
  const e1b = await act(w1, R1, { payload: { mood: "Contento" } });
  check("N3. Cada actividad nueva tiene su aviso", e1b.status === 201 && await notes(fam) === 2 && await notes(fam2) === 2, [e1b.status, await notes(fam)]);

  // ---- Actividad sincronizada después de la salida: sin aviso -------------------------------------------------------------
  const offAt = new Date().toISOString();
  await new Promise((r) => setTimeout(r, 1200));
  await punch(w1, "out");
  const late = await act(w1, R1, { clientEventId: randomUUID(), occurredAt: offAt });
  const lateFn = late.body.event?.id ? await callFn(w1, H, late.body.event.id) : "sin evento";
  check("N4. Una actividad sincronizada después de la salida se guarda pero no se anuncia (ni llamando a la función)", late.status === 201 && lateFn === 0 && await notes(fam) === 2,
    { late: [late.status, late.body.error], lateFn, fam: await notes(fam) });

  // ---- La función no sirve para actividades ajenas ni antiguas -------------------------------------------------------------
  await punch(w2, "in");
  const e2 = await act(w2, R2);
  const ev2 = e2.body.event?.id as string;
  const before2 = await notes(famR2);
  await q(`DELETE FROM notifications WHERE related_entity_id=$1`, [ev2]);
  const foreign = await callFn(w1, H, ev2);
  await q(`ALTER TABLE care_events DISABLE TRIGGER USER`);
  await q(`UPDATE care_events SET created_at = now() - interval '10 minutes' WHERE id=$1`, [ev2]);
  await q(`ALTER TABLE care_events ENABLE TRIGGER USER`);
  const old = await callFn(w2, H, ev2);
  const otherOrg = await callFn(w2, H3, ev2);
  check("N5. La función solo avisa de una actividad propia, recién registrada y de la organización de la sesión (ajena, antigua u otra organización: nada)",
    e2.status === 201 && before2 === 1 && foreign === 0 && old === 0 && otherOrg === 0 && await notes(famR2) === 0, { e2: e2.status, before2, foreign, old, otherOrg });

  // ---- Concurrencia: llamadas simultáneas y envíos simultáneos del mismo registro -----------------------------------------
  const e9 = await act(w2, R2);
  const ev9 = e9.body.event?.id as string;
  await q(`DELETE FROM notifications WHERE related_entity_id=$1`, [ev9]);
  const conns = await Promise.all([0, 1, 2, 3].map(async () => { const c = new pg.Client({ connectionString: rt.toString() }); await c.connect(); return c; }));
  const par = await Promise.all(conns.map(async (c) => {
    await c.query("BEGIN");
    await c.query(`SELECT set_config('app.current_user_id',$1,true), set_config('app.current_org_id',$2,true), set_config('app.is_superadmin','false',true)`, [w2.userId, H]);
    const n = (await c.query(`SELECT public.app_residential_notify_family_care_event($1::uuid) n`, [ev9])).rows[0].n as number;
    await new Promise((r) => setTimeout(r, 200));
    await c.query("COMMIT");
    return n;
  }));
  for (const c of conns) await c.end();
  const sameId = randomUUID(), sameAt = new Date().toISOString();
  const twin = await Promise.all([0, 1, 2].map(() => act(w2, R2, { clientEventId: sameId, occurredAt: sameAt })));
  const twinIds = [...new Set(twin.map((x) => x.body.event?.id).filter(Boolean))];
  check("N9. Concurrencia: cuatro llamadas simultáneas crean un solo aviso por familiar; tres envíos simultáneos del mismo registro del teléfono dan una sola actividad y un solo aviso",
    par.reduce((a, b) => a + b, 0) === 1 && await notes(famR2, ev9) === 1 && twinIds.length === 1 && await notes(famR2, twinIds[0]) === 1 && twin.every((x) => x.status === 201 || x.status === 200),
    { par, ev9: await notes(famR2, ev9), twin: twin.map((x) => [x.status, x.body.error]), twinIds, twinNotes: twinIds[0] ? await notes(famR2, twinIds[0]) : null });

  // ---- Salida y nueva entrada: lo de la sesión anterior no se anuncia --------------------------------------------------------
  await punch(w1, "in");
  await new Promise((r) => setTimeout(r, 300));
  const prevAt = new Date().toISOString();
  await new Promise((r) => setTimeout(r, 1200));
  await punch(w1, "out"); await punch(w1, "in");
  const famBefore = await notes(fam);
  const re = await act(w1, R1, { clientEventId: randomUUID(), occurredAt: prevAt });
  const reFn = re.body.event?.id ? await callFn(w1, H, re.body.event.id) : "sin evento";
  const reLive = await act(w1, R1);
  check("N10. Tras salida y nueva entrada, una actividad de la sesión anterior se guarda pero no se anuncia (ni llamando a la función); las de la sesión nueva sí",
    re.status === 201 && reFn === 0 && reLive.status === 201 && await notes(fam) === famBefore + 1, { re: [re.status, re.body.error], reFn, reLive: reLive.status, fam: await notes(fam), famBefore });
  await punch(w1, "out");

  // ---- Fuera de los hogares con ponches ----------------------------------------------------------------------------------
  const e3 = await act(w3, R3, {}, S3, H3);
  check("N6. Hogar sin HOGAR_PONCHES: también avisa a la familia", e3.status === 201 && await notes(fam3, e3.body.event?.id) === 1, [e3.status, await notes(fam3)]);
  const adminA = await person(A, "admin-a", ["ORGANIZATION_ADMIN"]), wA = await person(A, "wa", ["WORKER"], true), famA = await person(A, "fam-a", ["FAMILY"]);
  const rA = (await q<{ id: string }>(`INSERT INTO care_recipients (organization_id,first_name,last_name,status) VALUES ($1,'Cliente','Agencia','active') RETURNING id`, [A])).rows[0].id;
  await rel(famA, A, rA, "active", true);
  const aShift = await call("POST", `/organizations/${A}/shifts`, adminA.token, { careRecipientId: rA, scheduledStart: new Date(Date.now() - 600_000).toISOString(), scheduledEnd: new Date(Date.now() + 7_200_000).toISOString() });
  const aId = aShift.body.shift?.id ?? aShift.body.id;
  await q(`INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, care_recipient_id, response_status, responded_at) VALUES ($1,$2,$3,$4,'accepted',now())`, [A, aId, wA.owm, rA]);
  await call("POST", `/organizations/${A}/shifts/${aId}/check-in`, wA.token, { verificationMethodCode: "CAREGIVER_SESSION" });
  const eA = await act(wA, rA, {}, aId, A);
  const aFn = eA.body.event?.id ? await callFn(wA, A, eA.body.event.id) : "sin evento";
  check("N7. Agencia sin cambios: el aviso de siempre (uno) y la función de hogares no hace nada allí",
    eA.status === 201 && await notes(famA, eA.body.event?.id) === 1 && aFn === 0, [eA.status, await notes(famA), aFn]);

  // ---- El cuidador no ve más de lo que veía --------------------------------------------------------------------------------
  await punch(w1, "in");
  const seen = await (async () => {
    await rtClient.query("BEGIN");
    await rtClient.query(`SELECT set_config('app.current_user_id',$1,true), set_config('app.current_org_id',$2,true), set_config('app.is_superadmin','false',true)`, [w1.userId, H]);
    try { return { rel: (await rtClient.query(`SELECT count(*)::int n FROM family_relationships`)).rows[0].n, notes: (await rtClient.query(`SELECT count(*)::int n FROM notifications WHERE user_id <> $1`, [w1.userId])).rows[0].n }; }
    finally { await rtClient.query("ROLLBACK"); }
  })();
  check("N8. El cuidador sigue sin ver las relaciones familiares ni los avisos de la familia", seen.rel === 0 && seen.notes === 0, seen);

  // ---- Reversión -----------------------------------------------------------------------------------------------------------
  let rb = "OK";
  try { await db.query(readFileSync(join(process.cwd(), "ops", "183_residential_family_activity_notifications.rollback.sql"), "utf8")); }
  catch (e) { await db.query("ROLLBACK").catch(() => undefined); rb = (e as Error).message; }
  const kept = (await q<{ n: number }>(`SELECT count(*)::int n FROM notifications WHERE notification_type='NEW_CARE_EVENT'`)).rows[0].n;
  check("R1. La reversión retira la función, conserva los avisos ya creados y desregistra la 183",
    rb === "OK" && kept >= 9 && (await q(`SELECT 1 FROM pg_proc WHERE proname='app_residential_notify_family_care_event'`)).rows.length === 0
    && (await q(`SELECT 1 FROM schema_migrations WHERE filename='183_residential_family_activity_notifications.sql'`)).rows.length === 0, { rb, kept });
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
