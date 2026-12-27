import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 223 (DUET-B-001, DUET-B-002). The dynamic proof is scripts/verifyDuetB001B002.ts against a disposable database
// (as app_runtime, the auditors' tests B-T1, B-T2, B-T4 and B-T5); these checks keep the shape.
const migration = readFileSync("migrations/223_duet_b001_b002_role_required.sql", "utf8");
const rollback = readFileSync("ops/223_duet_b001_b002_role_required.rollback.sql", "utf8");
const workflow = readFileSync(".github/workflows/etnara-ci.yml", "utf8");

const added = [
  ["public.credentials", "credentials_b001_read_role", "SELECT"],
  ["public.credentials", "credentials_b001_insert_role", "INSERT"],
  ["public.credentials", "credentials_b001_update_role", "UPDATE"],
  ["public.credentials", "credentials_b001_delete_role", "DELETE"],
  ["public.documents", "documents_b001_holder_or_manager", "ALL"],
  ["public.document_versions", "document_versions_b001_holder_or_manager", "ALL"],
  ["public.stored_files", "stored_files_b001_professional_holder_or_manager", "ALL"],
  ["public.organizations", "organizations_b002_insert_platform", "INSERT"],
  ["public.organizations", "organizations_b002_update_platform", "UPDATE"],
  ["public.organizations", "organizations_b002_delete_platform", "DELETE"],
  ["public.organization_settings", "organization_settings_b002_insert_admin", "INSERT"],
  ["public.organization_settings", "organization_settings_b002_update_admin", "UPDATE"],
  ["public.organization_settings", "organization_settings_b002_delete_admin", "DELETE"],
] as const;

describe("223 — a current role is required (DUET-B-001, DUET-B-002)", () => {
  it("only adds RESTRICTIVE policies for app_runtime: no existing policy is altered or dropped", () => {
    expect(migration).not.toMatch(/ALTER POLICY/);
    expect(migration).not.toMatch(/DROP POLICY/);
    expect(migration).toContain("AS RESTRICTIVE FOR %s TO app_runtime");
    for (const [table, name, cmd] of added) {
      expect(migration).toContain(`pg_temp.rls223_add('${table}', '${name}', '${cmd}'`);
      expect(rollback).toContain(`DROP POLICY IF EXISTS ${name} ON ${table};`);
    }
  });

  it("every new policy is checked against its exact expected text (md5), and the relied-on policies too", () => {
    expect(migration).not.toMatch(/__[QC]_/);
    const adds = migration.match(/SELECT pg_temp\.rls223_add\([\s\S]*?\);\n/g) ?? [];
    expect(adds).toHaveLength(added.length);
    for (const call of adds) expect(call).toMatch(/'[0-9a-f]{32}', '[0-9a-f]{32}'\);\n$/);
    for (const p of ["credentials_worker_scope", "documents_worker_scope", "document_versions_explicit_access",
      "stored_files_professional_read", "organizations_membership_required", "organization_settings_membership_required"]) {
      expect(migration).toMatch(new RegExp(`rls223_expect\\('public\\.[a-z_]+', '${p}', '[0-9a-f]{32}', '[0-9a-f]{32}'\\)`));
    }
  });

  it("B-001: reading a colleague's credentials needs the holder, management, an establishment admin or family visibility", () => {
    const read = migration.slice(migration.indexOf("'credentials_b001_read_role'"), migration.indexOf("'credentials_b001_insert_role'"));
    expect(read).toContain("w.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid");
    expect(read).toContain("(SELECT app_is_org_manager())");
    expect(read).toContain("(SELECT app_is_any_establishment_admin())");
    expect(read).toContain("app_family_visible_credential(id)");
    expect(read).not.toContain("app_has_active_membership");
  });

  it("B-001: documents, versions and professional files, and every credential write: holder or management only", () => {
    for (const name of ["credentials_b001_insert_role", "credentials_b001_update_role", "credentials_b001_delete_role",
      "documents_b001_holder_or_manager", "document_versions_b001_holder_or_manager", "stored_files_b001_professional_holder_or_manager"]) {
      const start = migration.indexOf(`'${name}'`);
      const call = migration.slice(start, migration.indexOf(");\n", start));
      expect(call).toContain("(SELECT app_is_org_manager())");
      expect(call).not.toMatch(/establishment_admin|family_visible|app_has_active_membership/);
    }
  });

  it("B-001: only management verifies or rejects a document (the app only writes 'presented')", () => {
    expect(migration).toContain("BEFORE INSERT OR UPDATE OF status ON public.documents");
    expect(migration).toMatch(/NEW\.status <> 'presented'[\s\S]*NOT public\.app_is_org_manager\(\)[\s\S]*DOCUMENT_REVIEW_MANAGER_REQUIRED/);
    expect(migration).toContain("IF current_user <> 'app_runtime' AND session_user <> 'app_runtime' THEN");
    expect(rollback).toContain("DROP TRIGGER IF EXISTS documents_b001_status_guard ON public.documents;");
  });

  it("B-002: only the platform writes organizations; the platform or the agency's administration writes its settings", () => {
    for (const name of ["organizations_b002_insert_platform", "organizations_b002_update_platform", "organizations_b002_delete_platform"]) {
      const start = migration.indexOf(`'${name}'`);
      const call = migration.slice(start, migration.indexOf(");\n", start));
      expect(call).toContain("(SELECT app_is_superadmin())");
      expect(call).not.toContain("app_is_org_admin");
    }
    for (const name of ["organization_settings_b002_insert_admin", "organization_settings_b002_update_admin", "organization_settings_b002_delete_admin"]) {
      const start = migration.indexOf(`'${name}'`);
      expect(migration.slice(start, migration.indexOf(");\n", start))).toContain("(SELECT app_is_superadmin()) OR (SELECT app_is_org_admin())");
    }
  });

  it("does not touch shifts or assignments (independent of 220) and CI runs the proof and the rollback", () => {
    expect(migration).not.toMatch(/public\.(shifts|assignments)'/);
    expect(workflow).toContain("npx tsx scripts/verifyDuetB001B002.ts");
    expect(workflow).toContain("npx tsx scripts/verifyMigrationRollback.ts 223");
    expect(rollback).toContain("DELETE FROM schema_migrations WHERE filename = '223_duet_b001_b002_role_required.sql';");
  });
});
