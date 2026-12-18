# Paso 3 · Backend #345 (B-004, segundo factor) y migración 199: paquete para la revisión de GPT (14-dic-2026)

**Estado: preparado.** Sin merge, despliegue, migración, cambios de variables ni activación. El paquete separa dos
decisiones:

- **3A, despliegue inactivo** (el código y la migración 199, sin variables nuevas);
- **3B y 3C, activación obligatoria**, que son autorizaciones distintas y posteriores.

## 1. Compatibilidad

| Dato | Valor |
|---|---|
| PR y rama | #345, `claude/duet-b004-mfa-login` |
| Versión revisada por DUET (auditor A, conforme con observaciones, v1 a v4) | `419469f`, que contiene #344 en su versión `9d75c63` |
| Actualización (14-dic, 15:27 UTC) | `419469f` estaba 4 commits detrás de `main` (#347 y #344) y chocaba en `docs/AGENT_STATE.md`. Se integró `main` y se resolvió el choque conservando las dos entradas. Commit nuevo: **`66d1df7`** |
| Alcance frente a lo revisado | **Idéntico** en `src/`, `tests/`, `migrations/`, `scripts/`, `ops/`, `.env.example` y `.github/` (comparado contra la base común `9d75c63`; solo cambian índices y desplazamientos de línea del workflow por el paso de #347) |
| #344 dentro de #345 | Ya está en `main` (6def808). Por eso #345 queda **solo con el segundo factor** (§ «Orden de despliegue» de la guía) |
| Frontend | ETNARAMVP #344 en producción desde el 14-dic: entiende `mfaRequired` y muestra las pantallas |
| Migraciones | Solo la **199**: crea tres tablas (`user_mfa`, `mfa_recovery_codes` y `mfa_challenges`) con RLS forzada y permisos solo para `app_runtime`. No altera tablas existentes ni datos |
| Orden con la 211 ya aplicada | 199 después de 211, ya probado: esquema idéntico (PLAN-v3 §2) |
| Pasos 4 y 5 | Choques solo en documentos |

## 2. CI

- **Sobre `419469f` (revisado):** `validate-backend`, `tenant-isolation` y `migration-prefix-gate` en verde (12 y 13-dic).
  Incluye `verifyMfaLogin` con 22/22.
- **Sobre `66d1df7` (actualizado, con `main` 6def808):** **todo en verde** (§10).

## 3. Configuración

### 3A · Despliegue inactivo: **ningún cambio de variables**

| Variable | Hoy en producción | Valor en 3A | Efecto |
|---|---|---|---|
| `MFA_ENFORCEMENT` | no existe | por defecto `off` | Nadie está obligado |
| `MFA_ENCRYPTION_KEY` | no existe | sin definir | Con `off` la app arranca. Si alguien intenta activar el segundo factor, recibe `503 MFA_NOT_CONFIGURED`; nadie puede inscribirse por accidente |
| `MFA_EMAIL_TRANSPORT` | no existe | por defecto `resend` | Correcto. `capture` está prohibido con `NODE_ENV=production`: la app no arrancaría |
| `RESEND_API_KEY`, `EMAIL_SENDER_ADDRESS` | existen | sin cambios | Mismo proveedor que la recuperación de contraseña |

**Qué cambia en 3A para todos, aunque esté apagado:**

- el inicio de sesión tarda lo mismo exista o no la cuenta (A-001, hash ficticio);
- si el hash de una contraseña es antiguo, se vuelve a calcular al entrar (A-005). Es una **escritura automática** en
  `users.password_hash` en ese inicio de sesión;
- nadie recibe `mfaRequired`, porque ninguna cuenta tiene segundo factor.

### 3B · Preparación de la activación (autorización aparte; es un cambio de variable)

1. Generar y custodiar `MFA_ENCRYPTION_KEY` (§4).
2. Comprobar la entrega del correo (§6).
3. Corregir antes R-07 (B-016), por recomendación de DUET: el correo del alta se envía dentro de la transacción y sin
   tiempo límite. Si Resend tarda cuando todos se inscriben a la vez, las transacciones quedan abiertas.

### 3C · Activación obligatoria (autorización aparte; decisión D-06)

`MFA_ENFORCEMENT=on`. Requisitos:

- 3B completo;
- R-15 y R-16 cumplidos (§7);
- aviso a las 9 personas de K4;
- ventana con Rafa disponible para desbloquear.

## 4. Custodia de `MFA_ENCRYPTION_KEY` (para 3B)

- **Qué es:** 32 bytes aleatorios en base64. Cifra el secreto de la app de cada cuenta. **Si se pierde, todos tienen que
  volver a inscribirse** (SQL 3 de la guía). Si se filtra, junto con una copia de la base permite leer los secretos.
- **Generación:**
  - en el teléfono de Rafa, con una página local que use `crypto.getRandomValues`, como se hizo con las claves VAPID
    («Claves VAPID ETNARA»): nada sale del teléfono;
  - **nunca** en esta sesión ni en un chat, porque quedaría en el historial.
- **Dos copias, y solo dos:**
  1. la variable `MFA_ENCRYPTION_KEY` del servicio en Railway;
  2. el gestor de contraseñas de Rafa (por ejemplo, Llavero de iCloud o 1Password), con nombre y fecha.
- **Rotación:** no hay rotación en caliente. Cambiar la clave equivale a perderla (SQL 3), así que solo se cambia si se
  filtra.
- **Registro:** se anota quién la creó y cuándo, nunca el valor.

## 5. Respaldo

- **Clasificación:** la 199 solo crea tablas nuevas y vacías. Es **riesgo bajo** según el protocolo del 8-dic: PITR
  activo, punto de restauración y reversión probada.
- **Reversión probada:** DUET la probó en su laboratorio (orden 200 → 210 → 199 → nuevo despliegue: esquema idéntico,
  `INFORME-CONSOLIDADO`).
- **Respaldo manual:** opcional (cuesta lo que ocupe el incremento). Rafa decide, como en el paso 2.
- **Para 3C:** el protocolo de respaldo pide uno cifrado antes de activar funciones que guardan credenciales. Los
  secretos del segundo factor lo son, así que se recomienda **un respaldo manual antes de 3B y 3C**, no antes de 3A.

## 6. Validación de la entrega de correos

| Comprobación | Estado |
|---|---|
| Resend acepta correos desde producción | **Comprobado** el 14-dic a las 15:13:30 UTC: «Password reset email accepted by provider», durante la prueba de DUET del paso 2 |
| El correo llega al buzón | **Pendiente:** confirmarlo con el buzón de una cuenta demo o propia (REC-PASO2-1) |
| Los correos del segundo factor (código de 8 dígitos y avisos) usan el mismo transporte | Sí: `MFA_EMAIL_TRANSPORT=resend` usa `RESEND_API_KEY`; probado en CI con `capture` (M17–M19) |
| Si el correo falla | El alta responde `503 MFA_EMAIL_UNAVAILABLE` y no guarda nada. Las cuentas ya inscritas no dependen del correo |

## 7. Prevención de bloqueos de administradores

- **R-16, cuentas sin correo:** D-01 K4b dio **9 obligadas y 0 sin correo**. Hay que repetirlo justo antes de 3C.
- **Quiénes son las 9:** 1 cuenta de plataforma y 8 administradores de agencia. Incluyen las **cuentas demo**: con `on`,
  la administradora de Casa Demo tendrá que inscribir una app antes de las demostraciones.
- **Recuperación sin ayuda:** 10 códigos de recuperación por cuenta, y cambio de app con un código (caso B de la guía).
- **Desbloqueo con ayuda:**
  - con el usuario administrador de la base (D-09, resuelto por R1), desde la pestaña Data de Railway en el teléfono,
    como en D-01;
  - SQL 1 (bloqueo por códigos), SQL 2 (teléfono y códigos perdidos), SQL 3 (clave perdida), con identidad confirmada
    por otro canal.
- **Puerta trasera para Rafa:** antes de 3C, **la cuenta de plataforma de Rafa se inscribe primero**, con su app y sus
  códigos guardados, y se prueba un cierre y una nueva entrada.
- **Laguna detectada:** el frontend no tiene la pantalla «mi cuenta» para activar el segundo factor **con `off`**. Las
  funciones `/me/mfa` existen, pero ninguna página las usa. La inscripción solo ocurre en el inicio de sesión cuando
  `on` la exige. Por eso el punto (b) de R-15, que un administrador se inscriba voluntariamente con `off`, **no se
  puede hacer desde el teléfono**. Opciones:
  - **(i)** aceptar como prueba la CI (M17–M22), la entrega de Resend comprobada y una ventana de 3C con Rafa presente;
  - **(ii)** autorizar una pantalla mínima de «mi cuenta → segundo factor» (desarrollo nuevo; no autorizado);
  - **(iii)** que Rafa se inscriba en la primera ventana `on`, antes de avisar a los demás.

  **Recomendación: (iii), con la reversión rápida preparada.**
- **Reversión rápida de 3C:** `MFA_ENFORCEMENT=off`. Nadie queda obligado y quien se inscribió lo sigue necesitando.

## 8. Reversión de 3A

| Situación | Acción | Datos |
|---|---|---|
| Regresión en el inicio de sesión | **Revert** del merge en GitHub (o Rollback en Railway al despliegue b93a12a0 y después el Revert). La 199 puede quedarse: tablas vacías que el código anterior ignora | Ninguno |
| Hay que quitar también la 199 | Después del Revert, con Railway ya sirviendo la versión anterior: el SQL comentado al final de `migrations/199_mfa_totp_privileged.sql`, **copiado tal cual** (R-09). Borra cualquier segundo factor inscrito | Las 3 tablas (vacías en 3A) |

## 9. Verificación de 3A (cuando se autorice)

1. **Arranque:**
   - `OK: 199_mfa_totp_privileged.sql`;
   - `DB_RUNTIME_READINESS ready=true` (los privilegios nuevos deben aparecer sin faltantes);
   - sin errores de `env`.
2. **Observación de 30 minutos:** sin 5xx, sin `401` ni `429` en bucle.
3. **DUET, con cuentas demo:**
   - entrada **sin código** en los tres roles;
   - cierre de sesión y nueva entrada;
   - que el portal no muestre nada de segundo factor;
   - anotar las escrituras automáticas: sesiones y posible recálculo del hash.
4. **Consulta de solo lectura**, como en D-01: las 3 tablas existen y están vacías.

## 10. CI sobre `66d1df7`

| Control | Resultado | Hora (UTC, 14-dic) |
|---|---|---|
| `migration-prefix-gate` | success | 15:27:48 |
| `tenant-isolation` | success | 15:31:50 |
| `validate-backend` (CI completa, con `verifyMfaLogin`, push 211 y #344 ya en `main`) | success | 16:02:44 |
