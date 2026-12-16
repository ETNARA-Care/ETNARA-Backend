# Paso 3B-3 · Evidencia de las pruebas reales de recuperación de contraseña

Sin datos personales: ni direcciones, ni tokens, ni contraseñas.

## E1a · Recepción y dominio del enlace (16-dic-2026) ✅

| Dato | Resultado | Fuente |
|---|---|---|
| Solicitud | `POST /auth/password-reset/request` → **200**, 14 ms, 13:46:02 UTC (9:46 AST) | Railway, registros HTTP |
| Envío | «Password reset token created» y «Password reset email accepted by provider», 13:46:03 UTC | Railway, registros de despliegue `058a66ea` |
| Recepción | Llegó a un buzón **Outlook** a las 9:46 AST: **menos de 1 minuto** | Rafa |
| Remitente | `no-reply@etnaracare.com` | Rafa |
| Enlace | Abre correctamente **`app.etnaracare.com`**. Con eso queda verificado `ACTIVATION_BASE_URL` sin leer variables de Railway | Rafa |
| Contraseña | **No se cambió.** No hay ningún `confirm` en los registros. El enlace caduca a los 30 min (14:16 UTC, 10:16 AST), es de un solo uso y lo invalida cualquier solicitud nueva | Railway, código vigente |

**Observaciones:**

- La prueba se hizo con la cuenta propia del propietario, por decisión suya. Solo se pidió el correo; la cuenta
  no cambió.
- Desde aquí todas las pruebas se hacen **exclusivamente con cuentas demo** (instrucción del 16-dic, 10:07 AST).
- **Pendiente de E1a:** confirmar si el correo cayó en la **bandeja de entrada** o en correo no deseado.

## Comprobación de código (solo lectura, `main` 768ba19)

La condición 3 de 3B-3 dice que una segunda solicitud invalida el primer enlace. El código lo cumple:
`requestPasswordReset` marca como usados los tokens pendientes de la cuenta antes de crear el nuevo, en la misma
transacción. El `confirm` además invalida los demás tokens y revoca todas las sesiones. La prueba E1d lo verifica
en producción.

## Pendiente, solo con cuentas demo

| # | Prueba | Necesita |
|---|---|---|
| E1a-tipos | Recepción en Gmail y en un dominio corporativo | Una cuenta demo con buzón de cada tipo que Rafa lea |
| E1b | Proceso completo: contraseña nueva entra, la anterior da 401, el enlace no se reutiliza, la sesión en el segundo dispositivo se cierra | Una cuenta demo con buzón de Rafa, en dos dispositivos o navegadores |
| E1c | Enlace con un carácter cambiado (rechazado, sin 500); dirección `.invalid` (misma respuesta 200, sin envío) | Nada más |
| E1d | Dos solicitudes seguidas: el primer enlace se rechaza y el segundo funciona | La misma cuenta demo |
| E1e | Caducidad controlada: un enlace pedido y usado pasados 30 min se rechaza | La misma cuenta demo y esperar 31 min |
| E2 | Resend: dominio Verified (SPF y DKIM) y envíos Delivered | Captura del panel |

Primero hay que identificar las cuentas demo: la consulta combinada de `PASO-3B-3-PREPARACION.md`, sin cuentas nuevas.
