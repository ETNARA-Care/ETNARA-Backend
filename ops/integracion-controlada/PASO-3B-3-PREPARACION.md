# Paso 3B-3 · Preparación (solo lectura, 15-dic-2026)

**Aprobado por Rafa** (20:35 AST), con estas condiciones:

1. Solo cuentas demo con buzón propio; nunca la cuenta administrativa real.
2. Identificar antes las cuentas existentes; no crear ninguna.
3. Una segunda solicitud invalida el enlace anterior.
4. Las sesiones revocadas pierden acceso efectivo.
5. Prueba controlada de la caducidad del enlace.
6. Los registros no muestran contraseñas ni tokens.
7. MFA desactivado.
8. Sin cambios de código, variables, infraestructura ni migraciones.
9. Sin gastos.

## 1. Comprobaciones de solo lectura ya hechas

**Código vigente** (`768ba19`, backend; ETNARAMVP `main`, frontend):

| Comprobación | Resultado |
|---|---|
| Caducidad del enlace | `PASSWORD_RESET_TTL_MINUTES = 30` |
| Segunda solicitud | Antes de crear un token nuevo, marca como usados **todos** los pendientes de la cuenta. El enlace anterior deja de valer (condición 3) |
| Confirmación | Se reclama el token con `used_at IS NULL AND expires_at > now()`: un solo uso y caducidad. Cambia la contraseña, **revoca todas las sesiones** e invalida los demás tokens, todo en una transacción |
| Sesión revocada | El middleware rechaza las sesiones con `revoked_at` (`SESSION_REVOKED`): pierden acceso efectivo (condición 4, se comprueba en producción) |
| Dirección inexistente o inactiva | Misma respuesta 200. Solo registra un motivo genérico (`ACCOUNT_NOT_FOUND`) y no envía nada |
| Registros | El servicio no registra el correo, el id, el token ni la contraseña. Mensajes: «token created», «accepted by provider» y el código de error del proveedor |
| Frontend | El token se lee una vez y se **borra de la barra de direcciones y del historial** (`history.replaceState`). Solo admite 64 caracteres hexadecimales |
| Enlace del correo | `${ACTIVATION_BASE_URL}/reset-password?token=…` |

**Registros de producción** (Railway, del 15-dic 00:00 UTC al 16-dic 00:36 UTC):

- **0** líneas con `token=`, `reset-password`, `password_hash`, `newPassword` o `Bearer `;
- **0** peticiones HTTP con `token` en la ruta.

Se repite al terminar las pruebas (condición 6).

**Resend** (documentación):

- **Seguimiento de clics:** viene desactivado por defecto. Si estuviera activo, el enlace con el token pasaría por un
  dominio de seguimiento; **se confirma en E2**.
- **Contenido guardado:** Resend conserva los datos de los correos 30 días, y su panel muestra la vista previa y el
  HTML de cada envío, que incluyen el enlace con el token. El riesgo es bajo: el token vale 30 minutos y un solo uso.
- **Enlace público:** **no se usa** la opción de compartir un enlace público de un correo.

## 2. Identificación de cuentas (necesita a Rafa: dos consultas de solo lectura)

**Q1. Cuántas cuentas hay de cada tipo de buzón** (solo conteos):

```sql
SELECT CASE WHEN split_part(lower(email),'@',2) IN ('gmail.com','googlemail.com') THEN 'gmail' WHEN split_part(lower(email),'@',2) IN ('outlook.com','hotmail.com','live.com','msn.com') THEN 'outlook' WHEN split_part(lower(email),'@',2) LIKE '%etnaracare.com' THEN 'etnaracare' WHEN split_part(lower(email),'@',2) ~ '(\.invalid|\.test|example\.(com|org|net))$' THEN 'ficticio' ELSE 'otro_dominio' END AS tipo, count(*) FILTER (WHERE status = 'active') AS activas, count(*) AS total FROM users WHERE email IS NOT NULL GROUP BY 1 ORDER BY 1;
```

**Q2. Comprobar una candidata.** Rafa escribe en `CORREO_AQUI` una dirección cuyo buzón controle. La consulta
devuelve estado, roles y sesiones abiertas, nunca la dirección. Se ejecuta una vez por candidata.

```sql
SELECT u.status, (SELECT string_agg(DISTINCT r.code, ',') FROM organization_memberships m JOIN user_roles ur ON ur.organization_membership_id = m.id JOIN roles r ON r.id = ur.role_id WHERE m.user_id = u.id) AS roles, (SELECT count(*) FROM sessions s WHERE s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > now()) AS sesiones_abiertas FROM users u WHERE lower(u.email) = lower('CORREO_AQUI');
```

