# Plan definitivo de remediación · L1–L5 y M1–M6

**18-dic-2026.**

**Alcance.** Este plan cubre solo los bloqueos L1–L5 y M1–M6 del `EXPEDIENTE-CIERRE-AUDITORIA-INTEGRAL.md`. No abre auditorías ni añade hallazgos.

**Qué es un trabajo.** Cada trabajo es un PR en borrador con su prueba de verificación: la de su ficha en `REGISTRO-DUET.md` o la de su registro.

**Qué lo cierra.** Un trabajo se cierra cuando su prueba pasa sobre el commit desplegado y el otro auditor la reproduce (`05-PLAN` §3). Antes de integrar cualquiera hace falta revisión de GPT y DUET y autorización expresa de Rafa. Esta secuencia no autoriza merges, despliegues ni gastos.

## 1. Decisiones de Rafa que desbloquean el plan

| # | Decisión | Por qué hace falta | Recomendación |
|---|---|---|---|
| D-A | **Cómo sale el código de #357.** #357 contiene los límites persistentes (L3) y la base de MFA (M1, M2, M3) | #357 está congelado. Si M1 y M2 se escriben en otra rama, los mismos archivos se tocan dos veces | Integrar #357 tal como fue auditado (paso propio, con respaldo) y hacer M1 y M2 como PR encima. La alternativa es descongelarlo, pero eso obliga a repetir su revisión |
| D-B | **Convertir el parche B-007 en PR** (D-07) | Sin él no hay paso 5 (L2) ni frente 1 (B-010, A-010, A-008) | Sí, sin cambiar su contenido |
| D-C | **R4 y R8 de L5**: corregirlos o aceptar la limitación | En el expediente son opcionales | R4: rechazo en el servidor (pequeño, va en T7). R8: decisión tuya |
| D-D | **Orden de #369 respecto a B-001** | Las dos tocan políticas RLS de turnos y asignaciones. La guarda de la 220 se niega a aplicarse si la política cambió | Integrar #369 antes de B-001. B-001 se escribe ya sobre la forma `(SELECT fn())` y #369 no hay que rehacerlo ni volver a revisarlo |

## 2. Qué se puede resolver en conjunto y qué no

**En conjunto: mismo PR, un commit y una prueba por hallazgo.**

- **B-001 + B-002.** Comparten el criterio («membresía activa **y** rol vigente») y las mismas políticas. Van en una sola migración.
- **B-025 + B-012.** Ambos son del frente 2 (cuentas y auditoría). Comparten la tabla de auditoría, pero no las políticas. Van en el mismo PR, en commits separados.
- **B-010 + A-010 + A-008.** Es el frente 1: hojas, periodos y verificación, los mismos archivos. Van en un PR después de B-007. Juntarlos evita tocar `timesheets`/`payPeriods` tres veces.
- **M1 + M2 (3B1-HKDF + 3B1-CONC y C-1).** Mismo flujo de código de correo de MFA. Van en el mismo PR en commits separados, porque HKDF cambia el formato guardado y debe poder revisarse aparte.
- **B-011 + B-013 + L4.** No comparten código. Pueden hacerse **en paralelo**, cada uno en su PR, sin esperar a nada.

**Separados a propósito, para no debilitar la seguridad.**

- **L3 (limitador) va aparte de M1 y M2.** L3 bloquea el lanzamiento y M1/M2 solo la activación de MFA. Si van juntos, un problema de uno retrasa o arrastra al otro, y la reversión deja de ser limpia.
- **Nunca en el mismo PR una migración RLS y un cambio de autenticación.** Cada migración va en su propio PR, con su reversión probada en una base desechable.
- **AUTH-RLS-006 no se añade a B-001.** Si las políticas que corrige B-001 incluyen las de asignaciones, su prueba lo mostrará. Si no, sigue en su registro. No se amplía el alcance.
- **M6 (frontend) no se adelanta al backend.** Espera a que M1 y M2 fijen los mensajes y los tiempos.

## 3. Secuencia finita de trabajos

Hay cuatro vías que pueden avanzar en paralelo. Dentro de cada vía, el orden es obligatorio.

### Vía A · Integración y autorización de datos (camino crítico del lanzamiento)

