# Acta de cierre técnico · Auditoría integral de ETNARA Care

**Fecha:** 20 de diciembre de 2026.
**Propietario:** Rafa.
**Ejecución:** Claude.
**Revisión:** GPT.
**Dictamen independiente:** DUET, auditores A y B (dictámenes del 20-dic-2026).

## 1. Alcance y condiciones

**Alcance.** Este acta cierra la parte técnica de la auditoría integral. Cubre los bloqueos L1–L5 y M1–M6 y el bloqueo de capacidad C1 del `EXPEDIENTE-CIERRE-AUDITORIA-INTEGRAL.md`, en lo que se puede resolver con código y pruebas. No abre auditorías nuevas ni añade hallazgos.

**Condiciones que se mantuvieron durante todo el trabajo:**
- No hubo merges, despliegues, gastos ni cambios en producción, Railway, Network o Connect.
- Todos los datos de prueba fueron sintéticos.
- Los PR congelados siguen intactos:
  - #357 en `511329c`.
  - #369 en `1a4e178`.

**Qué no hace este acta.** No autoriza ninguna integración. Cada integración requiere autorización expresa de Rafa y debe seguir el orden del §4.

## 2. Hallazgos cerrados en código

En cada fila, la prueba falla sin la corrección y pasa con ella. Las cifras ya incluyen las correcciones documentales de los dictámenes (§6).

### ETNARA-Backend

| Bloqueo · hallazgo | PR · commit | Base | Prueba (antes → después) |
|---|---|---|---|
| L2 · B-007 (y B-009, A-013) | #371 · `af17ce2` (200) | main | Parche D-07 sin cambios de contenido |
| L1 · B-011 | #372 · `9ec1f79` (221) | main | 40/42 → 42/42 |
| L1 · B-013 | #373 · `6634e5c` | main | 13 pruebas |
| L1 · B-001 + B-002 | #379 · `6eb3ab4` (223) | #346 | 26/42 → 42/42 |
| L1 · B-025 + B-012 | #377 · `38fdfe0` (224) | #346 | 2/13 → 13/13 y 3/10 → 10/10 |
| L1 · B-010, A-010, A-008 | #375 · `2bed68d` (225) | #371 | 21/21; B-007 sigue 30/30 |
| L3 · B-003 | #374 · `97bb02b` | #357 | **5/7 → 7/7** |
| L4 · R07-RESTO | #376 · `501b3da` (227) | main | Contratos 9/9 y cuidadores 8/8 |
| M1 · 3B1-HKDF y M2 · 3B1-CONC | #378 · `677e645` | #357 | 3/9 → 9/9 |

### ETNARAMVP

| Bloqueo · hallazgo | PR · commit | Prueba |
|---|---|---|
| M2 · C-1 | #358 · `d10471f` | Prueba de regresión de C-1 (falla sin la corrección). Total **645/645** en la CI oficial. #358 implementa `X-ETNARA-Device` en `deviceToken.ts` y `auth.ts` (confirmado por GPT) |
| O-5 | #359 · `40f04f3` | Verificación en navegador: 15/15 y 0 muestras con turnos ajenos |
| B-013 (frontend) | #360 · `a23b221` | CI en verde |
| B-025 (frontend) | #361 · `59393be` | CI en verde |

## 3. Compatibilidad conjunta y CI oficial

**PR #380 [NO INTEGRAR].** Fusiona `main` con todos los PR del backend y existe solo para la CI. Se cierra sin merge.
- **Ejecución 50526033950** (`6d7db78`): **183/183 pasos aprobados**, entre ellos `validate-backend` 166/166, PostgreSQL 18 17/17 y SmartMatch. GPT lo confirmó directamente en GitHub.
- **Ejecución 50670642247** (`c992474`), con la corrección de precisión de C-L1c (§5.3): **183/183 pasos aprobados** (`validate-backend` 166/166, PostgreSQL 18 17/17 y SmartMatch).

