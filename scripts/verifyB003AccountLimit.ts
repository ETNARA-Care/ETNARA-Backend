/**
 * L3 / DUET-B-003: the persistent login limit counts per ACCOUNT, not per typed identifier.
 * Disposable database and synthetic data (.invalid); nothing leaves the machine.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<fresh db> npx tsx scripts/verifyB003AccountLimit.ts
 *
 * Output: the name of each check and PASS/FAIL. Never passwords, tokens or addresses.
 */
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";

const adminUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!adminUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(adminUrl)) throw new Error("Hosted database refused");
process.env.MFA_ENFORCEMENT = "off";
process.env.AUTH_PERSISTENT_LIMITS = "on";
process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString("base64");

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

  const { hashPassword } = await import("../src/security/password.js");
  const { login } = await import("../src/modules/auth/auth.service.js");
  const { LoginDelayError, resetWaitCacheForTests, ACCOUNT_THRESHOLD } = await import("../src/modules/auth/persistentLimits.js");

  const tag = randomUUID().slice(0, 8);
  const password = `Lab-${randomBytes(12).toString("hex")}`;
  const hash = await hashPassword(password);
  const mk = async (email: string, phone: string | null) =>
    (await q<{ id: string }>(`INSERT INTO users (email, phone, password_hash, status) VALUES ($1, $2, $3, 'active') RETURNING id`, [email, phone, hash])).rows[0].id;
  const email = `b003-${tag}@example.invalid`;
  const phone = `+1787555${String(Math.floor(Math.random() * 9000) + 1000)}`;
  await mk(email, phone);
  const otherEmail = `b003-other-${tag}@example.invalid`;
  await mk(otherEmail, null);

  type Outcome = "ok" | "401" | "429";
  const attempt = async (identifier: string, pw: string, device?: string): Promise<{ outcome: Outcome; deviceToken?: string }> => {
    try {
      const r = await login(identifier, pw, {}, device);
      return { outcome: "ok", deviceToken: r.kind === "session" ? r.deviceToken : undefined };
    } catch (e) {
      if (e instanceof LoginDelayError) return { outcome: "429" };
      return { outcome: "401" };
    }
  };
  const wrong = () => `wrong-${randomBytes(6).toString("hex")}`;

  // A recognized device for the owner (a full login before the attack).
  const first = await attempt(email, password);
  check("B003-0 the owner logs in and receives a recognized-device token", first.outcome === "ok" && typeof first.deviceToken === "string");

  // 1) Failures through the EMAIL fill the budget of the PHONE too (before: each identifier had its own budget).
  for (let i = 0; i < ACCOUNT_THRESHOLD + 2; i++) await attempt(email, wrong());
  const shared = (await q<{ f: number }>(`SELECT failures f FROM auth_failure_counters WHERE key_hash LIKE 'acct:%' ORDER BY failures`)).rows.map((r) => r.f);
  check("B003-1a failures through the email are counted on BOTH identifiers of the account (email and phone)", shared.length === 2 && shared.every((f) => f >= ACCOUNT_THRESHOLD), `counters=${JSON.stringify(shared)}`);
  resetWaitCacheForTests();
  const byPhone = await attempt(phone, wrong());
  check("B003-1 after the threshold through the email, the first failure through the phone waits (429)", byPhone.outcome === "429", `got=${byPhone.outcome}`);
  // 2) The owner is not locked out: on the recognized device the correct password still opens a session.
  const owner = await attempt(phone, password, first.deviceToken);
  check("B003-2 the correct password from the owner's recognized device is never rejected", owner.outcome === "ok", `got=${owner.outcome}`);

  // 3) An unrelated account is not affected.
  resetWaitCacheForTests();
  const other = await attempt(otherEmail, password);
  check("B003-3 another account is not slowed down", other.outcome === "ok", `got=${other.outcome}`);

  // 4) A non-existent identifier still counts only for itself, and costs the same single statement.
  await q(`SELECT pg_stat_statements_reset()`).catch(() => undefined);
  const before = Number((await q<{ n: string }>(`SELECT count(*) n FROM auth_failure_counters`)).rows[0].n);
  await attempt(`ghost-${tag}@example.invalid`, wrong());
  const after = Number((await q<{ n: string }>(`SELECT count(*) n FROM auth_failure_counters`)).rows[0].n);
  check("B003-4 a non-existent identifier adds exactly one counter (its own)", after - before === 1, `delta=${after - before}`);

  // 5) Keys are hashed: no address or phone in clear in the table.
  const clear = (await q<{ n: string }>(`SELECT count(*) n FROM auth_failure_counters WHERE key_hash ILIKE $1 OR key_hash LIKE $2`, [`%${tag}%`, `%${phone.slice(1)}%`])).rows[0].n;
  check("B003-5 no identifier stored in clear", Number(clear) === 0);

  await db.end();
}

main()
  .then(() => {
    for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"} ${r.check}${r.detail ? ` (${r.detail})` : ""}`);
    const failed = results.filter((r) => !r.pass).length;
    console.log(`${results.length - failed}/${results.length} passed`);
    process.exit(failed ? 1 : 0);
  })
  .catch((e) => { console.error("FAIL", (e as Error).name, (e as Error).message); process.exit(1); });
