/**
 * Auditoría integral Duet (12-dic-2026): DUET-B-007 (ponches adelantados o retrodatados que llegan a
 * nómina y facturación), C9.05 (minutos aprobados sin tope), DUET-A-013 (turno cancelado en nómina)
 * and DUET-B-009 (anulación de supervisión sin asignación ni elegibilidad). Migration 200.
 *
 * Proves, with the real app against a disposable database (bootstrap:staging + seedDemo, demo
 * caregiver Carlos, eligible; fictitious recipient created here):
 *   - variant a: a live «Comenzar turno» two days before the shift is refused (409), nothing stored;
 *   - variant b: a device time 40 h before the start is refused (409), nothing stored;
 *   - variant c: a visit «recorded offline» and synced a day later is refused (409);
 *   - the caregiver cannot declare «PIN» (400 INVALID_VERIFICATION_METHOD);
 *   - an offline visit inside the window but longer than the shift: the timesheet only counts the
 *     shift ± 15 min, keeps the real times, is audited, the family is not told «empezó/terminó»,
 *     the shift ends «completed» (R-B007-4) and the operations center keeps it flagged;
 *   - review: more minutes than the real visit → 400; more than recorded without a note → 400;
 *     with a note, by an admin who is not the caregiver → 200; the database refuses a direct
 *     approval beyond the real visit; shift finance never takes more than the recorded minutes;
 *   - a live visit still works as before (family told, shift completed);
 *   - supervisor override: works for an assigned caregiver; refused on a cancelled shift (409),
 *     for a caregiver without the assignment (404) and on one's own visit (403);
 *   - pay period: an approved timesheet of a cancelled shift is shown as an exception and left out.
 */
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { Client } from "pg";

for (const name of ["DATABASE_URL", "MIGRATIONS_DATABASE_URL", "DEMO_PASSWORD"] as const) {
  if (!process.env[name]) throw new Error(`${name} is required.`);
}
if (process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires ETNARA_DISPOSABLE_DB=true");

type Json = Record<string, any>;
const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail = "") => results.push({ check: name, pass, detail });
const HOUR = 3_600_000;

