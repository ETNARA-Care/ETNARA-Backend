import { configDefaults, defineConfig } from "vitest/config";

// N5E (condición 5): `npm run build` deja copias compiladas de las pruebas en dist/ (tsconfig incluye src/**/*.test.ts) y
// Vitest, sin configuración, también las ejecutaba: 25 pruebas contadas dos veces en 11 archivos. Se conservan TODAS las
// exclusiones predeterminadas de Vitest y solo se añade dist/. scripts/checkTestSources.ts lo comprueba en la CI.
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, "dist/**"],
  },
});
