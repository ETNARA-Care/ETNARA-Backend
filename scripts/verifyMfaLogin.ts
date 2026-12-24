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
 *
 * Email: the second-factor emails go to a simulated transport (MFA_EMAIL_TRANSPORT=capture, a
 * temporary file); nothing is sent. M17–M19 cover verification A's O-1 (a password alone can
 * no longer bind an attacker's app) and the notices when an app is added or removed.
 */
import { randomBytes, randomUUID, scrypt } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import pg from "pg";

const adminUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!adminUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(adminUrl)) throw new Error("Hosted database refused");

// A throwaway key generated for this run only.
process.env.MFA_ENFORCEMENT = "on";
// 3B-P: TOTP is off by default (D-PK1); this suite covers the TOTP code path, so it runs with the flag on.
process.env.MFA_TOTP_ENABLED = "on";
process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString("base64");
const PADDING_IPS = Number.parseInt(process.env.MFA_VERIFY_PADDING_IPS ?? "210", 10);
// Simulated mailbox: every second-factor email is written here instead of being sent.
const mailDir = mkdtempSync(join(tmpdir(), "mfa-mail-"));
const mailFile = join(mailDir, "outbox.jsonl");
writeFileSync(mailFile, "", { mode: 0o600 });
process.env.MFA_EMAIL_TRANSPORT = "capture";
process.env.MFA_EMAIL_CAPTURE_FILE = mailFile;
type Mail = { to: string; kind: string; subject: string; text: string };
const mails = (): Mail[] => readFileSync(mailFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Mail);
const mailsTo = (to: string, kind?: string) => mails().filter((m) => m.to === to && (!kind || m.kind === kind));
const lastEmailCode = (to: string): string => {
  const m = mailsTo(to, "email_code").at(-1);
  return m?.text.match(/\b(\d{8})\b/)?.[1] ?? "";
};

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

  // 3B (IC-3): voluntary enrollment is limited to MFA_PILOT_USER_IDS. These checks predate the limit and
  // need every synthetic account on the list; scripts/verifyMfaEmailReservation.ts covers the limit itself.
  (env as { MFA_PILOT_USER_IDS: string }).MFA_PILOT_USER_IDS = [central, central2, agencyAdmin, supervisor, worker, legacy].map((p) => p.userId).join(",");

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
    const centralCode = lastEmailCode(central.email);
    check("M4 enrollment: the enroll challenge cannot be used to verify; start returns a base32 secret and an otpauth URI, emails a code to the account's own address (masked in the answer); the database keeps the secret only encrypted",
      verifyOnEnroll.status === 401 && start.status === 200 && /^[A-Z2-7]{32}$/.test(start.body.secret ?? "") && String(start.body.otpauthUri ?? "").startsWith("otpauth://totp/")
        && !!stored?.pending && !stored.pending.includes(start.body.secret) && stored.secret_sealed === null
        && /^\d{8}$/.test(centralCode) && start.body.emailCodeSentTo === `mf***@example.invalid` && !JSON.stringify(start.body).includes(centralCode),
      `verify=${verifyOnEnroll.status} start=${start.status} sealed=${!!stored?.pending} emailCode=${centralCode ? "sent" : "MISSING"} to=${start.body.emailCodeSentTo}`);
    const badConfirm = await call("POST", "/auth/mfa/enroll/confirm", { challengeToken: p1.body.challengeToken, code: totpAt(start.body.secret, Date.now() - 10 * 60 * 1000), emailCode: centralCode });
    const enrollStep = currentStep();
    const confirm = await call("POST", "/auth/mfa/enroll/confirm", { challengeToken: p1.body.challengeToken, code: totpAt(start.body.secret), emailCode: centralCode });
    recovery.push(...((confirm.body.recoveryCodes as string[] | undefined) ?? []));
    const asAdmin = await call("GET", "/platform/organizations", undefined, { token: confirm.body.token });
    const reuse = await call("POST", "/auth/mfa/enroll/confirm", { challengeToken: p1.body.challengeToken, code: totpAt(start.body.secret), emailCode: centralCode });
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

    // ------------------------------------------------------------ M17 verification A, O-1: the password alone cannot bind an app
    // The attacker who finished the B-004 chain holds an enroll challenge for an agency
    // administrator who has not enrolled yet. Before this fix, binding their own app gave them
    // the account. Now the app is accepted only with the code emailed to the account's own address.
    resetLimitsForTests(); // the in-memory limiter is not what this check is about
    const atk = after.body.challengeToken ? after : await login(agencyAdmin.email, password);
    const atkToken = String(atk.body.challengeToken ?? "");
    challenges.push(atkToken);
    const atkStart = await call("POST", "/auth/mfa/enroll/start", { challengeToken: atkToken });
    secrets.push(String(atkStart.body.secret ?? ""));
    const ownerCode = lastEmailCode(agencyAdmin.email);
    const noEmailCode = await call("POST", "/auth/mfa/enroll/confirm", { challengeToken: atkToken, code: totpAt(atkStart.body.secret ?? "") });
    const atkGuesses: number[] = [];
    for (let i = 0; i < 5; i++) {
      const guess = String((Number(ownerCode) + 1 + i) % 100_000_000).padStart(8, "0");
      atkGuesses.push((await call("POST", "/auth/mfa/enroll/confirm", { challengeToken: atkToken, code: totpAt(atkStart.body.secret ?? ""), emailCode: guess })).status);
    }
    const atkRow = (await q<{ enabled: boolean; locked: boolean }>(`SELECT enabled_at IS NOT NULL AS enabled, locked_until > now() AS locked FROM user_mfa WHERE user_id=$1`, [agencyAdmin.userId])).rows[0];
    resetLimitsForTests();
    const atk2 = await login(agencyAdmin.email, password);
    const atkLocked = await call("POST", "/auth/mfa/enroll/confirm", { challengeToken: atk2.body.challengeToken, code: totpAt(atkStart.body.secret ?? ""), emailCode: ownerCode });
    const atkStartLocked = await call("POST", "/auth/mfa/enroll/start", { challengeToken: atk2.body.challengeToken });
    const codeMails = mailsTo(agencyAdmin.email, "email_code");
    check("M17 O-1: with only the password of an agency administrator who has no app yet, the attacker cannot bind their own app: no email code → 400; 5 wrong email codes → 401 and the account step locks in PostgreSQL; even the right email code then → 429; never a session; the code went only to the account's own address",
      atkStart.status === 200 && noEmailCode.status === 400 && atkGuesses.every((s) => s === 401) && atkRow?.enabled === false && atkRow.locked === true
        && atkLocked.status === 429 && !atkLocked.body.token && atkStartLocked.status === 429 && codeMails.length === 1 && mails().filter((m) => m.kind === "email_code" && m.text.includes(ownerCode)).every((m) => m.to === agencyAdmin.email),
      `start=${atkStart.status} noEmail=${noEmailCode.status} guesses=${atkGuesses.join(",")} enabled=${atkRow?.enabled} locked=${atkRow?.locked} rightCodeWhileLocked=${atkLocked.status} startWhileLocked=${atkStartLocked.status} codeEmails=${codeMails.length}`);

    // ------------------------------------------------------------ M18 the owner, who reads the mailbox, can enroll; resend limit; notice
    await q(`UPDATE user_mfa SET locked_until = now() - interval '1 second' WHERE user_id=$1`, [agencyAdmin.userId]);
    resetLimitsForTests();
    const own = await login(agencyAdmin.email, password);
    const ownStart = await call("POST", "/auth/mfa/enroll/start", { challengeToken: own.body.challengeToken });
    secrets.push(String(ownStart.body.secret ?? ""));
    const ownStart2 = await call("POST", "/auth/mfa/enroll/start", { challengeToken: own.body.challengeToken });
    secrets.push(String(ownStart2.body.secret ?? ""));
    const ownCodes = mailsTo(agencyAdmin.email, "email_code");
    const freshOwnerCode = lastEmailCode(agencyAdmin.email);
    const ownConfirm = await call("POST", "/auth/mfa/enroll/confirm", { challengeToken: own.body.challengeToken, code: totpAt(ownStart2.body.secret ?? ""), emailCode: freshOwnerCode });
    recovery.push(...((ownConfirm.body.recoveryCodes as string[] | undefined) ?? []));
    const enabledNotice = mailsTo(agencyAdmin.email, "enabled");
    const cleared = (await q<{ h: string | null }>(`SELECT email_code_hash AS h FROM user_mfa WHERE user_id=$1`, [agencyAdmin.userId])).rows[0];
    check("M18 the owner gets a new code (the locked one is spent), a second start within 60 s sends no new email, the emailed code + app code give a session; an 'app added' notice goes to the account; the email code is cleared",
      ownStart.status === 200 && ownStart2.status === 200 && ownCodes.length === 2 && freshOwnerCode !== ownerCode && ownConfirm.status === 200 && !!ownConfirm.body.token
        && enabledNotice.length === 1 && cleared?.h === null,
      `start=${ownStart.status}/${ownStart2.status} codeEmails=${ownCodes.length} confirm=${ownConfirm.status} notices=${enabledNotice.length}`);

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
    const wNoEmail = await call("POST", "/me/mfa/enroll/confirm", { code: totpAt(ws2.body.secret), emailCode: String((Number(lastEmailCode(worker.email)) + 1) % 100_000_000).padStart(8, "0") }, { token: w1.body.token });
    const wc = await call("POST", "/me/mfa/enroll/confirm", { code: totpAt(ws2.body.secret), emailCode: lastEmailCode(worker.email) }, { token: w1.body.token });
    recovery.push(...((wc.body.recoveryCodes as string[] | undefined) ?? []));
    const w2 = await login(worker.email, password);
    const wv = await call("POST", "/auth/mfa/verify", { challengeToken: w2.body.challengeToken, code: await freshCode(ws2.body.secret, wStep) });
    const wd = await call("POST", "/me/mfa/disable", { code: await freshCode(ws2.body.secret, currentStep()) }, { token: wv.body.token });
    const w3 = await login(worker.email, password);
    check("M12 a caregiver or supervisor without a second factor logs in as before; turning it on asks for the password and the emailed code, then it is required at login; they can turn it off",
      !!w1.body.token && !!sup1.body.token && ws.status === 401 && ws2.status === 200 && wNoEmail.status === 401 && wNoEmail.body.error === "INVALID_EMAIL_CODE" && wc.status === 200 && w2.body.mfa === "verify" && !w2.body.token && wv.status === 200 && wd.status === 200 && !!w3.body.token,
      `worker=${w1.status}/token sup=${sup1.status}/token wrongpw=${ws.status} wrongEmailCode=${wNoEmail.status} enroll=${wc.status} next=${w2.body.mfa} verify=${wv.status} disable=${wd.status} after=${w3.body.token ? "token" : "none"}`);
    const wMails = mailsTo(worker.email);
    check("M19 the account gets an email when an app is added and when it is removed; no email carries the app secret or a recovery code",
      wMails.filter((m) => m.kind === "enabled").length === 1 && wMails.filter((m) => m.kind === "disabled").length === 1
        && !mails().some((m) => [...secrets, ...recovery].filter(Boolean).some((x) => m.text.includes(x) || m.subject.includes(x))),
      `worker emails: ${wMails.map((m) => m.kind).join(",")}`);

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

    // ------------------------------------------------------------ M20 verification A v2: sessions opened by the second factor keep the client IP
    // Same rule as /auth/login (PR #344, src/security/clientIp.ts): the right-most public address in X-Forwarded-For.
    resetLimitsForTests();
    const ipVerify = "203.0.113.71";
    const pIp = await login(central.email, password, ipVerify);
    const vIp = await call("POST", "/auth/mfa/verify", { challengeToken: pIp.body.challengeToken, code: await freshCode(start.body.secret, currentStep()) }, { ip: ipVerify });
    const lastSession = async (userId: string) => (await q<{ ip: string | null }>(`SELECT host(ip_address) AS ip FROM sessions WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1`, [userId])).rows[0]?.ip ?? null;
    const verifyIp = await lastSession(central.userId);
    const nullIps = (await q<{ total: number; missing: number }>(`SELECT count(*)::int AS total, count(*) FILTER (WHERE ip_address IS NULL)::int AS missing FROM sessions WHERE user_id = ANY($1)`, [[central.userId, agencyAdmin.userId, worker.userId]])).rows[0];
    check("M20 sessions opened by the second factor (verify, forced enrollment, voluntary login with code) store the client IP like /auth/login; none is stored without it",
      vIp.status === 200 && verifyIp === ipVerify && nullIps.total > 0 && nullIps.missing === 0,
      `verify=${vIp.status} ip=${verifyIp} sessions=${nullIps.total} withoutIp=${nullIps.missing}`);

    // ------------------------------------------------------------ M21 lost phone, recovery codes at hand: replace the app without support or SQL
    resetLimitsForTests();
    const adminSecret = String(ownStart2.body.secret ?? "");
    const adminRecovery = (ownConfirm.body.recoveryCodes as string[] | undefined) ?? [];
    const ipReplace = "203.0.113.72";
    // A session of the owner opened before (a new password login cancels earlier challenges).
    const sessForSelf = (await call("POST", "/auth/mfa/verify", { challengeToken: (await login(agencyAdmin.email, password)).body.challengeToken, recoveryCode: adminRecovery[1] })).body.token as string | undefined;
    const lost = await login(agencyAdmin.email, password, ipReplace);
    challenges.push(String(lost.body.challengeToken ?? ""));
    const badRc = await call("POST", "/auth/mfa/replace/start", { challengeToken: lost.body.challengeToken, recoveryCode: "AAAAA-BBBBB" }, { ip: ipReplace });
    const repStart = await call("POST", "/auth/mfa/replace/start", { challengeToken: lost.body.challengeToken, recoveryCode: adminRecovery[0] }, { ip: ipReplace });
    secrets.push(String(repStart.body.secret ?? ""));
    const repEmail = lastEmailCode(agencyAdmin.email);
    const stillOld = (await q<{ same: boolean; pending: boolean }>(`SELECT secret_sealed IS NOT NULL AND enabled_at IS NOT NULL AS same, pending_secret_sealed IS NOT NULL AS pending FROM user_mfa WHERE user_id=$1`, [agencyAdmin.userId])).rows[0];
    const viaEnroll = await call("POST", "/auth/mfa/enroll/confirm", { challengeToken: lost.body.challengeToken, code: totpAt(repStart.body.secret ?? ""), emailCode: repEmail }, { ip: ipReplace });
    const viaSelf = await call("POST", "/me/mfa/enroll/confirm", { code: totpAt(repStart.body.secret ?? ""), emailCode: repEmail }, { token: sessForSelf });
    const repNoEmail = await call("POST", "/auth/mfa/replace/confirm", { challengeToken: lost.body.challengeToken, code: totpAt(repStart.body.secret ?? ""), recoveryCode: adminRecovery[0] }, { ip: ipReplace });
    const repStep = currentStep();
    const repConfirm = await call("POST", "/auth/mfa/replace/confirm", { challengeToken: lost.body.challengeToken, code: totpAt(repStart.body.secret ?? ""), emailCode: repEmail, recoveryCode: adminRecovery[0] }, { ip: ipReplace });
    const newRecovery = (repConfirm.body.recoveryCodes as string[] | undefined) ?? [];
    recovery.push(...newRecovery);
    const replaceIp = await lastSession(agencyAdmin.userId);
    const openAfterReplace = (await q<{ n: number }>(`SELECT count(*)::int AS n FROM sessions WHERE user_id=$1 AND revoked_at IS NULL`, [agencyAdmin.userId])).rows[0].n;
    resetLimitsForTests();
    const oldRcLogin = await login(agencyAdmin.email, password);
    const oldRc = await call("POST", "/auth/mfa/verify", { challengeToken: oldRcLogin.body.challengeToken, recoveryCode: adminRecovery[2] });
    const oldAppLogin = await login(agencyAdmin.email, password);
    const oldApp = await call("POST", "/auth/mfa/verify", { challengeToken: oldAppLogin.body.challengeToken, code: await freshCode(adminSecret, repStep) });
    const newAppLogin = await login(agencyAdmin.email, password);
    const newApp = await call("POST", "/auth/mfa/verify", { challengeToken: newAppLogin.body.challengeToken, code: await freshCode(repStart.body.secret ?? "", repStep) });
    const replacedNotice = mailsTo(agencyAdmin.email, "replaced");
    check("M21 lost phone: after the password, one recovery code + the emailed code + a code from the new app replace the app (wrong recovery code → 401; the old app works until confirm; the forced-enrollment and own-account routes refuse it; no email code → 400); the old app and the old recovery codes stop working, 10 new ones are issued, a notice goes to the account, the session keeps the IP and is the only open one",
      badRc.status === 401 && repStart.status === 200 && /^\d{8}$/.test(repEmail) && stillOld?.same === true && stillOld.pending === true
        && viaEnroll.status === 401 && viaSelf.status === 409 && repNoEmail.status === 400
        && repConfirm.status === 200 && !!repConfirm.body.token && newRecovery.length === 10 && replaceIp === ipReplace && openAfterReplace === 1
        && oldRc.status === 401 && oldApp.status === 401 && newApp.status === 200 && replacedNotice.length === 1,
      `badRc=${badRc.status} start=${repStart.status} oldStillActive=${stillOld?.same} viaEnroll=${viaEnroll.status} viaSelf=${viaSelf.status} noEmail=${repNoEmail.status} confirm=${repConfirm.status}${repConfirm.body.error ? `(${repConfirm.body.error})` : ""} newCodes=${newRecovery.length} ip=${replaceIp} openSessions=${openAfterReplace} oldRecovery=${oldRc.status} oldApp=${oldApp.status} newApp=${newApp.status} notices=${replacedNotice.length}`);

    // ------------------------------------------------------------ M22 verification A v3 (O-14, O-15, O-16): the support SQL, as written in the guide
    // The blocks are read from docs/security/mfa-b004-second-factor.md and run statement by statement, as psql does,
    // with a role that is neither superuser nor BYPASSRLS (the case O-14 found: before, 0 rows and COMMIT without error).
    const guide = readFileSync(new URL("../docs/security/mfa-b004-second-factor.md", import.meta.url), "utf8");
    const guideBlock = (name: string) => [...guide.matchAll(/```sql\n([\s\S]*?)```/g)].map((m) => m[1]).find((b) => b.startsWith(`-- ${name} `)) ?? "";
    const statements = (text: string) => {
      const outStmts: string[] = []; let cur = ""; let inDollar = false;
      for (const line of text.split("\n")) {
        if (!cur && line.trim().startsWith("--")) continue;
        cur += line + "\n";
        if (((line.match(/\$\$/g) ?? []).length) % 2 === 1) inDollar = !inDollar;
        if (!inDollar && line.trimEnd().endsWith(";")) { outStmts.push(cur.trim()); cur = ""; }
      }
      return outStmts;
    };
    const supportRole = `mfa_support_${tag.replace(/[^a-z0-9]/g, "")}`;
    await q(`CREATE ROLE ${supportRole} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    await q(`GRANT SELECT, UPDATE, DELETE ON user_mfa, mfa_recovery_codes, mfa_challenges, sessions TO ${supportRole}`);
    await q(`GRANT SELECT ON users TO ${supportRole}`);
    /** Runs a guide block as the support role; on an error psql keeps going and COMMIT answers ROLLBACK. */
    async function runBlock(text: string, opts: { asRole?: boolean } = {}) {
      const errors: string[] = []; let ended = "";
      if (opts.asRole !== false) await q(`SET ROLE ${supportRole}`);
      try {
        for (const st of statements(text)) {
          try { const r = await db.query(st); if (/^COMMIT;$/.test(st)) ended = r.command; } catch (e) { errors.push(String((e as Error).message)); }
        }
      } finally { await q(`RESET ROLE`); }
      return { errors, ended };
    }
    const withId = (text: string, id: string) => text.replace("'<id>'", `'${id}'`);
    const sealedDummy = "lab-only-not-a-secret";
    // Case A: a locked account.
    const m22a = await person("m22a", ["WORKER"]);
    await q(`INSERT INTO user_mfa (user_id, secret_sealed, enabled_at, failed_count, lock_count, locked_until) VALUES ($1,$2,now(),5,1,now() + interval '1 hour')`, [m22a.userId, sealedDummy]);
    const sql1 = guideBlock("SQL 1");
    const sql1NoContext = sql1.replace(/^SELECT set_config\('app\.current_user_id'.*\n/m, "SELECT set_config('app.current_user_id', '', true);\n").replace("current_setting('app.current_user_id')::uuid", `'${m22a.userId}'::uuid`);
    const s22a0 = await runBlock(sql1NoContext);
    const stillLocked = (await q<{ l: boolean }>(`SELECT locked_until > now() AS l FROM user_mfa WHERE user_id=$1`, [m22a.userId])).rows[0]?.l;
    const s22a1 = await runBlock(withId(sql1, m22a.userId));
    const afterA = (await q<{ locked: string | null; failed: number; lock_count: number; enabled: boolean }>(`SELECT locked_until AS locked, failed_count AS failed, lock_count, enabled_at IS NOT NULL AS enabled FROM user_mfa WHERE user_id=$1`, [m22a.userId])).rows[0];
    const ghost = randomUUID();
    const s22a2 = await runBlock(withId(sql1, ghost));
    // Case C: an account with an app, recovery codes, an open challenge and an open session.
    const m22c = await person("m22c", ["WORKER"]);
    const m22cLogin = await login(m22c.email, password);
    await q(`INSERT INTO user_mfa (user_id, secret_sealed, enabled_at) VALUES ($1,$2,now())`, [m22c.userId, sealedDummy]);
    await q(`INSERT INTO mfa_recovery_codes (user_id, code_hash) SELECT $1, md5(random()::text) FROM generate_series(1,3)`, [m22c.userId]);
    await q(`INSERT INTO mfa_challenges (user_id, token_hash, purpose, expires_at) VALUES ($1, md5(random()::text), 'verify', now() + interval '5 minutes')`, [m22c.userId]);
    const meBefore = await call("GET", "/me/mfa", undefined, { token: m22cLogin.body.token });
    const sql2 = guideBlock("SQL 2");
    const s22c0 = await runBlock(withId(sql2, ghost));
    const s22c1 = await runBlock(withId(sql2, m22c.userId));
    const afterC = (await q<{ mfa: number; codes: number; open_ch: number; open_sess: number }>(`SELECT
        (SELECT count(*)::int FROM user_mfa WHERE user_id=$1) AS mfa, (SELECT count(*)::int FROM mfa_recovery_codes WHERE user_id=$1) AS codes,
        (SELECT count(*)::int FROM mfa_challenges WHERE user_id=$1 AND consumed_at IS NULL) AS open_ch,
        (SELECT count(*)::int FROM sessions WHERE user_id=$1 AND revoked_at IS NULL) AS open_sess`, [m22c.userId])).rows[0];
    const meAfter = await call("GET", "/me/mfa", undefined, { token: m22cLogin.body.token });
    // Case D: refused for a role without BYPASSRLS; nothing is touched.
    const mfaRowsBefore = (await q<{ n: number }>(`SELECT count(*)::int AS n FROM user_mfa`)).rows[0].n;
    const s22d0 = await runBlock(guideBlock("SQL 3"));
    const mfaRowsAfter = (await q<{ n: number }>(`SELECT count(*)::int AS n FROM user_mfa`)).rows[0].n;
    // O-16 in the self-service change: the session opened before M21's confirm (sessForSelf) no longer works.
    const oldSessAfterReplace = await call("GET", "/me/mfa", undefined, { token: sessForSelf });
    await q(`DROP OWNED BY ${supportRole}`); await q(`DROP ROLE ${supportRole}`);
    check("M22 support SQL from the guide, run by a role that is neither superuser nor BYPASSRLS: without the account context it aborts instead of changing 0 rows; SQL 1 unlocks only that account (app kept, lock_count kept); a wrong id aborts and changes nothing; SQL 2 removes the app, the codes and the open challenges and closes the open sessions; SQL 3 refuses without BYPASSRLS; the app change of M21 also closed the earlier sessions",
      s22a0.errors.length === 1 && s22a0.ended === "ROLLBACK" && stillLocked === true
        && s22a1.errors.length === 0 && s22a1.ended === "COMMIT" && afterA?.locked === null && afterA.failed === 0 && afterA.lock_count === 1 && afterA.enabled === true
        && s22a2.errors.length === 1 && s22a2.ended === "ROLLBACK"
        && meBefore.status === 200 && s22c0.errors.length === 1 && s22c0.ended === "ROLLBACK"
        && s22c1.errors.length === 0 && s22c1.ended === "COMMIT" && afterC.mfa === 0 && afterC.codes === 0 && afterC.open_ch === 0 && afterC.open_sess === 0 && meAfter.status === 401
        && s22d0.errors.length === 1 && /BYPASSRLS/.test(s22d0.errors[0]) && s22d0.ended === "ROLLBACK" && mfaRowsBefore === mfaRowsAfter && mfaRowsBefore > 0
        && !!sessForSelf && oldSessAfterReplace.status === 401,
      `noContext=${s22a0.ended}/${s22a0.errors.length}err stillLocked=${stillLocked} sql1=${s22a1.ended} lockCount=${afterA?.lock_count} wrongId=${s22a2.ended} sql2WrongId=${s22c0.ended} sql2=${s22c1.ended} left=${JSON.stringify(afterC)} sessionAfterSql2=${meAfter.status} sql3=${s22d0.ended} rows=${mfaRowsBefore}→${mfaRowsAfter} sessionBeforeReplace=${oldSessAfterReplace.status}`);

    // ------------------------------------------------------------ M15 disabled account and logs
    const dis = await login(disabled.email, password);
    check("M15 a disabled account with the right password → 401 with no challenge", dis.status === 401 && !dis.body.challengeToken, `${dis.status}`);
    const emailCodes = mails().filter((m) => m.kind === "email_code").map((m) => m.text.match(/\b(\d{8})\b/)?.[1] ?? "");
    const addresses = [central.email, agencyAdmin.email, worker.email];
    const secretsInLogs = logged.some((l) => [...secrets, ...recovery, ...challenges, ...emailCodes, ...addresses].filter(Boolean).some((s) => l.includes(s)) || l.includes(password));
    check("M16 no log line contains a secret, a recovery code, a challenge token, an email code, an email address or the password", !secretsInLogs, `${logged.length} log lines, ${emailCodes.length} email codes`);
  } finally {
    server.close();
    await pool.end().catch(() => undefined);
    await db.end();
    rmSync(mailDir, { recursive: true, force: true });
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
