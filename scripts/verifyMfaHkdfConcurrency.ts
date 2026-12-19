/**
 * M1 (3B1-HKDF) and M2 (3B1-CONC) on the second-factor email code, end to end over HTTP as app_runtime.
 * Synthetic data only (.invalid addresses, random passwords, throwaway MFA key generated in process and never printed).
 * Resend is SIMULATED in process (same fake as verifyMfaEmailReservation.ts): nothing is sent anywhere.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> npx tsx scripts/verifyMfaHkdfConcurrency.ts
 *
 * Output: check names, PASS/FAIL and counts. Never codes, secrets, keys, tokens, addresses or passwords.
 */
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";

import type { AddressInfo } from "node:net";
import pg from "pg";

const adminUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!adminUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(adminUrl)) throw new Error("Hosted database refused");

const KEYLESS = process.argv.includes("--before");  // --before: same checks on the code BEFORE this change (expected to fail M2)
// 3B-P: TOTP is off by default (D-PK1); this suite covers the TOTP code path, so it runs with the flag on.
process.env.MFA_TOTP_ENABLED = "on";
process.env.MFA_EMAIL_TRANSPORT = "resend";
process.env.RESEND_API_KEY = `test-${randomBytes(8).toString("hex")}`;
process.env.MFA_PILOT_USER_IDS = "";
// Throwaway key generated here and never printed.
process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString("base64");
process.env.MFA_ENFORCEMENT = "on";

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
  const { parseMfaKey } = await import("../src/security/mfaSecretBox.js");
  const { env } = await import("../src/config/env.js");
  const { createApp } = await import("../src/app.js");
  const { pool } = await import("../src/config/db.js");
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const password = `Lab-${randomBytes(12).toString("hex")}`;
  const hash = await hashPassword(password);
  const tag = randomUUID().slice(0, 8);
  let ipn = 0;
  const nextIp = () => { ipn++; return `10.78.${(ipn >> 8) & 255}.${ipn & 255}`; };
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
  const orgId = (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,'HOME_CARE_AGENCY','active') RETURNING id`, [`MFA M12 ${tag}`])).rows[0].id;
  async function person(key: string) {
    const email = `mfa-m12-${key}-${tag}@example.invalid`;
    const userId = (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active') RETURNING id`, [email, hash])).rows[0].id;
    const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [userId, orgId])).rows[0].id;
    await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code = 'WORKER'`, [m, orgId]);
    return { email, userId };
  }
  const row = async (userId: string) => (await q<{ h: string | null; attempts: number; nonce: string | null }>(
    `SELECT email_code_hash AS h, email_code_attempts AS attempts, (date_part('epoch', email_code_expires_at) * 1000)::bigint::text AS nonce FROM user_mfa WHERE user_id=$1`, [userId])).rows[0];

  try {
    const people = { h: await person("h"), l: await person("l"), r: await person("r"), c: await person("c"), w: await person("w") };
    (env as { MFA_PILOT_USER_IDS: string }).MFA_PILOT_USER_IDS = Object.values(people).map((p) => p.userId).join(",");
    const sess: Record<string, string> = {};
    for (const p of Object.values(people)) sess[p.userId] = (await call("POST", "/auth/login", { email: p.email, password })).body.token;
    const start = (p: { userId: string }) => call("POST", "/me/mfa/enroll/start", { password }, { token: sess[p.userId] });
    const confirm = (p: { userId: string }, secret: string, emailCode: string) => call("POST", "/me/mfa/enroll/confirm", { code: totpAt(secret), emailCode }, { token: sess[p.userId] });
    const key = parseMfaKey(process.env.MFA_ENCRYPTION_KEY)!;
    const plainV1 = (userId: string, code: string) => createHash("sha256").update(`etnara-mfa-email:${userId}:${code}`).digest("hex");

    // ------------------------------------------------------------ M1 · 3B1-HKDF
    fake.reset();
    const hs = await start(people.h);
    const hCode = codesTo(people.h.email)[0] ?? "";
    const hRow = await row(people.h.userId);
    const v1Sub = createHmac("sha256", key).update("etnara-mfa-email-code-v1").digest();
    const v1Code = String(createHmac("sha256", v1Sub).update(`code:${people.h.userId}:${hRow.nonce}`).digest().readBigUInt64BE(0) % 100_000_000n).padStart(8, "0");
    const v1Idem = `mfa-code/${createHmac("sha256", v1Sub).update(`idem:${people.h.userId}:${hRow.nonce}`).digest("hex").slice(0, 40)}`;
    const idem = fake.requests[0]?.key ?? "";
    check("H1 the stored value is a keyed hash with the v2 prefix: not the previous plain SHA-256 of the code, and not computable without the key",
      hs.status === 200 && /^\d{8}$/.test(hCode) && /^v2:[0-9a-f]{64}$/.test(hRow.h ?? "") && hRow.h !== plainV1(people.h.userId, hCode) && !(hRow.h ?? "").includes(plainV1(people.h.userId, hCode)),
      `${hs.status} format=${(hRow.h ?? "").slice(0, 3)}`);
    check("H2 the code and its Idempotency-Key come from HKDF subkeys: both differ from the previous HMAC derivation with the same key and nonce",
      hCode !== v1Code && /^mfa-code\/[0-9a-f]{40}$/.test(idem) && idem !== v1Idem, `codeDiffers=${hCode !== v1Code} keyDiffers=${idem !== v1Idem}`);
    const hOk = await confirm(people.h, String(hs.body.secret), hCode);
    check("H3 the emailed code turns the second factor on (end to end with the new derivation and hash)",
      hOk.status === 200 && Array.isArray(hOk.body.recoveryCodes), `${hOk.status}`);

    fake.reset();
    const ls = await start(people.l);
    const lCode = codesTo(people.l.email)[0] ?? "";
    // A pending code stored by the previous version: plain SHA-256, same code, still inside its 10 minutes.
    await q(`UPDATE user_mfa SET email_code_hash = $2 WHERE user_id = $1`, [people.l.userId, plainV1(people.l.userId, lCode)]);
    const lOld = await confirm(people.l, String(ls.body.secret), lCode);
    const lAfter = await row(people.l.userId);
    fake.queue = ["ok"];
    const ls2 = await start(people.l);
    const lCode2 = codesTo(people.l.email).at(-1) ?? "";
    const lOk = await confirm(people.l, String(ls2.body.secret), lCode2);
    check("H4 transition: a pending code stored by the previous version is never accepted (MFA_EMAIL_CODE_EXPIRED, enrollment not turned on); a new start sends a new code that works",
      lOld.status >= 400 && lOld.body.error === "MFA_EMAIL_CODE_EXPIRED" && lAfter.h === plainV1(people.l.userId, lCode) && ls2.status === 200 && codesTo(people.l.email).length === 2 && lOk.status === 200,
      `old=${lOld.status}/${lOld.body.error} newStart=${ls2.status} sent=${codesTo(people.l.email).length} new=${lOk.status}`);

    // ------------------------------------------------------------ M2 · 3B1-CONC
    // Control (no race): a definitive rejection still releases the reservation at once (M24 unchanged).
    fake.reset(); fake.queue = ["422"];
    const c0 = await start(people.c);
    const c0Row = await row(people.c.userId);
    check("C0 control without concurrency: a definitive rejection (422) still answers 503 and releases the reservation (M24 unchanged)",
      c0.status === 503 && c0.body.error === "MFA_EMAIL_UNAVAILABLE" && c0Row.h === null, `${c0.status} hash=${c0Row.h === null ? "null" : "set"}`);

    // Race: request A reserves a new code; its send waits 1.5 s and is then rejected (422). Meanwhile request B
    // (within 60 s) re-sends the SAME code and Resend delivers it. A must not release the code B delivered.
    fake.reset(); fake.queue = [{ delayMs: 1500, then: "422" }, "ok"];
    const a = start(people.r);
    await wait(400);
    const b = await start(people.r);
    const aRes = await a;
    const rRow = await row(people.r.userId);
    const delivered = codesTo(people.r.email);
    const rOk = delivered.length === 1 ? await confirm(people.r, String(b.body.secret), delivered[0]) : { status: 0, body: {} as Json };
    check("C1 3B1-CONC: a first request whose send is rejected does not release a code that a concurrent re-send delivered; the first answers \"unconfirmed\" (not 503)",
      b.status === 200 && b.body.emailDelivery === "sent" && aRes.status === 200 && aRes.body.emailDelivery === "unconfirmed" && /^v2:/.test(rRow.h ?? ""),
      `A=${aRes.status}/${aRes.body.emailDelivery ?? aRes.body.error} B=${b.status}/${b.body.emailDelivery} hash=${rRow.h ? "kept" : "released"}`);
    check("C2 the code that reached the mailbox through the concurrent request turns the second factor on",
      delivered.length === 1 && rOk.status === 200 && Array.isArray(rOk.body.recoveryCodes), `delivered=${delivered.length} confirm=${rOk.status}`);

    // Race with a failed attempt in between: the attempt is counted and kept (no reset of the attempt limit by a release).
    fake.reset(); fake.queue = [{ delayMs: 1500, then: "422" }];
    const w = start(people.w);
    await wait(400);
    const wrong = await confirm(people.w, "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "00000000");
    const wRes = await w;
    const wRow = await row(people.w.userId);
    check("C3 a failed attempt made while the first send is pending moves the row: the rejected send keeps the code and its attempt count (no silent reset), answers \"unconfirmed\"",
      wrong.status >= 400 && wRes.status === 200 && wRes.body.emailDelivery === "unconfirmed" && /^v2:/.test(wRow.h ?? "") && wRow.attempts >= 1,
      `wrong=${wrong.status} A=${wRes.status}/${wRes.body.emailDelivery ?? wRes.body.error} attempts=${wRow.attempts}`);

    // ------------------------------------------------------------ logs
    const allCodes = fake.delivered.map((d) => codeIn(d.html)).filter(Boolean);
    const keys = fake.requests.map((r) => r.key).filter((k): k is string => !!k);
    const addresses = [...new Set(fake.requests.map((r) => r.to))];
    const leaked = logged.some((l) => [...allCodes, ...keys, ...addresses, password, process.env.MFA_ENCRYPTION_KEY ?? "x"].some((s) => s && l.includes(s)));
    check("L1 no log line contains an email code, an Idempotency-Key, an email address, the password or the MFA key", !leaked, `${logged.length} log lines`);
  } finally {
    server.close();
    await pool.end().catch(() => undefined);
    await db.end();
  }

  out(`\nMFA M1 (3B1-HKDF) and M2 (3B1-CONC)${KEYLESS ? " — code BEFORE the change" : ""}\n`);
  out("| Check | Result | Detail |\n|---|---|---|");
  for (const r of results) out(`| ${r.check} | ${r.pass ? "PASS" : "FAIL"} | ${r.detail} |`);
  const failedN = results.filter((r) => !r.pass).length;
  out(`\nMFA M1/M2: ${results.length - failedN}/${results.length} PASS`);
  if (failedN) process.exit(1);
}

main().catch((error) => {
  out(`MFA M1/M2 verification failed: ${String((error as Error)?.stack ?? error)}`);
  process.exit(1);
});
