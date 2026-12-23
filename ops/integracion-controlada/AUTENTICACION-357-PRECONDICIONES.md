# Integración controlada de autenticación · candidato #384 · 23-dic-2026

No hubo merges, despliegues ni cambios en producción, Network o Connect. #357 sigue congelado en `511329c`.

## 1. PR y SHA

| Repositorio | PR | Base | Cabeza | CI oficial |
|---|---|---|---|---|
| ETNARA-Backend | **#384** (borrador, nuevo) | `main` 8a929e1 | `3b2d776` | Ejecución 51369382812: `validate-backend` **159/159** (PG16) y `passkeys-pg18` **16/16** (PG18); SmartMatch en verde |
| ETNARAMVP | **#358** (borrador, actualizado) | `main` 05987ee | `eb12990` | ETNARA Frontend CI en verde |

### Contenido de #384

1. `main` 8a929e1, que ya incluye 200, 210, 211, 220, 228, #370 y #359.
2. #357 tal cual: fusión de `511329c` sin reescribirlo. Los archivos que cambia son exactamente los de #357; no hay ninguno de más ni de menos.
3. **Resolución de `src/app.ts`:** se conservan el formulario público de `main` (228) y, de #357, `demoAccountGate` y las rutas de passkeys.
4. **Endurecimiento de C-L1b/C-L1c/C-L1d** aprobado en #380 (`a92c2bc`).
5. **Lista pública revisada de RE05/PK15:** se añade `POST /public/demo-requests` (228, sin sesión por diseño), con su justificación (`f6d6edf`).
6. **Corrección propia:** se quita el enlace `node_modules` que entró por error en la fusión (`3b2d776`). Por su culpa fallaba el control de mutantes de 211 (0/3 en la CI). En local da 3/3 y en la CI pasa.

### Contenido de #358

Fusión de `main` 05987ee. El único conflicto fue `LoginPage.tsx`: se conservan `SecondFactorStep` y la nueva clase de diseño del inicio de sesión. Se mantienen:
- C-1: `recoveryCode` en `/auth/mfa/replace/confirm`; `MfaStep` lo guarda y lo reenvía.
- `X-ETNARA-Device` en `deviceToken.ts`, `client.ts` y el inicio de sesión de `auth.ts`.

Resultados: 650/650 estáticas, tsc, lint y build.

## 2. Orden real de migraciones y reversión (laboratorio desechable)

**Orden.** Base creada desde `main` 8a929e1, con 199 migraciones (la última, 228). Encima, el arranque del candidato aplica **solo la 217**, registrada **después** de la 228.

**Verificadores con ese orden:**

| Verificador | Resultado |
|---|---|
| `verifyPr357Corrections` (incluidas C-L1c y C-L1d) | 28/28 |
| `verifyMfaPasskeys` | 67/67 |
| `verifyMfaPasskeysNegative` | 7/7 |
| `verifyMfaLogin` | 22/22 |
| Equivalencia RLS de la 220 con la 217 presente | EQUIVALENT, 0 diferencias |

**Reversión.**
- `ops/217_mfa_passkeys.rollback.sql` deja el catálogo idéntico al de `main`: políticas, funciones con sus permisos, permisos sobre tablas, columnas y disparadores (huellas md5 iguales). También borra su fila de `schema_migrations`.
- Reaplicar con el arranque vuelve a 200 migraciones, y `verifyPr357Corrections` da 28/28.

**Pruebas unitarias:** 1217/1217.

## 3. Compatibilidad con #374 y #378

Siguen independientes y no se modifican:
- **Solos:** cada uno sobre #384 se fusiona sin conflictos.
- **Juntos, sobre #384** (local, sin publicar):

| Comprobación | Resultado |
|---|---|
| tsc | Correcto |
| Pruebas unitarias | 1226/1226 |
| `verifyB003AccountLimit` | 7/7 |
| `verifyMfaHkdfConcurrency` | 9/9 |
| `verifyPr357Corrections` | 28/28 |
| `verifyMfaLogin` | 22/22 |
| `verifyMfaPasskeys` | 67/67 |

Ninguno de los dos añade migraciones.

## 4. Interruptores (deben seguir apagados)

En el código, todos valen `off` o vacío por defecto:
- `MFA_ENFORCEMENT`, `MFA_TOTP_ENABLED` y `AUTH_PERSISTENT_LIMITS`: `off`.
- `MFA_PILOT_USER_IDS`: vacío.
- Sin `WEBAUTHN_RP_ID` ni `WEBAUTHN_ORIGIN`, las rutas de passkeys responden 503.

## 5. Precondiciones concretas de despliegue

1. **Autorización y revisión.**
   - Autorización expresa de Rafa.
   - Revisión de GPT/DUET de lo que #384 añade sobre lo ya auditado: puntos 3, 4, 5 y 6 del §1.
2. **Variables de producción**, comprobadas por Rafa en Railway sin mostrar valores:
   - `MFA_ENFORCEMENT`, `MFA_TOTP_ENABLED` y `AUTH_PERSISTENT_LIMITS`: ausentes o en `off`.
   - `MFA_PILOT_USER_IDS`: ausente o vacía.
   - `WEBAUTHN_RP_ID` y `WEBAUTHN_ORIGIN`: ausentes.
   - No se necesita `MFA_ENCRYPTION_KEY` mientras MFA siga apagado. No se genera ninguna en el chat.
3. **Comprobación previa de solo lectura** (`AUTENTICACION-357-PREDESPLIEGUE.sql`). Esperado: `228_demo_requests.sql | 199 | 0 | 5 | 0 | 0`; es decir, la 217 sin aplicar, las cinco previas presentes y ninguna tabla ni columna de la 217.
4. **Respaldo nuevo** de `etnara-care-staging-db` justo antes, verificado (nombre, fecha y tamaño). No sirve el del 20-dic, porque no recoge los datos escritos después.
5. **Orden de despliegue:**
   1. Backend #384. Al arrancar aplica la 217.
   2. Después, el frontend #358.

   El frontend nuevo solo envía `X-ETNARA-Device` si ya guardó un token de dispositivo, y ese token lo emite el backend nuevo, así que no hay riesgo de que el frontend se adelante. Aun así, el orden correcto es backend primero.
6. **Comprobaciones posteriores:**
   - `/health`.
   - La misma consulta del punto 3. Esperado: `m217=1`, `total=200`, `objetos_217=9`, `columnas_217=4`. `max(filename)` sigue siendo 228 porque el orden es alfabético.
   - Inicio de sesión normal por cada portal.
   - Vigilancia de 30 minutos (errores 5xx y registros), como en D-11.
7. **Reversión, en este orden:**
   1. Volver el frontend a `main`. El frontend anterior no envía `X-ETNARA-Device`; si se revierte solo el backend, los navegadores que ya guardaron el token enviarían esa cabecera y la CORS anterior no la acepta.
   2. Volver el backend a `main` 8a929e1.
   3. Solo entonces, con MFA apagado, `ops/217_mfa_passkeys.rollback.sql`. Su propia cabecera exige retirar primero el código.
   4. Restaurar el respaldo es el último recurso.
8. **Después de esta integración, por separado:**
   - #374 y #378, cada uno con su propia autorización.
   - `AUTH_PERSISTENT_LIMITS` sigue apagado hasta validar `X-ETNARA-Device` en conjunto (riesgo residual 2 del acta).
   - Cuando se integre #373, su cabecera `X-Document-Metadata` debe sumarse a la misma lista de CORS.
