# Entrega para revisión independiente (GPT y DUET): PR #369, #370 y ETNARAMVP #359

Preparada el 18-dic-2026 a petición de Rafa (16:09 AST): mantener las siete políticas del PR #369 sin incorporar la
octava; corregir `verifyPlatformPhiBoundary.ts` sin debilitar sus controles; demostrar con registros sintéticos que
los administradores de plataforma no acceden a turnos ni asignaciones; repetir la CI oficial; entregar a GPT y DUET.
**Sin merges, despliegues, gastos ni cambios en producción.** Los tres PR siguen en borrador.

## 1. Qué revisar

| PR | Rama · commit | Contenido |
|---|---|---|
| ETNARA-Backend **#369** (PR A) | `claude/perf-rls-initplan` · **1a4e178** | Migración 220 (7 políticas de `shifts` y `assignments`, con su reversión), verificador de equivalencia, justificación por política y la corrección del verificador PHI |
| ETNARA-Backend **#370** (PR B) | `claude/perf-shifts-pagination` · **4b99f38** | Paginación opcional de `GET /organizations/:id/shifts` |
| ETNARAMVP **#359** (PR B, frontend) | `claude/perf-shifts-pagination-frontend` · **527e6b1** | Lista de turnos de la agencia paginada con «Cargar más turnos» |

**Fuera de este paquete:** el PR #357 (congelado en 511329c, sin cambios) y la opción de 8 políticas, que no se
incorpora por decisión de Rafa.

## 2. Corrección del verificador PHI (`scripts/verifyPlatformPhiBoundary.ts`)

**Defecto:** la CI de 03c6c7d falló en la línea 97 con `PHI deny policy must reject verified platform admins: shifts`.
La comprobación buscaba el texto `NOT app_is_superadmin()`, y la migración 220 lo deja como
`NOT ( SELECT app_is_superadmin() AS app_is_superadmin)`. El significado es el mismo: es la misma función sin
argumentos, STABLE y sin posibilidad de error, evaluada una vez por consulta.

**Corrección (commit 1a4e178), sin debilitar el control:**

1. **Forma exacta** (`scripts/lib/phiDenyExpression.ts`):
   - `USING` debe ser **exactamente** `(NOT app_is_superadmin())` o `(NOT ( SELECT app_is_superadmin() AS app_is_superadmin))`,
     con los espacios normalizados.
   - `WITH CHECK`, igual, o ausente.
   - Es **más estricto** que antes: la búsqueda de subcadena aceptaba cualquier expresión que *contuviera* el texto,
     por ejemplo `NOT app_is_superadmin() OR true`.
   - `tests/platformPhiDenyExpression.test.ts` comprueba que acepta las dos formas y rechaza 12 variantes (con
     `OR true`, otra función, otro alias, doble negación, `WITH CHECK` abierto y valores vacíos).
2. **Registros sintéticos de turno y asignación.** Antes `shifts` y `assignments` estaban vacías en este verificador,
   así que «0 filas» no demostraba nada. El verificador ahora siembra un cuidador, su membresía activa, un turno del
   residente sintético y una asignación aceptada. Comprueba, como el dueño de la migración, que existen, y después:
   - como **administrador de plataforma** verificado (`app.is_superadmin=true` y fila en `platform_admins`), **0 filas**
     al buscar el turno por id y por residente, y la asignación por id y por turno. Lo comprueba **sin contexto de
     organización y reclamando la organización de la agencia**;
   - el **administrador de la agencia** ve el turno y la asignación (control positivo: la denegación no es general);
   - **otra agencia**, y un **contexto de organización falsificado** por un miembro de otra agencia: 0 filas.
   - Se mantienen todos los controles anteriores: las 33 tablas cubiertas, la política RESTRICTIVE sobre `ALL` o
     `SELECT` aplicada a `app_runtime`, RLS activo en cada tabla, `app_runtime` sin bypass ni superusuario, las sondas
     de cada tabla, el residente y su documento, el control positivo, otra agencia y el contexto falsificado.

**Pruebas locales en bases desechables:**

