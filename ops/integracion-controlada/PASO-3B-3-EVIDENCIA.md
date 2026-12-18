# Paso 3B-3 · Evidencia de las pruebas reales de recuperación de contraseña

> **Estado: CERRADO CON ALCANCE PARCIAL** (16-dic-2026, 10:58 AST, recomendación de GPT aceptada por el propietario).
> No se cambió ninguna contraseña. **REC-PASO2-1 sigue ABIERTO** hasta verificar en producción el restablecimiento
> completo, que es obligatorio **antes de activar las passkeys obligatorias y antes del lanzamiento comercial**.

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

## E1a-tipos · Gmail (cuentas demo) ✅ · Outlook ✅

- **Gmail, cuentas demo:** los correos de recuperación llegan (Rafa, 16-dic, 10:10 AST). Desde el despliegue de 3B-1
  (`058a66ea`) los registros muestran solo dos solicitudes, a las 00:32 y a las 13:46 UTC del 16-dic, ambas con 200.
  Si la recepción en Gmail fue posterior al despliegue, corresponde a la de las 00:32. No se repite.
- **Outlook:** queda cubierto por E1a.
- **Dominio corporativo:** pendiente si existe una cuenta demo con ese tipo de buzón. Si no existe, queda registrado
  como limitación, porque no se crean cuentas nuevas.

## Redirección de la dirección antigua ✅

`https://etnara-care.github.io/ETNARAMVP/` redirige correctamente a ETNARA Care (`app.etnaracare.com`). Lo comprobó
Rafa el 16-dic a las 10:10 AST; GitHub Pages no se puede consultar desde esta sesión.

## Comprobación de código (solo lectura, `main` 768ba19)

La condición 3 de 3B-3 dice que una segunda solicitud invalida el primer enlace. El código lo cumple:
`requestPasswordReset` marca como usados los tokens pendientes de la cuenta antes de crear el nuevo, en la misma
transacción. El `confirm` además invalida los demás tokens y revoca todas las sesiones. La prueba E1d lo verifica
en producción.

## Pruebas con cuentas demo (16-dic, 14:15–14:48 UTC) · registros de Railway, solo lectura

| Hora UTC | Petición | Resultado | Registro de la aplicación | Lectura |
|---|---|---|---|---|
| 14:15:22 | `POST /auth/password-reset/request` | 200, 10 ms | 14:15:30 «Password reset skipped» (`ACCOUNT_NOT_FOUND`), **sin envío** | **E1c(b) ✅** dirección inexistente: la misma respuesta y ningún correo |
| 14:15:38 | `POST /auth/password-reset/request` | 200, 13 ms | 14:15:39 token creado y aceptado por el proveedor | Cuenta demo: envío correcto |
| 14:18:22 y 14:18:35 | dos `request` seguidas | 200 y 200 | dos tokens, ambos aceptados por el proveedor | Base de E1d: la segunda anula la primera |
| 14:21:03, 14:35:01 y 14:47:58 | `POST /auth/password-reset/confirm` | **400** las tres | — | Ningún cambio de contraseña aceptado ✅ |

- **Ninguna respuesta 5xx** desde el despliegue de 3B-1 (23:20 UTC del 15-dic) hasta las 15:00 UTC del 16-dic.
- **Ningún token, enlace ni contraseña** en los registros de la aplicación. Los mensajes de recuperación solo dicen
  «created», «accepted by provider» o «skipped».

## Comprobaciones de registros pendientes: resolución

1. **Recepción en Gmail de las cuentas demo:** corresponde a las solicitudes de las 00:32 UTC (antes de esta
   sesión) y de las 14:15 y 14:18 UTC. Todas tienen «accepted by provider». Resuelto.
2. **Motivo de los tres `400` del `confirm`:** **no se puede saber con los registros actuales.** El servidor responde
   400 tanto a un token inválido, usado, anulado o caducado como a una contraseña que no cumple el formato, y solo el
   cuerpo de la respuesta lo distingue, que no se registra. Con estos registros **no se pueden dar por verificados**
   E1d (el primer enlace rechazado), E1c(a) (enlace alterado) ni la caducidad. Queda registrado como **hallazgo
   O-3B3-1**: añadir al `confirm` un registro con el código de motivo, sin token. Se resolverá en un PR propio antes de
   la prueba completa.
3. **Nivel de registro:** «Password reset skipped» se escribe como `error`, aunque es un caso normal (dirección
   inexistente). **Observación O-3B3-2:** bajarlo a `info` en el mismo PR que O-3B3-1.
4. **Dato de cuenta en los registros de arranque:** el arranque del despliegue escribe la dirección de correo de la
   cuenta de plataforma. Es anterior a 3B y no viene de la recuperación de contraseña. **Observación O-3B3-3:** quitarla
   del mensaje de `bootstrap:staging`.

**Seguimiento de O-3B3-1:**

- PR #360 en borrador (commits ac4f90b y 031f6ed). Dictamen de GPT: conforme con observaciones, ya atendidas.
- Los motivos `TOKEN_ALREADY_USED` y `TOKEN_SUPERSEDED` **se deducen de las fechas**: no se guarda un motivo
  explícito.
- REC-PASO2-1 sigue abierto.

## Panel de Resend (E2) · NO VERIFICADO

No se revisó el panel de Resend: ni el dominio (SPF/DKIM «Verified») ni el estado «Delivered» de los envíos. La
entrega se apoya en la recepción comprobada por el propietario en Outlook y en Gmail, y en «accepted by provider». Queda
como requisito de la prueba completa.

## Cierre parcial

| Prueba | Estado |
|---|---|
| E1a, recepción y dominio del enlace (Outlook) | ✅ |
| E1a-tipos, Gmail de cuentas demo | ✅ |
| E1a-tipos, dominio corporativo | No probado: no hay cuenta demo de ese tipo |
| Redirección de GitHub Pages | ✅ |
| E1c(b), dirección inexistente | ✅ |
| E1b, restablecimiento completo (contraseña nueva, la anterior da 401, el enlace no se reutiliza, sesiones cerradas) | **Pendiente**, por decisión: no se cambia ninguna contraseña |
| E1c(a), E1d, E1e (caducidad) | **Sin verificar**: los registros no distinguen el motivo del 400 (O-3B3-1) |
| E2, panel de Resend | **No verificado** |

**Obligatorio antes de activar las passkeys obligatorias y antes del lanzamiento comercial:** una prueba positiva
completa con una cuenta demo:

- E1b;
- E1c(a), E1d y E1e con O-3B3-1 ya desplegado;
- E2.

Después se cierra REC-PASO2-1. B-004 sigue abierto hasta 3C.
