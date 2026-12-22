import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 210 (DUET-B-008, DUET-B-028, DUET-A-003, DUET-A-006). The dynamic proof is
// scripts/verifyPrivilegeRevocation.ts against a disposable database; these checks keep the shape.
const migration = readFileSync("migrations/210_privilege_revocation_propagation.sql", "utf8");
const rollback = readFileSync("ops/210_privilege_revocation_propagation.rollback.sql", "utf8");
const access = readFileSync("src/modules/establishments/establishmentAccess.service.ts", "utf8");
const routes = readFileSync("src/modules/establishments/establishments.routes.ts", "utf8");
const team = readFileSync("src/modules/team/team.service.ts", "utf8");
const teamRoutes = readFileSync("src/modules/team/team.routes.ts", "utf8");
const operations = readFileSync("src/modules/operations/operations.service.ts", "utf8");
const scheduling = readFileSync("src/modules/scheduling/scheduling.service.ts", "utf8");
const coverageAgent = readFileSync("src/modules/coverageAgent/coverageAgent.service.ts", "utf8");

describe("210 — revocation propagates", () => {
  it("establishment admin power needs a current management standing, checked live", () => {
    for (const fn of ["app_is_establishment_admin(p_location_id uuid)", "app_is_any_establishment_admin()"]) {
      const start = migration.indexOf(`CREATE OR REPLACE FUNCTION public.${fn}`);
      expect(start).toBeGreaterThan(-1);
      const body = migration.slice(start, migration.indexOf("$$;", start));
      expect(body).toContain("app_membership_has_manager_standing(om.id)");
    }
  });

  it("losing standing archives assignments, and every change is audited", () => {
    expect(migration).toMatch(/AFTER INSERT OR DELETE ON user_roles/);
    expect(migration).toMatch(/AFTER UPDATE OF status, internal_role ON organization_worker_memberships/);
    expect(migration).toMatch(/AFTER UPDATE OF status ON organization_memberships/);
    expect(migration).toMatch(/AFTER INSERT OR UPDATE OF archived_at ON establishment_admin_assignments/);
    for (const action of ["STAFF_ROLE_REMOVED", "ESTABLISHMENT_ADMIN_REVOKED", "MEMBERSHIP_REVOKED", "SHIFT_COVERAGE_LOST", "MEMBER_DEACTIVATED"]) {
      expect(migration).toContain(action);
    }
  });

  it("a deactivated caregiver stops counting as cover and managers are warned, history untouched", () => {
    expect(migration).toContain("app_notify_shift_managers(p_organization_id, rec.shift_id, 'SHIFT_COVERAGE_LOST')");
    expect(migration).not.toMatch(/UPDATE public\.assignments/);
    expect(migration).not.toMatch(/DELETE FROM public\.assignments/);
    expect(operations).toMatch(/a\.response_status = 'accepted'[\s\S]{0,400}owm\.status = 'active'/);
  });

  it("the shift list, the coverage summary and the coverage agent agree with the operations center (auditor B, O-1)", () => {
    // listShifts, getCoverageSummary and (PR B #370) the two queries of the paginated listShiftsPage.
    expect(scheduling.match(/s\.scheduled_start <= now\(\) OR EXISTS \([\s\S]{0,400}owm\.status = 'active'/g)?.length).toBe(4);
    expect(coverageAgent).toMatch(/shift\.status = 'confirmed' AND EXISTS[\s\S]{0,400}lost_owm\.status <> 'active'/);
    expect(coverageAgent).toMatch(/assignment\.response_status = 'accepted'[\s\S]{0,600}owm\.status = 'active'/);
    expect(coverageAgent).toContain("reasignar el turno manualmente");
  });

  it("internal helpers are not callable by the runtime role; the deactivation is guarded", () => {
    for (const fn of ["app_membership_has_manager_standing", "app_flag_coverage_lost", "app_set_membership_status", "app_archive_admin_assignments_without_standing"]) {
      expect(migration).toMatch(new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}\\([^)]*\\) FROM PUBLIC`));
      expect(migration).not.toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}`));
    }
    expect(migration).toContain("NOT public.app_is_org_admin()");
    expect(migration).toContain("CANNOT_DEACTIVATE_SELF");
    expect(migration).toContain("LAST_ADMIN");
  });

  it("routes exist for removing an establishment admin and a member, both with a reason", () => {
    expect(routes).toContain("/administrators/:membershipId/revoke");
    expect(access).toContain("revokeAdminSchema = z.object({ reason: z.string().trim().min(3).max(500) })");
    expect(teamRoutes).toContain("/team/members/:membershipId/deactivate");
    expect(team).toContain("deactivateTeamMemberSchema = z.object({ reason: z.string().trim().min(3).max(500) })");
  });

  it("has a rollback that restores both functions and drops the triggers", () => {
    expect(rollback).toContain("CREATE OR REPLACE FUNCTION public.app_is_establishment_admin");
    expect(rollback).toContain("DROP TRIGGER IF EXISTS user_roles_propagate_revocation");
    expect(rollback).toContain("DELETE FROM schema_migrations WHERE filename = '210_privilege_revocation_propagation.sql'");
  });
});
