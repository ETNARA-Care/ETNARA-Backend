# Segundo factor en el login (DUET-B-004, DUET-A-004, DUET-A-001, DUET-A-005)

Corrección de la auditoría integral Duet (12-dic-2026). Rama `claude/duet-b004-mfa-login`, migración 199.
Sin merge, despliegue ni cambios en Railway, Cloudflare o Hetzner.

**B-004 solo queda cerrado con los dos PR desplegados juntos y la obligación encendida**: este (#345,
segundo factor) y el #344 (Fase 0 de Cloudflare: IP fiable del cliente y límites que no se vacían
rotando IP), con `MFA_ENFORCEMENT=on`. Por eso esta rama incluye el #344 por merge: se prueba y se
despliega como un solo cambio. Con solo uno de los dos, o con `off`, la cadena de B-004 sigue abierta
en parte (ver «Orden de despliegue»).

## Qué se corrige

| Hallazgo | Antes | Después |
|---|---|---|
| A-001 | Una cuenta inexistente respondía en ~6 ms y una existente en ~40 ms (se distinguían con una sola petición). | La cuenta inexistente verifica contra un hash scrypt real: 47–54 ms en los tres casos (existente, inexistente, deshabilitada). |
| A-004 | Ninguna cuenta tenía segundo factor; un administrador de plataforma entraba solo con la contraseña. | TOTP (app autenticadora) obligatorio para `platform_admins` y `ORGANIZATION_ADMIN` cuando `MFA_ENFORCEMENT=on`; opcional para el resto. |
| B-004 | Enumerar + vaciar el bloqueo con ~10.500 peticiones desde ~200 IP + contraseña correcta = sesión de administrador. | Tras la misma cadena, la contraseña correcta da un desafío de 5 minutos, nunca una sesión. El paso del código tiene su propio bloqueo por cuenta en PostgreSQL. |
| A-005 | `needsRehash` existía pero nadie lo llamaba. | Tras un login correcto, un hash con parámetros antiguos se rehace con los actuales. |
| A-002 / B-003 | Bloqueo por cuenta en memoria, vaciable por volumen de IP. | Lo corrige el PR #344 (Fase 0 Cloudflare), incluido en esta rama por merge. Esta rama no cambia `auth.rateLimit.ts`. |
| Verificación A v2 | Las sesiones abiertas por el segundo factor no guardaban la IP. | Guardan la IP del cliente igual que `/auth/login` (`storableClientIp`, PR #344). |
| Verificación A v3 (O-14, O-15, O-16) | El SQL de soporte podía afectar 0 filas sin error con un rol sin `BYPASSRLS`; desbloquear y borrar la app iban en un mismo bloque; el cambio de app y el borrado dejaban abiertas las sesiones anteriores. | Cada caso es un bloque aparte que fija la cuenta con `set_config` y aborta antes del `COMMIT` si no toca las filas esperadas; el SQL 3 exige superusuario o `BYPASSRLS`; el cambio de app y el SQL 2 cierran todas las sesiones anteriores (M21, M22). |

## Diseño

- **Login** (`POST /auth/login`): contraseña correcta → si la cuenta tiene segundo factor, `200 {mfaRequired:true, mfa:"verify", challengeToken, challengeExpiresAt}`; si debe activarlo (plataforma o administración de agencia con `MFA_ENFORCEMENT=on`), `mfa:"enroll"`. El resto de cuentas recibe la sesión como hoy.
- **Desafío**: 64 hex, solo su sha256 en `mfa_challenges`; 5 minutos; 5 intentos; un solo uso; un login nuevo retira el anterior.
- **Código**: RFC 6238 (SHA1, 6 dígitos, 30 s, ±1 paso). Un paso ya usado no se acepta otra vez (`last_used_step`).
- **Bloqueo por cuenta del paso del código** (`user_mfa`): 5 códigos erróneos → 15 minutos; cada bloqueo siguiente se duplica hasta 24 h; un acierto lo reinicia. Vive en PostgreSQL: no lo vacía rotar IP ni reiniciar el servidor. Un código de recuperación también queda bloqueado mientras dure.
- **Prueba del correo al añadir una app** (verificación del Auditor A, O-1): cuando la cuenta aún no tiene segundo factor (inscripción forzada en el login o activación desde la cuenta), `enroll/start` envía un código de 8 dígitos al correo de la propia cuenta y responde `emailCodeSentTo` enmascarado (`ad***@dominio`). `enroll/confirm` exige ese `emailCode` además del código de la app, y lo comprueba antes que el de la app. El código dura 10 minutos, admite 5 intentos, solo se guarda su sha256 y cada fallo cuenta para el mismo bloqueo por cuenta. En los 60 s siguientes a un envío no se manda otro (sigue valiendo el ya enviado). Si el correo no se puede enviar, no se guarda nada y la respuesta es 503 `MFA_EMAIL_UNAVAILABLE`. Una cuenta sin correo recibe 409 `MFA_EMAIL_REQUIRED`. Así, la contraseña sola ya no permite inscribir la app de un atacante.
- **Cambio de app con un código de recuperación** (teléfono perdido, sin soporte ni SQL): tras la contraseña, en la pantalla del código, «Usar un código de recuperación» → «Perdí el teléfono: configurar una app nueva». `replace/start` gasta un código de recuperación y envía el código de correo; `replace/confirm` exige ese código de correo y un primer código de la app nueva. La app anterior sigue valiendo hasta confirmar. Al confirmar, la app anterior y todos los códigos de recuperación anteriores dejan de valer, se emiten 10 nuevos y la cuenta recibe un aviso. Las rutas de inscripción forzada y de la propia cuenta no aceptan este cambio.
- **Avisos por correo**: la cuenta recibe un correo cuando se añade una app, cuando se cambia y cuando se quita. Son de mejor esfuerzo: un fallo del proveedor no deshace el cambio. Ningún correo lleva el secreto ni códigos de recuperación, y los logs no registran el destinatario ni el código.
- **Secreto**: AES-256-GCM con `MFA_ENCRYPTION_KEY` (32 bytes, base64), atado al id de la cuenta. La base no guarda el secreto en claro.
- **Códigos de recuperación**: 10, formato `XXXXX-XXXXX`, un solo uso, solo hash sha256. Se muestran una vez al activar.
- **RLS**: las tres tablas con RLS forzada; cada cuenta ve solo sus filas; la búsqueda del desafío usa su propia GUC (`app.lookup_mfa_challenge_hash`).
- **IP**: toda sesión que abre el segundo factor guarda la IP del cliente con la misma regla que `/auth/login` (`src/security/clientIp.ts`, PR #344).
- **Rutas**: `/auth/mfa/verify`, `/auth/mfa/enroll/start`, `/auth/mfa/enroll/confirm`, `/auth/mfa/replace/start`, `/auth/mfa/replace/confirm`; con sesión: `GET /me/mfa`, `/me/mfa/enroll/start` (pide contraseña), `/me/mfa/enroll/confirm`, `/me/mfa/recovery-codes`, `/me/mfa/disable` (negado si el rol lo exige).

## Variables

| Variable | Defecto | Efecto |
|---|---|---|
| `MFA_ENFORCEMENT` | `off` | `on` exige segundo factor a plataforma y `ORGANIZATION_ADMIN`. Con `off` nadie está obligado, pero quien lo activó lo sigue necesitando. |
| `MFA_EMAIL_TRANSPORT` | `resend` | Cómo salen los correos del segundo factor. `resend` usa `RESEND_API_KEY` (el mismo proveedor de las invitaciones). `capture` los escribe en `MFA_EMAIL_CAPTURE_FILE` en vez de enviarlos: solo laboratorio; con `NODE_ENV=production` la app no arranca. Con `MFA_ENFORCEMENT=on` y sin transporte, la app no arranca. |
| `MFA_ENCRYPTION_KEY` | sin definir | Clave del secreto. Con `MFA_ENFORCEMENT=on` y sin clave, la app no arranca. Sin clave y con `off`, activar el segundo factor responde 503. Perder la clave obliga a reinscribir a todos. |

## Orden de despliegue

Fusionar este PR despliega también el #344 (está incluido). Si el #344 se fusiona antes por su cuenta, este PR queda solo con el segundo factor. En ambos casos, el orden es:

1. **Frontend** (ETNARAMVP PR #344, rama `claude/duet-b004-mfa-login`): pantallas del código, de inscripción y de cambio de app. Va primero porque el backend nuevo responde `mfaRequired` a las cuentas con segundo factor y el frontend actual no sabría mostrarlo.
2. **Backend #344** (Fase 0 Cloudflare): IP fiable y límites. Con `ORIGIN_VERIFY_MODE=off` no cambia nada visible. Si se despliega junto con este PR, los pasos 2 y 3 son uno.
3. **Backend #345** (este PR, migración 199) con `MFA_ENFORCEMENT=off`, `MFA_ENCRYPTION_KEY` definida (32 bytes al azar, base64, guardada también fuera de Railway) y `RESEND_API_KEY` funcionando. Nada cambia para nadie.
4. **Antes de encender**: comprobar que cada cuenta de plataforma y cada administrador de agencia tiene en `users.email` un buzón que de verdad lee (sin correo no puede inscribirse: 409 `MFA_EMAIL_REQUIRED`), y que el correo de Resend llega (por ejemplo, con una invitación de prueba a una cuenta propia).
5. **`MFA_ENFORCEMENT=on`**. Cada cuenta de plataforma y cada administrador de agencia inscribe su app en su próximo login (código del correo + primer código de la app) y guarda sus 10 códigos de recuperación. Las sesiones ya abiertas siguen hasta vencer (12 h por defecto). Hoy el frontend no tiene pantalla de «mi cuenta» para activar la app antes de encender: la inscripción ocurre en el login.

Desde el paso 5 B-004 queda cerrado. Con `off` el segundo factor solo protege a quien lo activó; sin el #344 el bloqueo de contraseña sigue en memoria y se vacía rotando IP.

## Desbloqueo y recuperación de un administrador

Primero, confirmar por otro canal (teléfono conocido, en persona) que quien pide ayuda es la persona de la cuenta. Nunca por el mismo correo o chat que pudo estar comprometido.

| Caso | Qué hace la persona | ¿Hace falta la base? |
|---|---|---|
| **A. Bloqueado por códigos malos** (429 en la pantalla del código o del correo) | Esperar: 15 min el primer bloqueo, 30, 60… hasta 24 h si se repite. Durante el bloqueo tampoco valen los códigos de recuperación. Si el bloqueo fue por códigos que **no** escribió ella, alguien tiene su contraseña: cambiarla con «olvidé mi contraseña» en cuanto pueda entrar (o antes: el cambio de contraseña no depende del segundo factor). | No. Solo si es urgente y no puede esperar: SQL 1. |
| **A'. Bloqueado en la contraseña** (429 en el login) | Esperar 15 min (ventana del límite del #344, en memoria del servidor). | No. |
| **B. Perdió el teléfono y tiene códigos de recuperación** | Login con contraseña → «Usar un código de recuperación» → «Perdí el teléfono: configurar una app nueva» → escribe un código de recuperación → escanea el QR en el teléfono nuevo → escribe el código del correo y el de la app. Recibe 10 códigos nuevos; los viejos y la app vieja dejan de valer. | No. |
| **C. Perdió el teléfono y los códigos** (o cambió de teléfono sin pasar la app) | Nada por su cuenta: el segundo factor existe para que esto no se pueda hacer sin otra prueba. | Sí: SQL 2. Después, en su próximo login, inscribe una app nueva con la contraseña y el código del correo. |
| **D. Se perdió `MFA_ENCRYPTION_KEY`** | Nadie puede usar su app. | Sí: SQL 3 para todos, y una clave nueva. |

**Quién ejecuta el SQL**: Rafa, o quien él designe, con el usuario administrador de PostgreSQL de la base de producción, nunca `app_runtime`. Es un cambio en producción: se anota quién, cuándo y por qué, y se avisa a la persona.

Cada caso tiene su propio bloque y su propia transacción: se pega **solo** el bloque del caso. Los bloques 1 y 2 empiezan con `set_config('app.current_user_id', …)`, porque las tablas del segundo factor tienen RLS forzada y, sin esa línea, quien no sea superusuario ni tenga `BYPASSRLS` afectaría 0 filas sin error. Además cuentan las filas y, si no son las esperadas, lanzan un error **antes** del `COMMIT`: la transacción queda abortada, el `COMMIT` final se convierte en `ROLLBACK` y no cambia nada. Si sale `ERROR`, no se repite a ciegas: se revisa el id y el rol. El id va una sola vez, en la línea de `set_config`.

```sql
-- SQL 0 · Identificar la cuenta (solo lectura). Debe devolver exactamente una fila; si devuelve 0, el correo
-- está mal o el rol no ve la tabla de usuarios: parar y revisar antes de seguir.
SELECT id, email, status FROM users WHERE lower(email) = lower('correo@dominio');
```

```sql
-- SQL 1 · Caso A urgente: quita SOLO el bloqueo del paso del código. La app, los códigos y las sesiones no cambian.
BEGIN;
SELECT set_config('app.current_user_id', '<id>', true);
DO $$
DECLARE n int;
BEGIN
  UPDATE user_mfa SET locked_until = NULL, failed_count = 0, updated_at = now()
   WHERE user_id = current_setting('app.current_user_id')::uuid;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'SQL 1: se esperaba 1 fila en user_mfa y se tocaron %; no se cambió nada', n; END IF;
END $$;
COMMIT;
```

```sql
-- SQL 2 · Caso C: quita la app y los códigos de esa cuenta, anula sus desafíos abiertos y cierra sus sesiones
-- (el teléfono perdido pudo quedar con una sesión abierta).
BEGIN;
SELECT set_config('app.current_user_id', '<id>', true);
DO $$
DECLARE n int; uid uuid := current_setting('app.current_user_id')::uuid;
BEGIN
  DELETE FROM mfa_recovery_codes WHERE user_id = uid;
  DELETE FROM user_mfa WHERE user_id = uid;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'SQL 2: se esperaba 1 fila en user_mfa y se tocaron %; no se cambió nada', n; END IF;
  UPDATE mfa_challenges SET consumed_at = now() WHERE user_id = uid AND consumed_at IS NULL;
  UPDATE sessions SET revoked_at = now() WHERE user_id = uid AND revoked_at IS NULL;
  IF EXISTS (SELECT 1 FROM mfa_recovery_codes WHERE user_id = uid)
     OR EXISTS (SELECT 1 FROM sessions WHERE user_id = uid AND revoked_at IS NULL) THEN
    RAISE EXCEPTION 'SQL 2: quedaron códigos o sesiones abiertas de la cuenta; no se cambió nada';
  END IF;
END $$;
COMMIT;
```

```sql
-- SQL 3 · Caso D (TODAS las cuentas): solo con un rol superusuario o con BYPASSRLS; set_config no sirve aquí
-- porque son todas las cuentas. Con otro rol, el bloque se niega antes de tocar nada.
BEGIN;
DO $$
BEGIN
  IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'SQL 3: requiere un rol superusuario o con BYPASSRLS; no se cambió nada';
  END IF;
  DELETE FROM mfa_recovery_codes;
  DELETE FROM user_mfa;
  UPDATE mfa_challenges SET consumed_at = now() WHERE consumed_at IS NULL;
  IF EXISTS (SELECT 1 FROM user_mfa) OR EXISTS (SELECT 1 FROM mfa_recovery_codes) THEN
    RAISE EXCEPTION 'SQL 3: quedaron filas; no se cambió nada';
  END IF;
END $$;
COMMIT;
```

**Permisos del rol que ejecuta cada bloque** (verificación A v3, O-18; medido en una base de laboratorio con un rol nuevo por prueba):

| Bloque | Con el usuario de las migraciones (dueño de las tablas) o un superusuario | Con un rol de soporte propio, sin superusuario |
|---|---|---|
| SQL 0 | Funciona. `users` tiene RLS sin forzar, así que su dueño la lee entera. | Necesita `BYPASSRLS` y `SELECT` en `users`. Sin `BYPASSRLS` no sirve: la política RLS de `users` consulta `organization_memberships` y la función `app_has_active_membership` («permission denied»), y aunque se concedan, la RLS ocultaría la cuenta. En ese caso, el id lo da quien sí pueda ejecutar el SQL 0. |
| SQL 1 | Funciona, gracias a `set_config` (en `user_mfa` la RLS está forzada también para su dueño). | `SELECT` y `UPDATE` en `user_mfa`. Con solo `UPDATE` da «permission denied» y `ROLLBACK`. No necesita `BYPASSRLS`. |
| SQL 2 | Funciona. | `SELECT` y `DELETE` en `user_mfa` y `mfa_recovery_codes`; `SELECT` y `UPDATE` en `mfa_challenges` y `sessions`. Sin el permiso en `sessions` da «permission denied» y `ROLLBACK`. No necesita `BYPASSRLS`. |
| SQL 3 | Funciona con un superusuario. El dueño sin superusuario ni `BYPASSRLS` recibe el rechazo del propio bloque. | `BYPASSRLS`, más `SELECT` y `DELETE` en `user_mfa` y `mfa_recovery_codes`, y `SELECT` y `UPDATE` en `mfa_challenges`. Sin `BYPASSRLS`, el bloque se niega; sin el permiso en `mfa_challenges`, «permission denied» y `ROLLBACK`. |

En todos los casos que fallan, el bloque termina en `ERROR` y `ROLLBACK`: no se cambia nada. Lo más sencillo es usar el usuario de las migraciones de esa base. Crear un rol de soporte con estos permisos sería un cambio en producción que decide Rafa; esta guía no lo crea.

SQL 1 deja `lock_count` como está, para que un abuso repetido siga duplicando el bloqueo. Tras SQL 2, si la cuenta es de un rol obligado y está `on`, el próximo login le pide inscribir una app nueva con el código del correo; si no, entra solo con la contraseña y puede volver a activarla. El cambio de app por autoservicio (caso B) también cierra todas las sesiones anteriores de la cuenta y deja abierta solo la nueva. Ni el SQL ni nadie de soporte necesita ver ni pedir la contraseña, la app ni los códigos. `scripts/verifyMfaLogin.ts` (M22) ejecuta estos mismos bloques, leídos de este archivo, con un rol sin superusuario ni `BYPASSRLS`.

## Riesgos

- **Bloqueo de administradores actuales**: con `on`, quien pierda el teléfono y los códigos no puede entrar sin el SQL 2 de «Desbloqueo y recuperación». Quien conserve los códigos cambia de app sin ayuda.
- **Inscripción forzada**: corregido con la prueba del correo (O-1). Riesgo que queda: quien tenga la contraseña **y** acceso al buzón de la cuenta todavía puede inscribir su app; el aviso por correo lo hace visible. Quien solo tenga la contraseña puede provocar correos con código a la víctima (como mucho uno por minuto) y, con 5 fallos, bloquear temporalmente su inscripción; el correo le advierte que alguien tiene su contraseña.
- **Dependencia del correo**: con `on`, si el proveedor de correo falla, los administradores sin app no pueden terminar de inscribirse hasta que vuelva (los ya inscritos no se ven afectados). Recomendado: inscribir las cuentas de plataforma antes de encender (paso 3).
- **Sesiones existentes**: las sesiones abiertas antes de encender siguen hasta vencer (12 h por defecto).
- **Sin señal**: el código TOTP funciona sin señal en el teléfono; el login en sí necesita conexión, como hoy.

## Reversión

- Rápida: `MFA_ENFORCEMENT=off` (nadie queda obligado; quien lo activó lo sigue necesitando).
- Completa: revertir el commit y ejecutar el SQL comentado al final de `migrations/199_mfa_totp_privileged.sql` (borra las tres tablas; nadie conserva segundo factor).

## Pruebas

- `scripts/verifyMfaLogin.ts` (HTTP como `app_runtime`, base desechable, correo simulado con `MFA_EMAIL_TRANSPORT=capture` en un archivo temporal): 22/22 con el PR #344 incluido, con relleno de 210 IP × 50 peticiones y sin él. M17 reproduce O-1 (la contraseña sola ya no inscribe una app), M18 la inscripción de la dueña con el código del correo, M19 los avisos, M20 la IP en las sesiones del segundo factor, M21 el cambio de app con un código de recuperación (y que cierra las sesiones anteriores) y M22 ejecuta los bloques SQL 1, 2 y 3 de esta guía con un rol sin superusuario ni `BYPASSRLS`.
- `tests/mfaTotpB004.test.ts`: vectores RFC 4226/6238, deriva, repetición, cifrado, comprobaciones de fuente.
