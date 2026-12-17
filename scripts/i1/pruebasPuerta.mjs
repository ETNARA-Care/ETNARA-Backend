// I1 · Batería de la puerta privada (local o contra I1). No imprime tokens, contraseñas, cookies ni secretos MFA:
// solo el nombre de cada comprobación, PASS/FAIL y estados HTTP.
//   BASE=http://127.0.0.1:4320 TOKENS=tokens.json CLAVES=claves.json [ECO=http://127.0.0.1:4399] node pruebasPuerta.mjs
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";

const BASE = process.env.BASE;
const T = JSON.parse(readFileSync(process.env.TOKENS, "utf8"));
const K = process.env.CLAVES ? JSON.parse(readFileSync(process.env.CLAVES, "utf8")) : null;
const res = []; const ok = (n, c, d = "") => { res.push(!!c); console.log(`${c ? "PASS" : "FAIL"}  ${n}${d ? `  (${d})` : ""}`); };
const sinRedir = { redirect: "manual" };
const get = (p, cookie, extra = {}) => fetch(BASE + p, { ...sinRedir, headers: { ...(cookie ? { Cookie: cookie } : {}), ...extra } });
const entrar = (token) => fetch(BASE + "/entrar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
const cookieDe = (r) => { const sc = r.headers.get("set-cookie") ?? ""; return { sc, valor: sc.split(";")[0] }; };

// G11 · carrera: 10 canjes simultáneos del mismo token → uno solo
const carrera = await Promise.all(Array.from({ length: 10 }, () => entrar(T.carrera)));
ok("G11. 10 canjes simultáneos del mismo token: exactamente uno entra", carrera.filter((r) => r.status === 204).length === 1, carrera.map((r) => r.status).join(","));
// G1 · sin sesión, todo 404 (incluida la API) y siempre con noindex
const rutas = ["/", "/index.html", "/login", "/assets/no-existe.js", "/api/health", "/api/auth/login", "/i1/inicio", "/i1/cuentas", "/i1/buzon", "/i1/salud", "/sw.js"];
let todos404 = true, noindex = true;
for (const p of rutas) { const r = await get(p); todos404 &&= r.status === 404; noindex &&= (r.headers.get("x-robots-tag") ?? "").includes("noindex"); }
const postApi = await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
ok("G1. Sin sesión: 404 en la aplicación, la API, las páginas de I1 y la salud (y POST a la API)", todos404 && postApi.status === 404, `${rutas.length + 1} rutas`);
ok("G2. Todas las respuestas llevan X-Robots-Tag noindex", noindex);
const pe = await get("/entrar"), pj = await get("/entrar.js");
ok("G3. /entrar y /entrar.js son lo único público; CSP estricta y sin caché", pe.status === 200 && pj.status === 200 && (pe.headers.get("content-security-policy") ?? "").includes("default-src 'none'") && pe.headers.get("cache-control") === "no-store");
// G4 · tokens no válidos
const malos = [await entrar("corto"), await entrar("x".repeat(43)), await entrar(T.caducada), await entrar(T.revocada)];
ok("G4. Token mal formado, desconocido, caducado o revocado: 404 (sin distinguir el motivo)", malos.every((r) => r.status === 404), malos.map((r) => r.status).join(","));
// G5 · canje válido
const r5 = await entrar(T.valida); const { sc, valor: cookie } = cookieDe(r5);
const maxAge = Number(/Max-Age=(\d+)/.exec(sc)?.[1] ?? -1);
ok("G5. Token válido: 204 y cookie __Host-, Secure, HttpOnly, SameSite=Lax, Path=/, con caducidad (≤ 72 h)", r5.status === 204 && cookie.startsWith("__Host-i1_sesion=")
  && /;\s*Secure/.test(sc) && /;\s*HttpOnly/.test(sc) && /SameSite=Lax/.test(sc) && /Path=\//.test(sc) && maxAge > 0 && maxAge <= 72 * 3600, `Max-Age ${maxAge}`);
ok("G6. El mismo token una segunda vez: 404 (un solo uso)", (await entrar(T.valida)).status === 404);
// G7 · con sesión
const app = await get("/", cookie), api = await get("/api/health", cookie), ini = await get("/i1/inicio", cookie), cue = await get("/i1/cuentas", cookie), bz = await get("/i1/buzon", cookie);
ok("G7. Con sesión: la aplicación, la API (/api/health) y las páginas de I1 responden 200", [app, api, ini, cue, bz].every((r) => r.status === 200), [app, api, ini, cue, bz].map((r) => r.status).join(","));
ok("G8. Las páginas de I1 no se guardan en caché (no-store)", [ini, cue, bz].every((r) => r.headers.get("cache-control") === "no-store"));
// G9 · cookie alterada
const [pl, mac] = cookie.split("=")[1].split(".");
const pl2 = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(pl, "base64url")), exp: Date.now() + 9e9 })).toString("base64url");
const alteradas = [`__Host-i1_sesion=${pl}.${mac.slice(0, -2)}AA`, `__Host-i1_sesion=${pl2}.${mac}`, `__Host-i1_sesion=${pl}`, "__Host-i1_sesion=basura"];
const ra = await Promise.all(alteradas.map((c) => get("/api/health", c)));
ok("G9. Cookie con firma alterada, caducidad alargada, sin firma o basura: 404", ra.every((r) => r.status === 404), ra.map((r) => r.status).join(","));
// G10 · recorrido de rutas
const tr = await Promise.all(["/../../etc/passwd", "/%2e%2e/%2e%2e/etc/passwd", "/assets/..%2f..%2f..%2fetc%2fpasswd"].map((p) => get(p, cookie)));
const trTxt = await Promise.all(tr.map((r) => r.text()));
ok("G10. Recorrido de rutas: nunca entrega archivos fuera de la aplicación", trTxt.every((t) => !t.includes("root:")), tr.map((r) => r.status).join(","));
// G12 · cookie no llega al backend ni el backend puede fijar cookies (con un eco como backend)
if (process.env.ECO) {
  const eco = await (await get("/api/eco", cookie)).json().catch(() => null);
  ok("G12. La cookie de la puerta no llega al backend y el Set-Cookie del backend se descarta", eco && !("cookie" in eco.headers) && !(await get("/api/eco", cookie)).headers.get("set-cookie"));
}
// G15–G17 · nada queda en el teléfono: service worker que se da de baja, archivos que faltan y salida que limpia
const sw = await get("/sw.js", cookie); const swTxt = await sw.text();
ok("G15. /sw.js es un service worker que vacía sus cachés y se da de baja", sw.status === 200 && swTxt.includes("caches.delete") && swTxt.includes("unregister"));
const falta = await get("/assets/no-existe-123.js", cookie);
ok("G16. Un archivo que falta es 404 y no se guarda en caché", falta.status === 404 && falta.headers.get("cache-control") === "no-store");
const apiH = await get("/api/health", cookie);
ok("G17. Respuestas de la API: una sola X-Frame-Options (DENY) y no-store si el backend no fija caché", apiH.headers.get("x-frame-options") === "DENY" && !!apiH.headers.get("cache-control"));
// G14 · límite de intentos fallidos
const lim = []; for (let i = 0; i < 32; i++) lim.push((await entrar("y".repeat(43))).status);
ok("G14. Tras 30 canjes fallidos en 10 minutos, la IP recibe 429", lim.includes(429), lim.slice(-3).join(","));
// G13 · segundo factor de Central de punta a punta a través de la puerta y del buzón de laboratorio
if (K) {
  const post = (p, body) => fetch(BASE + "/api" + p, { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify(body) });
  const l = await (await post("/auth/login", { email: "central@example.invalid", password: K.central })).json();
  ok("G13a. Central con contraseña correcta: reto de inscripción del segundo factor, nunca una sesión", l.mfaRequired === true && !l.token && typeof l.challengeToken === "string", String(l.mfa));
  const st = await post("/auth/mfa/enroll/start", { challengeToken: l.challengeToken }); const s = await st.json();
  const secreto = s.secret ?? /secret=([A-Z2-7]+)/.exec(s.otpauthUri ?? s.otpauthUrl ?? "")?.[1];
  ok("G13b. Inicio de inscripción: secreto para la app (se muestra solo en pantalla)", st.status === 200 && !!secreto, String(st.status));
  const html = await (await get("/i1/buzon", cookie)).text();
  const codigoCorreo = /\b(\d{6,8})\b/.exec(html.replace(/<[^>]+>/g, " ").split("central@example.invalid").slice(1).join(" "))?.[1];
  ok("G13c. El código por correo aparece en el buzón de laboratorio (el correo no sale de I1)", !!codigoCorreo);
  const totp = (b32) => { const a = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = ""; for (const ch of b32.replace(/=+$/, "")) bits += a.indexOf(ch).toString(2).padStart(5, "0");
    const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2))); const ctr = Buffer.alloc(8); ctr.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
    const h = createHmac("sha1", key).update(ctr).digest(); const o = h[19] & 15; return String(((h.readUInt32BE(o) & 0x7fffffff) % 1e6)).padStart(6, "0"); };
  const cf = await post("/auth/mfa/enroll/confirm", { challengeToken: l.challengeToken, code: totp(secreto), emailCode: codigoCorreo });
  const c = await cf.json();
  ok("G13d. Confirmación con el código de la app y el del correo: sesión de Central y códigos de recuperación", cf.status === 200 && typeof c.token === "string" && Array.isArray(c.recoveryCodes), String(cf.status));
  const l2 = await (await post("/auth/login", { email: "central@example.invalid", password: K.central })).json();
  ok("G13e. Siguiente entrada de Central: pide el código de la app (verify), nunca una sesión directa", l2.mfaRequired === true && !l2.token && l2.mfa !== "enroll", String(l2.mfa));
}
if (process.env.SALIR === "si") {
  const sal = await fetch(BASE + "/i1/salir", { method: "POST", redirect: "manual", headers: { Cookie: cookie } });
  ok("G18. Cerrar la sesión de la puerta: borra la cookie y pide al navegador vaciar caché y almacenamiento", sal.status === 303 && (sal.headers.get("clear-site-data") ?? "").includes("cache") && /Max-Age=0/.test(sal.headers.get("set-cookie") ?? ""));
}
const pass = res.filter(Boolean).length;
console.log(`${pass}/${res.length} PASS`);
process.exit(pass === res.length ? 0 : 1);
