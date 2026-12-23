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

## 4. Hallazgos de GPT sobre `8635033` (17-dic-2026)

### A · TOTP (condicionado, sin cambios de código)

Sigue **condicionado** a dos cosas antes de cualquier activación:

- `MFA_TOTP_ENABLED` apagado;
- **cero cuentas con TOTP activo** (condiciones 2 y 8).

### B · El aprobador debe haber cumplido su segundo factor (reproducido y corregido)

- **Dónde estaba:**
  - `src/modules/auth/passkey.service.ts`, funciones `pendingApprovals`, `decideApproval`, `grantDemoExemption`,
    `revokeDemoExemption` y `setOrganizationReal`. Solo comprobaban `requireRecentStepUp(mfaVerifiedAt)`, es decir,
    *que* la sesión se hubiera verificado en los últimos 10 minutos, **no con qué**.
  - `migrations/217_mfa_passkeys.sql`, funciones `app_webauthn_pending_approvals`, `app_mfa_demo_exemption_grant`,
    `app_mfa_demo_exemption_revoke` y `app_mfa_org_set_real`. Solo exigían el **rol** de aprobador. La única que pedía
    llave era `app_webauthn_decide`.
- **Reproducción**, `scripts/verifyPr357GptFindings.ts` sobre `8635033`:
  - **B1:** un aprobador verificó su sesión con un **código de recuperación** y aprobó una llave ajena (200).
  - **B2:** un aprobador **sin llave anclada** (TOTP dado de alta y verificación con código de recuperación) concedió
    una exención demo (201) y pasó una organización a real (204), también por SQL como `app_runtime`.
- **Corrección:**
  - **Factor guardado:** nueva columna `sessions.mfa_verified_method` (`passkey`, `recovery_code` o `totp`), que
    escriben todas las vías que verifican: `createSession`, `stepUpVerify` y el disparador de ascenso, que la borra.
  - **Exigencia en la aplicación:** `requireApproverStepUp` pide una **verificación con llave** en los últimos
    10 minutos. Para una cuenta privilegiada solo valen las llaves ancladas (`authKeysOf`).
  - **Exigencia en la base:** las cuatro funciones de aprobador exigen además una llave anclada activa
    (`MFA_APPROVER_WITHOUT_KEY`), igual que `app_webauthn_decide`.

### C · La auditoría de una autoaprobación rechazada se conserva (reproducido y corregido)

- **Dónde estaba:** `migrations/217_mfa_passkeys.sql`, en `app_webauthn_decide` (bloque `IF v_owner = p_approver`) y en
  `app_mfa_bootstrap_vote` (bloque `IF v_target_owner = p_actor`). Escribían `SELF_APPROVAL_REFUSED` y después hacían
  `RAISE`, y el `RAISE` deshacía también esa fila de auditoría.
- **Reproducción** sobre `8635033`:
  - **C1:** dos intentos de autoaprobación (API y SQL) dejaron 0 filas.
  - **C2:** el autovoto de arranque dejó 0 filas.
- **Corrección:**
  - Las dos funciones registran el intento y **terminan sin aprobar ni votar** (`RETURN 'self_approval_refused'`).
    La fila se confirma con la transacción.
  - La aplicación responde `403 MFA_SELF_APPROVAL` **después** de confirmarla (`decideApproval`, `bootstrapVote`).
  - Por SQL directo, la función devuelve ese valor y no cambia nada más.

### Evidencia antes y después (PostgreSQL 16, base nueva en cada caso)

| Comprobación | `8635033` (antes) | Corrección (después) |
|---|---|---|
| C2 autovoto de arranque: rechazado y auditado | FAIL (auditoría 0) | PASS (1) |
| B1 código de recuperación no autoriza aprobar ni listar | FAIL (aprobó: 200) | PASS (401 `MFA_STEP_UP_REQUIRED`) |
| B2 aprobador sin llave anclada: ni exención ni paso a real | FAIL (201, 204 y SQL ok) | PASS (403 `MFA_APPROVER_WITHOUT_KEY`) |
| B3 control positivo: con llave anclada sí aprueba y concede | FAIL (en cascada de B1) | PASS (200, 201) |
| C1 autoaprobación rechazada y auditada (API + SQL) | FAIL (auditoría 0→0) | PASS (0→2) |
| **Total** | **0/5** | **5/5** |

Para reproducirlo:

