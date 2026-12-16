# Paso 3B-3 · Plan de ejecución: entrega real de correos y proceso completo de recuperación

**Estado:** propuesto, pendiente de aprobación. **Sin cambios en producción hasta entonces.**

- **Requisitos:** 3B-1 desplegado y verificado ✅ (`058a66ea`, `768ba19`).
- **Objetivo:** cerrar REC-PASO2-1 (E1a, E1b y E2).
- **Riesgo:** bajo. Escribe tokens de recuperación, un cambio de contraseña y sesiones de prueba.
- **Coste:** 0. Sin variables, migraciones ni MFA.

## 1. Lo que ya se sabe (15-dic, 00:32 UTC)

- El restablecimiento de contraseña con el código nuevo funciona hasta el proveedor: `200` y «email accepted by
  provider».
- Rafa recibió el correo.
- **Sirve como base de E1a**, pero faltan tres datos: si llegó a la **bandeja de entrada o a spam**, el **tiempo** que
  tardó y que el enlace apunte a `app.etnaracare.com`.

## 2. Lo que dice el código vigente (`768ba19`, solo lectura)

`/auth/password-reset/confirm`:

- marca el token como usado, solo si no estaba usado y no ha caducado;
- **revoca todas las sesiones** de la cuenta (`sessions.revoked_at`);
- **invalida los demás tokens pendientes** de esa cuenta.

E1b lo comprueba en producción.

## 3. Pruebas

| # | Prueba | Quién | Criterio | Evidencia (sin datos personales) |
|---|---|---|---|---|
| **E1a** | Recepción: «¿Olvidaste tu contraseña?» con la cuenta de prueba (§4) | Rafa, desde el teléfono | Bandeja de entrada (no spam) en **menos de 2 min**; remitente correcto; asunto en español; enlace a `app.etnaracare.com/reset-password` | Rafa anota bandeja, minutos y dominio del enlace. Yo confirmo en Railway `POST /auth/password-reset/request` 200 y «accepted by provider» |
| **E1a-tipos** | La misma recepción en cada **tipo de buzón** de las 9 cuentas obligadas (Gmail, Outlook o Microsoft, dominio corporativo), con **una cuenta de prueba de cada tipo**, no las cuentas reales | Rafa | Bandeja de entrada en menos de 2 min en cada tipo | Tipo, bandeja y tiempo; sin direcciones |
| **E1b** | Proceso completo. Antes, abrir la cuenta en **dos dispositivos o navegadores** (A y B). En A, seguir el enlace y fijar una contraseña nueva | Rafa | (1) el cambio se acepta; (2) **la contraseña nueva entra**; (3) **la anterior responde `401`**; (4) **el mismo enlace, reutilizado, se rechaza**; (5) la sesión abierta en **B queda cerrada** (la siguiente acción responde `401` o lleva a iniciar sesión) | En Railway: `confirm` 200, el `login` con la anterior 401, la reutilización rechazada y B con 401. Rafa: lo que ve en pantalla |
| **E1c** | Casos negativos: (a) el enlace con **un carácter cambiado**; (b) «¿Olvidaste tu contraseña?» con una dirección **inexistente** (`*.invalid`) | Rafa | (a) se rechaza, sin 500; (b) la **misma** respuesta `200`, sin revelar nada, y **sin** «accepted by provider» en los registros | Railway: los códigos de estado y la ausencia de envío |
| **E2** | Panel de Resend → **Domains** y **Emails** | Rafa (lo veo yo si me comparte una captura) | Dominio remitente **Verified** (SPF y DKIM); los envíos de E1a y E1a-tipos aparecen como **Delivered** | Estado del dominio y de los envíos, sin direcciones |

**No se prueba** (limitaciones registradas):

- la caducidad del enlace, porque habría que esperar a que caduque;
- los límites de 5/10/20 por ventana, que están cubiertos en la CI;
- las invitaciones, porque no se crean invitaciones reales.

## 4. Decisión necesaria: cuenta para E1a y E1b

| Opción | Ventaja | Coste o riesgo |
|---|---|---|
| **A · La cuenta propia de Rafa** (la que usó hoy) | Sin cuentas nuevas; buzón real | E1b **cambia su contraseña real** y **cierra todas sus sesiones**. La contraseña nueva va solo a su gestor de contraseñas |
| **B · Una cuenta demo existente** con un buzón que Rafa lea | No toca la cuenta propia | Hace falta que exista una cuenta demo con un buzón real suyo. Si no existe, crear una sería un cambio adicional que requiere autorización |

Para **E1a-tipos**, Rafa necesita buzones propios de cada tipo, por ejemplo uno de Gmail, uno de Outlook y uno de
dominio corporativo, asociados a cuentas de prueba. Si solo tiene un tipo, se prueba ese y los demás quedan
registrados como pendientes.

## 5. Orden y duración

1. **Comprobación previa** (solo lectura): despliegue `058a66ea` en SUCCESS, MFA sin variables, el parche `056b9dd2`
   igual.
2. **E1a**, y después **E1a-tipos**, unos 5 minutos.
3. **E1c(b)**, la dirección inexistente.
4. **E1b**, el proceso completo con los dispositivos A y B. Después, **E1c(a)** con un enlace nuevo manipulado.
5. **E2**, el panel de Resend.
6. Yo compruebo en Railway cada paso y documento la evidencia. Si todo se cumple, **REC-PASO2-1** queda en condiciones
   de cerrarse, con tu confirmación.

Duración total: unos 20 minutos de Rafa en el teléfono.

## 6. Detención

Me detengo y no sigo si ocurre cualquiera de estas cosas:

- una respuesta 5xx;
- el correo llega a spam o no llega en 5 minutos;
- la contraseña anterior sigue entrando;
- el enlace se puede usar dos veces;
- la sesión B sigue activa.

En cualquiera de esos casos no se activa nada y se abre un hallazgo.
