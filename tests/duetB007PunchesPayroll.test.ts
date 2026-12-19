import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CAREGIVER_CHECK_IN_METHODS,
  CHECK_IN_EARLY_MS,
  LATE_SYNC_GRACE_MS,
  checkInOutsideWindow,
} from "../src/modules/verification/checkInWindow.js";

// Auditoría integral Duet (12-dic-2026): DUET-B-007 (ponches adelantados o retrodatados que
// llegan a nómina y facturación), C9.05 (minutos aprobados sin tope), DUET-A-013 (turno
// cancelado en nómina) y DUET-B-009 (anulación de supervisión sin comprobar asignación ni
// elegibilidad). The database behaviour is proven by scripts/verifyDuetB007.ts.
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const noComments = (text: string) => text.replace(/--.*$/gm, "");
const m200 = noComments(read("migrations/200_duet_b007_timesheet_schedule_cap.sql"));
const rollback = noComments(read("ops/200_duet_b007_timesheet_schedule_cap.rollback.sql"));
const m114 = noComments(read("migrations/114_checkout_long_visit_timesheet_review.sql"));
const verification = read("src/modules/verification/verification.service.ts");
const timesheets = read("src/modules/timesheets/timesheets.service.ts");
const payPeriods = read("src/modules/timesheets/payPeriods.service.ts");
const finance = read("src/modules/finance/finance.service.ts");
const closures = read("src/modules/scheduling/shiftClosures.service.ts");
const operations = read("src/modules/operations/operations.service.ts");

describe("DUET-B-007: check-in window on the server", () => {
  const start = new Date("2026-12-20T14:00:00Z");
  const end = new Date("2026-12-20T18:00:00Z");
  const at = (iso: string) => new Date(iso).getTime();

  it("opens 2 h before the start and closes at the end", () => {
    expect(CHECK_IN_EARLY_MS).toBe(2 * 3600 * 1000);
    expect(checkInOutsideWindow(at("2026-12-20T12:00:00Z"), start, end, at("2026-12-20T12:00:00Z"), false)).toBe(false);
    expect(checkInOutsideWindow(at("2026-12-20T11:59:00Z"), start, end, at("2026-12-20T11:59:00Z"), false)).toBe(true);
    expect(checkInOutsideWindow(at("2026-12-20T18:01:00Z"), start, end, at("2026-12-20T18:01:00Z"), false)).toBe(true);
  });

  it("variant a: a live check-in two days before the shift is refused", () => {
    expect(checkInOutsideWindow(at("2026-12-18T14:00:00Z"), start, end, at("2026-12-18T14:00:00Z"), false)).toBe(true);
  });

  it("variant b: a device time 40 h before the start is refused", () => {
    expect(checkInOutsideWindow(at("2026-12-18T22:00:00Z"), start, end, at("2026-12-20T13:00:00Z"), true)).toBe(true);
  });

  it("variant c: a device-dated record synced more than 12 h after the end is refused", () => {
    expect(LATE_SYNC_GRACE_MS).toBe(12 * 3600 * 1000);
    expect(checkInOutsideWindow(at("2026-12-20T14:05:00Z"), start, end, at("2026-12-21T07:00:00Z"), true)).toBe(true);
    // Synced within the grace (a real loss of signal): accepted, and it goes to review.
    expect(checkInOutsideWindow(at("2026-12-20T14:05:00Z"), start, end, at("2026-12-20T20:00:00Z"), true)).toBe(false);
  });

  it("the caregiver can only declare the method the server verifies", () => {
    expect([...CAREGIVER_CHECK_IN_METHODS]).toEqual(["CAREGIVER_SESSION"]);
    expect(verification).toContain("if (!CAREGIVER_CHECK_IN_METHODS.has(input.verificationMethodCode)) throw new InvalidVerificationMethodError();");
  });

  it("records made without signal do not tell the family «empezó» or «terminó»", () => {
    expect(verification).toContain('await notifyShiftStatus(trx, userId, organizationId, shiftId, "SHIFT_STARTED", !when.offline);');
    expect(verification).toContain('"SHIFT_COMPLETED", !when.offline && !active.recorded_offline);');
    expect(verification).toContain("WHERE ${includeFamily}::boolean AND EXISTS (");
  });

  it("no check-out before the scheduled start, by the caregiver or a supervisor (VERIF-A O-3)", () => {
    expect(verification).toContain("if (checkOutAt < new Date(shiftRow.rows[0].scheduled_start).getTime()) throw new CheckOutBeforeShiftStartError();");
    expect(verification).toContain('if (input.eventType === "check_out" && Date.now() < overrideStart) throw new CheckOutBeforeShiftStartError();');
    expect(verification).toContain('if (input.eventType === "check_in" && Date.now() < overrideStart - CHECK_IN_EARLY_MS) throw new CheckInOutsideWindowError();');
  });

  it("a check-out after the scheduled end leaves the shift completed (R-B007-4)", () => {
    expect(verification).toContain("SELECT app_complete_shift_after_own_checkout(${shiftId}::uuid)");
    expect(m200).toMatch(/CREATE OR REPLACE FUNCTION public\.app_complete_shift_after_own_checkout\(p_shift_id uuid\)[\s\S]*SECURITY DEFINER/);
    expect(m200).toContain("public.app_is_own_worker_membership(co.organization_worker_membership_id)");
    expect(m200).toContain("REVOKE ALL ON FUNCTION public.app_complete_shift_after_own_checkout(uuid) FROM PUBLIC;");
    expect(m200).toContain("GRANT EXECUTE ON FUNCTION public.app_complete_shift_after_own_checkout(uuid) TO app_runtime;");
  });
});

