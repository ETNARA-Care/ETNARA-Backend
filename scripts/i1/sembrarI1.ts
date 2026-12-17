/**
 * I1 · Siembra del escenario FICTICIO del entorno aislado de ETNARA Network (validación privada; nunca producción).
 *
 * Se ejecuta UNA vez, como servicio temporal dentro del proyecto I1, después del bootstrap del backend (migraciones,
 * rol app_runtime y la cuenta de Central). Adapta el escenario de las pruebas locales (scripts/n5e/servidorE2E.ts):
 * todo por la API real (una copia de la app en este proceso, en 127.0.0.1) salvo lo que la API no ofrece, y solo
 * con datos inventados (correos @example.invalid, teléfonos 787-555-01xx).
 *
 * Salvaguardas: exige I1_SEMILLA=si; solo la base privada de I1 (*.railway.internal) o, en prueba local con
 * I1_SEMILLA_LOCAL=si, 127.0.0.1; rechaza NODE_ENV=production; exige la 218 aplicada y una base sin organizaciones
 * (no se puede repetir). Ningún correo sale: la llamada a Resend se intercepta en memoria y cualquier otra salida de
 * fetch a otro destino se rechaza (las demás salidas: push, almacenamiento e IA, se desactivan vaciando sus variables).
 * No imprime contraseñas, tokens ni enlaces, ni siquiera en un error: solo recuentos e ids.
 *
 * En ESTE proceso el segundo factor está apagado para poder sembrar por la API; el backend de I1 lo mantiene
 * encendido, así que cada cuenta privilegiada se inscribe al entrar por primera vez. Las sesiones que abre la siembra
 * se revocan al terminar.
 *
 * Interruptores encendidos SOLO en esta base ficticia (autorizados por Rafa el 17-dic-2026): Network (SHIFT_BOARD),
 * Wallet (CAREGIVER_WALLET) y la modalidad de proveedor independiente (INDEPENDENT_PROVIDER).
 */
import pg from "pg";

const fallo = (m: string): never => { throw new Error(m); };
const adminUrl = process.env.MIGRATIONS_DATABASE_URL ?? fallo("Falta MIGRATIONS_DATABASE_URL");
if (process.env.I1_SEMILLA !== "si") fallo("Exige I1_SEMILLA=si");
if (process.env.NODE_ENV === "production") fallo("Prohibido con NODE_ENV=production");
const host = (() => { try { return new URL(adminUrl).hostname; } catch { return fallo("MIGRATIONS_DATABASE_URL no es una URL válida"); } })(); // sin citarla
const local = process.env.I1_SEMILLA_LOCAL === "si" && /^(127\.0\.0\.1|localhost)$/.test(host);
if (!local && !host.endsWith(".railway.internal")) fallo("Solo la base privada de I1 (*.railway.internal)");
const runtimePassword = process.env.APP_RUNTIME_PASSWORD ?? fallo("Falta APP_RUNTIME_PASSWORD");
const centralEmail = (process.env.PLATFORM_ADMIN_EMAIL ?? "").toLowerCase();
if (!centralEmail.endsWith("@example.invalid")) fallo("PLATFORM_ADMIN_EMAIL debe ser una cuenta ficticia @example.invalid");
type Claves = { central: string; admin: string; cuidadora: string; profesional: string; familia: string; apoyo: string };
const claves = (() => { const v = process.env.I1_SEMILLA_CLAVES ?? fallo("Falta I1_SEMILLA_CLAVES"); try { return JSON.parse(v) as Claves; } catch { return fallo("I1_SEMILLA_CLAVES no es JSON válido"); } })();
for (const k of ["central", "admin", "cuidadora", "profesional", "familia", "apoyo"] as const) {
  if (typeof claves[k] !== "string" || claves[k].length < 16 || claves[k].length > 128) fallo(`Clave «${k}» ausente o fuera de 16–128 caracteres`);
}
if (claves.central !== process.env.PLATFORM_ADMIN_PASSWORD) fallo("La clave de Central debe coincidir con PLATFORM_ADMIN_PASSWORD");

// Este proceso: sin segundo factor (solo para sembrar), sin tareas, sin almacenamiento, sin push y sin correo real.
for (const k of Object.keys(process.env)) if (/^(VAPID_|STORAGE_|PHOTO_STORAGE_|BILLING_STORAGE_|AWS_|TOWER_AI_|TURNSTILE_)/.test(k)) delete process.env[k];
process.env.MFA_ENFORCEMENT = "off";
delete process.env.MFA_EMAIL_TRANSPORT; delete process.env.MFA_EMAIL_CAPTURE_FILE;
process.env.NETWORK_JOB = "off"; process.env.PUSH_ENABLED = "off";
process.env.RESEND_API_KEY = "semilla-i1-sin-envio";
const rt = new URL(adminUrl); rt.username = "app_runtime"; rt.password = runtimePassword;
process.env.DATABASE_URL = rt.toString();

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const realFetch = globalThis.fetch;
const correos: Array<{ to: string; html: string }> = [];
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://api.resend.com/")) {
    const b = JSON.parse(String(init?.body ?? "{}"));
    correos.push({ to: Array.isArray(b.to) ? b.to[0] : b.to, html: String(b.html ?? "") });
    return new Response(JSON.stringify({ id: `semilla-${correos.length}` }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) throw new Error("Salida de red bloqueada en la siembra de I1");
  return realFetch(input as never, init);
}) as typeof fetch;

