/**
 * Auditoría integral Duet, frente 1 (sobre 200 / B-007): DUET-B-010, DUET-A-010 y DUET-A-008. Migration 225.
 *
 * Proves, with the real app against a disposable database (bootstrap:staging + seedDemo; demo admin and caregiver
 * Carlos; fictitious recipient created here), the verification tests of each ficha in REGISTRO-DUET.md:
 *   B-010: check-in declaring «PIN» → 400 (kept from B-007); «Llegué» at the confirmed address with accuracyM:0 →
 *          NEAR but needs review; with a real precision (12 m) → NEAR, no review.
 *   A-010 (T9.3): an admin who is also a caregiver of the agency: own rate → 403; own timesheet approval → 403 (and
 *          dispute → 403); the database refuses both directly; another admin can do both; 2880 min over 180
 *          recorded → 400 (kept from B-007).
 *   A-008 (T9.2): a sheet of a closed day approved after the close is not lost: the preview of the closed day shows
 *          what was saved and, apart, what is in no period; closing the same day again → 409 ALREADY_EXISTS; any
 *          range that touches it → 409 OVERLAP (also a 1-day range over a closed period with no sheets, the D-009
 *          nuance), and the database refuses a direct overlapping period; the preview of the next range shows the
 *          late sheet and the next close takes it as an adjustment line (late = true), exactly once; two
 *          overlapping closes at the same time → exactly one 201.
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
  const dbRefuses = async (statement: string, params: unknown[], code: string) => {
    try { await db.query("BEGIN"); await db.query(statement, params); await db.query("ROLLBACK"); return false; }
    catch (e) { await db.query("ROLLBACK").catch(() => undefined); return String((e as Error).message).includes(code); }
  };

  const cleanups: Array<() => Promise<void>> = [];
  try {
    const admin = await login("admin@demo.etnara.care");
    const carlos = await login("carlos@demo.etnara.care");
    const org = (await db.query(`SELECT om.organization_id FROM organization_memberships om JOIN users u ON u.id=om.user_id WHERE u.email='carlos@demo.etnara.care' AND om.status='active' ORDER BY om.created_at LIMIT 1`)).rows[0].organization_id as string;
    for (const t of [admin, carlos]) await call("POST", "/me/active-organization", t, { organizationId: org });
    const owm = (await db.query(`SELECT owm.id FROM organization_worker_memberships owm JOIN workers w ON w.id=owm.worker_id JOIN users u ON u.id=w.user_id WHERE u.email='carlos@demo.etnara.care' AND owm.organization_id=$1`, [org])).rows[0].id as string;
    const adminId = (await db.query(`SELECT id FROM users WHERE email='admin@demo.etnara.care'`)).rows[0].id as string;
    const tag = randomUUID().slice(0, 8);
    const recipient = (await db.query(`INSERT INTO care_recipients (organization_id, first_name, last_name, status) VALUES ($1,'Duet',$2,'active') RETURNING id`, [org, `F1-${tag}`])).rows[0].id as string;
    await db.query(`INSERT INTO worker_financial_rates (organization_worker_membership_id, organization_id, pay_rate_cents, bill_rate_cents, currency, created_by_user_id, updated_by_user_id)
      VALUES ($1,$2,2000,3000,'USD',$3,$3) ON CONFLICT (organization_worker_membership_id) DO UPDATE SET pay_rate_cents=2000, bill_rate_cents=3000, updated_by_user_id=$3`, [owm, org, adminId]);
    async function shift(startOffsetH: number, hours: number, membership = owm) {
      const s = (await db.query(`INSERT INTO shifts (organization_id, care_recipient_id, scheduled_start, scheduled_end, status)
        VALUES ($1,$2, now() + make_interval(secs => $3), now() + make_interval(secs => $4), 'confirmed') RETURNING id`,
        [org, recipient, startOffsetH * 3600, (startOffsetH + hours) * 3600])).rows[0].id as string;
      await db.query(`INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, response_status) VALUES ($1,$2,$3,'accepted')`, [org, s, membership]);
      return s;
    }
    const P = `/organizations/${org}/shifts`;

    // ============================================================ DUET-B-010
    const sPin = await shift(-0.5, 3);
    const pin = await call("POST", `${P}/${sPin}/check-in`, carlos, { verificationMethodCode: "PIN" });
    check("B-010: «PIN» declarado por el cuidador sin verificación real → 400 INVALID_VERIFICATION_METHOD",
      pin.status === 400 && pin.body.error === "INVALID_VERIFICATION_METHOD", `${pin.status} ${pin.raw}`);

    const hadFeature = (await db.query(`SELECT enabled FROM organization_features WHERE organization_id=$1 AND feature_code='EN_CAMINO'`, [org])).rows[0];
    await db.query(`INSERT INTO organization_features (organization_id, feature_code, enabled) VALUES ($1,'EN_CAMINO',true) ON CONFLICT (organization_id, feature_code) DO UPDATE SET enabled=true`, [org]);
    cleanups.push(async () => {
      if (hadFeature) await db.query(`UPDATE organization_features SET enabled=$2 WHERE organization_id=$1 AND feature_code='EN_CAMINO'`, [org, hadFeature.enabled]);
      else await db.query(`DELETE FROM organization_features WHERE organization_id=$1 AND feature_code='EN_CAMINO'`, [org]);
    });
    const loc = (await db.query(`INSERT INTO care_recipient_locations (care_recipient_id, organization_id, address_line, municipality, latitude, longitude, is_primary, gps_confirmed_at, gps_confirmed_by_user_id)
      VALUES ($1,$2,'Parcela F1','Cayey',18.1100,-66.1660,true,now(),$3) RETURNING id`, [recipient, org, adminId])).rows[0].id as string;
    const consent = await call("POST", `/organizations/${org}/me/location-consent`, carlos, { consentVersion: "location-check-v1" });
    const arrive = async (accuracyM: number | undefined) => {
      const s = await shift(0.5, 3);
      await db.query(`UPDATE shifts SET service_location_id=$1 WHERE id=$2`, [loc, s]);
      return call("POST", `${P}/${s}/arrival`, carlos, { latitude: 18.1100, longitude: -66.1660, ...(accuracyM === undefined ? {} : { accuracyM }) });
    };
    const zero = await arrive(0);
    check("B-010: «Llegué» en el centro del domicilio con accuracyM:0 → NEAR pero queda para revisión",
      [200, 201].includes(consent.status) && zero.status === 201 && zero.body.arrival?.proximity === "NEAR" && zero.body.arrival?.needsReview === true, `${consent.status} ${zero.status} ${JSON.stringify(zero.body.arrival ?? zero.body)}`);
    const none = await arrive(undefined);
    check("B-010: la misma lectura sin precisión → NEAR y para revisión", none.status === 201 && none.body.arrival?.needsReview === true, JSON.stringify(none.body.arrival ?? none.body));
    const real = await arrive(12);
    check("B-010: con una precisión real (12 m) → NEAR, sin revisión (sin cambio para el uso normal)",
      real.status === 201 && real.body.arrival?.proximity === "NEAR" && real.body.arrival?.needsReview === false, JSON.stringify(real.body.arrival ?? real.body));

    // ============================================================ DUET-A-010 (T9.3)
    const existingWorker = (await db.query(`SELECT id FROM workers WHERE user_id=$1`, [adminId])).rows[0]?.id as string | undefined;
    const adminWorker = existingWorker ?? (await db.query(`INSERT INTO workers (user_id, display_name) VALUES ($1,'Admin prueba F1') RETURNING id`, [adminId])).rows[0].id as string;
    const adminOwm = (await db.query(`INSERT INTO organization_worker_memberships (worker_id, organization_id, status, internal_role) VALUES ($1,$2,'active','caregiver') RETURNING id`, [adminWorker, org])).rows[0].id as string;
    cleanups.push(async () => {
      await db.query(`DELETE FROM timesheets WHERE organization_worker_membership_id=$1`, [adminOwm]);
      await db.query(`DELETE FROM worker_financial_rates WHERE organization_worker_membership_id=$1`, [adminOwm]);
      await db.query(`DELETE FROM assignments WHERE organization_worker_membership_id=$1`, [adminOwm]);
      await db.query(`DELETE FROM organization_worker_memberships WHERE id=$1`, [adminOwm]);
      if (!existingWorker) await db.query(`DELETE FROM workers WHERE id=$1`, [adminWorker]);
    });
    const ownRate = await call("PUT", `/organizations/${org}/financial-rates/${adminOwm}`, admin, { payRateCents: 100000, billRateCents: 100000, currency: "USD" });
    const ownRateStored = (await db.query(`SELECT 1 FROM worker_financial_rates WHERE organization_worker_membership_id=$1`, [adminOwm])).rowCount;
    check("A-010: la administradora que también es cuidadora se fija su tarifa → 403 FINANCIAL_RATE_SELF_FORBIDDEN, nada guardado",
      ownRate.status === 403 && ownRate.body.error === "FINANCIAL_RATE_SELF_FORBIDDEN" && ownRateStored === 0, `${ownRate.status} ${ownRate.raw}`);
    check("A-010: la base rechaza también la tarifa propia escrita directamente",
      await dbRefuses(`INSERT INTO worker_financial_rates (organization_worker_membership_id, organization_id, pay_rate_cents, bill_rate_cents, currency, created_by_user_id, updated_by_user_id) VALUES ($1,$2,100000,100000,'USD',$3,$3)`, [adminOwm, org, adminId], "FINANCIAL_RATE_SELF_FORBIDDEN"));
    // A rate set by another person (here, written as the platform) so that the sheet can be approved by someone else.
    const otherAdminId = (await db.query(`SELECT u.id FROM users u WHERE u.email <> 'admin@demo.etnara.care' AND u.email <> 'carlos@demo.etnara.care' ORDER BY u.created_at LIMIT 1`)).rows[0].id as string;
    await db.query(`INSERT INTO worker_financial_rates (organization_worker_membership_id, organization_id, pay_rate_cents, bill_rate_cents, currency, created_by_user_id, updated_by_user_id) VALUES ($1,$2,2000,3000,'USD',$3,$3)`, [adminOwm, org, otherAdminId]);
    const sOwn = await shift(-4, 4, adminOwm);
    const sheet = (await db.query(`INSERT INTO timesheets (organization_id, shift_id, assignment_id, organization_worker_membership_id, care_recipient_id, check_in_at, check_out_at, actual_check_in_at, actual_check_out_at, recorded_minutes, status)
      SELECT s.organization_id, s.id, a.id, $2, s.care_recipient_id, s.scheduled_start, s.scheduled_start + interval '180 minutes', s.scheduled_start, s.scheduled_start + interval '180 minutes', 180, 'pending'
      FROM shifts s JOIN assignments a ON a.shift_id = s.id WHERE s.id=$1 RETURNING id`, [sOwn, adminOwm])).rows[0].id as string;
    const selfApprove = await call("POST", `/organizations/${org}/timesheets/${sheet}/review`, admin, { decision: "approved", approvedMinutes: 2880, note: "ajuste" });
    const selfPlain = await call("POST", `/organizations/${org}/timesheets/${sheet}/review`, admin, { decision: "approved" });
    const selfDispute = await call("POST", `/organizations/${org}/timesheets/${sheet}/review`, admin, { decision: "disputed", note: "x" });
    const stillPending = (await db.query(`SELECT status FROM timesheets WHERE id=$1`, [sheet])).rows[0].status;
    check("A-010 (T9.3): aprobar la propia hoja (2880 min con nota, o sin cambios) o disputarla → 403 TIMESHEET_SELF_REVIEW_FORBIDDEN; la hoja sigue pendiente",
      [selfApprove, selfPlain, selfDispute].every((r) => r.status === 403 && r.body.error === "TIMESHEET_SELF_REVIEW_FORBIDDEN") && stillPending === "pending",
      `${selfApprove.status}/${selfPlain.status}/${selfDispute.status} ${selfApprove.raw} ${stillPending}`);
    check("A-010: la base rechaza también la autoaprobación escrita directamente",
      await dbRefuses(`UPDATE timesheets SET status='approved', approved_minutes=180, pay_rate_cents_snapshot=2000, bill_rate_cents_snapshot=3000, pay_amount_cents=6000, bill_amount_cents=9000, reviewed_by_user_id=$2, reviewed_at=now() WHERE id=$1`, [sheet, adminId], "TIMESHEET_SELF_REVIEW_FORBIDDEN"));
    const otherApproves = await dbRefuses(`UPDATE timesheets SET status='approved', approved_minutes=180, pay_rate_cents_snapshot=2000, bill_rate_cents_snapshot=3000, pay_amount_cents=6000, bill_amount_cents=9000, reviewed_by_user_id=$2, reviewed_at=now() WHERE id=$1`, [sheet, otherAdminId], "TIMESHEET_SELF_REVIEW_FORBIDDEN");
    check("A-010: otra persona sí puede aprobar esa hoja (la base no lo impide)", otherApproves === false);

    // Another admin reviewing Carlos: 2880 over 180 recorded is still refused (B-007), and the normal approval works.
    const sC = await shift(-4, 3);
    const sheetC = (await db.query(`INSERT INTO timesheets (organization_id, shift_id, assignment_id, organization_worker_membership_id, care_recipient_id, check_in_at, check_out_at, actual_check_in_at, actual_check_out_at, recorded_minutes, status)
      SELECT s.organization_id, s.id, a.id, $2, s.care_recipient_id, s.scheduled_start, s.scheduled_start + interval '180 minutes', s.scheduled_start, s.scheduled_start + interval '180 minutes', 180, 'pending'
      FROM shifts s JOIN assignments a ON a.shift_id = s.id WHERE s.id=$1 RETURNING id`, [sC, owm])).rows[0].id as string;
    const big = await call("POST", `/organizations/${org}/timesheets/${sheetC}/review`, admin, { decision: "approved", approvedMinutes: 2880, note: "ajuste" });
    const ok = await call("POST", `/organizations/${org}/timesheets/${sheetC}/review`, admin, { decision: "approved" });
    check("A-010: 2880 min sobre 180 registrados → 400 APPROVED_EXCEEDS_RECORDED; la aprobación normal por otra persona → 200",
      big.status === 400 && big.body.error === "APPROVED_EXCEEDS_RECORDED" && ok.status === 200, `${big.status} ${big.raw} / ${ok.status}`);
    const rateOther = await call("PUT", `/organizations/${org}/financial-rates/${owm}`, admin, { payRateCents: 2100, billRateCents: 3100, currency: "USD" });
    check("A-010: fijar la tarifa de otra persona sigue funcionando → 200", rateOther.status === 200, `${rateOther.status} ${rateOther.raw}`);

    // ============================================================ DUET-A-008 (T9.2)
    // A free stretch of days (no period of this agency within D-5..D+20), so the run never depends on earlier runs.
    let D = "";
    for (let i = 0; i < 50 && !D; i++) {
      const cand = new Date(Date.UTC(2023, 0, 10) + Math.floor(Math.random() * 330) * 86_400_000).toISOString().slice(0, 10);
      const busy = (await db.query(`SELECT 1 FROM pay_periods WHERE organization_id=$1 AND date_from <= $2::date + 20 AND date_to >= $2::date - 5`, [org, cand])).rowCount;
      if (!busy) D = cand;
    }
    const day = (n: number) => new Date(Date.parse(`${D}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    async function sheetOn(date: string, startHourUtc: number, status: "approved" | "pending") {
      const sid = (await db.query(`INSERT INTO shifts (organization_id, care_recipient_id, scheduled_start, scheduled_end, status)
        VALUES ($1,$2,($3::date + make_interval(hours => $4)) AT TIME ZONE 'UTC',($3::date + make_interval(hours => $4 + 4)) AT TIME ZONE 'UTC','completed') RETURNING id`, [org, recipient, date, startHourUtc])).rows[0].id as string;
      const asg = (await db.query(`INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, response_status) VALUES ($1,$2,$3,'accepted') RETURNING id`, [org, sid, owm])).rows[0].id;
      return (await db.query(`INSERT INTO timesheets (organization_id, shift_id, assignment_id, organization_worker_membership_id, care_recipient_id, check_in_at, check_out_at, actual_check_in_at, actual_check_out_at, recorded_minutes, approved_minutes, pay_rate_cents_snapshot, bill_rate_cents_snapshot, pay_amount_cents, bill_amount_cents, status, reviewed_by_user_id, reviewed_at)
        SELECT organization_id, id, $2, $3, care_recipient_id, scheduled_start, scheduled_end, scheduled_start, scheduled_end, 240,
          CASE WHEN $4 = 'approved' THEN 240 END, 2000, 3000, CASE WHEN $4 = 'approved' THEN 8000 END, CASE WHEN $4 = 'approved' THEN 12000 END,
          $4, CASE WHEN $4 = 'approved' THEN $5::uuid END, CASE WHEN $4 = 'approved' THEN now() END FROM shifts WHERE id = $1 RETURNING id`, [sid, asg, owm, status, adminId])).rows[0].id as string;
    }
    const PP = `/organizations/${org}/pay-periods`;
    const close = (from: string, to: string) => call("POST", `${PP}/close`, admin, { dateFrom: from, dateTo: to, cadence: "custom" });
    const preview = (from: string, to: string) => call("GET", `${PP}/preview?dateFrom=${from}&dateTo=${to}&cadence=custom`, admin);
    const periodOf = async (sheetId: string) => (await db.query(`SELECT pay_period_id, late FROM pay_period_timesheets WHERE timesheet_id=$1`, [sheetId])).rows;

    const s12 = await sheetOn(day(0), 14, "approved");
    const c1 = await close(day(0), day(0));
    check("A-008: cierre del día D con la hoja S12 aprobada → 201, 240 min",
      c1.status === 201 && c1.body.period?.approved_minutes === 240, `${c1.status} ${c1.raw}`);
    const p1 = c1.body.period?.id as string;
    const s13 = await sheetOn(day(0), 19, "pending");
    const approveLate = await call("POST", `/organizations/${org}/timesheets/${s13}/review`, admin, { decision: "approved" });
    check("A-008: la hoja tardía S13 (mismo día, ya cerrado) se aprueba → 200", approveLate.status === 200, `${approveLate.status} ${approveLate.raw}`);
    const pvClosed = await preview(day(0), day(0));
    const cp = pvClosed.body.closedPeriods?.[0];
    check("A-008: la vista previa del día cerrado muestra lo guardado (240 min, 1 hoja) y, aparte, lo que no está en ningún periodo (240 min, 1 hoja)",
      pvClosed.status === 200 && pvClosed.body.closedPeriods?.length === 1 && cp?.id === p1 && cp?.approvedMinutes === 240 && cp?.timesheets === 1
        && pvClosed.body.summary?.approvedMinutes === 240 && pvClosed.body.notInAnyPeriod?.timesheets === 1 && pvClosed.body.notInAnyPeriod?.approvedMinutes === 240,
      `${pvClosed.status} ${JSON.stringify({ c: pvClosed.body.closedPeriods, s: pvClosed.body.summary, n: pvClosed.body.notInAnyPeriod })}`);
    const again = await close(day(0), day(0));
    const wider = await close(day(-1), day(0));
    const around = await close(day(-2), day(2));
    check("A-008: volver a cerrar D → 409 PAY_PERIOD_ALREADY_EXISTS; D-1..D y D-2..D+2 → 409 PAY_PERIOD_OVERLAP",
      again.status === 409 && again.body.error === "PAY_PERIOD_ALREADY_EXISTS" && wider.status === 409 && wider.body.error === "PAY_PERIOD_OVERLAP"
        && around.status === 409 && around.body.error === "PAY_PERIOD_OVERLAP", `${again.status} ${again.raw} / ${wider.status} ${wider.raw} / ${around.status} ${around.raw}`);
    check("A-008: la base rechaza también un periodo solapado escrito directamente",
      await dbRefuses(`INSERT INTO pay_periods (organization_id, date_from, date_to, cadence, status) VALUES ($1,$2::date,$3::date,'custom','closed')`, [org, day(-1), day(1)], "PAY_PERIOD_OVERLAP"));
    const pvNext = await preview(day(1), day(3));
    check("A-008: la vista previa del rango siguiente muestra la hoja tardía (1 hoja, 240 min) y la suma",
      pvNext.status === 200 && pvNext.body.lateFromClosedPeriods?.timesheets === 1 && pvNext.body.lateFromClosedPeriods?.approvedMinutes === 240
        && pvNext.body.summary?.approvedMinutes === 240 && (pvNext.body.closedPeriods ?? []).length === 0,
      `${pvNext.status} ${JSON.stringify({ l: pvNext.body.lateFromClosedPeriods, s: pvNext.body.summary })}`);
    const c2 = await close(day(1), day(3));
    const link13 = await periodOf(s13);
    const link12 = await periodOf(s12);
    check("A-008 (T9.2): el siguiente cierre toma S13 como línea de ajuste (late) y S12 sigue en su periodo; los importes del periodo la incluyen",
      c2.status === 201 && c2.body.period?.late_timesheets === 1 && c2.body.period?.approved_minutes === 240 && link13.length === 1 && link13[0].pay_period_id === c2.body.period?.id
        && link13[0].late === true && link12.length === 1 && link12[0].pay_period_id === p1 && link12[0].late === false,
      `${c2.status} ${c2.raw} ${JSON.stringify({ link13, link12 })}`);
    // D-009 nuance: an empty closed period used to let an overlapping close through (201) and pick the late sheet.
    const empty = await close(day(5), day(5));
    const overEmpty = await close(day(4), day(5));
    check("A-008 (matiz D-009): un periodo cerrado sin hojas tampoco admite un cierre que lo solape → 409 PAY_PERIOD_OVERLAP",
      empty.status === 201 && overEmpty.status === 409 && overEmpty.body.error === "PAY_PERIOD_OVERLAP", `${empty.status} / ${overEmpty.status} ${overEmpty.raw}`);
    const c3 = await close(day(6), day(7));
    check("A-008: una hoja tardía entra una sola vez (el cierre posterior no la vuelve a tomar)",
      c3.status === 201 && c3.body.period?.late_timesheets === 0 && (await periodOf(s13)).length === 1, `${c3.status} ${c3.raw}`);
    const [x, y] = await Promise.all([close(day(10), day(12)), close(day(11), day(13))]);
    const ok201 = [x, y].filter((r) => r.status === 201).length;
    const overlap409 = [x, y].filter((r) => r.status === 409 && r.body.error === "PAY_PERIOD_OVERLAP").length;
    check("A-008: dos cierres solapados a la vez → exactamente uno 201 y el otro 409 PAY_PERIOD_OVERLAP",
      ok201 === 1 && overlap409 === 1, `${x.status} ${x.raw} / ${y.status} ${y.raw}`);
  } finally {
    for (const c of cleanups.reverse()) await c().catch(() => undefined);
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
