/**
 * Auditoría A · correcciones propuestas al PR #357 (3B-P). Pruebas de las correcciones M1, M2, M3, M4, L1, L2, L7, L11 y, tras la revisión de B, B-R1, B-R1b y C-B5.
 * Base de datos desechable y datos ficticios (.invalid); nada sale de la máquina.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superusuario>@<local>/<base nueva> npx tsx scripts/verifyPr357Corrections.ts
 *
 * Salida: nombre de cada comprobación y PASS/FAIL. Nunca contraseñas, tokens ni direcciones.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import pg from "pg";

const adminUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!adminUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(adminUrl)) throw new Error("Hosted database refused");
process.env.MFA_ENFORCEMENT = "off";
process.env.MFA_EMAIL_TRANSPORT = "resend";
process.env.RESEND_API_KEY = `test-${randomBytes(8).toString("hex")}`;
process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString("base64");
delete process.env.AUTH_PERSISTENT_LIMITS; // the default must be "off"
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://api.resend.com/")) return new Response(JSON.stringify({ id: randomUUID() }), { status: 200 });
  return realFetch(input, init);
}) as typeof fetch;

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
  const rt = new pg.Client({ connectionString: u.toString() });
  await rt.connect();
  const asRuntime = async (userId: string | null, statement: string, params: unknown[] = []) => {
    await rt.query("BEGIN");
    try {
      if (userId) await rt.query(`SELECT set_config('app.current_user_id', $1, true)`, [userId]);
      const r = await rt.query(statement, params);
      await rt.query("COMMIT");
      return { ok: true as const, rows: r.rows, code: "", message: "" };
    } catch (e) {
      await rt.query("ROLLBACK");
      return { ok: false as const, rows: [] as any[], code: (e as { code?: string }).code ?? "", message: String((e as Error).message) }; // eslint-disable-line @typescript-eslint/no-explicit-any
    }
  };

  const tag = randomUUID().slice(0, 8);
  const orgId = (await q<{ id: string }>(`INSERT INTO organizations (name, organization_type, status) VALUES ($1, 'HOME_CARE_AGENCY', 'active') RETURNING id`, [`C357 ${tag}`])).rows[0].id;
  const { hashPassword } = await import("../src/security/password.js");
  const password = `Lab-${randomBytes(12).toString("hex")}`;
  const hash = await hashPassword(password);
  const person = async (key: string) => {
    const email = `c357-${key}-${tag}@example.invalid`;
    return { email, userId: (await q<{ id: string }>(`INSERT INTO users (email, password_hash, status) VALUES ($1, $2, 'active') RETURNING id`, [email, hash])).rows[0].id };
  };
  const makeAdmin = async (userId: string) => {
    const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id, organization_id, status) VALUES ($1, $2, 'active') RETURNING id`, [userId, orgId])).rows[0].id;
    await q(`INSERT INTO user_roles (organization_membership_id, organization_id, role_id) SELECT $1, $2, id FROM roles WHERE code = 'ORGANIZATION_ADMIN'`, [m, orgId]);
  };
  const register = (userId: string) => asRuntime(userId, `SELECT * FROM app_webauthn_register($1, $2, $3, 0, '{}', NULL, false, false, 'Lab')`,
    [userId, randomBytes(24).toString("base64url"), randomBytes(65)]);
  const keys = async (userId: string) => (await q<{ id: string; status: string; anchored: boolean; revoked_reason: string | null }>(
    `SELECT id, status, anchored, revoked_reason FROM webauthn_credentials WHERE user_id = $1 ORDER BY created_at, id`, [userId])).rows;
  const policy = async (userId: string) => (await asRuntime(userId, `SELECT * FROM app_mfa_session_policy($1)`, [userId])).rows[0];

  // ------------------------------------------------------------------ M1: a key registered before promotion
  const m1 = await person("m1");
  const r1 = await register(m1.userId);
  const before = await keys(m1.userId);
  await makeAdmin(m1.userId);
  const after = await keys(m1.userId);
  const pol1 = await policy(m1.userId);
  const r1b = await register(m1.userId);
  check("C-M1a a key registered while not privileged is active and NOT anchored",
    r1.ok && before.length === 1 && before[0].status === "active" && before[0].anchored === false, `${r1.ok ? before.map((k) => k.status + "/" + k.anchored) : r1.message}`);
  check("C-M1b promotion to agency admin revokes the unanchored key (reason privilege_unanchored) and logs it once",
    after[0]?.status === "revoked" && after[0]?.revoked_reason === "privilege_unanchored"
      && (await q<{ n: number }>(`SELECT count(*)::int AS n FROM mfa_security_events WHERE user_id = $1 AND kind = 'UNANCHORED_KEYS_REVOKED'`, [m1.userId])).rows[0].n === 1,
    after.map((k) => `${k.status}/${k.revoked_reason}`).join(","));
  check("C-M1c after promotion the policy reports privileged without an active key, and the next key waits for approval",
    pol1?.privileged === true && pol1?.has_active_key === false && r1b.ok && r1b.rows[0]?.status === "pending_approval", `${JSON.stringify(pol1)} next=${r1b.ok ? r1b.rows[0]?.status : r1b.message}`);

  // Defence in depth: an unanchored active key slipped in by other means does not count for a privileged account.
  await q(`INSERT INTO webauthn_credentials (user_id, credential_id, public_key, backup_eligible, backup_state, device_label, status, approval_required)
           VALUES ($1, $2, $3, false, false, 'Lab', 'active', false)`, [m1.userId, randomBytes(24).toString("base64url"), randomBytes(65)]);
  const pol1b = await policy(m1.userId);
  check("C-M1d an active but unanchored key never counts as the second factor of a privileged account", pol1b?.has_active_key === false, JSON.stringify(pol1b));

  // ------------------------------------------------------------------ M2 + approval anchoring
  const ap1 = await person("ap1");
  const ap2 = await person("ap2");
  await q(`INSERT INTO mfa_approvers (user_id) VALUES ($1), ($2)`, [ap1.userId, ap2.userId]);
  const polAp = await policy(ap1.userId);
  const ra1 = await register(ap1.userId);
  check("C-M2a an approver with no admin role is privileged for the second factor; its first key waits (bootstrap or approval)",
    polAp?.privileged === true && ra1.ok && ra1.rows[0]?.status === "pending_approval", `${JSON.stringify(polAp)} first=${ra1.ok ? ra1.rows[0]?.status : ra1.message}`);
  // Approver 2 gets an approved key the way the bootstrap would leave it (superuser, test only), then approves m1's pending key.
  await q(`INSERT INTO webauthn_credentials (user_id, credential_id, public_key, backup_eligible, backup_state, device_label, status, approval_required, approved_by_user_id, approved_at, approval_method, anchored)
           VALUES ($1, $2, $3, false, false, 'Lab', 'active', true, $4, now(), 'bootstrap', true)`, [ap2.userId, randomBytes(24).toString("base64url"), randomBytes(65), ap1.userId]);
  const pending = (await keys(m1.userId)).find((k) => k.status === "pending_approval")!;
  const dec = await asRuntime(ap2.userId, `SELECT app_webauthn_decide($1, $2, true, 'video') AS s`, [ap2.userId, pending.id]);
  const approved = (await keys(m1.userId)).find((k) => k.id === pending.id);
  const r1c = await register(m1.userId);
  const second = (await keys(m1.userId)).find((k) => k.id === r1c.rows[0]?.id);
  const pol1c = await policy(m1.userId);
  check("C-M1e an approved first key is anchored; a key added after it is active and anchored; the account then has its second factor",
    dec.ok && approved?.status === "active" && approved.anchored && second?.status === "active" && second.anchored && pol1c?.has_active_key === true,
    `decide=${dec.ok ? dec.rows[0].s : dec.message} approved=${approved?.status}/${approved?.anchored} second=${second?.status}/${second?.anchored}`);
  // An approver whose only active key is unanchored cannot approve.
  const ap3 = await person("ap3");
  await q(`INSERT INTO mfa_approvers (user_id) VALUES ($1)`, [ap3.userId]);
  await q(`INSERT INTO webauthn_credentials (user_id, credential_id, public_key, backup_eligible, backup_state, device_label, status, approval_required)
           VALUES ($1, $2, $3, false, false, 'Lab', 'active', false)`, [ap3.userId, randomBytes(24).toString("base64url"), randomBytes(65)]);
  const m2t = await person("m2t");
  await makeAdmin(m2t.userId);
  const pend2 = await register(m2t.userId);
  const dec3 = await asRuntime(ap3.userId, `SELECT app_webauthn_decide($1, $2, true, 'video') AS s`, [ap3.userId, pend2.rows[0]?.id]);
  check("C-M2b an approver whose only active key is unanchored cannot approve someone else's first key", !dec3.ok && /MFA_APPROVER_WITHOUT_KEY/.test(dec3.message), dec3.message);
  // Promotion keeps anchored keys.
  await q(`INSERT INTO platform_admins (user_id) VALUES ($1)`, [m1.userId]);
  const keptAnchored = (await keys(m1.userId)).filter((k) => k.status === "active" && k.anchored).length;
  check("C-M1f a later promotion (platform admin) keeps the anchored keys", keptAnchored === 2, `anchoredActive=${keptAnchored}`);

  // ------------------------------------------------------------------ B-R1 / B-R1b (auditoría B): sessions and codes at promotion
  const { normalizeRecoveryCode } = await import("../src/modules/auth/mfa.service.js");
  const { createHash } = await import("node:crypto");
  const rcHash = (c: string) => createHash("sha256").update(`etnara-mfa-recovery:${normalizeRecoveryCode(c)}`).digest("hex");
  const verifiedSession = async (userId: string) => (await q<{ id: string }>(
    `INSERT INTO sessions (user_id, token_hash, expires_at, mfa_verified_at) VALUES ($1, $2, now() + interval '1 day', now()) RETURNING id`,
    [userId, randomBytes(32).toString("hex")])).rows[0].id;
  const sessionState = async (id: string) => (await q<{ open: boolean; verified: boolean }>(
    `SELECT revoked_at IS NULL AS open, mfa_verified_at IS NOT NULL AS verified FROM sessions WHERE id = $1`, [id])).rows[0];
  const codesOf = async (userId: string) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM mfa_recovery_codes WHERE user_id = $1`, [userId])).rows[0].n;
  const withRole = async (userId: string, code: string, opts: { revoked?: boolean } = {}) => {
    const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id, organization_id, status, revoked_at) VALUES ($1, $2, 'active', $3) RETURNING id`,
      [userId, orgId, opts.revoked ? new Date() : null])).rows[0].id;
    const ur = (await q<{ id: string }>(`INSERT INTO user_roles (organization_membership_id, organization_id, role_id) SELECT $1, $2, id FROM roles WHERE code = $3 RETURNING id`, [m, orgId, code])).rows[0].id;
    return { membershipId: m, userRoleId: ur };
  };

  // B-R1: an account in the pilot (not privileged) registers a key, signs in with it (verified session) and gets
  // recovery codes; then it is promoted.
  const br1 = await person("br1");
  const rr1 = await withRole(br1.userId, "WORKER");
  const kr1 = await register(br1.userId);
  const s1 = await verifiedSession(br1.userId);
  const code1 = `${randomBytes(5).toString("hex")}-${randomBytes(5).toString("hex")}`;
  await q(`INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES ($1, $2)`, [br1.userId, rcHash(code1)]);
  await q(`INSERT INTO user_roles (organization_membership_id, organization_id, role_id) SELECT $1, $2, id FROM roles WHERE code = 'ORGANIZATION_ADMIN'`, [rr1.membershipId, orgId]);
  const st1 = await sessionState(s1);
  const k1 = (await keys(br1.userId))[0];
  check("C-BR1a promotion: the unanchored key is revoked, the session it verified stays open but is no longer verified (step-up required with MFA on)",
    kr1.ok && k1?.status === "revoked" && st1.open && !st1.verified, `key=${k1?.status}/${k1?.revoked_reason} session open=${st1.open} verified=${st1.verified}`);
  const left1 = await codesOf(br1.userId);
  check("C-BR1b promotion: the recovery codes issued with that key are deleted (no other factor on the account)", left1 === 0, `codes=${left1}`);

  // The step-up itself: a privileged account without an anchored key or TOTP cannot lift the session with a recovery code.
  const { stepUpVerify } = await import("../src/modules/auth/passkey.service.js");
  await q(`INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [br1.userId, rcHash(code1)]); // slipped in by other means
  const su1 = await stepUpVerify(br1.userId, s1, { recoveryCode: code1 }).then(() => "verified", (e) => (e as Error).name);
  const st1b = await sessionState(s1);
  const nonPriv = await person("np");
  const sNp = await verifiedSession(nonPriv.userId);
  await q(`UPDATE sessions SET mfa_verified_at = NULL WHERE id = $1`, [sNp]);
  const codeNp = `${randomBytes(5).toString("hex")}-${randomBytes(5).toString("hex")}`;
  await q(`INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES ($1, $2)`, [nonPriv.userId, rcHash(codeNp)]);
  const suNp = await stepUpVerify(nonPriv.userId, sNp, { recoveryCode: codeNp }).then(() => "verified", (e) => (e as Error).name);
  check("C-BR1c a privileged account without an anchored key or TOTP cannot step up with a recovery code; a non-privileged one still can",
    su1 !== "verified" && !st1b.verified && suNp === "verified", `privileged=${su1} verified=${st1b.verified} | non-privileged=${suNp}`);

  // B-R1b: promotions that the first version of the trigger missed.
  const br2 = await person("br2");
  const r2 = await withRole(br2.userId, "WORKER");
  await register(br2.userId);
  const s2 = await verifiedSession(br2.userId);
  await q(`UPDATE user_roles SET role_id = (SELECT id FROM roles WHERE code = 'ORGANIZATION_ADMIN') WHERE id = $1`, [r2.userRoleId]);
  const k2 = (await keys(br2.userId))[0];
  const st2 = await sessionState(s2);
  check("C-BR1d promotion by changing the role of an existing row (UPDATE user_roles.role_id) also revokes the key and un-verifies the session",
    k2?.status === "revoked" && k2?.revoked_reason === "privilege_unanchored" && !st2.verified, `key=${k2?.status}/${k2?.revoked_reason} verified=${st2.verified}`);
  const br3 = await person("br3");
  const r3 = await withRole(br3.userId, "ORGANIZATION_ADMIN", { revoked: true });
  const pol3 = await policy(br3.userId);
  await register(br3.userId);
  const s3 = await verifiedSession(br3.userId);
  await q(`UPDATE organization_memberships SET revoked_at = NULL WHERE id = $1`, [r3.membershipId]);
  const k3 = (await keys(br3.userId))[0];
  const st3 = await sessionState(s3);
  check("C-BR1e reactivating an admin membership by clearing only revoked_at also revokes the key and un-verifies the session",
    pol3?.privileged === false && k3?.status === "revoked" && !st3.verified, `before privileged=${pol3?.privileged} key=${k3?.status}/${k3?.revoked_reason} verified=${st3.verified}`);
  const s4 = await verifiedSession(m1.userId);
  await q(`INSERT INTO user_roles (organization_membership_id, organization_id, role_id)
           SELECT om.id, om.organization_id, r.id FROM organization_memberships om, roles r WHERE om.user_id = $1 AND r.code = 'SUPERVISOR' LIMIT 1`, [m1.userId]);
  const st4 = await sessionState(s4);
  check("C-BR1f an account whose keys are all anchored keeps its verified sessions when it gets another role", st4.open && st4.verified, `open=${st4.open} verified=${st4.verified}`);

  // V-1 (verificación B v2, T2): the key is revoked by its owner BEFORE the promotion, so the promotion revokes nothing.
  const v1 = await person("v1");
  const rv1 = await withRole(v1.userId, "WORKER");
  const kv1 = await register(v1.userId);
  const sv1 = await verifiedSession(v1.userId);
  const codeV1 = `${randomBytes(5).toString("hex")}-${randomBytes(5).toString("hex")}`;
  await q(`INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES ($1, $2)`, [v1.userId, rcHash(codeV1)]);
  const selfRevoke = await asRuntime(v1.userId, `SELECT app_webauthn_revoke($1, $2)`, [v1.userId, kv1.rows[0]?.id]);
  await q(`INSERT INTO user_roles (organization_membership_id, organization_id, role_id) SELECT $1, $2, id FROM roles WHERE code = 'ORGANIZATION_ADMIN'`, [rv1.membershipId, orgId]);
  const stv1 = await sessionState(sv1);
  const kv1after = (await keys(v1.userId))[0];
  const codesV1 = await codesOf(v1.userId);
  check("C-BR1g key revoked by its owner before the promotion: the session it verified is no longer verified and its codes are gone",
    selfRevoke.ok && kv1after?.status === "revoked" && kv1after?.revoked_reason !== "privilege_unanchored" && stv1.open && !stv1.verified && codesV1 === 0,
    `revoke=${selfRevoke.ok ? "ok" : selfRevoke.message} key=${kv1after?.status}/${kv1after?.revoked_reason} session open=${stv1.open} verified=${stv1.verified} codes=${codesV1}`);

  // C-B5: a password reset revokes the recognized devices of the account.
  const { confirmPasswordReset } = await import("../src/modules/auth/auth.service.js");
  const { hashToken } = await import("../src/security/sessionToken.js");
  const b5 = await person("b5");
  await q(`INSERT INTO trusted_devices (user_id, token_hash) VALUES ($1, $2), ($1, $3)`, [b5.userId, randomBytes(32).toString("hex"), randomBytes(32).toString("hex")]);
  const rawReset = randomBytes(32).toString("base64url");
  await q(`INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '30 minutes')`, [b5.userId, hashToken(rawReset)]);
  const reset = await confirmPasswordReset(rawReset, `Lab-${randomBytes(12).toString("hex")}`).then(() => "ok", (e) => (e as Error).name);
  const live = (await q<{ n: number }>(`SELECT count(*)::int AS n FROM trusted_devices WHERE user_id = $1 AND revoked_at IS NULL`, [b5.userId])).rows[0].n;
  check("C-B5 confirming a password reset revokes every recognized device of the account (they stop skipping the per-account limit)", reset === "ok" && live === 0, `reset=${reset} live devices=${live}`);

  // ------------------------------------------------------------------ L1: demo flag
  const ins = await asRuntime(m1.userId, `INSERT INTO organizations (name, organization_type, status, is_demo) VALUES ('x', 'HOME_CARE_AGENCY', 'active', true)`);
  const demoOrg = (await q<{ id: string }>(`INSERT INTO organizations (name, organization_type, status, is_demo) VALUES ($1, 'HOME_CARE_AGENCY', 'active', true) RETURNING id`, [`C357 demo ${tag}`])).rows[0].id;
  // A member of the demo organization, in its tenant context. Without 223 the UPDATE reaches the row and the trigger
  // refuses it; once 223 (DUET-B-001/B-002, #379) is in, only the platform writes organizations, RLS stops it first and
  // it changes 0 rows. Either way the flag must stay true. The trigger itself is proved from the platform context,
  // which RLS does let through (C-L1c control, C-L1d trigger). Hardening approved in #380 (e100c25 + c992474).
  const dm = await person("dm");
  await q(`INSERT INTO organization_memberships (user_id, organization_id, status) VALUES ($1, $2, 'active')`, [dm.userId, demoOrg]);
  await rt.query("BEGIN");
  let updMsg = "";
  try {
    await rt.query(`SELECT set_config('app.current_user_id', $1, true), set_config('app.current_org_id', $2, true)`, [dm.userId, demoOrg]);
    await rt.query(`SELECT set_config('app.mfa_org_set_real', $1, true)`, [demoOrg]);
    const r = await rt.query(`UPDATE organizations SET is_demo = false WHERE id = $1`, [demoOrg]);
    updMsg = `updated rows=${r.rowCount}`;
  } catch (e) { updMsg = String((e as Error).message); }
  await rt.query("ROLLBACK");
  const stillDemo = (await q<{ d: boolean }>(`SELECT is_demo AS d FROM organizations WHERE id = $1`, [demoOrg])).rows[0].d;
  check("C-L1a app_runtime cannot INSERT an organization already marked demo", !ins.ok && /ORG_DEMO_FLAG_FUNCTION_ONLY/.test(ins.message), ins.ok ? "inserted" : ins.message);
  check("C-L1b app_runtime cannot lower the demo flag with a direct UPDATE even after setting the function's session variable",
    (/ORG_DEMO_FLAG_FUNCTION_ONLY|permission denied/.test(updMsg) || updMsg === "updated rows=0") && stillDemo, `${updMsg} demo=${stillDemo}`);
  // C-L1c, precise: (1) prove that in this platform context RLS DOES let an UPDATE reach the row (a harmless
  // UPDATE changes exactly 1 row), so (2) the refusal to lower the flag can only come from the trigger, identified by its
  // own message (ORG_DEMO_FLAG_FUNCTION_ONLY; a generic "permission denied" from a grant would not count), even with the
  // function's session variable set, and (3) the flag is still true afterwards.
  let reach = "";
  let platMsg = "";
  const plat = await person("plat");
  await q(`INSERT INTO platform_admins (user_id) VALUES ($1)`, [plat.userId]);
  await rt.query("BEGIN");
  try {
    await rt.query(`SELECT set_config('app.current_user_id', $1, true), set_config('app.current_org_id', $2, true), set_config('app.is_superadmin', 'true', true)`, [plat.userId, demoOrg]);
    await rt.query(`SELECT set_config('app.mfa_org_set_real', $1, true)`, [demoOrg]);
    await rt.query("SAVEPOINT reach");
    try { reach = `rows=${(await rt.query(`UPDATE organizations SET name = name WHERE id = $1`, [demoOrg])).rowCount}`; }
    catch (e) { reach = String((e as Error).message); }
    await rt.query("ROLLBACK TO SAVEPOINT reach");
    try {
      const r = await rt.query(`UPDATE organizations SET is_demo = false WHERE id = $1`, [demoOrg]);
      platMsg = `updated rows=${r.rowCount}`;
    } catch (e) { platMsg = String((e as Error).message); }
  } finally { await rt.query("ROLLBACK"); }
  const stillDemo2 = (await q<{ d: boolean }>(`SELECT is_demo AS d FROM organizations WHERE id = $1`, [demoOrg])).rows[0].d;
  check("C-L1c in the platform context RLS lets an UPDATE reach the demo organization (control: exactly 1 row)", reach === "rows=1", reach);
  check("C-L1d there, lowering the demo flag is refused by the trigger itself (ORG_DEMO_FLAG_FUNCTION_ONLY), even with the function's session variable set, and the flag stays true",
    reach === "rows=1" && /ORG_DEMO_FLAG_FUNCTION_ONLY/.test(platMsg) && stillDemo2, `${platMsg} demo=${stillDemo2}`);

  // ------------------------------------------------------------------ L2, L7, L11, M4
  const tr1 = await q(`TRUNCATE mfa_security_events`).then(() => "truncated", (e) => String(e.message));
  const tr2 = await q(`TRUNCATE mfa_bootstrap`).then(() => "truncated", (e) => String(e.message));
  check("C-L2 TRUNCATE of the append-only event log and of the bootstrap record is refused (even for the owner)", /APPEND_ONLY/.test(tr1) && /APPEND_ONLY/.test(tr2), `${tr1} | ${tr2}`);
  const cl0 = await asRuntime(null, `SELECT app_auth_failure_cleanup(0)`);
  check("C-L7 cleanup with a cap of 0 is refused (it would empty every counter)", !cl0.ok && /CAP_TOO_LOW/.test(cl0.message), cl0.ok ? "ran" : cl0.message);
  const idx = (await q(`SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'sessions_open_by_user_idx'`)).rowCount;
  check("C-L11 open sessions are indexed by account", idx === 1);
  const mig = readFileSync(new URL("../migrations/217_mfa_passkeys.sql", import.meta.url), "utf8");
  check("C-M4 migration 217 sets a transaction-local lock_timeout before its first ALTER", /SET LOCAL lock_timeout = '5s';[\s\S]*ALTER TABLE public\.organizations/.test(mig)
    && mig.indexOf("SET LOCAL lock_timeout") < mig.indexOf("ALTER TABLE"));
  // M4 behaviour: while another session holds a lock on organizations, the 217 header gives up in about 5 s.
  const holder = new pg.Client({ connectionString: adminUrl }); await holder.connect();
  await holder.query("BEGIN"); await holder.query("LOCK TABLE organizations IN ACCESS SHARE MODE");
  const waiter = new pg.Client({ connectionString: adminUrl }); await waiter.connect();
  const t0 = Date.now();
  await waiter.query("BEGIN");
  const lk = await waiter.query(`SET LOCAL lock_timeout = '5s'; ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS c357_probe boolean`).then(() => "altered", (e) => String(e.code));
  const waited = (Date.now() - t0) / 1000;
  await waiter.query("ROLLBACK"); await holder.query("ROLLBACK"); await waiter.end(); await holder.end();
  check("C-M4b with a lock held elsewhere the migration header fails with lock_not_available after ~5 s instead of queuing logins", lk === "55P03" && waited >= 4.5 && waited < 8, `${lk} ${waited.toFixed(1)}s`);

  // ------------------------------------------------------------------ M3: persistent limits off by default; forged header does not skip the bucket
  const { env } = await import("../src/config/env.js");
  const { loginDelaySeconds, recordLoginFailure } = await import("../src/modules/auth/persistentLimits.js");
  const { createApp } = await import("../src/app.js");
  const { pool } = await import("../src/config/db.js");
  await q(`DELETE FROM auth_failure_counters`);
  for (let i = 0; i < 350; i++) await recordLoginFailure(`ghost-${i}@example.invalid`);
  const rows = (await q<{ n: number }>(`SELECT count(*)::int AS n FROM auth_failure_counters`)).rows[0].n;
  const wait = await loginDelaySeconds("someone@example.invalid", false);
  check("C-M3a AUTH_PERSISTENT_LIMITS defaults to off: 350 failures write no counter and nobody is asked to wait", env.AUTH_PERSISTENT_LIMITS === "off" && rows === 0 && wait === 0, `flag=${env.AUTH_PERSISTENT_LIMITS} rows=${rows} wait=${wait}`);

  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const victim = await person("victim");
  let ipn = 0;
  const statuses: number[] = [];
  for (let i = 0; i < 12; i++) {
    ipn++;
    const res = await realFetch(`${base}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": `10.77.${ipn >> 8}.${ipn & 255}`, "X-ETNARA-Device": randomBytes(32).toString("base64url") },
      body: JSON.stringify({ email: victim.email, password: "wrong-password-123" }) });
    statuses.push(res.status); await res.text();
  }
  check("C-M3b a forged X-ETNARA-Device header no longer skips the in-memory per-account limit (10 → 429 from the 11th attempt)",
    statuses.slice(0, 10).every((s) => s === 401) && statuses.slice(10).every((s) => s === 429), statuses.join(","));
  const ok = await realFetch(`${base}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": "10.78.0.1" }, body: JSON.stringify({ email: m2t.email, password }) });
  const okBody = await ok.json() as Record<string, unknown>;
  check("C-M3c an ordinary login with no device header still works and returns a device token", ok.status === 200 && typeof okBody.deviceToken === "string", `${ok.status}`);
  server.close();
  await pool.end().catch(() => undefined);
  await rt.end(); await db.end();
}

main().then(() => {
  console.log("| Check | Result | Detail |\n|---|---|---|");
  for (const r of results) console.log(`| ${r.check} | ${r.pass ? "PASS" : "FAIL"} | ${r.detail.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, "<addr>")} |`);
  const passed = results.filter((r) => r.pass).length;
  console.log(`\nCorrecciones PR #357 (auditoría A): ${passed}/${results.length} PASS`);
  process.exit(passed === results.length ? 0 : 1);
}).catch((e) => { console.error("verifyPr357Corrections crashed:", (e as Error).message); process.exit(1); });