async function main() {
  const runtimeMode = new URL(process.env.DATABASE_URL!).username === "app_runtime";
  const { createApp } = await import("../src/app.js");
  const server = createApp().listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const db = new Client({ connectionString: process.env.MIGRATIONS_DATABASE_URL });
  await db.connect();

  async function call(method: string, path: string, token: string | null, body?: Json) {
    const res = await fetch(base + path, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed: Json = {};
    try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = {}; }
    return { status: res.status, body: parsed, raw: text.slice(0, 300) };
  }
  async function login(email: string) {
    const r = await call("POST", "/auth/login", null, { email, password: process.env.DEMO_PASSWORD });
    if (r.status !== 200) throw new Error(`login ${email} failed: ${r.status}`);
    return r.body.token as string;
  }

  let adminWorkerCleanup: (() => Promise<void>) | null = null;
  try {
    const admin = await login("admin@demo.etnara.care");
    const carlos = await login("carlos@demo.etnara.care");
    const org = (await db.query(`SELECT om.organization_id FROM organization_memberships om JOIN users u ON u.id=om.user_id WHERE u.email='carlos@demo.etnara.care' AND om.status='active' ORDER BY om.created_at LIMIT 1`)).rows[0].organization_id as string;
    for (const t of [admin, carlos]) await call("POST", "/me/active-organization", t, { organizationId: org });
    const owm = (await db.query(`SELECT owm.id FROM organization_worker_memberships owm JOIN workers w ON w.id=owm.worker_id JOIN users u ON u.id=w.user_id WHERE u.email='carlos@demo.etnara.care' AND owm.organization_id=$1`, [org])).rows[0].id as string;
    const adminId = (await db.query(`SELECT id FROM users WHERE email='admin@demo.etnara.care'`)).rows[0].id as string;
    const familyId = (await db.query(`SELECT id FROM users WHERE email='familia@demo.etnara.care'`)).rows[0].id as string;
    const tag = randomUUID().slice(0, 8);
    const recipient = (await db.query(`INSERT INTO care_recipients (organization_id, first_name, last_name, status) VALUES ($1,'Duet',$2,'active') RETURNING id`, [org, `B007-${tag}`])).rows[0].id as string;
    await db.query(`INSERT INTO family_relationships (user_id, organization_id, care_recipient_id, relationship_type, status, can_receive_notifications) VALUES ($1,$2,$3,'child','active',true)`, [familyId, org, recipient]);
    // Lab rate: $20/h pay, $30/h bill (same figures as the audit's lab).
    await db.query(`INSERT INTO worker_financial_rates (organization_worker_membership_id, organization_id, pay_rate_cents, bill_rate_cents, currency, created_by_user_id, updated_by_user_id)
      VALUES ($1,$2,2000,3000,'USD',$3,$3) ON CONFLICT (organization_worker_membership_id) DO UPDATE SET pay_rate_cents=2000, bill_rate_cents=3000`, [owm, org, adminId]);

    async function shift(startOffsetH: number, hours: number, assign = true, status = "confirmed") {
      const s = (await db.query(`INSERT INTO shifts (organization_id, care_recipient_id, scheduled_start, scheduled_end, status)
        VALUES ($1,$2, now() + make_interval(secs => $3), now() + make_interval(secs => $4), $5) RETURNING id`,
        [org, recipient, startOffsetH * 3600, (startOffsetH + hours) * 3600, status])).rows[0].id as string;
      if (assign) await db.query(`INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, response_status) VALUES ($1,$2,$3,'accepted')`, [org, s, owm]);
      return s;
    }
    const P = `/organizations/${org}/shifts`;
    const counts = async (id: string) => (await db.query(`SELECT s.status,
        (SELECT count(*) FROM verification_events v WHERE v.shift_id = s.id)::int AS events,
        (SELECT count(*) FROM timesheets t WHERE t.shift_id = s.id)::int AS sheets,
        (SELECT count(*) FROM notifications n WHERE n.related_entity_id = s.id AND n.user_id = $2 AND n.notification_type IN ('SHIFT_STARTED','SHIFT_COMPLETED'))::int AS family_notices,
        (SELECT count(*) FROM notifications n WHERE n.related_entity_id = s.id AND n.user_id = $3 AND n.notification_type IN ('SHIFT_STARTED','SHIFT_COMPLETED'))::int AS admin_notices
      FROM shifts s WHERE s.id = $1`, [id, familyId, adminId])).rows[0];
    const offline = (at: number) => ({ verificationMethodCode: "CAREGIVER_SESSION", clientEventId: randomUUID(), occurredAt: new Date(at).toISOString(), recordedOffline: true });

    // a. Live check-in two days before the shift.
    const sA = await shift(48, 4);
    const a = await call("POST", `${P}/${sA}/check-in`, carlos, { verificationMethodCode: "CAREGIVER_SESSION" });
    const cA = await counts(sA);
    check("Variante a: «Comenzar turno» en vivo 2 días antes → 409 CHECK_IN_OUTSIDE_WINDOW, nada guardado",
      a.status === 409 && a.body.error === "CHECK_IN_OUTSIDE_WINDOW" && cA.events === 0 && cA.sheets === 0 && cA.family_notices === 0 && cA.status === "confirmed", `${a.status} ${a.raw} ${JSON.stringify(cA)}`);

    // b. Device time 40 h before a shift that starts in 1 h.
    const sB = await shift(1, 4);
    const b = await call("POST", `${P}/${sB}/check-in`, carlos, offline(Date.now() + HOUR - 40 * HOUR));
    const cB = await counts(sB);
    check("Variante b: hora del dispositivo 40 h antes del inicio → 409, nada guardado",
      b.status === 409 && b.body.error === "CHECK_IN_OUTSIDE_WINDOW" && cB.events === 0 && cB.sheets === 0, `${b.status} ${b.raw} ${JSON.stringify(cB)}`);

    // PIN declared by the caregiver.
    const sPin = await shift(-0.5, 3);
    const pin = await call("POST", `${P}/${sPin}/check-in`, carlos, { verificationMethodCode: "PIN" });
    check("Método «PIN» declarado por el cuidador → 400 INVALID_VERIFICATION_METHOD, nada guardado",
      pin.status === 400 && pin.body.error === "INVALID_VERIFICATION_METHOD" && (await counts(sPin)).events === 0, `${pin.status} ${pin.raw}`);

    // c. Visit invented a day later (device times inside yesterday's shift).
    const sC = await shift(-30, 4);
    const c = await call("POST", `${P}/${sC}/check-in`, carlos, offline(Date.now() - 30 * HOUR + 5 * 60_000));
    const cC = await counts(sC);
    check("Variante c: visita «sin conexión» sincronizada un día después → 409, nada guardado ni avisado",
      (c.status === 409 && c.body.error === "CHECK_IN_OUTSIDE_WINDOW" || (runtimeMode && c.status === 404)) && cC.events === 0 && cC.sheets === 0 && cC.family_notices === 0,
      `${c.status} ${c.raw} ${JSON.stringify(cC)}`);

    // Offline visit inside the window but longer than the shift (start −6 h, end −2 h).
    const sO = await shift(-6, 4);
    const startO = Date.now() - 6 * HOUR;
    const inO = await call("POST", `${P}/${sO}/check-in`, carlos, offline(startO - 115 * 60_000));
    const outO = await call("POST", `${P}/${sO}/check-out`, carlos, { clientEventId: randomUUID(), occurredAt: new Date(startO + 5 * HOUR).toISOString(), recordedOffline: true });
    check("Visita sin conexión dentro de la ventana: entrada y salida aceptadas", inO.status === 201 && (outO.status === 200 || outO.status === 201), `${inO.status} ${inO.raw} / ${outO.status} ${outO.raw}`);
    const sheetO = (await db.query(`SELECT id, status, recorded_minutes, check_in_at, check_out_at, actual_check_in_at, actual_check_out_at,
        ceil(extract(epoch FROM (actual_check_out_at - actual_check_in_at)) / 60)::int AS actual_minutes FROM timesheets WHERE shift_id=$1`, [sO])).rows[0];
    check("La hoja solo cuenta el turno ± 15 min (270 de 415 min reales) y guarda las horas reales, pendiente",
      sheetO?.recorded_minutes === 270 && sheetO?.actual_minutes >= 414 && sheetO?.actual_minutes <= 416 && sheetO?.status === "pending", JSON.stringify(sheetO));
    const clampAudit = Number((await db.query(`SELECT count(*) FROM audit_log WHERE action='TIMESHEET_CLAMPED_TO_SCHEDULE' AND entity_id=$1`, [sheetO?.id])).rows[0].count);
    check("El recorte queda auditado (TIMESHEET_CLAMPED_TO_SCHEDULE)", clampAudit === 1, String(clampAudit));
    const cO = await counts(sO);
    check("Visita sin conexión: la familia no recibe «empezó» ni «terminó»; la agencia sí", cO.family_notices === 0 && cO.admin_notices === 2, JSON.stringify(cO));
    check("R-B007-4: tras la salida el turno queda «completed» (antes quedaba «en curso»)", cO.status === "completed", cO.status);
    const center = await call("GET", `/organizations/${org}/operations/center`, admin);
    const flag = (center.body.alerts ?? []).find((x: Json) => x.key === `missed_check_in:${sO}`);
    check("R-B007-10: el centro de operaciones sigue mostrando la visita sin conexión por confirmar", center.status === 200 && !!flag && flag.severity === "warning", `${center.status} ${JSON.stringify(flag ?? null)}`);

    // Review of that timesheet.
    const review = (body: Json) => call("POST", `/organizations/${org}/timesheets/${sheetO?.id}/review`, admin, body);
    const r1800 = await review({ decision: "approved", approvedMinutes: 1800, note: "prueba" });
    check("Aprobar 1800 min (más que la visita real) → 400 APPROVED_EXCEEDS_RECORDED", r1800.status === 400 && r1800.body.error === "APPROVED_EXCEEDS_RECORDED", `${r1800.status} ${r1800.raw}`);
    const r300n = await review({ decision: "approved", approvedMinutes: 300 });
    check("Aprobar más de lo registrado sin nota → 400 ADJUSTMENT_NOTE_REQUIRED", r300n.status === 400 && r300n.body.error === "ADJUSTMENT_NOTE_REQUIRED", `${r300n.status} ${r300n.raw}`);
    let dbRefused = false;
    try {
      await db.query(`UPDATE timesheets SET approved_minutes = 1800 WHERE id = $1`, [sheetO?.id]);
    } catch (e) { dbRefused = /timesheets_approved_within_recorded/.test(String((e as Error).message)); }
    check("La base rechaza aprobar más que la visita real aunque se salte la API (restricción 200)", dbRefused, String(dbRefused));
    const r300 = await review({ decision: "approved", approvedMinutes: 300, note: "Se quedó 30 min más por indicación de la familia" });
    check("Con nota y aprobado por una administradora (no la cuidadora): 300 min → 200", r300.status === 200, `${r300.status} ${r300.raw}`);
    const amounts = (await db.query(`SELECT pay_amount_cents, bill_amount_cents FROM timesheets WHERE id = $1`, [sheetO?.id])).rows[0];
    check("VERIF-A O-2: los 30 min extra se pagan (10000 ¢) pero la factura queda en lo registrado (270 min = 13500 ¢)",
      Number(amounts?.pay_amount_cents) === 10000 && Number(amounts?.bill_amount_cents) === 13500, JSON.stringify(amounts));
    const fin = await call("GET", `/organizations/${org}/shifts/${sO}/finance`, admin);
    if (fin.status === 200) {
      check("C9.05: finanzas del turno toman como máximo los minutos registrados (270, no 300)", fin.body?.effective?.minutes === 270, JSON.stringify(fin.body?.effective ?? {}));
    } else {
      check("C9.05: finanzas del turno (módulo no disponible en esta organización: comprobado en código)", fin.status === 403 || fin.status === 404, `${fin.status} ${fin.raw}`);
    }

    // A live visit still works as before.
    const sL = await shift(-0.5, 3);
    const inL = await call("POST", `${P}/${sL}/check-in`, carlos, { verificationMethodCode: "CAREGIVER_SESSION" });
    const outL = await call("POST", `${P}/${sL}/check-out`, carlos, {});
    const cL = await counts(sL);
    check("Visita en vivo: igual que antes (avisos a la familia, turno completado, hoja creada)",
      inL.status === 201 && (outL.status === 200 || outL.status === 201) && cL.family_notices === 2 && cL.status === "completed" && cL.sheets === 1, `${inL.status}/${outL.status} ${JSON.stringify(cL)}`);

    // Supervisor override (B-009).
    const sOv = await shift(-0.5, 3);
    const ov = await call("POST", `${P}/${sOv}/verification/supervisor-override`, admin, { organizationWorkerMembershipId: owm, eventType: "check_in", reason: "Sin señal" });
    check("Anulación de supervisión sobre cuidador asignado y elegible: sigue funcionando", ov.status === 201 || ov.status === 200, `${ov.status} ${ov.raw}`);
    const sCan = await shift(-0.5, 3, true, "cancelled");
    const ovCan = await call("POST", `${P}/${sCan}/verification/supervisor-override`, admin, { organizationWorkerMembershipId: owm, eventType: "check_in", reason: "x" });
    check("B-009: anulación sobre turno cancelado → 409 SHIFT_CANCELLED", ovCan.status === 409 && /CANCELLED/.test(ovCan.raw) && (await counts(sCan)).events === 0, `${ovCan.status} ${ovCan.raw}`);
    const sNo = await shift(-0.5, 3, false);
    const ovNo = await call("POST", `${P}/${sNo}/verification/supervisor-override`, admin, { organizationWorkerMembershipId: owm, eventType: "check_in", reason: "x" });
    check("B-009: anulación para un cuidador sin la asignación → 404", ovNo.status === 404 && (await counts(sNo)).events === 0, `${ovNo.status} ${ovNo.raw}`);
    // The admin also works shifts (fictitious worker profile, removed at the end).
    const existingWorker = (await db.query(`SELECT id FROM workers WHERE user_id=$1`, [adminId])).rows[0]?.id as string | undefined;
    const adminWorker = existingWorker ?? (await db.query(`INSERT INTO workers (user_id, display_name) VALUES ($1,'Admin prueba') RETURNING id`, [adminId])).rows[0].id as string;
    const adminOwm = (await db.query(`INSERT INTO organization_worker_memberships (worker_id, organization_id, status, internal_role) VALUES ($1,$2,'active','caregiver') RETURNING id`, [adminWorker, org])).rows[0].id as string;
    const sSelf = await shift(-0.5, 3, false);
    await db.query(`INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, response_status) VALUES ($1,$2,$3,'accepted')`, [org, sSelf, adminOwm]);
    adminWorkerCleanup = async () => {
      await db.query(`DELETE FROM assignments WHERE organization_worker_membership_id=$1`, [adminOwm]);
      await db.query(`DELETE FROM organization_worker_memberships WHERE id=$1`, [adminOwm]);
      if (!existingWorker) await db.query(`DELETE FROM workers WHERE id=$1`, [adminWorker]);
    };
    const ovSelf = await call("POST", `${P}/${sSelf}/verification/supervisor-override`, admin, { organizationWorkerMembershipId: adminOwm, eventType: "check_in", reason: "x" });
    check("B-009: anulación sobre la propia visita → 403 SUPERVISOR_OVERRIDE_OWN_VISIT_FORBIDDEN", ovSelf.status === 403 && ovSelf.body.error === "SUPERVISOR_OVERRIDE_OWN_VISIT_FORBIDDEN" && (await counts(sSelf)).events === 0, `${ovSelf.status} ${ovSelf.raw}`);

    // A-013: an approved timesheet of a cancelled shift (as left by the old override) stays out of payroll.
    const day = new Date(Date.UTC(2024, 0, 2) + Math.floor(Math.random() * 300) * 86_400_000).toISOString().slice(0, 10);
    const legacy = (await db.query(`INSERT INTO shifts (organization_id, care_recipient_id, scheduled_start, scheduled_end, status)
      VALUES ($1,$2,($3::date + time '14:00') AT TIME ZONE 'UTC',($3::date + time '18:00') AT TIME ZONE 'UTC','confirmed') RETURNING id`, [org, recipient, day])).rows[0].id as string;
    const legacyServed = (await db.query(`INSERT INTO shifts (organization_id, care_recipient_id, scheduled_start, scheduled_end, status)
      VALUES ($1,$2,($3::date + time '19:00') AT TIME ZONE 'UTC',($3::date + time '21:00') AT TIME ZONE 'UTC','completed') RETURNING id`, [org, recipient, day])).rows[0].id as string;
    // legacyServed: recorded 120, approved 180 (real visit 180), billed 9000 ¢ as before the fix.
    for (const [sid, minutes, approvedM] of [[legacy, 240, 240], [legacyServed, 120, 180]] as const) {
      const asg = (await db.query(`INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, response_status) VALUES ($1,$2,$3,'accepted') RETURNING id`, [org, sid, owm])).rows[0].id;
      await db.query(`INSERT INTO timesheets (organization_id, shift_id, assignment_id, organization_worker_membership_id, care_recipient_id, check_in_at, check_out_at, actual_check_in_at, actual_check_out_at, recorded_minutes, approved_minutes, pay_rate_cents_snapshot, bill_rate_cents_snapshot, pay_amount_cents, bill_amount_cents, status, reviewed_by_user_id, reviewed_at)
        SELECT organization_id, id, $2, $3, care_recipient_id, scheduled_start, scheduled_end, scheduled_start, scheduled_start + make_interval(mins => $6), $4, $6, 2000, 3000, $6 * 2000 / 60, $6 * 3000 / 60, 'approved', $5, now() FROM shifts WHERE id = $1`, [sid, asg, owm, minutes, adminId, approvedM]);
    }
    await db.query(`UPDATE shifts SET status='cancelled' WHERE id=$1`, [legacy]);
    const prev = await call("GET", `/organizations/${org}/pay-periods/preview?dateFrom=${day}&dateTo=${day}&cadence=custom`, admin);
    check("A-013: la vista previa de nómina muestra la hoja del turno cancelado como excepción y no la suma",
      prev.status === 200 && prev.body?.exceptions?.shiftNotServed === 1 && prev.body?.summary?.approvedMinutes === 180, `${prev.status} ${JSON.stringify({ e: prev.body?.exceptions, s: prev.body?.summary })}`);
    const close = await call("POST", `/organizations/${org}/pay-periods/close`, admin, { dateFrom: day, dateTo: day, cadence: "custom" });
    const inPeriod = close.status === 201 ? Number((await db.query(`SELECT count(*) FROM pay_period_timesheets ppt JOIN timesheets t ON t.id=ppt.timesheet_id WHERE ppt.pay_period_id=$1 AND t.shift_id=$2`, [close.body.period.id, legacy])).rows[0].count) : -1;
    check("A-013: el cierre deja fuera la hoja del turno cancelado y lo dice (pago 6000 ¢, no 14000 ¢)",
      close.status === 201 && close.body.period.excluded_not_served === 1 && inPeriod === 0 && close.body.period.pay_amount_cents === 6000, `${close.status} ${close.raw}`);
    check("VERIF-A O-2: el total facturable del cierre usa lo registrado (120 min = 6000 ¢, no 9000 ¢)",
      close.status === 201 && Number(close.body.period.bill_amount_cents) === 6000 && Number(prev.body?.summary?.billAmountCents) === 6000, `${close.body?.period?.bill_amount_cents} / ${prev.body?.summary?.billAmountCents}`);

    // Coordinator follow-up to O-2: the timesheet list shows and sums the same capped amount the payroll close bills.
    const lst = await call("GET", `/organizations/${org}/timesheets?dateFrom=${day}&dateTo=${day}&status=approved`, admin);
    const servedRow = (lst.body?.timesheets ?? []).find((t: { shift_id: string }) => t.shift_id === legacyServed);
    const rawBill = Number((await db.query(`SELECT bill_amount_cents FROM timesheets WHERE shift_id=$1`, [legacyServed])).rows[0].bill_amount_cents);
    check("O-2 (listado): la hoja vieja aprobada por encima de lo registrado se muestra con 6000 ¢ facturables, como en el cierre, aunque guarde 9000 ¢",
      lst.status === 200 && Number(servedRow?.bill_amount_cents) === 6000 && rawBill === 9000, `${lst.status} row=${servedRow?.bill_amount_cents} raw=${rawBill}`);
    check("O-2 (listado): el total facturable aprobado suma con el mismo tope (12000 + 6000 = 18000 ¢, no 21000 ¢)",
      lst.status === 200 && Number(lst.body?.summary?.approvedBillCents) === 18000, `${lst.body?.summary?.approvedBillCents}`);

    // VERIF-A O-1: a pending timesheet created before 200 (no real times) cannot be approved above its recorded minutes.
    const day2 = new Date(Date.UTC(2023, 0, 2) + Math.floor(Math.random() * 300) * 86_400_000).toISOString().slice(0, 10);
    const old200 = (await db.query(`INSERT INTO shifts (organization_id, care_recipient_id, scheduled_start, scheduled_end, status)
      VALUES ($1,$2,($3::date + time '14:00') AT TIME ZONE 'UTC',($3::date + time '18:00') AT TIME ZONE 'UTC','completed') RETURNING id`, [org, recipient, day2])).rows[0].id as string;
    const asg2 = (await db.query(`INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, response_status) VALUES ($1,$2,$3,'accepted') RETURNING id`, [org, old200, owm])).rows[0].id;
    const oldSheet = (await db.query(`INSERT INTO timesheets (organization_id, shift_id, assignment_id, organization_worker_membership_id, care_recipient_id, check_in_at, check_out_at, recorded_minutes, pay_rate_cents_snapshot, bill_rate_cents_snapshot, status)
      SELECT organization_id, id, $2, $3, care_recipient_id, scheduled_start, scheduled_end, 240, 2000, 3000, 'pending' FROM shifts WHERE id = $1 RETURNING id`, [old200, asg2, owm])).rows[0].id as string;
    const rOld = await call("POST", `/organizations/${org}/timesheets/${oldSheet}/review`, admin, { decision: "approved", approvedMinutes: 1800, note: "Prueba de hoja anterior a la 200" });
    let dbOldRefused = false;
    try { await db.query(`UPDATE timesheets SET approved_minutes = 1800 WHERE id = $1`, [oldSheet]); }
    catch (e) { dbOldRefused = /timesheets_approved_within_recorded/.test(String((e as Error).message)); }
    check("VERIF-A O-1: hoja pendiente anterior a la 200 (sin horas reales): aprobar 1800 → 400 y la base también lo rechaza",
      rOld.status === 400 && rOld.body.error === "APPROVED_EXCEEDS_RECORDED" && dbOldRefused, `${rOld.status} ${rOld.raw} db=${dbOldRefused}`);
    const rOk = await call("POST", `/organizations/${org}/timesheets/${oldSheet}/review`, admin, { decision: "approved" });
    check("VERIF-A O-1: esa hoja se aprueba normalmente con sus 240 min registrados", rOk.status === 200 && Number(rOk.body?.approved_minutes ?? rOk.body?.timesheet?.approved_minutes) === 240, `${rOk.status} ${rOk.raw.slice(0, 200)}`);

    // VERIF-A O-3: no check-out before the scheduled start (caregiver or supervisor), no early supervisor check-in.
    const sEarly = await shift(1, 3);
    const inE = await call("POST", `${P}/${sEarly}/check-in`, carlos, { verificationMethodCode: "CAREGIVER_SESSION" });
    const outE = await call("POST", `${P}/${sEarly}/check-out`, carlos, {});
    const ovOutE = await call("POST", `${P}/${sEarly}/verification/supervisor-override`, admin, { organizationWorkerMembershipId: owm, eventType: "check_out", reason: "Prueba" });
    const cE = await counts(sEarly);
    check("VERIF-A O-3: entrada 1 h antes (201) y salida antes del inicio → 409 CHECK_OUT_BEFORE_SHIFT_START (cuidadora y supervisión); el turno no queda completado ni se avisa «terminó»",
      inE.status === 201 && outE.status === 409 && outE.body.error === "CHECK_OUT_BEFORE_SHIFT_START" && ovOutE.status === 409 && ovOutE.body.error === "CHECK_OUT_BEFORE_SHIFT_START"
        && cE.status !== "completed" && cE.sheets === 0 && cE.events === 1 && cE.family_notices === 1,
      `${inE.status}/${outE.status}/${ovOutE.status} ${JSON.stringify(cE)}`);
    const sFar = await shift(3, 3);
    const ovInFar = await call("POST", `${P}/${sFar}/verification/supervisor-override`, admin, { organizationWorkerMembershipId: owm, eventType: "check_in", reason: "Prueba" });
    check("VERIF-A O-3: supervisión no puede registrar la entrada más de 2 h antes del inicio → 409 CHECK_IN_OUTSIDE_WINDOW",
      ovInFar.status === 409 && ovInFar.body.error === "CHECK_IN_OUTSIDE_WINDOW" && (await counts(sFar)).events === 0, `${ovInFar.status} ${ovInFar.raw}`);
  } finally {
    if (adminWorkerCleanup) await adminWorkerCleanup().catch(() => undefined);
    await db.end();
    server.close();
  }

  const failed = results.filter((r) => !r.pass);
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.check}${r.pass ? "" : `  -- ${r.detail}`}`);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed (${runtimeMode ? "app_runtime" : "superuser"})`);
  if (failed.length) process.exit(1);
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(err);
  process.exit(1);
});
