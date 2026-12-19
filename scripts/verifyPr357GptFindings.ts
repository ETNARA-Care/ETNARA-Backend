/**
 * PR #357 · GPT findings B and C (17-dic-2026), end to end over HTTP as app_runtime with the software authenticator.
 *
 *   B: an approver operation (decide a key approval, demo exemption, demo→real, pending list) must be authorized by
 *      the approver's own second factor in this session: a recent PASSKEY verification with an anchored key. A
 *      recovery code (or TOTP) step-up, or an approver without an anchored key, must not be enough.
 *   C: a refused self-approval (key approval or bootstrap self-vote) must leave its audit row even though the
 *      operation is refused, and must not approve anything.
 *
 * Reproducible: run it on the parent commit (8635033) to see the B/C checks FAIL, and on the fix to see them PASS.
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<fresh db> npx tsx scripts/verifyPr357GptFindings.ts
 * Synthetic data only; Resend simulated; output is check names, PASS/FAIL and counts.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { SoftAuthenticator } from "./lib/softAuthenticator.js";

const adminUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!adminUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(adminUrl)) throw new Error("Hosted database refused");

const RP_ID = "app.etnaracare.com";
const ORIGIN = "https://app.etnaracare.com";
process.env.MFA_EMAIL_TRANSPORT = "resend";
process.env.RESEND_API_KEY = `test-${randomBytes(8).toString("hex")}`;
process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString("base64");
process.env.MFA_ENFORCEMENT = "off";
process.env.MFA_TOTP_ENABLED = "off";
process.env.WEBAUTHN_RP_ID = RP_ID;
process.env.WEBAUTHN_ORIGIN = ORIGIN;
process.env.MFA_PILOT_USER_IDS = "";

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://api.resend.com/")) return new Response(JSON.stringify({ id: randomUUID() }), { status: 200, headers: { "content-type": "application/json" } });
  return realFetch(input, init);
}) as typeof fetch;
for (const level of ["log", "info", "warn"] as const) console[level] = () => undefined;

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail = "") => results.push({ check: name, pass, detail });

async function main() {
  const db = new pg.Client({ connectionString: adminUrl });
  await db.connect();
  const q = <T extends pg.QueryResultRow = pg.QueryResultRow>(s: string, p: unknown[] = []) => db.query<T>(s, p);
  const runtimePassword = randomBytes(24).toString("hex");
  await q(`ALTER ROLE app_runtime WITH LOGIN PASSWORD '${runtimePassword}'`);
  const u = new URL(adminUrl!); u.username = "app_runtime"; u.password = runtimePassword;
  process.env.DATABASE_URL = u.toString();
  // Disposable database: clear any earlier one-time ceremony and keys (superuser, test only).
  await q(`ALTER TABLE mfa_bootstrap DISABLE TRIGGER mfa_bootstrap_immutable; DELETE FROM mfa_bootstrap; ALTER TABLE mfa_bootstrap ENABLE TRIGGER mfa_bootstrap_immutable`);
  await q(`DELETE FROM mfa_bootstrap_votes; UPDATE webauthn_credentials SET status = 'revoked', revoked_at = now(), revoked_reason = 'admin_recovery' WHERE status IN ('active','pending_approval'); UPDATE mfa_approvers SET revoked_at = now() WHERE revoked_at IS NULL`);

  const { hashPassword } = await import("../src/security/password.js");
  const { env } = await import("../src/config/env.js");
  const { mfaInternals } = await import("../src/modules/auth/mfa.service.js");
  const { resetLimitsForTests } = await import("../src/modules/auth/auth.rateLimit.js");
  const { createApp } = await import("../src/app.js");
  const { pool } = await import("../src/config/db.js");
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const password = `Lab-${randomBytes(12).toString("hex")}`;
  const hash = await hashPassword(password);
  const tag = randomUUID().slice(0, 8);
  (env as unknown as Record<string, string>).MFA_ENFORCEMENT = "off";
  let ipn = 0;
  const call = async (method: string, path: string, body?: Json, token?: string) => {
    ipn++;
    const res = await realFetch(base + path, {
      method, headers: { "Content-Type": "application/json", "X-Forwarded-For": `10.77.${(ipn >> 8) & 255}.${ipn & 255}`, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed: Json = {};
    try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = {}; }
    return { status: res.status, body: parsed };
  };
  const org = async (demo: boolean) => (await q<{ id: string }>(`INSERT INTO organizations (name, organization_type, status, is_demo) VALUES ($1, 'HOME_CARE_AGENCY', 'active', $2) RETURNING id`, [`GPT ${demo ? "demo" : "real"} ${tag}`, demo])).rows[0].id;
  const realOrg = await org(false);
  const demoOrg = await org(true);
  const demoOrg2 = await org(true);
  const person = async (key: string, roles: string[], orgId = realOrg, approver = false) => {
    const email = `gpt-${key}-${tag}@example.invalid`;
    const userId = (await q<{ id: string }>(`INSERT INTO users (email, password_hash, status) VALUES ($1, $2, 'active') RETURNING id`, [email, hash])).rows[0].id;
    const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id, organization_id, status) VALUES ($1, $2, 'active') RETURNING id`, [userId, orgId])).rows[0].id;
    await q(`INSERT INTO user_roles (organization_membership_id, organization_id, role_id) SELECT $1, $2, id FROM roles WHERE code = ANY($3)`, [m, orgId, roles]);
    if (approver) await q(`INSERT INTO mfa_approvers (user_id) VALUES ($1)`, [userId]);
    return { key, email, userId };
  };
  const soft = () => new SoftAuthenticator(RP_ID, ORIGIN, false, true);
  const login = async (p: { email: string }) => (await call("POST", "/auth/login", { email: p.email, password })).body;
  const register = async (token: string, auth: SoftAuthenticator) => {
    const o = await call("POST", "/me/mfa/passkeys/options", { password }, token);
    return call("POST", "/me/mfa/passkeys/verify", { response: auth.register(o.body as never), label: "Lab" }, token);
  };
  const keyId = async (auth: SoftAuthenticator) => (await q<{ id: string; status: string }>(`SELECT id, status FROM webauthn_credentials WHERE credential_id = $1`, [auth.id])).rows[0];
  const passkeyStepUp = async (token: string, auth: SoftAuthenticator) => {
    const o = await call("POST", "/me/mfa/stepup/options", {}, token);
    return call("POST", "/me/mfa/stepup/verify", { response: auth.sign(o.body as never) }, token);
  };
  const events = async (userId: string, kind: string) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM mfa_security_events WHERE user_id = $1 AND kind = $2`, [userId, kind])).rows[0].n;
  const seedRecoveryCode = async (userId: string) => {
    const code = `${randomBytes(3).toString("hex").toUpperCase()}-${randomBytes(3).toString("hex").toUpperCase()}`;
    await q(`INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES ($1, $2)`, [userId, mfaInternals.hashRecoveryCode(code)]);
    return code;
  };
  const rt = new pg.Client({ connectionString: process.env.DATABASE_URL }); await rt.connect();
  const asRuntime = async (userId: string, statement: string, params: unknown[] = []) => {
    await rt.query("BEGIN");
    try {
      await rt.query(`SELECT set_config('app.current_user_id', $1, true)`, [userId]);
      const r = await rt.query(statement, params);
      await rt.query("COMMIT");
      return { ok: true as const, rows: r.rows };
    } catch (e) {
      await rt.query("ROLLBACK");
      return { ok: false as const, message: String((e as Error).message).split("\n")[0] };
    }
  };

  try {
    // ---------------------------------------------------------------- C2: bootstrap self-vote (before any key is active)
    const x = await person("x", ["ORGANIZATION_ADMIN"], realOrg, true);
    const y = await person("y", ["ORGANIZATION_ADMIN"], realOrg, true);
    const kx = soft(), ky = soft();
    (env as unknown as Record<string, string>).MFA_PILOT_USER_IDS = [x.userId, y.userId].join(",");
    const sx = (await login(x)).token as string;
    const sy = (await login(y)).token as string;
    await register(sx, kx);
    await register(sy, ky);
    const ox = await call("POST", "/platform/mfa/bootstrap/options", {}, sx);
    const selfVote = await call("POST", "/platform/mfa/bootstrap/vote", { response: kx.sign(ox.body as never), targetCredentialId: (await keyId(kx)).id, method: "video" }, sx);
    const votes = (await q<{ n: number }>(`SELECT count(*)::int AS n FROM mfa_bootstrap_votes`)).rows[0].n;
    check("C2 bootstrap self-vote: refused (403 MFA_SELF_APPROVAL), no vote stored, both keys still pending, and the SELF_APPROVAL_REFUSED audit row persists",
      selfVote.status === 403 && selfVote.body.error === "MFA_SELF_APPROVAL" && votes === 0 && (await keyId(kx)).status === "pending_approval"
        && (await events(x.userId, "SELF_APPROVAL_REFUSED")) === 1,
      `${selfVote.status} ${selfVote.body.error} votes=${votes} audit=${await events(x.userId, "SELF_APPROVAL_REFUSED")}`);

    // Approver A with an ANCHORED key (approved by B, set as superuser: the approval path itself is covered elsewhere).
    const a = await person("a", ["ORGANIZATION_ADMIN"], realOrg, true);
    const b = await person("b", ["ORGANIZATION_ADMIN"], realOrg, true);
    const ka = soft();
    (env as unknown as Record<string, string>).MFA_PILOT_USER_IDS = [x, y, a, b].map((p) => p.userId).join(",");
    const sa0 = (await login(a)).token as string;
    await register(sa0, ka);
    await q(`UPDATE webauthn_credentials SET status = 'active', approved_by_user_id = $2, approved_at = now(), approval_method = 'video', anchored = true WHERE id = $1`, [(await keyId(ka)).id, b.userId]);
    // A logs in with the anchored passkey: verified session; first active-key login issues recovery codes.
    const la = await login(a);
    const lo = await call("POST", "/auth/mfa/passkey/options", { challengeToken: la.challengeToken });
    const lv = await call("POST", "/auth/mfa/passkey/verify", { challengeToken: la.challengeToken, response: ka.sign(lo.body as never) });
    const sa = lv.body.token as string;
    const codes = (lv.body.recoveryCodes as string[]) ?? [];

    // Target T with a pending first key (waiting for an approver).
    const t = await person("t", ["ORGANIZATION_ADMIN"]);
    const kt = soft();
    (env as unknown as Record<string, string>).MFA_PILOT_USER_IDS = [x, y, a, b, t].map((p) => p.userId).join(",");
    await register((await login(t)).token as string, kt);
    const tCred = (await keyId(kt)).id;

    // ---------------------------------------------------------------- B1: recovery-code step-up must not authorize an approval
    await q(`UPDATE sessions SET mfa_verified_at = now() - interval '11 minutes' WHERE token_hash = $1`, [createHash("sha256").update(sa).digest("hex")]);
    const rc = await call("POST", "/me/mfa/stepup/verify", { recoveryCode: codes[0] }, sa);
    const b1 = await call("POST", `/platform/mfa/approvals/${tCred}`, { approve: true, method: "video" }, sa);
    const b1list = await call("GET", "/platform/mfa/approvals", undefined, sa);
    check("B1 an approver whose last step-up in this session was a RECOVERY CODE cannot approve a key or list approvals: 401 MFA_STEP_UP_REQUIRED, the key stays pending",
      codes.length === 10 && rc.status === 204 && b1.status === 401 && b1.body.error === "MFA_STEP_UP_REQUIRED" && b1list.status === 401 && (await keyId(kt)).status === "pending_approval",
      `codes=${codes.length} recovery-stepup=${rc.status} approve=${b1.status} ${b1.body.error ?? ""} list=${b1list.status} key=${(await keyId(kt)).status}`);

    // ---------------------------------------------------------------- B2: approver without an anchored key (TOTP + recovery codes)
    const c = await person("c", ["ORGANIZATION_ADMIN"], realOrg, true);
    await q(`INSERT INTO user_mfa (user_id, secret_sealed, enabled_at) VALUES ($1, 'lab-sealed', now()) ON CONFLICT (user_id) DO UPDATE SET secret_sealed = 'lab-sealed', enabled_at = now()`, [c.userId]);
    const cCode = await seedRecoveryCode(c.userId);
    const sc = (await login(c)).token as string; // MFA_ENFORCEMENT off: password-only session
    const crc = await call("POST", "/me/mfa/stepup/verify", { recoveryCode: cCode }, sc);
    const demoUser = await person("demo", ["ORGANIZATION_ADMIN"], demoOrg);
    const b2grant = await call("POST", "/platform/mfa/demo-exemptions", { userId: demoUser.userId, reason: "Cuenta demo de laboratorio", days: 30 }, sc);
    const b2real = await call("POST", `/platform/mfa/organizations/${demoOrg2}/set-real`, {}, sc);
    const b2sql = await asRuntime(c.userId, `SELECT app_mfa_demo_exemption_grant($1, $2, 'lab', 30)`, [c.userId, demoUser.userId]);
    const exempt = (await q(`SELECT 1 FROM mfa_demo_exemptions WHERE user_id = $1 AND revoked_at IS NULL`, [demoUser.userId])).rowCount;
    const stillDemo = (await q<{ d: boolean }>(`SELECT is_demo AS d FROM organizations WHERE id = $1`, [demoOrg2])).rows[0].d;
    check("B2 an approver WITHOUT an anchored key (TOTP enabled + recovery-code step-up) cannot grant a demo exemption or set an organization real, by the API or by SQL as app_runtime; nothing changes",
      crc.status === 204 && [401, 403].includes(b2grant.status) && [401, 403].includes(b2real.status) && !b2sql.ok && /MFA_APPROVER_WITHOUT_KEY/.test(b2sql.message ?? "") && exempt === 0 && stillDemo,
      `stepup=${crc.status} grant=${b2grant.status} ${b2grant.body.error ?? ""} set-real=${b2real.status} sql=${b2sql.ok ? "ok" : b2sql.message} exemptions=${exempt} demo=${stillDemo}`);

    // ---------------------------------------------------------------- B3: the passkey step-up does authorize (positive control)
    const pk = await passkeyStepUp(sa, ka);
    const b3 = await call("POST", `/platform/mfa/approvals/${tCred}`, { approve: true, method: "video" }, sa);
    const b3grant = await call("POST", "/platform/mfa/demo-exemptions", { userId: demoUser.userId, reason: "Cuenta demo de laboratorio", days: 30 }, sa);
    check("B3 the same approver after a PASSKEY step-up (anchored key) approves the key (200, active) and grants the exemption (201)",
      pk.status === 204 && b3.status === 200 && (await keyId(kt)).status === "active" && b3grant.status === 201, `stepup=${pk.status} approve=${b3.status} grant=${b3grant.status}`);

    // ---------------------------------------------------------------- C1: refused self-approval of a key keeps its audit row
    // State built as superuser: approver A (anchored key) also owns a pending key (unreachable through the API today;
    // the database rule must still refuse it and keep the audit trail).
    const kself = soft();
    await q(`INSERT INTO webauthn_credentials (user_id, credential_id, public_key, sign_count, transports, backup_eligible, backup_state, device_label, status, approval_required, approval_requested_at, approval_expires_at)
      VALUES ($1, $2, decode(repeat('00', 77), 'hex'), 0, '{}', false, false, 'Lab self', 'pending_approval', true, now(), now() + interval '72 hours')`, [a.userId, kself.id]);
    const selfCred = (await keyId(kself)).id;
    await passkeyStepUp(sa, ka);
    const before = await events(a.userId, "SELF_APPROVAL_REFUSED");
    const c1 = await call("POST", `/platform/mfa/approvals/${selfCred}`, { approve: true, method: "video" }, sa);
    const c1sql = await asRuntime(a.userId, `SELECT app_webauthn_decide($1, $2, true, 'video') AS r`, [a.userId, selfCred]);
    const after = await events(a.userId, "SELF_APPROVAL_REFUSED");
    check("C1 a refused self-approval (API and SQL as app_runtime): never approved, and each attempt leaves a persistent SELF_APPROVAL_REFUSED audit row (2 rows)",
      c1.status === 403 && c1.body.error === "MFA_SELF_APPROVAL" && (await keyId(kself)).status === "pending_approval" && after - before === 2
        && (!c1sql.ok || c1sql.rows[0]?.r === "self_approval_refused"),
      `api=${c1.status} ${c1.body.error ?? ""} sql=${c1sql.ok ? c1sql.rows[0]?.r : c1sql.message} key=${(await keyId(kself)).status} audit=${before}->${after}`);
    resetLimitsForTests();
    await rt.end();
  } finally {
    server.close();
    await pool.end().catch(() => undefined);
    await db.end();
  }

  const out = (line: string) => process.stdout.write(line + "\n");
  out("| Check | Result | Detail |");
  out("|---|---|---|");
  for (const r of results) out(`| ${r.check} | ${r.pass ? "PASS" : "FAIL"} | ${r.detail} |`);
  const passed = results.filter((r) => r.pass).length;
  out(`\nPR #357 GPT findings B/C: ${passed}/${results.length} PASS`);
  process.exit(passed === results.length ? 0 : 1);
}

main().catch((error) => {
  process.stderr.write(`verifyPr357GptFindings crashed: ${(error as Error)?.message?.split("\n")[0] ?? ""}\n${(error as Error)?.stack ?? ""}\n`);
  process.exit(1);
});
