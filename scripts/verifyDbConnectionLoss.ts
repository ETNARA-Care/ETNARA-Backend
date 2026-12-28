/**
 * DUET-N-001 — the backend stays up when PostgreSQL closes a connection that is in use.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> npx tsx scripts/verifyDbConnectionLoss.ts
 *
 * The real application (createApp, the real pool of src/config/db.ts, connected as app_runtime) runs in a child process,
 * one per scenario. This process cuts one connection with pg_terminate_backend, as a database restart would, and looks
 * at the child from outside. The negative control removes the per-client listener, which is exactly db.ts before the
 * fix: the same cuts must end the process. No personal data; only transactions without writes and unknown e-mails.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { assertDisposableDatabase } from "./lib/disposableDatabase.js";

const POOL_MAX = 4;
const STEP_TIMEOUT_MS = 20_000;
type Work = "transaction" | "query" | "raw";
type Command = { cmd: "open"; id: string; work: Work } | { cmd: "resume"; id: string } | { cmd: "probe"; id: string } | { cmd: "close"; id: string };
type Reply = { id: string; event: string; pid?: number; xid?: string; outcome?: string; port?: number; pids?: number[]; answer?: number; total?: number; waiting?: number; closeMs?: number };

// ------------------------------------------------------------------------------------------------ child: the backend
async function child(): Promise<void> {
  const { sql } = await import("kysely");
  const { acquireRawClient, closeDb, pool } = await import("../src/config/db.js");
  if (process.env.N001_WITHOUT_FIX === "true") pool.removeAllListeners("connect");
  const { withLoginLookupContext } = await import("../src/context/tenantContext.js");
  const { createApp } = await import("../src/app.js");
  const send = (reply: Reply) => { process.send?.(reply); };
  const resume = new Map<string, () => void>();
  const INFO = "SELECT pg_backend_pid() AS pid, pg_current_xact_id()::text AS xid";

  async function open(id: string, work: Work): Promise<void> {
    const pause = new Promise<void>((resolve) => { resume.set(id, resolve); });
    if (work === "raw") {
      const client = await acquireRawClient();
      try {
        await client.query("BEGIN");
        const info = (await client.query<{ pid: number; xid: string }>(INFO)).rows[0];
        send({ id, event: "ready", pid: info.pid, xid: info.xid });
        await pause;
        await client.query("SELECT 1");
        await client.query("COMMIT");
      } finally { client.release(); }
      return;
    }
    await withLoginLookupContext("nobody@n001.invalid", async (trx) => {
      const info = (await sql<{ pid: number; xid: string }>`SELECT pg_backend_pid() AS pid, pg_current_xact_id()::text AS xid`.execute(trx)).rows[0];
      send({ id, event: "ready", pid: info.pid, xid: info.xid });
      if (work === "query") await sql`SELECT pg_sleep(120)`.execute(trx);
      else { await pause; await sql`SELECT 1`.execute(trx); }
    });
  }

  const server = createApp().listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => { server.once("listening", () => resolve()); });

  process.on("message", (message) => {
    const m = message as Command;
    if (m.cmd === "open") {
      open(m.id, m.work).then(
        () => send({ id: m.id, event: "settled", outcome: "committed" }),
        (e: unknown) => send({ id: m.id, event: "settled", outcome: `rejected: ${(e as Error)?.name ?? "Error"}` }));
    } else if (m.cmd === "resume") {
      resume.get(m.id)?.();
    } else if (m.cmd === "probe") {
      // More simultaneous queries than connections: every client of the pool gets used.
      Promise.all(Array.from({ length: POOL_MAX * 3 }, () => pool.query<{ pid: number; answer: number }>("SELECT pg_backend_pid() AS pid, 42 AS answer, pg_sleep(0.05)"))).then(
        (rs) => send({ id: m.id, event: "probed", pids: [...new Set(rs.map((r) => r.rows[0].pid))], answer: rs[0].rows[0].answer, total: pool.totalCount, waiting: pool.waitingCount }),
        (e: unknown) => send({ id: m.id, event: "probed", outcome: `rejected: ${(e as Error)?.name ?? "Error"}` }));
    } else {
      // Orderly shutdown WITHOUT process.exit(): if a lost connection left anything pending, the process would hang.
      const t0 = Date.now();
      server.close();
      server.closeAllConnections();
      closeDb().then(
        () => { send({ id: m.id, event: "closed", closeMs: Date.now() - t0 }); process.disconnect?.(); },
        () => { process.exitCode = 3; process.disconnect?.(); });
    }
  });
  send({ id: "app", event: "listening", port: (server.address() as AddressInfo).port });
}

// ------------------------------------------------------------------------------------------- parent: cuts and checks
class Backend {
  private readonly replies: Reply[] = [];
  private readonly wakeups = new Set<() => void>();
  private constructor(private readonly proc: ChildProcess) {}
  output = "";
  exit: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  base = "";

  static async start(databaseUrl: string, withoutFix: boolean): Promise<Backend> {
    const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: databaseUrl, PGPOOL_MAX: String(POOL_MAX), NODE_ENV: "test", N001_WITHOUT_FIX: String(withoutFix) };
    delete env.MIGRATIONS_DATABASE_URL;
    const proc = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "child"], { env, stdio: ["ignore", "pipe", "pipe", "ipc"] });
    const b = new Backend(proc);
    const wake = () => { for (const w of [...b.wakeups]) w(); };
    proc.stdout?.on("data", (d: Buffer) => { b.output += d.toString("utf8"); });
    proc.stderr?.on("data", (d: Buffer) => { b.output += d.toString("utf8"); });
    proc.on("message", (m) => { b.replies.push(m as Reply); wake(); });
    proc.on("close", (code, signal) => { b.exit = { code, signal }; wake(); });
    const listening = await b.reply("app", "listening", 60_000);
    if (!listening?.port) { b.kill(); throw new Error(`the backend did not start: ${b.output.slice(-600)}`); }
    b.base = `http://127.0.0.1:${listening.port}`;
    return b;
  }
  /** Waits for a condition; gives up at once if the process ends, or after the time limit. */
  private async until<T>(get: () => T | undefined, ms: number, alsoAfterExit = false): Promise<T | undefined> {
    const limit = Date.now() + ms;
    for (;;) {
      const value = get();
      if (value !== undefined) return value;
      if ((this.exit && !alsoAfterExit) || Date.now() >= limit) return undefined;
      await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(timer); this.wakeups.delete(done); resolve(); };
        const timer = setTimeout(done, Math.max(1, limit - Date.now()));
        this.wakeups.add(done);
      });
    }
  }
  reply(id: string, event: string, ms = STEP_TIMEOUT_MS): Promise<Reply | undefined> {
    return this.until(() => this.replies.find((r) => r.id === id && r.event === event), ms);
  }
  command(c: Command): void { if (!this.exit && this.proc.connected) this.proc.send(c, () => undefined); }
  exited(ms: number) { return this.until(() => this.exit ?? undefined, ms, true); }
  kill(): void { if (!this.exit) this.proc.kill("SIGKILL"); }
  async http(method: string, path: string, body?: unknown): Promise<{ status: number; error?: string }> {
    try {
      const res = await fetch(this.base + path, {
        method, signal: AbortSignal.timeout(STEP_TIMEOUT_MS),
        headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined,
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      return { status: res.status, error: json.error };
    } catch { return { status: 0 }; }
  }
}

const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail: string) => { results.push({ check: name, pass, detail }); };
const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

