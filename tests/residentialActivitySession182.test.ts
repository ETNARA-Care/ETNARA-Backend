import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const m182 = read("migrations/182_residential_activity_session_gate.sql");
const rollback = read("ops/182_residential_activity_session_gate.rollback.sql");
const service = read("src/modules/careEvents/careEvents.service.ts");
const routes = read("src/modules/careEvents/careEvents.routes.ts");
const manifest = JSON.parse(read("src/config/runtimePrivileges.generated.json")) as { functions: string[] };

describe("182: actividades de hogares con la sesión de asistencia abierta", () => {
  it("no borra ni modifica datos; solo amplía los tipos de alerta y no enciende nada", () => {
    expect(m182).not.toMatch(/DROP TABLE|UPDATE\s+\w+\s+SET|DELETE FROM|organization_features/i);
    expect([...m182.matchAll(/ALTER TABLE (\w+)/g)].map((x) => x[1])).toEqual(["attendance_alerts", "attendance_alerts"]);
    expect([...m182.matchAll(/INSERT INTO (\w+)/g)].map((x) => x[1])).toEqual(["attendance_alerts"]);
  });
  it("control: una actividad con la sesión cerrada avisa a la administración (una alerta por salida, aviso existente)", () => {
    expect(m182).toMatch(/'activity_after_punch_out'\)\);/);
    expect(m182).toMatch(/VALUES \(NEW\.organization_id, o\.location_id, 'activity_after_punch_out', o\.user_id, NEW\.organization_worker_membership_id, o\.id, o\.id::text\)\n\s+ON CONFLICT \(organization_id, kind, alert_key\) DO NOTHING/);
    expect(m182).toMatch(/PERFORM public\.app_attendance_notify_managers\(NEW\.organization_id, 'ATTENDANCE_ALERT', v_id\);/);
    expect(rollback).toMatch(/ROLLBACK_182_REFUSED/);
  });
  it("solo en turnos en modo de ponches (hogares con HOGAR_PONCHES): la puerta reutiliza app_residential_punch_mode_internal", () => {
    expect(m182).toMatch(/SELECT NOT public\.app_residential_punch_mode_internal\(p_shift_id\)\n\s+OR public\.app_residential_session_open_at_internal\(p_shift_id, p_membership_id, p_at\)/);
    expect(m182).toMatch(/AND public\.app_residential_activity_gate_internal\(s\.id, x\.organization_worker_membership_id, now\(\)\)/);
  });
  it("la sesión: último ponche de entrada o salida; cierran la salida de la sesión o la manual; pausas no", () => {
    expect(m182).toMatch(/p\.punch_type = 'in' OR \(p\.punch_type = 'out' AND \(p\.session_in_punch_id IS NOT NULL OR p\.origin = 'manual'\)\)/);
    expect(m182).toMatch(/ORDER BY p\.effective_at DESC, \(p\.punch_type = 'out'\) DESC/);
  });
  it("sincronización sin conexión: solo con el identificador del teléfono, dentro de una sesión y una asignación, últimas 24 h", () => {
    expect(m182).toMatch(/p_client_event_id IS NOT NULL AND p_occurred_at IS NOT NULL/);
    expect(m182).toMatch(/p_occurred_at <= now\(\) AND p_occurred_at > now\(\) - interval '24 hours'/);
    expect(m182).toMatch(/CREATE POLICY care_events_residential_session_sync ON care_events FOR INSERT WITH CHECK/);
    expect(m182).not.toMatch(/care_events_residential_session_sync ON care_events FOR (ALL|SELECT|UPDATE)/);
  });
  it("funciones internas sin permiso para app_runtime; las de la aplicación, con permiso y en el manifiesto", () => {
    for (const f of ["app_residential_session_open_at_internal", "app_residential_activity_gate_internal", "app_residential_assignment_at_internal"])
      expect(m182).not.toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${f}`));
    for (const f of ["app_residential_care_event_check", "app_residential_care_event_sync_ok"]) {
      expect(m182).toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${f}\\([^)]*\\) TO app_runtime;`));
    }
    // La de la sincronización solo la usa la política (la aplicación no la llama).
    expect(manifest.functions).toContain("app_residential_care_event_check");
  });
  it("servicio: sin sesión, 409 ATTENDANCE_SESSION_REQUIRED; el reenvío idempotente sigue antes de la puerta; agencias sin cambios", () => {
    expect(service.indexOf("findByClientEventId(trx, organizationId, membership.id, input.clientEventId)")).toBeLessThan(service.indexOf("app_residential_care_event_check"));
    expect(service).toMatch(/if \(!gate\.session_at\) throw new AttendanceSessionRequiredError\(\);/);
    expect(service).toMatch(/const checkInAt = await assertActiveVisit\(trx, shiftId, membership\.id\);/);
    expect(routes).toMatch(/res\.status\(409\)\.json\(\{ error: "ATTENDANCE_SESSION_REQUIRED" \}\)/);
  });
  it("salida y nueva entrada: una actividad de la sesión anterior sigue siendo tardía (alerta, sin aviso a la familia)", () => {
    expect(m182).toMatch(/AND p\.effective_at >= p_at AND p\.effective_at <= now\(\)\)/);
    expect(m182).toMatch(/late := public\.app_residential_session_closed_since_internal\(p_shift_id, v_owm, p_at\);/);
    expect(m182).not.toMatch(/OR public\.app_residential_session_open_at_internal\(NEW\.shift_id, NEW\.organization_worker_membership_id, now\(\)\) THEN/);
    expect(service).toMatch(/const live = !gate\.late && gate\.session_now/);
  });
  it("la reversión restaura el acceso de la 176 sin borrar actividades", () => {
    expect(rollback).toMatch(/CREATE OR REPLACE FUNCTION public\.app_residential_user_has_recipient_now/);
    expect(rollback).not.toMatch(/app_residential_activity_gate_internal\(s\.id/);
    expect(rollback).not.toMatch(/DELETE FROM care_events|DROP TABLE/);
  });
});