**Frontend combinado** (#358, #359, #360 y #361): **655/655**, tsc, lint sin errores y build.

**Resoluciones obligatorias al integrar** (descritas en `SOLICITUD-DICTAMEN-DUET-CIERRE.md` §2):
1. `verifyPushNotifications`: reaplicación de 210 sobre 211.
2. Lista CORS con `X-ETNARA-Device` y `X-Document-Metadata`.
3. Combinación de #373 y #377 en `residentDocuments.service.ts`.
4. Una sola importación en `email.service.ts`.
5. Adaptación C-L1b/C-L1c/C-L1d que #379 debe incorporar sobre #357 (`e100c25` + `c992474`).
6. Auditoría de las invitaciones de Central en #377 (`38fdfe0`).

**Frontend:** las cabeceras de `request` (#358) y de `postBinary` (#360) en `api/client.ts`.

## 4. Orden de integración (exigido por las dependencias)

1. #346, con los pasos K2, K2b, K2c, K3, D-05, D-13 y D-11 del plan de integración.
2. #371 (K1, K1c, D-04 y D-11).
3. #369, y #370 junto con #359.
4. #357 junto con #358.
5. En cualquier orden: #372, #373 junto con #360, y #376.
6. #379, con la adaptación del punto 5 del §3.
7. #377 junto con #361.
8. #375.
9. #374.
10. #378.

## 5. Riesgos residuales no bloqueantes aceptados por DUET (dictámenes A y B, 20-dic-2026)

1. **AUTH-RLS-006, severidad baja.** Una membresía activa sin rol puede leer los identificadores de las asignaciones de su propia agencia, pero no residentes ni turnos. Se corrige más adelante, sin ampliar esta auditoría. La reproducción local dio 45/45 asignaciones y 0 residentes.
2. **B-003 inactivo en producción.** Está corregido en código, pero no actúa mientras `AUTH_PERSISTENT_LIMITS` siga apagado. #358 implementa `X-ETNARA-Device`, pero falta validar el funcionamiento conjunto antes de activar los límites.
3. **C-L1c.** DUET B recomendó exigir específicamente el error `ORG_DEMO_FLAG_FUNCTION_ONLY`.
   - **Atendido en `c992474`:**
     - C-L1c es ahora un control: en el contexto de plataforma, la RLS deja que la UPDATE llegue a la fila (exactamente 1 fila).
     - C-L1d exige el mensaje exacto del disparador, sin aceptar un «permission denied» genérico, y que la marca demo siga en `true`.
   - **Resultado local:** `verifyPr357Corrections` 28/28. Si se desactiva el disparador `organizations_is_demo_guard`, C-L1d falla (`updated rows=1`), así que la prueba detecta su ausencia.
4. **O-5.** DUET verificó el código, las pruebas estáticas y la integridad de las evidencias, pero no reprodujo por su cuenta la prueba en navegador. La evidencia está en `verificacion-o5-2026-12-18/` con SHA256SUMS.
5. **PostgreSQL 18 y CI oficial.** DUET no pudo consultarlas. GPT confirmó la ejecución 50526033950: 183/183, con PostgreSQL 18 en 17/17.
6. **Membresías sin rol.** Que puedan o no ver los correos de sus compañeros queda como decisión posterior del propietario.

## 6. Correcciones documentales (dictámenes)

- **B-003:** el «antes» es **5/7**, no 6/7. La cifra 6/7 se midió antes de añadir B003-1a; con el verificador definitivo, el código de 511329c falla B003-1a y B003-1.
- **#358:** **645/645**, según la CI oficial de `d10471f`.
- **Frontend combinado:** **655/655**.
- **Diferencia con mis informes anteriores.** En este laboratorio la ejecución local cuenta una prueba más en ambos casos (646 y 656), con los mismos 124 archivos. Las cifras de referencia son las de la CI oficial y las de los dictámenes.

## 7. Resultado de la última CI (`c992474`)

**Ejecución 50670642247 sobre `c992474`: verde, 183/183.**

| Trabajo | Resultado |
|---|---|
| `validate-backend` (PostgreSQL 16) | 166/166 |
| `passkeys-pg18` (PostgreSQL 18) | 17/17 |
| SmartMatch (50670642160) | Verde |

`verifyPr357Corrections` da 28/28 en PostgreSQL 16 y en PostgreSQL 18, con C-L1c (control) y C-L1d (disparador).

## 8. Bloqueos operativos que siguen vigentes

No son riesgos aceptados. Se mantienen tal como figuran en el expediente:

- **Integración:**
  - Las condiciones previas de los pasos 4 y 5: K2, K2b, K2c, K3, D-05, D-13 (D-02 recomendado), D-07, K1, K1c, D-04 y D-11.
  - Respaldo comprobado y vigilancia de 30 min en cada paso.
- **L5, recuperación de contraseña.** El código está cerrado; faltan las evidencias del propietario para R4, R5, R7 y R8, y después R9.
- **M3–M6:**
  - M3: las 8 condiciones de activación de #357.
  - M4: P1–P5, de solo lectura.
  - M5: pruebas con dispositivos reales.
  - M6: validación de la experiencia en la pantalla desplegada.
  - Requieren despliegue o acción del propietario.
- **C1, capacidad.** p95 ≤ 300 ms no está demostrado en un entorno equivalente a producción (PERF-OPS-005 y PERF-SHIFTS-007).
- **Activación de límites persistentes** (`AUTH_PERSISTENT_LIMITS`): solo después de validar el punto 2 del §5.

## 9. Declaración

La parte técnica de la auditoría integral queda cerrada:
- Todos los hallazgos bloqueantes con solución en código tienen corrección y prueba.
- Las correcciones son compatibles entre sí: CI oficial conjunta en verde.
- Los riesgos residuales del §5 son los aceptados por DUET.

Lo que falta es operativo (§8) y depende de autorizaciones y acciones del propietario.

| Rol | Nombre | Conformidad | Fecha |
|---|---|---|---|
| Propietario | Rafa | | |
| Auditor A (DUET) | | | |
| Auditor B (DUET) | | | |
| Revisión (GPT) | | | |
