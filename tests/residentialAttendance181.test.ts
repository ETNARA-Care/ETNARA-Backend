import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const m181 = read("migrations/181_residential_attendance_discrepancy_notices.sql");
const rollback = read("ops/181_residential_attendance_discrepancy_notices.rollback.sql");
const worker = read("src/modules/residential/attendance.worker.ts");
const verification = read("src/modules/verification/verification.service.ts");
const verificationRoutes = read("src/modules/verification/verification.routes.ts");
const closures = read("src/modules/scheduling/shiftClosures.service.ts");
const scheduling = read("src/modules/scheduling/scheduling.service.ts");
const schedulingRoutes = read("src/modules/scheduling/scheduling.routes.ts");
const schedule = read("src/modules/residential/residentialSchedule.service.ts");
const manifest = JSON.parse(read("src/config/runtimePrivileges.generated.json")) as { functions: string[] };

describe("181: avisos de discrepancia de asistencia (hogares)", () => {
  it("es aditiva: no cambia la estructura de shifts ni de verification_events, ni el guardián de estados, ni enciende nada", () => {
    expect(m181).not.toMatch(/ALTER TABLE\s+(public\.)?(shifts|verification_events)\b/i);
    expect(m181).not.toMatch(/UPDATE\s+(public\.)?shifts\b|DELETE FROM/i);
    expect(m181).not.toMatch(/app_shift_has_check_in|shifts_core_guard|shifts_update_guard/);
    expect(m181).not.toMatch(/INSERT INTO\s+(public\.)?organization_features|UPDATE\s+(public\.)?organization_features/i);
  });
  it("cuatro tipos nuevos de alerta, deduplicados por turno y persona, con el aviso existente", () => {
    expect(m181).toMatch(/'late', 'early_leave', 'absence', 'open_session', 'absence_cleared'/);
    expect(m181.match(/ON CONFLICT \(organization_id, kind, alert_key\) DO NOTHING/g)?.length).toBeGreaterThanOrEqual(4);
    expect(m181).toMatch(/p\.shift_id::text \|\| ':' \|\| p\.organization_worker_membership_id::text/);
    expect(m181).toMatch(/r\.shift_id::text \|\| ':' \|\| r\.membership_id::text/);
    expect(m181).toMatch(/app_attendance_notify_managers\(r\.organization_id, 'ATTENDANCE_ALERT', v_id\)/);
  });
  it("respeta las tolerancias, nunca avisa de turnos anteriores al encendido ni bloquea", () => {
    expect(m181).toMatch(/b\.cov_start \+ make_interval\(mins => pol\.late_tolerance_minutes\)/);
    expect(m181).toMatch(/r\.cov_start \+ make_interval\(mins => r\.absence_after_minutes\)/);
    expect(m181).toMatch(/r\.cov_end - make_interval\(mins => r\.early_leave_tolerance_minutes\)/);
    expect(m181).toMatch(/r\.cov_end \+ make_interval\(mins => r\.absence_after_minutes\)/);
    expect(m181).toMatch(/b\.cov_start >= COALESCE\(public\.app_attendance_notices_since_internal\(s\.organization_id\), p_now\)/);
    expect(m181).toMatch(/p\.origin <> 'manual'/);
  });
  it("funciones internas sin permiso para app_runtime; las que usa la aplicación, con permiso y en el manifiesto", () => {
    expect(m181).toMatch(/REVOKE ALL ON FUNCTION public\.app_attendance_policy_internal\(uuid\) FROM PUBLIC;/);
    expect(m181).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.app_attendance_policy_internal/);
    expect(m181).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.app_attendance_notices_since_internal/);
    expect(m181).toMatch(/GRANT EXECUTE ON FUNCTION public\.app_attendance_scan_discrepancies\(timestamptz\) TO app_runtime;/);
    expect(manifest.functions).toContain("app_attendance_scan_discrepancies");
    expect(worker).toMatch(/app_attendance_scan_discrepancies\(/);
  });
  it("una sola vía de asistencia con HOGAR_PONCHES: en la base y en el servicio, solo en hogares con el interruptor", () => {
    expect(m181).toMatch(/CREATE TRIGGER verification_events_residential_punches BEFORE INSERT ON verification_events/);
    expect(m181).toMatch(/NEW\.event_type = 'check_in' AND public\.app_residential_punch_mode_internal\(NEW\.shift_id\)/);
    expect(m181).toMatch(/OR s\.created_at >= COALESCE\(public\.app_attendance_notices_since_internal\(s\.organization_id\), '-infinity'::timestamptz\)/);
    expect(m181).toMatch(/GRANT EXECUTE ON FUNCTION public\.app_residential_shift_punch_mode\(uuid\) TO app_runtime;/);
    expect(m181).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.app_residential_punch_mode_internal/);
    expect(manifest.functions).toContain("app_residential_shift_punch_mode");
    expect(m181).toMatch(/CREATE TRIGGER shifts_residential_punches_target BEFORE INSERT OR UPDATE OF room_id, care_recipient_id ON shifts/);
    expect(m181.match(/organization_type = 'RESIDENTIAL_CARE_HOME'/g)?.length).toBeGreaterThanOrEqual(3);
    expect(m181).toMatch(/'absence_cleared', p\.user_id/);
    expect(m181.match(/app_org_feature_enabled\([^)]*'HOGAR_PONCHES'\)/g)?.length).toBeGreaterThanOrEqual(3);
    expect(verification).toMatch(/await assertNotResidentialPunchMode\(trx, shiftId\);\n {4}const when = resolveOccurredAt/);
    // Correcciones del supervisor (8-dic): la comprobación sigue en la rama de la entrada, ahora como primer paso del bloque.
    expect(verification).toMatch(/if \(input\.eventType === "check_in"\) \{[\s\S]{0,600}?await assertNotResidentialPunchMode\(trx, shiftId\)/);
    expect(verificationRoutes).toMatch(/RESIDENTIAL_USE_PUNCHES/);
    expect(closures).toMatch(/ShiftClosureError\("RESIDENTIAL_USE_PUNCHES", 409\)/);
    expect(scheduling).toMatch(/if \(punchMode\.rows\[0\]\?\.on === true\) throw new ResidentialUseEstablishmentShiftError\(\)/);
    expect(schedulingRoutes).toMatch(/RESIDENTIAL_USE_ESTABLISHMENT_SHIFT/);
  });
  it("el indicador de asistencia es solo lectura y no cambia el estado del turno", () => {
    expect(schedule).toMatch(/async function attendanceStates/);
    expect(schedule).toMatch(/app_org_feature_enabled\(\$\{organizationId\}::uuid, 'HOGAR_PONCHES'\)/);
    const fn = schedule.slice(schedule.indexOf("async function attendanceStates"), schedule.indexOf("const asModel"));
    expect(fn).not.toMatch(/UPDATE|INSERT|DELETE/);
  });
  it("la reversión se niega si ya hay alertas de los tipos nuevos y no borra registros", () => {
    expect(rollback).toMatch(/ROLLBACK_181_REFUSED/);
    expect(rollback).not.toMatch(/DELETE FROM attendance_|DROP TABLE/);
  });
});
