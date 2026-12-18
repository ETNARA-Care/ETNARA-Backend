# Expediente de cierre · Auditoría integral de ETNARA Care

Preparado el 18-dic-2026 a petición de Rafa (18:19 AST). **Solo documentación.** Sin merges, despliegues, consultas
a producción ni gastos. El PR #369 y el #357 siguen congelados.

## 0. Qué es «bloqueo real» en este expediente

Un punto entra en la lista solo si cumple las tres condiciones:

1. Impide una decisión concreta: lanzamiento comercial, activación del segundo factor o de las passkeys, integración
   de una corrección o una afirmación de capacidad.
2. Su estado abierto está **comprobado hoy**: en `main`, en los PR abiertos o en el registro, con la fecha de esa
   comprobación.
3. Hay una fuente que lo exige: el plan de DUET, un dictamen de GPT o una decisión de Rafa.

Lo demás (oleadas 2 y 3 de DUET, decisiones operativas, observaciones informativas) **no es bloqueo** y queda en sus
registros (§4). Nada se ha añadido al alcance.

**Fuentes:**
- paquete DUET `auditoria-integral/` (13-dic): `05-PLAN-REMEDIACION-30.md`, `04-RIESGOS-Y-DECISIONES.md`,
  `INFORME-CONSOLIDADO.md` y `DESACUERDOS-NO-RESUELTOS.md`;
