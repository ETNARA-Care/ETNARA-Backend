import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findSecrets } from "../scripts/security/scanHistoryForSecrets.js";

/** Auditoría 8-dic-2026, punto 10: el análisis de secretos del CI detecta claves reales y no se calla. */
const fake = (parts: string[]) => parts.join(""); // se arma en tiempo de ejecución para que este archivo no sea un hallazgo
describe("análisis de secretos del historial", () => {
  it("detecta cada tipo de clave con forma real", () => {
    expect(findSecrets(`k=${fake(["sk_", "live_", "a1B2c3D4e5F6g7H8"])}`)).toEqual(["stripe"]);
    expect(findSecrets(fake(["AK", "IA", "Q3EXAMPLEKEY1234"]))).toEqual(["aws"]);
    expect(findSecrets(fake(["gh", "p_", "a".repeat(36)]))).toEqual(["github"]);
    expect(findSecrets(fake(["re", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3"]))).toEqual(["resend"]);
    expect(findSecrets(fake(["-----BEGIN ", "PRIVATE KEY-----"]))).toEqual(["private-key"]);
    expect(findSecrets(fake(["postgres://postgres:", "S3cretPassw0rd", "@monorail.proxy.rlwy.net:5432/railway"]))).toEqual(["postgres-url-hosted"]);
  });
  it("no marca marcadores ni URLs de prueba locales", () => {
    for (const ok of ["postgres://app_runtime:REPLACE_ME@REPLACE_HOST/REPLACE_DB", "postgres://postgres:pw@etnara-care-staging-db.railway.internal:5432/railway",
      "postgres://app_runtime:$runtime_password@localhost:5432/etnara_ci", "VITE_API_URL=https://etnara.example", "AKIAIOSFODNN7EXAMPLE"]) {
      expect(findSecrets(ok)).toEqual([]);
    }
  });
  it("el workflow de seguridad corre el análisis con historial completo, la auditoría de dependencias y en cada PR", () => {
    const wf = readFileSync(new URL("../.github/workflows/security-scan.yml", import.meta.url), "utf8");
    expect(wf).toContain("fetch-depth: 0");
    expect(wf).toContain("npx tsx scripts/security/scanHistoryForSecrets.ts");
    expect(wf).toContain("npm audit --omit=dev --audit-level=high");
    expect(wf).toMatch(/pull_request:/);
    expect(wf).toMatch(/schedule:/);
  });
});
