# 3B-P · Entrega final de DUET (parches 0001–0007) y condiciones de activación

Incorporada el 17-dic-2026 con autorización expresa del propietario. El PR #357 sigue en **borrador**.

- No se fusiona ni se despliega nada.
- MFA no se activa y producción no se toca.
- ETNARA Network no se toca.

## 1. Verificación de la entrega

| Punto | Resultado |
|---|---|
| Archivo recibido | `PR-357-entrega-final.zip`, SHA256 `a803a459…d57ed57e3` |
| `SHA256SUMS` de la entrega | **13/13 OK**: los siete parches, el mbox, `LEEME.md`, `DICTAMEN-B-PR-357.md`, `PR-357-CAMBIOS-A-v3.md`, `VERIF-B-v2.md` y `VERIF-B-v3.md` |
| Revisión de seguridad del diff (616 líneas, 11 archivos) | Sin conflictos de seguridad. Endurece:<br>• llaves ancladas;<br>• aprobadores privilegiados;<br>• guarda de la marca demo en INSERT;<br>• TRUNCATE bloqueado;<br>• `lock_timeout`;<br>• tope mínimo de limpieza.<br>No amplía permisos de `app_runtime` |
| `git am` de 0001–0007 sobre `a39a2ec` | Limpio. Árbol **`13a79cca341f…`**, **idéntico** al del laboratorio de A y B |
| `git am` sobre la cabeza real del PR, `eb2aeec` | Limpio. La única diferencia con `13a79cc` es `docs/AGENT_STATE.md` (+3 líneas, el commit de documentación `eb2aeec`) |
| Commits | 0001 `142ca74` · 0002 `b5a2294` · 0003 `b18f332` · 0004 `2b329f8` · 0005 `a87eefd` · 0006 `d3f32b9` · **0007 `ce4abf3`** |
| Correcciones del PR #360 | `main` (`f997034`, desplegado) fusionado en la rama **sin conflictos** (`e4a8369`). Se conservan:<br>• códigos de motivo del `confirm`;<br>• línea «completed»;<br>• niveles `info`;<br>• arranque sin dirección;<br>• P12–P18.<br>En el `confirm`, la revocación de dispositivos (0005) convive en la misma transacción. Manifiesto regenerado: sin cambios |

## 2. Resultados (PostgreSQL 16, base nueva, cabeza con 0001–0007 + `main`)

| Suite | Resultado |
|---|---|
| `verifyPr357Corrections` (nueva, A/B) | **26/26** |
| `verifyMfaPasskeys` (con carga SR01/SR02) | **67/67** |
| `verifyMfaPasskeysNegative` | **7/7** |
| `verifyMfaLogin` · `verifyMfaEmailReservation` · `--keyless` | 22/22 · 27/27 · 5/5 |
| `verifyPasswordRecovery` (incluye P12–P18 de #360) | **18/18** |
| Reversión de la migración 217 | **4/4** |
| `verifyTenantIsolation` · `verifyCaregiverInitiatedMessages` | pasa · 35/35 |
| `npm test` (incluye `pr357LoginOrderBR2`, 4 pruebas) | **204 archivos, 1177/1177** |

PostgreSQL 18 se prueba en la CI (trabajo `passkeys-pg18`):

- migraciones;
- `verifyMfaPasskeys`;
- `verifyPr357Corrections`;
- controles negativos;
- regresiones de MFA y recuperación;
- reversión de la 217.

El SHA final y el resultado de la CI se anotan en la cabecera del PR.

## 3. Las ocho condiciones del dictamen final de DUET (A v3 §4, B VERIF-v3)

Todas son condiciones **previas a fusionar, desplegar o activar**. Ninguna se cumple con este PR por sí solo.

1. **Migración 217 antes que el código.** La 217 se aplica con el código que la usa: el paso previo
   `bootstrap:staging` corre antes de que arranque el contenedor nuevo. Si falla, el despliegue no arranca y sigue el
   anterior. `lock_timeout` de 5 s.
2. **TOTP activos en cero.** Justo antes de desplegar, recuento en solo lectura (lo ejecuta el propietario):
   `SELECT count(*) FILTER (WHERE enabled_at IS NOT NULL) AS totp_activos FROM user_mfa;`
   **Si es mayor que 0, no se despliega** con TOTP apagado sin una decisión explícita (C-B4; M5). El 0,0,0 del
   14-dic no vale.
3. **MFA apagado** (`MFA_ENFORCEMENT=off`) hasta comprobar que la aplicación usa `app_runtime` (`DB_RUNTIME_ROLE`
   lo confirma en cada arranque). Hay que confirmar también que el propietario de las funciones `SECURITY DEFINER`
   puede saltarse FORCE RLS en producción (H1, lo verifica el propietario).
4. **`AUTH_PERSISTENT_LIMITS` apagado** (nueva variable, apagada por defecto) hasta que el frontend envíe
   `X-ETNARA-Device`. El tope de correos de restablecimiento sigue siempre activo.
5. **Restablecimiento completo de contraseña en producción** (REC-PASO2-1: E1b, E1c(a), E1d, E1e y Resend) antes de
   las passkeys obligatorias y antes del lanzamiento comercial. **REC-PASO2-1 sigue abierto.**
6. **Repetir las suites si cambia la cabeza del PR** y mantener al día el texto del PR (hecho para esta cabeza).
7. **C-7, la variante V-1 corregida antes de fusionar:** parche 0007 incorporado; C-BR1g en verde (26/26).
8. **C-8, TOTP apagado** (`MFA_TOTP_ENABLED=off`) **y recuento de TOTP activos en 0** (condición 2) como requisito
   previo a cualquier activación. Se mantiene hasta que TOTP tenga el mismo anclaje y la misma aprobación
   independiente que las llaves.
   - Matiz de B (O-1): `recoveryMayStepUp` y la conservación de códigos de 0007 aceptan un TOTP ya dado de alta aunque
     el interruptor esté apagado.
   - Por eso **el recuento en 0 forma parte de la condición**, no solo el interruptor.
   - Con TOTP apagado nadie puede darse de alta (403), así que el recuento no puede subir.

**Procedimiento de ascenso (O-1 de B y efecto secundario aceptado por A).** Al conceder un rol privilegiado, la
administración de plataforma o la condición de aprobador:

- se revocan las llaves no ancladas de la cuenta (`privilege_unanchored`);
- si no le queda ninguna llave anclada, sus sesiones dejan de contar como verificadas y se borran sus códigos de
  recuperación (salvo que tenga TOTP);
- su siguiente llave queda pendiente de aprobación;
- con MFA encendido, repite el segundo factor una vez.

Hay que avisarlo en el procedimiento de cambios de rol y en la pantalla de llaves.

## 4. Lo que sigue abierto

- Los hallazgos de GPT que no están resueltos de forma demostrada.
- H1: verificación del propietario en producción.
- REC-PASO2-1.
- La designación de aprobadores y de la segunda persona de recuperación.
- La clasificación de las cuentas demo.
- La revisión independiente de GPT de esta cabeza.
