/*
 * N1 · Preparación final (no versionado en el PR). Valida, sobre el commit congelado 84aeac1:
 *  P1  198 aplicada DESPUÉS de 211 (orden real de producción) con datos ficticios de Network (verificador 198 completo).
 *  P2  Rollback de 198 con datos de Network: se niega sin confirmación; con confirmación deja el esquema idéntico al de main
 *      (objetos, permisos de todos los roles, RLS, políticas, disparadores, secuencias, tipos, vistas) y los datos ajenos
 *      a Network sin cambios; reaplicar 198 vuelve al mismo esquema.
 *  P3  Web Push funcional (verifyPushNotifications) sobre una base en orden real de producción.
 * Uso: PGPASSWORD=… N1PREP_SERVER_URL=postgres://postgres:…@localhost:5432/postgres npx tsx n1prep.ts  (desde la copia del commit)
 */
import pg from "pg";
import { mkdtempSync, copyFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { applyPendingMigrations } from "./wt/scripts/lib/runMigrations";

const WT = "/home/claude/n1prep/wt";
const server = process.env.N1PREP_SERVER_URL!;
const results: Array<{ id: string; pass: boolean; detail: string }> = [];
const check = (id: string, pass: boolean, detail: unknown = "") => { results.push({ id, pass, detail: typeof detail === "string" ? detail : JSON.stringify(detail) }); };
const quiet = async <T>(fn: () => Promise<T>) => { const l = console.log; console.log = () => undefined; try { return await fn(); } finally { console.log = l; } };
const urlFor = (db: string) => { const u = new URL(server); u.pathname = `/${db}`; return u.toString(); };
const connect = async (db: string) => { const c = new pg.Client({ connectionString: urlFor(db) }); c.on("error", () => undefined); await c.connect(); return c; };

const NETWORK_TABLE = (t: string) => t.startsWith("network_") || t === "organization_identity_verifications";

/** Instantánea completa del esquema public (sin datos). */
async function schemaSnapshot(c: pg.Client): Promise<Record<string, string[]>> {
  const q = async (sql: string) => (await c.query<{ x: string }>(sql)).rows.map((r) => r.x);
  return {
    columnas: await q(`SELECT format('%s.%s %s null=%s def=%s', table_name, column_name, data_type || coalesce('('||character_maximum_length||')',''), is_nullable, coalesce(column_default,'')) x
                         FROM information_schema.columns WHERE table_schema='public' ORDER BY 1`),
    restricciones: await q(`SELECT format('%s %s %s', conrelid::regclass, conname, pg_get_constraintdef(oid)) x FROM pg_constraint
                              WHERE connamespace='public'::regnamespace ORDER BY 1`),
    indices: await q(`SELECT indexdef x FROM pg_indexes WHERE schemaname='public' ORDER BY 1`),
    funciones: await q(`SELECT format('%s secdef=%s cfg=%s acl=%s owner=%s md5=%s', p.oid::regprocedure, p.prosecdef, p.proconfig, p.proacl, pg_get_userbyid(p.proowner),
                          md5(pg_get_functiondef(p.oid))) x FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prokind IN ('f','p') ORDER BY 1`),
    disparadores: await q(`SELECT pg_get_triggerdef(t.oid) x FROM pg_trigger t JOIN pg_class r ON r.oid=t.tgrelid
                             WHERE r.relnamespace='public'::regnamespace AND NOT t.tgisinternal ORDER BY 1`),
    politicas: await q(`SELECT format('%s %s %s %s roles=%s using=%s check=%s', tablename, policyname, permissive, cmd, roles, qual, with_check) x
                          FROM pg_policies WHERE schemaname='public' ORDER BY 1`),
    relaciones: await q(`SELECT format('%s kind=%s owner=%s acl=%s rls=%s force=%s', c.oid::regclass, c.relkind, pg_get_userbyid(c.relowner), c.relacl,
                           c.relrowsecurity, c.relforcerowsecurity) x FROM pg_class c WHERE c.relnamespace='public'::regnamespace
                           AND c.relkind IN ('r','p','v','m','S','f') ORDER BY 1`),
    columnasAcl: await q(`SELECT format('%s.%s %s', attrelid::regclass, attname, attacl) x FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
                            WHERE c.relnamespace='public'::regnamespace AND a.attacl IS NOT NULL ORDER BY 1`),
    vistas: await q(`SELECT format('%s %s', viewname, md5(definition)) x FROM pg_views WHERE schemaname='public' ORDER BY 1`),
    tipos: await q(`SELECT format('%s %s %s', t.typname, t.typtype, coalesce((SELECT string_agg(enumlabel, ',' ORDER BY enumsortorder) FROM pg_enum e WHERE e.enumtypid=t.oid),'')) x
                      FROM pg_type t WHERE t.typnamespace='public'::regnamespace AND t.typtype IN ('e','d','c') AND NOT EXISTS
                      (SELECT 1 FROM pg_class c WHERE c.reltype=t.oid AND c.relkind <> 'c') ORDER BY 1`),
    secuencias: await q(`SELECT format('%s %s %s %s', schemaname||'.'||sequencename, data_type, increment_by, min_value) x FROM pg_sequences WHERE schemaname='public' ORDER BY 1`),
    esquema: await q(`SELECT format('%s owner=%s acl=%s', nspname, pg_get_userbyid(nspowner), nspacl) x FROM pg_namespace WHERE nspname='public'`),
    defaultAcl: await q(`SELECT format('%s %s %s', pg_get_userbyid(defaclrole), defaclobjtype, defaclacl) x FROM pg_default_acl ORDER BY 1`),
    extensiones: await q(`SELECT format('%s %s', extname, extversion) x FROM pg_extension ORDER BY 1`),
  };
}
const diffSnap = (a: Record<string, string[]>, b: Record<string, string[]>) => {
  const out: string[] = [];
  for (const k of Object.keys(a)) {
    const A = new Set(a[k]), B = new Set(b[k]);
    for (const x of A) if (!B.has(x)) out.push(`- ${k}: ${x}`);
    for (const x of B) if (!A.has(x)) out.push(`+ ${k}: ${x}`);
  }
  return out;
};
/** Huella de los datos ajenos a Network (excluye las filas que el rollback borra por ser de Network). */
async function foreignData(c: pg.Client) {
  const tables = (await c.query<{ t: string }>(`SELECT tablename t FROM pg_tables WHERE schemaname='public' ORDER BY 1`)).rows.map((r) => r.t).filter((t) => !NETWORK_TABLE(t));
  const out: Record<string, string> = {}; let rows = 0;
  for (const t of tables) {
    const where = t === "notifications" ? `WHERE notification_type NOT LIKE 'NETWORK\\_%'`
      : t === "caregiver_legal_document_versions" ? `WHERE document_kind <> 'NETWORK_APPLICATIONS'`
      : t === "schema_migrations" ? `WHERE filename <> '198_network_job_offers.sql'` : "";
    const cols = (await c.query<{ c: string }>(`SELECT string_agg(quote_ident(column_name), ',' ORDER BY ordinal_position) c FROM information_schema.columns
                                                 WHERE table_schema='public' AND table_name=$1 AND column_name <> 'applied_at'`, [t])).rows[0].c;
    const r = (await c.query<{ n: string; h: string }>(`SELECT count(*)::text n, coalesce(md5(string_agg(h, '' ORDER BY h)),'') h FROM (SELECT md5(ROW(${cols})::text) h FROM public.${JSON.stringify(t)} ${where}) s`)).rows[0];
    out[t] = `${r.n}:${r.h}`; rows += Number(r.n);
  }
  return { out, rows, tables: tables.length };
}
const networkCounts = async (c: pg.Client) => (await c.query(`SELECT (SELECT count(*) FROM network_offers)::int ofertas, (SELECT count(*) FROM network_applications)::int solicitudes,
   (SELECT count(*) FROM network_offer_reports)::int denuncias, (SELECT count(*) FROM network_events)::int eventos,
   (SELECT count(*) FROM organization_identity_verifications)::int identidades, (SELECT count(*) FROM network_application_credentials)::int credenciales,
   (SELECT count(*) FROM notifications WHERE notification_type LIKE 'NETWORK\\_%')::int avisos_network,
   (SELECT count(*) FROM caregiver_legal_document_versions WHERE document_kind='NETWORK_APPLICATIONS')::int docs_legales_network`)).rows[0];

async function main() {
  const tag = randomBytes(3).toString("hex");
  const srv = new pg.Client({ connectionString: server }); await srv.connect();
  const version = (await srv.query<{ v: string }>(`SELECT current_setting('server_version') v`)).rows[0].v;
  const sin198 = mkdtempSync(join(tmpdir(), "n1prep-sin198-"));
  for (const f of readdirSync(join(WT, "migrations")).filter((f) => /^\d{3}_.*\.sql$/.test(f) && !f.startsWith("198_"))) copyFileSync(join(WT, "migrations", f), join(sin198, f));
  const created: string[] = [];
  const newDb = async (name: string) => { await srv.query(`CREATE DATABASE ${name}`); created.push(name); return connect(name); };
  try {
    // Referencia: esquema de main sin 198 (incluida 211), sin datos.
    const mainDb = `n1prep_main_${tag}`; const M = await newDb(mainDb);
    await quiet(() => applyPendingMigrations(M, sin198));
    const snapMain = await schemaSnapshot(M);

    // P1: verificador 198 completo en orden de producción (arnés: solo cambia el orden y conserva la base).
    const v = spawnSync("npx", ["tsx", "scripts/verifyNetworkOffers198.ts"], { cwd: WT, encoding: "utf8", env: { ...process.env, ETNARA_DISPOSABLE_DB: "true",
      MIGRATIONS_DATABASE_URL: server, N1PREP_SIN198_DIR: sin198 }, maxBuffer: 64 * 1024 * 1024 });
    writeFileSync("/home/claude/n1prep/p1_verificador198.log", `${v.stdout}\n${v.stderr}`);
    const summary = (v.stdout.trim().split("\n").filter((l) => /\/\d+ PASS|FAIL/.test(l)).pop()) ?? "";
    const own = /N1PREP_DB (\S+)/.exec(v.stdout)?.[1] ?? ""; if (own) created.push(own);
    check("P1. Verificador 198 completo con 198 aplicada después de 211 (datos ficticios)", v.status === 0 && /^(\d+)\/\1 PASS$/.test(summary), summary);
    if (!own) throw new Error("el verificador no dejó base (ver p1_verificador198.log)");
    const N = await connect(own);
    const reg = (await N.query<{ f: string }>(`SELECT filename f FROM schema_migrations ORDER BY applied_at, filename`)).rows.map((r) => r.f);
    check("P1b. Registro: 211 antes que 198 (orden de producción)", reg.indexOf("211_push_cleanup_inactive_reason.sql") >= 0 && reg[reg.length - 1] === "198_network_job_offers.sql",
      `${reg.length} registradas; últimas: ${reg.slice(-2).join(", ")}`);
    const snapWith = await schemaSnapshot(N);
    const counts = await networkCounts(N);
    check("P1c. Hay datos ficticios de Network para probar el rollback", Object.values(counts).every((n) => Number(n) > 0), counts);
    const before = await foreignData(N);

    // P2: rollback con datos de Network.
    let refused = ""; try { await N.query(readFileSync(join(WT, "ops/198_network_job_offers.rollback.sql"), "utf8")); } catch (e) { refused = (e as Error).message; await N.query("ROLLBACK").catch(() => undefined); }
    const stillThere = (await N.query<{ n: number }>(`SELECT count(*)::int n FROM network_offers`)).rows[0].n;
    check("P2a. Sin confirmación el rollback se niega y no cambia nada", /Network has data/.test(refused) && stillThere === Number(counts.ofertas)
      && diffSnap(snapWith, await schemaSnapshot(N)).length === 0, refused.slice(0, 120));
    await N.query(`SET etnara.rollback_198_confirm = 'BORRAR_NETWORK_198'`);
    await N.query(readFileSync(join(WT, "ops/198_network_job_offers.rollback.sql"), "utf8"));
    await N.query(`RESET etnara.rollback_198_confirm`);
    const snapRb = await schemaSnapshot(N);
    const d = diffSnap(snapMain, snapRb);
    check("P2b. Tras el rollback el esquema es idéntico al de main sin 198 (objetos, permisos de todos los roles, RLS, políticas, disparadores, tipos, secuencias, vistas)",
      d.length === 0, d.slice(0, 20));
    const after = await foreignData(N);
    const changed = Object.keys(before.out).filter((t) => before.out[t] !== after.out[t]);
    check("P2c. Datos ajenos a Network idénticos tras el rollback (todas las tablas; incluidas las membresías creadas al contratar)", changed.length === 0,
      changed.length ? changed : `${after.tables} tablas, ${after.rows} filas`);
    const rest = await N.query<{ n: number; push: boolean; reg198: number; reg211: number }>(`SELECT (SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'network\\_%')::int n,
       pg_get_functiondef('public.app_push_cleanup()'::regprocedure) LIKE '%INACTIVE_THIRTY_DAYS%' push,
       (SELECT count(*) FROM schema_migrations WHERE filename LIKE '198\\_%')::int reg198, (SELECT count(*) FROM schema_migrations WHERE filename LIKE '211\\_%')::int reg211`);
    check("P2d. Sin tablas de Network, 198 desregistrada, 211 registrada y su función intacta", rest.rows[0].n === 0 && rest.rows[0].push && rest.rows[0].reg198 === 0 && rest.rows[0].reg211 === 1, rest.rows[0]);
    // La 198 exige SHIFT_BOARD apagado al aplicarse (como en producción); el verificador lo dejó encendido con sus datos ficticios.
    await N.query(`UPDATE platform_feature_switches SET enabled = false WHERE code = 'SHIFT_BOARD'`);
    await quiet(() => applyPendingMigrations(N, join(WT, "migrations")));
    const dRe = diffSnap(snapWith, await schemaSnapshot(N));
    check("P2e. Reaplicar 198 tras el rollback deja el mismo esquema que antes", dRe.length === 0, dRe.slice(0, 10));
    await N.end();

    // P3: Web Push funcional en orden de producción.
    const pushDb = `n1prep_push_${tag}`; const P = await newDb(pushDb);
    await quiet(() => applyPendingMigrations(P, sin198)); await quiet(() => applyPendingMigrations(P, join(WT, "migrations")));
    const regP = (await P.query<{ f: string }>(`SELECT filename f FROM schema_migrations ORDER BY applied_at, filename`)).rows.map((r) => r.f); await P.end();
    const w = spawnSync("npx", ["tsx", "scripts/verifyPushNotifications.ts"], { cwd: WT, encoding: "utf8", env: { ...process.env, ETNARA_DISPOSABLE_DB: "true",
      MIGRATIONS_DATABASE_URL: urlFor(pushDb) }, maxBuffer: 64 * 1024 * 1024 });
    writeFileSync("/home/claude/n1prep/p3_webpush.log", `${w.stdout}\n${w.stderr}`);
    const passN = (w.stdout.match(/^PASS /gm) ?? []).length, failN = (w.stdout.match(/^FAIL /gm) ?? []).length;
    check("P3. Web Push completo (146, 211) sobre una base con 198 aplicada después de 211", w.status === 0 && failN === 0 && passN > 0 && regP[regP.length - 1] === "198_network_job_offers.sql",
      `${passN} PASS, ${failN} FAIL, salida ${w.status}`);
    const m = spawnSync("bash", ["scripts/ci/pushCleanupMutationControl.sh"], { cwd: WT, encoding: "utf8", env: { ...process.env, ETNARA_DISPOSABLE_DB: "true", MIGRATIONS_DATABASE_URL: urlFor(pushDb) } });
    writeFileSync("/home/claude/n1prep/p3_mutantes.log", `${m.stdout}\n${m.stderr}`);
    check("P3b. Control de mutantes de 211 con N1 incluido (cada defecto reintroducido se detecta; bases propias en orden por nombre)", m.status === 0, (m.stdout.trim().split("\n").pop() ?? "").slice(0, 160));
    check("V. Versión del servidor PostgreSQL", true, version);
  } catch (e) {
    check("X. Sin excepciones", false, String((e as Error).stack ?? e));
  } finally {
    for (const db of created) await srv.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`).catch(() => undefined);
    await srv.end();
  }
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.id}${r.detail ? "  — " + r.detail : ""}`);
  const ok = results.length === 11 && results.every((r) => r.pass);
  console.log(`N1PREP ${results.filter((r) => r.pass).length}/${results.length}`); process.exit(ok ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
