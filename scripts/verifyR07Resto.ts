/**
 * R07-RESTO (L4 del expediente de cierre) — 19-dic-2026. Datos FICTICIOS, base desechable, ningún correo real:
 * el proveedor (Resend) se simula dentro del proceso e imita su idempotencia (una clave ya vista devuelve el primer
 * resultado y no envía de nuevo).
 *
 * Cubre los envíos que quedaban sin tiempo límite ni idempotencia:
 *   C. Código para firmar un contrato (POST /organizations/:o/contracts/versions/:v/signature-code).
 *   S. Autorregistro de cuidadores: confirmación y «ya tienes cuenta» (processSignupRequest).
 *   W. Avisos de vencimiento de la cartera del cuidador (runWalletCycle).
 * Para cada uno: ninguna transacción abierta mientras responde el proveedor, tiempo límite, reintento sin duplicar
 * y estado coherente cuando el proveedor falla.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> \
 *     npx tsx scripts/verifyR07Resto.ts [all|contracts|caregivers]
 * En la CI la parte «contracts» corre junto a las verificaciones del módulo contractual (antes de que otras
 * verificaciones reviertan migraciones de la base compartida) y la parte «caregivers» tras las de la cartera.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import pg from "pg";
import { applyPendingMigrations } from "./lib/runMigrations.js";

// Base PROPIA desechable (como verifyContract158): encender «Contratos» deja filas en organization_features y en su
// historial (solo se puede añadir), y en la base compartida de la CI romperían la reversión de 146 que corre después.
const serverUrl = process.env.MIGRATIONS_DATABASE_URL;
const adminUrl = serverUrl;
if (!adminUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(adminUrl)) throw new Error("Hosted database refused");

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail: unknown = "") => results.push({ check: name, pass, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });

// ---------------------------------------------------------------- proveedor simulado con idempotencia de Resend
type Mode = "ok" | "fail500" | "reject422" | "hang" | "slow" | "fail500-then-ok";
let mode: Mode = "ok";
let slowMs = 0;
let onRequest: (() => Promise<void>) | null = null;
const posts: Array<{ key: string | undefined; body: string; to: string; subject: string; html: string }> = [];
const delivered = new Map<string, { id: string; body: string }>(); // clave → primer resultado
const deliveries: Array<{ to: string; subject: string; html: string }> = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://challenges.cloudflare.com/")) return new Response(JSON.stringify({ success: true }), { status: 200 });
  if (!url.startsWith("https://api.resend.com/")) return realFetch(input as never, init);
  const headers = (init?.headers ?? {}) as Record<string, string>;
  const key = headers["Idempotency-Key"];
  const raw = String(init?.body ?? "{}");
  const b = JSON.parse(raw);
  posts.push({ key, body: raw, to: b.to, subject: b.subject, html: b.html });
  if (onRequest) await onRequest();
  const current = mode;
  if (current === "fail500-then-ok") mode = "ok";
  if (current === "hang") {
    return new Promise<Response>((_r, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }));
  }
  if (current === "slow") await new Promise((r) => setTimeout(r, slowMs));
  if (current === "reject422") return new Response(JSON.stringify({ name: "validation_error" }), { status: 422 });
  // Resend: misma clave → primer resultado, sin enviar otra vez (aunque la primera petición «fallara» para el cliente).
  if (key && delivered.has(key)) {
    if (delivered.get(key)!.body !== raw) return new Response(JSON.stringify({ name: "invalid_idempotent_request" }), { status: 409 });
    return new Response(JSON.stringify({ id: delivered.get(key)!.id }), { status: 200 });
  }
  const id = randomUUID();
  if (key) delivered.set(key, { id, body: raw });
  deliveries.push({ to: b.to, subject: b.subject, html: b.html });
  // «fail500»: el correo SÍ salió, pero la respuesta se pierde (el caso ambiguo de verdad).
  if (current === "fail500" || current === "fail500-then-ok") return new Response("{}", { status: 500 });
  return new Response(JSON.stringify({ id }), { status: 200 });
}) as typeof fetch;
process.env.RESEND_API_KEY = "test-only-not-a-key";
process.env.TURNSTILE_SECRET_KEY = "test-turnstile-secret-only";
process.env.CAREGIVER_SIGNUP_HMAC_SECRET = "test-only-hmac-secret-0123456789abcdef";
const PART = process.argv[2] ?? "all";
if (!["all", "contracts", "caregivers"].includes(PART)) throw new Error("usage: verifyR07Resto.ts [all|contracts|caregivers]");
const reset = (m: Mode = "ok") => { mode = m; posts.length = 0; deliveries.length = 0; onRequest = null; };

async function main() {
  const own = `etnara_r07_${randomBytes(4).toString("hex")}`;
  const srv = new pg.Client({ connectionString: serverUrl }); await srv.connect();
  await srv.query(`CREATE DATABASE ${own}`);
  const ownUrlObj = new URL(serverUrl!); ownUrlObj.pathname = `/${own}`; const ownUrl = ownUrlObj.toString();
  { const m = new pg.Client({ connectionString: ownUrl }); await m.connect(); const log = console.log; console.log = () => undefined;
    try { await applyPendingMigrations(m, join(process.cwd(), "migrations")); } finally { console.log = log; await m.end(); } }
  const db = new pg.Client({ connectionString: ownUrl });
  await db.connect();
  const q = <T extends pg.QueryResultRow = pg.QueryResultRow>(s: string, p: unknown[] = []) => db.query<T>(s, p);
  const runtimePassword = randomBytes(24).toString("hex");
  await q(`ALTER ROLE app_runtime WITH LOGIN PASSWORD '${runtimePassword}'`);
  const u = new URL(ownUrl); u.username = "app_runtime"; u.password = runtimePassword;
  process.env.DATABASE_URL = u.toString();
  process.env.CONTRACTS_MODULE = "on";
  process.env.CONTRACTS_TEST_SIGNING = "on";
  /** Sesiones de la app (app_runtime) con una transacción abierta en este momento. */
  const openRuntimeTx = async () => Number((await q<{ n: string }>(`SELECT count(*) n FROM pg_stat_activity WHERE usename='app_runtime' AND datname=current_database() AND state LIKE 'idle in transaction%'`)).rows[0].n);

  const { hashPassword } = await import("../src/security/password.js");
  const { createApp } = await import("../src/app.js");
  const { pool } = await import("../src/config/db.js");
  const { RESEND_TIMEOUT_MS } = await import("../src/modules/email/email.service.js");
  const { processSignupRequest } = await import("../src/modules/caregiverProfile/caregiverSignup.service.js");
  const { runWalletCycle } = await import("../src/modules/caregiverWallet/walletJob.js");
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const password = randomBytes(18).toString("hex");
  const hash = await hashPassword(password);
  const tag = randomUUID().slice(0, 8).toLowerCase();
  async function call(method: string, path: string, token: string, body?: Json) {
    const res = await realFetch(base + path, { method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    let json: Json = {}; try { json = JSON.parse(await res.text()); } catch { /* vacío */ }
    return { status: res.status, body: json };
  }
  const user = async (k: string) => {
    const email = `r07-${k}-${tag}@example.invalid`;
    return { email, id: (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active') RETURNING id`, [email, hash])).rows[0].id, token: "" };
  };
  const login = async (p: { email: string; token: string }, orgId?: string) => {
    const r = await call("POST", "/auth/login", "", { email: p.email, password });
    if (r.status !== 200) throw new Error(`login ${r.status}`);
    p.token = r.body.token;
    if (orgId) await call("POST", "/me/active-organization", p.token, { organizationId: orgId });
  };
  const keyLeaks = (key: string | undefined, secrets: string[]) => !key || secrets.some((s) => s && key.includes(s));

  if (PART !== "caregivers") {
  // ================================================================ C. Código para firmar un contrato
  const org = (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,'HOME_CARE_AGENCY','active') RETURNING id`, [`Agencia Ficticia R07 ${tag}`])).rows[0].id;
  const admins = [] as Array<{ email: string; id: string; token: string }>;
  for (let i = 0; i < 7; i++) {
    const a = await user(`admin${i}`);
    const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [a.id, org])).rows[0].id;
    await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code='ORGANIZATION_ADMIN'`, [m, org]);
    await login(a, org);
    admins.push(a);
  }
  const central = await user("central");
  await q(`INSERT INTO platform_admins (user_id) VALUES ($1)`, [central.id]);
  await login(central);
  // «Contratos» se enciende por la ruta de Central (como verifyContract158), no escribiendo en la tabla.
  const feat = await call("PUT", `/platform/organizations/${org}/features/CONTRACTS`, central.token, { enabled: true, reason: "Ensayo R07-RESTO (ficticio)" });
  check("C00. Central enciende «Contratos» en la agencia ficticia", feat.status === 200, [feat.status, feat.body.error]);
  const BANNER = "DOCUMENTO FICTICIO DE PRUEBA — sin valor legal. No es el contrato oficial de ETNARA Care.";
  const text = `${BANNER}\n\n1. Objeto (ficticio). Texto para verificar el envío del código.\n`;
  const doc = await call("POST", "/platform/contracts/documents", central.token, { code: `TEST_R07_${tag.toUpperCase()}`, title: `[PRUEBA] Acuerdo R07 ${tag}`, kind: "OTHER", isTest: true });
  const ver = await call("POST", `/platform/contracts/documents/${doc.body.document?.id}/versions`, central.token, { versionLabel: "1.0", body: text });
  const versionId = ver.body.version?.id as string;
  const sha = ver.body.version?.content_sha256 as string;
  const pub = await call("POST", `/platform/contracts/versions/${versionId}/publish`, central.token);
  check("C0. Preparación: documento de prueba publicado", doc.status === 201 && ver.status === 201 && pub.status === 200, [doc.status, doc.body.error, ver.status, ver.body.error, pub.status, pub.body.error]);
  const SIGN = { signerFullName: "Ana Ficticia Prueba", signerTitle: "Presidenta (ficticia)", confirmAuthority: true, confirm: true };
  const requestCode = (a: { token: string }) => call("POST", `/organizations/${org}/contracts/versions/${versionId}/signature-code`, a.token, { contentSha256: sha, ...SIGN });
  const challenge = async (id: string | undefined) => id ? (await q<{ delivery_status: string; code_hash: string }>(`SELECT delivery_status, code_hash FROM contract_signature_challenges WHERE id=$1`, [id])).rows[0] : undefined;
  const lastChallengeOf = async (userId: string) => (await q<{ id: string; delivery_status: string; code_hash: string }>(`SELECT id, delivery_status, code_hash FROM contract_signature_challenges WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1`, [userId])).rows[0];

  // C1: proveedor lento: mientras responde, el reto ya está confirmado en la base y la app no tiene transacciones abiertas.
  reset("slow"); slowMs = 1500;
  const duringC1: { committed?: boolean; openTx?: number } = {};
  onRequest = async () => {
    const c = await lastChallengeOf(admins[0].id);
    duringC1.committed = !!c && c.delivery_status === "pending"; duringC1.openTx = await openRuntimeTx();
  };
  const c1 = await requestCode(admins[0]);
  const c1row = await challenge(c1.body.challengeId);
  check("C1. Proveedor lento (1,5 s): el reto ya está guardado y confirmado y la app no tiene ninguna transacción abierta mientras espera; después, 201 y «sent»",
    c1.status === 201 && duringC1.committed === true && duringC1.openTx === 0 && c1row?.delivery_status === "sent", { status: c1.status, duringC1, row: c1row?.delivery_status });
  const k1 = posts[0]?.key;
  check("C1b. Lleva clave de idempotencia que no contiene el código, el id del reto, el correo ni la huella guardada",
    posts.length === 1 && !!k1 && /^contract-code\/[0-9a-f]{40}$/.test(k1) && !keyLeaks(k1, [c1.body.challengeId, admins[0].email, c1row?.code_hash ?? "x", deliveries[0]?.html.match(/>(\d{6})</)?.[1] ?? "x"]), k1);

  // C2: respuesta ambigua (el correo salió pero la respuesta se perdió): UN reintento con la misma clave y el mismo cuerpo,
  // un solo correo entregado, y el código sirve.
  reset("fail500-then-ok");
  const c2 = await requestCode(admins[1]);
  const c2row = await challenge(c2.body.challengeId);
  check("C2. Respuesta ambigua (500 tras enviar): un reintento con la MISMA clave y el MISMO cuerpo; un solo correo entregado; 201 y «sent»",
    c2.status === 201 && posts.length === 2 && posts[0].key === posts[1].key && posts[0].body === posts[1].body && deliveries.length === 1 && c2row?.delivery_status === "sent",
    { status: c2.status, posts: posts.length, deliveries: deliveries.length, row: c2row?.delivery_status });

  // C3: proveedor colgado: tiempo límite (2 × RESEND_TIMEOUT_MS como máximo), 503 y el código queda «failed» (no sirve).
  reset("hang");
  const t3 = Date.now();
  const c3 = await requestCode(admins[2]);
  const c3ms = Date.now() - t3;
  const c3row = await lastChallengeOf(admins[2].id);
  check(`C3. Proveedor que no responde: la petición termina en ≤ 2 × ${RESEND_TIMEOUT_MS / 1000} s con 503; el código queda «failed» y ninguna transacción queda abierta`,
    c3.status === 503 && c3.body.error === "CONTRACT_CODE_DELIVERY_FAILED" && c3ms < 2 * RESEND_TIMEOUT_MS + 3000 && c3row?.delivery_status === "failed" && posts.length === 2 && posts[0].key === posts[1].key && (await openRuntimeTx()) === 0,
    { status: c3.status, ms: c3ms, row: c3row?.delivery_status, posts: posts.length });

  // C4: rechazo definitivo (422): no se reintenta; 503; «failed».
  reset("reject422");
  const c4 = await requestCode(admins[3]);
  const c4row = await lastChallengeOf(admins[3].id);
  check("C4. Rechazo definitivo (422): una sola petición, sin reintento; 503 y el código queda «failed»", c4.status === 503 && posts.length === 1 && c4row?.delivery_status === "failed", { status: c4.status, posts: posts.length, row: c4row?.delivery_status });

  // C5: doble clic / reintento del cliente: 5 peticiones simultáneas de la misma persona → un solo código y un solo correo.
  reset("slow"); slowMs = 300;
  const burst = await Promise.all(Array.from({ length: 5 }, () => requestCode(admins[4])));
  const created = Number((await q<{ n: string }>(`SELECT count(*) n FROM contract_signature_challenges WHERE user_id=$1`, [admins[4].id])).rows[0].n);
  check("C5. Cinco peticiones simultáneas de la misma persona: exactamente un 201 (las demás 429 RESEND_TOO_SOON), un reto y un correo",
    burst.filter((r) => r.status === 201).length === 1 && burst.filter((r) => r.status === 429 && r.body.error === "CONTRACT_CODE_RESEND_TOO_SOON").length === 4 && created === 1 && deliveries.length === 1,
    { statuses: burst.map((r) => r.status), created, deliveries: deliveries.length });

  // C6: el código de un envío confirmado sirve para firmar; uno «failed» no (estado coherente tras un fallo).
  reset("ok");
  const c6 = await requestCode(admins[5]);
  const code6 = deliveries[0]?.html.match(/>(\d{6})</)?.[1];
  const failedChallenge = (await lastChallengeOf(admins[2].id))?.id ?? randomUUID();
  const accFailed = await call("POST", `/organizations/${org}/contracts/versions/${versionId}/accept`, admins[2].token, { contentSha256: sha, ...SIGN, challengeId: failedChallenge, code: "000000" });
  const acc6 = await call("POST", `/organizations/${org}/contracts/versions/${versionId}/accept`, admins[5].token, { contentSha256: sha, ...SIGN, challengeId: c6.body.challengeId, code: code6 });
  check("C6. Tras un fallo, el código «failed» no permite firmar; un código confirmado sí (201)", accFailed.status >= 400 && accFailed.status < 500 && c6.status === 201 && acc6.status === 201, [accFailed.status, accFailed.body.error, c6.status, acc6.status]);

    await call("PUT", `/platform/organizations/${org}/features/CONTRACTS`, central.token, { enabled: false, reason: "Fin del ensayo R07-RESTO (ficticio)" });
  }
  if (PART !== "contracts") {
    const existing = await user("existing");
  // ================================================================ S. Autorregistro de cuidadores
  // El alta exige el interruptor y versiones legales aprobadas. Se guarda el estado del catálogo y se restaura al final.
  const legalBefore = (await q<{ document_kind: string; version: string; published_url: string | null; legal_approved: boolean; approved_by: string | null; approved_at: string | null }>(
    `SELECT document_kind, version, published_url, legal_approved, approved_by, approved_at FROM caregiver_legal_document_versions WHERE is_current`)).rows;
  const switchBefore = (await q<{ code: string; enabled: boolean }>(`SELECT code, enabled FROM platform_feature_switches WHERE code IN ('CAREGIVER_PROFILE_SIGNUP','CAREGIVER_WALLET')`)).rows;
  await q(`UPDATE caregiver_legal_document_versions SET published_url = coalesce(published_url, 'https://legal.example.invalid/' || lower(document_kind) || '/' || version), legal_approved = true, approved_by = coalesce(approved_by, 'Prueba ficticia'), approved_at = coalesce(approved_at, now()) WHERE is_current AND NOT legal_approved`);
  await q(`UPDATE platform_feature_switches SET enabled = true WHERE code = 'CAREGIVER_PROFILE_SIGNUP'`);
  const newEmail = `r07-signup-${tag}@example.invalid`;
  reset("fail500-then-ok");
  await processSignupRequest(newEmail, "turnstile-ok", "203.0.113.7");
  const link = deliveries[0]?.html.match(/token=([^"&<]+)/)?.[1];
  check("S1. Alta nueva con respuesta ambigua: un reintento con la misma clave y el mismo cuerpo; un solo correo; la clave no contiene el token ni el correo",
    posts.length === 2 && posts[0].key === posts[1].key && posts[0].body === posts[1].body && deliveries.length === 1 && /^caregiver-signup\/[0-9a-f]{40}$/.test(posts[0].key ?? "") && !keyLeaks(posts[0].key, [decodeURIComponent(link ?? "x"), newEmail]),
    { posts: posts.length, deliveries: deliveries.length, key: posts[0]?.key });
  reset("hang");
  const tS = Date.now();
  await processSignupRequest(existing.email, "turnstile-ok", "203.0.113.8");
  const sMs = Date.now() - tS;
  check(`S2. «Ya tienes cuenta» con el proveedor colgado: termina en ≤ 2 × ${RESEND_TIMEOUT_MS / 1000} s, sin lanzar y sin transacciones abiertas`,
    posts.length === 2 && posts[0].key === posts[1].key && sMs < 2 * RESEND_TIMEOUT_MS + 3000 && (await openRuntimeTx()) === 0, { posts: posts.length, ms: sMs });
  reset("ok");
  await processSignupRequest(`r07-signup2-${tag}@example.invalid`, "turnstile-ok", "203.0.113.9");
  await processSignupRequest(`r07-signup3-${tag}@example.invalid`, "turnstile-ok", "203.0.113.10");
  check("S3. Dos solicitudes distintas llevan claves distintas (la idempotencia no bloquea solicitudes legítimas)", posts.length === 2 && posts[0].key !== posts[1].key && deliveries.length === 2, posts.map((p) => p.key));

  // ================================================================ W. Avisos de vencimiento de la cartera
  await q(`UPDATE platform_feature_switches SET enabled = true WHERE code = 'CAREGIVER_WALLET'`);
  const cg = await user("caregiver");
  const workerId = (await q<{ id: string }>(`INSERT INTO workers (user_id, display_name) VALUES ($1,'Cuidadora Ficticia R07') RETURNING id`, [cg.id])).rows[0].id;
  const asCaregiver = async (s: string, p: unknown[] = []) => {
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(`SELECT set_config('app.current_user_id',$1,true), set_config('app.current_org_id','',true), set_config('app.is_superadmin','false',true)`, [cg.id]);
      const r = await c.query(s, p); await c.query("COMMIT"); return r;
    } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
  };
  const credId = (await asCaregiver(`SELECT public.app_wallet_create_credential('CPR', NULL, NULL, (current_date + 5)) AS id`)).rows[0].id as string;
  const alertRow = async () => (await q<{ email_status: string; email_attempts: number }>(`SELECT email_status, email_attempts FROM caregiver_credential_alerts WHERE credential_id=$1`, [credId])).rows;

  // W1: proveedor colgado: el ciclo termina (tiempo límite), el aviso queda «failed» (se reintentará) y la tarea sigue.
  reset("hang");
  const tW = Date.now();
  const w1 = await runWalletCycle();
  const wMs = Date.now() - tW;
  const w1rows = await alertRow();
  check(`W1. Proveedor colgado: el ciclo de la tarea termina en ≤ 2 × ${RESEND_TIMEOUT_MS / 1000} s; el aviso queda «failed» con 1 intento`,
    w1.alertsFailed === 1 && wMs < 2 * RESEND_TIMEOUT_MS + 3000 && w1rows.length === 1 && w1rows[0].email_status === "failed" && w1rows[0].email_attempts === 1 && posts.length === 2,
    { w1, ms: wMs, rows: w1rows });
  const wKey = posts[0]?.key;
  // W2: la respuesta anterior se perdió pero el correo pudo salir; el siguiente ciclo reutiliza la clave: no hay duplicado.
  // (Se simula que el envío colgado SÍ llegó: el proveedor ya conoce la clave.)
  delivered.set(wKey!, { id: randomUUID(), body: posts[0].body });
  reset("ok");
  const w2 = await runWalletCycle();
  const w2rows = await alertRow();
  check("W2. Reintento en el ciclo siguiente: misma clave y cuerpo; el proveedor no envía otra vez (0 entregas nuevas) y el aviso queda «sent»",
    w2.alertsEmailed === 1 && posts.length === 1 && posts[0].key === wKey && deliveries.length === 0 && w2rows[0].email_status === "sent", { w2, posts: posts.length, deliveries: deliveries.length, rows: w2rows });
  check("W2b. La clave del aviso no contiene el correo ni identificadores en claro", /^wallet-expiry\/[0-9a-f]{40}$/.test(wKey ?? "") && !keyLeaks(wKey, [cg.email, credId, workerId]), wKey);

  // W3: dos instancias de la tarea a la vez sobre un aviso nuevo (proveedor lento): un solo correo entregado.
  const credId2 = (await asCaregiver(`SELECT public.app_wallet_create_credential('CPR', NULL, NULL, (current_date + 20)) AS id`)).rows[0].id as string;
  reset("slow"); slowMs = 400;
  const [ia, ib] = await Promise.all([runWalletCycle(), runWalletCycle()]);
  const rows3 = (await q<{ email_status: string }>(`SELECT email_status FROM caregiver_credential_alerts WHERE credential_id=$1`, [credId2])).rows;
  check("W3. Dos instancias de la tarea al mismo tiempo: las dos piden el envío con la MISMA clave; el proveedor entrega un solo correo; el aviso queda «sent»",
    posts.length === 2 && posts[0].key === posts[1].key && deliveries.length === 1 && rows3.length === 1 && rows3[0].email_status === "sent", { ia, ib, posts: posts.length, deliveries: deliveries.length });

  // W4: al cambiar la fecha, los avisos se crean de nuevo y el nuevo aviso con el mismo umbral SÍ se entrega (clave nueva).
  await asCaregiver(`SELECT public.app_wallet_update_credential($1, NULL, NULL, (current_date + 6))`, [credId]);
  reset("ok");
  await runWalletCycle();
  const rows4 = await alertRow();
  check("W4. Aviso recreado tras cambiar la fecha (mismo umbral, dentro de 24 h): clave nueva y correo entregado",
    posts.length === 1 && posts[0].key !== wKey && deliveries.length === 1 && rows4[0]?.email_status === "sent", { posts: posts.map((p) => p.key), deliveries: deliveries.length, rows4 });

    for (const sw of switchBefore) await q(`UPDATE platform_feature_switches SET enabled = $2 WHERE code = $1`, [sw.code, sw.enabled]);
    for (const l of legalBefore) await q(`UPDATE caregiver_legal_document_versions SET legal_approved = $3, approved_by = $4, approved_at = $5, published_url = $6 WHERE document_kind = $1 AND version = $2`,
      [l.document_kind, l.version, l.legal_approved, l.approved_by, l.approved_at, l.published_url]);
  }
  // ---------------------------------------------------------------- limpieza y resultado
  server.close();
  await pool.end();
  await db.end();
  await srv.query(`DROP DATABASE ${own} WITH (FORCE)`).catch(() => undefined); await srv.end();
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.check}${r.pass ? "" : `\n      ${r.detail}`}`);
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  if (failed) process.exit(1);
}

main().catch((e) => {
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.check}${r.pass ? "" : `\n      ${r.detail}`}`);
  console.error(e); process.exit(1);
});
