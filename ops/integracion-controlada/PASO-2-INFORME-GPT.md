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
- **De la prueba de DUET:** pendientes. Son esperables sesiones nuevas, registros de auditoría de inicio de sesión, un
  token de recuperación y contadores de límites en memoria, que no se guardan en la base.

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

## 9. Estado

Paso 2 desplegado y estable. **Se detiene aquí** a la espera de la prueba de DUET y del dictamen de GPT. El paso 3 no
está autorizado.
