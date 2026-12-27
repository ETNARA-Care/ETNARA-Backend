import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const m221 = read("migrations/221_duet_b011_attendance_blocked_not_failure.sql");
const rb221 = read("ops/221_duet_b011_attendance_blocked_not_failure.rollback.sql");
const m173 = read("migrations/173_residential_attendance_codes.sql");
const service = read("src/modules/residential/attendance.service.ts");

describe("221 · DUET-B-011: un intento bloqueado no es un fallo nuevo", () => {
  it("los dos recuentos (persona y establecimiento) excluyen 'blocked'", () => {
    expect(m221.match(/a\.outcome NOT IN \('current', 'transition', 'blocked'\)/g)?.length).toBe(2);
    expect(m221).not.toMatch(/NOT IN \('current', 'transition'\)\)/);
  });
  it("misma firma, SECURITY DEFINER, search_path fijo y permisos: solo app_runtime", () => {
    expect(m221).toMatch(/CREATE OR REPLACE FUNCTION public\.app_attendance_failed_attempts\(p_location_id uuid\)\nRETURNS TABLE \(user_failed integer, location_failed integer\)/);
    expect(m221).toMatch(/SECURITY DEFINER\nSET search_path = pg_catalog, public/);
    expect(m221).toMatch(/REVOKE ALL ON FUNCTION public\.app_attendance_failed_attempts\(uuid\) FROM PUBLIC;/);
    expect(m221).toMatch(/GRANT EXECUTE ON FUNCTION public\.app_attendance_failed_attempts\(uuid\) TO app_runtime;/);
    // Sigue exigiendo contexto y membresía activa.
    expect(m221).toMatch(/m\.status = 'active'\) THEN\n    RETURN;/);
  });
  it("la migración solo redefine esa función (sin esquema ni datos)", () => {
    const body = m221.replace(/^--.*$/gm, "");
    expect(body).not.toMatch(/\b(ALTER|DROP|INSERT|UPDATE|DELETE|CREATE TABLE|CREATE POLICY)\b/i);
  });
  it("la reversión restaura exactamente la definición de 173 y desregistra la 221", () => {
    const start = m173.indexOf("CREATE OR REPLACE FUNCTION public.app_attendance_failed_attempts");
    const end = m173.indexOf("GRANT EXECUTE ON FUNCTION public.app_attendance_failed_attempts(uuid) TO app_runtime;");
    expect(rb221).toContain(m173.slice(start, end));
    expect(rb221).toMatch(/DELETE FROM schema_migrations WHERE filename = '221_duet_b011_attendance_blocked_not_failure\.sql';/);
  });
  it("los límites no cambian: 5 por persona y 30 por establecimiento cada 15 minutos", () => {
    expect(service).toMatch(/export const MAX_USER_FAILED = 5;/);
    expect(service).toMatch(/export const MAX_LOCATION_FAILED = 30;/);
    expect(service).toMatch(/failed\.user_failed >= MAX_USER_FAILED \|\| failed\.location_failed >= MAX_LOCATION_FAILED/);
  });
});