**Requisitos de la cuenta para E1b:**

- `active`;
- **no** es la cuenta administrativa de Rafa ni la de plataforma;
- es preferible un rol no privilegiado (cuidador o familiar) o una cuenta demo de agencia;
- su buzón lo lee Rafa.

Para **E1a-tipos** basta una cuenta activa de cada tipo de buzón. En esas solo se pide el correo; no se cambia la
contraseña.

## 3. Guion de pruebas (cuenta demo D y dispositivos A y B)

| # | Paso de Rafa | Esperado | Qué compruebo yo en Railway |
|---|---|---|---|
| 0 | Iniciar sesión con D en el dispositivo **B** y dejarla abierta | Sesión activa | `POST /auth/login` 200 |
| 1 | En **A**, «¿Olvidaste tu contraseña?» con D → **correo n.º 1**. No usarlo todavía | Bandeja de entrada (no spam) en menos de 2 min; remitente correcto; enlace a `app.etnaracare.com/reset-password` (**E1a**) | `request` 200 y «accepted by provider» |
| 2 | Volver a pedirlo → **correo n.º 2** | Llega igual | `request` 200 |
| 3 | Abrir el enlace del **correo n.º 1** y fijar una contraseña | **Rechazado**: «enlace inválido o vencido» (**condición 3**) | `confirm` con respuesta 4xx, nunca 5xx |
| 4 | Abrir el enlace del **correo n.º 2** con **un carácter cambiado por otra letra o cifra hexadecimal** (por ejemplo `a`→`b`) y fijar una contraseña | Rechazado (**E1c-a**) | `confirm` 4xx |
| 5 | Abrir el enlace del **correo n.º 2** intacto y fijar una **contraseña nueva** (guardada en el gestor de contraseñas) | «Contraseña actualizada» (**E1b-1**) | `confirm` 200 |
| 6 | Volver a abrir el mismo enlace del correo n.º 2 | Rechazado (**E1b-4**, un solo uso) | `confirm` 4xx |
| 7 | Iniciar sesión con la contraseña **anterior** y después con la **nueva** | La anterior da error; la nueva entra (**E1b-2 y E1b-3**) | `login` 401 y luego 200 |
| 8 | En **B**, recargar o tocar cualquier sección | Pide iniciar sesión (**condición 4**) | Petición de B con 401 (`SESSION_REVOKED`) |
| 9 | «¿Olvidaste tu contraseña?» con D → **correo n.º 3**. **Esperar al menos 31 minutos** y usarlo | Rechazado por caducidad (**condición 5**) | `confirm` 4xx después de 30 min |
| 10 | «¿Olvidaste tu contraseña?» con una dirección **inexistente** (`prueba-3b3@ejemplo.invalid`) | Misma pantalla de confirmación (**E1c-b**) | `request` 200, `ACCOUNT_NOT_FOUND`, **sin** «accepted by provider» |
| 11 | E1a-tipos: pedir el correo en una cuenta de cada tipo de buzón disponible, **sin completarlo** | Bandeja de entrada en menos de 2 min | `request` 200 y «accepted by provider» |
| 12 | **E2**, panel de Resend: (a) Domains, que el dominio remitente esté **Verified** con SPF y DKIM y el **seguimiento de clics desactivado**; (b) Emails, que los envíos estén **Delivered** | Todo correcto | Rafa me lo dice o me envía una captura sin direcciones |

- **Al final** busco en los registros cualquier token, contraseña o `Bearer` (condición 6) y lo documento.
- **Duración:** unos 15 minutos, más los 31 de espera del paso 9, que se pueden aprovechar para los pasos 10–12.

## 4. Detención

Me detengo si ocurre cualquiera de estas cosas:

- una respuesta 5xx;
- un correo en spam o que tarda más de 5 minutos;
- la contraseña anterior sigue entrando;
- el enlace sirve dos veces;
- el correo n.º 1 sigue valiendo tras pedir el n.º 2;
- la sesión de B sigue activa;
- el enlace del correo n.º 3 vale después de 30 minutos;
- aparece un token o una contraseña en los registros.

En cualquiera de esos casos no se cambia nada: se abre un hallazgo. **REC-PASO2-1** solo se cierra si se cumplen
todos los criterios. **B-004** sigue abierto hasta 3C, y se para antes de 3B-5.
