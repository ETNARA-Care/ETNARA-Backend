# Segundo factor en el login (DUET-B-004, DUET-A-004, DUET-A-001, DUET-A-005)

Corrección de la auditoría integral Duet (12-dic-2026). Rama `claude/duet-b004-mfa-login`, migración 199.
Sin merge, despliegue ni cambios en Railway, Cloudflare o Hetzner.

## Qué se corrige

| Hallazgo | Antes | Después |
|---|---|---|
| A-001 | Una cuenta inexistente respondía en ~6 ms y una existente en ~40 ms (se distinguían con una sola petición). | La cuenta inexistente verifica contra un hash scrypt real: 47–54 ms en los tres casos (existente, inexistente, deshabilitada). |
| A-004 | Ninguna cuenta tenía segundo factor; un administrador de plataforma entraba solo con la contraseña. | TOTP (app autenticadora) obligatorio para `platform_admins` y `ORGANIZATION_ADMIN` cuando `MFA_ENFORCEMENT=on`; opcional para el resto. |
| B-004 | Enumerar + vaciar el bloqueo con ~10.500 peticiones desde ~200 IP + contraseña correcta = sesión de administrador. | Tras la misma cadena, la contraseña correcta da un desafío de 5 minutos, nunca una sesión. El paso del código tiene su propio bloqueo por cuenta en PostgreSQL. |
| A-005 | `needsRehash` existía pero nadie lo llamaba. | Tras un login correcto, un hash con parámetros antiguos se rehace con los actuales. |
| A-002 / B-003 | Bloqueo por cuenta en memoria, vaciable por volumen de IP. | Lo corrige el PR #344 (Fase 0 Cloudflare). Esta rama no toca `auth.rateLimit.ts`. |

## Diseño

- **Login** (`POST /auth/login`): contraseña correcta → si la cuenta tiene segundo factor, `200 {mfaRequired:true, mfa:"verify", challengeToken, challengeExpiresAt}`; si debe activarlo (plataforma o administración de agencia con `MFA_ENFORCEMENT=on`), `mfa:"enroll"`. El resto de cuentas recibe la sesión como hoy.
- **Desafío**: 64 hex, solo su sha256 en `mfa_challenges`; 5 minutos; 5 intentos; un solo uso; un login nuevo retira el anterior.
- **Código**: RFC 6238 (SHA1, 6 dígitos, 30 s, ±1 paso). Un paso ya usado no se acepta otra vez (`last_used_step`).
- **Bloqueo por cuenta del paso del código** (`user_mfa`): 5 códigos erróneos → 15 minutos; cada bloqueo siguiente se duplica hasta 24 h; un acierto lo reinicia. Vive en PostgreSQL: no lo vacía rotar IP ni reiniciar el servidor. Un código de recuperación también queda bloqueado mientras dure.
- **Prueba del correo al añadir una app** (verificación del Auditor A, O-1): cuando la cuenta aún no tiene segundo factor (inscripción forzada en el login o activación desde la cuenta), `enroll/start` envía un código de 8 dígitos al correo de la propia cuenta y responde `emailCodeSentTo` enmascarado (`ad***@dominio`). `enroll/confirm` exige ese `emailCode` además del código de la app, y lo comprueba antes que el de la app. El código dura 10 minutos, admite 5 intentos, solo se guarda su sha256 y cada fallo cuenta para el mismo bloqueo por cuenta. En los 60 s siguientes a un envío no se manda otro (sigue valiendo el ya enviado). Si el correo no se puede enviar, no se guarda nada y la respuesta es 503 `MFA_EMAIL_UNAVAILABLE`. Una cuenta sin correo recibe 409 `MFA_EMAIL_REQUIRED`. Así, la contraseña sola ya no permite inscribir la app de un atacante.
- **Avisos por correo**: la cuenta recibe un correo cuando se añade una app y cuando se quita. Son de mejor esfuerzo: un fallo del proveedor no deshace el cambio. Ningún correo lleva el secreto ni códigos de recuperación, y los logs no registran el destinatario ni el código.
- **Secreto**: AES-256-GCM con `MFA_ENCRYPTION_KEY` (32 bytes, base64), atado al id de la cuenta. La base no guarda el secreto en claro.
- **Códigos de recuperación**: 10, formato `XXXXX-XXXXX`, un solo uso, solo hash sha256. Se muestran una vez al activar.
- **RLS**: las tres tablas con RLS forzada; cada cuenta ve solo sus filas; la búsqueda del desafío usa su propia GUC (`app.lookup_mfa_challenge_hash`).
- **Rutas**: `/auth/mfa/verify`, `/auth/mfa/enroll/start`, `/auth/mfa/enroll/confirm`; con sesión: `GET /me/mfa`, `/me/mfa/enroll/start` (pide contraseña), `/me/mfa/enroll/confirm`, `/me/mfa/recovery-codes`, `/me/mfa/disable` (negado si el rol lo exige).

