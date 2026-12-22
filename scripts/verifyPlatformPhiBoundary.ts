import pg from "pg";
import { isPlatformPhiDenyCheck, isPlatformPhiDenyExpression } from "./lib/phiDenyExpression.js";

// CI-only, disposable PostgreSQL. Never point at production.
const url = process.env.MIGRATIONS_DATABASE_URL;
if (!url || process.env.ETNARA_DISPOSABLE_DB !== "true") {
  throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
}
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");

// 186: Hogares — asistencia, asignaciones de residentes, traslados, sustituciones, alertas y horario de cada persona.
const HOGARES_186 = [
  "attendance_punches", "attendance_geo_consents", "attendance_correction_requests", "attendance_reviews",
  "attendance_alerts", "attendance_code_attempts", "shift_resident_assignments", "shift_substitutions",
  "shift_coverage_alerts", "care_recipient_room_events", "schedule_week_shifts",
];

const tables = [
  "care_recipients", "care_recipient_locations", "care_plans", "care_events", "care_event_photos",
  "observations", "incidents", "incident_timeline_entries",
  "incident_attachments", "resident_documents", "family_relationships",
  "consent_records", "family_invitations", "message_threads",
  "message_thread_participants", "messages", "stored_files",
  "documents", "document_versions", "shifts", "assignments",
  "assignment_history", "verification_events", "verification_overrides",
  // Informe de Turno (126): report content and its history.
  "shift_reports", "shift_report_events", "shift_report_reviewers",
  // 149: ETNARA Central does not review, approve or oversee agency staff credentials.
  "credentials", "credential_platform_verifications", "organization_credential_reviews", "organization_document_version_reviews",
  ...HOGARES_186,
] as const;

// Tables the runtime IS granted SELECT on (the feature reads them). For these a
// 42501 is a broken grant, not a pass: the probe must reach RLS and get 0 rows.
const runtimeReadable = new Set<string>(["resident_documents", "credentials", "credential_platform_verifications", "organization_credential_reviews", "organization_document_version_reviews", ...HOGARES_186]);

