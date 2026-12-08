import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// 8-dic-2026 · retirar una asignación con evidencia de servicio → 409, nunca 500 ni borrado de historia.
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const service = read("src/modules/assignments/auditableRemoval.service.ts");
const routes = read("src/modules/assignments/assignments.routes.ts");
const ci = read(".github/workflows/etnara-ci.yml");

describe("assignment removal with a service record", () => {
  it("checks service evidence before auditing or deleting", () => {
    const guard = service.indexOf("const serviceRecord");
    expect(guard).toBeGreaterThan(service.indexOf("const activeVisit"));
    expect(guard).toBeLessThan(service.indexOf("INSERT INTO assignment_removal_audit"));
    expect(guard).toBeLessThan(service.indexOf("DELETE FROM assignments"));
    for (const table of ["timesheets", "assignment_history", "verification_events", "attendance_punches", "care_events", "shift_reports"]) {
      expect(service).toContain(`FROM ${table} `);
    }
    expect(service).toContain("s.status = 'completed'");
    expect(service).toContain("throw new AssignmentHasServiceRecordError()");
  });

  it("never deletes history and keeps the foreign keys as a backstop (no catch-all that hides errors)", () => {
    expect(service).not.toMatch(/DELETE FROM (timesheets|assignment_history|verification_events|attendance_punches|care_events|shift_reports|assignment_removal_audit)/);
    expect(service).not.toMatch(/23503/);
  });

  it("maps it to an explicit 409 and runs the HTTP verifier in CI", () => {
    expect(routes).toContain('res.status(409).json({ error: "ASSIGNMENT_HAS_SERVICE_RECORD" })');
    expect(ci).toContain("npx tsx scripts/verifyAssignmentRemovalHistory.ts");
  });
});
