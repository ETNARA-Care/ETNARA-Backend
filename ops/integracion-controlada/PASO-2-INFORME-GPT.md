# Paso 2 · Backend #344 (Cloudflare fase 0): informe consolidado para la revisión de GPT (14-dic-2026)

## 1. Autorización y condiciones previas

- **D-11 de Rafa** (14-dic, 07:11 y 07:32 AST): solo para ETNARA-Backend #344, commit `869403b`. Rafa aceptó
  expresamente el protocolo de respaldo de riesgo bajo sin crear un respaldo nuevo, porque Railway cobra los respaldos por
  su tamaño incremental y la condición excluía gastos.

| Condición | Resultado |
|---|---|
| Commit aprobado sin cambios | `869403b`. Aprobación de `rafaelvegafigueroa-eng` en GitHub sobre ese mismo commit (13:52:03 UTC) |
| CI oficial en verde | `validate-backend`, `tenant-isolation` y `migration-prefix-gate`, en verde sobre `869403b`, que ya incluía `main` 000af9c |
| `main` sin cambios | `000af9c`, el código desplegado (573ce4c4) |
| Respaldo (riesgo bajo, sin gasto) | PITR activo (verificado el 14-dic a las 11:11 UTC); respaldo «Antes de 211 (#347)» del 13-dic, verificado y conservado; despliegue anterior disponible para volver atrás |
| Variables sin cambios | Sí: ninguna se añadió ni se modificó |
| MFA y verificación de origen apagados | Sí: `ORIGIN_VERIFY_MODE` no existe, así que vale `off`; `MFA_*` no existen; `HEALTH_DB_TOKEN` no existe |
| Protección de ramas | Respetada, sin bypass |

## 2. Merge y despliegue

- **Merge:** `6def808` (método merge, fijado a `869403b`), a las 13:52:40 UTC. Solo #344.
- **Railway:** despliegue `b93a12a0`, creado a las 13:52:41 UTC y en marcha a las 13:53:32 UTC.
  - `bootstrap:staging` correcto: no había migraciones pendientes.
  - Rotación de la contraseña de `app_runtime` y separación de la cuenta de plataforma, como siempre.
- **Arranque:**
  - `DB_RUNTIME_ROLE app_runtime superuser=false bypassrls=false`;
  - `DB_RUNTIME_READINESS ready=true`, sin privilegios ni funciones que falten;
  - `PHOTO_STORAGE_SELF_CHECK PASS`;
  - **ningún** aviso `ALLOWED_ORIGIN entries ignored`, lo que confirma que los dos orígenes actuales son válidos;
  - ningún error de `env`.
- **Despliegue anterior:** `573ce4c4` (#347), retirado pero disponible para volver atrás.

## 3. Observación de 30 minutos (13:53–14:24 UTC)

- **0 peticiones HTTP**, 0 errores 5xx, 0 `429` y 0 `401`. Ningún registro de error ni aviso después del arranque.
- **Limitación:** no hubo tráfico. ETNARA Care no tiene usuarios reales y la validación de DUET no había empezado dentro
  de la ventana. La observación confirma un arranque y un funcionamiento estables, pero **no** el comportamiento nuevo
  con peticiones reales (CORS, límites, IP del cliente).

## 4. Validación funcional independiente (DUET)

- **Estado:** pendiente; se pidió a Rafa que la lance en la sesión de DUET a las 13:53 UTC.
- **Instrucciones:** `PASO-2-PREPARACION.md` §6, solo con cuentas demo:
  - entrar desde `app.etnaracare.com` (CORS);
  - cerrar sesión y volver a entrar;
  - 6 contraseñas erróneas seguidas, que deben dar `429`;
  - la misma cuenta desde otro dispositivo o red;
  - recuperación de contraseña;
  - horas UTC y escrituras automáticas.
- Sus resultados se añadirán aquí antes de cerrar el paso.

## 5. Escrituras automáticas

- **Del despliegue:** la de siempre, la rotación de la contraseña de `app_runtime` en `bootstrap:staging`. No se
  aplicaron migraciones ni hubo cambios de datos.
- **De la observación:** ninguna, porque no hubo peticiones.
- **De la prueba de DUET** (ver §10). **Corrección** (observación 5 de GPT): en la versión anterior figuraban
  «registros de auditoría de inicio de sesión». Es incorrecto: el inicio de sesión no escribe en `audit_log`. Las
  escrituras reales, según `auth.service.ts` en `main`, son:
  - una fila en `sessions` por cada inicio de sesión (`INSERT`, con IP y datos del dispositivo);
  - el cierre de sesión marca `revoked_at`, y elegir organización actualiza la sesión (`UPDATE sessions`);
  - la recuperación crea una fila en `password_reset_tokens` y envía un correo por Resend;
  - los contadores de los límites viven en memoria, no en la base.

## 6. Incidencias

Ninguna.

## 7. Riesgos residuales

| Riesgo | Situación |
|---|---|
| **B-003 / O-A2:** el limitador se puede vaciar llenando el almacén | Abierto. #344 lo encarece pero no lo cierra; está en la oleada 1 de DUET |
| Limitador en memoria | Con más de una instancia no se comparte. Hoy hay 1 réplica |
| Bloqueo del tope global de una cuenta (10) desde un dispositivo nuevo | Abierto y documentado en el PR; el dispositivo habitual sigue entrando |
| CF-H17 y CF-H18 inactivos | Esperado: `/health/db` sigue público y la verificación de origen está apagada hasta activar Cloudflare |
| `ALLOWED_ORIGIN` con `etnara-care.github.io` | Decisión pendiente (INT-ORIGEN-1); no hace daño |
| Comportamiento nuevo sin tráfico real | Lo cubre la prueba de DUET (§4) |

Todo está en `REGISTRO-REMEDIACION-PENDIENTES.md` y en el plan de remediación de DUET.

## 8. Reversión (no hizo falta)

- Botón **Revert** en GitHub, CI, aprobación y merge.
- En un apuro: Railway → **Rollback** a `573ce4c4` y después el Revert.
- La base no interviene.

## 10. Cierre del paso 2 (Rafa, 14-dic 11:26 AST; GPT: conforme con observaciones)

### 10.1 Prueba de DUET en los registros de producción (14-dic, 15:09–15:26 UTC)

Resumen de los registros HTTP y de la aplicación, sin identificadores, secretos ni datos personales:

| Hora (UTC) | Petición | Resultado | Lectura |
|---|---|---|---|
| 15:09–15:10 | Portal de administración (organización de demostración): preflight `OPTIONS` y lecturas | `204` en los `OPTIONS`; `200`/`304` en las lecturas | CORS responde el preflight desde el portal |
| 15:09:38 y 15:10:53 | `POST /auth/logout` | `200` | Cierre de sesión |
| 15:10:26 | `POST /auth/login` → `GET /me` → `POST /me/active-organization` | `200`, `304`, `200` | Entrada sin código y organización seleccionada |
| 15:13:25 | `POST /auth/password-reset/request` | `200` | Aplicación: «Password reset token created» y «Password reset email accepted by provider» (Resend aceptó el correo) |
| 15:16:40–15:16:45 | 5 × `POST /auth/login` | `401` | Contraseñas erróneas |
| 15:16:46 | 6.º `POST /auth/login` | **`429`** (5 ms) | El límite de 5 por cuenta + IP actúa |
| 15:16:59 | `POST /auth/login` y portal de familia | `200` | Entrada correcta 13 s después |
| 15:26:16–15:26:17 | Lecturas y `POST /auth/logout` | `200` | — |

En la última hora: **216 peticiones, 0 errores 5xx y 6 respuestas 4xx** (los 5 `401` y el `429` esperados).

### 10.2 Extractos del arranque (despliegue b93a12a0, 13:53 UTC; sin secretos)

```
Aplicando migraciones pendientes (idempotente, no borra ni resetea nada)...
Bootstrap completo.
DB_RUNTIME_ROLE {"role":"app_runtime","superuser":false,"bypassrls":false,"rlsEnabledTables":186,"publicTables":193,...}
DB_RUNTIME_READINESS {"appRuntimeSafe":true,"missingTablePrivileges":[],"missingFunctions":[],"ready":true}
ETNARA Care backend listening on port 3000 (production)
PHOTO_STORAGE_SELF_CHECK PASS
```

No apareció ningún aviso `ALLOWED_ORIGIN entries ignored` ni ningún error de `env`.

### 10.3 Limitaciones de CORS y pruebas no realizadas

- **CORS:**
  - Los registros de Railway muestran el código de estado, pero no las cabeceras. No se observó en producción la
    cabecera `Access-Control-Allow-Origin`.
  - La prueba funcional desde `app.etnaracare.com` prueba que el navegador aceptó las respuestas.
  - No se probó en producción un origen ajeno (que debe quedarse sin `Access-Control-Allow-Origin`) ni
    `etnara-care.github.io`. Ese comportamiento está cubierto por `corsAllowlist` y `edgeSecurityHttp` en la CI.
- **Otro dispositivo:** la entrada correcta de las 15:16:59 no permite saber por los registros si vino de otro
  dispositivo o red: los registros no guardan la IP. Queda como **no verificado**. El comportamiento por cuenta + IP
  está cubierto por `authRateLimit` y `edgeSecurityHttp` en la CI.
- **Recuperación de contraseña:**
  - Se comprobó la solicitud y que el proveedor aceptó el correo.
  - No consta en los registros que se completara el cambio (`confirm`), ni que el correo llegara al buzón.
  - No se probaron los límites de recuperación (5 por dirección + IP, 10 por dirección, 20 por IP).
- **No se probó:**
  - la IP del cliente detrás de Cloudflare: no aplica todavía;
  - CF-H17 y CF-H18: están inactivos.

### 10.4 Riesgos residuales añadidos

- **B-003 / O-A2:** sigue abierto, con **prioridad antes del lanzamiento comercial**.
- **REC-PASO2-1, recuperación de contraseña:** prioridad **media provisional** (observación de GPT). La recuperación
  responde siempre `200` y manda un correo por petición dentro de los límites, en memoria. No se verificó en producción
  ni la llegada del correo ni el cambio completo, y los límites viven en memoria (B-003). Queda en el registro de
  remediación.

## 9. Estado

**Paso 2 cerrado** (Rafa, 14-dic 11:26 AST). GPT dio un dictamen conforme con observaciones, recogidas en §10.
