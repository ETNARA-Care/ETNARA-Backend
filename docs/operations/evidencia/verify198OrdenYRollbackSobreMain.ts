/* Validación local (no forma parte del PR): orden de producción 211→198 y rollback de 198 sobre el esquema de main. */
import pg from "pg";
import { mkdtempSync, copyFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { applyPendingMigrations } from "/home/claude/etnara-care/etnara-backend/scripts/lib/runMigrations";
const ROOT = "/home/claude/etnara-care/etnara-backend";
const ALL = join(ROOT, "migrations");
const REFERENCE = new Set<string>();
const adminUrl = process.env.MIGRATIONS_DATABASE_URL!;
const results: Array<{ name: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail = "") => results.push({ name, pass, detail });
const quiet = async <T>(fn: () => Promise<T>) => { const log = console.log; console.log = () => undefined; try { return await fn(); } finally { console.log = log; } };
async function main() {
  const tag = randomUUID().slice(0, 8);
  const server = new pg.Client({ connectionString: adminUrl }); await server.connect();
  const dir = (keep: (f: string) => boolean) => { const d = mkdtempSync(join(tmpdir(), "etnara-ord-")); for (const f of readdirSync(ALL).filter((f) => /^\d{3}_.*\.sql$/.test(f) && keep(f))) copyFileSync(join(ALL, f), join(d, f)); return d; };
  const files = readdirSync(ALL).filter((f) => /^\d{3}_.*\.sql$/.test(f));
  const sin198 = dir((f) => !f.startsWith("198_")), todo = dir(() => true);
  const dbs: string[] = [];
  const newDb = async (s: string) => { const name = `etnara_ord_${s}_${tag}`; await server.query(`CREATE DATABASE ${name}`); dbs.push(name); const u = new URL(adminUrl); u.pathname = `/${name}`; const c = new pg.Client({ connectionString: u.toString() }); c.on("error", () => undefined); await c.connect(); return c; };
  const migrate = (c: pg.Client, d: string) => quiet(() => applyPendingMigrations(c, d));
  const snapshot = async (c: pg.Client) => JSON.stringify((await c.query(`
    SELECT 'table:'||c.relname||':rls='||c.relrowsecurity AS k FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r'
    UNION ALL SELECT 'col:'||table_name||':'||column_name||':'||data_type||':'||is_nullable||':'||coalesce(column_default,'') FROM information_schema.columns WHERE table_schema='public'
    UNION ALL SELECT 'con:'||conrelid::regclass||':'||conname||':'||pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace='public'::regnamespace
    UNION ALL SELECT 'idx:'||indexname||':'||indexdef FROM pg_indexes WHERE schemaname='public'
    UNION ALL SELECT 'fn:'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||'):definer='||p.prosecdef||':'||md5(pg_get_functiondef(p.oid)) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prokind='f'
    UNION ALL SELECT 'fngrant:'||routine_name||':'||grantee FROM information_schema.routine_privileges WHERE routine_schema='public' AND grantee IN ('app_runtime','PUBLIC')
    UNION ALL SELECT 'trigger:'||c.relname||':'||t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal
    UNION ALL SELECT 'policy:'||tablename||':'||policyname||':'||cmd||':'||permissive||':'||coalesce(qual,'')||':'||coalesce(with_check,'') FROM pg_policies WHERE schemaname='public'
    UNION ALL SELECT 'grant:'||table_name||':'||grantee||':'||privilege_type FROM information_schema.role_table_grants WHERE table_schema='public' AND grantee IN ('app_runtime','PUBLIC')
    UNION ALL SELECT 'colgrant:'||table_name||':'||column_name||':'||privilege_type FROM information_schema.column_privileges WHERE table_schema='public' AND grantee='app_runtime'
    ORDER BY 1`)).rows.map((r) => r.k));
  
  const columnsOf = async (c: pg.Client) => { const m = new Map<string, string[]>(); for (const r of (await c.query<{ t: string; col: string }>(`SELECT table_name t, column_name col FROM information_schema.columns WHERE table_schema='public' AND table_name<>'schema_migrations' ORDER BY table_name, ordinal_position`)).rows) m.set(r.t, [...(m.get(r.t) ?? []), r.col]); return m; };
  const fingerprint = async (c: pg.Client, cols: Map<string, string[]>) => {
    const parts: string[] = []; let rows = 0;
    for (const [t, cs] of cols) {
      if (REFERENCE.has(t)) continue;
      const list = cs.map((x) => `x."${x}"`).join(",");
      const r = (await c.query<{ h: string | null; n: number }>(`SELECT md5(string_agg(md5(row(${list})::text), '' ORDER BY md5(row(${list})::text))) h, count(*)::int n FROM "${t}" x`)).rows[0];
      parts.push(`${t}:${r.n}:${r.h ?? "-"}`); rows += r.n;
    }
    return { hash: parts.join("|"), tables: cols.size, rows };
  };
  
  const reg = async (c: pg.Client) => (await c.query<{ f: string }>(`SELECT filename f FROM schema_migrations ORDER BY applied_at, filename`)).rows.map((r) => r.f);
  try {
    const P = await newDb("prod");
    await migrate(P, sin198);
    const sMain = await snapshot(P); const colsMain = await columnsOf(P); const fpMain = await fingerprint(P, colsMain);
    const regMain = await reg(P);
    check("O1. Esquema de main sin 198 (incluye 211)", regMain.includes("211_push_cleanup_inactive_reason.sql") && !regMain.some((f) => f.startsWith("198_")), `${regMain.length} registradas`);
    await migrate(P, todo);
    const regP = await reg(P);
    check("O2. Orden de producción: 198 se aplica DESPUÉS de 211 sin errores (su comprobación final pasa)", regP[regP.length - 1] === "198_network_job_offers.sql" && regP.length === files.length, `última aplicada ${regP[regP.length - 1]}; ${regP.length}/${files.length}`);
    const sProd = await snapshot(P);
    const F = await newDb("fresh");
    await migrate(F, todo);
    const sFresh = await snapshot(F);
    check("O3. Mismo esquema aplicando 211→198 (producción) que 198→211 (CI, orden por nombre)", sProd === sFresh, `${JSON.parse(sProd).length} elementos`);
    const pushFn = async (c: pg.Client) => (await c.query<{ h: string }>(`SELECT md5(pg_get_functiondef('public.app_push_cleanup()'::regprocedure)) h`)).rows[0].h;
    const motivo = async (c: pg.Client) => (await c.query<{ ok: boolean }>(`SELECT pg_get_functiondef('public.app_push_cleanup()'::regprocedure) LIKE '%INACTIVE_THIRTY_DAYS%' ok`)).rows[0].ok;
    check("O4. La función de 211 (app_push_cleanup) queda igual con y sin 198 y con el motivo corregido", (await pushFn(P)) === (await pushFn(F)) && await motivo(P));
    const fpBefore = await fingerprint(P, colsMain);
    await quiet(async () => P.query(readFileSync(join(ROOT, "ops/198_network_job_offers.rollback.sql"), "utf8")));
    const sRb = await snapshot(P); const regRb = await reg(P);
    check("R1. Rollback de 198 sobre el esquema de main: esquema idéntico al de main sin 198 (211 intacta)", sRb === sMain && !regRb.some((f) => f.startsWith("198_")) && regRb.includes("211_push_cleanup_inactive_reason.sql"));
    const fpAfter = await fingerprint(P, colsMain);
    check("R2. Rollback: todas las filas de las tablas de main sin cambios", fpAfter.hash === fpBefore.hash && fpBefore.hash === fpMain.hash, `${fpAfter.tables} tablas, ${fpAfter.rows} filas`);
    await migrate(P, todo);
    const sRe = await snapshot(P);
    check("R3. Reaplicar 198 tras el rollback deja el mismo esquema", sRe === sProd);
    await migrate(P, todo);
    check("R4. Idempotente: una segunda pasada no cambia nada", (await snapshot(P)) === sProd);
    await P.end(); await F.end();
  } catch (e) {
    console.error('EXCEPCION', e);
    check('X. Sin excepciones', false, String(e));
  } finally {
    for (const d of dbs) await server.query(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`);
    await server.end();
  }
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name}${r.detail ? "  — " + r.detail : ""}`);
  const ok = results.length === 8 && results.every((r) => r.pass); console.log(`ORDEN_Y_ROLLBACK_198_SOBRE_MAIN ${results.filter((r) => r.pass).length}/${results.length}`); process.exit(ok ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