describe("migration 200: the timesheet only counts time inside the shift", () => {
  it("keeps the 114 signature, context and authority checks", () => {
    expect(m200).toContain("CREATE OR REPLACE FUNCTION app_record_timesheet_from_checkout(");
    for (const check of ["invalid timesheet context", "timesheet checkout forbidden", "invalid timesheet window", "accepted assignment required for timesheet"]) {
      expect(m200).toContain(check);
    }
    expect(m200).toContain("REVOKE ALL ON FUNCTION app_record_timesheet_from_checkout(uuid, uuid, uuid, uuid, timestamptz, timestamptz) FROM PUBLIC;");
    expect(m200).toContain("GRANT EXECUTE ON FUNCTION app_record_timesheet_from_checkout(uuid, uuid, uuid, uuid, timestamptz, timestamptz) TO app_runtime;");
    expect(m200).not.toMatch(/GRANT[^;]*TO (PUBLIC|postgres)/i);
  });

  it("clamps to the shift ± 15 min, keeps the real times and audits the difference", () => {
    expect(m200).toContain("v_pay_in := GREATEST(p_check_in_at, v_scheduled_start - interval '15 minutes');");
    expect(m200).toContain("v_pay_out := LEAST(p_check_out_at, v_scheduled_end + interval '15 minutes');");
    expect(m200).toContain("actual_check_in_at, actual_check_out_at,");
    expect(m200).toContain("'TIMESHEET_CLAMPED_TO_SCHEDULE'");
    expect(m200).toContain("'TIMESHEET_SKIPPED_OUTSIDE_SCHEDULE'");
    expect(m200).toContain("'TIMESHEET_SKIPPED_LONG_VISIT'");
  });

  it("approved minutes are capped by a constraint that touches no existing row (C9.05)", () => {
    expect(m200).toMatch(/ADD CONSTRAINT timesheets_approved_within_recorded CHECK \([\s\S]*approved_minutes <= recorded_minutes[\s\S]*\) NOT VALID;/);
    // VERIF-A O-1: without the real visit (sheets before 200) nothing above the recorded minutes.
    expect(m200).not.toContain("OR actual_check_in_at IS NULL");
    expect(m200).toContain("OR (actual_check_in_at IS NOT NULL");
    expect(m200).not.toMatch(/\bUPDATE timesheets\b/);
    expect(m200).not.toMatch(/\bDELETE FROM\b/);
  });

  it("the rollback restores 114 exactly and removes what 200 added", () => {
    const body = (text: string) => text.slice(text.indexOf("CREATE OR REPLACE FUNCTION app_record_timesheet_from_checkout("), text.lastIndexOf("TO app_runtime;"));
    expect(body(rollback)).toBe(body(m114));
    expect(rollback).toContain("DROP FUNCTION IF EXISTS public.app_complete_shift_after_own_checkout(uuid);");
    expect(rollback).toContain("DROP CONSTRAINT IF EXISTS timesheets_approved_within_recorded;");
    expect(rollback).toContain("DROP COLUMN IF EXISTS actual_check_in_at;");
    expect(rollback).toContain("DROP COLUMN IF EXISTS actual_check_out_at;");
    expect(rollback.trim().startsWith("BEGIN;")).toBe(true);
    expect(rollback.trim().endsWith("COMMIT;")).toBe(true);
    expect(rollback).toContain("DELETE FROM schema_migrations WHERE filename = '200_duet_b007_timesheet_schedule_cap.sql';");
  });
});

