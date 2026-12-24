import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("protocolo obligatorio de seguridad", () => {
  it("existe, lo exige AGENTS.md y define los seis niveles", () => {
    const protocol = read("docs/security/PROTOCOLO_SEGURIDAD.md");
    expect(read("AGENTS.md")).toContain("docs/security/PROTOCOLO_SEGURIDAD.md");
    for (const level of ["1. Verificado mediante ejecución", "2. Verificado parcialmente", "3. No verificado", "4. Defectuoso",
      "5. Corregido, pendiente de despliegue", "6. Corregido y verificado en producción"]) expect(protocol).toContain(level);
  });
});
