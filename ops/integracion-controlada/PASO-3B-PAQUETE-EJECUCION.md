# Paso 3B · Paquete de ejecución (14-dic-2026)

**Estado: paquete preparado. Nada implementado ni autorizado.** Rafa autorizó preparar el paquete el 14-dic a las
19:46 AST, no implementarlo ni desplegarlo.

Base: `PASO-3B-PROPUESTA.md`. Aquí se concreta en piezas, orden, pruebas, autorizaciones y reversiones, y se añade D-10.
Se mantiene la separación: **3B prepara y permite la inscripción voluntaria con `MFA_ENFORCEMENT=off`. Nadie queda
obligado hasta 3C.**

## 0. Resumen

| # | Pieza | Repositorio | Migración | Variables | Riesgo |
|---|---|---|---|---|---|
| 3B-0 | D-10: política de retención y liberar espacios | Railway (respaldos) | — | — | Bajo, pero **irreversible** (borrar respaldos) |
| 3B-1 | R-07: correo después del commit y tiempo límite en Resend | ETNARA-Backend | Ninguna | Ninguna | Bajo |
| 3B-2 | Pantalla «Mi cuenta → Verificación en dos pasos» | ETNARAMVP | — | Ninguna | Bajo |
| 3B-3 | Entrega real de correos (E1 y E2) | — | — | — | Ninguno (lecturas y un correo de recuperación) |
| 3B-4 | Respaldo «Antes de activar el segundo factor» | Railway | — | — | Coste incremental |
| 3B-5 | `MFA_ENCRYPTION_KEY` generada y custodiada | Railway | — | **1 variable nueva** | Medio: pérdida = reinscripción |
| 3B-6 | Inscripción voluntaria de Rafa (E3 y E4) con `off` | — | — | — | Bajo, con salida (§6) |

Cada fila necesita su propia autorización. 3B-1 y 3B-2 pasan revisión DUET o GPT antes del merge, como hasta ahora.

## 1. 3B-0 · D-10: política de retención de respaldos

**Hechos** (14-dic):

- límite del plan: **10 respaldos por volumen**, y hay **12** manuales;
- PITR activo; según Railway, la ventana se estabiliza en unas 4 semanas de escritura;
- volumen de 5 GB con 1,1 GB usados;
- el respaldo «Pre-Security-Patch Backup» caduca solo el 12-ene.

**Política propuesta:**

| Clase | Cuántos | Regla |
|---|---|---|
| Antes de cada migración o activación | Los **3 más recientes** | Nombre `Antes de NNN (#PR)`. El 4.º más antiguo se borra cuando la migración siguiente lleva **7 días** verificada en producción |
| Mensual | **3** (los 3 últimos meses) | El día 1 de cada mes, nombre `Mensual AAAA-MM`. Se borra el de hace 4 meses |
| Prueba histórica | **1** | El último estado previo a la integración: «Manual» del **28-oct** (`c4557feb`). Se conserva mientras siga pendiente la investigación histórica #341 o mientras lo diga el asesor legal |
| Margen operativo | **≥ 2 libres** | Siempre hay hueco para un respaldo de emergencia y otro previo a una migración |

Total: 3 + 3 + 1 + 2 libres = 9 ocupados como máximo.

**Para aplicarla hoy hay que liberar espacio. Requiere la autorización expresa de Rafa respaldo por respaldo; no está
autorizado.**

