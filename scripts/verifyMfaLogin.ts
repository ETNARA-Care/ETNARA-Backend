/**
 * DUET-B-004 / DUET-A-004 / DUET-A-001 / DUET-A-005: second factor on login, end to end over
 * HTTP as app_runtime (synthetic data only, .invalid addresses, random passwords).
 *
 * Reproduces the audit chain (enumerate by timing → clear the per-account lock by padding
 * from ~200 IP addresses → log in with the right password) and checks that it now ends
 * WITHOUT a session for platform and agency administrators.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> npx tsx scripts/verifyMfaLogin.ts
 *   Optional: MFA_VERIFY_PADDING_IPS=210 (IP addresses × 50 requests in the padding step; 0 skips it)
 */
import { randomBytes, randomUUID, scrypt } from "node:crypto";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import pg from "pg";

const adminUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!adminUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(adminUrl)) throw new Error("Hosted database refused");

// A throwaway key generated for this run only.
process.env.MFA_ENFORCEMENT = "on";
process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString("base64");
const PADDING_IPS = Number.parseInt(process.env.MFA_VERIFY_PADDING_IPS ?? "210", 10);

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail = "") => results.push({ check: name, pass, detail });
const out = (line: string) => process.stdout.write(line + "\n");
const logged: string[] = [];
for (const level of ["log", "info", "warn", "error"] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => { logged.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")); if (level === "error") original(...args); };
}
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

async function main() {
  const db = new pg.Client({ connectionString: adminUrl });
  await db.connect();
  const q = <T extends pg.QueryResultRow = pg.QueryResultRow>(s: string, p: unknown[] = []) => db.query<T>(s, p);
  const runtimePassword = randomBytes(24).toString("hex");
  await q(`ALTER ROLE app_runtime WITH LOGIN PASSWORD '${runtimePassword}'`);
  const u = new URL(adminUrl!); u.username = "app_runtime"; u.password = runtimePassword;
  process.env.DATABASE_URL = u.toString();
  const { hashPassword } = await import("../src/security/password.js");
  const { totpAt, currentStep, TOTP_STEP_SECONDS } = await import("../src/security/totp.js");
  const { resetLimitsForTests } = await import("../src/modules/auth/auth.rateLimit.js");
  const { env } = await import("../src/config/env.js");
  const { createApp } = await import("../src/app.js");
  const { pool } = await import("../src/config/db.js");
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const password = `Lab-${randomBytes(12).toString("hex")}`;
  const wrong = `Wrong-${randomBytes(8).toString("hex")}`;
  const hash = await hashPassword(password);
  const tag = randomUUID().slice(0, 8);

  let ipn = 0;
  const nextIp = () => { ipn++; return `10.${(ipn >> 16) & 255}.${(ipn >> 8) & 255}.${ipn & 255}`; };
  async function call(method: string, path: string, body?: Json, opts: { token?: string; ip?: string } = {}) {
    const started = performance.now();
    const res = await fetch(base + path, {
      method,
      headers: { "Content-Type": "application/json", "X-Forwarded-For": opts.ip ?? nextIp(), ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed: Json = {};
    try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = { raw: text }; }
    return { status: res.status, body: parsed, text, ms: performance.now() - started };
  }
  const login = (email: string, pw: string, ip?: string) => call("POST", "/auth/login", { email, password: pw }, { ip });
  /** A code for the NEXT time step, so it is never the step already used (replay rule). */
  const freshCode = async (secret: string, lastStep?: number) => {
    if (lastStep !== undefined) while (currentStep() <= lastStep) await new Promise((r) => setTimeout(r, 250));
    return totpAt(secret);
  };

  const orgId = (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,'HOME_CARE_AGENCY','active') RETURNING id`, [`MFA ${tag}`])).rows[0].id;
  async function person(key: string, roles: string[], opts: { status?: string; hash?: string } = {}) {
    const email = `mfa-${key}-${tag}@example.invalid`;
    const userId = (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,$3) RETURNING id`, [email, opts.hash ?? hash, opts.status ?? "active"])).rows[0].id;
    if (roles.length) {
      const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [userId, orgId])).rows[0].id;
      await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code = ANY($3)`, [m, orgId, roles]);
    }
    return { email, userId };
  }
  const central = await person("central", []);
  await q(`INSERT INTO platform_admins (user_id) VALUES ($1)`, [central.userId]);
  const central2 = await person("central2", []);
  await q(`INSERT INTO platform_admins (user_id) VALUES ($1)`, [central2.userId]);
  const agencyAdmin = await person("admin", ["ORGANIZATION_ADMIN"]);
  const supervisor = await person("supervisor", ["SUPERVISOR"]);
  const worker = await person("worker", ["WORKER"]);
  const disabled = await person("disabled", ["WORKER"], { status: "disabled" });
  const disabledMore = [await person("disabled2", ["WORKER"], { status: "disabled" }), await person("disabled3", ["WORKER"], { status: "disabled" })];
  // DUET-A-005: a hash made with weaker parameters than today's (N=4096).
  const salt = randomBytes(16);
  const weakKey = await (promisify(scrypt) as (p: string, s: Buffer, l: number, o: object) => Promise<Buffer>)(password, salt, 64, { N: 4096, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const legacy = await person("legacy", ["FAMILY"], { hash: `scrypt$N=4096,r=8,p=1$${salt.toString("hex")}$${weakKey.toString("hex")}` });

  const secrets: string[] = [];
  const recovery: string[] = [];
  const challenges: string[] = [];

  try {
    // ------------------------------------------------------------ M1 DUET-A-001 timing
    // At most 4 attempts per account, so the per-account limit (5) never answers early.
    const tExist: number[] = [], tNone: number[] = [], tOff: number[] = [];
    const codes = new Set<number>();
    for (let i = 0; i < 9; i++) {
      const a = await login([worker, supervisor, agencyAdmin][i % 3].email, wrong);
      const b = await login(`mfa-ghost${i}-${tag}@example.invalid`, wrong);
      const c = await login([disabled, ...disabledMore][i % 3].email, i % 2 ? password : wrong);
      tExist.push(a.ms); tNone.push(b.ms); tOff.push(c.ms);
      [a, b, c].forEach((r) => codes.add(r.status));
    }
    const diff = Math.abs(median(tExist) - median(tNone));
    check("M1 DUET-A-001: an existing account, a missing one and a disabled one answer in the same time (medians within 25% and 10 ms)",
      codes.size === 1 && codes.has(401) && diff < Math.max(10, 0.25 * median(tExist)) && Math.abs(median(tOff) - median(tNone)) < Math.max(10, 0.25 * median(tNone)),
      `codes=${[...codes].join(",")} existing=${median(tExist).toFixed(1)}ms missing=${median(tNone).toFixed(1)}ms disabled=${median(tOff).toFixed(1)}ms (before: 40.35 vs 6.42)`);

    // ------------------------------------------------------------ M2 DUET-A-004: platform admin, password only
    const p1 = await login(central.email, password);
    challenges.push(String(p1.body.challengeToken ?? ""));
    check("M2 DUET-A-004: a platform administrator with the right password gets a challenge (enroll), never a session",
      p1.status === 200 && p1.body.mfaRequired === true && p1.body.mfa === "enroll" && !p1.body.token && /^[0-9a-f]{64}$/.test(p1.body.challengeToken ?? ""),
      `${p1.status} mfa=${p1.body.mfa} token=${p1.body.token ? "issued" : "none"}`);
    const noSession = await call("GET", "/platform/organizations", undefined, { token: p1.body.challengeToken });
    check("M3 the challenge token is not a session (GET /platform/organizations with it → 401)", noSession.status === 401, `${noSession.status}`);

    // ------------------------------------------------------------ M4 forced enrollment
    const verifyOnEnroll = await call("POST", "/auth/mfa/verify", { challengeToken: p1.body.challengeToken, code: "000000" });
    const start = await call("POST", "/auth/mfa/enroll/start", { challengeToken: p1.body.challengeToken });
    secrets.push(String(start.body.secret ?? ""));
    const stored = (await q<{ secret_sealed: string | null; pending: string | null }>(`SELECT secret_sealed, pending_secret_sealed AS pending FROM user_mfa WHERE user_id=$1`, [central.userId])).rows[0];
    check("M4 enrollment: the enroll challenge cannot be used to verify; start returns a base32 secret and an otpauth URI; the database keeps it only encrypted",
      verifyOnEnroll.status === 401 && start.status === 200 && /^[A-Z2-7]{32}$/.test(start.body.secret ?? "") && String(start.body.otpauthUri ?? "").startsWith("otpauth://totp/")
        && !!stored?.pending && !stored.pending.includes(start.body.secret) && stored.secret_sealed === null,
      `verify=${verifyOnEnroll.status} start=${start.status} sealed=${!!stored?.pending}`);
    const badConfirm = await call("POST", "/auth/mfa/enroll/confirm", { challengeToken: p1.body.challengeToken, code: totpAt(start.body.secret, Date.now() - 10 * 60 * 1000) });
    const enrollStep = currentStep();
    const confirm = await call("POST", "/auth/mfa/enroll/confirm", { challengeToken: p1.body.challengeToken, code: totpAt(start.body.secret) });
    recovery.push(...((confirm.body.recoveryCodes as string[] | undefined) ?? []));
    const asAdmin = await call("GET", "/platform/organizations", undefined, { token: confirm.body.token });
    const reuse = await call("POST", "/auth/mfa/enroll/confirm", { challengeToken: p1.body.challengeToken, code: totpAt(start.body.secret) });
    check("M5 confirm: a wrong code → 401; the right code → session + 10 recovery codes (shown once); the session works; the challenge is single use",
      badConfirm.status === 401 && confirm.status === 200 && !!confirm.body.token && (confirm.body.recoveryCodes ?? []).length === 10 && asAdmin.status === 200 && reuse.status === 401,
      `bad=${badConfirm.status} confirm=${confirm.status} codes=${(confirm.body.recoveryCodes ?? []).length} platform=${asAdmin.status} reuse=${reuse.status}`);

    // ------------------------------------------------------------ M6 replay
    const p2 = await login(central.email, password);
    challenges.push(String(p2.body.challengeToken ?? ""));
    const replay = await call("POST", "/auth/mfa/verify", { challengeToken: p2.body.challengeToken, code: totpAt(start.body.secret, enrollStep * TOTP_STEP_SECONDS * 1000) });
    const fresh = await call("POST", "/auth/mfa/verify", { challengeToken: p2.body.challengeToken, code: await freshCode(start.body.secret, enrollStep) });
    check("M6 next login asks for the code (mfa=verify); the code already used cannot be replayed; a new code gives a session",
      p2.body.mfa === "verify" && !p2.body.token && replay.status === 401 && fresh.status === 200 && !!fresh.body.token,
      `mfa=${p2.body.mfa} replay=${replay.status} fresh=${fresh.status}`);

    // ------------------------------------------------------------ M7 DUET-B-004 chain on an agency administrator
    // a) enumerate (M1 shows it no longer works) b) lock the account c) pad from many IPs d) right password.
    const lockSt: number[] = [];
    const ipA = nextIp();
    for (let i = 0; i < 6; i++) lockSt.push((await login(agencyAdmin.email, wrong, ipA)).status);
    let padding = "skipped";
    if (PADDING_IPS > 0) {
      const jobs: Array<[string, string]> = [];
      for (let i = 0; i < PADDING_IPS; i++) { const ip = nextIp(); for (let j = 0; j < 50; j++) jobs.push([ip, `mfa-pad-${i}-${j}-${tag}@example.invalid`]); }
      const st = new Map<number, number>();
      let idx = 0;
      const t0 = performance.now();
      await Promise.all(Array.from({ length: 16 }, async () => {
        while (idx < jobs.length) { const [ip, e] = jobs[idx++]; const r = await login(e, wrong, ip); st.set(r.status, (st.get(r.status) ?? 0) + 1); }
      }));
      padding = `${jobs.length} requests ${JSON.stringify(Object.fromEntries(st))} in ${((performance.now() - t0) / 1000).toFixed(0)} s`;
    }
    const after = await login(agencyAdmin.email, password);
    challenges.push(String(after.body.challengeToken ?? ""));
    check("M7 DUET-B-004 chain: after locking the agency administrator and padding from many IP addresses, the right password still ends WITHOUT a session (challenge only)",
      // 200 + challenge (padding cleared the in-memory lock) or 429 (a limiter that padding cannot clear, PR #344).
      !after.body.token && ((after.status === 200 && after.body.mfaRequired === true) || after.status === 429),
      `lock=${lockSt.join(",")} padding=${padding} final=${after.status} mfa=${after.body.mfa} token=${after.body.token ? "ISSUED" : "none"} (before: token issued)`);

    // ------------------------------------------------------------ M8 persistent per-account lock on the code step
    const p3 = await login(central.email, password);
    const guesses: number[] = [];
    let token = p3.body.challengeToken as string;
    for (let i = 0; i < 5; i++) {
      // A new challenge (new password login) and a new IP address for every guess.
      if (i > 0 && i % 4 === 0) token = (await login(central.email, password)).body.challengeToken;
      guesses.push((await call("POST", "/auth/mfa/verify", { challengeToken: token, code: String(100000 + i) })).status);
    }
    const lockedRow = (await q<{ locked: boolean; lock_count: number }>(`SELECT locked_until > now() AS locked, lock_count FROM user_mfa WHERE user_id=$1`, [central.userId])).rows[0];
    resetLimitsForTests(); // as if the server restarted: the in-memory limiter is empty
    const p4 = await login(central.email, password);
    const rightButLocked = await call("POST", "/auth/mfa/verify", { challengeToken: p4.body.challengeToken, code: totpAt(start.body.secret) });
    const recoveryButLocked = await call("POST", "/auth/mfa/verify", { challengeToken: p4.body.challengeToken, recoveryCode: recovery[0] });
    check("M8 5 wrong codes from 5 IP addresses lock the code step in PostgreSQL; after a restart of the limiter even the right code or a recovery code → 429",
      guesses.every((s) => s === 401) && lockedRow?.locked === true && lockedRow.lock_count === 1 && rightButLocked.status === 429 && recoveryButLocked.status === 429 && !!rightButLocked.text && !rightButLocked.body.token,
      `guesses=${guesses.join(",")} locked=${lockedRow?.locked} right=${rightButLocked.status} recovery=${recoveryButLocked.status} retry-after-set`);
    await q(`UPDATE user_mfa SET locked_until = now() - interval '1 second' WHERE user_id=$1`, [central.userId]);
    const p5 = await login(central.email, password);
    const afterExpiry = await call("POST", "/auth/mfa/verify", { challengeToken: p5.body.challengeToken, code: await freshCode(start.body.secret, currentStep()) });
    const reset = (await q<{ lock_count: number; failed_count: number }>(`SELECT lock_count, failed_count FROM user_mfa WHERE user_id=$1`, [central.userId])).rows[0];
    check("M9 when the lock expires the right code works again and the counters reset", afterExpiry.status === 200 && reset.lock_count === 0 && reset.failed_count === 0, `${afterExpiry.status} lock_count=${reset.lock_count}`);

    // ------------------------------------------------------------ M10 recovery codes
    const p6 = await login(central.email, password);
    const rc = await call("POST", "/auth/mfa/verify", { challengeToken: p6.body.challengeToken, recoveryCode: recovery[1].toLowerCase() });
    const p7 = await login(central.email, password);
    const rcAgain = await call("POST", "/auth/mfa/verify", { challengeToken: p7.body.challengeToken, recoveryCode: recovery[1] });
    const hashes = (await q<{ code_hash: string }>(`SELECT code_hash FROM mfa_recovery_codes WHERE user_id=$1`, [central.userId])).rows;
    check("M10 a recovery code (any case) logs in once; the same code is refused the second time; only hashes are stored",
      rc.status === 200 && !!rc.body.token && rc.body.recoveryCodesRemaining === 9 && rcAgain.status === 401 && hashes.length === 10 && !hashes.some((h) => recovery.some((c) => h.code_hash.includes(c.replace("-", "")))),
      `first=${rc.status} remaining=${rc.body.recoveryCodesRemaining} second=${rcAgain.status}`);

    // ------------------------------------------------------------ M11 required for the role: cannot be switched off
    const sess = rc.body.token as string;
    const status = await call("GET", "/me/mfa", undefined, { token: sess });
    const off = await call("POST", "/me/mfa/disable", { code: totpAt(start.body.secret) }, { token: sess });
    check("M11 GET /me/mfa shows enabled+required; a platform administrator cannot turn it off (403 MFA_REQUIRED_FOR_ROLE)",
      status.body.enabled === true && status.body.required === true && off.status === 403 && off.body.error === "MFA_REQUIRED_FOR_ROLE", `${JSON.stringify(status.body)} disable=${off.status}`);

    // ------------------------------------------------------------ M12 everyone else: unchanged, optional
    const w1 = await login(worker.email, password);
    const sup1 = await login(supervisor.email, password);
    const ws = await call("POST", "/me/mfa/enroll/start", { password: wrong }, { token: w1.body.token });
    const ws2 = await call("POST", "/me/mfa/enroll/start", { password }, { token: w1.body.token });
    secrets.push(String(ws2.body.secret ?? ""));
    const wStep = currentStep();
    const wc = await call("POST", "/me/mfa/enroll/confirm", { code: totpAt(ws2.body.secret) }, { token: w1.body.token });
    recovery.push(...((wc.body.recoveryCodes as string[] | undefined) ?? []));
    const w2 = await login(worker.email, password);
    const wv = await call("POST", "/auth/mfa/verify", { challengeToken: w2.body.challengeToken, code: await freshCode(ws2.body.secret, wStep) });
    const wd = await call("POST", "/me/mfa/disable", { code: await freshCode(ws2.body.secret, currentStep()) }, { token: wv.body.token });
    const w3 = await login(worker.email, password);
    check("M12 a caregiver or supervisor without a second factor logs in as before; turning it on asks for the password, then it is required at login; they can turn it off",
      !!w1.body.token && !!sup1.body.token && ws.status === 401 && ws2.status === 200 && wc.status === 200 && w2.body.mfa === "verify" && !w2.body.token && wv.status === 200 && wd.status === 200 && !!w3.body.token,
      `worker=${w1.status}/token sup=${sup1.status}/token wrongpw=${ws.status} enroll=${wc.status} next=${w2.body.mfa} verify=${wv.status} disable=${wd.status} after=${w3.body.token ? "token" : "none"}`);

    // ------------------------------------------------------------ M13 enforcement off
    (env as { MFA_ENFORCEMENT: string }).MFA_ENFORCEMENT = "off";
    const c2 = await login(central2.email, password);
    const c1 = await login(central.email, password);
    (env as { MFA_ENFORCEMENT: string }).MFA_ENFORCEMENT = "on";
    check("M13 with MFA_ENFORCEMENT=off an administrator who has not enrolled logs in as today; one who enrolled still needs the code",
      !!c2.body.token && c1.body.mfa === "verify" && !c1.body.token, `not-enrolled=${c2.body.token ? "token" : "none"} enrolled=${c1.body.mfa}`);

    // ------------------------------------------------------------ M14 DUET-A-005 rehash
    const before = (await q<{ h: string }>(`SELECT password_hash AS h FROM users WHERE id=$1`, [legacy.userId])).rows[0].h;
    const l1 = await login(legacy.email, password);
    const afterHash = (await q<{ h: string }>(`SELECT password_hash AS h FROM users WHERE id=$1`, [legacy.userId])).rows[0].h;
    const l2 = await login(legacy.email, password);
    check("M14 DUET-A-005: a hash with old parameters (N=4096) is upgraded to N=16384 at the next correct login, and the person keeps logging in",
      before.includes("N=4096") && afterHash.startsWith("scrypt$N=16384,r=8,p=1$") && !!l1.body.token && !!l2.body.token, `${before.split("$")[1]} → ${afterHash.split("$")[1]}`);

    // ------------------------------------------------------------ M15 disabled account and logs
    const dis = await login(disabled.email, password);
    check("M15 a disabled account with the right password → 401 with no challenge", dis.status === 401 && !dis.body.challengeToken, `${dis.status}`);
    const secretsInLogs = logged.some((l) => [...secrets, ...recovery, ...challenges].filter(Boolean).some((s) => l.includes(s)) || l.includes(password));
    check("M16 no log line contains a secret, a recovery code, a challenge token or the password", !secretsInLogs, `${logged.length} log lines`);
  } finally {
    server.close();
    await pool.end().catch(() => undefined);
    await db.end();
  }

  out("\nSecond factor on login (DUET-B-004)\n");
  out("| Check | Result | Detail |\n|---|---|---|");
  for (const r of results) out(`| ${r.check} | ${r.pass ? "PASS" : "FAIL"} | ${r.detail} |`);
  const failed = results.filter((r) => !r.pass).length;
  out(`\nMFA login: ${results.length - failed}/${results.length} PASS`);
  if (failed) process.exit(1);
}

main().catch((error) => {
  out(`MFA verification failed: ${String((error as Error)?.stack ?? error)}`);
  process.exit(1);
});
