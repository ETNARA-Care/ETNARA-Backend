# Auditoría integral · fase de autenticación: comprobaciones operativas pendientes

17-dic-2026, 20:09 AST. Preparada a petición del propietario. **Solo es una lista: no se ejecuta nada sin autorización
expresa.**

- No se fusiona, no se despliega y no se activa MFA.
- No se tocan producción ni ETNARA Network.

## 0. Versión congelada

| Pieza | Estado |
|---|---|
| PR #357 (3B-P: passkeys, auditorías A/B, hallazgos GPT B, C, D) | **Congelado en `511329ca5767c2796cbb54d20a0490787f17ed5c`**, en borrador. CI: 4/4 trabajos, PostgreSQL 16 y 18. Cierre técnico de B, C y D aceptado por el propietario y verificado por GPT |
| PR #360 (O-3B3-1..3) | En producción: merge `f997034`, despliegue `1f12671e` |
| Producción | `main` = `f997034`; MFA apagado; TOTP apagado; migración 217 **no aplicada** |

Cualquier cambio sobre `511329c` reabre la condición 6: repetir todas las suites y volver a pedir la verificación.

Se mantienen sin cambios:

- las **8 condiciones de activación** (`docs/3BP-CONDICIONES-ACTIVACION.md` en el PR #357);
- el **riesgo residual A**: condicionado a `MFA_TOTP_ENABLED=off` y a **cero cuentas con TOTP activo**;
- **SR01**: solo como prueba de laboratorio; no demuestra el objetivo de rendimiento en producción.

## 1. PRIORIDAD 1 · REC-PASO2-1: recuperación completa de contraseña en producción

Ya está desplegado lo que la hace verificable por registros (PR #360). Hace falta una **cuenta demo con buzón Gmail**,
que no use nadie más durante la prueba, y **autorización para cambiar su contraseña**. Solo se toca esa cuenta.

| # | Comprobación | Lo hace | Resultado exigido (pantalla / registro de Railway) |
|---|---|---|---|
| R1 | Dirección inexistente | DUET o el propietario | Mensaje genérico / `Password reset skipped` `ACCOUNT_NOT_FOUND` a nivel `info`, sin envío |
| R2 | Dos solicitudes seguidas; abrir el **primer** enlace | DUET o el propietario | Error genérico / `TOKEN_SUPERSEDED` |
| R3 | Segundo enlace con un carácter cambiado | DUET o el propietario | Error genérico / `TOKEN_UNKNOWN` |
| R4 | Segundo enlace con una contraseña corta | DUET o el propietario | Rechazo / `PASSWORD_FORMAT` |
| R5 | **Restablecimiento completo (E1b)**, con sesión abierta en un segundo dispositivo | Propietario | La contraseña nueva entra y la anterior da 401. El enlace no se reutiliza (`TOKEN_ALREADY_USED`). La sesión del segundo dispositivo se cierra en la siguiente acción. `Password reset completed {"sessionsRevoked":n}` |
| R6 | **Caducidad (E1e)**: enlace usado pasados 31 min | Propietario | Error genérico / `TOKEN_EXPIRED`; la contraseña no cambia |
| R7 | **Resend (E2)** | Propietario (captura) | Dominio *Verified* (SPF/DKIM); los envíos del día en *Delivered* |
| R8 | Buzón de dominio corporativo | Propietario | Recibido, o registrado como limitación si no hay cuenta demo de ese tipo (no se crean cuentas) |
| R9 | Revisión de registros (Claude, solo lectura) | Claude | Ningún 5xx. Ninguna dirección, token, enlace, contraseña ni UUID. Un código de motivo por cada rechazo |

### Estado al 17-dic (ejecución de DUET con cuenta demo de Gmail, autorizada a las 20:11 AST)

Contraste de Claude con los registros de Railway (solo lectura, `railql-query`; horas UTC del 18-dic, AST = UTC−4).
Sin direcciones, tokens, enlaces ni identificadores en esta tabla.

| # | Registro (UTC) | Resultado |
|---|---|---|
| R1 | 00:27:44 `Password reset skipped` `ACCOUNT_NOT_FOUND` | ✓ |
| R2 | 00:28:04 y 00:29:04 dos solicitudes aceptadas; 00:31:46 `TOKEN_SUPERSEDED` | ✓ |
| R3 | 00:33:37 `TOKEN_UNKNOWN` | ✓ |
| R6 | 01:03:26 `TOKEN_EXPIRED` (con el segundo enlace ya caducado, no con un tercer enlace aparte) | ✓ |
| — | 01:04:16 nueva solicitud aceptada; inicios de sesión 200 a las 00:27:08 y 00:38:26; cierres a las 00:37 y 01:06 | sin 5xx |

**Aprobadas y no se repiten:** R1, R2, R3, R6.

**Pendientes (REC-PASO2-1 sigue abierto solo por ellas):**
- **R4** — no hay `PASSWORD_FORMAT` en el servidor. La contraseña corta probablemente se rechazó en la pantalla, así que
  no hay evidencia del servidor. Hace falta un envío que llegue al backend, o aceptar el rechazo en pantalla como
  evidencia (decisión de GPT/Rafa).
- **R5** — no aparecen `Password reset completed` ni `TOKEN_ALREADY_USED`. Falta el restablecimiento completo con
  sesión abierta en un segundo dispositivo.
- **R7** — capturas del panel de Resend (dominio y envíos del día).
- **R8** — buzón de dominio corporativo, o registrarlo como limitación.
- **R9** — se completa con la revisión de registros de R4/R5.

**Cierre:** REC-PASO2-1 se cierra con R1–R9 en verde. Es la **condición 5**, obligatoria antes de las passkeys
obligatorias y del lanzamiento comercial.

## 2. PRIORIDAD 2 · Pruebas con dispositivos reales (passkeys)

**Requisitos previos, hoy no cumplidos:**

1. **El frontend (ETNARAMVP) no tiene la interfaz de llaves** ni envía `X-ETNARA-Device` (verificado por B en
   `fc36159`). Hace falta un PR de frontend con:
   - registro y uso de llave;
   - verificación (refuerzo);
   - lista y retirada de llaves;
   - pantalla de llave pendiente de aprobación;
   - códigos de recuperación;
   - aviso de ascenso (O-1).
2. **Entorno:** la llave está atada al RP ID. Con `app.etnaracare.com` solo funciona desde ese origen, o sea en
   producción, con el backend #357 desplegado y `WEBAUTHN_RP_ID/ORIGIN` definidos.
   - Probar antes en otro entorno exige un subdominio propio (otro RP ID) y un entorno de Railway aparte. Eso tiene
     coste, así que **decide el propietario**.
   - Las llaves creadas en un entorno no sirven en el otro.
3. **Piloto (3B-5):**
   - aprobadores designados y segunda persona de recuperación;
   - ceremonia de arranque planificada;
   - `MFA_PILOT_USER_IDS` limitado a las cuentas del piloto;
   - `MFA_ENFORCEMENT=off` durante el piloto.

**Matriz de dispositivos** (cada fila con una cuenta del piloto; ninguna se activa sin autorización):

| Plataforma | Navegador / almacén | Casos |
|---|---|---|
| iPhone (iOS reciente) | Safari + Llavero de iCloud; también la PWA instalada | Registro con Face ID; inicio de sesión; refuerzo; llave sincronizada en un segundo dispositivo Apple; sin biometría (solo código) |
| Android | Chrome + Gestor de contraseñas de Google; también la PWA | Registro con huella; inicio de sesión; refuerzo; llave sincronizada |
| Windows | Edge o Chrome + Windows Hello | PIN y biometría; llave **no** sincronizada (contador) |
| Mac | Safari y Chrome + Touch ID | Llave sincronizada y llave local |
| Llave física | — | **Pospuesta** (D-PK7) |

**Casos transversales:**

- **Pérdida del dispositivo:** inicio de sesión con un código de recuperación.
- **Retirada de llaves:** quitar una llave, y la última (409 en una cuenta privilegiada).
- **Aprobaciones:**
  - primera llave privilegiada pendiente y aprobación por otra persona con verificación **con llave** en los últimos
    10 minutos (hallazgo B);
  - autoaprobación rechazada y auditada (hallazgo C).
- **Ascenso:** las sesiones pierden la verificación (§4 de las condiciones).
- **Origen:** origen o RP ID distinto rechazado.
- **Exención demo** (A12) desde un dispositivo real.

**Evidencia:** captura de cada paso, más los registros de Railway revisados por Claude en solo lectura. Sin datos
personales.

## 3. PRIORIDAD 3 · Comprobaciones previas a desplegar #357 (solo lectura, las ejecuta el propietario)

| # | Comprobación | Condición |
|---|---|---|
| P1 | `SELECT count(*) FILTER (WHERE enabled_at IS NOT NULL) AS totp_activos FROM user_mfa;` **= 0**, justo antes de desplegar | 2 y 8, riesgo A |
| P2 | Propietario de las funciones `SECURITY DEFINER` y si puede saltarse FORCE RLS en producción: `SELECT p.proname, r.rolname, r.rolsuper, r.rolbypassrls FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner WHERE p.proname LIKE 'app\_%' ESCAPE '\' LIMIT 5;` (con la 217 aún sin aplicar, se comprueban las `app_*` actuales, del mismo propietario de las migraciones) | 3, H1 |
| P3 | La aplicación usa `app_runtime` sin superusuario ni BYPASSRLS. Ya consta en el arranque de `1f12671e` (`DB_RUNTIME_ROLE`) | 3 |
| P4 | Clasificación de las organizaciones y cuentas demo existentes. Pasar a demo requiere un procedimiento de superusuario aparte (la 217 lo prohíbe a `app_runtime`) | A12 |
| P5 | Designar los aprobadores (`mfa_approvers`, solo por SQL) y la segunda persona de recuperación | 3B-5 |

## 4. PRIORIDAD 4 · Despliegue de #357 (cuando se autorice; plan para revisar, no para ejecutar)

1. Repetir P1 y comprobar que la cabeza sigue en `511329c` con la CI en verde (condición 6).
2. **Respaldo nuevo** antes de la 217: cambia el esquema, así que el protocolo proporcional lo exige. Coste aproximado
   0,02–0,17 USD al mes; hay que comprobar que queda un hueco libre.
3. Merge con la aprobación del propietario en GitHub. La 217 se aplica en `bootstrap:staging` antes de que arranque el
   contenedor nuevo, con `lock_timeout` de 5 s (condición 1).
4. Variables tal cual:
   - `MFA_ENFORCEMENT=off`, `MFA_TOTP_ENABLED=off`, `AUTH_PERSISTENT_LIMITS=off` (condición 4);
   - `WEBAUTHN_*` sin definir hasta el piloto;
   - `MFA_PILOT_USER_IDS` vacío.
5. Vigilar 30 minutos y hacer una prueba funcional con cuentas demo (sin tráfico no hay validación).
6. Cambio pendiente de Network `056b9dd2`: intacto.
7. **Reversión:**
   - código: volver al despliegue anterior;
   - esquema: `ops/217_mfa_passkeys.rollback.sql`, verificado 4/4, que solo vale mientras no haya llaves en uso.

## 5. Para dar por terminada la fase de autenticación

- [ ] REC-PASO2-1 cerrado (§1, R1–R9).
- [ ] Frontend de llaves y cabecera de dispositivo publicados (§2.1).
- [ ] Matriz de dispositivos reales completada en el piloto (§2).
- [ ] P1–P5 hechas y anotadas (§3).
- [ ] #357 desplegado con las 8 condiciones verificadas (§4).
- [ ] Riesgo A: recuento de TOTP = 0 registrado en cada activación.
- [ ] B-004 se cierra en 3C, cuando MFA sea obligatorio para las cuentas privilegiadas.
- [ ] Procedimiento de cambios de rol actualizado con el aviso O-1.
- Se mantienen sin cambios:
  - SR01: solo laboratorio;
  - ETNARA Network: fuera de esta fase.
