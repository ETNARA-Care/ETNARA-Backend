# Paso 2 · Backend #344 (Cloudflare fase 0): preparación (14-dic-2026)

**Estado: preparado. Sin merge, despliegue ni cambios de variables.** Paso 1 cerrado por Rafa el 14-dic (07:09 AST),
con las observaciones de DUET y GPT.

## 1. Estado del PR y compatibilidad con `main`

| Dato | Valor |
|---|---|
| Rama y commit | `claude/cf-fase0-borde-ip-limites` en `869403b` (borrador) |
| `main` | `000af9c` (#347 y la 211, en producción) |
| Atraso respecto a `main` | **0**. El canal principal integró `main` el 13-dic a las 22:18 UTC con `869403b`: solo documentos, con las dos entradas conservadas |
| Alcance frente a lo revisado por DUET (`9d75c63`) | **Idéntico** en `src/`, `tests/` y `.env.example`. Desde `9d75c63` solo entraron `main` (#347) y documentos |
| Choques con el paso 1 | Ninguno. ETNARAMVP #343 y #344 no tocan el backend; la URL y los orígenes no cambian |
| Choques con los pasos 3 a 5 | #345 contiene #344. #346 y B-007 solo chocan en documentos (sección 2 de `PLAN-INTEGRACION-v3.md`) |
| Migraciones y datos | Ninguno |

## 2. CI oficial (sobre `869403b`, que ya incluye `main` 000af9c)

- `validate-backend`: **success** a las 23:00:51 UTC del 13-dic. Es la CI completa, con `moto` real; cubre la fila
  pendiente de R-06 para este PR.
- `tenant-isolation`: **success**, 22:23 UTC.
- `migration-prefix-gate`: **success**, 22:18 UTC.
- Pruebas propias del PR: `edgeSecurityHttp` (la app real por HTTP), `clientIp`, `originVerification`, `authRateLimit`,
  `noReqIp` y `corsAllowlist`.

No se repitió ninguna prueba local, porque la CI oficial ya corrió sobre la combinación exacta.

## 3. Configuración necesaria: **ningún cambio de variables**

| Variable | Hoy en producción (D-01) | Con #344 | Acción |
|---|---|---|---|
| `ORIGIN_VERIFY_MODE` | no existe | por defecto `off`: no rechaza nada | Ninguna (paso 2 con `off`, como dice el plan) |
| `ORIGIN_VERIFY_SECRETS` | no existe | solo se exige con `report` o `enforce` | Ninguna |
| `HEALTH_DB_TOKEN` | no existe | sin la variable, `/health/db` se comporta igual que hoy | Ninguna. **No definirla** hasta decidir el monitor (D-08 / R-04) |
| `ALLOWED_ORIGIN` | `https://etnara-care.github.io,https://app.etnaracare.com` | El código siempre permite `app.etnaracare.com` y añade de la variable solo orígenes `https` exactos. Los dos valores actuales se aceptan | Ninguna. Ver la decisión del punto 4 |
| `NODE_ENV` | `production` (registro de arranque) | — | Ninguna |

**Qué cambia en producción al desplegar**, según la descripción del PR y el código revisado:

- **CORS:** deja de estar fijo `etnara-care.github.io` en el código. Como `ALLOWED_ORIGIN` lo incluye, sigue permitido y
  nada se rompe.
- **Límites de inicio de sesión y recuperación:** pasan a contar por cuenta e IP (CF-H13 y CF-H20).
- **IP del cliente:** sin secreto de Cloudflare se toma la IP pública más a la derecha de `X-Forwarded-For`, la misma que
  hoy daba `req.ip` con `trust proxy 1`. Detrás de Railway no cambia.
- Lo demás (CF-H17 y CF-H18) queda inactivo.

## 4. Decisión que queda para Rafa (no bloquea el paso 2)

**`etnara-care.github.io` en `ALLOWED_ORIGIN`.** GitHub Pages sirve el portal en `app.etnaracare.com`, así que ese
origen ya no hace falta. Hay dos opciones:

- **(a)** dejarlo como está: no hace daño, porque es un origen `https` exacto;
- **(b)** quitarlo más adelante, lo que es un cambio de variable y necesita autorización.

**Recomendación:** (a) durante el paso 2, y (b) cuando se active Cloudflare.

## 5. Respaldo

- No hay migraciones ni cambios de datos: es **riesgo bajo** según el protocolo de respaldos del 8-dic.
- Lo que hay:
  - PITR activo;
  - respaldo manual «Antes de 211 (#347)» del 13-dic, 17:16 UTC, que se conserva hasta borrarlo;
  - un despliegue anterior para volver atrás.
- Un respaldo nuevo es opcional y tiene un coste de almacenamiento mínimo. Se crea solo si Rafa lo pide.

## 6. Merge, despliegue y verificación (cuando Rafa lo autorice)

1. Pasar el PR a listo para revisión. Rafa aprueba en GitHub el commit exacto; sin bypass. Si `main` cambia antes, se
   actualiza la rama y se espera la CI (la regla es `strict`).
2. Merge fijado a ese commit. Railway construye y despliega solo; `bootstrap:staging` no tiene migraciones que aplicar.
3. Comprobaciones del registro de arranque:
   - `DB_RUNTIME_READINESS ready=true`;
   - ningún aviso `ALLOWED_ORIGIN entries ignored`;
   - ningún error de `env`.
4. Vigilancia de 30 minutos, como dice el plan:
   - sin 5xx;
   - sin `429` en bucle;
   - sin `401` en bucle.
5. **Prueba funcional delegada en DUET**, con cuentas demo:
   - inicio de sesión desde `app.etnaracare.com`, que comprueba CORS;
   - cerrar sesión y volver a entrar;
   - 6 contraseñas erróneas seguidas sobre una cuenta demo: debe dar `429` al superar el límite;
   - la misma cuenta desde otro dispositivo o IP sigue pudiendo entrar con la contraseña correcta;
   - recuperación de contraseña de una cuenta demo;
   - anotar las escrituras automáticas.

## 7. Reversión

| Situación | Acción | Datos |
|---|---|---|
| Regresión de CORS, límites o arranque | En GitHub, **Revert** del merge (PR, CI, aprobación y merge); Railway despliega el código anterior. En un apuro: Railway → Deployments → **Rollback** al despliegue anterior (hoy `573ce4c4`) y después el Revert en GitHub para que `main` coincida | Ninguno: el PR no toca la base |
| Si más adelante se encendiera la verificación de origen y fallara | `ORIGIN_VERIFY_MODE=off` (cambio de variable) | — |
| Si más adelante se definiera `HEALTH_DB_TOKEN` y rompiera el monitor | Quitar la variable | — |

Los contadores de límites viven en memoria y se pierden al reiniciar. Revertir los deja limpios.

## 8. Hallazgos que siguen abiertos después del paso 2

Ver `REGISTRO-REMEDIACION-PENDIENTES.md`. El más relevante: **B-003 / O-A2**, el limitador que se puede vaciar
llenándolo. #344 lo encarece pero no lo cierra. Está en la oleada 1 del plan de remediación de DUET.
