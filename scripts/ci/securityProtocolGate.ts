/**
 * Puerta obligatoria del protocolo de seguridad (docs/security/PROTOCOLO_SEGURIDAD.md) en el CI.
 *
 * Convierte reglas del protocolo en comprobaciones que fallan el CI:
 *  G1. Todo verificador (scripts/verify*.ts) se ejecuta en el CI, salvo los de la lista de excepciones con motivo.
 *  G2. Todo control de mutación (scripts/ci/*MutationControl.sh) se ejecuta en el CI.
 *  G3. Todo verificador que hace peticiones HTTP comprueba que no hubo respuestas 5xx (regla 6). Los anteriores al
 *      protocolo que aún no lo hacen están congelados en la línea base: la lista solo puede encogerse.
 *  G4. Ninguna prueba ni verificador acepta un 5xx como resultado válido, salvo con la marca explícita
 *      `protocolo: 5xx esperado` en la misma línea.
 *  G5. Registro de niveles (docs/security/control-levels.json): cada control con nivel 1–6; los niveles 1, 5 y 6 con
 *      evidencia que existe; el nivel 1 con control negativo (regla 7) y evidencia que corre en el CI.
 *  G6. En un PR: si cambia código de src/modules o una migración, el PR cambia también alguna prueba, verificador o
 *      control (regla 1: solo cuenta lo ejecutado).
 * Uso: npx tsx scripts/ci/securityProtocolGate.ts [--root <dir>] [--base <git-ref>]
 * Sin --base, G6 no se evalúa (ejecución fuera de un PR).
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

type Baseline = { verifiersNotInCi: Array<{ file: string; reason: string }>; httpVerifiersWithout5xxCheck: Array<{ file: string; reason: string }> };
type Control = { id: string; module: string; control: string; level: number; evidence?: string[]; negativeControl?: string[]; note?: string };

export function runGate(root: string, baseRef?: string): string[] {
  const read = (p: string) => readFileSync(join(root, p), "utf8");
  const exists = (p: string) => existsSync(join(root, p));
  const list = (dir: string, re: RegExp) => (exists(dir) ? readdirSync(join(root, dir)).filter((f) => re.test(f)).map((f) => `${dir}/${f}`) : []);
  const walk = (dir: string): string[] => !exists(dir) ? [] : readdirSync(join(root, dir)).flatMap((n) => {
    const p = `${dir}/${n}`; return statSync(join(root, p)).isDirectory() ? walk(p) : [p];
  });
  const errors: string[] = [];
  const workflows = list(".github/workflows", /\.ya?ml$/).map(read).join("\n");
  const baseline: Baseline = JSON.parse(read("docs/security/protocol-baseline.json"));

  // G1
  const notInCi = new Set(baseline.verifiersNotInCi.map((x) => x.file));
  for (const b of baseline.verifiersNotInCi) if (!b.reason || b.reason.length < 15) errors.push(`G1 la excepción ${b.file} necesita un motivo`);
  for (const f of list("scripts", /^verify.*\.ts$/)) {
    if (!workflows.includes(f) && !notInCi.has(f)) errors.push(`G1 ${f} no se ejecuta en el CI (añádelo a .github/workflows o justifícalo en protocol-baseline.json)`);
  }

  // G2
  for (const f of list("scripts/ci", /MutationControl\.sh$/)) {
    if (!workflows.includes(f)) errors.push(`G2 ${f} existe pero el CI no lo ejecuta`);
  }

  // G3
  const frozen = new Set(baseline.httpVerifiersWithout5xxCheck.map((x) => x.file));
  const FIVEXX = /\b5\d\d\b|>=\s*500|startsWith\(\s*["']5["']\s*\)|5xx/;
  for (const f of list("scripts", /^verify.*\.ts$/)) {
    const s = read(f);
    const http = /\bfetch\(|\bcall\(\s*["'`](GET|POST|PUT|PATCH|DELETE)/.test(s);
    if (!http) continue;
    const has = FIVEXX.test(s);
    if (!has && !frozen.has(f)) errors.push(`G3 ${f} hace peticiones HTTP y no comprueba que no haya 5xx (regla 6)`);
    if (has && frozen.has(f)) errors.push(`G3 ${f} ya comprueba los 5xx: quítalo de la línea base (la lista solo encoge)`);
  }
  for (const b of baseline.httpVerifiersWithout5xxCheck) if (!exists(b.file)) errors.push(`G3 la línea base cita ${b.file}, que no existe: quítalo`);

  // G4
  const ACCEPTS_5XX = /\[[^\]\n]*\b5\d\d\b[^\]\n]*\]\s*\.includes\(|status\s*===?\s*5\d\d\s*\|\||\|\|\s*\w+(\.status)?\s*===?\s*5\d\d\b/;
  for (const f of [...walk("tests"), ...list("scripts", /^verify.*\.ts$/)].filter((p) => p.endsWith(".ts") || p.endsWith(".mjs"))) {
    read(f).split("\n").forEach((line, i) => {
      if (ACCEPTS_5XX.test(line) && !line.includes("protocolo: 5xx esperado")) errors.push(`G4 ${f}:${i + 1} acepta un 5xx como resultado válido`);
    });
  }

  // G5
  const reg: { controls: Control[] } = JSON.parse(read("docs/security/control-levels.json"));
  const ids = new Set<string>();
  for (const c of reg.controls) {
    if (ids.has(c.id)) errors.push(`G5 id repetido: ${c.id}`);
    ids.add(c.id);
    if (![1, 2, 3, 4, 5, 6].includes(c.level)) errors.push(`G5 ${c.id}: nivel ${c.level} fuera de 1–6`);
    if ([1, 5, 6].includes(c.level) && !(c.evidence ?? []).length) errors.push(`G5 ${c.id}: el nivel ${c.level} exige evidencia`);
    for (const e of [...(c.evidence ?? []), ...(c.negativeControl ?? [])]) if (!exists(e)) errors.push(`G5 ${c.id}: la evidencia ${e} no existe`);
    if (c.level === 1) {
      if (!(c.negativeControl ?? []).length) errors.push(`G5 ${c.id}: el nivel 1 exige un control negativo (regla 7)`);
      const runs = (c.evidence ?? []).some((e) => e.startsWith("tests/") || workflows.includes(e));
      if (!runs) errors.push(`G5 ${c.id}: el nivel 1 exige evidencia que se ejecute en el CI`);
      for (const n of c.negativeControl ?? []) if (n.startsWith("scripts/") && !workflows.includes(n) && !n.startsWith("tests/")) errors.push(`G5 ${c.id}: el control negativo ${n} no corre en el CI`);
    }
  }

  // G6
  if (baseRef) {
    const changed = execFileSync("git", ["diff", "--name-only", `${baseRef}...HEAD`], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
    const code = changed.filter((f) => (f.startsWith("src/modules/") && f.endsWith(".ts")) || f.startsWith("migrations/"));
    const proof = changed.filter((f) => f.startsWith("tests/") || /^scripts\/verify.*\.ts$/.test(f) || f.startsWith("scripts/ci/"));
    if (code.length && !proof.length) errors.push(`G6 el PR cambia código (${code.slice(0, 3).join(", ")}${code.length > 3 ? "…" : ""}) sin cambiar ninguna prueba, verificador ni control`);
  }
  return errors;
}

const isMain = process.argv[1] && relative(process.cwd(), process.argv[1]).endsWith("securityProtocolGate.ts");
if (isMain) {
  const arg = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
  const errors = runGate(arg("--root") ?? process.cwd(), arg("--base"));
  for (const e of errors) console.log(`FAIL | ${e}`);
  console.log(`SECURITY_PROTOCOL_GATE ${errors.length === 0 ? "OK" : `${errors.length} incumplimientos`}`);
  process.exit(errors.length ? 1 : 0);
}