| Orden | Trabajo | Cierra | Depende de | Tamaño |
|---|---|---|---|---|
| A1 | Paso 4: #346 (migración 210). Requiere K2, K2b, K2c, K3, D-05 y D-13 (D-02 recomendado), y D-11 con respaldo comprobado y 30 min de vigilancia | L2 (parte) | — | Ejecución y comprobaciones |
| A2 | Paso 5: B-007 como PR (migración 200). Requiere K1, K1c, D-04 y D-11 | L2 | A1, D-B | Ejecución y comprobaciones |
| A3 | Integrar PR A (#369), PR B (#370 + #359) y #357 | Requisito de A4 y de la vía C | A2, D-A, D-D | Ejecución |
| A4 | **PR frente 2-RLS:** B-001 + B-002, una migración | L1 (2 de 10) | A3 | M |
| A5 | **PR frente 2-cuentas:** B-025 y B-012 | L1 (4 de 10) | A1 (puede ir en paralelo con A4) | M |
| A6 | **PR frente 1:** B-010, A-010 y A-008 | L1 (7 de 10) | A2 | M–L |

### Vía B · Independientes (pueden empezar ya)

| Orden | Trabajo | Cierra | Depende de | Tamaño |
|---|---|---|---|---|
| B1 | B-011: los intentos bloqueados no cuentan para el límite del hogar | L1 (8 de 10) | — | S |
| B2 | B-013: lista cerrada de tipos de archivo, descarga como adjunto, sin datos clínicos en la URL | L1 (9 de 10) | — (coordinar `env.ts` con la Fase 0) | M |
| B3 | L4 R07-RESTO: tiempo límite e idempotencia en contratos y correos de cuidadores, con el patrón de R-07 | L4 | — | S–M |

### Vía C · Autenticación

| Orden | Trabajo | Cierra | Depende de | Tamaño |
|---|---|---|---|---|
| C1 | L3 / B-003: límites persistentes por cuenta (desde #357), con verificación y reversión | L3 y L1 (10 de 10) | A3 (o D-A con pieza aparte) | S (código ya hecho) |
| C2 | **PR MFA:** M1 (HKDF y hash con clave) y M2 (3B1-CONC y C-1) | M1, M2 | A3 | M |
| C3 | M6 3B1-UX en ETNARAMVP (QR, caducidades, bloqueos, envíos no confirmados, tiempos de espera) | M6 | C2 (contrato fijado) | M |
| C4 | M4: P1–P5, de solo lectura, ejecutadas por Rafa | M4 | C2 desplegado | Ejecución |
| C5 | M3: las 8 condiciones de #357, una por una (incluye L5 como condición 5) | M3 | C1, C2, C4, T7 | Comprobación |
| C6 | M5: pruebas con dispositivos reales (passkeys) con ETNARAMVP #358 | M5 | C5 y decisión sobre RP ID y entorno | Piloto |

### Vía T · Recuperación de contraseña (L5)

| Orden | Trabajo | Cierra | Depende de | Tamaño |
|---|---|---|---|---|
| T7 | R4: rechazo en el servidor (o aceptación según D-C); R5: cambio con sesión en otro dispositivo; R7: capturas de Resend; R8: según D-C; y después R9 | L5 | — (R5 y R7 los ejecuta Rafa) | S, más evidencia |

## 4. Orden recomendado

1. **Ahora, en paralelo:** B1, B2, B3 y T7 (código y evidencia). Además, las decisiones D-A a D-D.
2. A1 → A2 → A3, con los respaldos y la vigilancia de cada paso.
3. **Tras A3, en paralelo:** A4 + A5, A6, C1 y C2.
4. C3 → C4 → C5 → C6.

**Cuándo termina ETNARA Care según el expediente.** El lanzamiento comercial queda desbloqueado al cerrar A1–A6, B1–B3, C1 y T7 (L1–L5). El segundo factor y las passkeys quedan desbloqueados al cerrar además C2–C6 (M1–M6).

En total son **16 trabajos**: 8 PR de código, 4 integraciones y 4 comprobaciones o pruebas del propietario.

## 5. Fuera de este plan

- **C1 de capacidad:** PERF-OPS-005 y PERF-SHIFTS-007, y la medición en un entorno equivalente a producción. Bloquea solo afirmar una cifra de usuarios simultáneos.
- **Oleadas 2 y 3 de DUET.**
- **Decisiones operativas** (§4 del expediente).

Siguen en sus registros.