- **Se conservarían 4:** 13-dic «Antes de 211 (#347)», 13-dic «Pre-Security-Patch» (caduca solo), 9-dic «Antes de 196 y
  197» y 28-oct «Manual» (prueba histórica).
- **Se borrarían 8:** los «Manual» del 23, 24 y 25-oct (×5) y del 27-oct. Son estados anteriores a la integración que ya
  cubre el del 28-oct.
- Resultado: **4 de 10**, y 6 huecos para 3B-4, los pasos 4 y 5 y la copia mensual.
- **Alternativa sin borrar nada:** seguir con la excepción (b) en las migraciones de riesgo bajo. **No vale** para 3B-4
  (credenciales) ni para los pasos 4 y 5 (datos), según el protocolo del 8-dic.
- **Pendiente desde el 8-dic:** una copia cifrada fuera de Railway, que es infraestructura nueva y no está autorizada.

## 2. 3B-1 · R-07 (backend)

**Archivos:**

- `src/modules/auth/mfa.service.ts`: `beginEnrollment`, `startEnrollmentForSelf`, `startEnrollmentFromChallenge` y el
  reenvío;
- `src/modules/email/email.service.ts`: las cuatro llamadas a `fetch("https://api.resend.com/emails")`.

**Cambio:**

1. `beginEnrollment(trx, …)` guarda el secreto pendiente y el hash del código con `email_code_sent_at = NULL`, y
   **devuelve el código** junto con el correo de destino. No envía nada.
2. El llamador, **fuera** de la transacción, envía el correo con `sendMfaMail`.
   - Si se envía bien: un `UPDATE user_mfa SET email_code_sent_at = now()` corto.
   - Si falla: `MfaEmailUnavailableError` (`503`) sin marcar el envío, así que se puede reintentar enseguida.
3. Se mantiene el límite de un código por minuto, pero cuenta desde el envío correcto.
4. `signal: AbortSignal.timeout(10_000)` en las cuatro llamadas a Resend. Un tiempo agotado cuenta como fallo de envío
   (`SEND_FAILED`), sin datos en el registro.
5. `GET /me/mfa` añade `available: boolean`: hay clave **y** hay transporte de correo.
   - Hoy esa ruta responde `200` aunque no haya clave; el `503 MFA_NOT_CONFIGURED` solo aparece al pulsar «Activar».
   - Con el campo, la pantalla de 3B-2 sabe de antemano si debe ofrecer la activación.
   - Es un campo nuevo; los clientes existentes no lo usan.

**Pruebas nuevas en `verifyMfaLogin`:**

| ID | Caso | Esperado |
|---|---|---|
| M23 | Transporte que tarda 3 s | Durante el envío, la transacción del alta **ya está cerrada**: ninguna fila de `user_mfa` bloqueada en `pg_locks` desde otra conexión |
| M24 | El transporte falla | `503`, `email_code_sent_at` NULL; un segundo intento inmediato envía y responde `200` |
| M25 | Envío correcto | `email_code_sent_at` fijado; un reenvío antes de 60 s no manda otro correo |
| M26 | Resend simulado que no responde | Se corta a los 10 s y responde `503`; no queda ninguna conexión colgada |
| M27 | `GET /me/mfa` sin clave, y con clave y transporte | `available: false` y luego `true`; el resto de la respuesta, sin cambios |

**Control negativo:** devolver el envío dentro de la transacción hace fallar M23.

**CI:** la completa en GitHub.

**Reversión:** Revert del PR. No hay migraciones ni variables.

**Volumen estimado:** unas 130 líneas de código y 170 de pruebas.

## 3. 3B-2 · Pantalla de inscripción voluntaria (frontend)

**Archivos:**

- nueva `frontend-v23/src/pages/account/TwoStepVerificationPage.tsx`;
- una ruta y una entrada en el menú de la cuenta;
- textos en `es` y `en`;
- reutiliza `features/auth/MfaStep.tsx` (QR, código y códigos de recuperación) y las funciones de `api/auth.ts`.

**Comportamiento** (sin cambios en el backend):

| Estado (`GET /me/mfa`) | Pantalla |
|---|---|
| `available: false` (o `503 MFA_NOT_CONFIGURED` al activar) | «La verificación en dos pasos todavía no está disponible.» Sin botón «Activar» |
| Inactivo | «Activar» → contraseña → QR y clave → código del correo + código de la app → 10 códigos de recuperación, que se muestran **una vez**, con «Copiar» y «He guardado mis códigos» |
| Activo | Fecha y códigos que quedan. «Generar códigos nuevos» y «Desactivar», ambos con un código de la app. Con `on` y un rol obligado, el backend rechaza la desactivación (`403 MFA_REQUIRED_FOR_ROLE`) y la pantalla lo explica |
| `429` o bloqueo | El tiempo de espera, sin reintentos automáticos |

**Pruebas:**

- estáticas, como en `mfa-login-b004`;
- de interacción con respuestas simuladas para cada estado;
- **sin llamadas** a `/me/mfa/*` hasta que el usuario pulsa «Activar», salvo el `GET` del estado al abrir la página;
- nunca se guardan los códigos de recuperación en `localStorage`.

**CI:** `validate-frontend`.

**Reversión:** Revert del PR (Pages vuelve a publicar).

**Volumen estimado:** unas 300–400 líneas.

## 4. 3B-3 · Entrega real de correos

| # | Acción | Dónde | Criterio |
|---|---|---|---|
| E1 | «Olvidé mi contraseña» en una cuenta demo cuyo buzón lea Rafa | app.etnaracare.com | Llega a la bandeja de entrada (no a spam) en menos de 2 minutos; remitente correcto; el enlace permite cambiar la contraseña. **Cierra REC-PASO2-1** |
| E2 | Panel de Resend → Domains y Emails | resend.com (teléfono) | Dominio remitente **Verified** (SPF y DKIM); el envío de E1 aparece como **Delivered** |

Sin código, variables ni costes. Las escrituras son las de la recuperación: un token y un cambio de contraseña de una
cuenta demo.

## 5. 3B-4 y 3B-5 · Respaldo y clave

- **3B-4:** respaldo «Antes de activar el segundo factor», con coste incremental. Necesita espacio (3B-0 o una
  excepción) y la aprobación de Rafa.
- **3B-5:** `MFA_ENCRYPTION_KEY`, según PASO-3-PAQUETE §4:
  - se genera en el teléfono con una página local, como las claves VAPID;
  - dos copias: la variable de Railway y el gestor de contraseñas;
  - se anota quién y cuándo, nunca el valor;
  - al definirla, Railway despliega de nuevo.
  - **Comprobación:** `GET /me/mfa` devuelve `available: true`, gracias al campo de 3B-1.
  - **Reversión:** quitar la variable. Solo es posible mientras nadie se haya inscrito; después, perderla obliga a
    reinscribir a todos.

## 6. 3B-6 · Inscripción voluntaria de Rafa (E3 y E4), con `off`

1. Rafa entra con su cuenta de plataforma → Mi cuenta → Verificación en dos pasos → Activar.
2. **E3:**
   - el código de 8 dígitos llega en menos de 2 minutos;
   - la app de autenticación da el primer código;
   - se muestran los 10 códigos de recuperación y se guardan en el gestor;
   - llega el correo de aviso de activación.
3. **E4:**
   - cierre de sesión;
   - nueva entrada con la contraseña y el código de la app;
   - una entrada con un código de recuperación (queda uno menos);
   - generar códigos nuevos.
4. **Consulta de solo lectura**, como la 9.4: `user_mfa` = 1 (activo) y `mfa_challenges` sin filas vigentes.
5. **Salida:** desactivar desde la pantalla con un código de la app; con `off` está permitido. Si no puede entrar, el
   SQL 2 de la guía desde la pestaña Data de Railway, con la identidad confirmada.

Al terminar, ETNARA queda en: segundo factor disponible y voluntario, una sola cuenta inscrita y nadie obligado. **La
puerta a 3C queda abierta, sin cruzarla.**

## 7. Autorizaciones que Rafa tendría que dar (en orden)

1. 3B-0: aprobar la política y **qué respaldos borrar** (lista exacta), o mantener la excepción.
2. 3B-1: implementar R-07 → revisión → D-11.
3. 3B-2: implementar la pantalla → revisión → D-11.
4. 3B-3: E1 y E2.
5. 3B-4: respaldo, con su coste.
6. 3B-5: crear la variable `MFA_ENCRYPTION_KEY`.
7. 3B-6: inscripción voluntaria de su cuenta.

Después, por separado, 3C: `MFA_ENFORCEMENT=on`, con aviso a las 9 cuentas de K4 y la repetición de K4b.