const client = new pg.Client({ connectionString: url });
async function main() {
  await client.connect();
  try {
    // Fixtures are inserted as migration owner and discarded by ROLLBACK.
    await client.query("BEGIN");
    const user = await client.query(
      "INSERT INTO users (email, status) VALUES ('phi-boundary-ci@example.invalid','active') RETURNING id"
    );
    const userId = user.rows[0].id as string;
    await client.query("INSERT INTO platform_admins (user_id) VALUES ($1)", [userId]);
    const org = await client.query(
      "INSERT INTO organizations (name, organization_type, status) VALUES ('PHI Boundary CI','HOME_CARE_AGENCY','active') RETURNING id"
    );
    const resident = await client.query(
      "INSERT INTO care_recipients (organization_id, first_name, last_name) VALUES ($1,'Synthetic','Patient') RETURNING id",
      [org.rows[0].id]
    );

    // A synthetic resident document, so the resident_documents probe below
    // meets a real row (0 rows must come from RLS, not from an empty table).
    const establishment = await client.query(
      "INSERT INTO locations (organization_id, name) VALUES ($1,'PHI Boundary Home') RETURNING id",
      [org.rows[0].id]
    );
    await client.query(
      `INSERT INTO resident_documents (organization_id, establishment_id, care_recipient_id, document_type, title, file_name, content_type, size_bytes, storage_key)
       VALUES ($1,$2,$3,'other','Synthetic','synthetic.pdf','application/pdf',1,'phi-boundary-ci/' || gen_random_uuid())`,
      [org.rows[0].id, establishment.rows[0].id, resident.rows[0].id]
    );

    // A synthetic shift and an accepted assignment of the same resident (with a caregiver), so the shifts and
    // assignments probes meet real rows. Migration 220 changes how their policies evaluate app_is_superadmin().
    const caregiver = await client.query(
      "INSERT INTO users (email, status) VALUES ('phi-caregiver-ci@example.invalid','active') RETURNING id"
    );
    const worker = await client.query(
      "INSERT INTO workers (user_id, display_name) VALUES ($1,'Synthetic Caregiver') RETURNING id",
      [caregiver.rows[0].id]
    );
    const workerMembership = await client.query(
      "INSERT INTO organization_worker_memberships (worker_id, organization_id, status, internal_role) VALUES ($1,$2,'active','HHA') RETURNING id",
      [worker.rows[0].id, org.rows[0].id]
    );
    const shift = await client.query(
      `INSERT INTO shifts (organization_id, care_recipient_id, scheduled_start, scheduled_end, status)
       VALUES ($1,$2, now() + interval '1 day', now() + interval '1 day 8 hours', 'confirmed') RETURNING id`,
      [org.rows[0].id, resident.rows[0].id]
    );
    const assignment = await client.query(
      `INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, care_recipient_id, response_status)
       VALUES ($1,$2,$3,$4,'accepted') RETURNING id`,
      [org.rows[0].id, shift.rows[0].id, workerMembership.rows[0].id, resident.rows[0].id]
    );
    const shiftId = shift.rows[0].id as string;
    const assignmentId = assignment.rows[0].id as string;
    const seededShift = await client.query(
      "SELECT (SELECT count(*) FROM shifts WHERE id=$1)::int AS s, (SELECT count(*) FROM assignments WHERE id=$2)::int AS a",
      [shiftId, assignmentId]
    );
    if (seededShift.rows[0].s !== 1 || seededShift.rows[0].a !== 1) {
      throw new Error("Synthetic shift/assignment fixture not visible to migration owner");
    }
    // Prove the synthetic target exists before testing its invisibility.
    // Otherwise an empty table could make a broken policy appear safe.
    const seeded = await client.query(
      "SELECT id FROM care_recipients WHERE id=$1",
      [resident.rows[0].id]
    );
    if (seeded.rowCount !== 1) {
      throw new Error("Synthetic resident fixture not visible to migration owner");
    }

    const policies = await client.query(
      "SELECT tablename, roles, cmd, qual, with_check FROM pg_policies WHERE schemaname='public' AND policyname='platform_phi_deny' AND permissive='RESTRICTIVE'"
    );
    const covered = new Set(policies.rows.map((r: { tablename: string }) => r.tablename));
    for (const table of tables) {
      if (!covered.has(table)) throw new Error("Missing restrictive policy: " + table);
      const policy = policies.rows.find((row: { tablename: string }) => row.tablename === table);
      if (!policy || !["ALL", "SELECT"].includes(policy.cmd)) {
        throw new Error("PHI read-deny policy does not cover SELECT: " + table);
      }
      // pg_policies.roles is a PostgreSQL name[]; pg drivers may return
      // it as an array or as its text representation ({app_runtime}).
      const policyRoles = Array.isArray(policy.roles)
        ? policy.roles.map(String)
        : String(policy.roles ?? "").replace(/[{}"]/g, "").split(",");
      if (!policyRoles.some((role: string) => role.trim() === "public" || role.trim() === "app_runtime")) {
        throw new Error("PHI deny policy does not apply to app_runtime: " + table);
      }
      // Exact deny form (original or the once-per-query form of migration 220); nothing else is accepted, in USING
      // nor in WITH CHECK. See scripts/lib/phiDenyExpression.ts.
      if (!isPlatformPhiDenyExpression(policy.qual)) {
        throw new Error("PHI deny policy must reject verified platform admins: " + table);
      }
      if (!isPlatformPhiDenyCheck(policy.with_check)) {
        throw new Error("PHI deny policy WITH CHECK must reject verified platform admins: " + table);
      }
    }

    await client.query("SAVEPOINT before_runtime");
    await client.query("SET LOCAL ROLE app_runtime");
    await client.query("SELECT set_config('app.current_user_id',$1,true)", [userId]);
    await client.query("SELECT set_config('app.current_org_id','',true)");
    await client.query("SELECT set_config('app.is_superadmin','true',true)");
    const role = await client.query(
      "SELECT current_user AS role, row_security_active('care_recipients'::regclass) AS active, app_is_superadmin() AS admin"
    );
    if (role.rows[0].role !== "app_runtime" || !role.rows[0].active || !role.rows[0].admin) {
      throw new Error("RLS or platform admin fixture not active");
    }
    const runtimeRole = await client.query(
      "SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = current_user"
    );
    if (runtimeRole.rows[0]?.rolbypassrls || runtimeRole.rows[0]?.rolsuper) {
      throw new Error("Runtime role bypasses RLS; negative probe is invalid");
    }
    for (const table of tables) {
      const status = await client.query(
        "SELECT row_security_active($1::regclass) AS active",
        [table]
      );
      if (!status.rows[0]?.active) throw new Error("RLS inactive for " + table);
    }
    for (const table of tables) {
      // Tables without runtime SELECT grants are secure by default. A
      // savepoint prevents PostgreSQL's permission error from aborting the
      // surrounding fixture transaction.
      await client.query("SAVEPOINT phi_table_probe");
      try {
        const result = await client.query('SELECT 1 FROM "' + table + '" LIMIT 1');
        if ((result.rowCount ?? 0) !== 0) throw new Error("Platform PHI exposure: " + table);
        await client.query("RELEASE SAVEPOINT phi_table_probe");
      } catch (error: any) {
        await client.query("ROLLBACK TO SAVEPOINT phi_table_probe");
        await client.query("RELEASE SAVEPOINT phi_table_probe");
        if (error?.code !== "42501") throw error;
        if (runtimeReadable.has(table)) throw new Error("Runtime lacks SELECT on a table it must read: " + table);
      }
    }
    const direct = await client.query("SELECT id FROM care_recipients WHERE id=$1", [resident.rows[0].id]);
    if (direct.rowCount !== 0) throw new Error("Platform admin accessed seeded resident");
    // Platform admin and the synthetic shift/assignment: denied with no organization context AND when claiming the
    // agency's organization (the deny does not depend on the context). Reads by id and by the resident.
    for (const claimedOrg of ["", org.rows[0].id as string]) {
      await client.query("SELECT set_config('app.current_org_id',$1,true)", [claimedOrg]);
      for (const [label, sqlText, param] of [
        ["shift by id", "SELECT id FROM shifts WHERE id=$1", shiftId],
        ["shift by resident", "SELECT id FROM shifts WHERE care_recipient_id=$1", resident.rows[0].id],
        ["assignment by id", "SELECT id FROM assignments WHERE id=$1", assignmentId],
        ["assignment by shift", "SELECT id FROM assignments WHERE shift_id=$1", shiftId],
      ] as const) {
        await client.query("SAVEPOINT phi_shift_probe");
        try {
          const r = await client.query(sqlText, [param]);
          if ((r.rowCount ?? 0) !== 0) throw new Error(`Platform admin accessed synthetic ${label} (org context: ${claimedOrg ? "agency" : "none"})`);
          await client.query("RELEASE SAVEPOINT phi_shift_probe");
        } catch (error: any) {
          await client.query("ROLLBACK TO SAVEPOINT phi_shift_probe");
          await client.query("RELEASE SAVEPOINT phi_shift_probe");
          // A refusal (insufficient privilege) also denies; anything else is a real failure.
          if (error?.code !== "42501") throw error;
        }
      }
    }
    await client.query("SELECT set_config('app.current_org_id','',true)");
    // Positive control: the same protected record remains available to an
    // ordinary active member of its own organization. This prevents a
    // blanket deny policy from passing the negative tests while breaking
    // legitimate agency workflows.
    await client.query("RESET ROLE");
    const agencyUser = await client.query(
      "INSERT INTO users (email, status) VALUES ('phi-agency-ci@example.invalid','active') RETURNING id"
    );
    const agencyUserId = agencyUser.rows[0].id as string;
    const agencyMembership = await client.query(
      "INSERT INTO organization_memberships (user_id, organization_id, status) VALUES ($1,$2,'active') RETURNING id",
      [agencyUserId, org.rows[0].id]
    );
    await client.query(
      `INSERT INTO user_roles (organization_membership_id, organization_id, role_id)
       SELECT $1, $2, id FROM roles WHERE code='ORGANIZATION_ADMIN'`,
      [agencyMembership.rows[0].id, org.rows[0].id]
    );
    await client.query("SET LOCAL ROLE app_runtime");
    await client.query("SELECT set_config('app.current_user_id',$1,true)", [agencyUserId]);
    await client.query("SELECT set_config('app.current_org_id',$1,true)", [org.rows[0].id]);
    await client.query("SELECT set_config('app.is_superadmin','false',true)");
    const agencyRead = await client.query(
      "SELECT id FROM care_recipients WHERE id=$1",
      [resident.rows[0].id]
    );
    if (agencyRead.rowCount !== 1) {
      throw new Error("Agency member lost access to its own synthetic resident");
    }
    const agencyDocs = await client.query(
      "SELECT id FROM resident_documents WHERE care_recipient_id=$1",
      [resident.rows[0].id]
    );
    if (agencyDocs.rowCount !== 1) {
      throw new Error("Agency admin lost access to its own synthetic resident document");
    }
    const agencyShift = await client.query("SELECT id FROM shifts WHERE id=$1", [shiftId]);
    const agencyAssignment = await client.query("SELECT id FROM assignments WHERE id=$1", [assignmentId]);
    if (agencyShift.rowCount !== 1 || agencyAssignment.rowCount !== 1) {
      throw new Error("Agency admin lost access to its own synthetic shift/assignment");
    }
    // A second agency must not see the first agency's resident, even when
    // the caller switches its claimed organization context.
    await client.query("RESET ROLE");
    const otherOrg = await client.query(
      "INSERT INTO organizations (name, organization_type, status) VALUES ('PHI Boundary Other Agency','HOME_CARE_AGENCY','active') RETURNING id"
    );
    const otherUser = await client.query(
      "INSERT INTO users (email, status) VALUES ('phi-other-agency-ci@example.invalid','active') RETURNING id"
    );
    const otherMembership = await client.query(
      "INSERT INTO organization_memberships (user_id, organization_id, status) VALUES ($1,$2,'active') RETURNING id",
      [otherUser.rows[0].id, otherOrg.rows[0].id]
    );
    await client.query(
      `INSERT INTO user_roles (organization_membership_id, organization_id, role_id)
       SELECT $1, $2, id FROM roles WHERE code='ORGANIZATION_ADMIN'`,
      [otherMembership.rows[0].id, otherOrg.rows[0].id]
    );
    await client.query("SET LOCAL ROLE app_runtime");
    await client.query("SELECT set_config('app.current_user_id',$1,true)", [otherUser.rows[0].id]);
    await client.query("SELECT set_config('app.current_org_id',$1,true)", [otherOrg.rows[0].id]);
    await client.query("SELECT set_config('app.is_superadmin','false',true)");
    const crossTenant = await client.query(
      "SELECT id FROM care_recipients WHERE id=$1",
      [resident.rows[0].id]
    );
    if (crossTenant.rowCount !== 0) {
      throw new Error("Cross-tenant PHI exposure: another agency accessed the resident");
    }
    const crossShift = await client.query("SELECT id FROM shifts WHERE id=$1", [shiftId]);
    const crossAssignment = await client.query("SELECT id FROM assignments WHERE id=$1", [assignmentId]);
    if (crossShift.rowCount !== 0 || crossAssignment.rowCount !== 0) {
      throw new Error("Cross-tenant exposure: another agency accessed the shift/assignment");
    }
    await client.query("SELECT set_config('app.current_org_id',$1,true)", [org.rows[0].id]);
    const forgedTenant = await client.query(
      "SELECT id FROM care_recipients WHERE id=$1",
      [resident.rows[0].id]
    );
    if (forgedTenant.rowCount !== 0) {
      throw new Error("Cross-tenant PHI exposure: forged organization context bypassed membership");
    }
    for (const [label, sqlText, param] of [["shift", "SELECT id FROM shifts WHERE id=$1", shiftId], ["assignment", "SELECT id FROM assignments WHERE id=$1", assignmentId]] as const) {
      await client.query("SAVEPOINT forged_probe");
      try {
        const r = await client.query(sqlText, [param]);
        if ((r.rowCount ?? 0) !== 0) throw new Error("Cross-tenant exposure: forged organization context reached the " + label);
        await client.query("RELEASE SAVEPOINT forged_probe");
      } catch (error: any) {
        await client.query("ROLLBACK TO SAVEPOINT forged_probe");
        await client.query("RELEASE SAVEPOINT forged_probe");
        if (error?.code !== "42501") throw error;
      }
    }
    console.log("PASS: platform denied (incl. synthetic shift/assignment, with and without claimed org); agency allowed; other agency and forged context denied");
  } finally {
    try { await client.query("ROLLBACK"); } finally { await client.end(); }
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
