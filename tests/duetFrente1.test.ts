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
