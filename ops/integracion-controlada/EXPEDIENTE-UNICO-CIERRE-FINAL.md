# Expediente único de cierre final · Auditoría integral de ETNARA Care · 24-dic-2026

Este expediente consolida lo que sigue abierto tras el acta de cierre técnico `cdeb609` (20-dic). Todo se comprobó hoy en GitHub y en Railway, solo en lectura. No se repitieron pruebas sobre componentes que no cambiaron. No hubo merges, despliegues, activación de interruptores ni gastos.

## 1. Estado de los PR

### Ya en `main`

| PR | Contenido | Desplegado en producción |
|---|---|---|
| #346 | 210, revocación (L2) | Sí |
| #371 | 200, B-007 (L2) | Sí |
| #383 | 220, RLS de una sola evaluación (#369) | Sí |
| #370 + MVP #359 | Paginación de turnos con O-1, O-2 y O-5 | Sí |
| #384 | #357, autenticación con MFA apagado; incluye la 217 | Sí |
| #374 | L3 / B-003, límite por cuenta | **Sí, 19:40 UTC de hoy (§2)** |
| MVP #358 | Pantalla de segundo factor con C-1 y `X-ETNARA-Device` | Fusionado el 24-dic a las 17:18 UTC |

### Abiertos (borradores)

| PR | Hallazgo | Estado frente a `main` 82fc79b |
|---|---|---|
| #378 | M1 HKDF + M2 3B1-CONC | Contiene `main`. Sus cambios funcionales son idénticos a los auditados (`677e645`). CI: §3 |
| #372 | L1 · B-011 | Se fusiona sin conflictos |
| #376 | L4 · R07-RESTO | Se fusiona sin conflictos |
| #375 | L1 · B-010, A-010, A-008 (225) | Se fusiona sin conflictos; su base #371 ya está en `main` |
| #373 + MVP #360 | L1 · B-013 | Conflicto conocido en la lista CORS: hay que sumar `X-Document-Metadata` a `X-ETNARA-Device`. Conflicto conocido en `client.ts` (MVP) |
| #379 | L1 · B-001 + B-002 (223) | Solo conflictos de documentación. La adaptación C-L1b que exigía ya está en `main` (`a92c2bc`) |
| #377 + MVP #361 | L1 · B-025 + B-012 (224) | Conflicto conocido en `email.service.ts`, la importación duplicada con #376 |

## 2. #374: despliegue y estabilidad

| Comprobación | Resultado |
|---|---|
| Despliegue | `ddadb2ab`, commit `82fc79b`: SUCCESS. Es el único activo en el servicio backend |
| Arranque | Bootstrap completo, sin migraciones nuevas. La 217 ya estaba registrada desde #384. Los logs confirman: `DB_RUNTIME_ROLE` sin superusuario ni bypassrls; `DB_RUNTIME_READINESS` listo, sin privilegios ni funciones que falten; `PHOTO_STORAGE_SELF_CHECK` PASS |
| Errores tras el arranque | 0 errores y 0 avisos hasta las 20:04 UTC. Los 8 registros de error de las 19:41 son del contenedor anterior (f254a92), apagado con SIGTERM durante el relevo, y avisos de npm |
| Memoria | Estable en 184,7–185,2 MiB |
| Entorno | 0 servicios con incidencias y 0 fallos en 12 h |
| Tráfico | Railway no registró peticiones HTTP en la ventana. **La estabilidad bajo uso real queda pendiente** (P-01) |
| Efecto en producción | Ninguno, porque `AUTH_PERSISTENT_LIMITS` está apagado por defecto. El límite por cuenta solo actuará cuando se active (P-12) |

## 3. #378: verificaciones

