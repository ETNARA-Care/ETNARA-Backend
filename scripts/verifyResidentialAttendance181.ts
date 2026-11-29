/**
 * 181 · Hogares: avisos de discrepancia de asistencia y una sola vía de asistencia con HOGAR_PONCHES.
 * Datos FICTICIOS, base PROPIA desechable, aplicación real por HTTP como app_runtime. Ninguna salida de red.
 * Cubre: tardanza al ponchar (con la tolerancia), ausencia, salida anticipada y sesión sin cerrar en el trabajo
 * programado, varias sesiones sin falsos avisos, sin avisos de turnos anteriores al encendido, sin duplicados, horas
 * pendientes que no cuentan como validadas, la salida anticipada nunca se bloquea, el indicador de asistencia, el
 * bloqueo de «Comenzar turno» y de los turnos que no son del establecimiento (también contra app_runtime directo),
 * agencias, independientes y hogares con el interruptor apagado sin cambios, y aislamiento entre hogares.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db>
 */
import { randomBytes, randomUUID } from "node:crypto";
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
const OUTSIDE = { latitude: 18.409876, longitude: -66.051234, accuracy: 12 };

async function main() {
  const srv = new pg.Client({ connectionString: serverUrl }); await srv.connect();
  const dbName = `etnara_181_${randomBytes(4).toString("hex")}`;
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
  const { runAttendanceJob } = await import("../src/modules/residential/attendance.worker.js");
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
    const email = `a181-${key}-${tag}@example.invalid`;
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

  // Hogar con ponches (H), otro hogar con ponches (H2), hogar sin ponches (H3), agencia (A).
  const H = await org(`Hogar 181 ${tag}`, "RESIDENTIAL_CARE_HOME"), H2 = await org(`Hogar 181 Dos ${tag}`, "RESIDENTIAL_CARE_HOME");
  const H3 = await org(`Hogar 181 Sin Ponches ${tag}`, "RESIDENTIAL_CARE_HOME"), A = await org(`Agencia 181 ${tag}`, "HOME_CARE_AGENCY");
  for (const o of [H, H2, H3, A]) {
    const rs = (await q<{ id: string }>(`INSERT INTO requirement_sets (organization_id,name) VALUES ($1,'Ficticia') RETURNING id`, [o])).rows[0].id;
    await q(`INSERT INTO requirements (requirement_set_id,credential_type_id,is_mandatory,requires_organization_review) VALUES ($1,$2,true,false)`, [rs, bls]);
  }
  const loc = async (o: string, n: string) => (await q<{ id: string }>(`INSERT INTO locations (organization_id,name) VALUES ($1,$2) RETURNING id`, [o, n])).rows[0].id;
  const L = await loc(H, "Casa 181"), LH2 = await loc(H2, "Casa 181 Dos"), LH3 = await loc(H3, "Casa 181 Tres");
  await q("BEGIN"); await q(`SELECT set_config('app.residential_change_reason','Centro ficticio de la prueba',true)`);
  await q(`UPDATE establishment_settings SET geofence_latitude=$2, geofence_longitude=$3, geofence_radius_m=100 WHERE location_id=$1`, [L, CENTER.lat, CENTER.lng]); await q("COMMIT");
  const tech = async (l: string) => (await q<{ room_id: string }>(`SELECT room_id FROM establishment_technical_rooms WHERE location_id=$1`, [l])).rows[0].room_id;
  const adminH = await person(H, "admin-h", ["ORGANIZATION_ADMIN"]);
  const w1 = await person(H, "w1", ["WORKER"], true), w2 = await person(H, "w2", ["WORKER"], true), w3 = await person(H, "w3", ["WORKER"], true), w4 = await person(H, "w4", ["WORKER"], true);
  const adminH2 = await person(H2, "admin-h2", ["ORGANIZATION_ADMIN"]);
  const adminH3 = await person(H3, "admin-h3", ["ORGANIZATION_ADMIN"]), wH3 = await person(H3, "wh3", ["WORKER"], true);
  const adminA = await person(A, "admin-a", ["ORGANIZATION_ADMIN"]), wA = await person(A, "wa", ["WORKER"], true);
  const shiftOn = async (o: string, l: string, startMin: number, endMin: number, people: P[]) => {
    const s = (await q<{ id: string }>(`INSERT INTO shifts (organization_id, room_id, scheduled_start, scheduled_end, required_role)
      VALUES ($1,$2, now() + make_interval(mins => $3), now() + make_interval(mins => $4), 'Cuidador/a') RETURNING id`, [o, await tech(l), startMin, endMin])).rows[0].id;
    for (const p of people) await q(`INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, response_status, responded_at) VALUES ($1,$2,$3,'accepted',now())`, [o, s, p.owm]);
    return s;
  };
  // Residente ficticio en H3 y en A (turnos «tradicionales» por residente).
  const resident = async (o: string, l: string | null) => (await q<{ id: string }>(`INSERT INTO care_recipients (organization_id, first_name, last_name, status${l ? ", location_id" : ""}) VALUES ($1,'Residente','Ficticio','active'${l ? ", $2" : ""}) RETURNING id`, l ? [o, l] : [o])).rows[0].id;

  // Antes de encender en H: una visita de agencia abierta en un turno del establecimiento (se podrá cerrar después).
  const SOPEN = await shiftOn(H, L, -100, 300, [w4]);
  const methodId = (await q<{ id: string }>(`SELECT id FROM verification_methods WHERE code='CAREGIVER_SESSION'`)).rows[0].id;
  await q(`INSERT INTO verification_events (organization_id, shift_id, organization_worker_membership_id, verification_method_id, event_type, actor_user_id, occurred_at)
           VALUES ($1,$2,$3,$4,'check_in',$5, now() - interval '90 minutes')`, [H, SOPEN, w4.owm, methodId, w4.userId]);
  await q(`UPDATE shifts SET status='in_progress' WHERE id=$1`, [SOPEN]);

  // Antes de encender en H: un turno tradicional (por residente) programado para hoy, creado hace 7 h.
  const rLegacy = await resident(H, L);
  const SLEG = (await q<{ id: string }>(`INSERT INTO shifts (organization_id, care_recipient_id, scheduled_start, scheduled_end, required_role, created_at)
    VALUES ($1,$2, now() - interval '10 minutes', now() + interval '2 hours', 'Cuidador/a', now() - interval '7 hours') RETURNING id`, [H, rLegacy])).rows[0].id;
  await q(`INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, response_status, responded_at) VALUES ($1,$2,$3,'accepted',now())`, [H, SLEG, w4.owm]);

  // Encendido de HOGAR_PONCHES (y del calendario) hace 6 h en H y H2; nunca en H3 ni en A.
  for (const o of [H, H2]) {
    await q(`INSERT INTO organization_features (organization_id, feature_code, enabled) VALUES ($1,'HOGAR_PONCHES',true), ($1,'HOGAR_CALENDARIO',true)`, [o]);
    await q(`INSERT INTO organization_feature_events (organization_id, feature_code, enabled, reason, actor_user_id, occurred_at) VALUES ($1,'HOGAR_PONCHES',true,'Prueba 181',$2,now() - interval '6 hours')`, [o, adminH.userId]);
  }
  await q(`INSERT INTO organization_features (organization_id, feature_code, enabled) VALUES ($1,'HOGAR_CALENDARIO',true)`, [H3]);

  // Turnos de H (minutos respecto de ahora).
  const SLATE = await shiftOn(H, L, -30, 300, [w1]);       // entrará 30 min tarde
  const SONTIME = await shiftOn(H, L, -5, 300, [w2]);      // entrará dentro de la tolerancia
  const SABS = await shiftOn(H, L, -90, 300, [w3]);        // nadie entra: ausencia
  const SABS2 = await shiftOn(H, L, -30, 300, [w3]);       // aún dentro de la tolerancia de ausencia
  const SEARLY = await shiftOn(H, L, -240, -10, [w2]);     // terminó; salió 40 min antes (sin conexión)
  const SOPENS = await shiftOn(H, L, -260, -70, [w1]);     // terminó; la sesión sigue abierta
  const SMULTI = await shiftOn(H, L, -300, -15, [w3]);     // dos sesiones; última salida dentro de la tolerancia
  const SHIST = await shiftOn(H, L, -480, -420, [w4]);     // empezó antes del encendido: nunca avisa
  const SMAN = await shiftOn(H, L, -250, -75, [w2]);       // terminó; la administración cerró la sesión con un ponche manual
  const SMANIN = await shiftOn(H, L, -150, 300, [w4]);     // la administración registra una entrada manual tardía
  const SNIGHT = await shiftOn(H, L, -330, 150, [w1]);     // turno largo (nocturno, cruza la medianoche según la hora): entró a tiempo
  const SABSC = await shiftOn(H, L, -95, 300, [w4]);       // ausencia que luego se aclara con un ponche sin conexión a tiempo
  const SH2 = await shiftOn(H2, LH2, -120, 300, []);       // otro hogar
  void SH2;

  const AT = (o: string) => `/organizations/${o}/residential/attendance`;
  await call("GET", `${AT(H)}/establishments/${L}/codes`, adminH.token);
  const week = (await call("GET", `${AT(H)}/establishments/${L}/codes`, adminH.token)).body.codes.current.weekStart as string;
  const PIN = (await call("POST", `${AT(H)}/establishments/${L}/codes/print`, adminH.token, { weekStart: week })).body.print.pin as string;
  for (const w of [w1, w2, w3, w4]) await call("PUT", `${AT(H)}/me/consent`, w.token, { version: "geo-1", accept: true });
  const punch = (w: P, shiftId: string, type: string, extra: Json = {}) =>
    call("POST", `${AT(H)}/me/punch`, w.token, { clientEventId: randomUUID(), shiftId, type, method: "pin", pin: PIN, location: INSIDE, ...extra });
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const alerts = async (kind: string, shiftId: string) => (await q<{ n: number }>(`SELECT count(*)::int n FROM attendance_alerts WHERE kind=$1 AND alert_key LIKE $2`, [kind, `${shiftId}:%`])).rows[0].n;
  const notif = async (userId: string) => (await q<{ n: number }>(`SELECT count(*)::int n FROM notifications WHERE user_id=$1 AND notification_type='ATTENDANCE_ALERT'`, [userId])).rows[0].n;

  // ---- Tardanza al ponchar ----------------------------------------------------------------------------------------
  const lateIn = await punch(w1, SLATE, "in");
  const onTimeIn = await punch(w2, SONTIME, "in");
  check("D1. Entrada 30 min tarde (tolerancia 10) → un aviso de tardanza a la administración al ponchar; el ponche se registra igual (sin bloqueo)",
    lateIn.status === 201 && await alerts("late", SLATE) === 1 && await notif(adminH.userId) === 1, { lateIn: lateIn.status, late: await alerts("late", SLATE) });
  check("D2. Entrada 5 min después del inicio (dentro de la tolerancia) → ningún aviso de tardanza", onTimeIn.status === 201 && await alerts("late", SONTIME) === 0, onTimeIn.status);
  const lateOut = await punch(w1, SLATE, "out"), lateIn2 = await punch(w1, SLATE, "in");
  check("D3. Una segunda sesión en el mismo turno no repite el aviso de tardanza", lateOut.status === 201 && lateIn2.status === 201 && await alerts("late", SLATE) === 1, [lateOut.status, lateIn2.status]);

  // ---- Sin conexión: salida anticipada, sesión abierta, varias sesiones ---------------------------------------------
  const eIn = await punch(w2, SEARLY, "in", { offline: true, declaredAt: ago(241), location: undefined });
  const eOut = await punch(w2, SEARLY, "out", { offline: true, declaredAt: ago(50), location: undefined });
  const oIn = await punch(w1, SOPENS, "in", { offline: true, declaredAt: ago(259), location: undefined });
  const m1 = await punch(w3, SMULTI, "in", { offline: true, declaredAt: ago(299), location: undefined });
  const m2 = await punch(w3, SMULTI, "out", { offline: true, declaredAt: ago(200), location: undefined });
  const m3 = await punch(w3, SMULTI, "in", { offline: true, declaredAt: ago(190), location: undefined });
  const m4 = await punch(w3, SMULTI, "out", { offline: true, declaredAt: ago(20), location: undefined });
  const mIn = await punch(w2, SMAN, "in", { offline: true, declaredAt: ago(249), location: undefined });
  const mOut = await call("POST", `${AT(H)}/punches/manual`, adminH.token, { shiftId: SMAN, membershipId: w2.owm, type: "out", at: ago(76), reason: "Salida registrada por la administración" });
  const mLate = await call("POST", `${AT(H)}/punches/manual`, adminH.token, { shiftId: SMANIN, membershipId: w4.owm, type: "in", at: ago(100), reason: "Entrada registrada por la administración" });
  const nIn = await punch(w1, SNIGHT, "in", { offline: true, declaredAt: ago(328), location: undefined });
  check("D4b. Correcciones manuales de la administración y turno largo: se registran", mIn.status === 201 && mOut.status === 201 && mLate.status === 201 && nIn.status === 201,
    [mIn.status, mOut.status, mOut.body.error, mLate.status, mLate.body.error, nIn.status]);
  check("D4c. Una entrada manual tardía de la administración no genera aviso de tardanza (la registró ella misma, con motivo)", await alerts("late", SMANIN) === 0);
  check("D4. Ponches sin conexión con la hora declarada: se registran (pendientes) y una salida anticipada nunca se bloquea",
    [eIn, eOut, oIn, m1, m2, m3, m4].every((x) => x.status === 201) && eOut.body.punch.validation.initial === "pending_review",
    [eIn, eOut, oIn, m1, m2, m3, m4].map((x) => [x.status, x.body.error]));

  // ---- Trabajo programado -----------------------------------------------------------------------------------------
  const before = await notif(adminH.userId);
  const job1 = await runAttendanceJob();
  check("D5. Sin entrada pasado inicio + 60 min → aviso de ausencia; aún dentro de la tolerancia → ninguno",
    await alerts("absence", SABS) === 1 && await alerts("absence", SABS2) === 0, { job1 });
  check("D6. Turno terminado con la última salida 40 min antes del fin (tolerancia 10) → aviso de salida anticipada",
    await alerts("early_leave", SEARLY) === 1, { early: await alerts("early_leave", SEARLY) });
  check("D7. Turno terminado hace 70 min con la sesión abierta (fin + 60) → aviso de sesión sin cerrar", await alerts("open_session", SOPENS) === 1);
  check("D8. Varias sesiones: una salida a media jornada no cuenta como salida anticipada si la última salida está dentro de la tolerancia",
    await alerts("early_leave", SMULTI) === 0 && await alerts("open_session", SMULTI) === 0 && await alerts("absence", SMULTI) === 0);
  check("D8b. Una sesión cerrada con un ponche manual no cuenta como sesión sin cerrar ni como salida anticipada (salió dentro de la tolerancia)",
    await alerts("open_session", SMAN) === 0 && await alerts("early_leave", SMAN) === 0 && await alerts("absence", SMANIN) === 0);
  check("D8c. Turno largo en curso con entrada a tiempo: ni tardanza, ni ausencia, ni sesión sin cerrar antes de su fin",
    await alerts("late", SNIGHT) === 0 && await alerts("absence", SNIGHT) === 0 && await alerts("open_session", SNIGHT) === 0);
  check("D9. Un turno que empezó antes de encender HOGAR_PONCHES nunca genera avisos (sin alertas históricas)",
    (await q<{ n: number }>(`SELECT count(*)::int n FROM attendance_alerts WHERE alert_key LIKE $1`, [`${SHIST}:%`])).rows[0].n === 0);
  check("D10. El turno en curso con la sesión abierta no avisa antes de terminar; el puntual tampoco", await alerts("open_session", SONTIME) === 0 && await alerts("early_leave", SONTIME) === 0
    && await alerts("open_session", SLATE) === 0);
  const after1 = await notif(adminH.userId);
  const job2 = await runAttendanceJob();
  const after2 = await notif(adminH.userId);
  check("D11. Sin duplicados: repetir el trabajo no crea alertas ni avisos nuevos (un aviso por turno, persona y tipo)",
    job2.discrepancies === 0 && after2 === after1 && after1 - before === job1.discrepancies && job1.discrepancies === 4, { job1, job2, before, after1, after2 });
  // ---- Aclaración de una ausencia ------------------------------------------------------------------------------------
  const absBefore = await alerts("absence", SABSC);
  const cIn = await punch(w4, SABSC, "in", { offline: true, declaredAt: ago(90), location: undefined });
  const cIn2 = await punch(w4, SABSC, "out", { offline: true, declaredAt: ago(80), location: undefined });
  const cIn3 = await punch(w4, SABSC, "in", { offline: true, declaredAt: ago(70), location: undefined });
  check("D11b. Ausencia aclarada: al sincronizar una entrada registrada a tiempo se avisa una vez de la aclaración; la alerta de ausencia se conserva (historial)",
    absBefore === 1 && cIn.status === 201 && cIn2.status === 201 && cIn3.status === 201 && await alerts("absence_cleared", SABSC) === 1 && await alerts("absence", SABSC) === 1
    && await alerts("late", SABSC) === 0, { absBefore, c: [cIn.status, cIn2.status, cIn3.status], cleared: await alerts("absence_cleared", SABSC) });
  const lateAfterAbs = await punch(w3, SABS, "in");
  check("D11c. Una entrada después de la tolerancia de ausencia no aclara la ausencia (avisa de tardanza)",
    lateAfterAbs.status === 201 && await alerts("absence_cleared", SABS) === 0 && await alerts("late", SABS) === 1 && await alerts("absence", SABS) === 1, lateAfterAbs.status);

  const otherHome = (await q<{ n: number }>(`SELECT count(*)::int n FROM notifications WHERE user_id = ANY($1) AND notification_type='ATTENDANCE_ALERT'`, [[adminH2.userId, adminH3.userId, adminA.userId, w1.userId, w2.userId, w3.userId]])).rows[0].n;
  check("D12. Los avisos van solo a la administración del hogar (ni a otro hogar, ni a la agencia, ni al personal)", otherHome === 0, otherHome);

  // ---- Horas: pendientes nunca como validadas ------------------------------------------------------------------------
  const rep = await call("GET", `${AT(H)}/establishments/${L}/weeks/${week}`, adminH.token);
  const rowE = (rep.body.week?.rows ?? []).find((r: Json) => r.shiftId === SEARLY);
  check("D13. Horas: la sesión sin conexión (pendiente) cuenta como pendiente, no como validada; la salida anticipada queda con sus minutos",
    rep.status === 200 && rowE && rowE.validatedMinutes === 0 && rowE.pendingMinutes >= 185 && rowE.earlyLeaveMinutes >= 30, { status: rep.status, rowE });

  // ---- Indicador de asistencia -------------------------------------------------------------------------------------
  const SCHED = (o: string) => `/organizations/${o}/residential/schedule`;
  const mine1 = await call("GET", `${SCHED(H)}/me/weeks/${week}`, w1.token);
  const st = (body: Json, id: string) => (body.schedule?.shifts ?? []).find((s: Json) => s.shiftId === id)?.attendance;
  const adminWeek = await call("GET", `${SCHED(H)}/establishments/${L}/weeks/${week}`, adminH.token);
  const ind = (id: string) => (adminWeek.body.schedule?.individualShifts ?? []).find((s: Json) => s.shiftId === id)?.attendance;
  check("D14. Indicador: «en curso» con la sesión abierta y «finalizada» con todas las sesiones cerradas, sin cambiar el estado del turno",
    mine1.status === 200 && st(mine1.body, SLATE) === "in_progress" && adminWeek.status === 200 && ind(SEARLY) === "finished" && ind(SMULTI) === "finished" && ind(SABS) === "in_progress" && ind(SABS2) === null
    && !["in_progress", "completed"].includes((await q<{ status: string }>(`SELECT status::text FROM shifts WHERE id=$1`, [SEARLY])).rows[0].status),
    { mine: mine1.body.schedule?.shifts?.map((s: Json) => [s.shiftId === SLATE, s.attendance]), ind: [ind(SEARLY), ind(SMULTI), ind(SABS), ind(SABS2)], s: adminWeek.status });
  const h3Week = await call("GET", `${SCHED(H3)}/establishments/${LH3}/weeks/${week}`, adminH3.token);
  check("D15. Hogar sin ponches: el indicador no aparece (null)", h3Week.status === 200 && (h3Week.body.schedule?.individualShifts ?? []).every((s: Json) => s.attendance === null), h3Week.status);

  // ---- Fuera del perímetro sigue avisando --------------------------------------------------------------------------
  const outIn = await punch(w2, SONTIME, "out", { location: OUTSIDE });
  check("D16. Ponche fuera de la geocerca: se registra y avisa como antes (aviso de revisión)", outIn.status === 201
    && (await q<{ n: number }>(`SELECT count(*)::int n FROM attendance_alerts WHERE kind='outside_perimeter' AND punch_id=$1`, [outIn.body.punch?.id])).rows[0].n === 1, outIn.status);

  // ---- Una sola vía de asistencia ------------------------------------------------------------------------------------
  const ci = await call("POST", `/organizations/${H}/shifts/${SABS2}/check-in`, w3.token, { verificationMethodCode: "CAREGIVER_SESSION" });
  check("V1. Hogar con ponches: «Comenzar turno» responde 409 RESIDENTIAL_USE_PUNCHES y no escribe nada",
    ci.status === 409 && ci.body.error === "RESIDENTIAL_USE_PUNCHES" && (await q(`SELECT 1 FROM verification_events WHERE shift_id=$1`, [SABS2])).rows.length === 0, ci);
  let directErr = "";
  try {
    await rtClient.query("BEGIN");
    await rtClient.query(`SELECT set_config('app.current_user_id',$1,true), set_config('app.current_org_id',$2,true)`, [w3.userId, H]);
    await rtClient.query(`INSERT INTO verification_events (organization_id, shift_id, organization_worker_membership_id, verification_method_id, event_type, actor_user_id) VALUES ($1,$2,$3,$4,'check_in',$5)`, [H, SABS2, w3.owm, methodId, w3.userId]);
    directErr = "inserted";
  } catch (e) { directErr = (e as Error).message; } finally { await rtClient.query("ROLLBACK"); }
  check("V2. La base también lo impide: un check_in directo como app_runtime en un hogar con ponches → RESIDENTIAL_USE_PUNCHES", directErr.includes("RESIDENTIAL_USE_PUNCHES"), directErr);
  const closeOld = await call("POST", `/organizations/${H}/shifts/${SOPEN}/check-out`, w4.token, {});
  check("V3. Una visita de agencia abierta antes de encender se puede cerrar (nada queda atascado)", closeOld.status === 201 || closeOld.status === 200, closeOld);
  const ov = await call("POST", `/organizations/${H}/shifts/${SABS2}/verification/supervisor-override`, adminH.token, { organizationWorkerMembershipId: w3.owm, eventType: "check_in", reason: "Prueba de la vía de supervisión" });
  check("V4. La entrada por supervisión tampoco evade los ponches (409 RESIDENTIAL_USE_PUNCHES)", ov.status === 409 && ov.body.error === "RESIDENTIAL_USE_PUNCHES", ov);
  const SPAST = await shiftOn(H, L, -200, -100, []);
  await q(`INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, response_status, responded_at) VALUES ($1,$2,$3,'accepted',now())`, [H, SPAST, w4.owm]);
  const omit = await call("POST", `/organizations/${H}/shifts/${SPAST}/verification/omitted-visit-correction`, adminH.token, { organizationWorkerMembershipId: w4.owm, reason: "Prueba de la corrección de visita omitida en un hogar" });
  check("V5. La corrección de visita omitida tampoco (409 RESIDENTIAL_USE_PUNCHES): en un hogar se corrige con un ponche manual", omit.status === 409 && omit.body.error === "RESIDENTIAL_USE_PUNCHES", omit);
  const rH = await resident(H, L);
  const byRes = await call("POST", `/organizations/${H}/shifts`, adminH.token, { careRecipientId: rH, scheduledStart: new Date(Date.now() + 86_400_000).toISOString(), scheduledEnd: new Date(Date.now() + 90_000_000).toISOString() });
  const byEst = await call("POST", `/organizations/${H}/shifts`, adminH.token, { establishmentId: L, scheduledStart: new Date(Date.now() + 86_400_000).toISOString(), scheduledEnd: new Date(Date.now() + 90_000_000).toISOString() });
  check("V6. Hogar con ponches: un turno por residente desde «Turnos» → 409 RESIDENTIAL_USE_ESTABLISHMENT_SHIFT; un turno individual del establecimiento sí (entra en los ponches)",
    byRes.status === 409 && byRes.body.error === "RESIDENTIAL_USE_ESTABLISHMENT_SHIFT" && byEst.status === 201, [byRes, byEst.status]);
  let directShift = "";
  try { await q(`INSERT INTO shifts (organization_id, care_recipient_id, scheduled_start, scheduled_end, required_role) VALUES ($1,$2, now() + interval '1 day', now() + interval '26 hours', 'Cuidador/a')`, [H, rH]); directShift = "inserted"; }
  catch (e) { directShift = (e as Error).message; }
  check("V7. La base también lo impide: un turno por residente insertado directamente en un hogar con ponches → RESIDENTIAL_USE_ESTABLISHMENT_SHIFT", directShift.includes("RESIDENTIAL_USE_ESTABLISHMENT_SHIFT"), directShift);

  const myW4 = await call("GET", `/organizations/${H}/me/shifts`, w4.token);
  const pm = (id: string) => (myW4.body.shifts ?? []).find((x: Json) => x.id === id)?.punch_mode;
  const myA = await call("GET", `/organizations/${A}/me/shifts`, wA.token);
  check("V9. «Mis turnos» indica el modo: ponches en los turnos del establecimiento; «Comenzar / Finalizar» en el tradicional anterior al encendido y en agencias",
    myW4.status === 200 && pm(SABSC) === true && pm(SLEG) === false && myA.status === 200 && (myA.body.shifts ?? []).every((x: Json) => x.punch_mode === false),
    { s: myW4.status, abs: pm(SABSC), leg: pm(SLEG), a: (myA.body.shifts ?? []).map((x: Json) => x.punch_mode) });
  const legIn = await call("POST", `/organizations/${H}/shifts/${SLEG}/check-in`, w4.token, { verificationMethodCode: "CAREGIVER_SESSION" });
  const legOut = await call("POST", `/organizations/${H}/shifts/${SLEG}/check-out`, w4.token, {});
  check("V8. Un turno tradicional futuro creado antes de encender HOGAR_PONCHES no queda inutilizable: «Comenzar / Finalizar» funcionan",
    legIn.status === 201 && (legOut.status === 201 || legOut.status === 200), [legIn.status, legIn.body.error, legOut.status, legOut.body.error]);

  // ---- Compatibilidad: hogar sin ponches, agencia --------------------------------------------------------------------
  const rH3 = await resident(H3, LH3);
  const h3Shift = await call("POST", `/organizations/${H3}/shifts`, adminH3.token, { careRecipientId: rH3, scheduledStart: new Date(Date.now() - 600_000).toISOString(), scheduledEnd: new Date(Date.now() + 7_200_000).toISOString() });
  if (h3Shift.status === 201) await q(`INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, response_status, responded_at) VALUES ($1,$2,$3,'accepted',now())`, [H3, h3Shift.body.shift?.id ?? h3Shift.body.id, wH3.owm]);
  const h3Ci = h3Shift.status === 201 ? await call("POST", `/organizations/${H3}/shifts/${h3Shift.body.shift?.id ?? h3Shift.body.id}/check-in`, wH3.token, { verificationMethodCode: "CAREGIVER_SESSION" }) : { status: 0, body: {} };
  check("C1. Hogar con HOGAR_PONCHES apagado: turno por residente y «Comenzar turno» como siempre", h3Shift.status === 201 && h3Ci.status === 201, [h3Shift.status, h3Shift.body.error, h3Ci.status, h3Ci.body.error]);
  const rA = await resident(A, null);
  const aShift = await call("POST", `/organizations/${A}/shifts`, adminA.token, { careRecipientId: rA, scheduledStart: new Date(Date.now() - 600_000).toISOString(), scheduledEnd: new Date(Date.now() + 7_200_000).toISOString() });
  const aId = aShift.body.shift?.id ?? aShift.body.id;
  if (aShift.status === 201) await q(`INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, response_status, responded_at) VALUES ($1,$2,$3,'accepted',now())`, [A, aId, wA.owm]);
  const aCi = aShift.status === 201 ? await call("POST", `/organizations/${A}/shifts/${aId}/check-in`, wA.token, { verificationMethodCode: "CAREGIVER_SESSION" }) : { status: 0, body: {} };
  const aCo = aShift.status === 201 ? await call("POST", `/organizations/${A}/shifts/${aId}/check-out`, wA.token, {}) : { status: 0, body: {} };
  check("C2. Agencia: crear turno, comenzar y finalizar sin cambios (hoja de horas creada como siempre)",
    aShift.status === 201 && aCi.status === 201 && aCo.status === 201 && (await q(`SELECT 1 FROM timesheets WHERE shift_id=$1`, [aId])).rows.length === 1, [aShift.status, aShift.body.error, aCi.status, aCo.status]);
  check("C3. Ningún aviso de asistencia ni alerta fuera de los hogares con ponches",
    (await q<{ n: number }>(`SELECT count(*)::int n FROM attendance_alerts WHERE organization_id <> ALL($1)`, [[H, H2]])).rows[0].n === 0);

  // ---- Reversión ---------------------------------------------------------------------------------------------------
  const { readFileSync } = await import("node:fs");
  let rb = "OK";
  try { await db.query(readFileSync(join(process.cwd(), "ops", "181_residential_attendance_discrepancy_notices.rollback.sql"), "utf8")); }
  catch (e) { await db.query("ROLLBACK").catch(() => undefined); rb = (e as Error).message; }
  check("R1. Con alertas de los tipos nuevos, la reversión de la 181 se niega y no borra nada",
    rb.includes("ROLLBACK_181_REFUSED") && (await q(`SELECT 1 FROM schema_migrations WHERE filename='181_residential_attendance_discrepancy_notices.sql'`)).rows.length === 1, rb);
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
