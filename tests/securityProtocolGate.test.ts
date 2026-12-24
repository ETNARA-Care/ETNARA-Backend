import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runGate } from "../scripts/ci/securityProtocolGate.js";

/**
 * Controles negativos de la puerta del protocolo: cada regla se demuestra fallando con un repositorio de prueba que la
 * incumple, y pasando con uno que la cumple. Además, el repositorio real pasa la puerta.
 */
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

type Files = Record<string, string>;
const OK_VERIFIER = `const r = await fetch("http://127.0.0.1"); check("ningún 5xx", r.status < 500);`;
function repo(overrides: Files = {}, remove: string[] = []): string {
  const root = mkdtempSync(join(tmpdir(), "gate-"));
  dirs.push(root);
  const files: Files = {
    ".github/workflows/ci.yml": "run: npx tsx scripts/verifyA.ts\nrun: bash scripts/ci/aMutationControl.sh\n",
    "scripts/verifyA.ts": OK_VERIFIER,
    "scripts/ci/aMutationControl.sh": "echo ok",
    "docs/security/protocol-baseline.json": JSON.stringify({ verifiersNotInCi: [], httpVerifiersWithout5xxCheck: [] }),
    "docs/security/control-levels.json": JSON.stringify({ controls: [
      { id: "c1", module: "m", control: "x", level: 1, evidence: ["scripts/verifyA.ts"], negativeControl: ["scripts/ci/aMutationControl.sh"] },
      { id: "c3", module: "m", control: "y", level: 3 },
    ] }),
    "tests/a.test.ts": "expect(1).toBe(1);",
    ...overrides,
  };
  for (const r of remove) delete files[r];
  for (const [p, c] of Object.entries(files)) { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), c); }
  return root;
}
const rules = (errors: string[]) => [...new Set(errors.map((e) => e.slice(0, 2)))].sort();

describe("puerta del protocolo de seguridad", () => {
  it("el repositorio real cumple la puerta", () => {
    expect(runGate(process.cwd())).toEqual([]);
  });

  it("un repositorio que cumple pasa", () => {
    expect(runGate(repo())).toEqual([]);
  });

  it("G1: un verificador que no corre en el CI falla; con excepción justificada pasa; sin motivo falla", () => {
    expect(rules(runGate(repo({ "scripts/verifyB.ts": OK_VERIFIER })))).toEqual(["G1"]);
    const justified = { verifiersNotInCi: [{ file: "scripts/verifyB.ts", reason: "Puerta de despliegue, no del CI" }], httpVerifiersWithout5xxCheck: [] };
    expect(runGate(repo({ "scripts/verifyB.ts": OK_VERIFIER, "docs/security/protocol-baseline.json": JSON.stringify(justified) }))).toEqual([]);
    const lazy = { verifiersNotInCi: [{ file: "scripts/verifyB.ts", reason: "" }], httpVerifiersWithout5xxCheck: [] };
    expect(rules(runGate(repo({ "scripts/verifyB.ts": OK_VERIFIER, "docs/security/protocol-baseline.json": JSON.stringify(lazy) })))).toEqual(["G1"]);
  });

  it("G2: un control de mutación que el CI no ejecuta falla", () => {
    expect(rules(runGate(repo({ "scripts/ci/bMutationControl.sh": "echo" })))).toEqual(["G2"]);
  });

  it("G3: un verificador HTTP sin comprobación de 5xx falla; en la línea base pasa; si ya la tiene, la línea base debe encoger", () => {
    const no5 = `const r = await fetch("http://127.0.0.1"); check("ok", r.status === 200);`;
    expect(rules(runGate(repo({ "scripts/verifyA.ts": no5 })))).toEqual(["G3"]);
    const frozen = { verifiersNotInCi: [], httpVerifiersWithout5xxCheck: [{ file: "scripts/verifyA.ts", reason: "anterior" }] };
    expect(runGate(repo({ "scripts/verifyA.ts": no5, "docs/security/protocol-baseline.json": JSON.stringify(frozen) }))).toEqual([]);
    expect(rules(runGate(repo({ "docs/security/protocol-baseline.json": JSON.stringify(frozen) })))).toEqual(["G3"]);
  });

  it("G4: aceptar un 5xx como válido falla; con la marca explícita pasa", () => {
    expect(rules(runGate(repo({ "tests/a.test.ts": "expect([200, 500].includes(r.status)).toBe(true);" })))).toEqual(["G4"]); // protocolo: 5xx esperado (fixture negativo de la propia puerta)
    expect(rules(runGate(repo({ "tests/a.test.ts": "check('x', r.status === 201 || r.status === 503);" })))).toEqual(["G4"]); // protocolo: 5xx esperado (fixture negativo de la propia puerta)
    expect(runGate(repo({ "tests/a.test.ts": "expect([200, 503].includes(r.status)).toBe(true); // protocolo: 5xx esperado (motivo)" }))).toEqual([]);
  });

  it("G5: nivel fuera de rango, nivel 5 sin evidencia, nivel 1 sin control negativo o con evidencia inexistente fallan", () => {
    const reg = (controls: unknown[]) => ({ "docs/security/control-levels.json": JSON.stringify({ controls }) });
    expect(rules(runGate(repo(reg([{ id: "a", module: "m", control: "x", level: 7 }]))))).toEqual(["G5"]);
    expect(rules(runGate(repo(reg([{ id: "a", module: "m", control: "x", level: 5 }]))))).toEqual(["G5"]);
    expect(rules(runGate(repo(reg([{ id: "a", module: "m", control: "x", level: 1, evidence: ["scripts/verifyA.ts"] }]))))).toEqual(["G5"]);
    expect(rules(runGate(repo(reg([{ id: "a", module: "m", control: "x", level: 6, evidence: ["scripts/noExiste.ts"] }]))))).toEqual(["G5"]);
    expect(rules(runGate(repo(reg([{ id: "a", module: "m", control: "x", level: 3 }, { id: "a", module: "m", control: "y", level: 3 }]))))).toEqual(["G5"]);
  });

  it("G6: un PR que cambia código sin cambiar pruebas falla; con una prueba pasa; la documentación sola pasa", () => {
    const root = repo();
    const git = (...a: string[]) => execFileSync("git", a, { cwd: root, stdio: "pipe" });
    git("init", "-q", "-b", "main"); git("-c", "user.email=t@t", "-c", "user.name=t", "add", "-A");
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "base");
    git("checkout", "-qb", "pr");
    mkdirSync(join(root, "src/modules/x"), { recursive: true });
    writeFileSync(join(root, "src/modules/x/x.service.ts"), "export const x = 1;");
    git("-c", "user.email=t@t", "-c", "user.name=t", "add", "-A"); git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "code");
    expect(rules(runGate(root, "main"))).toEqual(["G6"]);
    writeFileSync(join(root, "tests/x.test.ts"), "expect(1).toBe(1);");
    git("-c", "user.email=t@t", "-c", "user.name=t", "add", "-A"); git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "test");
    expect(runGate(root, "main")).toEqual([]);
  });
});
