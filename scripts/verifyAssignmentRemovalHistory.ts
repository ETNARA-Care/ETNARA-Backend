/**
 * 8-dic-2026 · Retirar una asignación con evidencia de servicio (hallado por el barrido IDOR V4).
 *
 * Antes: retirar la asignación de un turno completado con hoja de horas → DELETE chocaba con
 * timesheets_assignment_id_fkey → 500. Regla: retirar es planificación; con evidencia de servicio o historia
 * (turno completado, hoja de horas, historial de reasignación, o de esa persona en ese turno ponches, marcas,
 * actividades o informe) → 409 ASSIGNMENT_HAS_SERVICE_RECORD y no se escribe ni borra nada.
 *
 * App real por HTTP como app_runtime sobre la base desechable con seedDemo («Cuidado en Casa Demo»).
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=… DATABASE_URL=<app_runtime> npx tsx scripts/verifyAssignmentRemovalHistory.ts
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import pg from "pg";

for (const name of ["DATABASE_URL", "MIGRATIONS_DATABASE_URL"] as const) if (!process.env[name]) throw new Error(`${name} is required.`);
if (process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(process.env.MIGRATIONS_DATABASE_URL!)) throw new Error("Hosted database refused");

const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail: unknown = "") => results.push({ check: name, pass, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });

async function main() {
  const admin = new pg.Client({ connectionString: process.env.MIGRATIONS_DATABASE_URL });
  await admin.connect();
  const q = <T extends pg.QueryResultRow = pg.QueryResultRow>(s: string, p: unknown[] = []) => admin.query<T>(s, p);
  const { hashPassword } = await import("../src/security/password.js");
  const { createApp } = await import("../src/app.js");
  const { pool } = await import("../src/config/db.js");
  const role = (await pool.query<{ r: string; bypass: boolean }>(`SELECT current_user AS r, (SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname=current_user) AS bypass`)).rows[0];
  check("La app corre como app_runtime sin poder saltarse RLS", role.r === "app_runtime" && role.bypass === false, role);
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const orgA = (await q<{ id: string }>(`SELECT id FROM organizations WHERE name='Cuidado en Casa Demo' LIMIT 1`)).rows[0]?.id;
  if (!orgA) throw new Error("seedDemo first");
  const tag = randomUUID().slice(0, 8);
  const password = randomBytes(18).toString("hex");
  const hash = await hashPassword(password);
  async function user(label: string, orgId: string, roleCode: string) {
    const email = `removal-${label}-${tag}@example.invalid`;
    const id = (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active') RETURNING id`, [email, hash])).rows[0].id;
    const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [id, orgId])).rows[0].id;
    await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code=$3`, [m, orgId, roleCode]);
    const login = await fetch(`${base}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
    const token = (await login.json() as { token: string }).token;
    await fetch(`${base}/me/active-organization`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ organizationId: orgId }) });
    return { id, token };
  }
  const orgB = (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,'HOME_CARE_AGENCY','active') RETURNING id`, [`Retiro B ${tag}`])).rows[0].id;
  const aAdmin = await user("a-admin", orgA, "ORGANIZATION_ADMIN");
  const bAdmin = await user("b-admin", orgB, "ORGANIZATION_ADMIN");

  const recipient = (await q<{ id: string }>(`SELECT id FROM care_recipients WHERE organization_id=$1 ORDER BY created_at LIMIT 1`, [orgA])).rows[0].id;
  const owm = (await q<{ id: string }>(`SELECT id FROM organization_worker_memberships WHERE organization_id=$1 AND status='active' ORDER BY created_at, id LIMIT 1`, [orgA])).rows[0].id;
  const method = (await q<{ id: string }>(`SELECT id FROM verification_methods WHERE code='PIN'`)).rows[0].id;
  let day = 30;
  async function shiftWithAssignment() {
    day++;
    const start = new Date(Date.now() + day * 86_400_000); start.setUTCHours(13, 0, 0, 0);
    const shift = (await q<{ id: string }>(`INSERT INTO shifts (organization_id,care_recipient_id,scheduled_start,scheduled_end,status) VALUES ($1,$2,$3,$4,'confirmed') RETURNING id`,
      [orgA, recipient, start.toISOString(), new Date(start.getTime() + 2 * 3_600_000).toISOString()])).rows[0].id;
    const assignment = (await q<{ id: string }>(`INSERT INTO assignments (organization_id,shift_id,organization_worker_membership_id,care_recipient_id,response_status,responded_at) VALUES ($1,$2,$3,$4,'accepted',now()) RETURNING id`,
      [orgA, shift, owm, recipient])).rows[0].id;
    return { shift, assignment };
  }
  const event = (shift: string, type: "check_in" | "check_out", minutesAgo: number) =>
    q(`INSERT INTO verification_events (organization_id,shift_id,organization_worker_membership_id,verification_method_id,event_type,occurred_at) VALUES ($1,$2,$3,$4,$5,now() - make_interval(mins => $6))`,
      [orgA, shift, owm, method, type, minutesAgo]);
  const remove = async (token: string, shift: string, assignment: string, org = orgA) => {
    const r = await fetch(`${base}/organizations/${org}/shifts/${shift}/assignments/${assignment}`, {
      method: "PATCH", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ reason: "Prueba ficticia de retiro de asignación" }),
    });
    const text = await r.text();
    let code: string | undefined; try { code = (JSON.parse(text) as { error?: string }).error; } catch { /* sin cuerpo */ }
    return { status: r.status, code };
  };
  // Huella de todo lo que el retiro NO debe tocar cuando se rechaza.
  const TABLES = ["assignments", "timesheets", "verification_events", "assignment_history", "assignment_removal_audit", "shifts", "attendance_punches", "care_events", "shift_reports", "invoices", "invoice_lines"];
  const fingerprint = async () => {
    const out: Record<string, string> = {};
    for (const t of TABLES) out[t] = (await q<{ h: string | null }>(`SELECT md5(string_agg(md5(x::text), '' ORDER BY md5(x::text))) AS h FROM ${t} x`).catch(() => ({ rows: [{ h: "n/a" }] }))).rows[0].h ?? "∅";
    return out;
  };
  const statuses: number[] = [];
  const track = <T extends { status: number }>(r: T) => { statuses.push(r.status); return r; };

  // 1. Turno completado con hoja de horas (el caso del 500).
  // Turno pasado y completado, con ponches y hoja de horas (lo crea la prueba: no depende de otras suites).
  const past = new Date(Date.now() - 3 * 86_400_000); past.setUTCHours(13, 0, 0, 0);
  const pastEnd = new Date(past.getTime() + 2 * 3_600_000);
  const sheetShift = (await q<{ id: string }>(`INSERT INTO shifts (organization_id,care_recipient_id,scheduled_start,scheduled_end,status) VALUES ($1,$2,$3,$4,'completed') RETURNING id`,
    [orgA, recipient, past.toISOString(), pastEnd.toISOString()])).rows[0].id;
  const sheetAssignment = (await q<{ id: string }>(`INSERT INTO assignments (organization_id,shift_id,organization_worker_membership_id,care_recipient_id,response_status,responded_at) VALUES ($1,$2,$3,$4,'accepted',$5) RETURNING id`,
    [orgA, sheetShift, owm, recipient, past.toISOString()])).rows[0].id;
  await q(`INSERT INTO verification_events (organization_id,shift_id,organization_worker_membership_id,verification_method_id,event_type,occurred_at) VALUES ($1,$2,$3,$4,'check_in',$5),($1,$2,$3,$4,'check_out',$6)`,
    [orgA, sheetShift, owm, method, past.toISOString(), pastEnd.toISOString()]);
  await q(`INSERT INTO timesheets (organization_id,shift_id,assignment_id,organization_worker_membership_id,care_recipient_id,check_in_at,check_out_at,recorded_minutes) VALUES ($1,$2,$3,$4,$5,$6,$7,120)`,
    [orgA, sheetShift, sheetAssignment, owm, recipient, past.toISOString(), pastEnd.toISOString()]);
  const withSheet = { shift_id: sheetShift, assignment_id: sheetAssignment };
  let before = await fingerprint();
  const r1 = track(await remove(aAdmin.token, withSheet.shift_id, withSheet.assignment_id));
  let after = await fingerprint();
  check("Turno con hoja de horas → 409 ASSIGNMENT_HAS_SERVICE_RECORD (antes 500)", r1.status === 409 && r1.code === "ASSIGNMENT_HAS_SERVICE_RECORD", r1);
  check("…y no se escribe ni borra nada (asignación, hoja, ponches, auditoría, turno, facturación)", TABLES.every((t) => before[t] === after[t]), TABLES.filter((t) => before[t] !== after[t]));

  // 2. Ponches de entrada y salida sin hoja de horas todavía.
  const punched = await shiftWithAssignment();
  await event(punched.shift, "check_in", 120); await event(punched.shift, "check_out", 10);
  before = await fingerprint();
  const r2 = track(await remove(aAdmin.token, punched.shift, punched.assignment));
  after = await fingerprint();
  check("Visita cerrada (entrada y salida) sin hoja → 409 y nada cambia", r2.status === 409 && r2.code === "ASSIGNMENT_HAS_SERVICE_RECORD" && TABLES.every((t) => before[t] === after[t]), r2);

  // 3. Solo historial de reasignación.
  const reassigned = await shiftWithAssignment();
  await q(`INSERT INTO assignment_history (organization_id,assignment_id,new_organization_worker_membership_id,reason) VALUES ($1,$2,$3,'reasignación ficticia')`, [orgA, reassigned.assignment, owm]);
  const r3 = track(await remove(aAdmin.token, reassigned.shift, reassigned.assignment));
  const historyKept = (await q<{ n: string }>(`SELECT count(*) AS n FROM assignment_history WHERE assignment_id=$1`, [reassigned.assignment])).rows[0].n === "1";
  check("Asignación con historial de reasignación → 409 y el historial se conserva", r3.status === 409 && r3.code === "ASSIGNMENT_HAS_SERVICE_RECORD" && historyKept, { ...r3, historyKept });

  // 4. Visita abierta: se mantiene el 409 que ya existía.
  const open = await shiftWithAssignment();
  await event(open.shift, "check_in", 15);
  const r4 = track(await remove(aAdmin.token, open.shift, open.assignment));
  check("Visita abierta → sigue siendo 409 ASSIGNMENT_HAS_ACTIVE_VISIT", r4.status === 409 && r4.code === "ASSIGNMENT_HAS_ACTIVE_VISIT", r4);

  // 5. Otra organización: nunca 2xx, nunca 409 (no revela el estado de la asignación ajena) y nada cambia.
  const clean = await shiftWithAssignment();
  before = await fingerprint();
  const r5 = track(await remove(bAdmin.token, clean.shift, clean.assignment));
  const r5b = track(await remove(bAdmin.token, withSheet.shift_id, withSheet.assignment_id));
  after = await fingerprint();
  check("Administración de otra organización → 403/404 en ambos casos y nada cambia", [403, 404].includes(r5.status) && [403, 404].includes(r5b.status) && TABLES.every((t) => before[t] === after[t]), { limpia: r5, conHoja: r5b });
  const r5c = track(await remove(bAdmin.token, clean.shift, clean.assignment, orgB));
  check("…también con su propia organización en la URL y los ids de A", [403, 404].includes(r5c.status), r5c);

  // 6. Repetido y concurrente sobre el caso con hoja: siempre 409, nunca 500.
  const burst = await Promise.all(Array.from({ length: 6 }, () => remove(aAdmin.token, withSheet.shift_id, withSheet.assignment_id)));
  burst.forEach(track);
  check("6 retiros concurrentes del caso con hoja → todos 409, ninguno 5xx", burst.every((r) => r.status === 409), burst.map((r) => r.status));

  // 7. Regresión: una asignación limpia (sin evidencia) se sigue retirando, con auditoría y el turno vuelve a sin asignar.
  const auditBefore = Number((await q<{ n: string }>(`SELECT count(*) AS n FROM assignment_removal_audit WHERE assignment_id=$1`, [clean.assignment])).rows[0].n);
  const r7 = track(await remove(aAdmin.token, clean.shift, clean.assignment));
  const gone = (await q(`SELECT 1 FROM assignments WHERE id=$1`, [clean.assignment])).rowCount === 0;
  const audited = Number((await q<{ n: string }>(`SELECT count(*) AS n FROM assignment_removal_audit WHERE assignment_id=$1`, [clean.assignment])).rows[0].n) === auditBefore + 1;
  const shiftStatus = (await q<{ status: string }>(`SELECT status FROM shifts WHERE id=$1`, [clean.shift])).rows[0].status;
  check("Asignación sin evidencia → 200, se retira con su auditoría y el turno queda sin asignar", r7.status === 200 && gone && audited && shiftStatus === "unassigned", { ...r7, gone, audited, shiftStatus });

  // 8. Turno con varios cuidadores: la evidencia de una persona no bloquea retirar a otra, y nunca se toca la ajena.
  const owm2 = (await q<{ id: string }>(`SELECT id FROM organization_worker_memberships WHERE organization_id=$1 AND status='active' AND id<>$2 ORDER BY created_at, id LIMIT 1`, [orgA, owm])).rows[0]?.id;
  if (owm2) {
    const multi = await shiftWithAssignment();
    const second = (await q<{ id: string }>(`INSERT INTO assignments (organization_id,shift_id,organization_worker_membership_id,care_recipient_id,response_status,responded_at) VALUES ($1,$2,$3,$4,'accepted',now()) RETURNING id`,
      [orgA, multi.shift, owm2, recipient])).rows[0].id;
    await q(`INSERT INTO verification_events (organization_id,shift_id,organization_worker_membership_id,verification_method_id,event_type,occurred_at) VALUES ($1,$2,$3,$4,'check_in',now()-interval '90 minutes'),($1,$2,$3,$4,'check_out',now()-interval '5 minutes')`,
      [orgA, multi.shift, owm2, method]);
    const evidenceBefore = (await q<{ n: string }>(`SELECT count(*) AS n FROM verification_events WHERE shift_id=$1 AND organization_worker_membership_id=$2`, [multi.shift, owm2])).rows[0].n;
    const r8a = track(await remove(aAdmin.token, multi.shift, multi.assignment));
    const r8b = track(await remove(aAdmin.token, multi.shift, second));
    const secondKept = (await q(`SELECT 1 FROM assignments WHERE id=$1`, [second])).rowCount === 1;
    const evidenceAfter = (await q<{ n: string }>(`SELECT count(*) AS n FROM verification_events WHERE shift_id=$1 AND organization_worker_membership_id=$2`, [multi.shift, owm2])).rows[0].n;
    const multiStatus = (await q<{ status: string }>(`SELECT status FROM shifts WHERE id=$1`, [multi.shift])).rows[0].status;
    check("Varios cuidadores: se retira a quien no tiene evidencia (200); a quien sí la tiene, 409; su asignación, ponches y el estado del turno se conservan",
      r8a.status === 200 && r8b.status === 409 && r8b.code === "ASSIGNMENT_HAS_SERVICE_RECORD" && secondKept && evidenceBefore === evidenceAfter && multiStatus !== "unassigned",
      { sinEvidencia: r8a, conEvidencia: r8b, secondKept, multiStatus });
  } else check("Varios cuidadores (requiere dos cuidadores en la agencia de demostración)", false, "solo hay un cuidador activo");

  // 9. Atomicidad (a): un escritor tiene el cerrojo del turno y registra evidencia; el retiro espera y luego ve la evidencia.
  const lockKey = (shift: string) => `shift-evidence:${orgA}:${shift}`;
  const race1 = await shiftWithAssignment();
  const writer = new pg.Client({ connectionString: process.env.MIGRATIONS_DATABASE_URL });
  await writer.connect();
  await writer.query("BEGIN");
  await writer.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [lockKey(race1.shift)]);
  let removalDone = false;
  const pendingRemoval = remove(aAdmin.token, race1.shift, race1.assignment).then((r) => { removalDone = true; return r; });
  await new Promise((r) => setTimeout(r, 1500));
  const waitedForLock = !removalDone;
  await writer.query(`INSERT INTO verification_events (organization_id,shift_id,organization_worker_membership_id,verification_method_id,event_type,occurred_at) VALUES ($1,$2,$3,$4,'check_in',now()-interval '60 minutes'),($1,$2,$3,$4,'check_out',now()-interval '1 minute')`,
    [orgA, race1.shift, owm, method]);
  await writer.query("COMMIT");
  const r9 = track(await pendingRemoval);
  const race1Kept = (await q(`SELECT 1 FROM assignments WHERE id=$1`, [race1.assignment])).rowCount === 1;
  check("Atomicidad: con el cerrojo tomado por un escritor, el retiro espera y, al registrarse la evidencia, responde 409 sin borrar",
    waitedForLock && r9.status === 409 && r9.code === "ASSIGNMENT_HAS_SERVICE_RECORD" && race1Kept, { waitedForLock, ...r9, race1Kept });

  // 10. Atomicidad (b): el retiro tiene el cerrojo y borra; un ponche de entrada espera y luego no encuentra la asignación.
  const cgEmail = `removal-cg-${tag}@example.invalid`;
  const cgUser = (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active') RETURNING id`, [cgEmail, hash])).rows[0].id;
  const cgMem = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [cgUser, orgA])).rows[0].id;
  await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code='WORKER'`, [cgMem, orgA]);
  const cgWorker = (await q<{ id: string }>(`INSERT INTO workers (user_id,display_name) VALUES ($1,'Cuidadora ficticia') RETURNING id`, [cgUser])).rows[0].id;
  const cgOwm = (await q<{ id: string }>(`INSERT INTO organization_worker_memberships (worker_id,organization_id,status,internal_role) VALUES ($1,$2,'active','caregiver') RETURNING id`, [cgWorker, orgA])).rows[0].id;
  const cgLogin = await fetch(`${base}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: cgEmail, password }) });
  const cgToken = (await cgLogin.json() as { token: string }).token;
  await fetch(`${base}/me/active-organization`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${cgToken}` }, body: JSON.stringify({ organizationId: orgA }) });
  const nowStart = new Date(Date.now() - 30 * 60_000);
  const race2Shift = (await q<{ id: string }>(`INSERT INTO shifts (organization_id,care_recipient_id,scheduled_start,scheduled_end,status) VALUES ($1,$2,$3,$4,'confirmed') RETURNING id`,
    [orgA, recipient, nowStart.toISOString(), new Date(nowStart.getTime() + 3 * 3_600_000).toISOString()])).rows[0].id;
  const race2Assignment = (await q<{ id: string }>(`INSERT INTO assignments (organization_id,shift_id,organization_worker_membership_id,care_recipient_id,response_status,responded_at) VALUES ($1,$2,$3,$4,'accepted',now()) RETURNING id`,
    [orgA, race2Shift, cgOwm, recipient])).rows[0].id;
  const remover = new pg.Client({ connectionString: process.env.MIGRATIONS_DATABASE_URL });
  await remover.connect();
  await remover.query("BEGIN");
  await remover.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [lockKey(race2Shift)]);
  let checkInDone = false;
  const pendingCheckIn = fetch(`${base}/organizations/${orgA}/shifts/${race2Shift}/check-in`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${cgToken}` }, body: JSON.stringify({ verificationMethodCode: "CAREGIVER_SESSION" }),
  }).then(async (r) => { checkInDone = true; const t = await r.text(); let code: string | undefined; try { code = (JSON.parse(t) as { error?: string }).error; } catch { /* */ } return { status: r.status, code }; });
  await new Promise((r) => setTimeout(r, 1500));
  const checkInWaited = !checkInDone;
  await remover.query(`DELETE FROM assignments WHERE id=$1`, [race2Assignment]);
  await remover.query("COMMIT");
  const r10 = track(await pendingCheckIn);
  const orphan = Number((await q<{ n: string }>(`SELECT count(*) AS n FROM verification_events WHERE shift_id=$1 AND organization_worker_membership_id=$2`, [race2Shift, cgOwm])).rows[0].n);
  check("Atomicidad: con el cerrojo tomado por el retiro, el ponche espera y, ya sin asignación, se rechaza (4xx) sin dejar evidencia huérfana",
    checkInWaited && r10.status >= 400 && r10.status < 500 && orphan === 0, { checkInWaited, ...r10, orphan });
  await writer.end(); await remover.end();

  // 11. Hogar (RESIDENTIAL_CARE_HOME): con evidencia → 409; sin evidencia → 200.
  const orgH = (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,'RESIDENTIAL_CARE_HOME','active') RETURNING id`, [`Retiro Hogar ${tag}`])).rows[0].id;
  const locH = (await q<{ id: string }>(`INSERT INTO locations (organization_id,name) VALUES ($1,$2) RETURNING id`, [orgH, `Hogar ficticio ${tag}`])).rows[0].id;
  const roomH = (await q<{ room_id: string }>(`SELECT room_id FROM establishment_technical_rooms WHERE location_id=$1`, [locH])).rows[0]?.room_id;
  const hAdmin = await user("h-admin", orgH, "ORGANIZATION_ADMIN");
  const hUser = (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active') RETURNING id`, [`removal-h-cg-${tag}@example.invalid`, hash])).rows[0].id;
  const hWorker = (await q<{ id: string }>(`INSERT INTO workers (user_id,display_name) VALUES ($1,'Personal ficticio') RETURNING id`, [hUser])).rows[0].id;
  const hOwm = (await q<{ id: string }>(`INSERT INTO organization_worker_memberships (worker_id,organization_id,status,internal_role) VALUES ($1,$2,'active','caregiver') RETURNING id`, [hWorker, orgH])).rows[0].id;
  const homeShift = async () => {
    day++;
    const st = new Date(Date.now() + day * 86_400_000); st.setUTCHours(13, 0, 0, 0);
    const sh = (await q<{ id: string }>(`INSERT INTO shifts (organization_id,room_id,scheduled_start,scheduled_end,status) VALUES ($1,$2,$3,$4,'confirmed') RETURNING id`,
      [orgH, roomH, st.toISOString(), new Date(st.getTime() + 8 * 3_600_000).toISOString()])).rows[0].id;
    const as = (await q<{ id: string }>(`INSERT INTO assignments (organization_id,shift_id,organization_worker_membership_id,response_status,responded_at) VALUES ($1,$2,$3,'accepted',now()) RETURNING id`, [orgH, sh, hOwm])).rows[0].id;
    return { shift: sh, assignment: as };
  };
  if (roomH) {
    const hp = await homeShift();
    // Las marcas de asistencia exigen el interruptor de ponches del hogar (su disparador lo impide si está apagado), así que
    // aquí la evidencia es una hoja de horas, que los hogares también llevan (F0.1). La consulta de marcas la cubre la prueba estática.
    await q(`INSERT INTO timesheets (organization_id,shift_id,assignment_id,organization_worker_membership_id,check_in_at,check_out_at,recorded_minutes) VALUES ($1,$2,$3,$4,now()-interval '9 hours',now()-interval '1 hour',480)`,
      [orgH, hp.shift, hp.assignment, hOwm]);
    const r11a = track(await remove(hAdmin.token, hp.shift, hp.assignment, orgH));
    const hc = await homeShift();
    const r11b = track(await remove(hAdmin.token, hc.shift, hc.assignment, orgH));
    check("Hogar: con hoja de horas → 409; sin evidencia → 200", r11a.status === 409 && r11a.code === "ASSIGNMENT_HAS_SERVICE_RECORD" && r11b.status === 200, { conHoja: r11a, limpia: r11b });
  } else check("Hogar: habitación técnica creada", false, "sin habitación técnica");

  // 12. Independiente (INDEPENDENT_PROVIDER): misma regla. La modalidad se enciende solo en esta base desechable y se restaura.
  const indWasOn = (await q<{ enabled: boolean }>(`SELECT enabled FROM platform_modalities WHERE code='INDEPENDENT_PROVIDER'`)).rows[0]?.enabled === true;
  if (!indWasOn) {
    await q(`SELECT app_ops_authorize_modality_activation('INDEPENDENT_PROVIDER','retiro local','Prueba de retiro de asignaciones con datos ficticios (base desechable)',5)`);
    await q(`UPDATE platform_modalities SET enabled=true, updated_at=now() WHERE code='INDEPENDENT_PROVIDER'`);
  }
  const orgI = (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,'INDEPENDENT_PROVIDER','active') RETURNING id`, [`Retiro Independiente ${tag}`])).rows[0].id;
  if (!indWasOn) await q(`UPDATE platform_modalities SET enabled=false, updated_at=now() WHERE code='INDEPENDENT_PROVIDER'`);
  const iAdmin = await user("i-admin", orgI, "ORGANIZATION_ADMIN");
  const iWorker = (await q<{ id: string }>(`INSERT INTO workers (user_id,display_name) VALUES ($1,'Independiente ficticia') RETURNING id`, [iAdmin.id])).rows[0].id;
  const iOwm = (await q<{ id: string }>(`INSERT INTO organization_worker_memberships (worker_id,organization_id,status,internal_role) VALUES ($1,$2,'active','caregiver') RETURNING id`, [iWorker, orgI])).rows[0].id;
  const iRec = (await q<{ id: string }>(`INSERT INTO care_recipients (organization_id,first_name,last_name,status) VALUES ($1,'Cliente','Ficticio','active') RETURNING id`, [orgI])).rows[0].id;
  const indShift = async (status: string, offsetDays: number) => {
    const st = new Date(Date.now() + offsetDays * 86_400_000); st.setUTCHours(13, 0, 0, 0);
    const sh = (await q<{ id: string }>(`INSERT INTO shifts (organization_id,care_recipient_id,scheduled_start,scheduled_end,status) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [orgI, iRec, st.toISOString(), new Date(st.getTime() + 2 * 3_600_000).toISOString(), status])).rows[0].id;
    const as = (await q<{ id: string }>(`INSERT INTO assignments (organization_id,shift_id,organization_worker_membership_id,care_recipient_id,response_status,responded_at) VALUES ($1,$2,$3,$4,'accepted',now()) RETURNING id`, [orgI, sh, iOwm, iRec])).rows[0].id;
    return { shift: sh, assignment: as, start: st };
  };
  const ic = await indShift("completed", -2);
  await q(`INSERT INTO timesheets (organization_id,shift_id,assignment_id,organization_worker_membership_id,care_recipient_id,check_in_at,check_out_at,recorded_minutes) VALUES ($1,$2,$3,$4,$5,$6,$6::timestamptz + interval '2 hours',120)`,
    [orgI, ic.shift, ic.assignment, iOwm, iRec, ic.start.toISOString()]);
  const r12a = track(await remove(iAdmin.token, ic.shift, ic.assignment, orgI));
  const ifree = await indShift("confirmed", 40);
  const r12b = track(await remove(iAdmin.token, ifree.shift, ifree.assignment, orgI));
  check("Independiente: con hoja de horas → 409; sin evidencia → 200 (la regla no depende de la modalidad)",
    r12a.status === 409 && r12a.code === "ASSIGNMENT_HAS_SERVICE_RECORD" && r12b.status === 200, { conHoja: r12a, limpia: r12b });

  check("Ninguna respuesta 5xx en toda la prueba", statuses.every((s) => s < 500), statuses);

  server.close(); await pool.end(); await admin.end();
  console.log("\n| Comprobación | Resultado | Detalle |\n|---|---|---|");
  for (const r of results) console.log(`| ${r.check} | ${r.pass ? "PASS" : "FAIL"} | ${r.detail.replace(/\|/g, "/").slice(0, 600)} |`);
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\nASSIGNMENT_REMOVAL_HISTORY ${results.length - failed}/${results.length} PASS`);
  if (failed) process.exit(1);
}

main().catch((e) => { console.error("verifyAssignmentRemovalHistory failed:", e); process.exit(1); });