async function main(): Promise<void> {
  const adminUrl = process.env.MIGRATIONS_DATABASE_URL;
  assertDisposableDatabase(adminUrl);
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  const password = randomBytes(24).toString("hex");
  await admin.query(`ALTER ROLE app_runtime WITH LOGIN PASSWORD '${password}'`);
  const url = new URL(adminUrl!); url.username = "app_runtime"; url.password = password;
  const databaseUrl = url.toString();
  const emails: string[] = [];
  const login = (b: Backend) => {
    const email = `n001-${randomUUID()}@example.invalid`; emails.push(email);
    return b.http("POST", "/auth/login", { email, password: "not-a-real-password" });
  };
  const alive = async (pid: number) => (await admin.query("SELECT 1 FROM pg_stat_activity WHERE pid = $1", [pid])).rowCount === 1;
  async function cut(pid: number): Promise<boolean> {
    await admin.query("SELECT pg_terminate_backend($1)", [pid]);
    for (let i = 0; i < 100; i++) { if (!(await alive(pid))) { await sleep(300); return true; } await sleep(50); }
    return false;
  }
  const status = async (xid: string) => (await admin.query<{ s: string | null }>("SELECT pg_xact_status($1::xid8) AS s", [xid])).rows[0].s;

  /** What must hold after every cut with the fix: same process, new requests answered, dead client gone, quiet logs, clean exit. */
  async function healthy(b: Backend, deadPid: number): Promise<{ ok: boolean; detail: string }> {
    const health = await b.http("GET", "/health");
    const after = await login(b);
    b.command({ cmd: "probe", id: "probe" });
    const probe = await b.reply("probe", "probed");
    const reused = !probe?.pids || probe.pids.includes(deadPid);
    const secrets = [password, databaseUrl, "postgres://", url.host, "terminating connection", "nobody@n001.invalid", ...emails].filter((x) => b.output.includes(x)).length;
    const logged = (b.output.match(/PostgreSQL client error/g) ?? []).length;
    const unhandled = b.output.includes("Unhandled 'error' event");
    b.command({ cmd: "close", id: "close" });
    const closed = await b.reply("close", "closed");
    const exit = await b.exited(STEP_TIMEOUT_MS);
    b.kill();
    const ok = health.status === 200 && after.status === 401 && after.error === "INVALID_CREDENTIALS" && probe?.answer === 42 && !reused
      && (probe.total ?? 99) <= POOL_MAX && probe.waiting === 0 && secrets === 0 && logged >= 1 && !unhandled && exit?.code === 0 && exit.signal === null;
    return { ok, detail: `health=${health.status} newLogin=${after.status} SELECT=${probe?.answer} deadClientReused=${reused} poolTotal=${probe?.total} waiting=${probe?.waiting} logged=${logged} secretsInLog=${secrets} closeDb=${closed?.closeMs}ms exit=${exit?.code ?? null}/${exit?.signal ?? null}` };
  }
  const crashed = async (b: Backend) => {
    const exit = await b.exited(STEP_TIMEOUT_MS);
    const unhandled = b.output.includes("Unhandled 'error' event");
    b.kill();
    return { ok: exit?.code === 1 && unhandled, detail: `exit=${exit?.code ?? null}/${exit?.signal ?? null} unhandledErrorEvent=${unhandled}` };
  };

  /** One piece of work is cut while another transaction of the same process is open. */
  async function cutWork(name: string, work: Work, withoutFix: boolean): Promise<void> {
    const b = await Backend.start(databaseUrl, withoutFix);
    try {
      b.command({ cmd: "open", id: "victim", work });
      b.command({ cmd: "open", id: "other", work: "transaction" });
      const victim = await b.reply("victim", "ready"); const other = await b.reply("other", "ready");
      if (!victim?.pid || !victim.xid || !other?.xid) { check(name, false, `setup failed: ${b.output.slice(-300)}`); return; }
      if (work === "query") await sleep(300); // pg_sleep is running
      const running = (await admin.query<{ state: string }>("SELECT state FROM pg_stat_activity WHERE pid = $1", [victim.pid])).rows[0]?.state;
      const stateOk = running === (work === "query" ? "active" : "idle in transaction");
      const gone = await cut(victim.pid);
      if (withoutFix) { const c = await crashed(b); check(name, stateOk && gone && c.ok, `before="${running}" ${c.detail}`); return; }
      b.command({ cmd: "resume", id: "victim" });
      const v = await b.reply("victim", "settled");
      b.command({ cmd: "resume", id: "other" });
      const o = await b.reply("other", "settled");
      const vs = await status(victim.xid); const os = await status(other.xid);
      const h = await healthy(b, victim.pid);
      check(name, stateOk && gone && !!v?.outcome?.startsWith("rejected") && vs === "aborted" && o?.outcome === "committed" && os === "committed" && h.ok,
        `before="${running}" affected=${v?.outcome}/${vs} other=${o?.outcome}/${os} ${h.detail}`);
    } finally { b.kill(); }
  }

  /** A real request (POST /auth/login) waits for a lock on users; its connection is cut. */
  async function cutHttp(name: string, withoutFix: boolean): Promise<void> {
    const b = await Backend.start(databaseUrl, withoutFix);
    const blocker = new pg.Client({ connectionString: adminUrl });
    await blocker.connect();
    try {
      await blocker.query("BEGIN"); await blocker.query("LOCK TABLE users IN ACCESS EXCLUSIVE MODE");
      const affected = login(b);
      let pid: number | undefined;
      for (let i = 0; i < 100 && !pid; i++) {
        pid = (await admin.query<{ pid: number }>("SELECT pid FROM pg_stat_activity WHERE usename = 'app_runtime' AND datname = current_database() AND wait_event_type = 'Lock' LIMIT 1")).rows[0]?.pid;
        if (!pid) await sleep(50);
      }
      if (!pid) { check(name, false, "setup failed: the request never reached the database"); return; }
      const gone = await cut(pid);
      const res = await affected;
      await blocker.query("ROLLBACK");
      if (withoutFix) { const c = await crashed(b); check(name, gone && res.status === 0 && c.ok, `request=${res.status || "no answer"} ${c.detail}`); return; }
      const h = await healthy(b, pid);
      check(name, gone && res.status === 500 && res.error === "INTERNAL_ERROR" && h.ok, `request=${res.status} ${res.error} ${h.detail}`);
    } finally { b.kill(); await blocker.end().catch(() => undefined); }
  }

  /** Reference: an idle client was already covered by pool.on("error"). */
  async function cutIdle(name: string): Promise<void> {
    const b = await Backend.start(databaseUrl, false);
    try {
      b.command({ cmd: "open", id: "warm", work: "transaction" });
      const warm = await b.reply("warm", "ready");
      b.command({ cmd: "resume", id: "warm" });
      await b.reply("warm", "settled");
      if (!warm?.pid) { check(name, false, "setup failed"); return; }
      const gone = await cut(warm.pid);
      const h = await healthy(b, warm.pid);
      check(name, gone && h.ok, h.detail);
    } finally { b.kill(); }
  }

  try {
    await cutIdle("N1 an idle client is cut: the process stays up");
    await cutWork("N2 a transaction between two queries is cut: only it fails, the other transaction commits", "transaction", false);
    await cutWork("N3 a query in flight is cut: only it fails, the other transaction commits", "query", false);
    await cutWork("N4 a raw client (acquireRawClient) inside BEGIN is cut: only it fails, the other transaction commits", "raw", false);
    await cutHttp("N5 POST /auth/login is cut while it waits for the database: that request answers 500, the next one works", false);
    await cutWork("C1 negative control, without the fix: cut between two queries ends the process", "transaction", true);
    await cutWork("C2 negative control, without the fix: cut with a query in flight ends the process", "query", true);
    await cutHttp("C3 negative control, without the fix: cutting one HTTP request ends the process", true);
  } finally { await admin.end(); }

  for (const r of results) console.log(`| ${r.check} | ${r.pass ? "PASS" : "FAIL"} | ${r.detail} |`);
  const passed = results.filter((r) => r.pass).length;
  console.log(`DUET-N-001 connection loss: ${passed}/${results.length} ${passed === results.length && passed === 8 ? "PASS" : "FAIL"}`);
  if (passed !== 8 || results.length !== 8) process.exitCode = 1;
}

if (process.argv[2] === "child") child().catch((e: unknown) => { console.error("child failed", (e as Error)?.name); process.exit(2); });
else main().catch((e: unknown) => { console.error("DUET-N-001 verification failed:", (e as Error)?.message); process.exit(1); });
