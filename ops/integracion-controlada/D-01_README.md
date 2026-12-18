# D-01 · Comprobaciones de solo lectura (integración controlada) · v3, 13-dic-2026

**Estado: preparado para revisión. NO EJECUTADO.** Requiere la autorización expresa de Rafa.

Fuente: `03-COMPROBACIONES-RAILWAY.md` y `consultas/C-solo-lectura-produccion.sql` v2 del paquete de DUET, revisados por
los auditores A y B. Esta v3 **no añade consultas**. Solo cambia el resultado esperado de R3, porque #347 (migración 211)
ya está en producción. Las consultas propias de la v1 de este PR quedan retiradas porque duplicaban R1–R3: R4–R7 de la
v1 eran específicas de #341 y #347 y ya no hacen falta.

## Parte A · Panel de Railway (R5–R10): resuelta con la evidencia existente, sin nuevas lecturas

| # | Resultado | Fuente |
|---|---|---|
| R5 | `NODE_ENV=production` (el arranque registra «listening … (production)»). **Existen** `ALLOWED_ORIGIN`, `RESEND_API_KEY`, `PLATFORM_ADMIN_PASSWORD` y `APP_RUNTIME_PASSWORD`. **No existen** `ORIGIN_VERIFY_MODE`, `HEALTH_DB_TOKEN` ni ninguna `MFA_*`, que son necesarias antes del paso 3. **Pendiente:** que Rafa mire en el panel el valor de `ALLOWED_ORIGIN` (no es secreto, pero leer los valores por la API trae también los secretos) | Nombres de las variables del servicio (sin valores) y registro de arranque del 13-dic |
| R6 | 12 respaldos manuales; el último es «Antes de 211 (#347)», de las 17:16 UTC. Se creó sin error con 11 ya existentes. **Corrección (14-dic):** Railway sí aplica el límite de 10 por volumen y rechazó el respaldo n.º 13; D-10 sigue abierto (ver el registro de remediación) | Lista de respaldos, 13-dic |
| R7 | `DB_RUNTIME_ROLE role=app_runtime superuser=false bypassrls=false`; `DB_RUNTIME_READINESS ready=true` | Registro de arranque del despliegue 573ce4c4 (13-dic 18:05 UTC) |
| R8 | **Punto de vuelta atrás nuevo:** despliegue `573ce4c4`, `main` `000af9c` (ya no 749f2f1) | Lista de despliegues |
| R9 | `bootstrap:staging` completo, con la contraseña de `app_runtime` rotada y la cuenta de plataforma separada | Registro de preDeploy, 13-dic |
| R10 | La base no tiene proxy TCP público | Comprobación del 8-dic; sin cambios de red desde entonces |

## Parte B · SQL: `D-01_C-solo-lectura-produccion.v3.sql`

- **Bloques:** R1–R4 (roles, conexiones, migraciones, visibilidad), K1, K1b y K1c (B-007), K2, K2b v3 y K2c (B-008), K3 (turnos sin cubrir), K4 y K4b (B-004).
- **Garantías:**
  - cada bloque es `BEGIN TRANSACTION READ ONLY` con `row_security = off` y termina en `ROLLBACK`;
  - solo devuelve conteos, ids de agencia y cargos internos;
  - con un rol sin `BYPASSRLS` falla en lugar de dar ceros falsos.
- **Probado hoy** sobre una base desechable con las migraciones del `main` nuevo (hasta 211), en modo solo lectura:
  - `rc=0`;
  - R3 da `211_push_cleanup_inactive_reason.sql | 194 | 0`.

**Esperado en producción:** R3 = `211_… | 194 | 0`; R1 con `app_runtime` sin superusuario ni BYPASSRLS. K1/K1c, K2/K2b/K2c,
K3 y K4/K4b deciden D-04, D-05, D-13 y D-06.

## Cómo ejecutarlo sin infraestructura nueva (recomendado, y válido desde el teléfono)

1. Railway → proyecto `hopeful-education` → servicio `etnara-care-staging-db` → pestaña **Data**, que conecta con el administrador de la base, nunca con `app_runtime`.
2. Pegar **un bloque cada vez**, de `BEGIN …` a `ROLLBACK;`, y copiar el resultado.
3. Si un bloque responde «query would be affected by row-level security policy», parar e informar. Nunca se leen ceros como buena noticia.
4. Pasar los resultados a Claude: son solo conteos, sin datos personales.

## Criterios para dar D-01 por bueno

- R3 = 211, 194 y 0.
- R1: `app_runtime` sin superusuario ni BYPASSRLS.
- R4: las filas visibles coinciden con la estimación.
- Cualquier diferencia se informa antes de seguir; desde D-01 no se corrige nada.
