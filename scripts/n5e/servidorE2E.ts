/**
 * N5E · L3 — Backend REAL para pruebas de navegador de extremo a extremo, solo con datos FICTICIOS.
 *
 * Crea una base desechable nueva (PostgreSQL local), aplica TODAS las migraciones de la rama, siembra Care (seedDemo) y
 * un escenario ficticio de ETNARA Network, y deja el backend real (createApp + la tarea de Network) escuchando en
 * N5E_PORT (4300 por defecto). Escribe las cuentas y los ids del escenario en N5E_OUT (JSON) para el guion de navegador.
 *
 *   MIGRATIONS_DATABASE_URL=postgres://postgres@localhost:5432/postgres ETNARA_DISPOSABLE_DB=true \
 *   N5E_ORIGIN=http://127.0.0.1:4183 npx tsx scripts/n5e/servidorE2E.ts
 *
 * Salvaguardas (las mismas que los verificadores): exige ETNARA_DISPOSABLE_DB=true, rechaza NODE_ENV=production y
 * cualquier base alojada (railway, rlwy, amazonaws, supabase, neon). Toda salida de red que no sea 127.0.0.1 se bloquea
 * (el correo de Resend se captura en memoria y se expone en N5E_OUT_MAILS).
 */
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const serverUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!serverUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(serverUrl)) throw new Error("Hosted database refused");
if (!/^postgres(ql)?:\/\/[^@]*@(localhost|127\.0\.0\.1)(:\d+)?\//.test(serverUrl)) throw new Error("Only a local database is allowed");

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const PORT = Number(process.env.N5E_PORT ?? 4300);
const OUT = process.env.N5E_OUT ?? "/tmp/n5e-escenario.json";
const DBNAME = process.env.N5E_DB ?? "etnara_n5e_e2e";
const PASSWORD = "Ficticia-N5E-2026!"; // base desechable local; nunca se usa fuera de esta prueba
const mails: Array<{ to: string; subject: string }> = [];

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://api.resend.com/")) {
    const b = JSON.parse(String(init?.body ?? "{}"));
    mails.push({ to: Array.isArray(b.to) ? b.to[0] : b.to, subject: String(b.subject ?? "") });
    writeFileSync(`${OUT}.mails`, JSON.stringify(mails, null, 1));
    return new Response(JSON.stringify({ id: randomUUID() }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (!/^https?:\/\/127\.0\.0\.1:/.test(url)) throw new Error(`Salida de red bloqueada en la prueba: ${url}`);
  return realFetch(input as never, init);
}) as typeof fetch;
// Solo se bloquea `fetch`: web-push y el SDK de almacenamiento usan https directamente. Se vacían sus variables para que
// nunca puedan salir a un servicio real desde esta prueba (revisión N5E, N7).
for (const k of Object.keys(process.env)) if (/^(VAPID_|STORAGE_|PHOTO_STORAGE_|BILLING_STORAGE_|AWS_|TWILIO_|SMS_)/.test(k)) delete process.env[k];
process.env.RESEND_API_KEY = "test-only-not-a-key";
process.env.EMAIL_SENDER_ADDRESS ??= "pruebas@example.invalid";
process.env.ACTIVATION_BASE_URL ??= process.env.N5E_ORIGIN ?? "http://127.0.0.1:4183";
process.env.ALLOWED_ORIGIN = process.env.N5E_ORIGIN ?? "http://127.0.0.1:4183";
process.env.NETWORK_JOB = "on";
if (process.env.N5E_MFA === "on") {
  // Segundo factor obligatorio para cuentas privilegiadas (como quedaría en producción con MFA_ENFORCEMENT=on). El correo
  // del código se escribe en un archivo local (transporte «capture», que el backend rechaza en producción).
  process.env.MFA_ENFORCEMENT = "on";
  process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  process.env.MFA_EMAIL_TRANSPORT = "capture";
  process.env.MFA_EMAIL_CAPTURE_FILE = `${OUT}.mfa-mails`;
} // solo en esta base desechable: la tarea corre como en producción con el interruptor encendido

async function main() {
  const srv = new pg.Client({ connectionString: serverUrl }); await srv.connect();
  await srv.query(`DROP DATABASE IF EXISTS ${DBNAME} WITH (FORCE)`);
  await srv.query(`CREATE DATABASE ${DBNAME}`);
  await srv.end();
  const u = new URL(serverUrl!); u.pathname = `/${DBNAME}`; const adminUrl = u.toString();

  // Migraciones y siembra de Care con los mismos guiones que usa el despliegue (bootstrap) y la demo (seedDemo).
  const runtimePassword = randomBytes(24).toString("hex");
  const env = { ...process.env, MIGRATIONS_DATABASE_URL: adminUrl, DATABASE_URL: adminUrl, APP_RUNTIME_PASSWORD: runtimePassword,
    DEMO_PASSWORD: PASSWORD, PLATFORM_ADMIN_PASSWORD: PASSWORD, PLATFORM_ADMIN_EMAIL: "central@ficticio.invalid" };
  const sh = (args: string[]) => execFileSync("npx", ["tsx", ...args], { cwd: join(import.meta.dirname, "..", ".."), env, stdio: ["ignore", "ignore", "inherit"] });
  sh(["scripts/bootstrapStaging.ts"]);
  sh(["scripts/seedDemo.ts"]);
  sh(["scripts/decouplePlatformAdmin.ts"]);

  const db = new pg.Client({ connectionString: adminUrl }); await db.connect();
  const q = <T extends pg.QueryResultRow = pg.QueryResultRow>(s: string, p: unknown[] = []) => db.query<T>(s, p);
  const rt = new URL(adminUrl); rt.username = "app_runtime"; rt.password = runtimePassword;
  process.env.DATABASE_URL = rt.toString();

  const { hashPassword } = await import("../../src/security/password.js");
  const { createApp } = await import("../../src/app.js");
  const { startNetworkWorker } = await import("../../src/modules/network/network.worker.js");
  const app = createApp();
  const server = app.listen(PORT, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${PORT}`;
  const hash = await hashPassword(PASSWORD);

  async function call(method: string, path: string, token: string, body?: Json) {
    const res = await realFetch(base + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    let json: Json = {}; try { json = JSON.parse(await res.text()); } catch { /* vacío */ }
    if (res.status >= 400) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(json)}`);
    return json;
  }
  const org = async (name: string) => (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,'HOME_CARE_AGENCY','active') RETURNING id`, [name])).rows[0].id;
  const user = async (email: string) => (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active') RETURNING id`, [email, hash])).rows[0].id;
  const member = async (userId: string, o: string, role: string) => {
    const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [userId, o])).rows[0].id;
    await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code = $3`, [m, o, role]);
  };
  const login = async (email: string) => (await call("POST", "/auth/login", "", { email, password: PASSWORD })).token as string;
  let phone = 1000;
  const caregiver = async (key: string, name: string, muni: string) => {
    const email = `${key}@ficticio.invalid`; const id = await user(email);
    const w = (await q<{ id: string }>(`INSERT INTO workers (user_id, display_name) VALUES ($1,$2) RETURNING id`, [id, name])).rows[0].id;
    await q(`INSERT INTO worker_professional_profiles (worker_id, origin, residence_municipality, headline_role, terms_version, terms_accepted_at, privacy_version, privacy_accepted_at, contact_phone)
             VALUES ($1,'SELF_SIGNUP',$2,'Cuidador/a','t',now(),'p',now(),$3)`, [w, muni, `787555${phone++}`]);
    await q(`INSERT INTO caregiver_preferences (worker_id) VALUES ($1) ON CONFLICT DO NOTHING`, [w]); // como el registro real (194)
    await q(`UPDATE users SET phone = $2, created_at = now() - interval '5 days' WHERE id = $1`, [id, `939000${phone++}`]);
    await q(`INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, used_at) VALUES ($1,$2,now()+interval '1 hour',now())`, [id, randomBytes(32).toString("hex")]);
    const cred = (await q<{ id: string }>(`INSERT INTO caregiver_wallet_credentials (worker_id, credential_type_id, issuing_entity_name, expires_at)
                                         SELECT $1, id, 'Cruz Roja (ficticia)', '2030-01-01' FROM credential_types WHERE code='CPR' RETURNING id`, [w])).rows[0].id;
    return { email, id, worker: w, cred };
  };
  const day = (n: number, hour = 8) => { const d = new Date(Date.now() + n * 86400000); d.setUTCHours(hour + 4, 0, 0, 0); return d.toISOString(); };
  const offerBody = (i: number, over: Json = {}) => ({ title: `Cuidado diurno ficticio ${i}`, description: "Acompañamiento y apoyo en actividades diarias (dato ficticio).",
    role: "Cuidador/a", careSetting: "DOMICILIO", municipality: i % 2 ? "Ponce" : "Mayagüez", startsAt: day(3 + (i % 9), 8), endsAt: day(3 + (i % 9), 16),
    payType: "HOURLY", payAmountCents: 1500 + i * 25, seats: 2, ...over });

  if (process.env.N5E_MFA === "on") {
    // Solo Care (seedDemo) y Central: las cuentas privilegiadas ya exigen el segundo factor y no se siembra por la API.
    writeFileSync(OUT, JSON.stringify({ base, password: PASSWORD, db: DBNAME, mfa: true, accounts: { central: "central@ficticio.invalid",
      demoAdmin: "admin@demo.etnara.care", maria: "maria@demo.etnara.care", familia: "familia@demo.etnara.care" } }, null, 1));
    console.log(`N5E E2E (MFA obligatorio) listo en ${base} (base ${DBNAME}); escenario en ${OUT}`);
    const stopOnly = () => { server.close(); void db.end(); process.exit(0); };
    process.on("SIGINT", stopOnly); process.on("SIGTERM", stopOnly);
    return;
  }

  // --- Escenario ficticio de Network -------------------------------------------------------------------------------
  const A = await org("Agencia Ficticia Brisa"), N = await org("Red Ficticia Solo Network");
  const adminA = "admin.brisa@ficticio.invalid", adminN = "admin.red@ficticio.invalid";
  await member(await user(adminA), A, "ORGANIZATION_ADMIN");
  await member(await user(adminN), N, "ORGANIZATION_ADMIN");
  await q(`INSERT INTO care_recipients (organization_id, first_name, last_name, status) VALUES ($1,'Rosa','Sintética','active')`, [A]);
  const people = [["ana", "Ana Ficticia", "Ponce"], ["bea", "Bea Ficticia", "Mayagüez"], ["cora", "Cora Ficticia", "Ponce"], ["dora", "Dora Ficticia", "Ponce"],
    ["eva", "Eva Ficticia", "Ponce"], ["flor", "Flor Ficticia", "Mayagüez"]] as const;
  const cg: Record<string, Awaited<ReturnType<typeof caregiver>>> = {};
  for (const [k, n, m] of people) cg[k] = await caregiver(k, n, m);
  const tC = await login("central@ficticio.invalid");
  await call("PUT", `/platform/organizations/${A}/products`, tC, { care: true, network: true, reason: "Escenario ficticio N5E" });
  await call("PUT", `/platform/organizations/${N}/products`, tC, { care: false, network: true, reason: "Escenario ficticio N5E" });
  // Solo en esta base desechable: Network y la Wallet encendidas para recorrer los flujos (compartir credenciales exige la Wallet).
  await q(`UPDATE platform_feature_switches SET enabled = true WHERE code IN ('SHIFT_BOARD','CAREGIVER_WALLET')`);
  const evidence = [{ type: "MERCHANT_REGISTRY", issuer: "Hacienda", refLast4: "1234", expiresOn: "2030-06-30" }, { type: "REPRESENTATIVE_ID", issuer: "DTOP", refLast4: "9876" }];
  await call("POST", `/platform/organizations/${A}/network-identity`, tC, { evidence });
  // N vence pronto: aparece en «Identidades por vencer» (N5B).
  await call("POST", `/platform/organizations/${N}/network-identity`, tC, { evidence: [{ ...evidence[0], expiresOn: day(10).slice(0, 10) }, evidence[1]] });
  await q(`INSERT INTO caregiver_legal_document_versions (document_kind, version, is_current, legal_approved, approved_by, approved_at, published_url)
           VALUES ('NETWORK_APPLICATIONS','2027-01', true, true, 'Prueba ficticia N5E', now(), 'https://legal.example.invalid/network')`);

  const [tA, tN] = [await login(adminA), await login(adminN)];
  const tk: Record<string, string> = {}; for (const k of Object.keys(cg)) tk[k] = await login(cg[k].email);
  const offers: Record<string, string> = {};
  const publish = async (t: string, o: string, i: number, over: Json = {}) => {
    const id = (await call("POST", `/organizations/${o}/network/offers`, t, offerBody(i, over))).id as string;
    await call("POST", `/organizations/${o}/network/offers/${id}/publish`, t, {}); return id;
  };
  offers.conSolicitudes = await publish(tA, A, 1, { title: "Acompañamiento nocturno ficticio" });
  offers.paraSolicitar = await publish(tN, N, 2, { title: "Apoyo en el hogar ficticio (Red)" });
  offers.paraReportar = await publish(tA, A, 3, { title: "Turno de fin de semana ficticio" });
  offers.paraPausar = await publish(tA, A, 4, { title: "Respiro familiar ficticio" });
  for (let i = 10; i < 32; i++) await publish(tA, A, i); // paginación (N5B)
  offers.borrador = (await call("POST", `/organizations/${A}/network/offers`, tA, offerBody(5, { title: "Borrador ficticio" }))).id;
  // Hogar de envejecientes ficticio (RESIDENTIAL_CARE_HOME) para la regresión de hogares: sede, residente y familiar.
  const H = (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ('Hogar Ficticio Sol','RESIDENTIAL_CARE_HOME','active') RETURNING id`)).rows[0].id;
  const adminH = "admin.hogar@ficticio.invalid", famH = "familia.hogar@ficticio.invalid", cgH = "cuidadora.hogar@ficticio.invalid";
  await member(await user(adminH), H, "ORGANIZATION_ADMIN"); await member(await user(famH), H, "FAMILY"); await member(await user(cgH), H, "WORKER");
  const tH = await login(adminH);
  const sede = (await call("POST", `/organizations/${H}/establishments`, tH, { name: "Hogar Ficticio Sol · Sede Norte", address: "Calle Ficticia 1" })).establishment.id as string;
  const residente = (await call("POST", `/organizations/${H}/establishments/${sede}/residents/manage`, tH, { firstName: "Luz", lastName: "Ficticia" })).resident.id as string;
  // La familia solo ve el hogar con una relación activa con la residente (regla de Familia).
  await q(`INSERT INTO family_relationships (user_id,organization_id,care_recipient_id,relationship_type,status,can_receive_notifications)
           SELECT id, $1, $2, 'hija', 'active', true FROM users WHERE email = $3`, [H, residente, famH]);

  // Tercera organización con 25 ofertas: más de 50 en total, para recorrer la paginación de Central (N5B, 50 por página).
  const C = await org("Agencia Ficticia Coral"); const adminC = "admin.coral@ficticio.invalid";
  await member(await user(adminC), C, "ORGANIZATION_ADMIN");
  await call("PUT", `/platform/organizations/${C}/products`, tC, { care: true, network: true, reason: "Escenario ficticio N5E" });
  await call("POST", `/platform/organizations/${C}/network-identity`, tC, { evidence });
  const tCo = await login(adminC);
  for (let i = 40; i < 65; i++) await publish(tCo, C, i, { title: `Oferta Coral ficticia ${i}` });

  const apply = (k: string, o: string) => call("POST", `/me/network/offers/${o}/applications`, tk[k], { credentialIds: [cg[k].cred], consentVersion: "2027-01" });
  const apps: Record<string, string> = {};
  apps.bea = (await apply("bea", offers.conSolicitudes)).id; apps.cora = (await apply("cora", offers.conSolicitudes)).id; apps.dora = (await apply("dora", offers.conSolicitudes)).id;
  // Reportes con fechas ficticias en días distintos (para N5P: Central solo ve la fecha).
  for (const k of ["eva", "flor"]) await call("POST", `/me/network/offers/${offers.paraReportar}/flags`, tk[k], { reason: "ASKS_FOR_MONEY", note: "Pide pagar por adelantado (texto ficticio)." });

  writeFileSync(OUT, JSON.stringify({ base, password: PASSWORD, db: DBNAME, orgs: { A, N, C, H }, hogar: { sede, residente }, offers, apps,
    accounts: { adminA, adminN, adminH, famH, cgH, central: "central@ficticio.invalid", demoAdmin: "admin@demo.etnara.care", supervisor: "supervisor@demo.etnara.care",
      maria: "maria@demo.etnara.care", carlos: "carlos@demo.etnara.care", familia: "familia@demo.etnara.care",
      ...Object.fromEntries(Object.entries(cg).map(([k, v]) => [k, v.email])) } }, null, 1));
  const stopWorker = startNetworkWorker();
  console.log(`N5E E2E listo en ${base} (base ${DBNAME}); escenario en ${OUT}`);
  const stop = () => { stopWorker(); server.close(); void db.end(); process.exit(0); };
  process.on("SIGINT", stop); process.on("SIGTERM", stop);
}

main().catch((e) => { console.error(e); process.exit(1); });
