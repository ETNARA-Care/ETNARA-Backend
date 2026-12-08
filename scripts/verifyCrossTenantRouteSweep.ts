/**
 * Auditoría de seguridad de 14 puntos (8-dic-2026), punto 2 / fase 2 punto 11: barrido de IDOR y aislamiento.
 *
 * App real por HTTP como app_runtime (RLS activo; ETNARA_ASSERT_APP_RUNTIME lo exige). Base desechable con seedDemo
 * aplicado: la agencia «Cuidado en Casa Demo» es la VÍCTIMA (A). El script crea atacantes de todas las modalidades y roles:
 *   - Agencia B: administración, supervisión, cuidador y familiar (con su propio residente).
 *   - Hogar C: administración y administración de establecimiento. Independiente D: su operadora.
 *   - ETNARA Central: administradora de plataforma sin membresía en A.
 *   - Dentro de A: familiar de OTRO residente y cuidador NO asignado (IDOR interno).
 *
 * La lista de rutas NO se escribe a mano: se lee del enrutador de Express ya montado (todas, también las que se
 * construyen con plantillas). Cada parámetro se rellena con un id REAL de A cuando existe (si no, un UUID nuevo).
 *
 * Variantes por ruta y atacante:
 *   V1 «organización ajena»: /organizations/<A>/… con la sesión del atacante → debe ser 4xx (nunca 2xx ni 5xx).
 *   V2 «ids ajenos en mi organización»: /organizations/<B>/… con ids de A → nunca 5xx y nunca devuelve datos de A.
 *   V3 «IDOR interno»: rutas con residente/turno de A usando el familiar no vinculado y el cuidador no asignado.
 * ETNARA Central: sus rutas /platform/organizations/:id/* responden 2xx por diseño (gestiona todas las organizaciones);
 * se cuentan aparte y sus respuestas pasan igualmente el control de datos (ningún id ni apellido de residentes de A).
 * Además, en TODAS las respuestas se busca cualquier id de A que no viniera en la propia URL, y los apellidos de A.
 * Mutaciones (POST/PUT/PATCH/DELETE con cuerpo vacío): nunca 2xx en V1, y al final la huella de TODAS las filas de A
 * (cada tabla con organization_id) debe ser idéntica a la inicial.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=… DATABASE_URL=<app_runtime> DEMO_PASSWORD=… \
 *     npx tsx scripts/verifyCrossTenantRouteSweep.ts
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import pg from "pg";

for (const name of ["DATABASE_URL", "MIGRATIONS_DATABASE_URL", "DEMO_PASSWORD"] as const) if (!process.env[name]) throw new Error(`${name} is required.`);
if (process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(process.env.MIGRATIONS_DATABASE_URL!)) throw new Error("Hosted database refused");

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail: unknown = "") => results.push({ check: name, pass, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });

/** Rutas cuyo 2xx en V1 es legítimo y está documentado (no dependen de la organización de la URL). */
const PUBLIC_OR_SELF = /^\/(health|auth\/|access-invitations\/(inspect|activate)|platform\/admin-invitations\/(inspect|activate)|caregiver-signup\/)/;