```
git checkout <commit>
cp <corrección>/scripts/verifyPr357GptFindings.ts scripts/
# base nueva + bootstrap
ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=... npx tsx scripts/verifyPr357GptFindings.ts
```

### D · Qué pasa con las sesiones abiertas cuando una cuenta asciende (lo que hace el código; sin cambios funcionales)

**Ascenso** quiere decir aquí:

- `user_roles` insertado, o con `role_id`/`organization_membership_id` cambiado;
- membresía insertada, o reactivada (`status='active'` y `revoked_at` nulo);
- fila de `platform_admins` insertada o reactivada;
- fila de `mfa_approvers` insertada o reactivada.

Los disparadores actúan con cualquier rol de base de datos, también con un superusuario.

1. **Sesiones demo exentas** (`app_mfa_revoke_unverified_sessions`): se **cierran** (`revoked_at`) si, tras el
   cambio, la cuenta es administradora de plataforma o tiene una membresía activa en una organización **real**. Queda
   el evento `DEMO_EXEMPT_SESSION_ENDED`. **Las demás sesiones no se cierran.**
2. **Llaves y verificación** (`app_webauthn_unanchor_on_privilege`). Solo actúa si la cuenta **es privilegiada después
   del cambio** (rol `ORGANIZATION_ADMIN`, administración de plataforma o aprobador). Si no lo es, no hace nada.
   - **Llaves:** se revocan sus llaves activas **no ancladas** (`privilege_unanchored`, evento
     `UNANCHORED_KEYS_REVOKED`).
   - **Invalidación de la verificación:** si se revocó alguna llave, **o** si la cuenta no tiene ninguna llave anclada
     activa, todas sus sesiones abiertas pasan a `mfa_verified_at = NULL` y `mfa_verified_method = NULL`. **Las
     sesiones siguen abiertas**: el token no cambia y la caducidad tampoco.
   - Si la cuenta conserva una llave anclada y no se revocó ninguna, sus sesiones **siguen verificadas**.
   - **Códigos de recuperación:** se **borran** si la cuenta no tiene llave anclada ni TOTP activo
     (`user_mfa.enabled_at`).
3. **Siguiente petición** (`validateSessionToken`, en cada petición):
   - Una sesión demo exenta cuya exención ya no vale (caducada, revocada o la cuenta ya no es solo-demo) se **cierra**
     y responde `401`.
   - Con `MFA_ENFORCEMENT=on`, una cuenta privilegiada con sesión **no verificada** recibe `403 MFA_STEP_UP_REQUIRED`
     en todas las rutas salvo:
     - `POST /me/mfa/stepup/options`
     - `POST /me/mfa/stepup/verify`
     - `POST /auth/logout`
     - `GET /me/mfa`
     - `GET /me/mfa/passkeys`
   - Con `MFA_ENFORCEMENT=off`, como hoy, **no cambia nada** para la sesión.
4. **Renovación (nueva verificación dentro de la sesión):** `POST /me/mfa/stepup/verify` con:
   - una **llave**: para una cuenta privilegiada, solo anclada;
   - o un **código de recuperación**: para una cuenta privilegiada, solo si tiene llave anclada o TOTP activo.

   Fija `mfa_verified_at = now()` y su método. Las operaciones de aprobador exigen además que haya sido **con llave**
   y en los últimos 10 minutos (hallazgo B).
5. **Nueva autenticación** (inicio de sesión):
   - una cuenta privilegiada con llave anclada pasa por la llave;
   - sin llave anclada y con `MFA_ENFORCEMENT=on`, recibe el alta forzada: la primera llave queda pendiente de
     aprobación independiente;
   - con una solicitud pendiente, recibe `403 MFA_KEY_PENDING_APPROVAL`.
6. **Al quitar privilegios** (descenso) no se toca ninguna sesión. La autorización se comprueba en cada petición, así
   que las rutas de administración dejan de responder en la siguiente (RE04).

### SR01

**Es una prueba adaptada al laboratorio.** No demuestra el objetivo original de rendimiento (menos de 200 ms con 500
peticiones simultáneas) en producción, y no se afirma que se cumpla.

## 5. Lo que sigue abierto

- Los hallazgos de GPT que no están resueltos de forma demostrada.
- H1: verificación del propietario en producción.
- REC-PASO2-1.
- La designación de aprobadores y de la segunda persona de recuperación.
- La clasificación de las cuentas demo.
- La revisión independiente de GPT de esta cabeza.
- El hallazgo A, condicionado a TOTP apagado y a cero cuentas con TOTP activo.
