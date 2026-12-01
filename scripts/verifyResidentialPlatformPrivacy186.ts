/**
 * 186 · Hogares: ETNARA Central (contexto de plataforma) no puede leer ni modificar los datos personales de los hogares.
 * Datos FICTICIOS, base PROPIA desechable, comprobaciones como app_runtime (sin BYPASSRLS).
 *   A  antes de la 186 (hasta la 185): Central SÍ veía filas de Hogares (prueba de que el hueco existía y de que las
 *      sondas no pasan por una tabla vacía);
 *   B  con la 186: barrera restrictiva en las 11 tablas, para app_runtime, que rechaza a la plataforma;
 *   C  Central: 0 filas en las 11 tablas, sin organización y también fingiendo la organización del hogar;
 *   D  Central no puede modificar ni insertar en ellas;
 *   E  la administración del hogar sigue viendo todas sus filas; el cuidador, las suyas;
 *   F  otra organización: 0 filas, también fingiendo el contexto del hogar;
 *   G  accesos operativos de Central intactos: interruptores (leer, encender y apagar), su historial, la organización y
 *      el indicador comercial de residentes activos (177, solo un número);
 *   H  el trabajo de asistencia (funciones con privilegios propios) sigue funcionando sin contexto y con contexto de
 *      plataforma;
 *   I  reversión: quitar la 186 devuelve exactamente el estado anterior; volver a aplicarla la restablece; aplicarla
 *      dos veces es idempotente.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> \
 *     npx tsx scripts/verifyResidentialPlatformPrivacy186.ts
 */
import { randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { applyPendingMigrations } from "./lib/runMigrations.js";

const serverUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!serverUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(serverUrl)) throw new Error("Hosted database refused");

const TABLES = [
  "attendance_punches", "attendance_geo_consents", "attendance_correction_requests", "attendance_reviews",
  "attendance_alerts", "attendance_code_attempts", "shift_resident_assignments", "shift_substitutions",
  "shift_coverage_alerts", "care_recipient_room_events", "schedule_week_shifts",
] as const;
// Tablas en las que el propio cuidador tiene lectura de sus filas.
const SELF_READ = ["attendance_punches", "attendance_geo_consents", "attendance_correction_requests", "attendance_reviews", "shift_resident_assignments"] as const;

const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail: unknown = "") => results.push({ check: name, pass, detail: typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 1200) });
const quiet = async <T>(fn: () => Promise<T>) => { const log = console.log; console.log = () => undefined; try { return await fn(); } finally { console.log = log; } };