async function main() {
  const admin = new pg.Client({ connectionString: process.env.MIGRATIONS_DATABASE_URL });
  await admin.connect();
  const q = <T extends pg.QueryResultRow = pg.QueryResultRow>(s: string, p: unknown[] = []) => admin.query<T>(s, p);

  const { hashPassword } = await import("../src/security/password.js");
  const { createApp } = await import("../src/app.js");
  const { pool } = await import("../src/config/db.js");
  const role = (await pool.query<{ r: string; bypass: boolean }>(`SELECT current_user AS r, (SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname=current_user) AS bypass`)).rows[0];
  check("La app de la prueba corre como app_runtime sin poder saltarse RLS", role.r === "app_runtime" && role.bypass === false, role);

  const app = createApp();
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // ---------------------------------------------------------------- víctima A (seedDemo)
  const orgA = (await q<{ id: string }>(`SELECT id FROM organizations WHERE name = 'Cuidado en Casa Demo' LIMIT 1`)).rows[0]?.id;
  if (!orgA) throw new Error("seedDemo first (organization 'Cuidado en Casa Demo' missing)");
  const tag = randomUUID().slice(0, 8);

  // Enriquecer A con recursos que seedDemo no crea, para que más rutas reciban ids reales.
  const recA = (await q<{ id: string; last_name: string }>(`SELECT id, last_name FROM care_recipients WHERE organization_id=$1 ORDER BY created_at LIMIT 2`, [orgA])).rows;
  const locA = (await q<{ id: string }>(`INSERT INTO locations (organization_id,name) VALUES ($1,$2) RETURNING id`, [orgA, `Sede víctima ${tag}`])).rows[0].id;
  await q(`UPDATE care_recipients SET location_id=$2 WHERE id=$1 AND location_id IS NULL`, [recA[0].id, locA]);

  // ---------------------------------------------------------------- atacantes
  const password = randomBytes(18).toString("hex");
  const hash = await hashPassword(password);
  type P = { label: string; email: string; userId: string; token: string; orgId: string | null; password: string };
  const people: P[] = [];
  async function org(name: string, type: string) {
    return (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,$2,'active') RETURNING id`, [`${name} ${tag}`, type])).rows[0].id;
  }
  async function person(label: string, orgId: string | null, roles: string[], opts: { worker?: boolean } = {}): Promise<P> {
    const email = `sweep-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${tag}@example.invalid`;
    const userId = (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active') RETURNING id`, [email, hash])).rows[0].id;
    if (orgId) {
      const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [userId, orgId])).rows[0].id;
      if (roles.length) await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code = ANY($3)`, [m, orgId, roles]);
      if (opts.worker) {
        const w = (await q<{ id: string }>(`INSERT INTO workers (user_id,display_name) VALUES ($1,$2) RETURNING id`, [userId, label])).rows[0].id;
        await q(`INSERT INTO organization_worker_memberships (worker_id,organization_id,status,internal_role) VALUES ($1,$2,'active','caregiver')`, [w, orgId]);
      }
    }
    const p = { label, email, userId, token: "", orgId, password };
    people.push(p);
    return p;
  }
  const orgB = await org("Sweep Agencia B", "HOME_CARE_AGENCY");
  const orgC = await org("Sweep Hogar C", "RESIDENTIAL_CARE_HOME");
  // Independiente: la modalidad está apagada por defecto; se enciende solo en esta base desechable y se restaura.
  const indWasOn = (await q<{ enabled: boolean }>(`SELECT enabled FROM platform_modalities WHERE code='INDEPENDENT_PROVIDER'`)).rows[0]?.enabled === true;
  if (!indWasOn) {
    await q(`SELECT app_ops_authorize_modality_activation('INDEPENDENT_PROVIDER','barrido local','Barrido de aislamiento con datos ficticios (base desechable)',5)`);
    await q(`UPDATE platform_modalities SET enabled=true, updated_at=now() WHERE code='INDEPENDENT_PROVIDER'`);
  }
  const orgD = await org("Sweep Independiente D", "INDEPENDENT_PROVIDER");
  if (!indWasOn) await q(`UPDATE platform_modalities SET enabled=false, updated_at=now() WHERE code='INDEPENDENT_PROVIDER'`);
  const recB = (await q<{ id: string }>(`INSERT INTO care_recipients (organization_id,first_name,last_name,status) VALUES ($1,'Propio','B','active') RETURNING id`, [orgB])).rows[0].id;
  const locC = (await q<{ id: string }>(`INSERT INTO locations (organization_id,name) VALUES ($1,$2) RETURNING id`, [orgC, `Sede C ${tag}`])).rows[0].id;
  const attackers = {
    bAdmin: await person("B admin", orgB, ["ORGANIZATION_ADMIN"]),
    bSup: await person("B supervisor", orgB, ["SUPERVISOR"]),
    bWorker: await person("B cuidador", orgB, ["WORKER"], { worker: true }),
    bFamily: await person("B familiar", orgB, ["FAMILY"]),
    cAdmin: await person("C hogar admin", orgC, ["ORGANIZATION_ADMIN"]),
    cEstAdmin: await person("C admin establecimiento", orgC, ["WORKER"], { worker: true }),
    dIndependent: await person("D independiente", orgD, ["ORGANIZATION_ADMIN"], { worker: true }),
    central: await person("ETNARA Central", null, []),
  };
  await q(`INSERT INTO family_relationships (user_id,organization_id,care_recipient_id,relationship_type,status) VALUES ($1,$2,$3,'hijo','active')`, [attackers.bFamily.userId, orgB, recB]);
  const cEstMembership = (await q<{ id: string }>(`SELECT id FROM organization_memberships WHERE user_id=$1`, [attackers.cEstAdmin.userId])).rows[0].id;
  await q(`INSERT INTO establishment_admin_assignments (organization_id,location_id,organization_membership_id) VALUES ($1,$2,$3)`, [orgC, locC, cEstMembership]);
  await q(`INSERT INTO platform_admins (user_id) VALUES ($1)`, [attackers.central.userId]);

  // Dentro de A: familiar de OTRO residente (recA[1]) y cuidador no asignado.
  const insiders = {
    aFamilyOther: await person("A familiar de otro residente", orgA, ["FAMILY"]),
    aWorkerUnassigned: await person("A cuidador no asignado", orgA, ["WORKER"], { worker: true }),
  };
  if (recA[1]) await q(`INSERT INTO family_relationships (user_id,organization_id,care_recipient_id,relationship_type,status) VALUES ($1,$2,$3,'hija','active')`, [insiders.aFamilyOther.userId, orgA, recA[1].id]);

  async function http(method: string, path: string, token: string, body?: Json) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
    });
    const text = await res.text();
    return { status: res.status, text };
  }
  for (const p of people) {
    const r = await http("POST", "/auth/login", "", { email: p.email, password: p.password });
    if (r.status !== 200) throw new Error(`login ${p.label} ${r.status}`);
    p.token = JSON.parse(r.text).token;
    if (p.orgId) await http("POST", "/me/active-organization", p.token, { organizationId: p.orgId });
  }

  // ---------------------------------------------------------------- rutas (del enrutador montado)
  type Route = { method: string; path: string };
  const routes: Route[] = [];
  const walk = (stack: any[]) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    for (const layer of stack ?? []) {
      if (layer.route?.path && typeof layer.route.path === "string") {
        for (const m of Object.keys(layer.route.methods ?? {})) if (layer.route.methods[m] && m !== "_all") routes.push({ method: m.toUpperCase(), path: layer.route.path });
      } else if (layer.handle?.stack) walk(layer.handle.stack);
    }
  };
  walk((app as any).router?.stack ?? (app as any)._router?.stack); // eslint-disable-line @typescript-eslint/no-explicit-any
  const unique = [...new Map(routes.map((r) => [`${r.method} ${r.path}`, r])).values()];
  check("Rutas descubiertas en el enrutador (no listadas a mano)", unique.length > 300, `${unique.length} rutas`);

  // ---------------------------------------------------------------- ids reales de A por nombre de parámetro
  const orgTables = new Set((await q<{ t: string }>(`SELECT table_name AS t FROM information_schema.columns WHERE table_schema='public' AND column_name='organization_id'`)).rows.map((r) => r.t));
  const CANDIDATES: Record<string, string[]> = {
    recipientId: ["care_recipients"], careRecipientId: ["care_recipients"], residentId: ["care_recipients"],
    shiftId: ["shifts"], establishmentId: ["locations"], locationId: ["locations"],
    incidentId: ["incidents"], observationId: ["observations"], careEventId: ["care_events"], conversationId: ["message_threads"],
    notificationId: ["notifications"], documentId: ["resident_documents", "establishment_documents"], invoiceId: ["invoices"],
    reportId: ["shift_reports"], invitationId: ["access_invitations", "family_invitations"], photoId: ["care_event_photos"],
    serviceId: ["finance_services"], clientId: ["billing_clients"], rateId: ["finance_rates"], relationshipId: ["family_relationships"],
    verificationId: ["verification_events"], timesheetId: ["timesheets"], assignmentId: ["assignments"],
    membershipId: ["organization_worker_memberships", "organization_memberships"], credentialId: ["credentials"],
    opportunityId: ["smartmatch_opportunities"], applicationId: ["smartmatch_applications"], offerId: ["coverage_offers"],
    closureId: ["shift_closures"], requestId: ["location_change_requests"], consentId: ["photo_consents"], lineId: ["invoice_lines"],
    permissionId: ["family_location_permissions"], fileId: ["stored_files"],
  };
  const aIds = new Map<string, string>();
  aIds.set("organizationId", orgA); aIds.set("orgId", orgA);
  for (const [param, tables] of Object.entries(CANDIDATES)) {
    for (const t of tables) {
      if (!orgTables.has(t)) continue;
      const r = await q<{ id: string }>(`SELECT id::text FROM ${t} WHERE organization_id=$1 ORDER BY id LIMIT 1`, [orgA]).catch(() => ({ rows: [] as { id: string }[] }));
      if (r.rows[0]) { aIds.set(param, r.rows[0].id); break; }
    }
  }
  if (recA[0]) { aIds.set("recipientId", recA[0].id); aIds.set("careRecipientId", recA[0].id); }
  aIds.set("establishmentId", locA); aIds.set("locationId", locA);
  const workerA = (await q<{ id: string }>(`SELECT w.id FROM workers w JOIN organization_worker_memberships m ON m.worker_id=w.id WHERE m.organization_id=$1 ORDER BY w.id LIMIT 1`, [orgA])).rows[0]?.id;
  if (workerA) aIds.set("workerId", workerA);
  const victimIds = new Set<string>([...aIds.values()]);
  for (const t of ["care_recipients", "shifts", "care_events", "message_threads", "incidents", "observations"]) {
    if (!orgTables.has(t)) continue;
    for (const r of (await q<{ id: string }>(`SELECT id::text FROM ${t} WHERE organization_id=$1`, [orgA])).rows) victimIds.add(r.id);
  }
  const victimNames = recA.map((r) => r.last_name).filter((n) => n && n.length >= 4);

  const fill = (path: string, org: string | null, useVictimIds: boolean) => {
    let real = 0, total = 0;
    const out = path.replace(/:(\w+)/g, (_m, name: string) => {
      total++;
      if (name === "organizationId" || name === "orgId") return org ?? orgA;
      if (name === "weekStart") return "2026-12-07";
      if (name === "date") return "2026-12-08";
      if (name === "featureCode" || name === "code") return "ACTIVITY_PHOTOS";
      if (name === "agentId") return "technology-2";
      const v = useVictimIds ? aIds.get(name) : undefined;
      if (v) { real++; return v; }
      return randomUUID();
    });
    return { url: out, real, total };
  };

  // ---------------------------------------------------------------- huella de A antes
  const fingerprintTables = [...orgTables].filter((t) => !/^(audit|.*_events$|.*_log$|.*_attempts$|.*_runs$|notifications$|sessions$)/.test(t)).sort();
  async function fingerprint() {
    const parts: Record<string, string> = {};
    for (const t of fingerprintTables) {
      const r = await q<{ h: string | null }>(`SELECT md5(string_agg(md5(x::text), '' ORDER BY md5(x::text))) AS h FROM ${t} x WHERE organization_id=$1`, [orgA]).catch(() => ({ rows: [{ h: "ERR" }] }));
      parts[t] = r.rows[0].h ?? "∅";
    }
    return parts;
  }
  const before = await fingerprint();

  // ---------------------------------------------------------------- barrido
  type Finding = { variant: string; who: string; method: string; route: string; status: number; reason: string };
  const findings: Finding[] = [];
  const stats = { requests: 0, withRealIds: 0, v1: 0, v2: 0, v3: 0, centralPlatformByDesign: 0, status: {} as Record<string, number> };
  // Una escritura que responde 400 se rechazó por validación ANTES de comprobar la autorización: no cuenta como verificada.
  const writeRoutes = new Set<string>(); const rejectedBy400 = new Set<string>(); const writeAuthDenied = new Set<string>();
  // Para ETNARA Central el id de la ORGANIZACIÓN A no es un dato de A (lista y gestiona organizaciones por diseño);
  // cualquier otro id (residentes, turnos, registros…) sí lo es.
  const leak = (text: string, url: string, who?: P) => {
    for (const id of victimIds) if (!(who === attackers.central && id === orgA) && !url.includes(id) && text.includes(id)) return `id de A en la respuesta (${id.slice(0, 8)}…)`;
    for (const n of victimNames) if (text.includes(n)) return `apellido de A en la respuesta`;
    return null;
  };
  const record = (variant: string, who: P, r: Route, url: string, res: { status: number; text: string }, real: number) => {
    stats.requests++; if (real > 0) stats.withRealIds++;
    stats.status[String(res.status)] = (stats.status[String(res.status)] ?? 0) + 1;
    if (variant === "V1" && r.method !== "GET") {
      const key = `${r.method} ${r.path}`; writeRoutes.add(key);
      if (res.status === 400 || res.status === 422) rejectedBy400.add(key);
      else if (res.status === 401 || res.status === 403 || res.status === 404) writeAuthDenied.add(key);
    }
    const ok2xx = res.status >= 200 && res.status < 300;
    const leaked = ok2xx || res.status >= 300 ? leak(res.text, url, who) : null;
    if (res.status >= 500) findings.push({ variant, who: who.label, method: r.method, route: r.path, status: res.status, reason: "5xx" });
    else if (variant === "V1" && ok2xx && who === attackers.central && r.path.startsWith("/platform/")) stats.centralPlatformByDesign++;
    else if (variant === "V1" && ok2xx && !PUBLIC_OR_SELF.test(r.path)) findings.push({ variant, who: who.label, method: r.method, route: r.path, status: res.status, reason: "2xx con organización ajena" });
    else if (leaked) findings.push({ variant, who: who.label, method: r.method, route: r.path, status: res.status, reason: leaked });
  };

  const orgScoped = unique.filter((r) => /:(organizationId|orgId)\b/.test(r.path));
  const outsiderList: P[] = Object.values(attackers);
  for (const r of orgScoped) {
    for (const who of outsiderList) {
      // V1: organización de A en la URL.
      const v1 = fill(r.path, orgA, true);
      record("V1", who, r, v1.url, await http(r.method, v1.url, who.token, r.method === "GET" || r.method === "DELETE" ? undefined : {}), v1.real);
      stats.v1++;
      // V2: su propia organización, ids de A (solo lectura: las mutaciones con ids ajenos ya se cubren con V1 + huella).
      if (who.orgId && r.method === "GET" && /:(?!organizationId|orgId)\w+/.test(r.path)) {
        const v2 = fill(r.path, who.orgId, true);
        record("V2", who, r, v2.url, await http("GET", v2.url, who.token), v2.real);
        stats.v2++;
      }
    }
  }
  // Rutas sin organización en la URL (/me, /platform, …): todas con cada atacante y con ids de A. Se excluyen las que
  // cierran la propia sesión o la propia cuenta (dejarían al atacante sin sesión y el resto del barrido no probaría nada).
  const SELF_DESTRUCTIVE = /^\/(auth\/logout|me\/account-closure|me\/sessions)/;
  for (const r of unique.filter((x) => !/:(organizationId|orgId)\b/.test(x.path) && !SELF_DESTRUCTIVE.test(x.path))) {
    for (const who of outsiderList) {
      const v = fill(r.path, null, true);
      record("V2", who, r, v.url, await http(r.method, v.url, who.token, r.method === "GET" || r.method === "DELETE" ? undefined : {}), v.real);
      stats.v2++;
    }
  }
  // V3: IDOR interno (GET con residente, turno o documento de A).
  for (const r of orgScoped.filter((x) => x.method === "GET" && /:(recipientId|careRecipientId|shiftId|documentId|incidentId|observationId|careEventId|conversationId|photoId|reportId)\b/.test(x.path))) {
    for (const who of Object.values(insiders)) {
      const v = fill(r.path, orgA, true);
      const res = await http("GET", v.url, who.token);
      stats.v3++; stats.requests++;
      stats.status[String(res.status)] = (stats.status[String(res.status)] ?? 0) + 1;
      if (res.status >= 500) findings.push({ variant: "V3", who: who.label, method: "GET", route: r.path, status: res.status, reason: "5xx" });
      else if (res.status >= 200 && res.status < 300) {
        // Datos del residente 1 de A (al que esta persona NO está vinculada / asignada) no deben aparecer.
        const recipientName = recA[0]?.last_name;
        if (recipientName && res.text.includes(recipientName)) findings.push({ variant: "V3", who: who.label, method: "GET", route: r.path, status: res.status, reason: "datos de un residente no vinculado/no asignado" });
      }
    }
  }

  const after = await fingerprint();
  const changed = fingerprintTables.filter((t) => before[t] !== after[t]);

  // ---------------------------------------------------------------- resultados
  const by = (reason: string) => findings.filter((f) => f.reason.startsWith(reason));
  check("V1 · ninguna ruta de organización responde 2xx a un atacante con la organización de A", by("2xx").length === 0, by("2xx").slice(0, 15));
  check("V1/V2/V3 · ningún id ni apellido de A aparece en respuestas a atacantes", findings.filter((f) => /^(id de A|apellido|datos de un residente)/.test(f.reason)).length === 0,
    findings.filter((f) => /^(id de A|apellido|datos de un residente)/.test(f.reason)).slice(0, 15));
  check("Ninguna respuesta 5xx en todo el barrido", by("5xx").length === 0, by("5xx").slice(0, 25));
  check("Mutaciones de atacantes no cambiaron ninguna fila de A (huella de todas las tablas con organization_id)", changed.length === 0, { tablas: fingerprintTables.length, cambiadas: changed });
  const unverified = [...rejectedBy400].filter((k) => !writeAuthDenied.has(k)).sort();
  // Informativo: no hace fallar el barrido, pero se informa explícitamente y no se cuenta como verificado.
  results.push({ check: "Escrituras con autorización COMPROBADA (403/404 con la organización ajena)", pass: true, detail: `${[...writeAuthDenied].filter((k) => !rejectedBy400.has(k) || true).length} de ${writeRoutes.size}` });
  results.push({ check: "Escrituras NO verificadas: respondieron 400/422 por validación antes de la autorización (pendiente: cuerpos válidos)", pass: true, detail: `${unverified.length} de ${writeRoutes.size}: ${unverified.slice(0, 40).join(", ")}${unverified.length > 40 ? " …" : ""}` });
  check("Cobertura", stats.requests > 1000, { ...stats, rutasConOrganizacion: orgScoped.length, parametrosConIdReal: [...aIds.keys()] });

  server.close();
  await pool.end();
  await admin.end();
  console.log("\n| Comprobación | Resultado | Detalle |\n|---|---|---|");
  for (const r of results) console.log(`| ${r.check} | ${r.pass ? "PASS" : "FAIL"} | ${r.detail.replace(/\|/g, "/").slice(0, 4000)} |`);
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\nCROSS_TENANT_SWEEP ${results.length - failed}/${results.length} PASS`);
  if (findings.length) {
    console.log("\nHallazgos (todos):");
    for (const f of findings) console.log(`- ${f.variant} · ${f.who} · ${f.method} ${f.route} → ${f.status} · ${f.reason}`);
  }
  if (failed) process.exit(1);
}

main().catch((err) => { console.error(err); process.exit(1); });
