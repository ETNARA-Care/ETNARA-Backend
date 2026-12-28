/**
 * N5E (condición 5): ninguna prueba que cuente Vitest puede venir de código compilado, y todas las pruebas fuente
 * (*.test.ts / *.spec.ts fuera de node_modules y dist) deben estar en la lista. Se ejecuta DESPUÉS de `npm run build`,
 * cuando dist/ ya tiene copias compiladas, para que la comprobación sea real.
 *
 *   npx tsx scripts/checkTestSources.ts
 */
import { execFileSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const SKIP = new Set(["node_modules", "dist", ".git"]);
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    if (SKIP.has(n)) return [];
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.(test|spec)\.[cm]?[jt]sx?$/.test(n) ? [relative(ROOT, p)] : [];
  });
}

const out = execFileSync("npx", ["vitest", "list", "--json"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const listed = JSON.parse(out.slice(out.indexOf("["))) as Array<{ file: string; name: string }>;
const files = new Set(listed.map((t) => relative(ROOT, t.file)));
const compiled = [...files].filter((f) => f.startsWith("dist/") || f.includes("/dist/"));
const expected = sources(ROOT);
const missing = expected.filter((f) => !files.has(f));
const distTests = (() => { try { return statSync(join(ROOT, "dist")).isDirectory(); } catch { return false; } })();

console.log(JSON.stringify({ pruebas: listed.length, archivos: files.size, fuente: expected.length, compiladosContados: compiled.length, distPresente: distTests }));
if (compiled.length) { console.error("Pruebas contadas desde código compilado:", compiled); process.exit(1); }
if (missing.length) { console.error("Pruebas fuente que Vitest no ejecuta:", missing); process.exit(1); }
console.log("OK: ninguna prueba compilada; todas las pruebas fuente se ejecutan.");