- **Contenido:** cabeza `f1de182`, que contiene `main` 82fc79b. El diff funcional contra `main` es idéntico al auditado (`677e645`): 6 archivos, +466/−29.
- **CI oficial** sobre `5c82e1a` (`main` f254a92 + #378): verde, ejecución 51634156969.
- **CI oficial** sobre `f1de182` (con #374): verde, 161/161 y 17/17 (§8).
- **Pendiente de confirmar por DUET:**
  - que 3B1-CONC es exactamente la carrera que corrige #378;
  - la severidad de la limitación declarada: los códigos de recuperación siguen con SHA-256 sin clave, fuera del alcance de M1.

## 4. Hallazgos abiertos y si impiden el cierre

| Id | Hallazgo | ¿Impide el cierre? | Por qué |
|---|---|---|---|
| L1 | B-011, B-013, B-001/B-002, B-025/B-012, B-010/A-010/A-008 | **Sí** | Bloqueos de lanzamiento comercial. Corregidos y probados, pero no integrados (#372, #373, #379, #377, #375) |
| L4 | R07-RESTO | **Sí** | Bloqueo de lanzamiento. Corregido (#376), no integrado |
| L5 | Evidencias del propietario de R4, R5, R7 y R8, y después R9 | **Sí** | El código está cerrado; falta la evidencia en producción |
| M1, M2 | HKDF y 3B1-CONC | **No para el lanzamiento con MFA apagado. Sí para activar MFA** | #378 abierto |
| M3–M6 | 8 condiciones de #357, P1–P5, dispositivos reales, UX desplegada | **No para el lanzamiento. Sí para activar MFA** | Requieren despliegue, activación piloto y acción del propietario |
| L3 | B-003 | No | En `main` y desplegado; inactivo con el interruptor apagado |
| C1 | p95 ≤ 300 ms en un entorno equivalente | No para el cierre técnico | Solo impide afirmar una capacidad concreta de usuarios simultáneos |
| AUTH-RLS-006 | Miembro sin rol lee ids de asignaciones | No | Baja; riesgo aceptado por DUET |
| T-A3 | Prueba intermitente A3 de `verifyCaregiverIdentity190` | No | Carrera de la propia prueba; no hay regresión |
| O-5 | Reproducción independiente en navegador | No | Riesgo aceptado; la evidencia tiene huellas SHA-256 |

**Conclusión.** La auditoría queda cerrada por completo cuando:
- se integren y desplieguen los 6 PR de L1 y L4;
- Rafa aporte las evidencias de L5;
- DUET emita el dictamen definitivo.

MFA y la capacidad se cierran en fases propias, sin reabrir esta auditoría.

## 5. Pruebas pendientes por área

| Área | Prueba pendiente | Dónde se ejecuta |
|---|---|---|
| MFA | M4: P1–P5, de solo lectura | Producción, Rafa |
| MFA | M3: las 8 condiciones de #357 antes de activar (respaldo, clave, piloto, aprobadores…) | Producción, Rafa con Claude |
| MFA | M5: TOTP, passkeys y recuperación con pérdida del teléfono (C-1) en iPhone y Android | Piloto real, Rafa |
| MFA | `AUTH_PERSISTENT_LIMITS` en piloto: que el dueño en su dispositivo reconocido no espere y que `X-ETNARA-Device` funcione de extremo a extremo | Piloto, Rafa con Claude |
| Aislamiento | CI y verificadores de cada PR de L1 una vez rebasados sobre `main`; sonda entre agencias como `app_runtime` | CI oficial |
| Aislamiento | Tras desplegar 223/224/225: K de solo lectura, igual que en el paso 4 | Producción, Rafa |
| Escalabilidad | C1: 40/100/250 usuarios en un entorno equivalente a producción (PERF-OPS-005) | **Requiere gasto**, así que necesita autorización |
| Recuperación | L5: R4, R5, R7 y R8 | Producción, Rafa |
| Recuperación | Ensayo de restauración del respaldo en una base aparte | **Requiere gasto**, así que necesita autorización |

## 6. Pendientes definitivos: responsable y tiempo estimado

Tiempos de trabajo efectivo, sin contar la espera de revisión.

| # | Pendiente | Responsable | Tiempo |
|---|---|---|---|
| P-01 | Vigilar #374 con tráfico real (30 min de uso y revisión de 5xx) | Rafa usa la app; Claude revisa métricas | 30 min |
| P-02 | #378: dictamen de DUET (su CI final ya está en verde, §8) | DUET | Revisión |
| P-03 | Rebasar sobre `main` #372, #376 y #375 (sin conflictos) y pasar su CI | Claude | 2 h |
| P-04 | Rebasar #373 + MVP #360: CORS y `client.ts` | Claude | 1,5 h |
| P-05 | Rebasar #379 (223) y #377 + MVP #361 (224): importación de `email.service.ts` | Claude | 2,5 h |
| P-06 | CI conjunta [NO INTEGRAR] de todos los PR de L1 y L4 sobre `main`, como la de #380 | Claude | 1,5 h |
| P-07 | Dictamen definitivo de DUET sobre P-03 a P-06 | DUET (lo reenvía Rafa) | 1 día |
| P-08 | Integración controlada de L1 y L4 en el orden 372 → 373/360 → 376 → 379 → 377/361 → 375, cada una con respaldo, K de solo lectura y 30 min de vigilancia | Rafa autoriza; Claude prepara | 1–2 días |
| P-09 | Evidencias de L5 (R4, R5, R7, R8) y después R9 | Rafa | 1 h |
| P-10 | Firma del acta final | Rafa, DUET A y B, GPT | — |
| P-11 | Fase MFA: integrar #378 y después M3, M4, M5 y M6 | Rafa autoriza; Claude y Rafa | 2–3 días |
| P-12 | Activar `AUTH_PERSISTENT_LIMITS` tras validarlo en piloto | Rafa autoriza | 1 h |
| P-13 | C1: capacidad en un entorno equivalente (con gasto) | Rafa decide | 1 día |
| P-14 | Más adelante, fuera de esta auditoría: AUTH-RLS-006 y la prueba A3 | Claude, cuando se autorice | 2 h |

**Camino crítico para cerrar la auditoría:** P-01 → P-03 a P-06 → P-07 → P-08 → P-09 → P-10. Son unos **3 a 4 días hábiles**, según los tiempos de revisión y autorización.

## 7. Evidencias

- Acta de cierre técnico y dictámenes: `ACTA-CIERRE-TECNICO-AUDITORIA-INTEGRAL.md` (`cdeb609`) y `SOLICITUD-DICTAMEN-DUET-CIERRE.md`.
- Paso 4 y su respaldo: `PASO-4-RECONFIRMACION-RESULTADOS.md` y `PASO-4-K2-K3-RECONFIRMACION.sql`.
- Autenticación: `AUTENTICACION-357-PRECONDICIONES.md` y `AUTENTICACION-357-PREDESPLIEGUE.sql`.
- O-5: `verificacion-o5-2026-12-18/` con SHA256SUMS.
- CI oficial:

| Ejecución | Qué cubre | Resultado |
|---|---|---|
| 50670642247 | #380, combinada | 183/183 |
| 51369382812 | #384 | 159/159 + 16/16 |
| 51634156969 | #378 sobre `main` f254a92 | Verde |

- Railway (solo lectura, hoy): despliegue `ddadb2ab` en SUCCESS, logs de arranque, memoria y estado del entorno.

## 8. CI de #378 sobre `f1de182`

**Verde.** Ejecución 51655149359, intento 2:

| Trabajo | Resultado |
|---|---|
| `validate-backend` (PostgreSQL 16) | **161/161** |
| `passkeys-pg18` (PostgreSQL 18) | **17/17** |
| SmartMatch | Verde |

**Por qué hubo un segundo intento.** El primero falló en `verifyCaregiverWallet191`: el script terminó a los pocos segundos con `57P01 terminating connection due to administrator command`. Es el mismo fallo de infraestructura que ya se vio en #372 (ejecución 50486196979), que pasó al relanzarlo. Ese verificador no toca nada de #378. Se relanzó solo el trabajo fallido, sin cambiar código, y pasó completo.

## 9. P-03 a P-06 ejecutados (24-dic-2026, autorización de Rafa de las 18:15)

Se integró `main` 82fc79b en cada rama sin reescribir su historia. Los tres PR apilados (#375, #377 y #379) ahora tienen `main` como base. Todos siguen en borrador.

**Diff funcional frente a lo auditado** (sin contar la documentación): idéntico en cuatro PR. En los otros dos solo cambian las resoluciones de conflicto ya conocidas:
- #373: la lista CORS queda con `X-ETNARA-Device` y `X-Document-Metadata`.
- #377: una importación de `createHash` que ya trae `main`.

| PR | Cabeza | Diff funcional frente a lo auditado | CI oficial (PG16 · PG18 · SmartMatch) |
|---|---|---|---|
| #372 B-011 | `9128123` | Idéntico | 161/161 · 17/17 · verde |
| #373 B-013 | `df9058f` | Solo la lista CORS | 160/160 · 17/17 · verde |
| #376 R07-RESTO | `ad74f75` | Idéntico | 163/163 · 17/17 · verde |
| #379 B-001/B-002 (223) | `725dc45` | Idéntico | 161/161 · 17/17 · verde |
| #377 B-025/B-012 (224) | `1252822` | Solo la importación duplicada | 160/160 · 17/17 · verde |
| #375 B-010/A-010/A-008 (225) | `f1827eb` | Idéntico | 160/160 · 17/17 · verde |
| MVP #360 B-013 | `d3f0cb6` | Conflicto en `client.ts` resuelto: `RequestOptions` de #358 y `postBinary` de #360 | Verde; 653/653 |
| MVP #361 B-025 | `50449a4` | Sin conflictos | Verde; 653/653 |
| **#387 [NO INTEGRAR], los seis juntos** | `eb63c35` | Resoluciones de la combinación aprobadas en #380 | **165/165 · 17/17 · verde**; vitest 1267/1267 |

El frontend combinado (#360 y #361 sobre `main`, en local) da 656/656, tsc y build correctos.

Todas las ejecuciones pasaron al primer intento.
