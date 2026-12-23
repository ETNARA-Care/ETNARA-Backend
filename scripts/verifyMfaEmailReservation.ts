/**
 * 3B-1 (R-07, IC-1, IC-3, caducidades): the second-factor email code is reserved in a short transaction and
 * sent AFTER the commit, with a time limit and a Resend Idempotency-Key; a recovery code is spent only when
 * the app really changes; voluntary enrollment is limited to MFA_PILOT_USER_IDS.
 *
 * End to end over HTTP as app_runtime, synthetic data only (.invalid addresses, random passwords). Resend is
 * SIMULATED in process: every request to api.resend.com is answered by a fake that deduplicates by
 * Idempotency-Key the way Resend documents it (same key + same body → original answer, no new email;
 * same key + other body → 409 invalid_idempotent_request). Nothing is sent anywhere.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> npx tsx scripts/verifyMfaEmailReservation.ts
 *   ... npx tsx scripts/verifyMfaEmailReservation.ts --keyless   (production today: no MFA key, enforcement off)
 *
 * Output: check names, PASS/FAIL and counts. Never codes, secrets, keys, tokens, addresses or passwords.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import pg from "pg";

const adminUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!adminUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(adminUrl)) throw new Error("Hosted database refused");

const KEYLESS = process.argv.includes("--keyless");
// 3B-P: TOTP is off by default (D-PK1); this suite covers the TOTP code path, so it runs with the flag on.
process.env.MFA_TOTP_ENABLED = "on";
process.env.MFA_EMAIL_TRANSPORT = "resend";
process.env.RESEND_API_KEY = `test-${randomBytes(8).toString("hex")}`;
process.env.MFA_PILOT_USER_IDS = "";
if (KEYLESS) {
  delete process.env.MFA_ENCRYPTION_KEY;
  process.env.MFA_ENFORCEMENT = "off";
} else {
  process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  process.env.MFA_ENFORCEMENT = "on";
}

// ---------------------------------------------------------------- simulated Resend
type Behavior = "ok" | "deliver-then-500" | "deliver-then-drop" | "500" | "422" | "429" | "hang" | "409-concurrent" | "409-mismatch" | { delayMs: number; then: Behavior };
type Delivered = { to: string; key: string | null; html: string; subject: string };
const fake = {
  queue: [] as Behavior[],
  requests: [] as Array<{ key: string | null; to: string; subject: string }>,
  delivered: [] as Delivered[],
  store: new Map<string, { bodyHash: string; id: string }>(),
  reset() { this.queue = []; this.requests = []; this.delivered = []; },
};
const realFetch = globalThis.fetch;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
async function fakeResend(init: RequestInit | undefined): Promise<Response> {
  const headers = (init?.headers ?? {}) as Record<string, string>;
  const key = headers["Idempotency-Key"] ?? null;
  const raw = String(init?.body ?? "");
  const body = JSON.parse(raw) as { to: string; subject: string; html: string };
  fake.requests.push({ key, to: body.to, subject: body.subject });
  let behavior: Behavior = fake.queue.shift() ?? "ok";
  const signal = init?.signal ?? undefined;
  const sleep = (ms: number) => new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); reject(signal.reason ?? new Error("aborted")); }, { once: true });
  });
  while (typeof behavior === "object") { await sleep(behavior.delayMs); behavior = behavior.then; }
  if (behavior === "hang") { await sleep(60_000); }
  const bodyHash = createHash("sha256").update(raw).digest("hex");
  const deliver = (): Response => {
    if (key) {
      const prior = fake.store.get(key);
      if (prior && prior.bodyHash !== bodyHash) return json(409, { name: "invalid_idempotent_request" });
      if (prior) return json(200, { id: prior.id });
    }
    const id = randomUUID();
    if (key) fake.store.set(key, { bodyHash, id });
    fake.delivered.push({ to: body.to, key, html: body.html, subject: body.subject });
    return json(200, { id });
  };
  switch (behavior) {
    case "ok": return deliver();
    case "deliver-then-500": deliver(); return json(500, { name: "internal_server_error" });
    case "deliver-then-drop": deliver(); throw new TypeError("fetch failed (simulated connection reset)");
    case "500": return json(500, { name: "internal_server_error" });
    case "422": return json(422, { name: "validation_error" });
    case "429": return json(429, { name: "rate_limit_exceeded" });
    case "409-concurrent": return json(409, { name: "concurrent_idempotent_requests" });
    case "409-mismatch": return json(409, { name: "invalid_idempotent_request" });
    default: return json(500, {});
  }
}
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://api.resend.com/")) return fakeResend(init);
  return realFetch(input, init);
}) as typeof fetch;

const codeIn = (html: string) => html.match(/letter-spacing:6px;font-weight:bold">(\d{8})</)?.[1] ?? "";
const codesTo = (to: string) => fake.delivered.filter((d) => d.to === to && codeIn(d.html)).map((d) => codeIn(d.html));

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail = "") => results.push({ check: name, pass, detail });
const out = (line: string) => process.stdout.write(line + "\n");
const logged: string[] = [];
for (const level of ["log", "info", "warn", "error"] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => { logged.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")); if (level === "error") original(...args); };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const db = new pg.Client({ connectionString: adminUrl });
  await db.connect();
  const q = <T extends pg.QueryResultRow = pg.QueryResultRow>(s: string, p: unknown[] = []) => db.query<T>(s, p);
  const runtimePassword = randomBytes(24).toString("hex");
  await q(`ALTER ROLE app_runtime WITH LOGIN PASSWORD '${runtimePassword}'`);
  const u = new URL(adminUrl!); u.username = "app_runtime"; u.password = runtimePassword;
  process.env.DATABASE_URL = u.toString();
  const { hashPassword } = await import("../src/security/password.js");
  const { totpAt } = await import("../src/security/totp.js");
  const { openSecret, parseMfaKey } = await import("../src/security/mfaSecretBox.js");
  const { resetLimitsForTests } = await import("../src/modules/auth/auth.rateLimit.js");
  const { env } = await import("../src/config/env.js");
  const { createApp } = await import("../src/app.js");
  const { pool } = await import("../src/config/db.js");
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const password = `Lab-${randomBytes(12).toString("hex")}`;
  const hash = await hashPassword(password);
  const tag = randomUUID().slice(0, 8);
  const setPilot = (ids: string[]) => { (env as { MFA_PILOT_USER_IDS: string }).MFA_PILOT_USER_IDS = ids.join(","); };

  let ipn = 0;
  const nextIp = () => { ipn++; return `10.77.${(ipn >> 8) & 255}.${ipn & 255}`; };
  async function call(method: string, path: string, body?: Json, opts: { token?: string } = {}) {
    const started = performance.now();
    const res = await realFetch(base + path, {
      method,
      headers: { "Content-Type": "application/json", "X-Forwarded-For": nextIp(), ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed: Json = {};
    try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = { raw: text }; }
    return { status: res.status, body: parsed, ms: performance.now() - started };
  }
  const login = (email: string) => call("POST", "/auth/login", { email, password });
  const orgId = (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,'HOME_CARE_AGENCY','active') RETURNING id`, [`MFA3B ${tag}`])).rows[0].id;
  async function person(key: string, roles: string[]) {
    const email = `mfa3b-${key}-${tag}@example.invalid`;
    const userId = (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active') RETURNING id`, [email, hash])).rows[0].id;
    if (roles.length) {
      const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [userId, orgId])).rows[0].id;
      await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code = ANY($3)`, [m, orgId, roles]);
    }
    return { email, userId };
  }
  const mfaRow = async (userId: string) => (await q<{ h: string | null; sent: string | null; pending: string | null; enabled: string | null }>(
    `SELECT email_code_hash AS h, email_code_sent_at AS sent, pending_secret_sealed AS pending, enabled_at AS enabled FROM user_mfa WHERE user_id=$1`, [userId])).rows[0];
  const unusedRecovery = async (userId: string) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM mfa_recovery_codes WHERE user_id=$1 AND used_at IS NULL`, [userId])).rows[0].n;
  const ageReservation = (userId: string) => q(`UPDATE user_mfa SET email_code_sent_at = email_code_sent_at - interval '61 seconds' WHERE user_id=$1`, [userId]);

  try {
    if (KEYLESS) {
      // ------------------------------------------------------------ K: production today (no key, enforcement off)
      const k1 = await person("k1", ["ORGANIZATION_ADMIN"]);
      const kw = await person("kw", ["WORKER"]);
      setPilot([k1.userId, kw.userId]);
      const a = await login(k1.email);
      const b = await login(kw.email);
      check("K1 MFA inactive (no key, enforcement off): an agency administrator and a caregiver log in with the password as today (session, no challenge)",
        a.status === 200 && !!a.body.token && !a.body.challengeToken && b.status === 200 && !!b.body.token, `${a.status}/${b.status}`);
      const me = await call("GET", "/me/mfa", undefined, { token: a.body.token });
      check("K2 GET /me/mfa answers 200 with available=false and enrollmentOpen=false (even on the pilot list); the fields the deployed frontend reads are unchanged",
        me.status === 200 && me.body.available === false && me.body.enrollmentOpen === false && me.body.enabled === false && me.body.required === false && me.body.recoveryCodesRemaining === 0, JSON.stringify(me.body));
      const st = await call("POST", "/me/mfa/enroll/start", { password }, { token: a.body.token });
      const rows = (await q<{ n: number }>(`SELECT count(*)::int AS n FROM user_mfa WHERE user_id = ANY($1)`, [[k1.userId, kw.userId]])).rows[0].n;
      check("K3 turning it on answers 503 MFA_NOT_CONFIGURED as today; nothing is written and no email is sent",
        st.status === 503 && st.body.error === "MFA_NOT_CONFIGURED" && rows === 0 && fake.requests.length === 0, `${st.status} rows=${rows} resend=${fake.requests.length}`);
      fake.reset();
      const pr = await call("POST", "/auth/password-reset/request", { email: kw.email });
      // The route answers at once and sends afterwards (same answer for every address).
      for (let i = 0; i < 60 && fake.requests.length === 0; i++) await wait(50);
      const req = fake.requests[0];
      check("K4 password reset still answers as before and its email now carries an opaque Idempotency-Key (no token, no address)",
        (pr.status === 200 || pr.status === 202) && fake.requests.length === 1 && !!req?.key && /^password-reset\/[0-9a-f]{40}$/.test(req.key ?? "") && !(req.key ?? "").includes(kw.email),
        `${pr.status} requests=${fake.requests.length} keyShape=${req?.key ? req.key.split("/")[0] : "none"}`);
    } else {
      const mfaKey = parseMfaKey(process.env.MFA_ENCRYPTION_KEY)!;
      const pilotA = await person("pa", ["WORKER"]);
      const pilotB = await person("pb", ["WORKER"]);
      const pilotC = await person("pc", ["WORKER"]);
      const pilotD = await person("pd", ["WORKER"]);
      const pilotR = await person("pr", ["WORKER"]);
      const outsider = await person("x", ["WORKER"]);
      const admin = await person("adm", ["ORGANIZATION_ADMIN"]);
      setPilot([pilotA, pilotB, pilotC, pilotD, pilotR].map((p) => p.userId));
      const sess: Record<string, string> = {};
      for (const p of [pilotA, pilotB, pilotC, pilotD, pilotR, outsider]) sess[p.userId] = (await login(p.email)).body.token;
      const start = (p: { userId: string }) => call("POST", "/me/mfa/enroll/start", { password }, { token: sess[p.userId] });
      const confirm = (p: { userId: string }, secret: string, emailCode: string) => call("POST", "/me/mfa/enroll/confirm", { code: totpAt(secret), emailCode }, { token: sess[p.userId] });

      // ------------------------------------------------------------ M27 available
      const meA0 = await call("GET", "/me/mfa", undefined, { token: sess[pilotA.userId] });
      const savedKey = process.env.RESEND_API_KEY;
      delete process.env.RESEND_API_KEY;
      const meA0b = await call("GET", "/me/mfa", undefined, { token: sess[pilotA.userId] });
      process.env.RESEND_API_KEY = savedKey;
      check("M27 GET /me/mfa: available=true with key and email transport; available=false when the transport is missing",
        meA0.status === 200 && meA0.body.available === true && meA0b.body.available === false, `${meA0.body.available}/${meA0b.body.available}`);

      // ------------------------------------------------------------ M23 no row locked while the provider answers
      fake.reset(); fake.queue = [{ delayMs: 3000, then: "ok" }];
      const slow = start(pilotA);
      await wait(1500);
      const locks = (await q<{ n: number }>(`SELECT count(*)::int AS n FROM pg_locks l JOIN pg_class c ON c.oid = l.relation WHERE c.relname IN ('user_mfa','users') AND l.mode = 'RowShareLock'`)).rows[0].n;
      const idleTx = (await q<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = 'app_runtime' AND state LIKE 'idle in transaction%'`)).rows[0].n;
      const slowRes = await slow;
      check("M23 while Resend takes 3 s, no transaction is open: no row lock on user_mfa and no app_runtime session idle in transaction",
        locks === 0 && idleTx === 0 && slowRes.status === 200 && slowRes.body.emailDelivery === "sent", `locks=${locks} idleInTx=${idleTx} status=${slowRes.status} ${Math.round(slowRes.ms)}ms`);

      // ------------------------------------------------------------ M25 re-send within 60 s: 1 email
      const firstCodes = codesTo(pilotA.email);
      fake.queue = ["ok"];
      const again = await start(pilotA);
      const keysA = fake.requests.filter((r) => r.to === pilotA.email).map((r) => r.key);
      check("M25 a second start within 60 s re-sends the same code with the same Idempotency-Key: Resend delivers 1 email; the reservation stays set",
        again.status === 200 && codesTo(pilotA.email).length === 1 && firstCodes.length === 1 && keysA.length === 2 && keysA[0] === keysA[1] && !!(await mfaRow(pilotA.userId)).sent,
        `requests=${keysA.length} sameKey=${keysA[0] === keysA[1]} delivered=${codesTo(pilotA.email).length}`);
      // M46: the pilot account enrolls (secret of the LAST start; the email code is the reserved one).
      const okA = await confirm(pilotA, String(again.body.secret), firstCodes[0]);
      check("M46 an account on MFA_PILOT_USER_IDS turns the second factor on (emailed code + app code → 10 recovery codes)",
        okA.status === 200 && Array.isArray(okA.body.recoveryCodes) && okA.body.recoveryCodes.length === 10, `${okA.status}`);

      // ------------------------------------------------------------ M24 + M34 definitive rejections release the reservation
      fake.reset(); fake.queue = ["422"];
      const r422 = await start(pilotB);
      const afterReject = await mfaRow(pilotB.userId);
      fake.queue = ["ok"];
      const retryB = await start(pilotB);
      check("M24 a definitive rejection (422) → 503 MFA_EMAIL_UNAVAILABLE with the reservation released (no code, no sent time); an immediate retry sends and answers 200",
        r422.status === 503 && r422.body.error === "MFA_EMAIL_UNAVAILABLE" && afterReject.h === null && afterReject.sent === null && retryB.status === 200 && codesTo(pilotB.email).length === 1,
        `${r422.status} hash=${afterReject.h === null ? "null" : "set"} retry=${retryB.status} delivered=${codesTo(pilotB.email).length}`);
      fake.reset(); await ageReservation(pilotB.userId); fake.queue = ["429"];
      const r429 = await start(pilotB);
      const after429 = await mfaRow(pilotB.userId);
      fake.queue = ["422"];
      const r422b = await start(pilotB);
      fake.queue = ["ok"];
      const r200 = await start(pilotB);
      check("M34 429 and then 422: each → 503 with the reservation released and an immediate retry allowed; the third try sends",
        r429.status === 503 && after429.h === null && r422b.status === 503 && r200.status === 200 && fake.delivered.length === 1 && fake.requests.length === 3,
        `${r429.status}/${r422b.status}/${r200.status} requests=${fake.requests.length} delivered=${fake.delivered.length}`);

      // ------------------------------------------------------------ M26 + M33 timeouts: cut at 10 s each, ambiguous → kept, unconfirmed
      fake.reset(); await ageReservation(pilotB.userId); fake.queue = ["hang", "hang"];
      const hung = await start(pilotB);
      const afterHang = await mfaRow(pilotB.userId);
      check("M26 a Resend that does not answer is cut at 10 s per attempt (2 attempts: the ambiguous one is retried once), never left hanging",
        hung.ms >= 19_500 && hung.ms < 26_000 && fake.requests.length === 2, `${Math.round(hung.ms)}ms requests=${fake.requests.length}`);
      fake.queue = ["ok"];
      const rerequest = await start(pilotB);
      const afterRe = await mfaRow(pilotB.userId);
      const keysB = fake.requests.map((r) => r.key);
      check("M33 two timeouts → 200 with emailDelivery=unconfirmed and the reservation NOT released; a new request within 60 s makes no new code and repeats the send with the same key",
        hung.status === 200 && hung.body.emailDelivery === "unconfirmed" && afterHang.h !== null && rerequest.status === 200 && afterRe.h === afterHang.h && new Set(keysB).size === 1 && keysB.length === 3,
        `${hung.status}/${hung.body.emailDelivery} kept=${afterHang.h !== null} sameHash=${afterRe.h === afterHang.h} keys=${new Set(keysB).size}/${keysB.length}`);

      // ------------------------------------------------------------ M32 + M30 ambiguous then success: 1 email
      fake.reset(); await ageReservation(pilotC.userId); fake.queue = ["deliver-then-500", "ok"];
      const m32 = await start(pilotC);
      check("M32 Resend delivers but answers 500; the retry with the same key gets the original answer: exactly 1 email, 200 sent, reservation kept",
        m32.status === 200 && m32.body.emailDelivery === "sent" && fake.delivered.length === 1 && fake.requests.length === 2 && fake.requests[0].key === fake.requests[1].key,
        `${m32.status}/${m32.body.emailDelivery} requests=${fake.requests.length} delivered=${fake.delivered.length}`);
      fake.reset(); await ageReservation(pilotC.userId); fake.queue = ["deliver-then-drop", "ok"];
      const m30 = await start(pilotC);
      const m30code = codesTo(pilotC.email)[0] ?? "";
      const m30ok = await confirm(pilotC, String(m30.body.secret), m30code);
      check("M30 the connection drops after Resend accepted: the retry sends no second email and the code of the only email turns the factor on",
        m30.status === 200 && codesTo(pilotC.email).length === 1 && m30ok.status === 200, `${m30.status} codeEmails=${codesTo(pilotC.email).length} confirm=${m30ok.status}`);

      // ------------------------------------------------------------ M36 the two kinds of 409
      fake.reset(); fake.queue = ["409-concurrent", "ok"];
      const m36a = await start(pilotD);
      const reqA = fake.requests.length, delA = fake.delivered.length;
      fake.reset(); await ageReservation(pilotD.userId); fake.queue = ["409-mismatch"];
      const logsBefore = logged.length;
      const m36b = await start(pilotD);
      const mismatchLogged = logged.slice(logsBefore).some((l) => l.includes("IDEMPOTENCY_MISMATCH"));
      check("M36 409 concurrent_idempotent_requests is ambiguous and retried once with the same key (1 email); 409 invalid_idempotent_request is not retried, is logged as IDEMPOTENCY_MISMATCH and answers unconfirmed",
        m36a.status === 200 && m36a.body.emailDelivery === "sent" && reqA === 2 && delA === 1 && m36b.status === 200 && m36b.body.emailDelivery === "unconfirmed" && fake.requests.length === 1 && mismatchLogged,
        `concurrent=${m36a.body.emailDelivery} req=${reqA} del=${delA}; mismatch=${m36b.body.emailDelivery} req=${fake.requests.length} logged=${mismatchLogged}`);

      // ------------------------------------------------------------ M35 interrupted between COMMIT and send
      fake.reset(); await ageReservation(pilotD.userId); fake.queue = ["500", "500"];
      const m35a = await start(pilotD);
      const h1 = (await mfaRow(pilotD.userId)).h;
      const keyBefore = fake.requests[0]?.key;
      await ageReservation(pilotD.userId);
      fake.queue = ["ok"];
      const m35b = await start(pilotD);
      const h2 = (await mfaRow(pilotD.userId)).h;
      const keyAfter = fake.requests.at(-1)?.key;
      const newCode = codesTo(pilotD.email).at(-1) ?? "";
      const stale = await confirm(pilotD, String(m35b.body.secret), String((Number(newCode) + 1) % 100_000_000).padStart(8, "0"));
      check("M35 a reservation whose email never left (as after a crash between COMMIT and send) stays; after 60 s a new request makes a new code and a new key; only one code hash is valid",
        m35a.status === 200 && m35a.body.emailDelivery === "unconfirmed" && !!h1 && m35b.status === 200 && !!h2 && h1 !== h2 && keyBefore !== keyAfter && stale.status === 401,
        `unconfirmed=${m35a.body.emailDelivery} newHash=${h1 !== h2} newKey=${keyBefore !== keyAfter} otherCode=${stale.status}`);

      // ------------------------------------------------------------ M28 ten starts in parallel
      const par = await person("par", ["WORKER"]);
      setPilot([pilotA, pilotB, pilotC, pilotD, pilotR, par].map((p) => p.userId));
      sess[par.userId] = (await login(par.email)).body.token;
      fake.reset();
      const ten = await Promise.all(Array.from({ length: 10 }, () => start(par)));
      const row28 = await mfaRow(par.userId);
      const pendingSecret = openSecret(mfaKey, par.userId, row28.pending!);
      const owners = ten.filter((r) => r.body.secret === pendingSecret).length;
      const codeEmails28 = codesTo(par.email).length;
      const ok28 = await confirm(par, pendingSecret, codesTo(par.email)[0] ?? "");
      check("M28 10 starts in parallel for the same account: all 200, exactly 1 email and 1 valid code; the pending secret is the one returned to the last start (a new secret each time) and it confirms",
        ten.every((r) => r.status === 200) && codeEmails28 === 1 && owners === 1 && ok28.status === 200,
        `statuses=${[...new Set(ten.map((r) => r.status))]} codeEmails=${codeEmails28} ownersOfPending=${owners} confirm=${ok28.status}`);

      // ------------------------------------------------------------ M29 release only if the code is still this request's
      const m29 = await person("m29", ["WORKER"]);
      setPilot([pilotA, pilotB, pilotC, pilotD, pilotR, par, m29].map((p) => p.userId));
      sess[m29.userId] = (await login(m29.email)).body.token;
      fake.reset(); fake.queue = [{ delayMs: 1500, then: "422" }, "ok"];
      const slowFail = start(m29);
      await wait(500);
      await ageReservation(m29.userId);
      const other = await start(m29);
      const failed = await slowFail;
      const row29 = await mfaRow(m29.userId);
      const ok29 = await confirm(m29, String(other.body.secret), codesTo(m29.email)[0] ?? "");
      check("M29 a send that fails while another request has reserved a newer code does not release or invalidate the other one (conditional on the code hash): the other code confirms",
        failed.status === 503 && other.status === 200 && row29.h !== null && ok29.status === 200, `failed=${failed.status} other=${other.status} kept=${row29.h !== null} confirm=${ok29.status}`);

      // ------------------------------------------------------------ M31 confirm while another start runs
      const m31 = await person("m31", ["WORKER"]);
      setPilot([pilotA, pilotB, pilotC, pilotD, pilotR, par, m29, m31].map((p) => p.userId));
      sess[m31.userId] = (await login(m31.email)).body.token;
      fake.reset();
      const s31 = await start(m31);
      const code31 = codesTo(m31.email)[0] ?? "";
      fake.queue = [{ delayMs: 300, then: "ok" }];
      const [c31, s31b] = await Promise.all([confirm(m31, String(s31.body.secret), code31), start(m31)]);
      const st31 = await call("GET", "/me/mfa", undefined, { token: sess[m31.userId] });
      check("M31 confirming with the emailed code while another start runs never mixes states: each answer is 200, 401 or 409 (never 500) and the account ends either enabled or still pending",
        s31.status === 200 && [200, 401, 409].includes(c31.status) && [200, 409].includes(s31b.status) && st31.status === 200,
        `confirm=${c31.status} start=${s31b.status} enabled=${st31.body.enabled}`);

      // ------------------------------------------------------------ IC-1: replacing the app never wastes a recovery code
      fake.reset();
      const sR = await start(pilotR);
      const cR = await confirm(pilotR, String(sR.body.secret), codesTo(pilotR.email)[0] ?? "");
      const rcodes = cR.body.recoveryCodes as string[];
      let appSecret = String(sR.body.secret);
      const challenge = async () => { resetLimitsForTests(); return (await login(pilotR.email)).body.challengeToken as string; };
      const repStart = (ch: string, rc: string) => call("POST", "/auth/mfa/replace/start", { challengeToken: ch, recoveryCode: rc });
      const repConfirm = (ch: string, secret: string, emailCode: string, rc: string) => call("POST", "/auth/mfa/replace/confirm", { challengeToken: ch, code: totpAt(secret), emailCode, recoveryCode: rc });

      fake.reset(); fake.queue = ["422"];
      let ch = await challenge();
      const m37a = await repStart(ch, rcodes[0]);
      const unused37 = await unusedRecovery(pilotR.userId);
      fake.queue = ["ok"];
      const m37b = await repStart(ch, rcodes[0]);
      check("M37 IC-1: Resend rejects the email when the app replacement starts → 503 and the recovery code is still unused (10/10); starting again with the same code works",
        cR.status === 200 && m37a.status === 503 && unused37 === 10 && m37b.status === 200, `start=${m37a.status} unused=${unused37} again=${m37b.status}`);

      fake.reset(); await ageReservation(pilotR.userId); fake.queue = ["500", "500"];
      ch = await challenge();
      const m38 = await repStart(ch, rcodes[0]);
      const unused38 = await unusedRecovery(pilotR.userId);
      fake.queue = ["ok"];
      const m38b = await repStart(ch, rcodes[0]);
      check("M38 IC-1: an ambiguous answer at the start → 200 unconfirmed, recovery code unused; asking again repeats the send with the same key",
        m38.status === 200 && m38.body.emailDelivery === "unconfirmed" && unused38 === 10 && m38b.status === 200 && fake.requests.length === 3 && new Set(fake.requests.map((r) => r.key)).size === 1,
        `${m38.status}/${m38.body.emailDelivery} unused=${unused38} keys=${new Set(fake.requests.map((r) => r.key)).size}`);

      fake.reset(); await ageReservation(pilotR.userId); fake.queue = ["500", "500"];
      ch = await challenge();
      await repStart(ch, rcodes[1]);
      const hBefore = (await mfaRow(pilotR.userId)).h;
      await ageReservation(pilotR.userId);
      fake.queue = ["ok"];
      const m39 = await repStart(ch, rcodes[1]);
      const hAfter = (await mfaRow(pilotR.userId)).h;
      check("M39 IC-1: interrupted after the COMMIT of the start (the email never left) → recovery code unused; after 60 s the start is clean, with a new code",
        (await unusedRecovery(pilotR.userId)) === 10 && m39.status === 200 && hBefore !== hAfter && fake.delivered.length === 1, `unused=${await unusedRecovery(pilotR.userId)} newCode=${hBefore !== hAfter}`);

      // M41 wrong email code / wrong app code at confirm: recovery code untouched
      const emailR = codesTo(pilotR.email).at(-1) ?? "";
      const badEmail = await repConfirm(ch, String(m39.body.secret), String((Number(emailR) + 1) % 100_000_000).padStart(8, "0"), rcodes[1]);
      const badApp = await call("POST", "/auth/mfa/replace/confirm", { challengeToken: ch, code: String((Number(totpAt(String(m39.body.secret))) + 1) % 1_000_000).padStart(6, "0"), emailCode: emailR, recoveryCode: rcodes[1] });
      check("M41 IC-1: a confirmation with a wrong email code or a wrong app code → 401 and the recovery code stays unused",
        badEmail.status === 401 && badApp.status === 401 && (await unusedRecovery(pilotR.userId)) === 10, `email=${badEmail.status} app=${badApp.status} unused=${await unusedRecovery(pilotR.userId)}`);

      // M40 two confirmations at the same time with the same recovery code
      resetLimitsForTests();
      await q(`UPDATE user_mfa SET failed_count = 0, locked_until = NULL WHERE user_id=$1`, [pilotR.userId]);
      fake.reset(); await ageReservation(pilotR.userId);
      ch = await challenge();
      const s40 = await repStart(ch, rcodes[2]);
      const e40 = codesTo(pilotR.email).at(-1) ?? "";
      const both = await Promise.all([repConfirm(ch, String(s40.body.secret), e40, rcodes[2]), repConfirm(ch, String(s40.body.secret), e40, rcodes[2])]);
      const wins = both.filter((r) => r.status === 200).length;
      const losers = both.filter((r) => r.status === 401).length;
      const codeRows = (await q<{ n: number }>(`SELECT count(*)::int AS n FROM mfa_recovery_codes WHERE user_id=$1`, [pilotR.userId])).rows[0].n;
      check("M40 IC-1: two confirmations at the same time with the same recovery code → exactly 1 success and 1 refusal (401); exactly 1 new set of 10 codes",
        wins === 1 && losers === 1 && codeRows === 10 && (await unusedRecovery(pilotR.userId)) === 10, `wins=${wins} refused=${losers} codes=${codeRows}`);
      appSecret = String(s40.body.secret);

      // M42 a used recovery code never starts or confirms a replacement
      fake.reset(); await ageReservation(pilotR.userId);
      ch = await challenge();
      const used42 = await repStart(ch, rcodes[2]);
      const newCodes = (both.find((r) => r.status === 200)?.body.recoveryCodes as string[]) ?? [];
      const s42 = await repStart(ch, newCodes[0]);
      const e42 = codesTo(pilotR.email).at(-1) ?? "";
      const c42 = await repConfirm(ch, String(s42.body.secret), e42, rcodes[2]);
      check("M42 IC-1: a recovery code that was already spent is refused when starting (401) and when confirming (401), even with a valid start, emailed code and app code",
        used42.status === 401 && s42.status === 200 && c42.status === 401, `start=${used42.status} validStart=${s42.status} confirm=${c42.status}`);
      void appSecret;

      // ------------------------------------------------------------ M43 + M44 aligned expiry times
      resetLimitsForTests();
      const lg = await login(admin.email);
      const chRow = (await q<{ secs: number }>(`SELECT extract(epoch FROM expires_at - created_at)::int AS secs FROM mfa_challenges WHERE user_id=$1 AND consumed_at IS NULL`, [admin.userId])).rows[0];
      await q(`UPDATE mfa_challenges SET created_at = created_at - interval '9 minutes', expires_at = expires_at - interval '9 minutes' WHERE user_id=$1 AND consumed_at IS NULL`, [admin.userId]);
      fake.reset();
      const at9 = await call("POST", "/auth/mfa/enroll/start", { challengeToken: lg.body.challengeToken });
      await q(`UPDATE mfa_challenges SET expires_at = now() - interval '1 second' WHERE user_id=$1 AND consumed_at IS NULL`, [admin.userId]);
      const at10 = await call("POST", "/auth/mfa/enroll/start", { challengeToken: lg.body.challengeToken });
      const verifyTtl = (await q<{ secs: number }>(`SELECT extract(epoch FROM expires_at - created_at)::int AS secs FROM mfa_challenges WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1`, [pilotR.userId])).rows[0];
      check("M43 the enrollment challenge lasts 10 minutes like the email code (usable at 9 min, refused once expired); a login-code challenge stays 5 minutes and is stretched to 10 only after a valid recovery code starts a replacement",
        lg.body.mfa === "enroll" && chRow.secs === 600 && at9.status === 200 && at10.status === 401 && verifyTtl.secs === 600,
        `enrollTtl=${chRow.secs}s at9=${at9.status} expired=${at10.status} replaceTtl=${verifyTtl.secs}s`);
      const p44 = await person("p44", ["WORKER"]);
      setPilot([pilotA, pilotB, pilotC, pilotD, pilotR, par, m29, m31, p44].map((p) => p.userId));
      sess[p44.userId] = (await login(p44.email)).body.token;
      fake.reset();
      const s44 = await start(p44);
      await q(`UPDATE user_mfa SET pending_created_at = now() - interval '10 minutes 1 second' WHERE user_id=$1`, [p44.userId]);
      const c44 = await confirm(p44, String(s44.body.secret), codesTo(p44.email)[0] ?? "");
      check("M44 a pending app secret expires at 10 minutes (no longer than the email code): confirming after 10 min 1 s → 409 MFA_ENROLLMENT_NOT_STARTED",
        s44.status === 200 && c44.status === 409 && c44.body.error === "MFA_ENROLLMENT_NOT_STARTED", `${c44.status} ${c44.body.error ?? ""}`);

      // ------------------------------------------------------------ M45, M47, M48 IC-3
      fake.reset();
      const x = await start(outsider);
      const xRow = await mfaRow(outsider.userId);
      const xConfirm = await call("POST", "/me/mfa/enroll/confirm", { code: "123456", emailCode: "12345678" }, { token: sess[outsider.userId] });
      check("M45 IC-3: an account outside MFA_PILOT_USER_IDS → 403 MFA_ENROLLMENT_NOT_OPEN at start and at confirm; nothing written, no email",
        x.status === 403 && x.body.error === "MFA_ENROLLMENT_NOT_OPEN" && xConfirm.status === 403 && !xRow && fake.requests.length === 0, `${x.status}/${xConfirm.status} row=${xRow ? "yes" : "none"} resend=${fake.requests.length}`);
      const meIn = await call("GET", "/me/mfa", undefined, { token: sess[pilotB.userId] });
      const meOut = await call("GET", "/me/mfa", undefined, { token: sess[outsider.userId] });
      const meEnabled = await call("GET", "/me/mfa", undefined, { token: sess[pilotA.userId] });
      setPilot([]);
      const empty = await start(pilotB);
      const meEmpty = await call("GET", "/me/mfa", undefined, { token: sess[pilotB.userId] });
      check("M47 IC-3: with MFA_PILOT_USER_IDS empty nobody can start a voluntary enrollment (403), not even a former pilot",
        empty.status === 403 && empty.body.error === "MFA_ENROLLMENT_NOT_OPEN", `${empty.status}`);
      check("M48 IC-3: GET /me/mfa enrollmentOpen is true only for a pilot account without the factor; false outside the list, once enabled, and with the list empty",
        meIn.body.enrollmentOpen === true && meOut.body.enrollmentOpen === false && meEnabled.body.enrollmentOpen === false && meEmpty.body.enrollmentOpen === false,
        `pilot=${meIn.body.enrollmentOpen} outsider=${meOut.body.enrollmentOpen} enabled=${meEnabled.body.enrollmentOpen} empty=${meEmpty.body.enrollmentOpen}`);
    }

    // ------------------------------------------------------------ logs
    const allCodes = fake.delivered.map((d) => codeIn(d.html)).filter(Boolean);
    const keys = fake.requests.map((r) => r.key).filter((k): k is string => !!k);
    const addresses = [...new Set(fake.requests.map((r) => r.to))];
    const leaked = logged.some((l) => [...allCodes, ...keys, ...addresses, password].some((s) => s && l.includes(s)));
    check(`${KEYLESS ? "K5" : "M49"} no log line contains an email code, an Idempotency-Key, an email address or the password`, !leaked, `${logged.length} log lines`);
  } finally {
    server.close();
    await pool.end().catch(() => undefined);
    await db.end();
  }

  out(`\nMFA email reservation, IC-1 and IC-3 (3B-1)${KEYLESS ? " — MFA inactive (no key)" : ""}\n`);
  out("| Check | Result | Detail |\n|---|---|---|");
  for (const r of results) out(`| ${r.check} | ${r.pass ? "PASS" : "FAIL"} | ${r.detail} |`);
  const failedN = results.filter((r) => !r.pass).length;
  out(`\nMFA 3B-1${KEYLESS ? " keyless" : ""}: ${results.length - failedN}/${results.length} PASS`);
  if (failedN) process.exit(1);
}

main().catch((error) => {
  out(`MFA 3B-1 verification failed: ${String((error as Error)?.stack ?? error)}`);
  process.exit(1);
});