async function main() {
  const db = new pg.Client({ connectionString: adminUrl }); await db.connect();
  const q = <T extends pg.QueryResultRow = pg.QueryResultRow>(s: string, p: unknown[] = []) => db.query<T>(s, p);
  const inicio = (await q<{ t: Date }>(`SELECT now() AS t`)).rows[0].t; // reloj de la base: el mismo que sessions.created_at
  try {
    if (!(await q(`SELECT 1 FROM schema_migrations WHERE filename LIKE '218\\_%'`)).rowCount) fallo("La migración 218 no está aplicada: primero el bootstrap del backend");
    if (Number((await q<{ n: string }>(`SELECT count(*)::text n FROM organizations`)).rows[0].n) !== 0) fallo("La base ya tiene organizaciones: la siembra de I1 no se repite");
    if (!(await q(`SELECT 1 FROM platform_admins pa JOIN users u ON u.id = pa.user_id WHERE lower(u.email) = $1`, [centralEmail])).rowCount) fallo("No existe la cuenta de Central del bootstrap");

    // Interruptores y versión legal, solo en esta base ficticia.
    await q(`UPDATE platform_feature_switches SET enabled = true WHERE code IN ('SHIFT_BOARD','CAREGIVER_WALLET')`);
    // Modalidad de proveedor independiente: las tres llaves de la 163, como en una activación real (autorización de
    // operación de un solo uso y 15 minutos + variable del servidor SOLO en este proceso + Central por la API).
    await q(`SELECT * FROM app_ops_authorize_modality_activation('INDEPENDENT_PROVIDER', 'Rafa (autorización de I1, 17-dic-2026)', 'Solo I1: cuenta ficticia de profesional independiente', 15)`);
    process.env.INDEPENDENT_MODALITY_ACTIVATION_ALLOWED = "on";
    await q(`INSERT INTO caregiver_legal_document_versions (document_kind, version, is_current, legal_approved, approved_by, approved_at, published_url)
             VALUES ('NETWORK_APPLICATIONS','2027-01', true, true, 'I1 ficticio', now(), 'https://legal.example.invalid/network')`);

    const { hashPassword } = await import("../../src/security/password.js");
    const { createApp } = await import("../../src/app.js");
    const server = createApp().listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      const call = async (method: string, path: string, token: string, body?: Json) => {
        const res = await realFetch(base + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
        let json: Json = {}; try { json = JSON.parse(await res.text()); } catch { /* vacío */ }
        if (res.status >= 400) throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, ":id")} → ${res.status} ${String(json.error ?? "")}`);
        return json;
      };
      const login = async (email: string, password: string) => (await call("POST", "/auth/login", "", { email, password })).token as string;
      const hashes = new Map<string, string>();
      const hashDe = async (pw: string) => { if (!hashes.has(pw)) hashes.set(pw, await hashPassword(pw)); return hashes.get(pw)!; };
      const org = async (name: string, type = "HOME_CARE_AGENCY") => (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,$2,'active') RETURNING id`, [name, type])).rows[0].id;
      const user = async (email: string, pw: string) => (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active') RETURNING id`, [email, await hashDe(pw)])).rows[0].id;
      const member = async (userId: string, o: string, role: string) => {
        const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [userId, o])).rows[0].id;
        await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code = $3`, [m, o, role]);
      };
      let tel = 10;
      const caregiver = async (key: string, name: string, muni: string, pw: string) => {
        const email = `${key}@example.invalid`; const id = await user(email, pw);
        const w = (await q<{ id: string }>(`INSERT INTO workers (user_id, display_name) VALUES ($1,$2) RETURNING id`, [id, name])).rows[0].id;
        await q(`INSERT INTO worker_professional_profiles (worker_id, origin, residence_municipality, headline_role, terms_version, terms_accepted_at, privacy_version, privacy_accepted_at, contact_phone)
                 VALUES ($1,'SELF_SIGNUP',$2,'Cuidador/a','t',now(),'p',now(),$3)`, [w, muni, `78755501${String(tel++).padStart(2, "0")}`]);
        await q(`INSERT INTO caregiver_preferences (worker_id) VALUES ($1) ON CONFLICT DO NOTHING`, [w]);
        await q(`UPDATE users SET phone = $2, created_at = now() - interval '5 days' WHERE id = $1`, [id, `78755501${String(tel++).padStart(2, "0")}`]);
        // Correo verificado como en el registro real: un enlace de un solo uso ya usado (su valor no se conserva).
        await q(`INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, used_at) VALUES ($1, encode(gen_random_bytes(32), 'hex'), now() + interval '1 hour', now())`, [id]);
        const cred = (await q<{ id: string }>(`INSERT INTO caregiver_wallet_credentials (worker_id, credential_type_id, issuing_entity_name, expires_at)
                                             SELECT $1, id, 'Entidad ficticia de RCP', '2030-01-01' FROM credential_types WHERE code='CPR' RETURNING id`, [w])).rows[0].id;
        return { email, id, worker: w, cred, pw };
      };
      const day = (n: number, hour = 8) => { const d = new Date(Date.now() + n * 86400000); d.setUTCHours(hour + 4, 0, 0, 0); return d.toISOString(); };
      const offerBody = (i: number, over: Json = {}) => ({ title: `Cuidado diurno ficticio ${i}`, description: "Acompañamiento y apoyo en actividades diarias (dato ficticio).",
        role: "Cuidador/a", careSetting: "DOMICILIO", municipality: i % 2 ? "Ponce" : "Mayagüez", startsAt: day(3 + (i % 9), 8), endsAt: day(3 + (i % 9), 16),
        payType: "HOURLY", payAmountCents: 1500 + i * 25, seats: 2, ...over });

      // Organizaciones y cuentas ficticias.
      const A = await org("Agencia Ficticia Brisa"), N = await org("Red Ficticia Solo Network");
      const adminA = "admin.agencia@example.invalid", adminN = "admin.red@example.invalid";
      await member(await user(adminA, claves.admin), A, "ORGANIZATION_ADMIN");
      await member(await user(adminN, claves.apoyo), N, "ORGANIZATION_ADMIN");
      await q(`INSERT INTO care_recipients (organization_id, first_name, last_name, status) VALUES ($1,'Rosa','Sintética','active')`, [A]);
      const cg: Record<string, Awaited<ReturnType<typeof caregiver>>> = {};
      cg.cuidadora = await caregiver("cuidadora", "Ana Ficticia", "Ponce", claves.cuidadora);
      for (const [k, n, m] of [["bea", "Bea Ficticia", "Mayagüez"], ["cora", "Cora Ficticia", "Ponce"], ["dora", "Dora Ficticia", "Ponce"],
        ["eva", "Eva Ficticia", "Ponce"], ["flor", "Flor Ficticia", "Mayagüez"]] as const) cg[k] = await caregiver(`${k}.ficticia`, n, m, claves.apoyo);

      const tC = await login(centralEmail, claves.central);
      await call("PUT", `/platform/organizations/${A}/products`, tC, { care: true, network: true, reason: "Escenario ficticio I1" });
      await call("PUT", `/platform/organizations/${N}/products`, tC, { care: false, network: true, reason: "Escenario ficticio I1" });
      const evidence = [{ type: "MERCHANT_REGISTRY", issuer: "Hacienda", refLast4: "1234", expiresOn: "2030-06-30" }, { type: "REPRESENTATIVE_ID", issuer: "DTOP", refLast4: "9876" }];
      await call("POST", `/platform/organizations/${A}/network-identity`, tC, { evidence });
      await call("POST", `/platform/organizations/${N}/network-identity`, tC, { evidence: [{ ...evidence[0], expiresOn: day(10).slice(0, 10) }, evidence[1]] });

      const [tA, tN] = [await login(adminA, claves.admin), await login(adminN, claves.apoyo)];
      const tk: Record<string, string> = {}; for (const k of Object.keys(cg)) tk[k] = await login(cg[k].email, cg[k].pw);
      const publish = async (t: string, o: string, i: number, over: Json = {}) => {
        const id = (await call("POST", `/organizations/${o}/network/offers`, t, offerBody(i, over))).id as string;
        await call("POST", `/organizations/${o}/network/offers/${id}/publish`, t, {}); return id;
      };
      const offers: Record<string, string> = {};
      offers.conSolicitudes = await publish(tA, A, 1, { title: "Acompañamiento nocturno ficticio" });
      offers.paraSolicitar = await publish(tN, N, 2, { title: "Apoyo en el hogar ficticio (Red)" });
      offers.paraReportar = await publish(tA, A, 3, { title: "Turno de fin de semana ficticio" });
      offers.paraPausar = await publish(tA, A, 4, { title: "Respiro familiar ficticio" });
      for (let i = 10; i < 16; i++) await publish(tA, A, i);
      offers.borrador = (await call("POST", `/organizations/${A}/network/offers`, tA, offerBody(5, { title: "Borrador ficticio" }))).id;

      // Hogar ficticio con sede, residente y familiar (regla de Familia: relación activa con la residente).
      const H = await org("Hogar Ficticio Sol", "RESIDENTIAL_CARE_HOME");
      const adminH = "admin.hogar@example.invalid", famH = "familia@example.invalid";
      await member(await user(adminH, claves.apoyo), H, "ORGANIZATION_ADMIN");
      await member(await user(famH, claves.familia), H, "FAMILY");
      const tH = await login(adminH, claves.apoyo);
      const sede = (await call("POST", `/organizations/${H}/establishments`, tH, { name: "Hogar Ficticio Sol · Sede Norte", address: "Calle Ficticia 1" })).establishment.id as string;
      const residente = (await call("POST", `/organizations/${H}/establishments/${sede}/residents/manage`, tH, { firstName: "Luz", lastName: "Ficticia" })).resident.id as string;
      await q(`INSERT INTO family_relationships (user_id,organization_id,care_recipient_id,relationship_type,status,can_receive_notifications)
               SELECT id, $1, $2, 'hija', 'active', true FROM users WHERE email = $3`, [H, residente, famH]);

      // Solicitudes y reportes ficticios.
      const apply = (k: string, o: string) => call("POST", `/me/network/offers/${o}/applications`, tk[k], { credentialIds: [cg[k].cred], consentVersion: "2027-01" });
      for (const k of ["bea", "cora", "dora"]) await apply(k, offers.conSolicitudes);
      for (const k of ["eva", "flor"]) await call("POST", `/me/network/offers/${offers.paraReportar}/flags`, tk[k], { reason: "ASKS_FOR_MONEY", note: "Pide pagar por adelantado (texto ficticio)." });

      // Profesional independiente (solo Care): creado por Central y activado con la invitación real, cuyo correo se
      // intercepta en memoria (nunca se envía ni se imprime).
      await call("PATCH", "/platform/modalities/INDEPENDENT_PROVIDER", tC, { enabled: true, reason: "Solo I1: cuenta ficticia de profesional independiente (autorizado por Rafa, 17-dic-2026)" });
      const P = (await call("POST", "/platform/organizations", tC, { name: "Práctica Ficticia Paz", organizationType: "INDEPENDENT_PROVIDER" })).organization.id as string;
      const antes = correos.length;
      await call("POST", `/platform/organizations/${P}/admin-invitations`, tC, { email: "profesional@example.invalid" });
      const invitacion = correos.slice(antes).find((c) => c.to === "profesional@example.invalid") ?? fallo("No se generó la invitación del profesional");
      const token = /token=([0-9a-f]{64})/i.exec(invitacion.html)?.[1] ?? fallo("La invitación del profesional no trae enlace");
      await call("POST", "/platform/admin-invitations/activate", "", { token, password: claves.profesional, professionalName: "Paz Ficticia" });

      // Las sesiones que abrió la siembra no se reutilizan: se revocan.
      const revocadas = (await q(`UPDATE sessions SET revoked_at = now() WHERE created_at >= $1 AND revoked_at IS NULL`, [inicio])).rowCount;

      const n = async (sql: string) => Number((await q<{ n: string }>(sql)).rows[0].n);
      const resumen = {
        organizaciones: await n(`SELECT count(*)::text n FROM organizations`),
        usuarios: await n(`SELECT count(*)::text n FROM users`),
        correosNoFicticios: await n(`SELECT count(*)::text n FROM users WHERE email IS NOT NULL AND email NOT LIKE '%@example.invalid'`),
        ofertasPublicadas: await n(`SELECT count(*)::text n FROM network_offers WHERE status = 'PUBLISHED'`),
        solicitudes: await n(`SELECT count(*)::text n FROM network_applications`),
        sesionesDeSiembraRevocadas: revocadas,
        correosInterceptados: correos.length,
      };
      if (resumen.correosNoFicticios !== 0) fallo("Hay cuentas con correo no ficticio");
      process.stdout.write(`I1 · siembra completa ${JSON.stringify(resumen)}\n`);
    } finally {
      await new Promise((r) => server.close(() => r(null)));
    }
  } finally {
    await db.end();
  }
}

// Un error de la base o de la API puede citar datos de entrada: se informa solo un mensaje propio o el código.
main().then(() => process.exit(0), (e) => {
  const m = (e as Error).message ?? "";
  const propio = /^(Exige|Prohibido|Solo |Falta|La |No |Hay |PLATFORM_|MIGRATIONS_|I1_|Clave |(GET|POST|PUT|PATCH|DELETE) \/)/.test(m);
  process.stdout.write(`I1 · siembra FALLIDA: ${propio ? m : `${(e as Error).name ?? "Error"} ${(e as { code?: string }).code ?? ""}`}\n`);
  process.exit(1);
});