## Variables

| Variable | Defecto | Efecto |
|---|---|---|
| `MFA_ENFORCEMENT` | `off` | `on` exige segundo factor a plataforma y `ORGANIZATION_ADMIN`. Con `off` nadie está obligado, pero quien lo activó lo sigue necesitando. |
| `MFA_EMAIL_TRANSPORT` | `resend` | Cómo salen los correos del segundo factor. `resend` usa `RESEND_API_KEY` (el mismo proveedor de las invitaciones). `capture` los escribe en `MFA_EMAIL_CAPTURE_FILE` en vez de enviarlos: solo laboratorio; con `NODE_ENV=production` la app no arranca. Con `MFA_ENFORCEMENT=on` y sin transporte, la app no arranca. |
| `MFA_ENCRYPTION_KEY` | sin definir | Clave del secreto. Con `MFA_ENFORCEMENT=on` y sin clave, la app no arranca. Sin clave y con `off`, activar el segundo factor responde 503. Perder la clave obliga a reinscribir a todos. |

## Orden de despliegue recomendado

1. Frontend con las pantallas de código (ETNARAMVP, rama `claude/duet-b004-mfa-login`).
2. Backend con la migración 199, `MFA_ENFORCEMENT=off` y `MFA_ENCRYPTION_KEY` definida. Nada cambia para nadie.
3. Las cuentas de plataforma activan su app desde su sesión (`/me/mfa`), guardan los códigos de recuperación.
4. `MFA_ENFORCEMENT=on`. Los administradores de agencia que aún no tengan app la activan en su próximo login.

## Riesgos

- **Bloqueo de administradores actuales**: con `on`, quien pierda el teléfono y los códigos no puede entrar. Hoy no existe un procedimiento de restablecimiento; se hace por SQL como superusuario (`DELETE FROM user_mfa WHERE user_id = …; DELETE FROM mfa_recovery_codes WHERE user_id = …;`) tras verificar la identidad por otro canal. Recomendado: un procedimiento escrito antes de encender.
- **Inscripción forzada**: corregido con la prueba del correo (O-1). Riesgo que queda: quien tenga la contraseña **y** acceso al buzón de la cuenta todavía puede inscribir su app; el aviso por correo lo hace visible. Quien solo tenga la contraseña puede provocar correos con código a la víctima (como mucho uno por minuto) y, con 5 fallos, bloquear temporalmente su inscripción; el correo le advierte que alguien tiene su contraseña.
- **Dependencia del correo**: con `on`, si el proveedor de correo falla, los administradores sin app no pueden terminar de inscribirse hasta que vuelva (los ya inscritos no se ven afectados). Recomendado: inscribir las cuentas de plataforma antes de encender (paso 3).
- **Sesiones existentes**: las sesiones abiertas antes de encender siguen hasta vencer (12 h por defecto).
- **Sin señal**: el código TOTP funciona sin señal en el teléfono; el login en sí necesita conexión, como hoy.

## Reversión

- Rápida: `MFA_ENFORCEMENT=off` (nadie queda obligado; quien lo activó lo sigue necesitando).
- Completa: revertir el commit y ejecutar el SQL comentado al final de `migrations/199_mfa_totp_privileged.sql` (borra las tres tablas; nadie conserva segundo factor).

## Pruebas

- `scripts/verifyMfaLogin.ts` (HTTP como `app_runtime`, base desechable, correo simulado con `MFA_EMAIL_TRANSPORT=capture` en un archivo temporal): 19/19 en la rama sola y combinada con el PR #344, con relleno de 210 IP × 50 peticiones. M17 reproduce O-1 (la contraseña sola ya no inscribe una app), M18 la inscripción de la dueña con el código del correo y M19 los avisos.
- `tests/mfaTotpB004.test.ts`: vectores RFC 4226/6238, deriva, repetición, cifrado, comprobaciones de fuente.
