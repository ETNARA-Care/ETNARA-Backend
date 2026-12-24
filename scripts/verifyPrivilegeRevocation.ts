/**
 * 210 verification: revocation of access propagates (DUET-B-008, DUET-B-028, DUET-A-003, DUET-A-006).
 *
 * Real Express app against a disposable database. Seeds its own fictitious agency (no demo data
 * needed), so it can run before and after 210 to show the change:
 *   B-008  a supervisor who loses her role stops administering the establishment (old token and new login),
 *          the assignment is archived and both changes are audited; an explicit, audited removal route exists.
 *   A-006  deactivating a caregiver: her future accepted shift is uncovered at once (critical alert), managers are
 *          warned, her history is kept.
 *   A-003  the former caregiver's agency membership is revoked; reactivating her restores it.
 *   R-B008-3 an administrator removes a person from the agency: roles, membership and sessions go.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Client } from "pg";

for (const name of ["DATABASE_URL", "MIGRATIONS_DATABASE_URL"] as const) {
  if (!process.env[name]) throw new Error(`${name} is required.`);
}
if (process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires ETNARA_DISPOSABLE_DB=true");

type Json = Record<string, any>;
const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail = "") => results.push({ check: name, pass, detail });

async function main() {
  const { createApp } = await import("../src/app.js");
  const { hashPassword } = await import("../src/security/password.js");
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const db = new Client({ connectionString: process.env.MIGRATIONS_DATABASE_URL });
  await db.connect();

  async function call(method: string, path: string, token: string | null, body?: unknown) {
    const res = await fetch(base + path, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: Json = {};
    try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = { raw: text }; }
    return { status: res.status, body: parsed };
  }
  const password = `Lab-${randomBytes(12).toString("hex")}-Aa1!`;
  const passwordHash = await hashPassword(password);
  async function login(email: string) {
    const r = await call("POST", "/auth/login", null, { email, password });
    if (r.status !== 200) throw new Error(`login ${email} failed: ${r.status}`);
    return r.body.token as string;
  }
  const one = async <T = any>(q: string, p: unknown[] = []) => (await db.query(q, p)).rows[0] as T;

  // --- Fictitious agency -------------------------------------------------------------------------
  const tag = randomUUID().slice(0, 8);
  const org = (await one<{ id: string }>(
    `INSERT INTO organizations (name, organization_type, status) VALUES ($1, 'HOME_CARE_AGENCY', 'active') RETURNING id`,
    [`Agencia ficticia revocación ${tag}`])).id;
  async function person(label: string, roles: string[], worker?: { internalRole: string }) {
    const email = `${label}.${tag}@lab.invalid`;
    const user = (await one<{ id: string }>(`INSERT INTO users (email, password_hash, status) VALUES ($1, $2, 'active') RETURNING id`, [email, passwordHash])).id;
    const membership = (await one<{ id: string }>(
      `INSERT INTO organization_memberships (user_id, organization_id, status) VALUES ($1, $2, 'active') RETURNING id`, [user, org])).id;
    for (const code of roles) {
      await db.query(`INSERT INTO user_roles (organization_membership_id, organization_id, role_id) SELECT $1, $2, id FROM roles WHERE code = $3`, [membership, org, code]);
    }
    let workerMembership: string | null = null;
    if (worker) {
      const w = (await one<{ id: string }>(`INSERT INTO workers (user_id, display_name) VALUES ($1, $2) RETURNING id`, [user, `Persona ${label}`])).id;
      workerMembership = (await one<{ id: string }>(
        `INSERT INTO organization_worker_memberships (worker_id, organization_id, status, internal_role, hired_at) VALUES ($1, $2, 'active', $3, now()) RETURNING id`,
        [w, org, worker.internalRole])).id;
    }
    return { email, user, membership, workerMembership };
  }
  const admin = await person("admin", ["ORGANIZATION_ADMIN"]);
  const sup = await person("supervisora", ["SUPERVISOR"]);
  const carer = await person("cuidadora", ["WORKER"], { internalRole: "HHA" });
  const staff = await person("supervisora2", ["SUPERVISOR"], { internalRole: "HHA" });
  const lead = await person("encargada", ["WORKER"], { internalRole: "SUPERVISOR" });

  const audit = async (action: string, entityId: string) => Number((await one<{ n: string }>(
    `SELECT count(*)::text AS n FROM audit_log WHERE organization_id = $1 AND action = $2 AND entity_id = $3`, [org, action, entityId])).n);
  const membershipStatus = async (id: string) => (await one<{ status: string }>(`SELECT status FROM organization_memberships WHERE id = $1`, [id])).status;

  try {
    const adminToken = await login(admin.email);
    let supToken = await login(sup.email);

    // --- B-008: establishment administrator who loses her role -----------------------------------
    const est = await call("POST", `/organizations/${org}/establishments`, adminToken, { name: `Hogar ficticio ${tag}` });
    const estId = est.body.establishment?.id as string;
    const assign = await call("POST", `/organizations/${org}/establishments/${estId}/administrators`, adminToken, { membershipId: sup.membership });
    const resident = await call("POST", `/organizations/${org}/establishments/${estId}/residents/manage`, adminToken, { firstName: "Residente", lastName: `Ficticio ${tag}` });
    const residentId = resident.body.resident?.id as string;
    const eaaId = assign.body.assignment?.id as string;
    const before = await call("GET", `/organizations/${org}/establishments/${estId}/workspace`, supToken);
    check("Setup: the supervisor administers the home (200)", est.status === 201 && assign.status === 201 && resident.status === 201 && before.status === 200,
      `est=${est.status} assign=${assign.status} resident=${resident.status} workspace=${before.status}`);
    check("B-008: granting the home is audited (ESTABLISHMENT_ADMIN_GRANTED)", (await audit("ESTABLISHMENT_ADMIN_GRANTED", eaaId)) === 1, String(await audit("ESTABLISHMENT_ADMIN_GRANTED", eaaId)));

    const demote = await call("POST", `/organizations/${org}/team/roles`, adminToken, { membershipId: sup.membership, role: "SUPERVISOR", enabled: false });
    const oldMine = await call("GET", `/organizations/${org}/my-admin-establishments`, supToken);
    const oldWorkspace = await call("GET", `/organizations/${org}/establishments/${estId}/workspace`, supToken);
    const oldRead = await call("GET", `/organizations/${org}/establishments/${estId}/residents/${residentId}`, supToken);
    const oldWrite = await call("PATCH", `/organizations/${org}/establishments/${estId}/residents/${residentId}`, supToken, { allergies: ["Cambio no autorizado"] });
    check("B-008: after losing the role, the old token no longer lists the home", demote.status === 200 && (oldMine.body.establishments?.length ?? -1) === 0,
      `demote=${demote.status} mine=${oldMine.status}:${oldMine.body.establishments?.length}`);
    check("B-008: old token cannot open the home, read or change the resident (403)",
      oldWorkspace.status === 403 && oldRead.status === 403 && oldWrite.status === 403,
      `workspace=${oldWorkspace.status} read=${oldRead.status} write=${oldWrite.status}`);
    supToken = await login(sup.email);
    const newWorkspace = await call("GET", `/organizations/${org}/establishments/${estId}/workspace`, supToken);
    const newRead = await call("GET", `/organizations/${org}/establishments/${estId}/residents/${residentId}`, supToken);
    check("B-008: a new login cannot either (403)", newWorkspace.status === 403 && newRead.status === 403, `workspace=${newWorkspace.status} read=${newRead.status}`);
    const archived = await one<{ archived_at: string | null }>(`SELECT archived_at FROM establishment_admin_assignments WHERE id = $1`, [eaaId]);
    check("B-008: the home assignment is archived in the same change", Boolean(archived?.archived_at), String(archived?.archived_at));
    check("B-008: role removal and home removal are audited", (await audit("STAFF_ROLE_REMOVED", sup.membership)) >= 1 && (await audit("ESTABLISHMENT_ADMIN_REVOKED", eaaId)) === 1,
      `role=${await audit("STAFF_ROLE_REMOVED", sup.membership)} home=${await audit("ESTABLISHMENT_ADMIN_REVOKED", eaaId)}`);
    const adminWorkspace = await call("GET", `/organizations/${org}/establishments/${estId}/workspace`, adminToken);
    check("B-008: the home no longer lists her as administrator",
      adminWorkspace.status === 200 && !(adminWorkspace.body.administrators ?? []).some((a: Json) => a.membership_id === sup.membership),
      `${adminWorkspace.status}`);

    // --- B-008 / R-B008-2: explicit removal of an establishment administrator ----------------------
    // A home lead whose standing comes from her caregiver role (not an agency manager), as in residential homes.
    const assignLead = await call("POST", `/organizations/${org}/establishments/${estId}/administrators`, adminToken, { membershipId: lead.membership });
    let leadToken = await login(lead.email);
    const leadIn = await call("GET", `/organizations/${org}/establishments/${estId}/workspace`, leadToken);
    const revokePath = `/organizations/${org}/establishments/${estId}/administrators/${lead.membership}/revoke`;
    const noReason = await call("POST", revokePath, adminToken, {});
    const notManager = await call("POST", revokePath, leadToken, { reason: "Intento sin permiso" });
    const revoke = await call("POST", revokePath, adminToken, { reason: "Cambio de hogar (prueba ficticia)" });
    const afterRevoke = await call("GET", `/organizations/${org}/establishments/${estId}/workspace`, leadToken);
    const leadShifts = await call("GET", `/organizations/${org}/me/shifts`, leadToken);
    const reasonRow = await one<{ reason: string | null }>(
      `SELECT new_value->>'reason' AS reason FROM audit_log WHERE organization_id = $1 AND action = 'ESTABLISHMENT_ADMIN_REVOKED' AND entity_id = $2 ORDER BY occurred_at DESC LIMIT 1`,
      [org, assignLead.body.assignment?.id]);
    check("R-B008-2: a manager removes an administrator from one home (200), then 403 for her there",
      assignLead.status === 201 && leadIn.status === 200 && revoke.status === 200 && afterRevoke.status === 403,
      `assign=${assignLead.status} before=${leadIn.status} revoke=${revoke.status} after=${afterRevoke.status}`);
    check("R-B008-2: reason required (400), non-manager cannot (403), reason is audited",
      noReason.status === 400 && notManager.status === 403 && reasonRow?.reason === "Cambio de hogar (prueba ficticia)",
      `noReason=${noReason.status} nonManager=${notManager.status} reason=${reasonRow?.reason}`);
    check("R-B008-2: removing one home keeps her as a caregiver of the agency (200)", leadShifts.status === 200, `${leadShifts.status}`);
    const reassignLead = await call("POST", `/organizations/${org}/establishments/${estId}/administrators`, adminToken, { membershipId: lead.membership });
    const roleChange = await call("PATCH", `/organizations/${org}/workers/${lead.workerMembership}`, adminToken, { internalRole: "HHA" });
    leadToken = await login(lead.email);
    const afterRoleChange = await call("GET", `/organizations/${org}/establishments/${estId}/workspace`, leadToken);
    check("B-008: changing her caregiver role from supervisor also takes the home away (403)",
      reassignLead.status === 201 && roleChange.status === 200 && afterRoleChange.status === 403,
      `reassign=${reassignLead.status} change=${roleChange.status} after=${afterRoleChange.status}`);

    // --- A-006: future accepted shift of a caregiver who is deactivated -----------------------------
    const shift = (await one<{ id: string }>(
      `INSERT INTO shifts (organization_id, care_recipient_id, scheduled_start, scheduled_end, status)
       VALUES ($1, $2, now() + interval '6 hours', now() + interval '10 hours', 'confirmed') RETURNING id`, [org, residentId])).id;
    const assignment = (await one<{ id: string }>(
      `INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, care_recipient_id, response_status, responded_at)
       VALUES ($1, $2, $3, $4, 'accepted', now()) RETURNING id`, [org, shift, carer.workerMembership, residentId])).id;
    const carerToken = await login(carer.email);
    // O-1 (auditor B): every coverage surface must agree with the operations center.
    const coverageSurfaces = async () => {
      const summary = await call("GET", `/organizations/${org}/shifts/coverage`, adminToken);
      const list = await call("GET", `/organizations/${org}/shifts?assignmentStatus=uncovered`, adminToken);
      const briefing = await call("POST", `/organizations/${org}/coverage/agent/briefing`, adminToken, {});
      const listed = (Array.isArray(list.body) ? list.body : list.body.shifts ?? []).some((x: Json) => x.id === shift);
      const priority = (briefing.body.priorities ?? []).find((p: Json) => p.shiftId === shift);
      // PR B (#370): the paginated list applies the same rule, in its filtered and unfiltered queries.
      const paged = await call("GET", `/organizations/${org}/shifts?assignmentStatus=uncovered&limit=200`, adminToken);
      const pagedAll = await call("GET", `/organizations/${org}/shifts?limit=200`, adminToken);
      const pagedListed = (paged.body.shifts ?? []).some((x: Json) => x.id === shift);
      const pagedCount = (pagedAll.body.shifts ?? []).find((x: Json) => x.id === shift)?.assignment_count;
      return { summary: summary.body, listed, priority, pagedListed, pagedCount, pagedStatuses: `${paged.status}/${pagedAll.status}`,
        statuses: `${summary.status}/${list.status}/${briefing.status}` };
    };
    const surfacesBefore = await coverageSurfaces();
    const coveredBefore = await call("GET", `/organizations/${org}/operations/center`, adminToken);
    const uncoveredBefore = (coveredBefore.body.alerts ?? []).some((a: Json) => a.relatedEntityId === shift && a.category === "uncovered_shift");
    const deactivate = await call("PATCH", `/organizations/${org}/workers/${carer.workerMembership}`, adminToken, { status: "inactive" });
    const center = await call("GET", `/organizations/${org}/operations/center`, adminToken);
    const surfacesAfter = await coverageSurfaces();
    const alert = (center.body.alerts ?? []).find((a: Json) => a.relatedEntityId === shift && a.category === "uncovered_shift");
    const row = await one<{ response_status: string; shift_status: string }>(
      `SELECT a.response_status, s.status AS shift_status FROM assignments a JOIN shifts s ON s.id = a.shift_id WHERE a.id = $1`, [assignment]);
    const notices = Number((await one<{ n: string }>(
      `SELECT count(*)::text AS n FROM notifications WHERE organization_id = $1 AND related_entity_id = $2 AND notification_type = 'SHIFT_COVERAGE_LOST'`, [org, shift])).n);
    check("A-006: before, the shift counts as covered", coveredBefore.status === 200 && !uncoveredBefore, `${coveredBefore.status} uncovered=${uncoveredBefore}`);
    check("A-006: deactivating the caregiver leaves her future shift uncovered at once, critical (<24 h)",
      deactivate.status === 200 && alert?.severity === "critical", `deactivate=${deactivate.status} alert=${alert?.severity ?? "none"}`);
    check("A-006 (O-1): shift list, coverage summary and coverage agent briefing also count it as uncovered",
      surfacesBefore.statuses === "200/200/201" && surfacesAfter.statuses === "200/200/201"
        && !surfacesBefore.listed && surfacesAfter.listed
        && !surfacesBefore.priority && typeof surfacesAfter.priority?.recommendedAction === "string"
        && /reasignar/i.test(surfacesAfter.priority.recommendedAction)
        && surfacesAfter.summary.uncovered === surfacesBefore.summary.uncovered + 1
        && surfacesAfter.summary.covered === surfacesBefore.summary.covered - 1,
      `${surfacesBefore.statuses}->${surfacesAfter.statuses} listed=${surfacesBefore.listed}->${surfacesAfter.listed} briefing=${!!surfacesBefore.priority}->${surfacesAfter.priority?.recommendedAction ?? "none"} summary=${JSON.stringify(surfacesBefore.summary)}->${JSON.stringify(surfacesAfter.summary)}`);
    check("A-006 (PR B #370): the paginated shift list agrees too (uncovered filter lists it; assignment_count 1 -> 0)",
      surfacesBefore.pagedStatuses === "200/200" && surfacesAfter.pagedStatuses === "200/200"
        && !surfacesBefore.pagedListed && surfacesAfter.pagedListed
        && Number(surfacesBefore.pagedCount) === 1 && Number(surfacesAfter.pagedCount) === 0,
      `${surfacesBefore.pagedStatuses}->${surfacesAfter.pagedStatuses} listed=${surfacesBefore.pagedListed}->${surfacesAfter.pagedListed} count=${surfacesBefore.pagedCount}->${surfacesAfter.pagedCount}`);
    check("A-006: her history is kept (assignment still accepted, shift unchanged)",
      row?.response_status === "accepted" && row?.shift_status === "confirmed", `${row?.response_status}/${row?.shift_status}`);
    check("A-006: managers get an in-app notice and it is audited",
      notices >= 2 && (await audit("SHIFT_COVERAGE_LOST", shift)) === 1,
      `notices=${notices} audit=${await audit("SHIFT_COVERAGE_LOST", shift)}`);

    // --- A-003: the former caregiver is no longer an active member ----------------------------------
    const me = await call("GET", "/me", carerToken);
    const listed = (me.body.organizations ?? []).find((o: Json) => o.id === org);
    const shiftsOld = await call("GET", `/organizations/${org}/me/shifts`, carerToken);
    check("A-003: her agency membership is revoked in the database", (await membershipStatus(carer.membership)) === "revoked", await membershipStatus(carer.membership));
    check("A-003: /me no longer shows the agency as active, and agency routes refuse her",
      !listed && shiftsOld.status === 403, `listed=${JSON.stringify(listed ?? null)} shifts=${shiftsOld.status}`);
    const reactivate = await call("PATCH", `/organizations/${org}/workers/${carer.workerMembership}`, adminToken, { status: "active" });
    check("A-003: reactivating the caregiver makes the membership active again",
      reactivate.status === 200 && (await membershipStatus(carer.membership)) === "active", `${reactivate.status} ${await membershipStatus(carer.membership)}`);

    // --- R-B008-3: an administrator removes a person from the agency ------------------------------
    const staffToken = await login(staff.email);
    const deactivatePath = `/organizations/${org}/team/members/${staff.membership}/deactivate`;
    await call("POST", `/organizations/${org}/team/roles`, adminToken, { membershipId: sup.membership, role: "SUPERVISOR", enabled: true });
    const bySupervisor = await call("POST", deactivatePath, supToken, { reason: "Intento sin permiso" });
    const self = await call("POST", `/organizations/${org}/team/members/${admin.membership}/deactivate`, adminToken, { reason: "Prueba" });
    const missingReason = await call("POST", deactivatePath, adminToken, {});
    const removed = await call("POST", deactivatePath, adminToken, { reason: "Deja la agencia (prueba ficticia)" });
    const staffAfter = await call("GET", `/organizations/${org}/operations/center`, staffToken);
    const owmStatus = (await one<{ status: string }>(`SELECT status FROM organization_worker_memberships WHERE id = $1`, [staff.workerMembership])).status;
    const roleCount = Number((await one<{ n: string }>(`SELECT count(*)::text AS n FROM user_roles WHERE organization_membership_id = $1`, [staff.membership])).n);
    check("R-B008-3: only an administrator, never herself, and with a reason",
      bySupervisor.status === 403 && self.status === 409 && missingReason.status === 400,
      `supervisor=${bySupervisor.status} self=${self.status}:${self.body.error} noReason=${missingReason.status}`);
    check("R-B008-3: removing a person ends roles, caregiver membership and agency membership",
      removed.status === 200 && roleCount === 0 && owmStatus === "inactive" && (await membershipStatus(staff.membership)) === "revoked",
      `${removed.status} roles=${roleCount} owm=${owmStatus} om=${await membershipStatus(staff.membership)}`);
    check("R-B008-3: her live session is closed (401) and the removal is audited",
      staffAfter.status === 401 && (await audit("MEMBER_DEACTIVATED", staff.membership)) === 1,
      `session=${staffAfter.status} audit=${await audit("MEMBER_DEACTIVATED", staff.membership)}`);
  } finally {
    server.close();
    await db.end();
  }

  console.table(results);
  const failed = results.filter((r) => !r.pass);
  console.log(`${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
