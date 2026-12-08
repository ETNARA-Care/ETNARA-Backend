import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "./fixtures/miniYaml.js";

/**
 * Auditoría 8-dic-2026 (fase 2, punto 12): las pruebas de la app corren como app_runtime. El CI lo exige con
 * ETNARA_ASSERT_APP_RUNTIME=true (src/config/db.ts termina el proceso si el rol puede saltarse RLS). Las únicas
 * excepciones son comparaciones deliberadas con superusuario, y cada una debe tener su par con app_runtime.
 */
const wf = readFileSync(new URL("../.github/workflows/etnara-ci.yml", import.meta.url), "utf8");
const db = readFileSync(new URL("../src/config/db.ts", import.meta.url), "utf8");

describe("punto 12 (fase 2): las pruebas no se saltan RLS sin decirlo", () => {
  it("el trabajo del CI exige app_runtime para toda la app bajo prueba", () => {
    expect(wf).toMatch(/validate-backend:\n\s+runs-on: ubuntu-latest\n(?:\s+#.*\n)*\s+env:\n\s+ETNARA_ASSERT_APP_RUNTIME: "true"/);
    expect(db).toContain('process.env.ETNARA_ASSERT_APP_RUNTIME === "true"');
    expect(db).toMatch(/rolsuper OR r\.rolbypassrls OR EXISTS/);
    expect(db).toContain("process.exit(97)");
  });

  it("cada ejecución con superusuario está marcada y tiene su par con app_runtime", () => {
    const steps = parse(wf);
    const optedOut: string[] = [];
    const enforced = new Set<string>();
    for (const st of steps) {
      const stepOff = st.env.ETNARA_ASSERT_APP_RUNTIME === "false";
      for (const line of st.run.split("\n")) {
        const m = /npx tsx (scripts\/\S+\.ts)/.exec(line);
        if (!m) continue;
        const off = stepOff || /ETNARA_ASSERT_APP_RUNTIME=false/.test(line);
        const superuserApp = /AUTHZ_DB_MODE=superuser|DATABASE_URL="\$MIGRATIONS_DATABASE_URL" (?:[A-Z_]+="[^"]*" )*npx tsx scripts\/verify/.test(line) || st.env.AUTHZ_DB_MODE === "superuser";
        if (superuserApp) expect({ line: line.trim(), marked: off }).toEqual({ line: line.trim(), marked: true });
        if (off) optedOut.push(m[1]); else enforced.add(m[1]);
      }
    }
    expect(optedOut.length).toBeGreaterThan(0);
    for (const script of optedOut) expect({ script, pairedWithAppRuntime: enforced.has(script) }).toEqual({ script, pairedWithAppRuntime: true });
  });

});
