import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { classifyProximity, implausibleAccuracy, MIN_PLAUSIBLE_ACCURACY_M } from "../src/modules/verification/verification.proximity.js";
import { geofenceStatus, initialValidation } from "../src/modules/residential/attendanceModel.js";

// Auditoría integral Duet, frente 1 (sobre B-007): DUET-B-010 (la asistencia confía en datos del cliente),
// DUET-A-010 (separación de funciones en finanzas) y DUET-A-008 (hoja aprobada tras el cierre; periodos solapados).
// The database behaviour is proven by scripts/verifyDuetFrente1.ts against a disposable database.
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const arrival = read("src/modules/verification/verification.arrival.ts");
const verification = read("src/modules/verification/verification.service.ts");

describe("DUET-B-010: a location reading is an indication, never proof", () => {
  it("a precision of 0 m (or none) is not believable", () => {
    expect(MIN_PLAUSIBLE_ACCURACY_M).toBe(3);
    for (const a of [0, 0.5, 2.9, undefined, null, Number.NaN]) expect(implausibleAccuracy(a as number | undefined)).toBe(true);
    for (const a of [3, 8, 65]) expect(implausibleAccuracy(a)).toBe(false);
  });

  it("«Llegué» NEAR with accuracyM:0 goes to review; the distance math itself is unchanged", () => {
    expect(classifyProximity(0, 0).proximity).toBe("NEAR");
    expect(arrival).toContain('|| (proximity === "NEAR" && implausibleAccuracy(input.accuracyM === undefined ? undefined : Math.round(input.accuracyM)));');
  });

  it("a home punch at the geofence centre with accuracy 0 is never «validated»", () => {
    const center = { lat: 18.4013, lng: -66.0512 };
    const zero = geofenceStatus({ consent: true, center, radiusM: 100, reading: { ...center, accuracy: 0 } });
    expect(zero.status).toBe("low_accuracy");
    expect(initialValidation({ offline: false, codeStatus: "current", location: zero.status, flags: [] })).toBe("pending_review");
    const real = geofenceStatus({ consent: true, center, radiusM: 100, reading: { ...center, accuracy: 12 } });
    expect(real.status).toBe("inside");
    expect(initialValidation({ offline: false, codeStatus: "current", location: real.status, flags: [] })).toBe("validated");
  });

  it("the caregiver still cannot declare «PIN» (kept from B-007)", () => {
    expect(verification).toContain("if (!CAREGIVER_CHECK_IN_METHODS.has(input.verificationMethodCode)) throw new InvalidVerificationMethodError();");
  });
});

const noComments = (text: string) => text.replace(/--.*$/gm, "");
const m225 = noComments(read("migrations/225_duet_frente1_finance_separation_pay_periods.sql"));
const r225 = noComments(read("ops/225_duet_frente1_finance_separation_pay_periods.rollback.sql"));
const timesheets = read("src/modules/timesheets/timesheets.service.ts");

describe("DUET-B-010: the database accepts a NEAR arrival held for review only for an implausible precision", () => {
  it("replaces the 101 rule with the same rule plus that case, and the rollback restores it (refusing if it would fail)", () => {
    expect(m225).toContain("ALTER TABLE shift_arrivals DROP CONSTRAINT IF EXISTS shift_arrivals_check1;");
    expect(m225).toContain("OR (proximity = 'NEAR' AND (accuracy_m IS NULL OR accuracy_m < 3))");
    expect(r225).toContain("CHECK (needs_review = (proximity IN ('FAR','NO_CONSENT','UNAVAILABLE')))");
    expect(r225).toContain("WHERE proximity = 'NEAR' AND needs_review");
  });
});

describe("DUET-A-010: separation of duties in finance", () => {
  it("own rate and own timesheet review are 403 in the service, whatever the role and the decision", () => {
    expect(timesheets).toContain('if (membership.rows[0].worker_user_id === userId) throw new SelfFinanceActionForbiddenError("FINANCIAL_RATE_SELF_FORBIDDEN");');
    expect(timesheets).toContain('if (current.worker_user_id === userId) throw new SelfFinanceActionForbiddenError("TIMESHEET_SELF_REVIEW_FORBIDDEN");');
    // The check comes before the decision branch, so it covers approve and dispute alike.
    expect(timesheets.indexOf('"TIMESHEET_SELF_REVIEW_FORBIDDEN"')).toBeLessThan(timesheets.indexOf('if (input.decision === "disputed")'));
  });

  it("the database enforces the same rule with triggers (SECURITY DEFINER, fixed search_path), and the rollback removes them", () => {
    expect(m225).toContain("BEFORE INSERT OR UPDATE OF status, reviewed_by_user_id ON timesheets");
    expect(m225).toContain("BEFORE INSERT OR UPDATE ON worker_financial_rates");
    expect(m225.match(/SET search_path = public, pg_temp/g)?.length).toBeGreaterThanOrEqual(3);
    for (const f of ["trg_timesheet_no_self_review", "trg_financial_rate_not_own", "app_worker_user_of_membership"]) {
      expect(m225).toContain(`REVOKE ALL ON FUNCTION public.${f}(`);
      expect(r225).toContain(`DROP FUNCTION IF EXISTS public.${f}(`);
    }
  });
});

const payPeriods = read("src/modules/timesheets/payPeriods.service.ts");

describe("DUET-A-008: late timesheets and non-overlapping pay periods", () => {
  it("the database refuses overlapping periods with a per-agency lock, without btree_gist", () => {
    expect(m225).toContain("BEFORE INSERT OR UPDATE OF organization_id, date_from, date_to ON pay_periods");
    expect(m225).toContain("PERFORM pg_advisory_xact_lock(hashtextextended('pay_periods:' || NEW.organization_id::text, 0));");
    expect(m225).toContain("AND p.date_from <= NEW.date_to AND p.date_to >= NEW.date_from");
    expect(m225).not.toMatch(/btree_gist/i);
    expect(r225).toContain("DROP TRIGGER IF EXISTS pay_periods_no_overlap ON pay_periods;");
  });

  it("the close takes the same lock, answers 409 for the same range and for overlaps, and takes late sheets once as adjustment lines", () => {
    expect(payPeriods).toContain('await sql`SELECT pg_advisory_xact_lock(hashtextextended(${"pay_periods:"+organizationId},0))`.execute(trx);');
    expect(payPeriods).toContain('throw new RangeError("PAY_PERIOD_ALREADY_EXISTS")');
    expect(payPeriods).toContain('if(/PAY_PERIOD_OVERLAP/.test((e as {message?:string}).message??""))throw new RangeError("PAY_PERIOD_OVERLAP");');
    expect(payPeriods).toContain("AND NOT EXISTS(SELECT 1 FROM pay_period_timesheets lp WHERE lp.timesheet_id=${sql.raw(t)}.id)");
    expect(payPeriods).toMatch(/,true FROM timesheets t WHERE t\.organization_id=\$\{organizationId\} AND \$\{lateSheet\("t"\)\}/);
    expect(m225).toContain("ADD COLUMN IF NOT EXISTS late boolean NOT NULL DEFAULT false");
  });

  it("the preview of a closed range shows what was saved and, apart, what is in no period", () => {
    expect(payPeriods).toContain("closedPeriods,...(closed.length?{notInAnyPeriod}:{})");
    expect(payPeriods).toContain("lateFromClosedPeriods:");
  });
});
