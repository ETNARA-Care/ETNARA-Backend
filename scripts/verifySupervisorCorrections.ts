/**
 * 8-dic-2026 · Correcciones del supervisor y ponches manuales: nunca evidencia de servicio sin una relación válida
 * entre la persona y el turno (asignación ACEPTADA), en agencias, hogares e independientes.
 *
 * Antes: la corrección del supervisor registraba una entrada para cualquier membresía de la organización, aunque no
 * estuviera asignada (201, evidencia huérfana); la salida sin asignación aceptada respondía 500; la salida sin visita
 * abierta dejaba una salida suelta; el ponche manual de un hogar aceptaba a cualquier persona, turnos cancelados y
 * horas futuras.
 *
 * Datos FICTICIOS, base PROPIA desechable, aplicación real por HTTP como app_runtime. Ninguna salida de red.
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> npx tsx scripts/verifySupervisorCorrections.ts
 * Cualquier 5xx es un fallo.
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
const check = (name: string, pass: boolean, detail: unknown = "") => results.push({ check: name, pass, detail: typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 1200) });

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!/^https?:\/\/127\.0\.0\.1:/.test(url)) throw new Error(`Salida de red bloqueada en la prueba: ${url}`);
  return realFetch(input as never, init);
}) as typeof fetch;
process.env.ATTENDANCE_CODE_SECRET ??= randomBytes(32).toString("hex");
process.env.ATTENDANCE_CODE_KEY_ID ??= "k1";
process.env.ATTENDANCE_JOB = "off";

async function main() {
  const srv = new pg.Client({ connectionString: serverUrl }); await srv.connect();
  const dbName = `etnara_sup_${randomBytes(4).toString("hex")}`;
  await srv.query(`CREATE DATABASE ${dbName}`);
  const su = new URL(serverUrl!); su.pathname = `/${dbName}`;
  const db = new pg.Client({ connectionString: su.toString() }); await db.connect();
  { const log = console.log; console.log = () => undefined; try { await applyPendingMigrations(db, join(process.cwd(), "migrations")); } finally { console.log = log; } }
  const q = <T extends pg.QueryResultRow = pg.QueryResultRow>(s: string, p: unknown[] = []) => db.query<T>(s, p);
  const runtimePassword = randomBytes(24).toString("hex");
  await q(`ALTER ROLE app_runtime WITH LOGIN PASSWORD '${runtimePassword}'`);
  const rt = new URL(su.toString()); rt.username = "app_runtime"; rt.password = runtimePassword;
  process.env.DATABASE_URL = rt.toString();

  const { hashPassword } = await import("../src/security/password.js");
  const { createApp } = await import("../src/app.js");
  const { pool } = await import("../src/config/db.js");
  const { resetFeatureWriteLimitForTests } = await import("../src/middleware/featureWriteLimit.js").catch(() => ({ resetFeatureWriteLimitForTests: () => undefined }));
  const role = (await pool.query<{ r: string; bypass: boolean }>(`SELECT current_user AS r, (SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname=current_user) AS bypass`)).rows[0];
  check("La app corre como app_runtime sin poder saltarse RLS", role.r === "app_runtime" && role.bypass === false, role);
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const statuses: string[] = [];
  const call = async (method: string, path: string, token: string, body?: Json) => {
    (resetFeatureWriteLimitForTests as () => void)();
    const res = await realFetch(base + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json: Json = {}; try { json = JSON.parse(text); } catch { /* vacío */ }
    statuses.push(`${res.status} ${method} ${path.replace(/[0-9a-f-]{36}/g, ":id")} ${json.error ?? ""}`);
    return { status: res.status, code: json.error as string | undefined, body: json };
  };

  const password = randomBytes(18).toString("hex");
  const hash = await hashPassword(password);
  const tag = randomUUID().slice(0, 8).toLowerCase();
  const org = async (n: string, t: string) => (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,$2,'active') RETURNING id`, [n, t])).rows[0].id;
  type P = { userId: string; token: string; owm?: string };
  const person = async (orgId: string, key: string, roles: string[], worker = false): Promise<P> => {
    const email = `sup-${key}-${tag}@example.invalid`;
    const userId = (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active') RETURNING id`, [email, hash])).rows[0].id;
    const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [userId, orgId])).rows[0].id;
    await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code = ANY($3)`, [m, orgId, roles]);
    let owm: string | undefined;
    if (worker) {
      const workerId = (await q<{ id: string }>(`INSERT INTO workers (user_id,display_name) VALUES ($1,$2) RETURNING id`, [userId, `Ficticia ${key}`])).rows[0].id;
      owm = (await q<{ id: string }>(`INSERT INTO organization_worker_memberships (worker_id,organization_id,status,internal_role) VALUES ($1,$2,'active','caregiver') RETURNING id`, [workerId, orgId])).rows[0].id;
    }
    const t = (await call("POST", "/auth/login", "", { email, password })).body.token as string;
    await call("POST", "/me/active-organization", t, { organizationId: orgId });
    return { userId, token: t, owm };
  };

  // Organizaciones: agencia A, agencia B (atacante), hogar con ponches H, hogar sin ponches H3, independiente I.
  const A = await org(`Agencia Ficticia ${tag}`, "HOME_CARE_AGENCY"), B = await org(`Agencia B ${tag}`, "HOME_CARE_AGENCY");
  const H = await org(`Hogar Ponches ${tag}`, "RESIDENTIAL_CARE_HOME"), H3 = await org(`Hogar Visitas ${tag}`, "RESIDENTIAL_CARE_HOME");
  await q(`SELECT app_ops_authorize_modality_activation('INDEPENDENT_PROVIDER','verificador local','Prueba local con datos ficticios (163: candado)',5)`);
  await q(`UPDATE platform_modalities SET enabled=true WHERE code='INDEPENDENT_PROVIDER'`);
  const I = await org(`Independiente Ficticia ${tag}`, "INDEPENDENT_PROVIDER");
  await q(`UPDATE platform_modalities SET enabled=false WHERE code='INDEPENDENT_PROVIDER'`);
  await q(`INSERT INTO organization_features (organization_id, feature_code, enabled) VALUES ($1,'HOGAR_PONCHES',true)`, [H]);

  const adminA = await person(A, "admin-a", ["ORGANIZATION_ADMIN"]), supA = await person(A, "sup-a", ["SUPERVISOR"]);
  const supWorkerA = await person(A, "sup-worker-a", ["SUPERVISOR", "WORKER"], true);
  const w1 = await person(A, "w1", ["WORKER"], true), w2 = await person(A, "w2", ["WORKER"], true), w3 = await person(A, "w3", ["WORKER"], true);
  const adminB = await person(B, "admin-b", ["ORGANIZATION_ADMIN"]);
  const adminH = await person(H, "admin-h", ["ORGANIZATION_ADMIN"]), h1 = await person(H, "h1", ["WORKER"], true), h2 = await person(H, "h2", ["WORKER"], true);
  const adminH3 = await person(H3, "admin-h3", ["ORGANIZATION_ADMIN"]), h3w = await person(H3, "h3w", ["WORKER"], true);
  const opI = await person(I, "op-i", ["ORGANIZATION_ADMIN", "WORKER"], true);

  const recipient = async (o: string) => (await q<{ id: string }>(`INSERT INTO care_recipients (organization_id,first_name,last_name,status) VALUES ($1,'Sintetica',$2,'active') RETURNING id`, [o, `R-${tag}`])).rows[0].id;
  const recA = await recipient(A), recI = await recipient(I);
  const locH = (await q<{ id: string }>(`INSERT INTO locations (organization_id,name) VALUES ($1,'Casa Ponches') RETURNING id`, [H])).rows[0].id;
  const locH3 = (await q<{ id: string }>(`INSERT INTO locations (organization_id,name) VALUES ($1,'Casa Visitas') RETURNING id`, [H3])).rows[0].id;
  const tech = async (l: string) => (await q<{ room_id: string }>(`SELECT room_id FROM establishment_technical_rooms WHERE location_id=$1`, [l])).rows[0].room_id;
  const roomH = await tech(locH), roomH3 = await tech(locH3);

  type Asg = { owm: string; status?: "accepted" | "pending" | "rejected" };
  const shift = async (o: string, where: { recipient?: string; room?: string }, startMin: number, endMin: number, people: Asg[], status = "confirmed") => {
    const s = (await q<{ id: string }>(`INSERT INTO shifts (organization_id, care_recipient_id, room_id, scheduled_start, scheduled_end, status, required_role)
      VALUES ($1,$2,$3, now() + make_interval(mins => $4), now() + make_interval(mins => $5), $6, 'Cuidador/a') RETURNING id`,
      [o, where.recipient ?? null, where.room ?? null, startMin, endMin, status])).rows[0].id;
    for (const p of people) {
      const st = p.status ?? "accepted";
      await q(`INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, care_recipient_id, response_status, responded_at)
        VALUES ($1,$2,$3,$4,$5, CASE WHEN $5='pending' THEN NULL ELSE now() END)`, [o, s, p.owm, where.recipient ?? null, st]);
    }
    return s;
  };
  const ov = (tok: string, o: string, s: string, owm: string, eventType: "check_in" | "check_out") =>
    call("POST", `/organizations/${o}/shifts/${s}/verification/supervisor-override`, tok, { organizationWorkerMembershipId: owm, eventType, reason: "Corrección ficticia de prueba" });
  const TABLES = ["verification_events", "verification_overrides", "timesheets", "attendance_punches", "assignments", "shifts", "audit_log"];
  const fingerprint = async () => {
    const out: Record<string, string> = {};
    for (const t of TABLES) out[t] = (await q<{ h: string | null }>(`SELECT md5(string_agg(md5(x::text), '' ORDER BY md5(x::text))) AS h FROM ${t} x`)).rows[0].h ?? "∅";
    return out;
  };
  const same = (a: Record<string, string>, b: Record<string, string>) => TABLES.filter((t) => a[t] !== b[t]);
  const events = async (s: string, owm: string) => Number((await q<{ n: string }>(`SELECT count(*) n FROM verification_events WHERE shift_id=$1 AND organization_worker_membership_id=$2`, [s, owm])).rows[0].n);
  const sheets = async (s: string, owm: string) => Number((await q<{ n: string }>(`SELECT count(*) n FROM timesheets WHERE shift_id=$1 AND organization_worker_membership_id=$2`, [s, owm])).rows[0].n);

  // ---- Agencia: sin asignación aceptada no hay evidencia -----------------------------------------------------------
  const S0 = await shift(A, { recipient: recA }, -60, 60, [{ owm: w1.owm! }]);
  let before = await fingerprint();
  const r1 = await ov(adminA.token, A, S0, w2.owm!, "check_in");
  let after = await fingerprint();
  check("A1. Entrada corregida para una cuidadora de la agencia SIN asignación en el turno → 409 OVERRIDE_REQUIRES_ACCEPTED_ASSIGNMENT y nada se escribe (antes 201)",
    r1.status === 409 && r1.code === "OVERRIDE_REQUIRES_ACCEPTED_ASSIGNMENT" && same(before, after).length === 0, { r1, cambios: same(before, after) });

  const SP = await shift(A, { recipient: recA }, -60, 60, [{ owm: w1.owm!, status: "pending" }, { owm: w2.owm!, status: "rejected" }]);
  before = await fingerprint();
  const r2a = await ov(adminA.token, A, SP, w1.owm!, "check_in"), r2b = await ov(adminA.token, A, SP, w2.owm!, "check_in");
  after = await fingerprint();
  check("A2. Asignación pendiente o rechazada → 409 OVERRIDE_REQUIRES_ACCEPTED_ASSIGNMENT en ambas y nada se escribe",
    [r2a, r2b].every((r) => r.status === 409 && r.code === "OVERRIDE_REQUIRES_ACCEPTED_ASSIGNMENT") && same(before, after).length === 0, { r2a, r2b });

  // Datos históricos: una entrada huérfana ya existente (como las que dejaba el fallo) no permite cerrar la visita.
  const method = (await q<{ id: string }>(`SELECT id FROM verification_methods WHERE code='SUPERVISOR_OVERRIDE'`)).rows[0].id;
  await q(`INSERT INTO verification_events (organization_id,shift_id,organization_worker_membership_id,verification_method_id,event_type,occurred_at) VALUES ($1,$2,$3,$4,'check_in',now()-interval '30 minutes')`, [A, S0, w3.owm, method]);
  before = await fingerprint();
  const r3 = await ov(adminA.token, A, S0, w3.owm!, "check_out");
  after = await fingerprint();
  check("A3. Salida corregida sobre una entrada huérfana (sin asignación aceptada) → 409, sin hoja de horas y sin 500 (antes 500)",
    r3.status === 409 && r3.code === "OVERRIDE_REQUIRES_ACCEPTED_ASSIGNMENT" && same(before, after).length === 0, { r3, cambios: same(before, after) });

  // ---- Agencia: las correcciones legítimas siguen funcionando ------------------------------------------------------
  const r4a = await ov(supA.token, A, S0, w1.owm!, "check_in");
  const r4dup = await ov(supA.token, A, S0, w1.owm!, "check_in");
  const r4b = await ov(supA.token, A, S0, w1.owm!, "check_out");
  const r4c = await ov(supA.token, A, S0, w1.owm!, "check_out");
  check("A4. Supervisora con asignación aceptada: entrada 201, segunda entrada con la visita abierta 409 ALREADY_CHECKED_IN, salida 201 con su hoja de horas, segunda salida 409 NO_ACTIVE_CHECK_IN",
    r4a.status === 201 && r4dup.status === 409 && r4dup.code === "ALREADY_CHECKED_IN" && r4b.status === 201 && r4c.status === 409 && r4c.code === "NO_ACTIVE_CHECK_IN"
    && (await events(S0, w1.owm!)) === 2 && (await sheets(S0, w1.owm!)) === 1, { r4a: r4a.status, r4dup, r4b: r4b.status, r4c });
  const overridesAudited = Number((await q<{ n: string }>(`SELECT count(*) n FROM audit_log WHERE action='VERIFICATION_OVERRIDE_RECORDED' AND entity_id=$1`, [S0])).rows[0].n);
  check("A5. Cada corrección queda con su motivo y en audit_log (154)", overridesAudited === 2, { overridesAudited });

  const SN = await shift(A, { recipient: recA }, -60, 60, [{ owm: w2.owm! }]);
  before = await fingerprint();
  const r6 = await ov(adminA.token, A, SN, w2.owm!, "check_out");
  after = await fingerprint();
  check("A6. Salida corregida sin visita abierta → 409 NO_ACTIVE_CHECK_IN y nada se escribe (antes: una salida suelta)",
    r6.status === 409 && r6.code === "NO_ACTIVE_CHECK_IN" && same(before, after).length === 0, r6);

  const SC = await shift(A, { recipient: recA }, -60, 60, [{ owm: w2.owm! }], "cancelled");
  const r7 = await ov(adminA.token, A, SC, w2.owm!, "check_in");
  check("A7. Turno cancelado → 409 SHIFT_CANCELLED", r7.status === 409 && r7.code === "SHIFT_CANCELLED", r7);

  // Turno terminado y cerrado sin servicio: primero se rectifica el cierre (154), nunca se contradice con una corrección.
  const SX = await shift(A, { recipient: recA }, -240, -120, [{ owm: w2.owm! }]);
  const close = await call("POST", `/organizations/${A}/shifts/${SX}/close-without-service`, adminA.token, { reasonCode: "caregiver_no_show", note: "Cierre ficticio de prueba" });
  before = await fingerprint();
  const r8 = await ov(adminA.token, A, SX, w2.owm!, "check_in");
  after = await fingerprint();
  check("A8. Turno cerrado sin servicio → 409 SHIFT_CLOSED_WITHOUT_SERVICE y nada se escribe",
    close.status === 201 && r8.status === 409 && r8.code === "SHIFT_CLOSED_WITHOUT_SERVICE" && same(before, after).length === 0, { close: close.status, r8 });

  // Turno completado con varias personas: quien tenía asignación aceptada y no registró su visita se corrige.
  const SM = await shift(A, { recipient: recA }, -240, -60, [{ owm: w1.owm! }, { owm: w2.owm! }]);
  await q(`INSERT INTO verification_events (organization_id,shift_id,organization_worker_membership_id,verification_method_id,event_type,occurred_at) VALUES ($1,$2,$3,$4,'check_in',now()-interval '230 minutes'),($1,$2,$3,$4,'check_out',now()-interval '70 minutes')`, [A, SM, w1.owm, method]);
  await q(`UPDATE shifts SET status='completed' WHERE id=$1`, [SM]);
  const r9a = await ov(adminA.token, A, SM, w2.owm!, "check_in"), r9b = await ov(adminA.token, A, SM, w2.owm!, "check_out");
  check("A9. Turno completado con dos cuidadoras: la segunda, con asignación aceptada, se corrige (201 y 201, con hoja de horas)",
    r9a.status === 201 && r9b.status === 201 && (await sheets(SM, w2.owm!)) === 1, { r9a: r9a.status, r9b: r9b.status });

  // Reasignación: la asignación pasa de w1 a w3 → la corrección para w1 se rechaza; para w3, se acepta.
  const SR = await shift(A, { recipient: recA }, -60, 60, [{ owm: w1.owm! }]);
  const asgSR = (await q<{ id: string }>(`SELECT id FROM assignments WHERE shift_id=$1`, [SR])).rows[0].id;
  await q(`UPDATE assignments SET organization_worker_membership_id=$2 WHERE id=$1`, [asgSR, w3.owm]);
  await q(`INSERT INTO assignment_history (organization_id,assignment_id,previous_organization_worker_membership_id,new_organization_worker_membership_id,reason) VALUES ($1,$2,$3,$4,'reasignación ficticia')`, [A, asgSR, w1.owm, w3.owm]).catch(async () => {
    await q(`INSERT INTO assignment_history (organization_id,assignment_id,new_organization_worker_membership_id,reason) VALUES ($1,$2,$3,'reasignación ficticia')`, [A, asgSR, w3.owm]);
  });
  const r10a = await ov(adminA.token, A, SR, w1.owm!, "check_in"), r10b = await ov(adminA.token, A, SR, w3.owm!, "check_in");
  check("A10. Reasignación: la persona anterior → 409; la nueva, con asignación aceptada → 201",
    r10a.status === 409 && r10a.code === "OVERRIDE_REQUIRES_ACCEPTED_ASSIGNMENT" && r10b.status === 201, { r10a, r10b: r10b.status });

  // Cuidadora desactivada: no inicia visitas nuevas por corrección, pero la agencia cierra la que dejó abierta.
  const SD = await shift(A, { recipient: recA }, -60, 60, [{ owm: w2.owm! }]);
  const SD2 = await shift(A, { recipient: recA }, -50, 70, [{ owm: w2.owm! }]);
  const r11a = await ov(adminA.token, A, SD, w2.owm!, "check_in");
  await q(`UPDATE organization_worker_memberships SET status='inactive' WHERE id=$1`, [w2.owm]);
  const r11b = await ov(adminA.token, A, SD2, w2.owm!, "check_in");
  const r11c = await ov(adminA.token, A, SD, w2.owm!, "check_out");
  await q(`UPDATE organization_worker_memberships SET status='active' WHERE id=$1`, [w2.owm]);
  check("A11. Cuidadora desactivada: entrada nueva → 409 OVERRIDE_CAREGIVER_NOT_ACTIVE; cerrar su visita abierta → 201 (corrección histórica legítima)",
    r11a.status === 201 && r11b.status === 409 && r11b.code === "OVERRIDE_CAREGIVER_NOT_ACTIVE" && r11c.status === 201, { r11a: r11a.status, r11b, r11c: r11c.status });

  // ---- Permisos y aislamiento ------------------------------------------------------------------------------------
  const SI = await shift(A, { recipient: recA }, -60, 60, [{ owm: w3.owm! }]);
  before = await fingerprint();
  const p1 = await ov(w3.token, A, SI, w3.owm!, "check_in");
  const p2 = await ov(adminB.token, A, SI, w3.owm!, "check_in");
  const p3 = await ov(adminB.token, B, SI, w3.owm!, "check_in");
  after = await fingerprint();
  check("P1. Una cuidadora no corrige (403); la administración de otra agencia, con la URL de A o con la suya, nunca 2xx ni 409 y nada cambia",
    p1.status === 403 && [403, 404].includes(p2.status) && [403, 404].includes(p3.status) && same(before, after).length === 0, { p1, p2, p3 });

  // ---- Concurrencia ------------------------------------------------------------------------------------------------
  // (a) Un retiro de la asignación ya en curso (fila borrada, sin confirmar): la corrección espera y, al confirmarse, se rechaza.
  const SK = await shift(A, { recipient: recA }, -60, 60, [{ owm: w1.owm! }]);
  const asgSK = (await q<{ id: string }>(`SELECT id FROM assignments WHERE shift_id=$1`, [SK])).rows[0].id;
  const holder = new pg.Client({ connectionString: su.toString() }); await holder.connect();
  await holder.query("BEGIN"); await holder.query(`DELETE FROM assignments WHERE id=$1`, [asgSK]);
  let done = false;
  const pending = ov(adminA.token, A, SK, w1.owm!, "check_in").then((r) => { done = true; return r; });
  await new Promise((r) => setTimeout(r, 1500));
  const waited = !done;
  await holder.query("COMMIT");
  const c1 = await pending;
  check("C1. Concurrencia con un retiro: la corrección espera la fila y, al confirmarse el retiro, responde 409 sin evidencia huérfana",
    waited && c1.status === 409 && c1.code === "OVERRIDE_REQUIRES_ACCEPTED_ASSIGNMENT" && (await events(SK, w1.owm!)) === 0, { waited, c1 });
  // (b) Un rechazo de la asignación en curso: igual.
  const SK2 = await shift(A, { recipient: recA }, -60, 60, [{ owm: w1.owm! }]);
  await holder.query("BEGIN"); await holder.query(`UPDATE assignments SET response_status='rejected' WHERE shift_id=$1`, [SK2]);
  done = false;
  const pending2 = ov(adminA.token, A, SK2, w1.owm!, "check_in").then((r) => { done = true; return r; });
  await new Promise((r) => setTimeout(r, 1500));
  const waited2 = !done;
  await holder.query("COMMIT");
  const c2 = await pending2;
  check("C2. Concurrencia con un rechazo de la asignación: espera y responde 409 sin evidencia",
    waited2 && c2.status === 409 && (await events(SK2, w1.owm!)) === 0, { waited2, c2 });
  await holder.end();
  // (c) 6 correcciones de entrada simultáneas para la misma persona: exactamente una visita.
  const SB = await shift(A, { recipient: recA }, -60, 60, [{ owm: w3.owm! }]);
  const burst = await Promise.all(Array.from({ length: 6 }, () => ov(adminA.token, A, SB, w3.owm!, "check_in")));
  check("C3. 6 entradas corregidas simultáneas → una 201 y cinco 409 ALREADY_CHECKED_IN; una sola entrada registrada",
    burst.filter((r) => r.status === 201).length === 1 && burst.filter((r) => r.status === 409 && r.code === "ALREADY_CHECKED_IN").length === 5 && (await events(SB, w3.owm!)) === 1,
    burst.map((r) => `${r.status} ${r.code ?? ""}`));

  // ---- «El servicio sí ocurrió» (154): ya exigía asignación aceptada; ahora también frente a un retiro concurrente.
  const SO = await shift(A, { recipient: recA }, -240, -120, [{ owm: w1.owm! }]);
  const omitted = (tok: string, s: string, owm: string) => call("POST", `/organizations/${A}/shifts/${s}/verification/omitted-visit-correction`, tok, { organizationWorkerMembershipId: owm, reason: "La visita ocurrió; corrección ficticia de prueba" });
  const o1 = await omitted(adminA.token, SO, w2.owm!);
  const holder2 = new pg.Client({ connectionString: su.toString() }); await holder2.connect();
  await holder2.query("BEGIN"); await holder2.query(`DELETE FROM assignments WHERE shift_id=$1`, [SO]);
  done = false;
  const pending3 = omitted(adminA.token, SO, w1.owm!).then((r) => { done = true; return r; });
  await new Promise((r) => setTimeout(r, 1500));
  const waited3 = !done;
  await holder2.query("COMMIT"); await holder2.end();
  const o2 = await pending3;
  check("O1. «El servicio sí ocurrió»: sin asignación aceptada → 409 NO_ACCEPTED_ASSIGNMENT; con un retiro concurrente, espera y responde 409 sin evidencia",
    o1.status === 409 && o1.code === "NO_ACCEPTED_ASSIGNMENT" && waited3 && o2.status === 409 && o2.code === "NO_ACCEPTED_ASSIGNMENT" && (await events(SO, w1.owm!)) === 0, { o1, waited3, o2 });
  const SO2 = await shift(A, { recipient: recA }, -240, -120, [{ owm: w1.owm! }]);
  const o3 = await omitted(adminA.token, SO2, w1.owm!);
  check("O2. «El servicio sí ocurrió» legítimo → 201 con hoja de horas pendiente", o3.status === 201 && (await sheets(SO2, w1.owm!)) === 1, o3.status);

  // ---- Hogar sin ponches (visitas): misma regla ----------------------------------------------------------------------
  const SH3 = await shift(H3, { room: roomH3 }, -30, 450, [{ owm: h3w.owm! }]);
  const SH3b = await shift(H3, { room: roomH3 }, -30, 450, []);
  const hv1 = await ov(adminH3.token, H3, SH3b, h3w.owm!, "check_in"), hv2 = await ov(adminH3.token, H3, SH3, h3w.owm!, "check_in");
  check("H1. Hogar sin ponches: sin asignación → 409; con asignación aceptada → 201",
    hv1.status === 409 && hv1.code === "OVERRIDE_REQUIRES_ACCEPTED_ASSIGNMENT" && hv2.status === 201, { hv1, hv2: hv2.status });

  // ---- Hogar con ponches: ponche manual de la administración --------------------------------------------------------
  const AT = `/organizations/${H}/residential/attendance`;
  const SHP = await shift(H, { room: roomH }, -30, 450, [{ owm: h1.owm! }]);
  const SHC = await shift(H, { room: roomH }, -30, 450, [{ owm: h1.owm! }], "cancelled");
  const manual = (s: string, owm: string, at: string) => call("POST", `${AT}/punches/manual`, adminH.token, { shiftId: s, membershipId: owm, type: "in", at, reason: "Ponche manual ficticio de prueba" });
  const nowIso = new Date().toISOString();
  before = await fingerprint();
  const m1 = await manual(SHP, h2.owm!, nowIso);
  const m2 = await manual(SHC, h1.owm!, nowIso);
  const m3 = await manual(SHP, h1.owm!, new Date(Date.now() + 3 * 3_600_000).toISOString());
  after = await fingerprint();
  check("H2. Ponche manual para alguien sin asignación → 409 ATTENDANCE_REQUIRES_ACCEPTED_ASSIGNMENT; en un turno cancelado → 409 ATTENDANCE_SHIFT_CANCELLED; a una hora futura → 409 ATTENDANCE_TIME_IN_FUTURE; nada se escribe",
    m1.status === 409 && m1.code === "ATTENDANCE_REQUIRES_ACCEPTED_ASSIGNMENT" && m2.status === 409 && m2.code === "ATTENDANCE_SHIFT_CANCELLED"
    && m3.status === 409 && m3.code === "ATTENDANCE_TIME_IN_FUTURE" && same(before, after).length === 0, { m1, m2, m3, cambios: same(before, after) });
  const m4 = await manual(SHP, h1.owm!, new Date(Date.now() - 20 * 60_000).toISOString());
  await q(`UPDATE organization_worker_memberships SET status='inactive' WHERE id=$1`, [h1.owm]);
  const m5 = await call("POST", `${AT}/punches/manual`, adminH.token, { shiftId: SHP, membershipId: h1.owm, type: "out", at: new Date(Date.now() - 60_000).toISOString(), reason: "Salida manual ficticia de prueba" });
  await q(`UPDATE organization_worker_memberships SET status='active' WHERE id=$1`, [h1.owm]);
  check("H3. Ponche manual legítimo con asignación aceptada → 201; la salida retroactiva de alguien desactivado después sigue siendo posible → 201",
    m4.status === 201 && m5.status === 201, { m4: m4.status, m5: m5.status });
  // Concurrencia: retiro de la asignación en curso → el ponche manual espera y se rechaza.
  const SHK = await shift(H, { room: roomH }, -30, 450, [{ owm: h2.owm! }]);
  const holder3 = new pg.Client({ connectionString: su.toString() }); await holder3.connect();
  await holder3.query("BEGIN"); await holder3.query(`DELETE FROM assignments WHERE shift_id=$1`, [SHK]);
  done = false;
  const pending4 = manual(SHK, h2.owm!, nowIso).then((r) => { done = true; return r; });
  await new Promise((r) => setTimeout(r, 1500));
  const waited4 = !done;
  await holder3.query("COMMIT"); await holder3.end();
  const m6 = await pending4;
  const punchesK = Number((await q<{ n: string }>(`SELECT count(*) n FROM attendance_punches WHERE shift_id=$1`, [SHK])).rows[0].n);
  check("H4. Ponche manual frente a un retiro concurrente: espera y responde 409 sin ponche", waited4 && m6.status === 409 && punchesK === 0, { waited4, m6, punchesK });
  const m7 = await call("POST", `/organizations/${H}/residential/attendance/punches/manual`, adminA.token, { shiftId: SHP, membershipId: h1.owm, type: "in", at: nowIso, reason: "Intento ficticio desde otra organización" });
  check("H5. La administración de otra organización no registra ponches manuales en el hogar (403/404)", [403, 404].includes(m7.status), m7);

  // ---- Independiente: misma regla estructural ------------------------------------------------------------------------
  const SI1 = await shift(I, { recipient: recI }, -60, 60, [{ owm: opI.owm! }]);
  const SI2 = await shift(I, { recipient: recI }, -60, 60, []);
  const i1 = await ov(opI.token, I, SI2, opI.owm!, "check_in"), i2 = await ov(opI.token, I, SI1, opI.owm!, "check_in");
  check("I1. Independiente: sin asignación aceptada → 409; con su asignación → 201 (la autocorrección queda pendiente de decisión)",
    i1.status === 409 && i1.code === "OVERRIDE_REQUIRES_ACCEPTED_ASSIGNMENT" && i2.status === 201, { i1, i2: i2.status });

  // ---- Invariante y ningún 5xx ------------------------------------------------------------------------------------
  const orphans = (await q<{ n: string }>(`
    SELECT count(*) n FROM verification_events ve
    WHERE ve.shift_id = ANY($1) AND NOT EXISTS (SELECT 1 FROM assignments a WHERE a.shift_id=ve.shift_id
      AND a.organization_worker_membership_id=ve.organization_worker_membership_id AND a.response_status='accepted')`,
    [[S0, SP, SN, SC, SX, SM, SR, SD, SD2, SI, SK, SK2, SB, SO, SO2, SH3, SH3b, SI1, SI2]])).rows[0].n;
  check("INV. Ninguna entrada o salida escrita por la API queda sin asignación aceptada (solo la huérfana sembrada en A3 a propósito)", orphans === "1", { orphans });
  const fivexx = statuses.filter((s) => s.startsWith("5"));
  check("Ningún 5xx en toda la prueba", fivexx.length === 0, fivexx);
  void supWorkerA;

  server.close(); await pool.end(); await db.end();
  await srv.query(`DROP DATABASE ${dbName} WITH (FORCE)`); await srv.end();
}

main().then(() => {
  const failed = results.filter((r) => !r.pass);
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"} | ${r.check}${r.pass ? "" : ` | ${r.detail}`}`);
  console.log(`SUPERVISOR_CORRECTIONS ${results.length - failed.length}/${results.length}`);
  process.exit(failed.length ? 1 : 0);
}).catch((error) => { console.error(error); process.exit(1); });
