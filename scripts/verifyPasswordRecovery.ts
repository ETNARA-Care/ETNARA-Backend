/**
 * Password recovery by e-mail, end to end over HTTP as app_runtime (synthetic data only).
 *
 * The e-mail provider is replaced inside this process by a fake that records
 * the message and answers after 400 ms (like a real provider), so the check
 * can read the link and measure whether response times reveal an account.
 * Nothing is sent anywhere. Creates its own synthetic agency (.invalid e-mails).
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db>
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import pg from "pg";

const adminUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!adminUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(adminUrl)) throw new Error("Hosted database refused");

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail = "") => results.push({ check: name, pass, detail });

// ---------------------------------------------------------------- fake e-mail provider (in-process only)
const mails: Array<{ to: string; html: string }> = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://api.resend.com/")) {
    const body = JSON.parse(String(init?.body ?? "{}"));
    await new Promise((r) => setTimeout(r, 400));
    mails.push({ to: Array.isArray(body.to) ? body.to[0] : body.to, html: String(body.html ?? "") });
    return new Response(JSON.stringify({ id: randomUUID() }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return realFetch(input as never, init);
}) as typeof fetch;
process.env.RESEND_API_KEY = "test-only-not-a-key";
process.env.ACTIVATION_BASE_URL = "https://app.example.invalid";

// Everything the server logs, to prove no address or token is ever written.
const logged: string[] = [];
const out = (line: string) => process.stdout.write(line + "\n");
for (const level of ["log", "info", "warn", "error"] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => { logged.push(`${level}: ` + args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")); if (level === "error") original(...args); };
}

const linkToken = (html: string) => /\/reset-password\?token=([0-9a-f]{64})/.exec(html)?.[1] ?? null;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

async function main() {
  const db = new pg.Client({ connectionString: adminUrl });
  await db.connect();
  const q = <T extends pg.QueryResultRow = pg.QueryResultRow>(s: string, p: unknown[] = []) => db.query<T>(s, p);
  const runtimePassword = randomBytes(24).toString("hex");
  await q(`ALTER ROLE app_runtime WITH LOGIN PASSWORD '${runtimePassword}'`);
  const u = new URL(adminUrl!); u.username = "app_runtime"; u.password = runtimePassword;
  process.env.DATABASE_URL = u.toString();
  const { hashPassword } = await import("../src/security/password.js");
  const { createApp } = await import("../src/app.js");
  const { pool } = await import("../src/config/db.js");
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const password = randomBytes(18).toString("hex");
  const hash = await hashPassword(password);
  const tag = randomUUID().slice(0, 8);

  // Each section comes from its own client address (the app trusts one proxy hop), so the
  // per-IP limit of one section never decides another section's result.
  let clientIp = "198.51.100.1";
  async function call(method: string, path: string, token: string, body?: Json) {
    const started = performance.now();
    const res = await realFetch(base + path, {
      method, headers: { "Content-Type": "application/json", "X-Forwarded-For": clientIp, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed: Json = {};
    try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = { raw: text }; }
    return { status: res.status, body: parsed, text, ms: performance.now() - started };
  }
  const waitMail = async (to: string, count: number) => {
    for (let i = 0; i < 40 && mails.filter((m) => m.to === to).length < count; i++) await new Promise((r) => setTimeout(r, 50));
    return mails.filter((m) => m.to === to);
  };

  const orgId = (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,'HOME_CARE_AGENCY','active') RETURNING id`, [`PR ${tag}`])).rows[0].id;
  async function person(key: string, roles: string[], status = "active") {
    const email = `pr-${key}-${tag}@example.invalid`;
    const userId = (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,$3) RETURNING id`, [email, hash, status])).rows[0].id;
    const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [userId, orgId])).rows[0].id;
    await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code = ANY($3)`, [m, orgId, roles]);
    return { email, userId };
  }
  const admin = await person("admin", ["ORGANIZATION_ADMIN"]);
  const sup = await person("supervisor", ["SUPERVISOR"]);
  const cg = await person("caregiver", ["WORKER"]);
  const fam = await person("family", ["FAMILY"]);
  const disabled = await person("disabled", ["WORKER"], "disabled");
  const floodUser = await person("flood", ["FAMILY"]);
  const unknown = `pr-nobody-${tag}@example.invalid`;

  try {
    // ------------------------------------------------------------ no enumeration
    const known = await call("POST", "/auth/password-reset/request", "", { email: cg.email });
    const none = await call("POST", "/auth/password-reset/request", "", { email: unknown });
    const off = await call("POST", "/auth/password-reset/request", "", { email: disabled.email });
    const upper = await call("POST", "/auth/password-reset/request", "", { email: `  ${fam.email.toUpperCase()}  ` });
    check("P1 same answer for an account, no account, a disabled account and a differently written address: 200 {ok:true}, byte for byte",
      [known, none, off, upper].every((r) => r.status === 200 && r.text === '{"ok":true}'), [known, none, off, upper].map((r) => `${r.status}:${r.text}`).join(" "));
    const cgMails = await waitMail(cg.email, 1);
    const famMails = await waitMail(fam.email, 1);
    await new Promise((r) => setTimeout(r, 600));
    check("P2 only real, active accounts get an e-mail (none for the unknown or the disabled address)",
      cgMails.length === 1 && famMails.length === 1 && !mails.some((m) => m.to === unknown || m.to === disabled.email), `${mails.map((m) => m.to.split("@")[0]).join(",")}`);
    const t1 = linkToken(cgMails[0]?.html ?? "");
    const stored = (await q<{ token_hash: string; ttl: number }>(`SELECT token_hash, extract(epoch FROM expires_at - created_at)::int AS ttl FROM password_reset_tokens WHERE user_id=$1 AND used_at IS NULL`, [cg.userId])).rows;
    check("P3 the e-mail links to /reset-password with a 64-hex token; only its hash is stored, valid 30 minutes",
      !!t1 && stored.length === 1 && stored[0].token_hash !== t1 && stored[0].ttl === 1800, `link=${!!t1} rows=${stored.length} ttl=${stored[0]?.ttl}`);

    clientIp = "198.51.100.2";
    // Timing: the provider takes 400 ms; the answer must not wait for it (nor for the token).
    const tKnown: number[] = [], tNone: number[] = [];
    for (let i = 0; i < 4; i++) {
      tKnown.push((await call("POST", "/auth/password-reset/request", "", { email: sup.email })).ms);
      tNone.push((await call("POST", "/auth/password-reset/request", "", { email: `pr-ghost${i}-${tag}@example.invalid` })).ms);
    }
    check("P4 response time does not reveal an account (median with account vs without differ < 60 ms; neither waits for the 400 ms provider)",
      Math.abs(median(tKnown) - median(tNone)) < 60 && Math.max(...tKnown, ...tNone) < 300, `known=${median(tKnown).toFixed(0)}ms none=${median(tNone).toFixed(0)}ms max=${Math.max(...tKnown, ...tNone).toFixed(0)}ms`);

    clientIp = "198.51.100.3";
    // ------------------------------------------------------------ confirm: single use, sessions closed
    // O-3B3-1: the controlled reason code each refusal writes to the log (the answer to the user does not change).
    const reasonOf = async (start: number) => {
      await new Promise((r) => setTimeout(r, 20));
      const line = logged.slice(start).find((l) => l.includes("Password reset confirm rejected"));
      return line?.match(/"reason":"([A-Z_]+)"/)?.[1] ?? "none";
    };
    const reasons: Record<string, string> = {};
    const loginCg = await call("POST", "/auth/login", "", { email: cg.email, password });
    const meBefore = await call("GET", "/me", loginCg.body.token);
    let mark = logged.length;
    const shortPw = await call("POST", "/auth/password-reset/confirm", "", { token: t1, password: "corta" });
    reasons.shortPassword = await reasonOf(mark);
    mark = logged.length;
    const badFormat = await call("POST", "/auth/password-reset/confirm", "", { token: "abc", password: `Larga-${randomBytes(8).toString("hex")}` });
    reasons.badTokenFormat = await reasonOf(mark);
    const newPassword = `Nueva-${randomBytes(8).toString("hex")}`;
    mark = logged.length;
    const conf = await call("POST", "/auth/password-reset/confirm", "", { token: t1, password: newPassword });
    await new Promise((r) => setTimeout(r, 20));
    const completed = logged.slice(mark).find((l) => l.includes("Password reset completed")) ?? "";
    const meAfter = await call("GET", "/me", loginCg.body.token);
    const loginNew = await call("POST", "/auth/login", "", { email: cg.email, password: newPassword });
    const loginOld = await call("POST", "/auth/login", "", { email: cg.email, password });
    mark = logged.length;
    const reuse = await call("POST", "/auth/password-reset/confirm", "", { token: t1, password: `Otra-${randomBytes(8).toString("hex")}` });
    reasons.reused = await reasonOf(mark);
    check("P5 a too-short password is refused without spending the link; then the new password works, the old one no longer does",
      shortPw.status === 400 && conf.status === 200 && loginNew.status === 200 && loginOld.status === 401, `short=${shortPw.status} confirm=${conf.status} new=${loginNew.status} old=${loginOld.status}`);
    check("P6 every open session of the account is closed by the change", meBefore.status === 200 && meAfter.status === 401, `${meBefore.status}->${meAfter.status}`);
    check("P7 the link works only once (reuse → 400 INVALID_OR_EXPIRED_RESET_TOKEN)", reuse.status === 400 && reuse.body.error === "INVALID_OR_EXPIRED_RESET_TOKEN", `${reuse.status} ${reuse.body.error}`);

    // ------------------------------------------------------------ expiry, superseded links, garbage
    const famFirst = linkToken(famMails[0].html)!;
    await call("POST", "/auth/password-reset/request", "", { email: fam.email });
    const famSecond = linkToken((await waitMail(fam.email, 2))[1]?.html ?? "")!;
    mark = logged.length;
    const oldLink = await call("POST", "/auth/password-reset/confirm", "", { token: famFirst, password: newPassword });
    reasons.superseded = await reasonOf(mark);
    await q(`UPDATE password_reset_tokens SET expires_at = now() - interval '1 second' WHERE user_id=$1 AND used_at IS NULL`, [fam.userId]);
    mark = logged.length;
    const expired = await call("POST", "/auth/password-reset/confirm", "", { token: famSecond, password: newPassword });
    reasons.expired = await reasonOf(mark);
    mark = logged.length;
    const altered = famSecond.slice(0, 63) + (famSecond.endsWith("a") ? "b" : "a");
    const garbage = await call("POST", "/auth/password-reset/confirm", "", { token: altered, password: newPassword });
    reasons.altered = await reasonOf(mark);
    const famLogin = await call("POST", "/auth/login", "", { email: fam.email, password });
    check("P8 asking again cancels the previous link; an expired link and an altered link (one character changed) are refused the same way; the password is unchanged",
      [oldLink, expired, garbage].every((r) => r.status === 400 && r.body.error === "INVALID_OR_EXPIRED_RESET_TOKEN") && famLogin.status === 200,
      `old=${oldLink.status} expired=${expired.status} altered=${garbage.status} login=${famLogin.status}`);
    check("P12 (O-3B3-1) every refusal logs one controlled reason code while the answer stays generic: PASSWORD_FORMAT, TOKEN_FORMAT, TOKEN_ALREADY_USED, TOKEN_SUPERSEDED, TOKEN_EXPIRED, TOKEN_UNKNOWN",
      reasons.shortPassword === "PASSWORD_FORMAT" && reasons.badTokenFormat === "TOKEN_FORMAT" && reasons.reused === "TOKEN_ALREADY_USED"
        && reasons.superseded === "TOKEN_SUPERSEDED" && reasons.expired === "TOKEN_EXPIRED" && reasons.altered === "TOKEN_UNKNOWN"
        && badFormat.status === 400 && badFormat.body.error === "INVALID_PAYLOAD" && shortPw.body.error === "INVALID_PAYLOAD",
      JSON.stringify(reasons));
    check("P13 (O-3B3-1) a completed reset logs \"Password reset completed\" with the number of sessions closed only, at info level",
      /^info: Password reset completed \{"sessionsRevoked":1\}$/.test(completed), completed.replace(/\d+/g, "n"));

    // O-3B3-1 (GPT, 16-dic): ACCOUNT_INACTIVE and PAYLOAD_FORMAT.
    const inactive = await person("inactive", ["WORKER"]);
    const beforeInactive = mails.filter((m) => m.to === inactive.email).length;
    await call("POST", "/auth/password-reset/request", "", { email: inactive.email });
    const inactiveLink = linkToken((await waitMail(inactive.email, beforeInactive + 1))[beforeInactive]?.html ?? "")!;
    await q(`UPDATE users SET status = 'disabled' WHERE id = $1`, [inactive.userId]);
    mark = logged.length;
    const inactiveTry = await call("POST", "/auth/password-reset/confirm", "", { token: inactiveLink, password: `Inactiva-${randomBytes(8).toString("hex")}` });
    reasons.inactive = await reasonOf(mark);
    const inactiveRow = (await q<{ unused: boolean; same: boolean }>(`SELECT (SELECT used_at IS NULL FROM password_reset_tokens WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1) AS unused,
      (SELECT password_hash = $2 FROM users WHERE id = $1) AS same`, [inactive.userId, hash])).rows[0];
    mark = logged.length;
    const notObject = await call("POST", "/auth/password-reset/confirm", "", [] as unknown as Json);
    reasons.notObject = await reasonOf(mark);
    check("P16 (O-3B3-1) an account disabled after asking: generic 400, code ACCOUNT_INACTIVE, password unchanged and nothing spent (the whole change rolls back); a body that is not an object: generic 400, code PAYLOAD_FORMAT",
      inactiveTry.status === 400 && inactiveTry.body.error === "INVALID_OR_EXPIRED_RESET_TOKEN" && reasons.inactive === "ACCOUNT_INACTIVE" && inactiveRow.unused && inactiveRow.same
        && notObject.status === 400 && notObject.body.error === "INVALID_PAYLOAD" && reasons.notObject === "PAYLOAD_FORMAT",
      `inactive=${inactiveTry.status}/${reasons.inactive} unspent=${inactiveRow.unused} unchanged=${inactiveRow.same}; notObject=${notObject.status}/${reasons.notObject}`);
    // The application ran every query above as app_runtime (DATABASE_URL); these are the grants and policies it used.
    const grants = (await q<{ p: string }>(`SELECT string_agg(privilege_type, ',' ORDER BY privilege_type) AS p FROM information_schema.role_table_grants
      WHERE grantee = 'app_runtime' AND table_name = 'password_reset_tokens'`)).rows[0].p;
    const policies = (await q<{ p: string }>(`SELECT string_agg(policyname || ':' || cmd, ',' ORDER BY policyname) AS p FROM pg_policies WHERE tablename = 'password_reset_tokens'`)).rows[0].p;
    const rls = (await q<{ on: boolean; forced: boolean }>(`SELECT relrowsecurity AS on, relforcerowsecurity AS forced FROM pg_class WHERE relname = 'password_reset_tokens'`)).rows[0];
    check("P17 (O-3B3-1) app_runtime reads the reasons with the permissions it already had: SELECT on password_reset_tokens through the by-hash and own-account RLS policies (no new grant, RLS on); every code above came from the app running as app_runtime",
      /SELECT/.test(grants) && !/DELETE|TRUNCATE/.test(grants) && /password_reset_tokens_hash_lookup:SELECT/.test(policies) && /password_reset_tokens_user_manage:ALL/.test(policies) && rls.on
        && new URL(process.env.DATABASE_URL!).username === "app_runtime",
      `grants=${grants} policies=${policies} rls=${rls.on}/${rls.forced}`);

    clientIp = "198.51.100.4";
    // ------------------------------------------------------------ every portal
    const portals: string[] = [];
    for (const p of [admin, sup, fam]) {
      const before = mails.filter((m) => m.to === p.email).length;
      await call("POST", "/auth/password-reset/request", "", { email: p.email });
      const link = linkToken((await waitMail(p.email, before + 1))[before]?.html ?? "");
      const pw = `Portal-${randomBytes(8).toString("hex")}`;
      const c = link ? await call("POST", "/auth/password-reset/confirm", "", { token: link, password: pw }) : { status: 0 };
      const l = await call("POST", "/auth/login", "", { email: p.email, password: pw });
      portals.push(`${c.status}/${l.status}`);
    }
    check("P9 works for the agency (administrator, supervisor), caregiver (P5) and family portals", portals.every((x) => x === "200/200"), portals.join(" "));

    clientIp = "198.51.100.5";
    // ------------------------------------------------------------ abuse limits (same for every address)
    const flood = `pr-flood-nobody-${tag}@example.invalid`;
    const floodKnown = floodUser.email;
    const a: number[] = [], b: number[] = [];
    for (let i = 0; i < 6; i++) {
      a.push((await call("POST", "/auth/password-reset/request", "", { email: flood })).status);
      b.push((await call("POST", "/auth/password-reset/request", "", { email: floodKnown })).status);
    }
    const stillLogs = await call("POST", "/auth/login", "", { email: floodUser.email, password });
    check("P10 more than 5 requests for one address in 15 min → 429, identical for an account and a non-account; the flood never locks the person's login",
      JSON.stringify(a) === JSON.stringify(b) && a.slice(0, 5).every((s) => s === 200) && a[5] === 429 && stillLogs.status === 200, `${a.join(",")} | ${b.join(",")} login=${stillLogs.status}`);

    // ------------------------------------------------------------ logs
    const everyEmail = [admin, sup, cg, fam, disabled, floodUser].map((p) => p.email).concat(unknown);
    const tokens = mails.map((m) => linkToken(m.html)).filter(Boolean) as string[];
    const leak = logged.some((l) => everyEmail.some((e) => l.toLowerCase().includes(e.toLowerCase())) || tokens.some((t) => l.includes(t)));
    check("P11 no log line contains an e-mail address or a reset token", !leak, `${logged.length} log lines`);
    const skipped = logged.filter((l) => l.includes("Password reset skipped"));
    check("P14 (O-3B3-2) \"Password reset skipped\" (no account, inactive, no address) is logged at info level, not as an error",
      skipped.length > 0 && skipped.every((l) => l.startsWith("info: ")), `${skipped.length} lines, levels=${[...new Set(skipped.map((l) => l.split(":")[0]))].join(",")}`);
    const passwords = [password, newPassword];
    const pwLeak = logged.some((l) => passwords.some((x) => l.includes(x)) || /token=|reset-password\?/.test(l));
    check("P15 no log line contains a password or a reset link", !pwLeak, `${logged.length} log lines`);
    const ids = [admin, sup, cg, fam, disabled, floodUser, inactive].map((p) => p.userId).concat(orgId);
    const idLeak = logged.filter((l) => ids.some((id) => l.includes(id)) || /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(l));
    check("P18 (O-3B3-1) no log line contains an account, user or organization identifier (no UUID at all)", idLeak.length === 0, `${logged.length} log lines, ${idLeak.length} with an id`);
  } finally {
    server.close();
    await pool.end().catch(() => undefined);
    await db.end();
  }

  out("\nPassword recovery by e-mail\n");
  out("| Check | Result | Detail |\n|---|---|---|");
  for (const r of results) out(`| ${r.check} | ${r.pass ? "PASS" : "FAIL"} | ${r.detail} |`);
  const failed = results.filter((r) => !r.pass).length;
  out(`\nPassword recovery: ${results.length - failed}/${results.length} PASS`);
  if (failed) process.exit(1);
}

main().catch((error) => {
  out(`Password recovery verification failed: ${String((error as Error)?.stack ?? error)}`);
  process.exit(1);
});
