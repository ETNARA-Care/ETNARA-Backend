import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// Complemento estático. La prueba que cuenta es la ejecución real (scripts/verifySupervisorCorrections.ts) y sus
// controles negativos (scripts/ci/supervisorCorrectionMutationControl.sh); aquí solo se exige que sigan en el CI.
const workflow = readFileSync(new URL("../.github/workflows/etnara-ci.yml", import.meta.url), "utf8");

describe("supervisor corrections guard", () => {
  it("runs the real verifier and its mutation controls in CI", () => {
    expect(workflow).toContain("npx tsx scripts/verifySupervisorCorrections.ts");
    expect(workflow).toContain("bash scripts/ci/supervisorCorrectionMutationControl.sh");
  });
});
