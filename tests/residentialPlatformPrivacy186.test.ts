import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const m186 = read("migrations/186_residential_platform_phi_deny.sql");
const rollback = read("ops/186_residential_platform_phi_deny.rollback.sql");
const boundary = read("scripts/verifyPlatformPhiBoundary.ts");

const TABLES = [
  "attendance_punches", "attendance_geo_consents", "attendance_correction_requests", "attendance_reviews",
  "attendance_alerts", "attendance_code_attempts", "shift_resident_assignments", "shift_substitutions",
  "shift_coverage_alerts", "care_recipient_room_events", "schedule_week_shifts",
];
// Accesos operativos de Central que la 186 no debe tocar.
const CENTRAL_OPERATIONAL = ["organization_features", "organization_feature_events", "organizations", "platform_modality_events", "care_recipients"];

describe("186: barrera de ETNARA Central en las tablas de Hogares", () => {
  it("solo añade la barrera restrictiva de siempre (078) para app_runtime; nada más", () => {
    expect(m186).toMatch(/AS RESTRICTIVE FOR ALL TO app_runtime USING \(NOT app_is_superadmin\(\)\) WITH CHECK \(NOT app_is_superadmin\(\)\)/);
    expect(m186).not.toMatch(/ALTER TABLE|DROP TABLE|UPDATE\s+\w+\s+SET|DELETE FROM|INSERT INTO|GRANT |REVOKE |CREATE (OR REPLACE )?FUNCTION|AS PERMISSIVE/i);
    expect(m186).toMatch(/DROP POLICY IF EXISTS platform_phi_deny ON %I/);
  });
  it("cubre exactamente las 11 tablas de Hogares con datos personales", () => {
    const listed = [...m186.matchAll(/^\s+'([a-z_]+)',?$/gm)].map((x) => x[1]);
    expect(listed).toEqual(TABLES);
    for (const t of CENTRAL_OPERATIONAL) expect(listed).not.toContain(t);
  });
  it("la reversión quita solo esas 11 políticas y desregistra la 186", () => {
    const dropped = [...rollback.matchAll(/DROP POLICY IF EXISTS platform_phi_deny ON (\w+);/g)].map((x) => x[1]);
    expect(dropped).toEqual(TABLES);
    expect(rollback).toMatch(/DELETE FROM schema_migrations WHERE filename = '186_residential_platform_phi_deny\.sql';/);
    expect(rollback).not.toMatch(/DROP TABLE|DROP FUNCTION|UPDATE\s+\w+\s+SET/i);
  });
  it("la prueba general de la barrera de Central incluye las 11 tablas como legibles por la aplicación", () => {
    for (const t of TABLES) expect(boundary).toContain(`"${t}"`);
    expect(boundary).toMatch(/HOGARES_186/);
  });
});
