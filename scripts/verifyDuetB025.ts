/**
 * DUET-B-025 verification: a manager can no longer activate a family or caregiver account with somebody else's email.
 *
 * Real Express app against a disposable database; seeds its own fictitious agency. The email provider is replaced by
 * an in-memory capture (nothing is sent; only @lab.invalid addresses). Repeats the ficha's tests 18/18b:
 *   - the create and renew responses carry no token (nor any 64-hex string); the list carries no token either and
 *     shows who created each access;
 *   - the token reaches only the invited address; with it the owner activates; without it nobody can;
 *   - audit_log records creation, renewal, revocation, activation and deactivation, with the actor and without the
 *     address or the token hash;
 *   - a failing or slow provider never undoes the invitation and never returns the token (bounded time).
 * Run before 224 (main/#346) to see the failure, after it to see the fix. Prints no token or password.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Client } from "pg";

for (const name of ["DATABASE_URL", "MIGRATIONS_DATABASE_URL"] as const) {
  if (!process.env[name]) throw new Error(`${name} is required.`);
}
if (process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires ETNARA_DISPOSABLE_DB=true");

// In-memory email provider. Mode "ok" answers like Resend; "down" answers 500; "hang" never answers (until aborted).
const mails: Array<{ to: string; subject: string; html: string; idempotencyKey: string | null }> = [];
let providerMode: "ok" | "down" | "hang" | "ambiguous" | "rejected" = "ok";
const attempts: Array<{ key: string | null; body: string }> = [];
const accepted = new Map<string, string>();
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://api.resend.com/")) {
    const key = new Headers(init?.headers).get("Idempotency-Key");
    attempts.push({ key, body: String(init?.body ?? "") });
    if (providerMode === "down") return new Response("{}", { status: 500 });
    if (providerMode === "rejected") return new Response("{}", { status: 400 });
    if (providerMode === "hang") {
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason ?? new Error("aborted")));
      });
    }
    const b = JSON.parse(String(init?.body ?? "{}"));
    const headers = new Headers(init?.headers);
    if (providerMode === "ambiguous" && key && accepted.has(key)) {
      return new Response(JSON.stringify({ id: accepted.get(key) }), { status: 200 });
    }
    mails.push({ to: Array.isArray(b.to) ? b.to[0] : b.to, subject: String(b.subject ?? ""), html: String(b.html ?? ""), idempotencyKey: headers.get("Idempotency-Key") });
    const id = randomUUID();
    if (providerMode === "ambiguous" && key) {
      accepted.set(key, id);
      return new Response("{}", { status: 500 }); // accepted, but the response was ambiguous
    }
    return new Response(JSON.stringify({ id }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (!/^https?:\/\/127\.0\.0\.1:/.test(url)) throw new Error("Network blocked in this verification");
  return realFetch(input as never, init);
}) as typeof fetch;
process.env.RESEND_API_KEY = "test-only-not-a-key";
process.env.EMAIL_SENDER_ADDRESS ??= "pruebas@lab.invalid";
process.env.ACTIVATION_BASE_URL ??= "https://portal.lab.invalid";

type Json = Record<string, any>;
const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail = "") => results.push({ check: name, pass, detail });
const HEX64 = /[a-f0-9]{64}/i;

async function main() {
  const { createApp } = await import("../src/app.js");
  const { hashPassword } = await import("../src/security/password.js");
  const emailModule: Json = await import("../src/modules/email/email.service.js");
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
    return { status: res.status, body: parsed, text };
  }
  const password = `Lab-${randomBytes(12).toString("hex")}-Aa1!`;
  const passwordHash = await hashPassword(password);
  async function login(email: string) {
    const r = await call("POST", "/auth/login", null, { email, password });
    if (r.status !== 200) throw new Error(`login failed: ${r.status}`);
    return r.body.token as string;
  }
  const one = async <T = any>(q: string, p: unknown[] = []) => (await db.query(q, p)).rows[0] as T;
  const tokenMailedTo = (email: string) => {
    const m = [...mails].reverse().find((x) => x.to === email.toLowerCase());
    return /token=([a-f0-9]{64})/i.exec(m?.html ?? "")?.[1] ?? null;
  };
  const auditRows = async (action: string, invitationId: string) =>
    (await db.query(`SELECT actor_user_id, new_value, previous_value FROM audit_log WHERE action = $1 AND entity_id = $2`, [action, invitationId])).rows;

  const tag = randomUUID().slice(0, 8);
  const org = (await one<{ id: string }>(
    `INSERT INTO organizations (name, organization_type, status) VALUES ($1, 'HOME_CARE_AGENCY', 'active') RETURNING id`,
    [`Agencia ficticia B-025 ${tag}`])).id;
  async function manager(label: string, role: string) {
    const email = `${label}.${tag}@lab.invalid`;
    const user = (await one<{ id: string }>(`INSERT INTO users (email, password_hash, status) VALUES ($1, $2, 'active') RETURNING id`, [email, passwordHash])).id;
    const membership = (await one<{ id: string }>(`INSERT INTO organization_memberships (user_id, organization_id, status) VALUES ($1, $2, 'active') RETURNING id`, [user, org])).id;
    await db.query(`INSERT INTO user_roles (organization_membership_id, organization_id, role_id) SELECT $1, $2, id FROM roles WHERE code = $3`, [membership, org, role]);
    return { email, user, membership };
  }
  const admin = await manager("admin", "ORGANIZATION_ADMIN");
  const supervisor = await manager("supervisor", "SUPERVISOR");
  const recipient = (await one<{ id: string }>(
    `INSERT INTO care_recipients (organization_id, first_name, last_name) VALUES ($1, 'Carmen', 'Ficticia') RETURNING id`, [org])).id;

  try {
    const adminToken = await login(admin.email);
    await call("POST", "/me/active-organization", adminToken, { organizationId: org });
    const supToken = await login(supervisor.email);
    await call("POST", "/me/active-organization", supToken, { organizationId: org });

    // 18: the supervisor invites a "family member" with somebody else's address.
    const famEmail = `familia.${tag}@lab.invalid`;
    const created = await call("POST", `/organizations/${org}/access-invitations`, supToken,
      { type: "family", email: famEmail, careRecipientId: recipient, relationshipType: "hija" });
    const invitationId = created.body.invitation?.id as string;
    check("B-025 18: crear responde 201 sin el token (ni ninguna cadena de 64 hex)",
      created.status === 201 && !("token" in created.body) && !HEX64.test(created.text) && created.body.delivery === "sent",
      `status=${created.status} token=${"token" in created.body} hex=${HEX64.test(created.text)} delivery=${created.body.delivery}`);
    const mailed = tokenMailedTo(famEmail);
    check("B-025 18: el token solo viaja al correo invitado (un correo, con clave de idempotencia)",
      !!mailed && mails.filter((m) => m.to === famEmail).length === 1 && !!mails.at(-1)?.idempotencyKey && mails.every((m) => m.to.endsWith("@lab.invalid")),
      `mails=${mails.length}`);

    const list = await call("GET", `/organizations/${org}/access-invitations?careRecipientId=${recipient}`, adminToken);
    const row = (list.body.invitations ?? []).find((r: Json) => r.id === invitationId);
    check("B-025: la lista no lleva el token y muestra quién creó el acceso",
      list.status === 200 && !!row && !HEX64.test(list.text) && row.invited_by_email === supervisor.email,
      `status=${list.status} hex=${HEX64.test(list.text)} invitedBy=${row?.invited_by_email === supervisor.email}`);

    // Without the email, the manager cannot activate: guessing fails and no API gives the token.
    const guess = await call("POST", "/access-invitations/activate", null, { token: randomBytes(32).toString("hex"), password });
    check("B-025: sin el correo no se puede activar (token adivinado → 404)", guess.status === 404, `${guess.status}`);

    // Renewal: new token only by email; the old one stops working; nothing in the response.
    const renewed = await call("POST", `/organizations/${org}/access-invitations/${invitationId}/renew`, supToken);
    const renewedToken = tokenMailedTo(famEmail);
    const oldTokenNow = await call("POST", "/access-invitations/inspect", null, { token: mailed });
    check("B-025: renovar no devuelve el token; el nuevo llega por correo y el anterior deja de valer",
      renewed.status === 200 && !("token" in renewed.body) && !HEX64.test(renewed.text) && !!renewedToken && renewedToken !== mailed && oldTokenNow.status === 404,
      `status=${renewed.status} hex=${HEX64.test(renewed.text)} old=${oldTokenNow.status}`);

    // The owner of the mailbox activates.
    const activated = await call("POST", "/access-invitations/activate", null, { token: renewedToken, password });
    const famUser = (await one<{ id: string }>(`SELECT id FROM users WHERE lower(email) = lower($1)`, [famEmail]))?.id;
    check("B-025: la persona dueña del correo activa la cuenta con el enlace recibido", activated.status === 200 && !!famUser, `${activated.status}`);

    const createdAudit = await auditRows("ACCESS_INVITATION_CREATED", invitationId);
    const renewedAudit = await auditRows("ACCESS_INVITATION_RENEWED", invitationId);
    const acceptedAudit = await auditRows("ACCESS_INVITATION_ACCEPTED", invitationId);
    const auditText = JSON.stringify([...createdAudit, ...renewedAudit, ...acceptedAudit]);
    check("B-025: audit_log registra creación, renovación y activación con su actor",
      createdAudit.length === 1 && createdAudit[0].actor_user_id === supervisor.user
        && renewedAudit.length === 1 && renewedAudit[0].actor_user_id === supervisor.user
        && acceptedAudit.length === 1 && acceptedAudit[0].actor_user_id === famUser
        && createdAudit[0].new_value?.invited_by_user_id === supervisor.user && createdAudit[0].new_value?.care_recipient_id === recipient,
      `created=${createdAudit.length} renewed=${renewedAudit.length} accepted=${acceptedAudit.length}`);
    check("B-025: la auditoría no guarda la dirección ni el hash del token", !auditText.includes(famEmail) && !HEX64.test(auditText), "");

    // Deactivating the access is audited.
    const deactivated = await call("POST", `/organizations/${org}/access-invitations/${invitationId}/deactivate`, adminToken);
    const deactAudit = await auditRows("ACCESS_INVITATION_ACCESS_DEACTIVATED", invitationId);
    check("B-025: desactivar el acceso queda auditado con su actor",
      deactivated.status === 200 && deactAudit.length === 1 && deactAudit[0].actor_user_id === admin.user, `${deactivated.status} audit=${deactAudit.length}`);

    // Revocation of a pending invitation is audited.
    const otherEmail = `otra.${tag}@lab.invalid`;
    const other = await call("POST", `/organizations/${org}/access-invitations`, adminToken,
      { type: "family", email: otherEmail, careRecipientId: recipient, relationshipType: "sobrino" });
    const revoked = await call("POST", `/organizations/${org}/access-invitations/${other.body.invitation?.id}/revoke`, adminToken);
    const revAudit = await auditRows("ACCESS_INVITATION_REVOKED", other.body.invitation?.id);
    const revokedToken = tokenMailedTo(otherEmail);
    const afterRevoke = await call("POST", "/access-invitations/activate", null, { token: revokedToken, password });
    check("B-025: revocar queda auditado y el enlace enviado deja de valer",
      revoked.status === 200 && revAudit.length === 1 && revAudit[0].actor_user_id === admin.user && afterRevoke.status === 404,
      `${revoked.status} audit=${revAudit.length} activate=${afterRevoke.status}`);

    // Provider failure: the invitation exists, the response says the email failed, never the token.
    providerMode = "down";
    const failedEmail = `fallo.${tag}@lab.invalid`;
    const failed = await call("POST", `/organizations/${org}/access-invitations`, adminToken,
      { type: "family", email: failedEmail, careRecipientId: recipient, relationshipType: "hijo" });
    const failedRow = await one<{ status: string }>(`SELECT status FROM access_invitations WHERE id = $1`, [failed.body.invitation?.id]);
    check("B-025: si el correo falla, la invitación queda pendiente, la respuesta lo dice y no lleva el token",
      failed.status === 201 && failed.body.delivery === "failed" && !HEX64.test(failed.text) && failedRow?.status === "pending",
      `${failed.status} delivery=${failed.body.delivery} row=${failedRow?.status}`);

    // Provider that never answers: bounded time, no transaction held (the invitation is already committed).
    providerMode = "hang";
    const t0 = Date.now();
    // (Before 224 there is no such sender: the check fails, which is the "before" result.)
    const slow = typeof emailModule.sendAccessInvitationEmail === "function"
      ? await emailModule.sendAccessInvitationEmail({ recipientEmail: failedEmail, organizationName: "Agencia", invitationType: "family", activationToken: "f".repeat(64) }, emailModule.loadEmailConfig(), 300)
      : { status: "missing", error: "NO_SENDER" };
    const elapsed = Date.now() - t0;
    check("B-025: un proveedor que no responde se corta a tiempo (sin colgar la petición)",
      slow.status === "failed" && slow.outcome === "ambiguous" && elapsed < 2000, `${slow.outcome} ${elapsed}ms`);
    // An ambiguous response retries the same body/key, never a new token or a second delivered email.
    providerMode = "ambiguous";
    const retryFrom = attempts.length;
    const mailFrom = mails.length;
    const ambiguous = await emailModule.sendAccessInvitationEmail({
      recipientEmail: `ambigua.${tag}@lab.invalid`, organizationName: "Agencia", invitationType: "family",
      activationToken: "a".repeat(64),
    }, emailModule.loadEmailConfig(), 300);
    const retried = attempts.slice(retryFrom);
    check("B-025: respuesta ambigua reintenta una sola vez con la misma clave y cuerpo",
      ambiguous.status === "sent" && retried.length === 2 && !!retried[0]?.key
        && retried[0].key === retried[1].key && retried[0].body === retried[1].body
        && mails.length === mailFrom + 1);
    providerMode = "rejected";
    const rejectFrom = attempts.length;
    const rejected = await emailModule.sendAccessInvitationEmail({
      recipientEmail: `rechazo.${tag}@lab.invalid`, organizationName: "Agencia", invitationType: "worker",
      activationToken: "b".repeat(64),
    }, emailModule.loadEmailConfig(), 300);
    check("B-025: rechazo definitivo no se reintenta",
      rejected.status === "failed" && rejected.outcome === "rejected" && attempts.length === rejectFrom + 1);
    providerMode = "ok";

    // 18b (caregiver variant): same rules for a caregiver access.
    const w = await one<{ id: string }>(`INSERT INTO workers (display_name) VALUES ('Persona ficticia') RETURNING id`);
    const owm = (await one<{ id: string }>(
      `INSERT INTO organization_worker_memberships (worker_id, organization_id, status, internal_role, hired_at) VALUES ($1, $2, 'active', 'CNA', now()) RETURNING id`,
      [w.id, org])).id;
    const cgEmail = `cuidadora.${tag}@lab.invalid`;
    const cg = await call("POST", `/organizations/${org}/access-invitations`, supToken, { type: "worker", email: cgEmail, workerMembershipId: owm });
    check("B-025 18b: la invitación de cuidador tampoco devuelve el token y llega solo por correo",
      cg.status === 201 && !HEX64.test(cg.text) && !!tokenMailedTo(cgEmail) && (await auditRows("ACCESS_INVITATION_CREATED", cg.body.invitation?.id)).length === 1,
      `${cg.status}`);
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
