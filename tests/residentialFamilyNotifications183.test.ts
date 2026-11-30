import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const m183 = read("migrations/183_residential_family_activity_notifications.sql");
const service = read("src/modules/careEvents/careEvents.service.ts");
const manifest = JSON.parse(read("src/config/runtimePrivileges.generated.json")) as { functions: string[] };

describe("183: avisos de actividades a la familia en hogares", () => {
  it("solo crea avisos (sin estructura ni otros datos) y no amplía lecturas", () => {
    expect(m183).not.toMatch(/ALTER TABLE|DROP TABLE|UPDATE\s+\w+\s+SET|DELETE FROM|CREATE POLICY/i);
    expect([...m183.matchAll(/INSERT INTO (\w+)/g)].map((x) => x[1])).toEqual(["notifications"]);
  });
  it("las mismas condiciones del aviso de siempre, sin duplicados, solo actividad propia, reciente y con acceso ahora", () => {
    expect(m183).toMatch(/fr\.status = 'active' AND fr\.can_receive_notifications = true/);
    expect(m183).toMatch(/AND NOT EXISTS \(SELECT 1 FROM notifications n WHERE n\.user_id = fr\.user_id AND n\.notification_type = 'NEW_CARE_EVENT'/);
    expect(m183).toMatch(/JOIN workers w ON w\.id = m\.worker_id AND w\.user_id = v_user/);
    expect(m183).toMatch(/ce\.created_at > now\(\) - interval '5 minutes'/);
    expect(m183).toMatch(/NOT public\.app_residential_user_has_recipient_now\(v_user, v_org, ev\.care_recipient_id\)/);
    expect(m183).toMatch(/JOIN establishment_technical_rooms t ON t\.room_id = s\.room_id/);
    // sin duplicados con llamadas simultáneas; sin aviso de lo tardío (también tras una nueva entrada)
    expect(m183).toMatch(/PERFORM pg_advisory_xact_lock\(hashtextextended\('NEW_CARE_EVENT:' \|\| ev\.id::text, 0\)\);\n\s+INSERT INTO notifications/);
    expect(m183).toMatch(/OR public\.app_residential_session_closed_since_internal\(ev\.shift_id, ev\.owm, ev\.occurred_at\) THEN/);
  });
  it("servicio: hogares por la función; agencias e independientes, la inserción de siempre", () => {
    expect(service).toMatch(/if \(residential\?\.is_residential\) \{\n\s+if \(notifyFamily\) await sql`SELECT public\.app_residential_notify_family_care_event\(\$\{event\.id\}::uuid\)`\.execute\(trx\);\n\s+\} else await sql`\n\s+INSERT INTO notifications/);
    expect(manifest.functions).toContain("app_residential_notify_family_care_event");
  });
});
