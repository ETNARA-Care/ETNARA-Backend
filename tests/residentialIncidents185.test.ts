import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const m185 = read("migrations/185_residential_incident_reporting.sql");
const service = read("src/modules/incidents/incidents.service.ts");
const routes = read("src/modules/incidents/incidents.routes.ts");
const manifest = JSON.parse(read("src/config/runtimePrivileges.generated.json")) as { functions: string[] };

describe("185: incidentes del cuidador en hogares", () => {
  it("solo crea avisos; no cambia estructura, políticas ni permisos de lectura", () => {
    expect(m185).not.toMatch(/ALTER TABLE|DROP TABLE|UPDATE\s+\w+\s+SET|DELETE FROM|CREATE POLICY/i);
    expect([...m185.matchAll(/INSERT INTO (\w+)/g)].map((x) => x[1])).toEqual(["notifications"]);
  });
  it("aviso: solo hogares, incidente propio y reciente, con acceso ahora; administración, supervisión y familia autorizada; sin duplicados", () => {
    expect(m185).toMatch(/o\.organization_type = 'RESIDENTIAL_CARE_HOME'/);
    expect(m185).toMatch(/i\.created_at > now\(\) - interval '5 minutes'/);
    expect(m185).toMatch(/NOT public\.app_residential_user_has_recipient_now\(v_user, v_org, inc\.care_recipient_id\)/);
    expect(m185).toMatch(/r\.code IN \('ORGANIZATION_ADMIN', 'SUPERVISOR'\)/);
    expect(m185).toMatch(/fr\.status = 'active' AND fr\.can_receive_notifications = true/);
    expect(m185).toMatch(/PERFORM pg_advisory_xact_lock\(hashtextextended\('NEW_INCIDENT:' \|\| inc\.id::text, 0\)\);/);
    expect(m185).toMatch(/AND NOT EXISTS \(SELECT 1 FROM notifications n WHERE n\.user_id = t\.user_id AND n\.notification_type = 'NEW_INCIDENT'/);
  });
  it("servicio: en hogares, 409 sin sesión, aviso en punto de guardado (un fallo no pierde el incidente); agencias igual", () => {
    expect(service).toMatch(/if \(access === "session_required"\) throw new IncidentSessionRequiredError\(\);/);
    expect(service).toMatch(/SAVEPOINT incident_notify/);
    expect(service).toMatch(/ROLLBACK TO SAVEPOINT incident_notify/);
    expect(service).toMatch(/\} else \{\n\s+await notifyIncidentCreated\(trx, organizationId, input\.careRecipientId, result\.rows\[0\]\.id\);/);
    expect(routes).toMatch(/res\.status\(409\)\.json\(\{ error: "ATTENDANCE_SESSION_REQUIRED" \}\)/);
    for (const f of ["app_residential_incident_access", "app_residential_notify_incident"]) expect(manifest.functions).toContain(f);
  });
});
