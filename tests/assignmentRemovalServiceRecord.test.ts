import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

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

  it("validates and deletes atomically: the removal and every evidence writer take the same shift lock first", () => {
    const lock = read("src/modules/assignments/shiftEvidenceLock.ts");
    expect(lock).toContain("pg_advisory_xact_lock(hashtextextended(");
    expect(lock).toContain("shift-evidence:${organizationId}:${shiftId}");
    const removalLock = service.indexOf("await lockShiftEvidence(trx, organizationId, shiftId);");
    expect(removalLock).toBeGreaterThan(-1);
    expect(removalLock).toBeLessThan(service.indexOf("canManageShift(trx, shiftId)"));
    expect(removalLock).toBeLessThan(service.indexOf("const serviceRecord"));
    const writers: Array<[string, string, number]> = [
      ["src/modules/verification/verification.service.ts", "await lockShiftEvidence(trx, organizationId, shiftId);", 3],
      ["src/modules/scheduling/shiftClosures.service.ts", "await lockShiftEvidence(trx, organizationId, shiftId);", 1],
      ["src/modules/careEvents/careEvents.service.ts", "await lockShiftEvidence(trx, organizationId, shiftId);", 1],
      ["src/modules/residential/attendance.service.ts", "await lockShiftEvidence(trx, organizationId, input.shiftId);", 1],
      ["src/modules/residential/attendance.service.ts", "await lockShiftEvidence(trx, organizationId, p.shiftId);", 1],
    ];
    for (const [file, call, count] of writers) expect(read(file).split(call).length - 1, `${file}`).toBe(count);
    // Cada INSERT de evidencia en la aplicación está en una función que toma el cerrojo antes.
    for (const [file, table] of [["src/modules/verification/verification.service.ts", "verification_events"], ["src/modules/careEvents/careEvents.service.ts", "care_events"],
      ["src/modules/residential/attendance.service.ts", "attendance_punches"], ["src/modules/scheduling/shiftClosures.service.ts", "verification_events"]]) {
      const src = read(file);
      let at = src.indexOf(`INSERT INTO ${table}`);
      while (at >= 0) {
        expect(src.lastIndexOf("lockShiftEvidence(", at), `${file} ${table}`).toBeGreaterThan(Math.max(src.lastIndexOf("export async function", at), src.lastIndexOf("async function insertManual", at)));
        at = src.indexOf(`INSERT INTO ${table}`, at + 1);
      }
    }
  });

  it("grants app_runtime nothing new: no migration, no GRANT, and the manifest only records SELECT on assignment_history", () => {
    const manifest = JSON.parse(read("src/config/runtimePrivileges.generated.json")) as { tables: Record<string, string[]> };
    expect(manifest.tables.assignment_history).toEqual(["SELECT"]);
    expect(service + read("src/modules/assignments/shiftEvidenceLock.ts")).not.toMatch(/\bGRANT\b|SECURITY DEFINER|SET ROLE/i);
  });
  it("every evidence writer in the whole app takes the shift lock before writing (new writers included)", () => {
    const { readdirSync, statSync } = require("node:fs") as typeof import("node:fs");
    const { join } = require("node:path") as typeof import("node:path");
    const root = new URL("../src", import.meta.url).pathname;
    const files: string[] = [];
    const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith(".ts")) files.push(p); } };
    walk(root);
    const writer = /INSERT INTO (public\.)?(verification_events|care_events|attendance_punches|timesheets)\b|recordTimesheetFromCheckout\(trx/g;
    const offenders: string[] = [];
    let writers = 0;
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(writer)) {
        writers++;
        const at = m.index ?? 0;
        const fnStart = Math.max(src.lastIndexOf("\nexport async function", at), src.lastIndexOf("\nasync function", at), src.lastIndexOf("\nexport function", at), src.lastIndexOf("\nfunction ", at));
        if (src.lastIndexOf("lockShiftEvidence(", at) < fnStart) offenders.push(`${file.slice(root.length)}:${src.slice(0, at).split("\n").length}`);
      }
    }
    expect(writers).toBeGreaterThanOrEqual(10);
    expect(offenders).toEqual([]);
  });

  it("no migration writes service evidence outside the known functions (timesheets from checkout; reports only after a check-out)", () => {
    const { readdirSync } = require("node:fs") as typeof import("node:fs");
    const dir = new URL("../migrations", import.meta.url).pathname;
    const hits = readdirSync(dir).filter((f) => f.endsWith(".sql") && !f.includes("rollback"))
      .filter((f) => /INSERT INTO (public\.)?(verification_events|care_events|attendance_punches)\b/.test(readFileSync(`${dir}/${f}`, "utf8")));
    expect(hits).toEqual([]);
    const ci = read(".github/workflows/etnara-ci.yml");
    expect(ci).toContain("bash scripts/ci/assignmentLockMutationControl.sh");
  });
});
