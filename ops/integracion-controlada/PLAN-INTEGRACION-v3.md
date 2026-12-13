# Plan de integración controlada · v3 (13-dic-2026, tras desplegar #347)

Base: `02-PLAN-INTEGRACION.md` y `04-RIESGOS-Y-DECISIONES.md` del paquete de DUET, revisados por los auditores A y B.
Esta v3 solo recoge lo que cambió desde entonces; todo lo demás sigue igual (orden, respaldos, reversión, verificación).
No se repitió la auditoría.

## 1. Qué cambió

| Cambio | Efecto en el plan |
|---|---|
| **#347 y migración 211 en producción** (despliegue 573ce4c4, `main` 000af9c, 13-dic 18:05 UTC). Hallazgo PUSH-211 cerrado y verificado | `main` ya no es 749f2f1. Punto de vuelta atrás nuevo: 573ce4c4 / 000af9c. R3 esperado: última 211, total 194 |
| Ramas revisadas sin cambios: #344 `9d75c63`, #345 `419469f`, #346 `81c178e`, ETNARAMVP #343 `00e4d08` y #344 `038f54d`; parche B-007 0001–0004 con SHA-256 coincidentes | Siguen siendo los commits que dictaminaron A y B |
| Respaldos: 12 manuales; el último se creó sin error | D-10 resuelto: no hace falta borrar respaldos antiguos |
| PostgreSQL 18 local: la instalación oficial (apt.postgresql.org) está bloqueada por la red de la sesión | D-02 sigue pendiente (ver §4) |

## 2. Compatibilidad con el `main` nuevo (comprobada el 13-dic, datos ficticios, PostgreSQL 16)

Solo se probó lo que no estaba cubierto por la evidencia de DUET, es decir, la combinación con #347.

| Pieza | Choques con `main` 000af9c | Prueba |
|---|---|---|
| #344, #345 | Solo `docs/AGENT_STATE.md` y `docs/ETNARA_BACKLOG.md` | Ya cubierto: árbol 749f2f1 + #344/#345/#346 + #347 → push 107/107, revocación 23/23, segundo factor 22/22 (PR #347) |
| #346 | Docs y `scripts/verifyPushNotifications.ts` (S20): se conservan las dos líneas | Igual que arriba |
| B-007 (parche) | `git am -3` aplica; solo choca en los dos documentos | Sobre `main` 000af9c + B-007: `tsc` correcto, 1068/1068 pruebas, validación de migraciones, push (146/211) y el bloque «seeded demo» del CI (incluye `verifyDuetB007` en los dos modos), todo `rc=0` |
| Orden de migraciones | En producción 199, 200 y 210 se aplicarán **después** de la 211 | Base con `main` (hasta 211) y después el árbol combinado: 199, 200 y 210 `OK`. Esquema idéntico al de aplicarlo todo en orden en una base nueva |

**Choques con mis PR abiertos** (no están en el plan, solo informativo):

- B-007 cambia `verification.service.ts` y `verification.routes.ts`, que también toca #334 (correcciones de supervisor).
- El 0004 cambia `verifyCaregiverWalletVerification193.ts`, que también toca #340.
- Se resolverán al actualizar esos PR después de B-007.

## 3. Orden (sin cambios respecto a DUET)

| Paso | Pieza | Requisito pendiente |
|---|---|---|
| 0 | **D-01**: comprobaciones de solo lectura | Autorización de Rafa. Panel resuelto (ver `D-01_README.md`); falta el SQL v3 y el valor de `ALLOWED_ORIGIN` |
| 1 | ETNARAMVP #343 y después #344 | Decisión del canal principal sobre #343 |
| 2 | Backend #344 con `ORIGIN_VERIFY_MODE=off/report` | Variable inexistente hoy; D-08 (monitor y `HEALTH_DB_TOKEN`) |
| 3 | #345, migración 199, con `MFA_ENFORCEMENT=off` | Las cuatro `MFA_*` no existen hoy; R-15, R-16, K4 y K4b; D-06; D-09 según R1 |
| 4 | #346, migración 210 | K2, K2b, K2c y K3; D-05; D-13; D-02 recomendado antes de este paso porque la 210 cambia datos |
| 5 | B-007, migración 200, convertido en PR (D-07) | K1 y K1c; D-04 |

Antes de cada merge, como en el plan original: actualizar contra `main`, esperar el CI de GitHub en verde (con `moto`
real), respaldo manual comprobado y una ventana de 30 minutos de verificación. Si hay que revertir, primero el código y
después el SQL.

## 4. D-02 · Estado

- **Lo autorizado** (13-dic): PostgreSQL 18 local, sin coste, solo con datos ficticios y una instalación oficial verificable.
- **Bloqueo:** la red de esta sesión rechaza `apt.postgresql.org` y `ftp.postgresql.org` (HTTP 403 del proxy). No se intentó otra vía.
- **Para desbloquear:** añadir `apt.postgresql.org` y `www.postgresql.org` (clave de firma) a los dominios permitidos de claude.ai, en Configuración → Capacidades.
- **Qué cubriría y qué no:**
  - cubriría la diferencia de versión del riesgo R-03: 199, 200, 210 y 211 sobre PostgreSQL 18, con las pruebas del CI;
  - **no** cubriría el ensayo con datos reales que proponía DUET. Eso necesita una copia de producción y un servicio temporal, que es infraestructura nueva, y sigue siendo decisión de Rafa.
- **Laboratorio existente:** no se reutiliza `care-db` de `etnara-tmp-integracion` (decisión de Rafa: comparte servidor con Connect).