| Caso | Resultado |
|---|---|
| Base con 220 (PR A) | `PASS: platform denied (incl. synthetic shift/assignment, with and without claimed org); agency allowed; other agency and forged context denied` |
| Base de main | El mismo PASS |
| Negativa: `platform_phi_deny` de `shifts` cambiada a `… OR true` | `Error: PHI deny policy must reject verified platform admins: shifts` |
| Negativa: `WITH CHECK (true)` en `assignments` | `Error: PHI deny policy WITH CHECK must reject verified platform admins: assignments` |
| Negativa sin la comprobación de texto: políticas de `shifts` abiertas | `Error: Platform PHI exposure: shifts` (la sonda con datos sintéticos lo detecta sola) |

## 3. CI oficial

| PR · commit | migration-prefix-gate | tenant-isolation | validate-backend |
|---|---|---|---|
| #369 · 03c6c7d (antes) | success | success | **failure** (verificador PHI, línea 97) |
| #369 · 1a4e178 (ahora) | success | success | **success** (ejecución 50379131548: 1 169/1 169 pruebas; paso «PostgreSQL platform PHI boundary verification»: `PASS: platform denied (incl. synthetic shift/assignment, with and without claimed org)…`) |
| #370 · 4b99f38 | success | success | success |
| ETNARAMVP #359 · 527e6b1 | — | — | validate-frontend: success |

**Nota de transparencia:** el fallo de CI de 03c6c7d no lo detecté yo; lo señaló GPT. Antes de presentar los PR
revisé la CI del frontend, pero no la de los PR del backend. Desde ahora, la CI de cada PR se comprueba antes de
entregarlo.

## 4. Lo que ya estaba probado (sin cambios de código de la aplicación desde entonces)

- **PR A:**
  - `scripts/verifyRlsInitplanEquivalence.ts`: 48 750 comprobaciones en 75 contextos y 189 tablas, 0 diferencias;
    531 políticas, de las que solo cambian las 7; 294/294 comprobaciones por rol.
  - Reversión exacta: el catálogo de políticas vuelve al hash de main.
  - Justificación por política en `docs/RLS-220-JUSTIFICACION.md`.
- **PR B:** `scripts/verifyShiftsPagination.ts` 71/71.
- **Rendimiento A/B/C/D:** `RENDIMIENTO-OPTIMIZACION-2026-12-18.md` y `optimizacion-rendimiento-2026-12-18/`
  (251 archivos con SHA256SUMS).
  - La corrección solo cambia verificadores y pruebas; ni la migración ni la aplicación. Por eso, como pidió Rafa,
    **no se repitieron las pruebas de carga** y siguen vigentes.
  - **Objetivo de lecturas p95 ≤ 300 ms: no cumplido** (centro de operaciones y lista de turnos).

## 5. Cómo reproducir

```bash
# Base desechable con la rama de PR A (bootstrap = migraciones, incluida la 220)
ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://…/<base nueva> npx tsx scripts/verifyPlatformPhiBoundary.ts
npx vitest run tests/platformPhiDenyExpression.test.ts
# Equivalencia de la 220 (requiere RUNTIME_DATABASE_URL de app_runtime; ver cabecera del script)
ETNARA_DISPOSABLE_DB=true DATABASE_URL=… RUNTIME_DATABASE_URL=… npx tsx scripts/verifyRlsInitplanEquivalence.ts
# PR B
ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=… npx tsx scripts/verifyShiftsPagination.ts
```

## 6. Lo que se pide a GPT y DUET

1. **Revisar el PR #369:**
   - las 7 políticas, una por una (`docs/RLS-220-JUSTIFICACION.md` §6);
   - las exclusiones (`app_residential_family_only()` y `shifts_admin_supervisor_full_tenant`);
   - la corrección del verificador PHI: confirmar que es más estricta, no más débil.
2. **Revisar el PR #370 y el ETNARAMVP #359:** compatibilidad del contrato (sin parámetros, la respuesta no cambia),
   orden y cursor, y la pantalla con «Cargar más».
3. **DUET:** prueba funcional independiente en su propio laboratorio con datos sintéticos, en particular un
   administrador de plataforma frente a turnos y asignaciones, y la paginación en el portal de la agencia.
4. **Dictamen** antes de cualquier integración. Riesgos residuales: informe de rendimiento §5.
