# PR #375 (B-010, A-010, A-008 · migración 225) · Preparación de la integración definitiva · 27-dic-2026

No hubo merges, despliegues ni cambios en producción, Network o Connect.

## Actualización sobre `main` a75bd14

- **Nueva cabeza:** `8471b40`, una fusión de `main` sin reescribir la historia.
- **Conflictos:** uno, solo en `docs/AGENT_STATE.md`, resuelto conservando las dos partes.
- **CI:** ningún paso eliminado. `validate-backend` y `passkeys-pg18` conservan todos los pasos de `main` y de #375.
- **Diff funcional frente a lo auditado** (`af17ce2` → `2bed68d`, sin documentación): idéntico (md5 `d46cf359`).

## Orden real de producción (laboratorio desechable)

La base se creó desde `main` a75bd14: 204 migraciones, la última 228, sin la 225. Encima, el arranque de `8471b40` aplica **solo la 225**, registrada después de 228; total 205.

Con datos demo sintéticos:

| Verificador | Superusuario | `app_runtime` |
|---|---|---|
| `verifyDuetFrente1` | 21/21 | 21/21 |
| `verifyDuetB007` | 30/30 | 30/30 |

## Reversión

- **Base limpia** (`ops/225_…rollback.sql`):
  - Catálogo idéntico al de `main`: políticas, funciones con sus permisos, permisos sobre tablas, columnas, disparadores y restricciones.
  - Borra su fila de `schema_migrations`.
  - Reaplicada con el arranque, el catálogo vuelve a ser el de la 225.
- **Si ya hay llegadas NEAR en revisión por su precisión** (como tras los verificadores), la reversión se detiene entera, sin cambiar nada. Es lo que dice su cabecera.
- **No es idempotente.** Una segunda ejecución falla porque la columna `late` ya no existe, pero falla sin cambiar nada: el catálogo queda igual.

## Riesgo real para el despliegue (comprobado)

La 225 sustituye la regla de revisión de llegadas por un CHECK (`shift_arrivals_review_rule`) que **valida las filas existentes**. Una llegada `NEAR` con precisión NULL o menor de 3 m y `needs_review = false` cumplía la regla de 101 pero no cumple la nueva.

Lo comprobé en laboratorio con una llegada sintética así: el arranque **falla**, la 225 se revierte sola, no queda registrada y el despliegue no termina. El comentario de la migración, «las filas existentes la cumplen», solo es cierto si no hay llegadas así.

Esas filas no se pueden corregir con UPDATE: las llegadas son inmutables desde la 101.

**Antes de integrar, hay que ejecutar en producción `PR375-225-PREDESPLIEGUE.sql`:**

| Resultado | Qué significa | Qué hacer |
|---|---|---|
| `llegadas_incompatibles = 0` | La 225 se aplica | Seguir |
| `llegadas_incompatibles > 0` | La 225 fallaría | Detenerse. Hace falta decidir con DUET un cambio en la 225 (por ejemplo, crear la regla `NOT VALID`, para que solo rija en las llegadas nuevas sin reescribir el historial). No lo apliqué: cambia una migración auditada |
| `periodos_solapados > 0` | No impide aplicar la 225 | Esos períodos ya no podrán cambiar de fechas (`PAY_PERIOD_OVERLAP`); los cambios de estado siguen funcionando. Revisarlos con la agencia |

En una copia de `main` sin datos de este tipo, la consulta da `228_demo_requests.sql | 0 | 0 | 0 | 0`. En la copia sintética preparada la detección fue `1 | 1 | 1`.

## CI oficial

Ejecución 52121286780 sobre `8471b40`: **verde**. `validate-backend` (PostgreSQL 16) 165/165, `passkeys-pg18` (PostgreSQL 18) 17/17 y SmartMatch en verde.
