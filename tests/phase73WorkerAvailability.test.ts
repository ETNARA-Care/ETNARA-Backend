import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

describe("Phase 7.3 worker-declared availability", () => {
  it("stores weekly windows and bounded time off under tenant RLS", () => {
    const migration = read("migrations/050_worker_availability.sql");
    expect(migration).toContain("worker_availability_settings");
    expect(migration).toContain("worker_weekly_availability");
    expect(migration).toContain("worker_unavailability_periods");
    expect(migration).toContain("ENABLE ROW LEVEL SECURITY");
    expect(migration).toContain("app_is_org_manager()");
    expect(migration).toContain("app.current_user_id");
  });

  it("allows only the authenticated linked worker to replace self availability", () => {
    const service = read("src/modules/availability/availability.service.ts");
    const routes = read("src/modules/availability/availability.routes.ts");
    expect(service).toMatch(/w\.user_id = \$\{userId\}/);
    expect(service).toMatch(/owm\.organization_id = \$\{organizationId\}/);
    expect(routes).toContain("/me/availability");
    expect(routes).toContain("requireAuth");
  });

  it("blocks recommendations outside declared availability without auto-assigning", () => {
    const coverage = read("src/modules/coverage/coverage.service.ts");
    // Weekly windows are evaluated by app_availability_covers (migration 110: overnight-aware).
    expect(coverage).toContain("app_availability_covers(owm.id");
    expect(read("migrations/110_schedule_commitments_and_overnight_availability.sql")).toContain("worker_weekly_availability");
    expect(coverage).toContain("worker_unavailability_periods");
    expect(coverage).toContain("matchesDeclaredAvailability");
    expect(coverage).toContain("El turno está fuera de su disponibilidad semanal");
    expect(coverage).not.toContain("INSERT INTO assignments");
  });

  it("allows the browser PUT and grants the runtime role access to availability tables", () => {
    const app = read("src/security/cors.ts"); // CORS moved out of app.ts in Cloudflare Fase 0 (H14)
    const grants = read("migrations/051_worker_availability_runtime_grants.sql");
    expect(app).toContain('"GET,POST,PUT,PATCH,DELETE,OPTIONS"');
    expect(grants).toContain("GRANT SELECT, INSERT, UPDATE, DELETE");
    expect(grants).toContain("worker_availability_settings");
    expect(grants).toContain("worker_weekly_availability");
    expect(grants).toContain("worker_unavailability_periods");
    expect(grants).toContain("TO app_runtime");
  });
});
