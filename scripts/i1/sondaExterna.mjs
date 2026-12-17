// I1 · Sonda externa sin credenciales. Corre en una máquina de GitHub Actions (internet público, ajena a Railway y al
// entorno de trabajo) contra el único dominio público de I1. No usa tokens, cookies ni contraseñas.
const BASE = process.env.I1_URL ?? "https://i1-acceso-i1.up.railway.app";
const res = []; const ok = (n, c, d = "") => { res.push(!!c); console.log(`${c ? "PASS" : "FAIL"}  ${n}${d ? `  (${d})` : ""}`); };
const get = (p, init = {}) => fetch(BASE + p, { redirect: "manual", ...init });
const azar = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

const rutas = ["/", "/index.html", "/login", "/assets/index.js", "/sw.js", "/manifest.webmanifest", "/api", "/api/health", "/api/auth/login", "/api/platform/organizations",
  "/api/me/network/offers", "/i1/inicio", "/i1/cuentas", "/i1/buzon", "/i1/salud", "/.env", "/../../etc/passwd"];
const r1 = await Promise.all(rutas.map((p) => get(p)));
ok("E1. Sin sesión: 404 en la aplicación, la API, las páginas de I1, la salud y rutas sensibles", r1.every((r) => r.status === 404), `${rutas.length} rutas: ${[...new Set(r1.map((r) => r.status))].join(",")}`);
const metodos = await Promise.all(["POST", "PUT", "PATCH", "DELETE"].map((m) => get("/api/auth/login", { method: m, headers: { "Content-Type": "application/json" }, body: "{}" })));
ok("E2. Sin sesión: 404 también con POST, PUT, PATCH y DELETE a la API", metodos.every((r) => r.status === 404), metodos.map((r) => r.status).join(","));
const hs = await Promise.all([get("/api/health", { headers: { Host: "healthcheck.railway.app" } }), get("/api/health", { headers: { "X-Forwarded-Host": "healthcheck.railway.app" } })]);
ok("E3. Cabeceras Host o X-Forwarded-Host falsas no abren nada", hs.every((r) => r.status === 404 || r.status === 421 || r.status === 400), hs.map((r) => r.status).join(","));
ok("E4. Todas las respuestas llevan noindex y HSTS", r1.every((r) => (r.headers.get("x-robots-tag") ?? "").includes("noindex") && !!r.headers.get("strict-transport-security")));
const pe = await get("/entrar");
ok("E5. /entrar es público, con CSP estricta y sin caché", pe.status === 200 && (pe.headers.get("content-security-policy") ?? "").includes("default-src 'none'") && pe.headers.get("cache-control") === "no-store");
const inv = await Promise.all(Array.from({ length: 5 }, () => get("/entrar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: azar() }) })));
ok("E6. Tokens aleatorios: 404 (no hay forma de adivinar una invitación)", inv.every((r) => r.status === 404), inv.map((r) => r.status).join(","));
const malas = await Promise.all([get("/api/health", { headers: { Cookie: "__Host-i1_sesion=x.y" } }), get("/", { headers: { Cookie: `__Host-i1_sesion=${azar()}.${azar()}` } })]);
ok("E7. Cookies inventadas: 404", malas.every((r) => r.status === 404), malas.map((r) => r.status).join(","));
// Exposición directa: dominios públicos adivinables del backend, la base y el buzón no existen en el borde de Railway.
const adivinables = ["i1-backend-i1", "i1-backend-production", "i1-postgres-i1", "i1-documentos-i1", "etnara-network-i1"];
const dir = await Promise.all(adivinables.map(async (s) => { try { const r = await fetch(`https://${s}.up.railway.app/health`, { redirect: "manual" }); return { s, status: r.status, cuerpo: (await r.text()).slice(0, 60) }; } catch (e) { return { s, status: 0, cuerpo: "sin respuesta" }; } }));
ok("E8. El backend, la base y el bucket no tienen dominio público (nombres adivinables: 404 del borde o sin respuesta)", dir.every((d) => d.status === 404 || d.status === 0), dir.map((d) => `${d.s}:${d.status}`).join(" "));
const http = await fetch(BASE.replace("https://", "http://") + "/", { redirect: "manual" }).catch(() => null);
ok("E9. HTTP sin cifrar redirige a HTTPS o no responde", !http || [301, 302, 307, 308].includes(http.status), http ? String(http.status) : "sin respuesta");
const pass = res.filter(Boolean).length;
console.log(`${pass}/${res.length} PASS`);
process.exit(pass === res.length ? 0 : 1);