describe("review, finance and payroll", () => {
  it("approving more than the recorded minutes needs a note, another approver and never beyond the real visit", () => {
    expect(timesheets).toContain('throw new RangeError("APPROVED_EXCEEDS_RECORDED");');
    // DUET-A-010 (frente 1) widened «another approver» from extra minutes to every review of one's own sheet.
    expect(timesheets).toContain('if (current.worker_user_id === userId) throw new SelfFinanceActionForbiddenError("TIMESHEET_SELF_REVIEW_FORBIDDEN");');
    expect(timesheets).toContain('throw new RangeError("ADJUSTMENT_NOTE_REQUIRED");');
  });

  it("shift finance never bills more than the recorded minutes (C9.05)", () => {
    expect(finance).toContain("LEAST(t.approved_minutes, t.recorded_minutes) AS approved_minutes");
  });

  it("without the real visit, approval stops at the recorded minutes (VERIF-A O-1)", () => {
    expect(timesheets).toContain("if (current.actual_minutes === null || minutes > Number(current.actual_minutes)) {");
  });

  it("the billed amount of a sheet and of the payroll close never exceeds the recorded minutes (VERIF-A O-2)", () => {
    expect(timesheets).toContain("Math.round((Math.min(minutes, Number(current.recorded_minutes)) * Number(billRate)) / 60)");
    expect(timesheets).toContain("round(${t}.recorded_minutes * ${t}.bill_rate_cents_snapshot / 60.0)::int");
    expect(payPeriods).toContain('import { billCapped, isResidentialOrganization, TimesheetForbiddenError } from "./timesheets.service.js";');
    expect(payPeriods).not.toContain("const billCapped");
    expect(payPeriods).toContain('${billCapped("t")} bill_amount_cents');
    // Frente 1 (A-008) aliased the close's timesheets as «t»; the same cap applies to both lines it inserts.
    expect(payPeriods.match(/CASE WHEN \$\{residential\} THEN 0 ELSE \$\{billCapped\("t"\)\} END/g)?.length).toBe(2);
  });

  it("the timesheet list shows and sums the same capped billed amount as payroll (one ceiling everywhere)", () => {
    expect(timesheets).toContain('${billCapped("timesheet")} AS bill_amount_cents');
    expect(timesheets).not.toMatch(/^\s*timesheet\.bill_amount_cents,\s*$/m);
    expect(timesheets).toContain("approvedBillCents: residential ? null : rows.reduce((total, row) => total + Number(row.bill_amount_cents ?? 0), 0)");
  });

  it("a timesheet of a shift not served stays out of payroll and shows as an exception (A-013)", () => {
    expect(payPeriods).toContain("ns.status='cancelled'");
    expect(payPeriods).toContain("nc.rectified_at IS NULL");
    expect(payPeriods).toContain('shiftNotServed:rows.filter((x:any)=>x.status==="approved"&&x.not_served).length');
    expect(payPeriods).toContain("AND t.status='approved' AND NOT ${notServed(\"t\")}");
    expect(payPeriods).toContain("${sql.raw(t)}.status='approved' AND NOT ${notServed(t)}"); // late sheets too (A-008)
    expect(payPeriods).toContain("excluded_not_served:excludedNotServed");
  });

  it("the omitted-visit correction attests the scheduled hours, not the correction time", () => {
    expect(closures).toContain("checkInAt: new Date(shift.scheduled_start).toISOString(), checkOutAt: new Date(shift.scheduled_end).toISOString(),");
  });

  it("an offline check-in does not clear «falta registrar entrada» (R-B007-10)", () => {
    expect(operations).toContain("WHERE v.shift_id = s.id AND v.event_type = 'check_in' AND NOT v.recorded_offline");
    expect(operations).toContain('title: "Entrada registrada sin conexión: confirmar la visita",');
  });
});

describe("DUET-B-009: supervisor override", () => {
  const override = verification.slice(verification.indexOf("export async function supervisorOverrideCheckEvent"));
  it("is never applied to one's own visit, a cancelled shift or a caregiver without the accepted assignment", () => {
    expect(override).toContain("if (membershipRow.rows[0].worker_user_id === supervisorUserId) throw new OverrideOwnVisitError();");
    expect(override).toContain('if (shiftRow.rows[0].status === "cancelled") throw new ShiftCancelledError();');
    expect(override).toContain("if (assignmentRow.rows[0].response_status !== \"accepted\") throw new AssignmentNotAcceptedError();");
  });
  it("checks eligibility like the caregiver's own «Comenzar turno»", () => {
    expect(override).toContain("evaluateWorkerEligibilityInTransaction(trx as never, organizationId, input.organizationWorkerMembershipId");
    expect(override).toContain("throw new WorkerNotEligibleError(eligibility.eligibilityStatus);");
  });
});