async function main() {
  const ALL = join(process.cwd(), "migrations");
  const file186 = readdirSync(ALL).find((f) => f.startsWith("186_"))!;
  const upTo185 = mkdtempSync(join(tmpdir(), "etnara-185-"));
  for (const f of readdirSync(ALL).filter((f) => /^\d{3}_.*\.sql$/.test(f) && Number(f.slice(0, 3)) <= 185)) copyFileSync(join(ALL, f), join(upTo185, f));

  const srv = new pg.Client({ connectionString: serverUrl }); await srv.connect();
  const dbName = `etnara_186_${randomBytes(4).toString("hex")}`;
  await srv.query(`CREATE DATABASE ${dbName}`);
  const su = new URL(serverUrl!); su.pathname = `/${dbName}`;
  const db = new pg.Client({ connectionString: su.toString() }); await db.connect();
  const q = <T extends pg.QueryResultRow = pg.QueryResultRow>(s: string, p: unknown[] = []) => db.query<T>(s, p);
  try {
    await quiet(() => applyPendingMigrations(db, upTo185));

    // ── Datos ficticios (propietario de las migraciones) ──────────────────────────────────────────────────────────
    const tag = randomUUID().slice(0, 8);
    const one = async (s: string, p: unknown[] = []) => (await q<{ id: string }>(s, p)).rows[0].id;
    const user = (k: string) => one(`INSERT INTO users (email,status) VALUES ($1,'active') RETURNING id`, [`s186-${k}-${tag}@example.invalid`]);
    const membership = (u: string, o: string) => one(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [u, o]);
    const role = (m: string, o: string, code: string) => q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code=$3`, [m, o, code]);

    const home = await one(`INSERT INTO organizations (name,organization_type,status) VALUES ('Hogar 186','RESIDENTIAL_CARE_HOME','active') RETURNING id`);
    const agency = await one(`INSERT INTO organizations (name,organization_type,status) VALUES ('Agencia 186','HOME_CARE_AGENCY','active') RETURNING id`);
    const loc = await one(`INSERT INTO locations (organization_id,name) VALUES ($1,'Casa 186') RETURNING id`, [home]);
    const central = await user("central"); await q(`INSERT INTO platform_admins (user_id) VALUES ($1)`, [central]);
    const manager = await user("admin"); await role(await membership(manager, home), home, "ORGANIZATION_ADMIN");
    const caregiver = await user("cuidadora"); await role(await membership(caregiver, home), home, "WORKER");
    const worker = await one(`INSERT INTO workers (user_id,display_name) VALUES ($1,'Cuidadora 186') RETURNING id`, [caregiver]);
    const owm = await one(`INSERT INTO organization_worker_memberships (worker_id,organization_id,status,internal_role) VALUES ($1,$2,'active','CNA') RETURNING id`, [worker, home]);
    const worker2 = await one(`INSERT INTO workers (display_name) VALUES ('Sustituta 186') RETURNING id`);
    const owm2 = await one(`INSERT INTO organization_worker_memberships (worker_id,organization_id,status,internal_role) VALUES ($1,$2,'active','CNA') RETURNING id`, [worker2, home]);
    const otherManager = await user("otra"); await role(await membership(otherManager, agency), agency, "ORGANIZATION_ADMIN");
    const resident = await one(`INSERT INTO care_recipients (organization_id,first_name,last_name,location_id,status) VALUES ($1,'Ficticia','Residente',$2,'active') RETURNING id`, [home, loc]);
    const shift = randomUUID(), week = randomUUID();

    // Una fila por tabla. Se insertan con los disparadores apagados (replica) para no depender de todo el flujo de
    // ponches; las políticas de lectura solo miran organización y persona.
    await q(`SET session_replication_role = replica`);
    const punch = await one(`INSERT INTO attendance_punches (organization_id,location_id,shift_id,organization_worker_membership_id,user_id,punch_type,origin,effective_at,code_method,code_status,location_status,initial_validation,created_by_user_id,manual_reason,declared_at)
      VALUES ($1,$2,$3,$4,$5,'in','manual',now(),'none','none','unavailable','justified',$6,'Ficticio 186',now()) RETURNING id`, [home, loc, shift, owm, caregiver, manager]);
    await q(`INSERT INTO attendance_geo_consents (organization_id,user_id,consent_version) VALUES ($1,$2,'v1')`, [home, caregiver]);
    await q(`INSERT INTO attendance_correction_requests (organization_id,location_id,shift_id,organization_worker_membership_id,user_id,requested_type,requested_at,reason) VALUES ($1,$2,$3,$4,$5,'out',now(),'Ficticio 186')`, [home, loc, shift, owm, caregiver]);
    await q(`INSERT INTO attendance_reviews (organization_id,punch_id,decision,reason,reviewer_user_id) VALUES ($1,$2,'validated','Ficticio 186',$3)`, [home, punch, manager]);
    await q(`INSERT INTO attendance_alerts (organization_id,location_id,kind,alert_key) VALUES ($1,$2,'late',$3)`, [home, loc, `s186-${tag}`]);
    await q(`INSERT INTO attendance_code_attempts (organization_id,location_id,user_id,method,outcome) VALUES ($1,$2,$3,'pin','invalid')`, [home, loc, caregiver]);
    await q(`INSERT INTO shift_resident_assignments (organization_id,location_id,shift_id,organization_worker_membership_id,care_recipient_id,effective_from,created_by_user_id) VALUES ($1,$2,$3,$4,$5,now(),$6)`, [home, loc, shift, owm, resident, manager]);
    await q(`INSERT INTO shift_substitutions (organization_id,location_id,shift_id,original_membership_id,substitute_membership_id,effective_at,full_replacement,reason_code,created_by_user_id) VALUES ($1,$2,$3,$4,$5,now(),true,'operational',$6)`, [home, loc, shift, owm, owm2, manager]);
    await q(`INSERT INTO shift_coverage_alerts (organization_id,location_id,shift_id,care_recipient_id,uncovered_from,reason,created_by_user_id) VALUES ($1,$2,$3,$4,now(),'Ficticio 186',$5)`, [home, loc, shift, resident, manager]);
    await q(`INSERT INTO care_recipient_room_events (organization_id,care_recipient_id) VALUES ($1,$2)`, [home, resident]);
    await q(`INSERT INTO schedule_week_shifts (week_id,organization_id,starts_at,ends_at,required_role,organization_worker_membership_id) VALUES ($1,$2,now(),now()+interval '8 hours','CNA',$3)`, [week, home, owm]);
    await q(`SET session_replication_role = origin`);
    await q(`INSERT INTO organization_features (organization_id,feature_code,enabled) VALUES ($1,'HOGAR_PONCHES',true)`, [home]);

    const ownerCounts: Record<string, number> = {};
    for (const t of TABLES) ownerCounts[t] = Number((await q<{ n: number }>(`SELECT count(*)::int n FROM "${t}" WHERE organization_id=$1`, [home])).rows[0].n);
    check("Datos ficticios: una fila del hogar en cada una de las 11 tablas (vista del propietario)", TABLES.every((t) => ownerCounts[t] === 1), ownerCounts);

    // ── Sondas como app_runtime ───────────────────────────────────────────────────────────────────────────────────
    type Ctx = { user: string; org: string; superadmin: boolean };
    const asRuntime = async <T>(ctx: Ctx, fn: () => Promise<T>): Promise<T> => {
      await q("BEGIN");
      try {
        await q("SET LOCAL ROLE app_runtime");
        await q("SELECT set_config('app.current_user_id',$1,true), set_config('app.current_org_id',$2,true), set_config('app.is_superadmin',$3,true)", [ctx.user, ctx.org, ctx.superadmin ? "true" : "false"]);
        return await fn();
      } finally { await q("ROLLBACK"); }
    };
    const counts = (ctx: Ctx, tables: readonly string[] = TABLES) => asRuntime(ctx, async () => {
      const r = await q<{ role: string; bypass: boolean }>(`SELECT current_user AS role, (SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname=current_user) AS bypass`);
      if (r.rows[0].role !== "app_runtime" || r.rows[0].bypass) throw new Error("la sonda no corre como app_runtime con RLS");
      const out: Record<string, number | string> = {};
      for (const t of tables) {
        await q("SAVEPOINT probe");
        try { out[t] = Number((await q<{ n: number }>(`SELECT count(*)::int n FROM "${t}" WHERE organization_id=$1`, [home])).rows[0].n); await q("RELEASE SAVEPOINT probe"); }
        catch (e) { await q("ROLLBACK TO SAVEPOINT probe"); out[t] = `error ${(e as { code?: string }).code}`; }
      }
      return out;
    });
    const CENTRAL: Ctx = { user: central, org: "", superadmin: true };
    const CENTRAL_IN_HOME: Ctx = { user: central, org: home, superadmin: true };
    const MANAGER: Ctx = { user: manager, org: home, superadmin: false };
    const CAREGIVER: Ctx = { user: caregiver, org: home, superadmin: false };
    const OTHER: Ctx = { user: otherManager, org: agency, superadmin: false };
    const OTHER_FORGED: Ctx = { user: otherManager, org: home, superadmin: false };
    const allZero = (o: Record<string, number | string>) => Object.values(o).every((v) => v === 0);
    const allOne = (o: Record<string, number | string>) => Object.values(o).every((v) => v === 1);

    const before = await counts(CENTRAL);
    check("A · Antes de la 186: Central veía las filas de Hogares (el hueco existía)", allOne(before), before);

    await quiet(() => applyPendingMigrations(db, ALL));

    // B · políticas
    const pol = await q<{ tablename: string; permissive: string; cmd: string; roles: string; qual: string; with_check: string }>(
      `SELECT tablename, permissive, cmd, roles::text roles, qual, with_check FROM pg_policies WHERE schemaname='public' AND policyname='platform_phi_deny' AND tablename = ANY($1)`, [TABLES as unknown as string[]]);
    const okPol = TABLES.every((t) => { const p = pol.rows.find((r) => r.tablename === t); return p && p.permissive === "RESTRICTIVE" && p.cmd === "ALL" && /app_runtime/.test(p.roles) && /NOT\s+app_is_superadmin\(\)/.test(p.qual) && /NOT\s+app_is_superadmin\(\)/.test(p.with_check); });
    check("B · Barrera restrictiva para app_runtime en las 11 tablas (lectura y escritura)", okPol, pol.rows.map((r) => r.tablename));
    const rls = await q<{ n: number }>(`SELECT count(*)::int n FROM pg_class WHERE relname = ANY($1) AND relrowsecurity`, [TABLES as unknown as string[]]);
    check("B · RLS activa en las 11 tablas", rls.rows[0].n === TABLES.length, rls.rows[0]);

    // C · Central no ve nada
    const c1 = await counts(CENTRAL);
    check("C · Central sin organización: 0 filas en las 11 tablas", allZero(c1), c1);
    const c2 = await counts(CENTRAL_IN_HOME);
    check("C · Central fingiendo la organización del hogar: 0 filas en las 11 tablas", allZero(c2), c2);

    // D · Central no modifica ni inserta
    const writes = await asRuntime(CENTRAL_IN_HOME, async () => {
      const out: Record<string, string> = {};
      const attempt = async (name: string, s: string, p: unknown[]) => {
        await q("SAVEPOINT w");
        try { const r = await q(s, p); out[name] = `rows ${r.rowCount}`; await q("RELEASE SAVEPOINT w"); }
        catch (e) { await q("ROLLBACK TO SAVEPOINT w"); out[name] = `error ${(e as { code?: string }).code}`; }
      };
      await attempt("update_assignments", `UPDATE shift_resident_assignments SET effective_from = effective_from WHERE organization_id=$1`, [home]);
      await attempt("update_alerts", `UPDATE attendance_alerts SET alert_key = alert_key WHERE organization_id=$1`, [home]);
      await attempt("insert_assignment", `INSERT INTO shift_resident_assignments (organization_id,location_id,shift_id,organization_worker_membership_id,care_recipient_id,effective_from,created_by_user_id) VALUES ($1,$2,$3,$4,$5,now(),$6)`, [home, loc, randomUUID(), owm, resident, central]);
      await attempt("insert_punch", `INSERT INTO attendance_punches (organization_id,location_id,shift_id,organization_worker_membership_id,user_id,punch_type,origin,effective_at,code_method,code_status,location_status,initial_validation,created_by_user_id,manual_reason,declared_at) VALUES ($1,$2,$3,$4,$5,'in','manual',now(),'none','none','unavailable','justified',$6,'Central',now())`, [home, loc, randomUUID(), owm, caregiver, central]);
      return out;
    });
    const denied = (v: string) => v === "rows 0" || /^error (42501|P0001|23514|23503)$/.test(v);
    check("D · Central no puede modificar ni insertar datos de Hogares", Object.values(writes).every(denied) && !Object.values(writes).some((v) => v === "rows 1"), writes);

    // E · administración y cuidador conservan su acceso
    const e1 = await counts(MANAGER);
    check("E · La administración del hogar sigue viendo sus filas en las 11 tablas", allOne(e1), e1);
    const e2 = await counts(CAREGIVER, SELF_READ);
    check("E · El cuidador sigue viendo sus ponches, consentimiento, corrección, revisión y asignación", allOne(e2), e2);

    // F · aislamiento
    const f1 = await counts(OTHER);
    const f2 = await counts(OTHER_FORGED);
    check("F · Otra organización: 0 filas, también fingiendo el contexto del hogar", allZero(f1) && allZero(f2), { f1, f2 });

    // G · accesos operativos de Central intactos
    const g = await asRuntime(CENTRAL, async () => {
      const feats = (await q<{ feature_code: string }>(`SELECT feature_code FROM organization_features WHERE organization_id=$1`, [home])).rows.map((r) => r.feature_code);
      const upd = (await q(`UPDATE organization_features SET enabled=false, updated_by_user_id=$2 WHERE organization_id=$1 AND feature_code='HOGAR_PONCHES'`, [home, central])).rowCount;
      const ins = (await q(`INSERT INTO organization_features (organization_id,feature_code,enabled,updated_by_user_id) VALUES ($1,'ACTIVITY_PHOTOS',true,$2)`, [home, central])).rowCount;
      await q(`INSERT INTO organization_feature_events (organization_id,feature_code,enabled,reason,actor_user_id) VALUES ($1,'ACTIVITY_PHOTOS',true,'Prueba 186',$2)`, [home, central]);
      const events = Number((await q<{ n: number }>(`SELECT count(*)::int n FROM organization_feature_events WHERE organization_id=$1`, [home])).rows[0].n);
      const org = (await q(`SELECT id FROM organizations WHERE id=$1`, [home])).rowCount;
      const active = (await q<{ n: number | null }>(`SELECT app_platform_residential_active_residents($1) n`, [home])).rows[0].n;
      const residents = Number((await q<{ n: number }>(`SELECT count(*)::int n FROM care_recipients WHERE organization_id=$1`, [home])).rows[0].n);
      return { feats, upd, ins, events, org, active, residents };
    });
    check("G · Central sigue leyendo, encendiendo y apagando interruptores del hogar", g.feats.includes("HOGAR_PONCHES") && g.upd === 1 && g.ins === 1, g);
    check("G · Central sigue viendo la organización y el indicador comercial (solo el número de residentes activos)", g.org === 1 && g.active === 1 && g.residents === 0, g);
    check("G · Central sigue registrando y leyendo el historial de interruptores", g.events === 1, g);

    // H · trabajo de asistencia
    const job = async (ctx: Ctx | null) => {
      const run = async () => {
        const a = (await q<{ n: number }>(`SELECT app_attendance_scan_long_sessions(now()) n`)).rows[0].n;
        const b = (await q<{ n: number }>(`SELECT app_attendance_scan_discrepancies(now()) n`)).rows[0].n;
        const c = (await q<{ n: number }>(`SELECT app_attendance_notify_available(now()) n`)).rows[0].n;
        return { a, b, c };
      };
      if (ctx) return asRuntime(ctx, run);
      await q("BEGIN"); try { await q("SET LOCAL ROLE app_runtime"); return await run(); } finally { await q("ROLLBACK"); }
    };
    let jobOk = true; let jobDetail: unknown = "";
    try { jobDetail = { sinContexto: await job(null), plataforma: await job(CENTRAL) }; } catch (e) { jobOk = false; jobDetail = (e as Error).message; }
    check("H · El trabajo de asistencia sigue funcionando (sin contexto y con contexto de plataforma)", jobOk, jobDetail);

    // I · reversión
    const sql186 = readFileSync(join(ALL, file186), "utf8");
    const rollback = readFileSync(join("ops", file186.replace(/\.sql$/, ".rollback.sql")), "utf8");
    await q(rollback);
    const afterRollback = await counts(CENTRAL);
    const reg = (await q(`SELECT 1 FROM schema_migrations WHERE filename=$1`, [file186])).rowCount;
    const leftover = (await q(`SELECT 1 FROM pg_policies WHERE policyname='platform_phi_deny' AND tablename = ANY($1)`, [TABLES as unknown as string[]])).rowCount;
    check("I · Reversión: quita solo las 11 barreras, desregistra la 186 y vuelve al estado anterior", JSON.stringify(afterRollback) === JSON.stringify(before) && reg === 0 && leftover === 0, { afterRollback, reg, leftover });
    const managerAfterRollback = await counts(MANAGER);
    check("I · Reversión: la administración no pierde nada", allOne(managerAfterRollback), managerAfterRollback);
    await quiet(() => applyPendingMigrations(db, ALL));
    await q(sql186);
    const reapplied = await counts(CENTRAL);
    const policies = Number((await q<{ n: number }>(`SELECT count(*)::int n FROM pg_policies WHERE policyname='platform_phi_deny' AND tablename = ANY($1)`, [TABLES as unknown as string[]])).rows[0].n);
    check("I · Volver a aplicarla (y dos veces) restablece la barrera sin duplicados", allZero(reapplied) && policies === TABLES.length, { reapplied, policies });
    const ownerAfter: Record<string, number> = {};
    for (const t of TABLES) ownerAfter[t] = Number((await q<{ n: number }>(`SELECT count(*)::int n FROM "${t}" WHERE organization_id=$1`, [home])).rows[0].n);
    check("I · Ninguna fila cambió ni se perdió", JSON.stringify(ownerAfter) === JSON.stringify(ownerCounts), ownerAfter);
  } finally {
    await db.end();
    await srv.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await srv.end();
    rmSync(upTo185, { recursive: true, force: true });
  }

  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"} ${r.check}${r.pass ? "" : ` — ${r.detail}`}`);
  const passed = results.filter((r) => r.pass).length;
  console.log(`${passed}/${results.length} comprobaciones superadas`);
  if (passed !== results.length) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });
