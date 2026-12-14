# Paso 3B · Propuesta mínima: inscripción voluntaria del segundo factor, R-07 y entrega de correos (14-dic-2026)

**Estado: solo propuesta. No implementado ni autorizado.** Sale de la condición de Rafa del 14-dic (16:35 AST). Cubre la
laguna del PASO-3-PAQUETE §7: sin una pantalla, nadie puede inscribirse con `MFA_ENFORCEMENT=off`.

## 1. Qué ya existe (no se desarrolla de nuevo)

| Pieza | Dónde | Estado |
|---|---|---|
| Rutas de «mi segundo factor»: `GET /me/mfa`, `POST /me/mfa/enroll/start` (pide contraseña), `POST /me/mfa/enroll/confirm` (código de la app + código del correo), `POST /me/mfa/recovery-codes`, `POST /me/mfa/disable` | Backend #345 (paso 3A) | Probadas en la CI (`verifyMfaLogin`: M17 y M18 el alta con el correo, M19 los avisos, M21 el cambio de app) |
| Funciones del cliente: `getMyMfa`, `startMyMfaEnrollment`, `confirmMyMfaEnrollment`, `regenerateMyRecoveryCodes` y `disableMyMfa` | `frontend-v23/src/api/auth.ts` (ETNARAMVP #344, en producción) | Definidas; ninguna página las usa |
| QR (`qrcode`), pasos del código y de los códigos de recuperación | `frontend-v23/src/features/auth/MfaStep.tsx` | En producción, solo dentro del inicio de sesión |

## 2. Pantalla mínima (un PR en ETNARAMVP)

**«Mi cuenta → Verificación en dos pasos»**: una sola página, solo con lo que ya hace el backend.

- **Acceso:** un enlace en el menú de la cuenta para todos los roles. El backend ya decide quién puede desactivarlo
  (`MFA_REQUIRED_FOR_ROLE` con `on`).
- **Estados:**
  1. **Inactivo:** «Activar» → pide la contraseña → muestra el QR y la clave para copiar → pide el código de 8 dígitos
     enviado al correo (con el correo enmascarado que devuelve el backend) y el primer código de la app.
  2. **Códigos de recuperación:** se muestran **una sola vez**, con «Copiar» y «He guardado mis códigos» antes de salir.
  3. **Activo:** fecha de activación y códigos de recuperación que quedan. «Generar códigos nuevos» y «Desactivar» piden
     un código de la app.
- **Errores, con mensajes claros:**
  - `503 MFA_NOT_CONFIGURED`: «el segundo factor aún no está disponible»;
  - `503 MFA_EMAIL_UNAVAILABLE`;
  - `409 MFA_EMAIL_REQUIRED`;
  - `429` con el tiempo de espera.
- **Reutiliza** `MfaStep` y los textos en español e inglés de #344. Sin cambios en el backend ni en la base.
- **Pruebas:**
  - estáticas, como en #344;
  - una de interacción con respuestas simuladas para cada estado;
  - prueba de que la pantalla no hace ninguna llamada si el usuario no pulsa «Activar».

Volumen estimado: 1 página, 1 entrada de menú, textos y pruebas, unos 300–400 líneas. Revisión de DUET o GPT antes del
merge.

## 3. Resolución de R-07 (backend; un PR pequeño o dentro de la corrección de B-016)

**Problema** (`mfa.service.ts`, `beginEnrollment`):

- el correo con el código se envía **dentro** de la transacción;
- `email.service.ts` llama a Resend con `fetch` **sin tiempo límite**.

Si Resend tarda, la transacción queda abierta con filas de `user_mfa` bloqueadas. Con `on`, todas las cuentas
privilegiadas se inscriben a la vez.

**Cambio propuesto:**

1. Separar la preparación del envío.
   - `beginEnrollment` guarda dentro de la transacción el secreto pendiente y el hash del código, con
     `email_code_sent_at = NULL`, y devuelve el código al llamador.
   - El llamador hace `COMMIT` y **después** envía el correo.
2. Con el envío correcto, un `UPDATE` corto pone `email_code_sent_at = now()`, la marca que limita a un correo por
   minuto. Si falla, no se marca: la persona puede reintentar enseguida y la respuesta sigue siendo
   `503 MFA_EMAIL_UNAVAILABLE`. El código guardado no sirve a nadie, porque nunca salió y caduca en 10 minutos.
3. **Tiempo límite** de 10 s en todas las llamadas a Resend (`AbortSignal.timeout(10_000)`), como ya hacen
   `photoStorage` y `liveHealthCollector`. Beneficia también a las invitaciones y a la recuperación de contraseña.
4. **Pruebas:**
   - Resend lento (simulado) → la transacción ya está cerrada antes del envío, sin bloqueos en `pg_locks`;
   - fallo de envío → se puede reintentar sin esperar 60 s;
   - envío correcto → se mantiene el límite de 60 s.
   - Se añaden a `verifyMfaLogin`, más un control negativo.

## 4. Validación real de la entrega de correos

Lo comprobado hasta ahora: Resend **aceptó** la recuperación de contraseña del 14-dic a las 15:13:30 UTC. Eso no prueba
que llegara.

| # | Prueba | Quién | Criterio |
|---|---|---|---|
| E1 | «Olvidé mi contraseña» con una cuenta demo cuyo buzón lea Rafa | Rafa o DUET | El correo llega en menos de 2 minutos a la bandeja de entrada, no a spam. El remitente es `EMAIL_SENDER_ADDRESS` y el enlace funciona. Cierra REC-PASO2-1 |
| E2 | Panel de Resend (desde el teléfono) | Rafa | El dominio remitente está verificado (SPF y DKIM) y el envío E1 aparece como **Delivered** |
| E3 | Inscripción voluntaria de la cuenta de plataforma de Rafa con la pantalla del §2 | Rafa | El código de 8 dígitos llega en menos de 2 minutos; llega el correo de aviso de activación; se guardan los 10 códigos |
| E4 | Cierre de sesión y nueva entrada con la app | Rafa | Se pide el código y se entra. Con `off` nadie más se ve afectado |

## 5. Orden propuesto para 3B (cada punto con su autorización)

1. PR de R-07 (backend) con CI y revisión, desplegado sin cambios de variables.
2. PR de la pantalla (frontend) con CI y revisión. Desplegada, muestra `MFA_NOT_CONFIGURED` porque aún no hay clave.
3. E1 y E2: entrega real de correos.
4. Respaldo manual («Antes de activar el segundo factor»). El protocolo del 8-dic lo exige antes de guardar credenciales.
5. Generación y custodia de `MFA_ENCRYPTION_KEY` (PASO-3 §4), que es **el único cambio de variable de 3B**.
6. E3 y E4 con la cuenta de Rafa, con `MFA_ENFORCEMENT` todavía en `off`.
7. Después, la decisión de 3C (`on`).

**Riesgos de la propuesta:**

- Mientras siga en `off`, el segundo factor solo protege a quien lo active.
- Una vez definida la clave, perderla obliga a todos a volver a inscribirse (SQL 3).
- La pantalla no cambia nada para quien no la use.
