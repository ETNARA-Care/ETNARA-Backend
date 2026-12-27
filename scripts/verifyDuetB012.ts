/**
 * DUET-B-012 verification: reads of clinical information and sensitive changes leave a trace in audit_log.
 *
 * Real Express app against a disposable database; seeds its own fictitious agency with a home (establishment), two
 * residents, an administrator and a supervisor. Repeats the ficha's battery (15, 16, 17):
 *   - reading a resident's record (agency route and establishment route) and the resident list are audited;
 *   - changing allergies (both write routes) is audited with the previous and the new value; archiving too;
 *   - listing and downloading resident documents is audited; uploading and archiving one too (never title, notes or
 *     file name);
 *   - assigning establishment administrators and changing the SUPERVISOR role three times are audited (210);
 *   - those clinical rows are readable only by an agency administrator: not by a supervisor, not by a platform
 *     administrator (checked as app_runtime with RLS).
 * Object storage is configured with fictitious values: a download only signs a URL locally (no network).
 * Run before 224 (#346) to see the failure, after it to see the fix. Prints no names or clinical values.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { Client } from "pg";

for (const name of ["DATABASE_URL", "MIGRATIONS_DATABASE_URL"] as const) {
  if (!process.env[name]) throw new Error(`${name} is required.`);
}
if (process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires ETNARA_DISPOSABLE_DB=true");
Object.assign(process.env, {
  STORAGE_ENDPOINT: "http://127.0.0.1:9", STORAGE_REGION: "us-east-1", STORAGE_BUCKET: "b012-ficticio",
  STORAGE_ACCESS_KEY_ID: "test", STORAGE_SECRET_ACCESS_KEY: "test", STORAGE_FORCE_PATH_STYLE: "true",
});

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
  const one = async <T = any>(q: string, p: unknown[] = []) => (await db.query(q, p)).rows[0] as T;
  async function login(email: string, org: string) {
    const r = await call("POST", "/auth/login", null, { email, password });
    if (r.status !== 200) throw new Error(`login failed: ${r.status}`);
    await call("POST", "/me/active-organization", r.body.token, { organizationId: org });
    return r.body.token as string;
  }
  const rows = async (action: string, entityId: string | null, since: Date) =>
    (await db.query(
      `SELECT actor_user_id, previous_value, new_value FROM audit_log
        WHERE action = $1 AND ($2::uuid IS NULL OR entity_id = $2) AND occurred_at >= $3 ORDER BY occurred_at`,
      [action, entityId, since])).rows;

  const tag = randomUUID().slice(0, 8);
  const org = (await one<{ id: string }>(
    `INSERT INTO organizations (name, organization_type, status) VALUES ($1, 'HOME_CARE_AGENCY', 'active') RETURNING id`,
    [`Agencia ficticia B-012 ${tag}`])).id;
  async function person(label: string, roles: string[]) {
    const email = `${label}.${tag}@lab.invalid`;
    const user = (await one<{ id: string }>(`INSERT INTO users (email, password_hash, status) VALUES ($1, $2, 'active') RETURNING id`, [email, passwordHash])).id;
    const membership = (await one<{ id: string }>(`INSERT INTO organization_memberships (user_id, organization_id, status) VALUES ($1, $2, 'active') RETURNING id`, [user, org])).id;
    for (const code of roles) {
      await db.query(`INSERT INTO user_roles (organization_membership_id, organization_id, role_id) SELECT $1, $2, id FROM roles WHERE code = $3`, [membership, org, code]);
    }
    return { email, user, membership };
  }
  const admin = await person("admin", ["ORGANIZATION_ADMIN"]);
  const supervisor = await person("supervisor", ["SUPERVISOR"]);
  const second = await person("segunda", ["SUPERVISOR"]);
  const home = (await one<{ id: string }>(`INSERT INTO locations (organization_id, name, address) VALUES ($1, 'Hogar ficticio', 'Calle Ficticia 1') RETURNING id`, [org])).id;
  const resident = async (first: string) => (await one<{ id: string }>(
    `INSERT INTO care_recipients (organization_id, first_name, last_name, location_id, allergies) VALUES ($1, $2, 'Ficticia', $3, ARRAY['polen']) RETURNING id`,
    [org, first, home])).id;
  const r1 = await resident("Carmen");
  const r2 = await resident("Rosa");
  const platformUser = (await one<{ id: string }>(`INSERT INTO users (email, password_hash, status) VALUES ($1, $2, 'active') RETURNING id`, [`plataforma.${tag}@lab.invalid`, passwordHash])).id;
  await db.query(`INSERT INTO platform_admins (user_id) VALUES ($1)`, [platformUser]);
  const t0 = (await one<{ now: Date }>(`SELECT clock_timestamp() AS now`)).now;

  try {
    const adminToken = await login(admin.email, org);
    const supToken = await login(supervisor.email, org);

    // 15/16: two establishment administrators; SUPERVISOR role changed three times (210 audits them).
    const a1 = await call("POST", `/organizations/${org}/establishments/${home}/administrators`, adminToken, { membershipId: supervisor.membership });
    const a2 = await call("POST", `/organizations/${org}/establishments/${home}/administrators`, adminToken, { membershipId: second.membership });
    for (const enabled of [false, true, false]) {
      await call("POST", `/organizations/${org}/team/roles`, adminToken, { membershipId: second.membership, role: "SUPERVISOR", enabled });
    }
    const granted = await rows("ESTABLISHMENT_ADMIN_GRANTED", null, t0);
    const roleRows = [...await rows("STAFF_ROLE_GRANTED", second.membership, t0), ...await rows("STAFF_ROLE_REMOVED", second.membership, t0)];
    check("B-012 (210): asignar administradores de establecimiento queda auditado con actor",
      a1.status === 201 && a2.status === 201 && granted.length >= 2 && granted.every((g) => g.actor_user_id === admin.user), `${a1.status},${a2.status} rows=${granted.length}`);
    check("B-012 (210): cada cambio del rol SUPERVISOR queda auditado (3 cambios → 3 filas)", roleRows.length === 3, `rows=${roleRows.length}`);

    // 17: reads of the record (agency route and establishment route) and of the list.
    const read1 = await call("GET", `/organizations/${org}/care-recipients/${r1}`, adminToken);
    const read2 = await call("GET", `/organizations/${org}/establishments/${home}/residents/${r1}`, supToken);
    const list = await call("GET", `/organizations/${org}/care-recipients`, adminToken);
    const viewed = await rows("CARE_RECIPIENT_RECORD_VIEWED", r1, t0);
    const listed = await rows("CARE_RECIPIENT_LIST_VIEWED", null, t0);
    check("B-012: leer la ficha queda auditado por cada ruta, con actor y sin datos clínicos",
      read1.status === 200 && read2.status === 200 && viewed.length === 2
        && viewed.some((v) => v.actor_user_id === admin.user) && viewed.some((v) => v.actor_user_id === supervisor.user)
        && viewed.every((v) => v.new_value === null),
      `${read1.status},${read2.status} rows=${viewed.length}`);
    check("B-012: leer la lista de residentes queda auditado (solo el número)",
      list.status === 200 && listed.length === 1 && listed[0].actor_user_id === admin.user && listed[0].new_value?.count === (list.body.careRecipients ?? list.body.recipients ?? list.body.items ?? []).length,
      `${list.status} rows=${listed.length} count=${listed[0]?.new_value?.count}`);

    // Allergy changes through both write routes: previous and new value.
    const p1 = await call("PATCH", `/organizations/${org}/care-recipients/${r1}`, adminToken, { allergies: ["polen", "penicilina"] });
    const p2 = await call("PATCH", `/organizations/${org}/establishments/${home}/residents/${r2}`, supToken, { allergies: ["mariscos"] });
    const ch1 = await rows("CARE_RECIPIENT_CLINICAL_UPDATED", r1, t0);
    const ch2 = await rows("CARE_RECIPIENT_CLINICAL_UPDATED", r2, t0);
    check("B-012: cambiar alergias queda auditado con valor anterior y nuevo (ruta de la agencia)",
      p1.status === 200 && ch1.length === 1 && ch1[0].actor_user_id === admin.user
        && JSON.stringify(ch1[0].previous_value?.allergies) === JSON.stringify(["polen"])
        && JSON.stringify(ch1[0].new_value?.allergies) === JSON.stringify(["polen", "penicilina"]),
      `${p1.status} rows=${ch1.length}`);
    check("B-012: cambiar alergias queda auditado también por la ruta del hogar",
      p2.status === 200 && ch2.length >= 1 && ch2.some((c) => c.actor_user_id === supervisor.user && JSON.stringify(c.new_value?.allergies) === JSON.stringify(["mariscos"])),
      `${p2.status} rows=${ch2.length}`);

    // Resident documents: upload (row as the upload route writes it), list, download, archive.
    const doc = (await one<{ id: string }>(
      `INSERT INTO resident_documents (organization_id, establishment_id, care_recipient_id, document_type, title, file_name, content_type, size_bytes, storage_key, notes, uploaded_by_user_id)
       VALUES ($1, $2, $3, 'medical', 'Título clínico ficticio', 'informe-ficticio.pdf', 'application/pdf', 10, $4, 'Nota clínica ficticia', $5) RETURNING id`,
      [org, home, r1, `resident-documents/${org}/${home}/${r1}/${randomUUID()}/informe.pdf`, admin.user])).id;
    const docList = await call("GET", `/organizations/${org}/establishments/${home}/residents/${r1}/documents`, adminToken);
    const docDownload = await call("GET", `/organizations/${org}/establishments/${home}/residents/${r1}/documents/${doc}/download`, adminToken);
    const docArchive = await call("DELETE", `/organizations/${org}/establishments/${home}/residents/${r1}/documents/${doc}`, adminToken);
    const docRows = {
      uploaded: await rows("RESIDENT_DOCUMENT_UPLOADED", doc, t0),
      listed: await rows("RESIDENT_DOCUMENTS_LISTED", r1, t0),
      downloaded: await rows("RESIDENT_DOCUMENT_DOWNLOADED", doc, t0),
      archived: await rows("RESIDENT_DOCUMENT_ARCHIVED", doc, t0),
    };
    const docText = JSON.stringify(docRows);
    check("B-012: listar, descargar, subir y archivar documentos del residente queda auditado",
      docList.status === 200 && docDownload.status === 200 && [200, 204].includes(docArchive.status)
        && docRows.uploaded.length === 1 && docRows.listed.length === 1 && docRows.downloaded.length === 1 && docRows.archived.length === 1
        && docRows.downloaded[0].actor_user_id === admin.user && docRows.archived[0].actor_user_id === admin.user,
      `${docList.status},${docDownload.status},${docArchive.status} up=${docRows.uploaded.length} list=${docRows.listed.length} down=${docRows.downloaded.length} arch=${docRows.archived.length}`);
    check("B-012: la auditoría de documentos no guarda título, notas ni nombre de archivo",
      !docText.includes("ficticio") && !docText.includes("Nota") && !docText.includes(".pdf"), "");

    // Archive a resident.
    const arch = await call("PATCH", `/organizations/${org}/care-recipients/${r2}`, adminToken, { status: "archived" });
    const archRows = await rows("CARE_RECIPIENT_ARCHIVED", r2, t0);
    check("B-012: archivar un residente queda auditado", arch.status === 200 && archRows.length === 1 && archRows[0].actor_user_id === admin.user, `${arch.status} rows=${archRows.length}`);

    // Who can read these rows (as app_runtime, RLS on): administrator yes; supervisor and platform administrator no.
    async function visibleClinicalRows(userId: string, superadmin: boolean) {
      await db.query("BEGIN");
      try {
        await db.query("SET LOCAL ROLE app_runtime");
        await db.query(`SELECT set_config('app.current_user_id', $1, true), set_config('app.current_org_id', $2, true), set_config('app.is_superadmin', $3, true)`,
          [userId, org, superadmin ? "true" : "false"]);
        const r = await db.query(`SELECT count(*)::int AS n FROM audit_log WHERE organization_id = $1 AND action IN ('CARE_RECIPIENT_CLINICAL_UPDATED','CARE_RECIPIENT_RECORD_VIEWED','RESIDENT_DOCUMENT_DOWNLOADED')`, [org]);
        return r.rows[0].n as number;
      } finally {
        await db.query("ROLLBACK");
      }
    }
    const asAdmin = await visibleClinicalRows(admin.user, false);
    const asSupervisor = await visibleClinicalRows(supervisor.user, false);
    const asPlatform = await visibleClinicalRows(platformUser, true);
    check("B-012: esas filas solo las lee una administradora de la agencia (no supervisión ni plataforma)",
      asAdmin > 0 && asSupervisor === 0 && asPlatform === 0, `admin=${asAdmin} supervisor=${asSupervisor} plataforma=${asPlatform}`);
    // The rollback must refuse with clinical records present and leave their RLS restrictions intact.
    // No audit rows are deleted, including in the disposable test.
    const rollback = readFileSync(new URL("../ops/224_access_invitation_and_clinical_audit.rollback.sql", import.meta.url), "utf8");
    let refused = false;
    try {
      await db.query(rollback);
    } catch (error) {
      refused = (error as { code?: string; message?: string }).code === "55000"
        && (error as { message?: string }).message === "MIGRATION_224_ROLLBACK_REFUSED_CLINICAL_AUDIT_EXISTS";
    } finally {
      await db.query("ROLLBACK");
    }
    const adminAfter = await visibleClinicalRows(admin.user, false);
    const supervisorAfter = await visibleClinicalRows(supervisor.user, false);
    const platformAfter = await visibleClinicalRows(platformUser, true);
    check("B-012: rollback con registros clínicos se rechaza sin perder datos ni protección RLS",
      refused && adminAfter === asAdmin && supervisorAfter === 0 && platformAfter === 0,
      `refused=${refused} admin=${adminAfter} supervisor=${supervisorAfter} plataforma=${platformAfter}`);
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
  console.error(error instanceof Error ? error.message : "error");
  process.exit(1);
});
