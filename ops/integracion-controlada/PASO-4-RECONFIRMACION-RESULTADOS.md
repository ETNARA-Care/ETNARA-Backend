# Paso 4 (#346, migración 210) · Reconfirmación de K2, K2b, K2c y K3 y verificación del respaldo · 21-dic-2026

Para GPT, antes de la integración controlada. No hubo merges ni despliegues. En producción solo se hicieron lecturas.

## 1. Estado de #346

- **Cabeza:** `ef8d266` (`main` f997034 + #346). CI oficial: 154/154 pasos; `validate-backend`, `tenant-isolation` y `migration-prefix-gate` en verde.
- **Migración 210** (`210_privilege_revocation_propagation.sql`): idéntica a la de `81c178e`, sobre la que se escribieron y aprobaron K2–K3 (`git diff` vacío). Las consultas del 13-dic siguen siendo válidas sin cambios.

## 2. Respaldo «Pre-210 PR346 - 2026-12-20»

Verificado con lectura de metadatos de Railway (`list-service-backups` y `list-deployments`, ambos de solo lectura).

| Comprobación | Resultado |
|---|---|
| Servicio | `etnara-care-staging-db` (1f01e1f3), entorno production |
| Id | `decd058e-c785-4455-b042-4ceb19b5afc4` |
| Tomado | 2026-12-20 20:57:58 UTC (16:57 AST) |
| Tamaño | 1177 MB (155 MB exclusivos de este respaldo); coherente con la serie (1108 MB el 15-dic) |
| Retención | Se conserva hasta que se borre (no caduca) |
| Despliegues posteriores | Ninguno. El último es `f997034` del 17-dic, anterior al respaldo. La 210 no puede estar aplicada en el respaldo; R3 lo confirma en la base viva |

**Límite de lo verificado:** la existencia, la fecha, el tamaño y la retención. No se ha restaurado, porque restaurarlo es una operación de producción con coste y requiere autorización.

**Pérdida en caso de restaurar.** El respaldo no recoge los datos que la aplicación escriba después de las 20:57 UTC del 20-dic. Si la integración no ocurre poco después, conviene un respaldo nuevo justo antes de aplicar la 210, como pide D-11.

## 3. Consulta de reconfirmación

**Archivo:** `PASO-4-K2-K3-RECONFIRMACION.sql`.
- Es copia literal de K2, K2b v3, K2c y K3, reunidos en **una sola sentencia SELECT** para la consola Data de Railway, que solo muestra la última sentencia.
- Añade una fila R3 que confirma que la 210 no está aplicada.
- No contiene ninguna escritura ni llamada a funciones que escriban (búsqueda: 0 coincidencias).

**Prueba en laboratorio** (PostgreSQL 16, copia sintética de `main`):

| Caso | Combinada | Bloques v3 originales | Tras aplicar la 210 real |
|---|---|---|---|
| Hogar administrado por una persona en funciones con cargo «Coordinadora» y por una exempleada | K2 = 2 \| 1; K2b 1 + 1; K2c «Coordinadora» 1 \| 1 | Idénticos | 2 archivadas; K2 = 0 |
| Membresía de exempleada sin vínculo | K2 revocar = 1 \| 1 | Idéntico | 1 revocada; K2 = 0 |
| Turno futuro aceptado solo por la exempleada | K3 = 1 \| 1 | Idéntico | Sigue en 1: la 210 no cambia turnos, solo cómo se muestran |
| Base sin estos casos | Todo 0; R3 `211_… \| 195 \| 0` | Idénticos | — |

Las bases de laboratorio se borraron al terminar.

## 4. Ejecución en producción (la hace Rafa)

**Dónde y cómo** (igual que el 13-dic): pestaña Data de `etnara-care-staging-db`, usuario `postgres`. Se pega **solo** desde `WITH standing AS (` hasta `ORDER BY orden, detalle;` y se ejecuta **una vez**. No se usa `app_runtime`.

| Fila | Esperado (según el 13-dic y el despliegue actual) | Resultado de producción (21-dic) |
|---|---|---|
| R3 | `211_push_cleanup_inactive_reason.sql \| 195 \| 0` (194 + la 199 desplegada con #345) | |
| K2 · administraciones a archivar | `0 \| 0` | |
| K2 · membresías a revocar | `1 \| 1` (la de la agencia de demostración, D-05), salvo cambios desde el 13-dic | |
| K2b | Una fila `membresia_a_revocar` en la agencia de demo | |
| K2c | Sin filas (no hay personal en funciones afectado) | |
| K3 | `0 \| 0` | |

**Criterio para pasar a GPT:**
- **Seguir:** R3 sin la 210, K2 de administraciones = 0, K2c sin filas y K3 = 0. La única revocación es la ya decidida en D-05.
- **Detenerse y avisar:** cualquier número mayor, otra agencia o una agencia no demo en K2b. Habría que repetir la decisión de D-05/D-13 antes de integrar.