- este PR (#348): `REGISTRO-REMEDIACION-PENDIENTES.md`, `PLAN-INTEGRACION-v3.md`, `FASE-AUTENTICACION-PENDIENTES.md`
  y los informes de rendimiento;
- `git log` de `main` (f997034) y la lista de PR abiertos, consultados el 18-dic.

## 1. Lo cerrado (con evidencia)

| Pieza | Estado |
|---|---|
| Integración: paso 0 (D-01, solo lectura) | Hecho (`D-01_RESULTADOS.md`) |
| Paso 1: ETNARAMVP #343 y #344 | En `main` (13 y 14-dic) |
| Paso 2: backend #344 (Cloudflare fase 0) | Desplegado; PASO2 cerrado (GPT conforme, 14-dic) |
| Paso 3: #345 (segundo factor, migración 199) | Desplegado, **inactivo** (`MFA_ENFORCEMENT=off`); PASO3A cerrado (14-dic) |
| 3B-1: #350 (R-07 para el segundo factor, IC-1, IC-3, caducidades) | Desplegado; inicio de sesión y recuperación confirmados (16-dic) |
| O-3B3-1..3: #360 (códigos de motivo en la recuperación) | Desplegado (`f997034`, 17-dic) |
| PUSH-211: #347 (limpieza de Web Push) | Cerrado (13-dic) |
| Desacuerdos entre los auditores A y B | Ninguno abierto (`DESACUERDOS-NO-RESUELTOS.md`) |
| Rendimiento: PR A #369 | Borrador, **congelado** (1a4e178): 7 políticas, equivalencia exacta, CI oficial en verde |
| Rendimiento: PR B #370 y ETNARAMVP #359 | Borradores con O-1, O-2 y O-5 de DUET corregidos (§5) |

## 2. Bloqueos reales pendientes

### Para el lanzamiento comercial

| # | Bloqueo | Fuente · comprobación | Qué falta para cerrarlo |
|---|---|---|---|
| L1 | **Oleada 1 de DUET: 10 hallazgos sin corregir.** Son B-001 y B-002 (RLS de lectura y cambio de agencia con rol vigente), B-025 (activación de cuentas de familia), B-012 (registro de lecturas clínicas), B-010 (asistencia con datos del cliente), A-010 (aprobar la propia hoja o la tarifa), A-008 (hoja aprobada tras el cierre), B-011 (bloqueos de intentos en el hogar), B-013 (tipos de archivo y descargas) y B-003 (L3) | `05-PLAN` §2, «antes del lanzamiento comercial de los módulos afectados». Ningún commit en `main` desde el 12-dic cita estos identificadores y ningún PR abierto los corrige. B-010 y A-010 solo quedan cubiertos en parte por B-007 (L2) | Una corrección por hallazgo, con la prueba de su ficha en `REGISTRO-DUET.md` en verde sobre el commit desplegado y **reproducida por el otro auditor** (`05-PLAN` §3) |
| L2 | **Correcciones hechas pero no integradas:** #346 (migración 210: B-008, A-003 y A-006) y el parche B-007 (migración 200: B-007, B-009 y A-013) | #346 sin fusionar (`81c178e`, sin actividad desde el 12-dic); B-007 sigue como parche y no es PR (D-07). Pasos 4 y 5 de `PLAN-INTEGRACION-v3` | Paso 4: K2, K2b, K2c, K3, D-05 y D-13 (y D-02 recomendado, porque la 210 cambia datos). Paso 5: convertir B-007 en PR (D-07), K1, K1c y D-04. Después, D-11 con un respaldo comprobado y 30 minutos de vigilancia |
| L3 | **B-003: el limitador de inicio de sesión se puede vaciar** (O-A2, reproducido por el auditor A con #344) | Rafa, 14-dic: «prioridad antes del lanzamiento comercial». La corrección (límites persistentes) está solo en #357, congelado y sin desplegar | Integrar los límites persistentes (#357 o una pieza aparte) con su verificación y su reversión |
| L4 | **R07-RESTO:** contratos y correos de cuidadores sin tiempo límite ni idempotencia | `REGISTRO-REMEDIACION-PENDIENTES`: «obligatorio antes de la apertura comercial». #350 solo cubrió el correo del segundo factor | Aplicar el patrón de R-07 a esos correos, con pruebas |
| L5 | **REC-PASO2-1: falta la recuperación completa de contraseña en producción.** R1, R2, R3 y R6 están aprobados; **faltan R4, R5, R7 y R8** (y R9 al completarlas) | `FASE-AUTENTICACION-PENDIENTES` §1 (17-dic); GPT, 16-dic: obligatoria antes del lanzamiento comercial y antes de las passkeys obligatorias. No he recibido evidencia nueva desde el 17-dic | R4 (rechazo en el servidor, o aceptar el rechazo en pantalla), R5 (cambio completo con sesión en otro dispositivo), R7 (capturas de Resend) y R8 (buzón corporativo, o aceptar la limitación) |

### Para activar el segundo factor o las passkeys (B-004)

B-004 está calificado como **Alta condicionada**. Está desplegado pero apagado, y sigue abierto hasta 3C (GPT,
14-dic).

| # | Bloqueo | Fuente · comprobación | Qué falta |
|---|---|---|---|
| M1 | **3B1-HKDF:** HKDF y hash con clave para el código de correo | Registro: «obligatorio antes de activar MFA». **No hay HKDF** en `main` ni en #357 (búsqueda en `src/`, 18-dic) | Implementarlo, con pruebas |
| M2 | **3B1-CONC** (concurrencia, DUET) y **C-1** (DUET, pregunta 2) | Registro: 3B1-CONC «obligatorio antes de 3B-6»; C-1 «se corrige en 3B-2». Ningún commit los cita | Corrección y verificación de DUET |
| M3 | **Las 8 condiciones de activación de #357**, entre ellas TOTP apagado y 0 cuentas con TOTP activo (riesgo A residual). SR01 vale solo como prueba de laboratorio y no demuestra el objetivo de rendimiento | `docs/3BP-CONDICIONES-ACTIVACION.md` (#357, 511329c) | Cumplirlas una por una; #357 sigue congelado |
| M4 | **Comprobaciones previas P1–P5**, de solo lectura, que ejecuta el propietario | `FASE-AUTENTICACION-PENDIENTES` §3 | P1 (TOTP activos = 0), P2 (dueño de las funciones y FORCE RLS), P3 (ya consta), P4 (cuentas demo), P5 (aprobadores y segunda persona de recuperación) |
| M5 | **Pruebas con dispositivos reales** (passkeys) | `FASE-AUTENTICACION-PENDIENTES` §2 | #357 desplegado, decisión sobre el RP ID y el entorno, y el piloto. Frontend: ETNARAMVP #358 (borrador) |
| M6 | **3B1-UX:** QR, caducidades, bloqueos, envíos no confirmados y tiempos de espera del frontend | Registro: «antes de 3B-6» | Corrección en el frontend y revisión |

También cuenta L5 (REC-PASO2-1), que es la condición 5 de M3.

### Para afirmar capacidad (usuarios simultáneos)

| # | Bloqueo | Fuente · comprobación | Qué falta |
|---|---|---|---|
| C1 | **Lecturas p95 ≤ 300 ms sin cumplir en ningún escenario.** Con 40 usuarios, D (PR A + PR B) se queda en 442–464 ms; con 100, también superan el objetivo rutas de cuidador, familia y administración | `RENDIMIENTO-OPTIMIZACION-2026-12-18.md` (20 ejecuciones con repetición; laboratorio de 2 vCPU) | PERF-OPS-005 (centro de operaciones) y PERF-SHIFTS-007 (filtro por fila de la lista), cada uno con su prueba de equivalencia. Después, integrar PR A y PR B (revisión de GPT y DUET) y medir en un entorno equivalente a producción (plan §6, con autorización y coste). **Sin esto no se puede afirmar ninguna cifra de usuarios simultáneos** |

## 3. Requisitos transversales de los bloqueos anteriores

Son condiciones de los pasos de §2, no bloqueos aparte.

- **D-02 / INT-PG18-1:** la CI usa PostgreSQL 16 y producción 18. Está recomendado antes del paso 4 (L2).
  - La instalación oficial de PG18 está bloqueada por la red de la sesión.
  - El ensayo con datos reales necesita infraestructura nueva, y eso lo decide Rafa.
- **Respaldo comprobado antes de cada despliegue** (protocolo por riesgo). Según el registro del 15-dic quedaban 7
  de 10 copias (D-10); hay que comprobar el número actual antes de cada respaldo.
- **Revisión independiente de GPT y DUET** de cada PR antes de su integración.

## 4. Lo que no es bloqueo (queda en sus registros)

- **Oleada 2 de DUET**, 12 hallazgos: B-016, B-015, B-017, B-014, B-005, B-019, B-020, A-012, B-027, B-018, B-030 y B-029.
  DUET la sitúa «antes de crecer en clientes», no antes del lanzamiento. **Oleada 3**, 8 hallazgos, de mantenimiento.
- **Decisiones operativas sin impacto de seguridad:** INT-TMP-1 (proyecto temporal ≈ $7/mes), INV-PGDUMP-1 y el
  cambio `056b9dd2`, INT-ORIGEN-1, INT-HEALTH-1, D04-OBS-1, D05-OBS-1, CORS-PASO2-1, CI-EDGE-1 y D01-OBS-1.
- **D-006** (severidad de A-007): el revisor externo la califica Media y los auditores Baja. Está en la oleada 3.
- **Hallazgos de rendimiento sin impacto de seguridad:** OBS-CE-003, SEED-DEMO-004, PERF-OPS-005 y PERF-SHIFTS-007.
  PERF-OPS-005 y PERF-SHIFTS-007 solo bloquean C1.
- **AUTH-RLS-006:** un miembro activo sin rol lee las asignaciones de su agencia. Es preexistente y pendiente de
  decisión (no está calificado). **Recomendación:** que DUET lo califique; si resulta Media o más, pasaría a L1.

## 5. Dictamen final de DUET (18-dic): observaciones autorizadas y corregidas

| Obs. | PR | Corrección | Pruebas |
|---|---|---|---|
| O-1 (Baja) | #370 | Un cursor con fecha u hora inexistente (mes 13, 30 de febrero, 24:00, desfase +99) responde 400 `INVALID_PAGINATION` en lugar de 500 (`isValidCursorTimestamp`) | Unitarias (fallan con 4b99f38 y pasan con 1a8a5fa). Verificador HTTP 81/81: los 8 casos del dictamen dan 400 y el 29 de febrero de un año bisiesto da 200. Fuzz: Postgres no rechazó ninguna de las 5 732 fechas aceptadas |
| O-2 (Baja) | #370 | `dateFrom` y `dateTo` en ISO 8601 estricto, con fecha real (`isValidIsoDateFilter`) | Las mismas |
| O-5 (Baja) | ETNARAMVP #359 | Al cambiar de organización se reinician `nextCursor`, `shownCount` y el estado de carga. `load()` y `loadMore()` descartan las respuestas de la organización anterior | Prueba estática O-5; 641/641, typecheck, lint (1 aviso nuevo del mismo tipo que los 2 existentes) y build |

**CI oficial:**

| PR | Commit | Resultado |
|---|---|---|
| #370 | 1a8a5fa | migration-prefix-gate, tenant-isolation y validate-backend **success** (ejecución 50402263089) |
| ETNARAMVP #359 | 875a241 | validate-frontend **success** |
| #369 | 1a4e178 | Sin cambios; migration-prefix-gate, tenant-isolation y validate-backend en verde (ejecución 50379131548) |

**Fuera de la autorización:** el dictamen numera O-1, O-2 y O-5. Si contiene O-3 y O-4, no me llegaron y no se
tocaron. Hay que confirmar su estado con DUET.

## 6. Resumen para decidir

- **Lanzamiento comercial:** bloqueado por **L1–L5**. Lo más grande es L1 (10 hallazgos de la oleada 1) y L2 (dos
  correcciones ya auditadas, a falta de integrarlas).
- **Activar el segundo factor o las passkeys:** bloqueado por **M1–M6 y L5**.
- **Afirmar capacidad:** bloqueado por **C1**.
- **Nada de lo anterior se ha cambiado en este expediente.** Cada cierre requiere la autorización de Rafa, la revisión
  de GPT y DUET y, cuando toca, una ventana de despliegue con respaldo.
