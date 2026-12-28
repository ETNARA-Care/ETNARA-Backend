# ETNARA Agent State

## 2026-12-24 — DUET-N-001: el backend sigue en pie si PostgreSQL corta una conexión en uso (rama claude/duet-n001-cliente-pg-cortado, PR en borrador)

- Autorizado por Rafa (24-dic): PR independiente con la corrección mínima y pruebas. **Sin merge ni despliegue** hasta su
  autorización expresa. Sin migración, sin variables, sin cambios de API.
- `src/config/db.ts`: un oyente `error` por cliente del pool, para toda su vida. Antes solo se cubrían los inactivos, y
  el corte de uno en uso terminaba todo el proceso. En los registros, solo nombre y código.
- Pruebas: `tests/dbClientErrorListener.test.ts` (sin base) y `scripts/verifyDbConnectionLoss.ts` (aplicación real,
  PostgreSQL 16 y 18 en la CI, con controles negativos sin la corrección).
- **Orden con DUET-B-016:** esta corrección entra antes, o a la vez, que cualquier límite de tiempo de sesión en la base.
- Siguiente: revisión y autorización de Rafa.
## 2026-12-19 — 223 · DUET-B-001 y DUET-B-002: hace falta el rol, no basta con ser miembro (rama claude/duet-b001-b002-rls, apilada sobre #346, PR borrador)

- **Qué.** La migración 223 solo AÑADE políticas RESTRICTIVE (TO app_runtime), una guarda y un disparador. No altera ni borra ninguna política existente. Cada política se comprueba por md5, y también las 6 permisivas en las que se apoya.
  - credentials: lectura para la persona titular, la gestión, la administración de establecimiento o la familia (lo que ya veía); escritura para titular o gestión.
  - documents, document_versions y archivos PLATFORM_PROFESSIONAL: titular o gestión.
  - documents.status distinto de 'presented': solo la gestión.
  - organizations: escritura solo la plataforma.
  - organization_settings: escritura la plataforma o ORGANIZATION_ADMIN.
- **Pruebas.**
  - `scripts/verifyDuetB001B002.ts`: 26/42 en #346 (81c178e), con los hallazgos reproducidos; 42/42 con 223.
  - Script de los auditores 02 (B-T1, B-T2, B-T4, B-T5): antes 1 fila, después 0.
  - Prueba estructural: `tests/duetB001B002RoleRequired.test.ts`.
  - Reversión verificada en la CI local: `verifyMigrationRollback.ts 223`.
  - Idempotente: aplicada dos veces. Independiente de 220 en ambos órdenes. Compatible con main + 210.
- **Expectativas de verificadores actualizadas** (denegación más temprana: 0 filas por RLS en vez del error del disparador; la fila no cambia en ninguno de los dos casos):
  - `verifyCredentialSelfApproval.ts` R2 (administración de establecimiento sobre la credencial de un compañero).
  - `verifyOrganizationProducts197.ts` P1 (ORGANIZATION_ADMIN que escribe en organizations).
- **Pendiente:** revisión de GPT y DUET. AUTH-RLS-006 (asignaciones) no lo cubre 223.

## 2026-12-21 — Formulario público de demostración del sitio (rama claude/web-demo-requests, PR en borrador)

- Autorizado por Rafa (21-dic, 14:37 AST): abrir el PR. Sin merge, despliegue, migración en producción ni variables.
- `POST /public/demo-requests` para el formulario de etnaracare.com, montado antes del lector y del CORS generales:
  cuerpo de 8 KB, solo JSON, validación estricta, campo trampa, 5/hora y 20/día por dirección (huella en memoria),
  200/día global, CORS solo para `https://etnaracare.com` y `www` (solo POST, sin credenciales). El CORS del resto de
  la API no cambia. **Apagado por defecto** (`PUBLIC_DEMO_REQUESTS=false` → 404).
- Migración **228** (reservada en este mismo PR; 212–227 y 300–302 están en uso o reservadas): tabla `demo_requests`
  sin `organization_id`, RLS sin políticas, `app_runtime` sin privilegios sobre la tabla; tres funciones SECURITY
  DEFINER (alta con tope de 300 en 24 h y borrado a los 12 meses; marcar avisada; tomar las no avisadas). Reversión en `ops/`.
- Aviso por Resend a `DEMO_REQUESTS_NOTIFY_TO` después de responder; tres intentos con la misma clave de idempotencia.
  Sin datos personales en registros.
- Reintento programado (cada hora, solo con el interruptor encendido): una tercera función entrega las solicitudes
  que siguen sin avisar (10 por pasada, 12 intentos, 7 días). Es la única lectura que la aplicación puede hacer.
- Verificado: 25 pruebas nuevas, suite completa, build; migración aplicada en un Postgres desechable local (dueño
  superusuario y no superusuario), con datos ficticios.
- Pendiente antes de encender: texto de privacidad (abogada), aplicar 228 antes del despliegue (el manifiesto de
  privilegios ya incluye las tres funciones) y `FORM_ENDPOINT` en el sitio.
## 2026-12-16 — 3B-P · llaves de acceso (passkeys) como segundo factor (rama claude/3bp-passkeys, PR en borrador)

- Autorizado por Rafa (16-dic, 07:18 AST): desarrollo aislado, con el diseño A12 (cuentas demo) y los controles 1–6.
  Sin merge, despliegue, variables, MFA activado ni excepciones reales. Migración 217 (reservada en el PR #356).
- **Todo apagado por defecto:** sin `WEBAUTHN_RP_ID`/`WEBAUTHN_ORIGIN` las rutas de llaves responden 503; sin
  `MFA_ENFORCEMENT=on` nada exige llaves; `MFA_TOTP_ENABLED` vale `off` (las rutas TOTP responden
  `403 MFA_TOTP_DISABLED`); `MFA_PILOT_USER_IDS` vacío; ninguna organización es demo y nadie está exento.
- **Migración 217:** `organizations.is_demo` (solo demo→real, por función), `sessions.mfa_verified_at` y
  `sessions.demo_exempt`; tablas `webauthn_credentials`, `webauthn_challenges`, `mfa_approvers`,
  `mfa_security_events` (solo se añade), `mfa_bootstrap` (una fila, inmutable), `mfa_bootstrap_votes`,
  `mfa_demo_exemptions`, `auth_failure_counters`, `trusted_devices`; todas con RLS forzada. El estado de una llave,
  la aprobación, la lista de aprobadores, las exenciones y la marca demo solo cambian con funciones
  `SECURITY DEFINER`. Reversión: `ops/217_mfa_passkeys.rollback.sql` (verificada R1–R4).
- **Código:** `passkey.service.ts` y `passkey.routes.ts` (@simplewebauthn/server 13.3.3); `persistentLimits.ts`
  (límites persistentes, 429 + Retry-After, dispositivos reconocidos); `demoAccountRules.ts` y `demoAccountGate.ts`
  (bloqueo de SmartMatch, turnos disponibles, contratos, facturación, invitaciones, Network y plataforma para cuentas
  solo-demo); la sesión se reevalúa en cada petición (`app_mfa_session_policy`).
- **Pruebas:** `scripts/verifyMfaPasskeys.ts` (autenticador por software, 67 comprobaciones (más 26 de verifyPr357Corrections): PK01–PK31, PK-DEV, AP01–AP06,
  RE00–RE04, BS01–BS05, SR01–SR03, DM01–DM14 y DM07b); `scripts/verifyMfaPasskeysNegative.ts` (7 controles negativos);
  `tests/mfaPasskeys3bp.test.ts` (RE05, PK14, PK15, puerta demo). CI: pasos nuevos en PG16 y un trabajo PG18.
- **Desviación a decidir por GPT (RE01/RE03):** al conceder un rol privilegiado, la sesión sin segundo factor no se
  revoca: queda bloqueada (403 `MFA_STEP_UP_REQUIRED`) mientras `MFA_ENFORCEMENT=on`. Revocarla desde un trigger
  cerraba la sesión también con MFA apagado y rompió la CI (151, comprobación 17); RE00 lo cubre ahora.
- **Desviación a decidir por GPT:** SR01 tal como está escrito (< 200 ms para cada una de 500 respuestas simultáneas)
  no lo cumple ni un servidor vacío en el runner de 2 núcleos. Se comprueba < 200 ms (p95) para 50 simultáneas y se
  informa la cifra de 500 junto a la referencia sin base de datos.
- **Revisión propia (16-dic, 11:00 AST):**
  - avisos de correo exactos para las llaves: añadida, pendiente de aprobación o quitada (antes decía «se desactivó
    la verificación»), y el código de alta menciona la llave de acceso, no la app;
  - aviso también en el alta forzada;
  - máximo 20 dispositivos reconocidos activos por cuenta y limpieza periódica de los caducados (PK-DEV).
- **Requisito heredado de 3B-3 (cerrado con alcance parcial):** antes de activar las passkeys obligatorias y antes
  del lanzamiento comercial debe pasar la prueba positiva completa de recuperación con una cuenta demo: E1b, E1c(a),
  E1d, E1e y el panel de Resend. Antes hace falta O-3B3-1: registrar el motivo de los 400 del `confirm`.
  REC-PASO2-1 sigue abierto.
- **Hallazgos GPT B, C y D sobre `8635033` (17-dic):**
  - **B, el aprobador debe usar su segundo factor:** reproducido y corregido. Las operaciones de aprobador exigen una
    verificación reciente **con llave anclada**; nueva columna `sessions.mfa_verified_method`.
  - **C, la auditoría de una autoaprobación rechazada se conservaba mal:** reproducido y corregido. Las funciones
    devuelven el rechazo en vez de hacer `RAISE`.
  - **D:** documentado en `docs/3BP-CONDICIONES-ACTIVACION.md` §4.
  - `verifyPr357GptFindings.ts`: 0/5 en `8635033` y 5/5 con la corrección.
  - **A** sigue condicionado a TOTP apagado y a cero cuentas con TOTP activo.
  - **SR01** es una prueba de laboratorio; no demuestra el objetivo de rendimiento.
- **Entrega final de DUET incorporada (17-dic):** parches 0001–0007 de los auditores A y B. Corrigen M1–M5, B-R1,
  B-R1b, B-R2, C-B5 y V-1. Se fusionó `main` (PR #360) sin conflictos.
  - Resultados (PG16): 26/26, 67/67, 7/7, 18/18, 4/4 y 1177/1177.
  - Las 8 condiciones están en `docs/3BP-CONDICIONES-ACTIVACION.md`, entre ellas TOTP apagado y TOTP activos en 0
    antes de activar.
  - Nueva variable `AUTH_PERSISTENT_LIMITS`, apagada por defecto.
  - Los demás hallazgos de GPT siguen abiertos hasta demostrar su resolución.
- **Pendiente:** revisión de GPT y DUET; designar aprobadores y segunda persona de recuperación; clasificar cuentas y
  organizaciones demo (las existentes no pueden pasar a demo con la regla actual: requiere un procedimiento de
  superusuario aparte); `ACTIVATION_BASE_URL` y 3B-3 a la espera de Rafa. B-004 y REC-PASO2-1 siguen abiertos.

## 2026-12-16 (19:23 →) — N5E · migración 218 (compatibilidad de la 213 con PostgreSQL 16 y 17), rama integracion/network-backend
- Autorizado por Rafa (19:23): reservar 218 (#361, solo documentación; aviso en #358), migración aditiva, evaluación de menor
  privilegio, validación en 16/17/18 con y sin Passkeys 217, CI completa, revisión independiente y procedimiento de recuperación.
  No autorizado: retirar PostgreSQL 16, desactivar comprobaciones, revertir Passkeys, fusionar, desplegar, I1–I4.
- 218: SECURITY DEFINER en app_network_decision_audit_required (mismo rol que en 18), sin privilegios nuevos; verificador
  verifyNetworkAuditTrigger218 (8/8 en 16.15, 17.12 y 18.7, con control negativo). Verificadores 212–216 revierten la 218
  antes que la 216 y la reaplican donde prueban su fase sin la 216.
- Guía §3: recuperación por código primero, esquema conservado; nunca revertir la 217.
- Siguiente: esperar la aprobación de Rafa (cierre técnico de N5E).

## 2026-12-16 (10:08 →) — N5E · Integración y validación de ETNARA Network (L1–L7 y G1), rama integracion/network-backend
- Autorizado por Rafa (10:08): solo L1–L7 y G1. Sin fusión, despliegue, cambios en Railway, Cloudflare o producción,
  respaldos, interruptores ni los 2 cambios pendientes del servicio de respaldo. Ramas congeladas intactas. No I1–I4.
- G1: Issue #358 (coordinación con la Auditoría Maestra) y petición de respuesta en #349 (cbf3105c caduca el 12-ene-2027).
- L1: rama de integración = main 768ba19 + cadena hasta 0470a87; conflictos en src/app.ts resueltos conservando main entero
  (+ networkRoutes). PR #359 en borrador contra main.
- L2: vitest.config.ts excluye dist (1175 → 1150 pruebas, 192 archivos fuente intactos); checkTestSources; trabajo
  validate-backend-pg18 (PostgreSQL 16 se conserva). La CI oficial destapó que N5C no actualizó la lista exacta del
  verificador 197 (13 → 16 rutas): corregido.
- L3/L4: scripts/n5e/servidorE2E.ts (backend real local con datos ficticios), simulacrosMigracion.ts, aplicarMigraciones.ts;
  indicador GET /platform/network/job-status (solo Central) y verifyNetworkJobStatusN5E.ts.
- L6: docs/network/N5E_INTEGRACION.md (despliegue en bloque, reversión y evidencia, dependencias con 217, indicador,
  vigilancia, lista de cuidadoras evaluada sin implementar, requisitos legales); aviso «staging es producción».
- Siguiente: L7 (revisión independiente sobre los commits finales y CI oficial) y detenerse.

## 2026-12-14 — 3B-1 · R-07, IC-1, IC-3 y caducidades del segundo factor (rama claude/3b1-r07-ic1-ic3, PR en borrador)

- Autorizado por Rafa (14-dic, 20:25 AST). PR en borrador sobre b429367. Sin merge, despliegue, migraciones, variables
  ni activación de MFA.
- **R-07:** el código de correo se reserva en una transacción corta y se envía **después del COMMIT**. El envío lleva
  un tiempo límite de 10 s y un `Idempotency-Key` de Resend. Las respuestas se clasifican:
  - **sent** (aceptado);
  - **rejected:** 4xx y 429; se libera la reserva solo si el hash sigue siendo el mismo, y se responde `503`;
  - **ambiguous:** 5xx, tiempo agotado, conexión cortada o `409 concurrent`; se reintenta una vez con la misma clave
    y, si no se confirma, se responde `200` con `emailDelivery: "unconfirmed"`;
  - **mismatch:** `409 invalid_idempotent_request`; no se reintenta y se registra `IDEMPOTENCY_MISMATCH`.

  El código se deriva (HMAC con una subclave de `MFA_ENCRYPTION_KEY`) de la cuenta y su caducidad. Así un reenvío
  dentro de los 60 s repite exactamente el mismo correo, que Resend no duplica. Solo se guarda su hash, como antes.
- **IC-1:** el código de recuperación solo se comprueba al empezar el cambio de app y se gasta al confirmar, en la
  misma transacción que cambia la app. `/auth/mfa/replace/confirm` exige ahora `recoveryCode`.
- **IC-3:** nueva variable `MFA_PILOT_USER_IDS`, que por defecto está vacía (nadie puede inscribirse). Responde
  `403 MFA_ENROLLMENT_NOT_OPEN` en `/me/mfa/enroll/start` y `/confirm`. `GET /me/mfa` añade `available` y
  `enrollmentOpen`.
- **Caducidades:**
  - reto de inscripción, o de cambio de app tras un código de recuperación válido: 10 min;
  - reto de verificación: 5 min;
  - secreto pendiente: 10 min (antes 15);
  - código del correo: 10 min.
- **Mismo tiempo límite e idempotencia** en el restablecimiento de contraseña, las invitaciones y los avisos de MFA.
- **Desviación del diseño:** no se reutiliza el secreto pendiente entre inicios. Un secreto iniciado por otra persona
  que conociera la contraseña podría acabar en manos del dueño. M28 comprueba 1 correo y 1 código válido, y que el
  secreto pendiente es el devuelto al último inicio.
- **Pruebas:**
  - `scripts/verifyMfaEmailReservation.ts`: 27/27 (M23–M49);
  - `--keyless` (MFA inactivo, como producción): 5/5;
  - `verifyMfaLogin`: 22/22;
  - `tests/resendDelivery3b1.test.ts`;
  - `npm test` completo.

  **Controles negativos**, cada uno falla como debe:
  - enviar dentro de la transacción → falla M23;
  - liberar sin la condición del hash → falla M29;
  - quitar el `Idempotency-Key` → fallan M25, M30 y M32;
  - gastar el código de recuperación al empezar → fallan M37 y M39.
- **Siguiente paso:** revisión de GPT y validación de DUET. Después, la D-11 de Rafa. Reversión: revertir el PR o
  volver al despliegue `9d584609` (sin migración).

## 2026-12-15 (21:26 →) — N5P · privacidad de las horas exactas de reportes y avisos (rama claude/n5p-network-privacidad-horas, sobre N5C ae96112)
- Autorizado por Rafa (21:26): N5C congelado (backend #354 `ae96112`, frontend #352 `2087776`); reservar la 216 (comprobado: libre en 350 ramas remotas) e implementar solo esta solución. Sin merge ni despliegue; no N5D ni N5E.
- Migración 216:
  - aviso de retención por reportes a la organización diferido a las ventanas de 07:00 y 17:00 (hora de la ventana), con cola protegida y entrega idempotente;
  - retención inmediata sin cambios;
  - aviso inmediato a Central, uno por oferta mientras no se lea;
  - listas de reportes de Central (212 y 214) redefinidas con la misma firma para dar solo la fecha (orden y cursor incluidos); la de 198 retirada de app_runtime.
- Sin cambios en 198 ni en el contrato de la API. Código: solo la llamada a la entrega en la tarea periódica (tolerante a la ausencia de la 216). Reversión: `ops/216…rollback.sql` (entrega lo pendiente una vez y restaura el texto exacto de 212 y 214); la de 215 se niega con la 216 aplicada.
- Detalle, evaluación de inferencia, despliegue y reversión: `docs/network/PRIVACIDAD_HORAS_REPORTES.md`.
- Revisión independiente: APROBADO CON OBSERVACIONES; corregido: la entrega va primero y por separado (también con Network apagado), aviso en el registro si la tarea está apagada y hay vencidos, condición previa NETWORK_JOB=on, sin interruptor para saltarse el diferimiento, el reporte que retiene avisa siempre a Central, cursores antiguos repiten sin saltar, orden con índice por fecha, prueba de las únicas vías que crean una retención por reportes, documento completado.
- Pruebas: 216 18/18; 198 67/67; 212 36/36 y 214 35/35 (sin la 216); 213 11/11; 215 31/31 (con la 216); `npm test` 1080/1080; arranque con app_runtime 8/8; manifiesto y guardia de prefijos OK.

## 2026-12-15 (20:15 →) — N5C · liberación individual, pausa voluntaria y reanudación por la organización (rama claude/n5c-network-liberacion-pausa, sobre N5B b2e603b)
- Autorizado por Rafa (20:15): solo N5C con D1–D8 y condiciones. N5B congelado (backend `b2e603b`, frontend `919adc4`). Sin merge, despliegue ni cambios en producción, staging, respaldos o interruptores. No N5D ni N5E. No se interviene en la Auditoría Maestra; Issue #349 sigue siendo dependencia de despliegue.
- Migración 215 (libre en las ramas remotas a 15-dic), commit `68a7a49` (+ diseño `a452947`):
  - D1: `ORGANIZATION` en `network_offers_paused_reason_check` (198 sin tocar).
  - Liberar (`app_network_org_release`): solo ACCEPTED, cualquier estado de la oferta, nunca HIRED; usa `app_network_end_application(CLOSED)` de 198 (borra los vínculos de credenciales, no la Wallet; el contacto deja de leerse; la plaza se libera). No toca otras solicitudes.
  - Pausar (`app_network_org_pause`): solo PUBLISHED; con selecciones vigentes → `NETWORK_OFFER_HAS_SELECTIONS`. Las aceptadas quedan en espera; no se amplía ningún plazo.
  - Reanudar (`app_network_org_resume_v2`): vigencia, organización activa con Network, identidad, límite de activas; si el umbral de reportes está alcanzado queda en `REPORTS`.
  - Retenciones: Central (PAUSE) y reportes sustituyen la pausa voluntaria; la organización nunca sustituye una retención.
  - Avisos a cuidadoras sin duplicar (`notify_once`); historial `network_org_decisions` de solo adición con RLS forzada; límite técnico 10 pausas/reanudaciones por oferta y hora (429).
  - La cuidadora solo recibe la categoría (`app_network_cg_releases`), nunca la nota.
  - Auditoría de Central: fuente `ORGANIZATION`; capacidad `orgDecisions`.
  - Reversión `ops/215…rollback.sql` (se niega con pausas voluntarias vigentes; restaura 214/212 exactas; conserva el historial). 214 se niega con 215 aplicada.
- Revisión independiente R1: APROBADO CON OBSERVACIONES. Corregido en `9b221d3`: la pausa voluntaria sigue debajo de una retención de Central o por reportes (al levantarla vuelve a la pausa de la organización; disparador `network_offers_keep_org_pause`; la reversión lo comprueba); una oferta vencida no se retiene por reportes; avisos sin duplicar según el más reciente; liberar exige `confirm: true`; nota medida en caracteres; el código funciona sin la 215 (lista de la cuidadora y reanudación de 198).
- Pruebas (PostgreSQL 18.7 local, datos ficticios), tras R1: 215 31/31; 212 36/36; 213 11/11; 214 35/35; N1 67/67; `npm test` 1080/1080; manifiesto (275 funciones) y guardia de prefijos OK.
- Requisito obligatorio antes de la apertura privada registrado: `docs/network/PRIVACIDAD_HORAS_REPORTES.md` (propuesta separada, sin tocar N1; la 216 solo si Rafa la aprueba).

## 2026-12-15 (18:16 →) — N5B · avisos de identidad, paginación, motivos por categoría y cursor (rama claude/n5b-network-avisos-paginacion, sobre N5A 4261bd4)
- Autorizado por Rafa (18:16): solo N5B, en ramas aisladas sobre N5A, PostgreSQL 18 local, datos ficticios y PR en borrador. N5A cerrado y congelado (PR #352 y ETNARAMVP #350 sin tocar). Sin merge, despliegue ni cambios en producción, staging, respaldos o interruptores. No N5C, N5D ni N5E.
- Numeración: 214 libre (comprobado en las 349 ramas remotas). Se usa para N5B. Propuesta para N5C: 215.
- Commit `322eff9`, migración 214:
  - A5: `network_identity_expiry_alerts` (clave primaria verificación + umbral D30/D7/EXPIRED); `app_network_identity_expiry_tick_at(p_now)` interno y `app_network_identity_expiry_tick()` (con SHIFT_BOARD) en la tarea periódica; `app_platform_network_identity_expiring(days)`. Días en la fecha de Puerto Rico.
  - A6: `app_platform_network_offers_page` y `app_platform_network_reports_page` (cursor fecha con microsegundos + id); la lista anterior sin límite sigue igual.
  - Motivos: `_v3` con categoría y nota (≤200; obligatoria en OTRO) que envuelven a las `_v2` (la fase 2 sigue exigiendo el registro).
  - Nombres: `app_network_admin_reason` redefinida (única función de 212 que cambia): palabra corriente en minúscula o al inicio de frase no es nombre; en mayúscula a media frase o como par nombre+apellido, sí. Toda la plataforma (no revela quién reportó). La palabra va en HINT → `word` en la respuesta.
  - Auditoría: `app_platform_network_audit_v2` con asOf (hora real de cada fila ≤ asOf) y `app_platform_network_audit_count` (detección de filas tardías). La clave «solo el día» es oferta + día + ordinal (como en 212).
  - Reversión `ops/214…rollback.sql` (restaura el texto exacto de 212, conserva tablas y avisos). `ops/213…rollback.sql` se niega con 214 aplicada; los verificadores de 212 y 213 revierten 214 primero.
- Revisión independiente R2: NO APROBADO (2 importantes, 5 menores). Corregido en el commit siguiente:
  - I-1: asOf solo de los últimos 30 minutos (ruta y base; si no, 409 NETWORK_AUDIT_CURSOR_EXPIRED) y clave «solo el día» de nuevo oferta+día+ordinal: ya no se puede deducir la hora oculta de una retención por reportes.
  - I-2: lista de palabras corrientes solo con palabras de diccionario; sin excepción de inicio de frase (una palabra corriente solo pasa en minúscula); par nombre+apellido en cualquier orden y con guion; comparación sin acentos.
  - M-1 (límite de 500 tras excluir las ya avisadas; sin Central activa no se registra), M-2 (categoría solo si es admitida para esa decisión), M-3 (la tarea periódica no falla sin la 214), M-4 (acentos). M-5 queda como riesgo residual.
- Cierre condicionado de N5B (Rafa, 15-dic 19:35), corregido:
  1. Nombres en motivos sin oráculo del registro: el filtro ya no consulta cuidadoras ni residentes (198 se llama sin organización). Regla fija: palabra de 3+ letras con mayúscula a media frase, salvo lista fija (ETNARA, meses, días, siglas) o municipio completo. Categoría NAME con la palabra escrita; el mensaje dice «parece un nombre propio». Límite: una palabra en minúscula o al inicio de frase pasa.
  2. Avisos por destinatario (`audience`): la organización recibe el de 30 días (198, una vez) y el de 7 días aunque no haya nadie activo en Central; Central recibe los suyos cuando vuelva a haber alguien. La lista de Central muestra los avisos de ambos.
  3. Retenciones «solo el día» incluidas por FECHA respecto de asOf: ninguna variación de asOf dentro del día cambia el resultado (prueba B6g). La caducidad de 30 min queda como defensa adicional.
- Pruebas: 214 35/35; 212 36/36; 213 11/11; N1 67/67; `npm test` 1080/1080; manifiesto y guardia de prefijos OK.
- Fuera de N5B (N1 congelado, requiere autorización): 198 avisa a la organización en el momento de la retención por reportes y avisa a Central con la hora de cada reporte; esas horas exactas existen fuera de la auditoría.
- Riesgos residuales: ver el informe final de N5B.

## 2026-12-14 (21:21 →) — N5A · auditoría administrativa de ETNARA Network (rama claude/n5a-network-auditoria, apilada sobre N1 84aeac1)

- Autorizado por Rafa (21:21): implementar N5A y N5A+ (A1, A2, A3, A8, A9 y A10) en rama aislada, con PostgreSQL 18 local, datos ficticios y PR en borrador.
- Límites de la autorización: N1 sigue congelado (198 sin tocar). Sin merge, despliegue ni cambios en producción, staging, respaldos o interruptores. El despliegue depende del Issue #349.
- Numeración: reserva de 212–214 registrada en el PR de documentación #351.
- Commits:
  - **4d5f448, fase 1 (migración 212):**
    - registro `network_admin_decisions` de solo adición, con triggers contra UPDATE, DELETE y TRUNCATE (también para el dueño de las tablas), RLS forzada y sin permisos para app_runtime;
    - funciones `_v2` que envuelven a las de 198 en la misma transacción, con motivo de 10–300 caracteres sin datos de contacto, salud ni nombres de cuidadoras registradas en la plataforma (no solo de quienes reportaron, para que el rechazo no revele quién reportó);
    - funciones `_legacy` solo para la transición;
    - lecturas `offers_v2` (A9), `offer` (A10), `reports_v2` y `audit` (A3, cuatro fuentes con cursor exacto al microsegundo, sin eventos de cuidadoras ni de quien reportó);
    - motivo y bloque en `network_offer_reports`, inalterables y sin borrado;
    - verificador 36/36.
  - **6603e06, fase 2 (migración 213):**
    - retira el permiso de las funciones de decisión de 198 y de las `_legacy`;
    - trigger que exige motivo y trigger diferido en `network_events` que exige el registro de cada decisión de Central (misma transacción, actor, tipo y oferta, y nunca más eventos que decisiones);
    - rutas con motivo y versión obligatorios; sin código de transición;
    - verificador 11/11. El verificador de N1 se adaptó: ahora envía motivo y versión.
- Pruebas:
  - 212: 36/36 en fase 1 y en fase 2. 213: 11/11.
  - N1 (`verifyNetworkOffers198`): 67/67 en las dos fases. Tiene un fallo intermitente PREEXISTENTE (`users_phone_key`, teléfonos ficticios aleatorios repetidos), que también aparece en N1 sin cambios (1 de cada 6 ejecuciones); no se corrigió porque N1 está congelado.
  - `npm test`: 1080/1080.
  - Reversión ordinaria y reaplicación con la misma huella de la evidencia; concurrencia real; atomicidad ante un fallo forzado.
- Revisión independiente R2: APROBADO CON OBSERVACIONES (2 importantes y 5 menores), corregidas. La primera verificación de esas correcciones encontró 2 regresiones importantes y 1 menor (cursor rechazado por la ruta; rechazo de nombres que delataba a quien reportó; trigger diferido sin oferta ni conteo), corregidas con prueba: paginación completa con límite 1 y nombre de una cuidadora ajena. La paginación con límite 1 detectó además que las claves de identidad (`:V`/`:R`) también se rechazaban; corregido.
- Riesgos residuales:
  - (a) Un superusuario puede desactivar triggers. No es una vía operativa; se propone una alerta en N5E.
  - (b) El cursor no muestra filas confirmadas más tarde con un instante anterior (transacciones largas) ni retenciones por reportes de hoy (ordenadas a medianoche) a quien ya está paginando: aparecen al recargar desde el principio.
  - (c) Un nombre que nadie registró en un motivo no se puede detectar: la interfaz lo advierte y oculta lo que detecta.
- Siguiente paso: la decisión de Rafa. No empezar N5B, N5C, N5D ni N5E sin autorización.

## 2026-12-13 — 211 · la limpieza de Web Push vuelve a funcionar (rama claude/push-limpieza-motivo, PR en borrador)

- Autorizado por Rafa (13-dic): PR en borrador con migración, regresión y separación de los mensajes de error. Sin merge, despliegue, consultas a producción ni cambios de infraestructura.
- Causa (registros de producción, solo lectura): «PUSH_TICK failed {code 23514}» cada 15 min desde el 10-dic 23:51 UTC, sin despliegue desde el 9-dic. Cadencia de 15 min = la limpieza, no el envío (que corre cada 5 s). app_push_cleanup (146) registra el motivo 'INACTIVE_30_DAYS', que incumple push_subscription_events.reason ~ '^[A-Z_]{3,40}$'; en cuanto un teléfono pasa 30 días sin uso, toda la limpieza se deshace. Reproducido en base desechable.
- 211: el motivo pasa a 'INACTIVE_THIRTY_DAYS' (no se afloja la restricción). Rollback: ops/211_push_cleanup_inactive_reason.rollback.sql (restaura el defecto).
- push.worker.ts: envío y limpieza en bloques separados; un fallo de limpieza se registra como «PUSH_CLEANUP failed» y no impide enviar.
- Pruebas: verifyPushNotifications 106/106 (nuevas S24 permisos al enviar con teléfonos que la limpieza no borró, S25 limpieza completa con 20.000 entregas antiguas, S26 registro separado; S20 reaplica 211). Control negativo scripts/ci/pushCleanupMutationControl.sh 3/3. Compatibilidad con 199, 210 y Cloudflare Fase 0 combinadas: 107/107, privilegios 23/23, MFA 22/22 (conflicto trivial con #346 en el verificador: conservar ambas líneas).
- Siguiente paso: aprobación de Rafa; tras desplegar, comprobar en registros que aparece «PUSH_CLEANUP {…}» y desaparece el error.
## 2026-12-12 — 200 · DUET-B-007: ponches retrodatados ya no llegan a nómina (rama claude/duet-b007-ponches-nomina, sin merge)

- Pedido por Rafa («Inicia correcciones», auditoría integral Duet). Corrige el bloqueante DUET-B-007 y los ligados C9.05, DUET-A-013 y el matiz de B-009. Sin despliegue, sin producción.
- Entrada: ventana en el servidor (no antes de 2 h del inicio programado, no después del fin; un ponche sin conexión que llega más de 12 h después del fin se rechaza); solo el método CAREGIVER_SESSION. Una visita sin conexión no avisa a la familia.
- 200: la hoja de horas paga solo dentro del turno ±15 min (hora real en actual_check_in_at/actual_check_out_at); si se recortó más de 30 min avisa a revisión (TIMESHEET_NEEDS_REVIEW) y audita TIMESHEET_CLAMPED_TO_SCHEDULE. CHECK NOT VALID: aprobado ≤ registrado o ≤ real. app_complete_shift_after_own_checkout cierra el turno tras la salida (antes RLS dejaba turnos terminados en in_progress).
- Revisión: aprobar más que lo registrado exige que no supere lo real y que apruebe otra persona. Facturación usa LEAST(aprobado, registrado). Cierre de nómina excluye turnos cancelados o cerrados sin servicio. Supervisor: no puede corregir su propia visita; exige asignación aceptada/pendiente y elegibilidad.
- Centro de operaciones: alerta para visitas con solo entrada sin conexión. Fixtures de verifyCheckOutFlow/FinanceFoundation/FinanceServicesRates ajustados (ya no se puede fichar días antes). Nuevo scripts/verifyDuetB007.ts (CI ambos modos). Rollback ops/200_*.rollback.sql (restaura la función de la 114).
- v2 tras la verificación del auditor A (VERIF-A): el CHECK ya no deja pasar hojas sin hora real (las pendientes de antes de la 200 se aprueban como máximo a lo registrado); aprobar exige hora real (APPROVED_EXCEEDS_RECORDED si no hay); la factura de la hoja y el total facturado del cierre de nómina se topan a lo registrado; no se puede cerrar una visita antes del inicio programado (409 CHECK_OUT_BEFORE_SHIFT_START, también la corrección de supervisión; la entrada de supervisión respeta la ventana de 2 h). El rollback borra la fila 200 de schema_migrations. Fixtures ajustados: Gate7Journey, ProductionHotfix, IndependentPractice164, SelfDeclared161 (mueven el inicio al pasado antes de la salida) y BillingF22 (hora real en hojas aprobadas por encima de lo registrado).
- v3 (parche 0003): el listado de hojas muestra y suma lo facturado con el mismo tope que el cierre de nómina (billCapped exportado desde timesheets.service y usado en listado, vista previa y cierre), para que ninguna pantalla muestre un importe distinto al que se cobra en hojas aprobadas antes de la 200.

## 2026-12-12 — DUET-B-004 · segundo factor (TOTP) y login de tiempo constante (rama claude/duet-b004-mfa-login, PR en borrador)

- Pedido por Rafa («Inicia correcciones», auditoría integral Duet). Sin merge, despliegue, Railway, Cloudflare ni Hetzner.
- Migración 199 (user_mfa, mfa_recovery_codes, mfa_challenges, RLS forzada). Login con contraseña correcta → desafío de 5 min (nunca sesión) para cuentas con segundo factor o, con MFA_ENFORCEMENT=on, para plataforma y ORGANIZATION_ADMIN. Bloqueo por cuenta del código en PostgreSQL (5 fallos, 15 min, ×2 hasta 24 h). 10 códigos de recuperación. Secreto AES-256-GCM (MFA_ENCRYPTION_KEY).
- A-001 (hash ficticio real), A-005 (rehash tras login). A-002/B-003 los corrige el PR #344, que esta rama incluye por merge desde el 12-12 (B-004 se cierra solo con ambos desplegados y MFA_ENFORCEMENT=on).
- Prueba del correo antes de añadir una app (verificación A, O-1); avisos por correo; IP en las sesiones del segundo factor; cambio de app con un código de recuperación (teléfono perdido, sin SQL).
- Verificación A v3: SQL de soporte por casos, con set_config y comprobación de filas que aborta antes del COMMIT (O-14, O-15); el cambio de app y el SQL 2 cierran las sesiones anteriores (O-16).
- Pruebas: suite 1123/1123; scripts/verifyMfaLogin.ts 22/22 con relleno de 10.500 peticiones y sin él. Detalle, orden de despliegue y procedimiento de desbloqueo: docs/security/mfa-b004-second-factor.md.
- Supervisores: opcional (decisión de Rafa, 12-12). Siguiente paso: nueva verificación del auditor A y aprobación de Rafa.

## 2026-12-12 — Cloudflare Fase 0 · H13, H14, H17, H18, H19, H20 (rama claude/cf-fase0-borde-ip-limites, PR en revisión)

- Autorizado por Rafa (12 dic, 16:14 UTC): desarrollo y pruebas aisladas de la Fase 0 de la auditoría de Cloudflare. Sin merge, despliegue, variables de Railway, DNS ni Cloudflare. Seguimiento: registro maestro de seguridad (CF-H13…CF-H20).
- IP del cliente explícita (src/security/clientIp.ts): CF-Connecting-IP solo con cabecera secreta válida; si no, la IP más a la derecha de X-Forwarded-For que no sea interna; si no, la del socket. Ningún código usa req.ip (prueba de guardia).
- Cabecera secreta X-Etnara-Origin (src/security/originVerification.ts): ORIGIN_VERIFY_MODE off (defecto) / report / enforce; 1–2 secretos para rotar; comparación en tiempo constante; la cabecera se borra antes de las rutas; /health y /health/db quedan fuera.
- Límites (auth.rateLimit.ts): reserva síncrona antes de comprobar la contraseña (concurrencia); login 5 por cuenta+IP, 10 por cuenta (no aplica a pares cuenta+IP con login correcto en 30 días), 50 por IP; reset 5 por dirección+IP (como antes), 10 por dirección, 20 por IP; confirmación 5 por token, 20 por IP. Un éxito no cuenta.
- CORS (src/security/cors.ts): siempre https://app.etnaracare.com; ALLOWED_ORIGIN solo añade origins https exactos; Vary: Origin. Se quitó etnara-care.github.io.
- /health/db: HEALTH_DB_TOKEN opcional (Bearer); sin él, igual que antes. Antes de definirlo, el monitor de disponibilidad debe enviar el token.
- Pruebas: suite 1121/1121, tsc y build OK; nuevas: clientIp, originVerification, authRateLimit, edgeSecurityHttp (app real por HTTP), noReqIp.
## 2026-12-12 — 210 · la revocación de accesos se propaga (rama claude/duet-b008-revocacion, PR borrador; auditoría Duet DUET-B-008/B-028, A-003, A-006)

- Pedido por Rafa («Inicia correcciones») tras la auditoría integral. Sin merge, despliegue ni producción.
- 210: app_is_establishment_admin / app_is_any_establishment_admin exigen además que la persona conserve rol de gestión (ORGANIZATION_ADMIN/SUPERVISOR o membresía de cuidadora activa con rol interno SUPERVISOR/ADMIN). Disparadores: quitar rol o desactivar cuidadora archiva su administración de hogar; la membresía de organización se revoca si ya no queda rol, cuidadora activa ni vínculo familiar activo (y se reactiva al reactivar); turnos futuros que solo cubría una cuidadora desactivada generan aviso SHIFT_COVERAGE_LOST sin tocar asignaciones; auditoría ESTABLISHMENT_ADMIN_GRANTED/REVOKED, STAFF_ROLE_GRANTED/REMOVED, MEMBERSHIP_REVOKED/REACTIVATED, MEMBER_DEACTIVATED.
- Rutas nuevas: POST …/establishments/:id/administrators/:membershipId/revoke (gestión, con motivo) y POST …/team/members/:membershipId/deactivate (solo administración, con motivo; no a sí misma ni a la última administradora). Operaciones, la lista de turnos, el resumen de cobertura y el agente de cobertura cuentan como cubierto solo lo aceptado por cuidadora activa.
- Relleno al aplicar: archiva administraciones de hogar sin rol y revoca membresías huérfanas de excuidadoras/familiares (auditado con motivo backfill_210). Rollback: ops/210_privilege_revocation_propagation.rollback.sql (los datos cambiados quedan y se ven en audit_log).
- Pruebas: scripts/verifyPrivilegeRevocation.ts 5/22 en main → 22/22 con 210; unitarias 186 archivos / 1053; batería completa del CI repetida en local en verde. 12-dic (revisión del auditor B, O-1): la lista de turnos, el resumen de cobertura y el agente de cobertura tampoco cuentan como cubierto un turno futuro sin cuidadora activa (el agente recomienda reasignarlo a mano). Pruebas antiguas ajustadas a la 210: administradoras de hogar de prueba con rol de supervisión (lo que ya exigía la API) y, para la persona retirada, 403 de no miembro donde antes esperaban 404. Falta interfaz en ETNARAMVP para las dos rutas nuevas.

## 2026-12-08 — 196 · ningún consentimiento sin documento publicado (rama claude/196-legales-publicados, sobre la 195)

- Pedido por Rafa: no completar el registro ni aceptar consentimientos si el documento legal no está publicado. 196 añade published_url (https) a caregiver_legal_document_versions y el CHECK «aprobada ⇒ publicada»; como TODA aceptación exige la versión vigente aprobada, ninguna puede aceptarse sin documento publicado (registro, alta desde cuenta, novedades, cartera). app_caregiver_approved_legal_url(kind) da la dirección; las rutas legal-versions la devuelven (termsUrl, privacyUrl, marketingUrl).
- Falla cerrada si ya hubiera versiones aprobadas (hoy ninguna). Pruebas: 190 59/59, 194 30/30, 192 60/60, 193 63/63, rollback 196 y 195 4/4, unitarias 1056, manifiesto +1 función, guardia de exportaciones OK.
- Foto de perfil: documentada en el backlog como mejora futura (PERFIL-PRO-FOTO), sin implementar.

## 2026-12-08 — 195 · disponibilidad de 21 franjas (rama claude/195-disponibilidad-21-franjas, PR en revisión)

- Pedido por Rafa: la rejilla tiene 21 franjas (mañana/tarde/noche × 7) y el límite de la 190 era 14. La 195 solo redefine app_caregiver_profile_child_limit() con el mismo cuerpo y límite 21 para caregiver_availability_slots (experiencia sigue en 20). Validación del backend: 21.
- Pruebas: verificador 190 58/58 (D2/D4/D5 con 21, HTTP y disparador directo); rollback 195 4/4 (vuelve a 14; se niega si alguien tiene >14 salvo confirmación); 194 29/29; unitarias 1056; manifiesto sin cambios.
- Nadie fuera del dueño lee la disponibilidad: no afecta SmartMatch, Hogares, Independientes ni agencias. Debe desplegarse ANTES del frontend #324 (que ya permite 21).

## 2026-12-08 — 194 desplegada (PR #317, `d90e33f`, despliegue `c0a213bb`): auditoría posterior PASS

- preDeploy aplicó solo la 194 (comprobación final falla-cerrada OK); app_runtime restringido; readiness 336 tablas / 226 funciones; salud 200; 0 5xx; p95 ≤ 26 ms.
- Interruptores apagados (legal-versions 404; rutas nuevas 401 sin sesión; purga sin definir = off). PITR activo; 11 respaldos de volumen; 5 respaldos cifrados intactos.
- Detalle: docs/operations/backup-recovery-rollforward.md §8.10. Frontend #324 pendiente de autorización (su merge despliega GitHub Pages).
- Pendientes de activación sin cambios: legales, Turnstile, purga, antivirus, pendientes PR 1–3b.

## 2026-12-07 (19:19–) — 194 · PR 4 registro y perfil profesional: desarrollo autorizado (rama claude/194-perfil-profesional-interfaz)

- Rafa fusionó #316 y autorizó el desarrollo del PR 4 con P1–P6. Todo apagado; sin merge, despliegue ni activación; sin costos ni infraestructura.
- 194: interruptor CAREGIVER_PROFILE_EXISTING (apagado, independiente de CAREGIVER_PROFILE_SIGNUP); origen EXISTING_ACCOUNT; `contact_phone` privado, opcional, no único (separado de users.phone); preferencias P3 (care_settings, employment_types, availability_periods, emergency_shifts, open_to_opportunities) privadas y sin lectores fuera de la exportación (comprobación final); funciones app_caregiver_profile_create_existing, app_caregiver_export_my_data (formato etnara-caregiver-export/1, audit CAREGIVER_DATA_EXPORTED), app_caregiver_signup_purge.
- Rutas: GET /me/professional-profile/status, GET …/legal-versions, POST /me/professional-profile, GET …/export (5/h por persona). Purga con CAREGIVER_SIGNUP_PURGE_JOB=off por defecto.
- Pruebas: verifier 194 29/29 dos veces; rollback 194 4/4; unitarias 16 (suite 1056). Réplica completa del CI, secuencial en base limpia: 136 pasos, 132 OK. Fallos corregidos: guardia de exportaciones (lista revisada de exportaciones personales: requireAuth + withUserContext + app_caregiver_export_my_data; control negativo falla), G2 de la 193 (admite solo la exportación propia). Fallos previos ajenos al PR: X4/U7 de la 193 usaban la fecha UTC y fallan de 20:00 a 24:00 hora de PR también en main → ahora usan app_wallet_today(); 63/63. 191: carrera al borrar su base (pasa 46/46 al repetir, también en main). «HTTP and RLS (seeded demo)»: falla solo en local, conocido.
- Auditoría: docs/security/caregiver-profile-194-security-audit.md.
- Frontend: ETNARAMVP rama claude/pr4-registro-perfil-profesional.

## 2026-12-07 (15:38–) — Cierre del PR 3b aprobado; plan del PR 4 en revisión

- Rafa aprobó el cierre del PR 3b y autorizó el merge del PR #316 si es solo documentación, sin conflictos y con CI en verde. Solo documentación y sin conflictos: confirmado. CI: GitHub Actions en «Major Outage» desde ~19:30 UTC; ninguna ejecución nueva (ni el push de main 056e35b ni el PR #316). No se fusiona hasta que el CI pase.
- Plan técnico y visual del PR 4 (registro y perfil profesional) en Claude Docs: https://claude.ai/artifact/2VcmRCVK1wrzYYiAtgHr2s — implementación NO autorizada; sin interruptores ni infraestructura.

## 2026-12-07 (15:21–) — 193 desplegada en producción (PR #315): auditoría posterior

- Merge `056e35b` hecho por Rafa. Despliegue `4d49e0fd` SUCCESS; `OK: 193_caregiver_wallet_org_verification.sql` con su comprobación final superada.
- app_runtime sin superusuario ni BYPASSRLS, 0 tablas propias; 192 tablas, 185 con RLS; readiness 336 permisos y 223 funciones, ninguno faltante. Rutas nuevas protegidas (401 sin sesión).
- Interruptores apagados: legal-versions 404; la 193 exigió al aplicarse que todo estuviera apagado y ninguna organización tuviera CARTERA_VERIFICACION.
- Salud: 0 5xx; base 4/500 conexiones, 0 bloqueos; PITR activo; 11 respaldos de volumen; 4 respaldos cifrados intactos (verificación de solo lectura posterior, servicio temporal eliminado con aprobación).
- Evidencia: docs/operations/backup-recovery-rollforward.md §8.8.
- Sin autorizar: activar CAREGIVER_WALLET_VERIFICATION, CARTERA_VERIFICACION ni ningún otro interruptor; PR 4. Pendientes obligatorios antes de activar: docs/security/caregiver-wallet-sharing-privacy-and-links.md §4.

## 2026-12-07 (13:28–14:00) — 193 · preparación previa al merge del PR #315

- CI de `5570618` en verde y sin conflictos con main (`ba1af14`, merge de #314 desplegado: solo documentación).
- Producción: 3 servicios en línea, 0 errores 5xx en 6 h, base sana (3/500 conexiones), PITR activo, 11 respaldos de volumen, nada pendiente.
- Respaldo cifrado `pg_dump/20261207T174906Z/` PASS (190/190 tablas, 188 migraciones, última 192); los 3 anteriores intactos antes y después; servicio temporal eliminado con aprobación de Rafa. Evidencia: docs/operations/backup-recovery-rollforward.md §8.7.
- Interruptores apagados: `/caregiver-signup/legal-versions` 404 en producción; ningún despliegue con código desde la 192 (cuya comprobación final exigió todo apagado); la 193 no está aplicada.
- Riesgos residuales registrados como pendientes obligatorios antes de activar: docs/security/caregiver-wallet-sharing-privacy-and-links.md §4 y backlog.
- PR #315 en Ready for review. Merge, despliegue y activación NO autorizados. PR 4 no iniciado.

## 2026-12-07 (12:01–) — 193 · revisión de Rafa antes de aprobar el PR #315

- Rendimiento: el motor lee los interruptores (CAREGIVER_WALLET, CAREGIVER_WALLET_VERIFICATION, CARTERA_VERIFICACION) en la consulta que ya hacía (app_org_is_independent), sin ida y vuelta extra ni caché. Apagado → 0 llamadas a la cartera (medido con pg_stat_user_functions: P1 y P3); encendido y con la credencial de la agencia → 0; encendido y necesaria → 1 por evaluación (P2). Las funciones de la base siguen comprobándolo todo.
- Suplentes de hogares: la sustitución evaluaba la elegibilidad en vivo (una verificación invalidada nunca habilita), pero NO guardaba la base de la nueva asignación → ahora la guarda (D1). Los ponches de hogares no reevalúan la elegibilidad → nueva app_wallet_shift_basis_blocked: en la ENTRADA, si la asignación se apoyó en una verificación con fraude confirmado, impedimento legal o vencida, solo se acepta si la persona es elegible por otra vía (409 ATTENDANCE_WALLET_VERIFICATION_BLOCKED). Sin base guardada no cambia nada (U11). Revocación y cambio de credencial no frenan lo existente (D1).
- Avisos: tipo nuevo WALLET_VERIFICATION_EXISTING_BLOCKED (fraude o impedimento legal) separado de WALLET_VERIFICATION_ASSIGNMENTS_AFFECTED (revocación y demás); ambos con NOT EXISTS (uno por persona, tipo y verificación). Detalle identificable: GET /organizations/:orgId/wallet-verifications/:verificationId/affected-assignments (app_wallet_org_affected_assignments; solo personal autorizado; sin datos del documento).
- Guardia S1 de la 191: lista exacta por archivo y por función, solo en forma de llamada public.<función>(…): eligibility (eligibility_basis, assignment_basis_honored), assignments y residentAssignments (record_assignment_basis), attendance (shift_basis_blocked, nueva). Auditoría en la base (G1/G2): app_runtime ejecuta exactamente las funciones de la cartera del manifiesto; solo funciones app_wallet_* leen las tablas de la 193; ninguna vista ni política ajena.
- Pruebas: verifier 193 63/63 (nuevas P1–P3, G1–G2, U1–U11, W1–W4, K4); control negativo del freno de ponches (4 fallan saboteado); guardia S1 saboteada falla; 191 46/46; unitarias 22 (suite 1036+4). Réplica del CI completa, SECUENCIAL y en base limpia: ver PR.

## 2026-12-07 (10:30) — 193 ETNARA Perfil Profesional · PR 3b: verificación documental por la organización (rama claude/193-verificacion-organizacion; PR en borrador)

- Autorización de Rafa (7-dic 09:48): D1-A, D2, D3 doble interruptor, D4 independientes fuera, D5 reverificar ante cualquier cambio. Todo apagado; sin merge, despliegue ni activación.
- 193: interruptor CAREGIVER_WALLET_VERIFICATION (apagado) y opción CARTERA_VERIFICACION (bloqueada en INDEPENDENT_PROVIDER por disparador). Tablas caregiver_wallet_org_verifications (kind ORGANIZATION_DOCUMENT_REVIEW, decisión, motivo de rechazo cerrado, notas privadas, quién, copia de los datos y del archivo verificados, invalidación con motivo, blocks_existing solo para fraude o impedimento legal; una abierta por concesión) y assignment_wallet_basis (base de cada asignación). RLS forzada, sin privilegios directos para app_runtime. 16 funciones SECURITY DEFINER; 8 públicas. Disparadores: revocar la concesión, cambiar la credencial y cambiar o borrar el archivo invalidan; fin de relación laboral y cierre de cuenta llegan por la revocación de la 192. Invalidar marca worker_eligibility como pendiente y avisa a la administración si había asignaciones futuras que dependían de ella. Ninguna función de migraciones anteriores se redefine.
- Backend: eligibility.service consulta la cartera SOLO si un requisito sigue sin cumplirse y la organización no es independiente (OK_WALLET_VERIFIED / OK_ASSIGNMENT_WALLET_BASIS, source "wallet"); con todo apagado el resultado es idéntico. assignments guarda la base; el inicio del turno la usa (D1). walletVerification.service + 5 rutas; aviso WALLET_VERIFICATION_NOTICE en cada respuesta; Central no muestra la opción a independientes.
- Pruebas: verifyCaregiverWalletVerification193 42/42 dos veces (control negativo incluido); tests/walletVerification193.test.ts 18; manifiesto regenerado (+8 funciones). Réplica local del CI: ver resultado en el PR.
- Siguiente: CI del PR en verde y auditoría a Rafa. Bloqueantes de activación: antivirus y aprobaciones legales.

## 2026-12-07 (08:44) — 192 desplegada en producción (PR #313): auditoría posterior GO

- Limpieza previa: servicio temporal `etnara-tmp-pgdump-respaldo` eliminado con aprobación de Rafa; no quedan servicios ni volúmenes temporales, variables compartidas ni cambios pendientes.
- Merge `f7a5fe2` (cabeza `c92f118`) hecho por Rafa. Despliegue `2ff3d368` SUCCESS. preDeploy `OK: 192_caregiver_wallet_sharing_consent.sql`, con su comprobación final que falla cerrada superada (interruptores apagados, WALLET_SHARING sin aprobar, Ley 300 y antecedentes apagados).
- app_runtime: sin superusuario ni BYPASSRLS, 0 tablas propias; 190 tablas públicas, 183 con RLS. Readiness: 336 permisos de tabla y 213 funciones, ninguno faltante. /health/db 200; almacenamiento de fotos PASS.
- Interruptores apagados: legal-versions 404; rutas de la cartera exigen sesión (401) y, con sesión, responden NOT_AVAILABLE por CAREGIVER_WALLET=false. Tráfico sin 5xx; base sana; PITR y 11 respaldos de volumen intactos; respaldo `pg_dump/20261207T112909Z/` PASS.
- Agencias, independientes y hogares: la 192 no cambia ninguna política ni función existente. Solo añade disparadores en user_roles, organization_memberships y organization_worker_memberships que actúan sobre tablas de la cartera (vacías mientras esté apagada). CI completo en main en verde (verificadores de agencias, independientes y hogares).
- Sigue sin autorizar: PR 3b; encender CAREGIVER_WALLET, CAREGIVER_WALLET_JOB, CAREGIVER_PROFILE_SIGNUP, SHIFT_BOARD; aprobar WALLET_SHARING; Ley 300 y antecedentes. Bloqueantes de activación: antivirus y aprobaciones legales.

## 2026-12-07 (07:10–07:35) — 192 · verificaciones previas al merge del PR #313

- Producción estable: backend 1ccabc11 (be1dfc0) SUCCESS, sin 5xx; base sana (2/500 conexiones, CPU casi nula, sin bloqueos). PITR activo y 11 respaldos de volumen intactos.
- 192 libre: solo existe en la rama del PR (312 ramas revisadas). PR al día con main (0 por detrás) y sin conflictos.
- Carga del monitoreo de revocación (verificador X10): p50 2,4 ms y p95 5 ms por comprobación; máximo 4/s por descarga; peor caso con 8 descargas ≈ 32 tx/s ≈ 1,6 % del pool de 10.
- Respaldo cifrado `pg_dump/20261207T112909Z/` PASS (188/188 tablas, 187 migraciones, última 191). Respaldos anteriores intactos antes y después (ops/backup/verificar_respaldos_previos.sh). Evidencia en docs/operations/backup-recovery-rollforward.md §8.5.
- Pendiente: eliminar el servicio temporal `etnara-tmp-pgdump-respaldo` (la aprobación en Railway quedó rechazada; el servicio está detenido).
- PR #313 en Ready for review. Merge NO autorizado.

## 2026-12-07 (05:15) — 192 · opción B aprobada: descarga de documentos compartidos a través del backend

- Rafa aprobó la opción B. Las organizaciones ya no reciben URLs firmadas ni claves: la ruta /download-url se eliminó y la nueva es GET /organizations/:orgId/workers/:workerId/shared-credentials/:grantId/download (walletSharedStream.ts + walletStreamGuard.ts + walletDownloadLimiter.ts; objectStorage.openPrivateObjectStream).
- 192: app_wallet_org_issue_download devuelve al backend file_id, storage_key, tamaño y sha256 (se recrea con DROP por el cambio de tipo; auditoría con delivery=backend_stream). Nueva app_wallet_org_download_allowed (comprobación completa sin registrar) que el backend repite cada ≤250 ms durante el envío. Tope en la base de 60 descargas por persona y hora (WALLET_DOWNLOAD_RATE_LIMIT, 429). Índice parcial para ese conteo.
- Streaming con búfer acotado (medido 192–256 KiB por transmisión con archivos de 8 MiB). El último fragmento se retiene hasta verificar sha256 y una comprobación final. Sin caché: no-store, no-cache, private, max-age=0, Pragma, Expires, nosniff, CSP sandbox, no-referrer. Cupos de 2 por persona y 8 por proceso (429 WALLET_DOWNLOAD_BUSY); 120 s máximo; se corta S3 si el cliente se va.
- Costo: salida de servicio de Railway a $0.05/GB (los buckets no cobran salida). Estimado ≈ $0,08/mes en piloto y ≈ $2,25/mes con 50 organizaciones (≈ $22,50 si todos los archivos fueran de 10 MB). Detalle en docs/security/caregiver-wallet-sharing-privacy-and-links.md §2.
- Nombre profesional visible: se mantiene, sujeto a aprobación legal. Antivirus y aprobaciones legales siguen siendo bloqueantes.
- Pruebas: verifyCaregiverWalletSharing192 59/59 tres veces seguidas. Nuevas: D5–D7 (streaming, sin caché, sin URL), S3, X3 (4 simultáneas íntegras), X4 (cupo 429), X5 (revocar a mitad corta), X6, X7 (cupos liberados), X8 (memoria), X9 (tope 60/h). X2 corregida: compara con el fin real de la revocación. Rollback 192 4/4; 191 46/46; rollback 191 4/4; 190 58/58; suite 1018; tsc; manifiesto (+app_wallet_org_download_allowed).
- Sigue sin autorizar: merge, despliegue, Railway, interruptores, PR 3b.

## 2026-12-06 (22:34) — 192 · ajustes pedidos por Rafa antes del merge del PR #313

- Organización suspendida (status) o archivada (archived_at): ningún acceso. Ver, descargar, conceder y autorizar se niegan con WALLET_ORG_INACTIVE (app_wallet_org_operational dentro de app_wallet_org_actor_role y comprobación explícita en cada función). Se bloquea sin revocar: al reactivarla vuelve lo concedido. La organización desaparece de la lista para compartir.
- Fin de la relación laboral = REVOCACIÓN (antes era suspensión). Disparador AFTER UPDATE OF status OR DELETE en organization_worker_memberships (solo añade un disparador nuevo; no cambia nada existente). Motivo WORK_RELATIONSHIP_ENDED, actor SYSTEM, avisado. Reactivar no devuelve nada; hace falta conceder de nuevo con el consentimiento vigente.
- Registro de accesos con nombre profesional: caregiver_wallet_org_viewers.professional_name obligatorio (lo registra la administración; sin correo, enlaces ni marcado); copia en caregiver_wallet_events.actor_name en cada vista y descarga; GET /me/wallet/access-log devuelve actorName, organización, rol, acción y fecha, nunca el correo. Corregir el nombre queda auditado (CAREGIVER_WALLET_VIEWER_RENAMED) y no cambia los accesos pasados. Evaluación de privacidad: docs/security/caregiver-wallet-sharing-privacy-and-links.md §1.
- Enlaces: mecanismo SIN cambios. Opciones evaluadas (A vigencia 15 s; B descarga a través del backend, recomendada; C cambiar la clave del objeto; D token de un solo uso) en el mismo documento, §2. Pendiente de decisión de Rafa.
- Bloqueantes de activación (antivirus y aprobaciones legales) documentados en el mismo documento, §3, y en el backlog.
- Pruebas: verifyCaregiverWalletSharing192 49/49 (nuevas: V0, T4, R8, R8b, R8c, O1, O2, X2 con 12 carreras revocación ↔ descarga; R12 ajustada); rollback 192 4/4; 191 46/46; rollback 191 4/4; 190 58/58; suite 1012 pruebas; tsc; manifiesto al día.
- Sigue sin autorizar: merge, despliegue, Railway, interruptores, PR 3b.

## 2026-12-06 — 192 ETNARA Perfil Profesional · PR 3a: consentimiento, acceso de la organización y revocación (rama claude/192-cartera-consentimiento; PR en borrador)

- Estado previo: PR #312 (191) fusionado por Rafa y desplegado en producción (despliegue 1ccabc11, main be1dfc0; 191 aplicada; readiness OK; PITR y respaldos intactos). CAREGIVER_WALLET y CAREGIVER_WALLET_JOB APAGADOS.
- Decisiones de Rafa (6-dic, 21:04): PR 3 dividido en 3a y 3b; dos alcances (METADATA = solo datos, DOCUMENT = datos y documento); acceso SOLO para administración y supervisión expresamente autorizadas; revocación inmediata sin tocar membresías ni cancelar turnos; conservar evidencia histórica pero no usarla para nuevas asignaciones tras revocar (aplica a la revisión de 3b; 3a no crea verificaciones ni toca la elegibilidad); aviso al conceder y al revocar; Ley 300 y antecedentes apagados hasta aprobación legal; trazabilidad completa; todo apagado; sin costos nuevos.
- 192: caregiver_wallet_grants (credencial × organización × periodo, alcance, versión del consentimiento, revocación con motivo CAREGIVER/SCOPE_CHANGED/ACCOUNT_CLOSURE/CREDENTIAL_DELETED; restablecer crea fila nueva; sin FK a la credencial para conservar la evidencia); caregiver_wallet_org_viewers (patrón 151: solo ORGANIZATION_ADMIN autoriza a administración o supervisión activa de la misma organización; perder rol o membresía revoca y nunca se restaura sola); caregiver_legal_document_versions WALLET_SHARING '2026-12-borrador' SIN aprobación (conceder exige la versión vigente y aprobada → hoy imposible); caregiver_wallet_events + organization_id, actor_role y eventos GRANT_CREATED/GRANT_REVOKED/ORG_VIEWED/ORG_DOWNLOADED; avisos WALLET_GRANT_CREATED/REVOKED (administración activa + supervisión autorizada, sin tipo de credencial) y WALLET_VIEWER_GRANTED/REVOKED (a la persona). Disparadores: borrar la credencial y pedir el cierre revocan; terminar la relación laboral REVOCA (ajuste del 6-dic 22:34; antes suspendía). 19 funciones nuevas SECURITY DEFINER con search_path fijo; ninguna función ni política existente cambia; las tablas de la cartera siguen sin rama de organización (las organizaciones solo leen por funciones). Comprobación final que falla cerrada (interruptores, aprobación legal, Ley 300).
- Backend: src/modules/caregiverWallet/walletSharing.{service,routes}.ts. Cuidador: GET/POST /me/wallet/grants, DELETE /me/wallet/grants/:grantId, DELETE /me/wallet/grants?organizationId=, GET /me/wallet/access-log (consultar, registro y revocar funcionan con la cartera apagada; conceder no). Organización: GET /organizations/:orgId/workers/:workerId/shared-credentials[/:grantId/download-url] (URL 60 s attachment, solo versión vigente), GET/POST /organizations/:orgId/wallet-viewers. Resúmenes de los 4 avisos en notifications.service. Esquemas en caregiverWallet.validation.ts. Manifiesto de permisos regenerado (+10 funciones).
- Pruebas: verifyCaregiverWalletSharing192 42/42 (control negativo: con la comprobación de persona autorizada saboteada fallan matriz, no gestoras y plataforma); rollback 192 4/4; verifyCaregiverWallet191 46/46 (I6 y S1 ajustados: I6 mira solo las 6 tablas de la 191; S1 admite el contexto de organización únicamente en walletSharing.service y sin leer tablas de la cartera); rollback 191 4/4; verifyCaregiverIdentity190 58/58; tests/walletSharing192.test.ts + suite 181 archivos/984 pruebas; tsc y build. Réplica local del CI completo: 132 pasos, 131 OK; el único fallo es el previo y ajeno a la 192 («HTTP and RLS verifications (seeded demo)» → verifyDefaultCareEventTypes como app_runtime, igual en main local; en GitHub pasa).
- No autorizado: merge, despliegue, aplicar 192 en producción, encender CAREGIVER_WALLET/CAREGIVER_WALLET_JOB, aprobar WALLET_SHARING, Ley 300 o antecedentes, empezar el PR 3b.
- Siguiente: CI del PR en verde, auditoría a Rafa y esperar su autorización.

## 2026-12-06 — 191 ETNARA Perfil Profesional · PR 2: cartera de credenciales del cuidador (PR #312 fusionado y desplegado el 6-dic-2026)

- Plan aprobado por Rafa el 6-dic-2026 con condiciones: CAREGIVER_WALLET apagado; avisos a 60/30/7 días y al vencer (app + correo sin datos sensibles); cierre de cuenta con 30 días de gracia; vigente + 2 versiones; 30 credenciales, 100 MB y 20 subidas diarias; cartera gratuita; Ley 300 y antecedentes restringidos y sujetos a aprobación legal; validación de archivos. Exigencia: ninguna ruta existente puede dar a una agencia documentos de la cartera sin consentimiento, sin depender del interruptor.
- Hallazgo que cambió el diseño: hoy credentials/documents/document_versions/stored_files son visibles para toda organización con membresía activa (credentials_worker_scope, stored_files_professional_read) y 8 funciones SECURITY DEFINER las leen saltándose RLS (descarga de la agencia, avisos de vencimiento a administradores, revisión, familia). Reusar esas tablas habría exigido reescribir todas esas funciones. Por eso la cartera vive en TABLAS PROPIAS (caregiver_wallet_credentials/_files/_events, caregiver_credential_alerts, caregiver_wallet_deletion_queue, caregiver_account_closures): RLS forzada solo del dueño (app_profile_owner_worker_id), app_runtime solo lee (nunca storage_key), toda escritura por funciones SECURITY DEFINER con candado por cuidador. Ninguna política, función ni tabla existente se modifica salvo columnas de catálogo en credential_types y la fila/CHECK de platform_feature_switches. Compartir con organizaciones = PR 3.
- 191: credential_types.wallet_enabled/wallet_sensitivity/wallet_requires_expiry (LEY_300 y BACKGROUND_CHECK restricted, vencimiento obligatorio, APAGADOS; INTERNAL_TRAINING apagado). Interruptor CAREGIVER_WALLET apagado (fila con fecha fija para que revertir y reaplicar sea idéntico). Archivos en wallet/<worker>/<credential>/<file>.
- Backend: src/modules/caregiverWallet (validation, walletFileInspection, service, routes, walletJob). Rutas /me/wallet, /me/wallet/credential-types, /me/wallet/credentials[/:id][/files], /me/wallet/files/:id[/download-url], /me/account-closure (GET/DELETE siempre; el resto 404 con la cartera apagada; el interruptor se comprueba antes de leer el cuerpo). Inspección: firma real, PDF con contenido activo/ofuscado/comprimido/cifrado rechazado, tope de descompresión, imágenes reescritas como JPEG sin metadatos, nombre limpio. Descarga: URL de 60 s attachment (objectStorage acepta opciones; por defecto igual que antes). Correo de vencimiento genérico. Tarea CAREGIVER_WALLET_JOB (off por defecto): avisos, subidas colgadas, cola de borrado, cierres vencidos.
- Cierre de cuenta: requiere contraseña y que no haya membresías ni relaciones familiares activas; cierra sesiones y push al instante; durante la gracia la persona puede entrar y cancelar (la cartera responde 409); a los 30 días borra cartera (salvo retención) y perfil 190, desactiva y anonimiza el acceso; workers se conserva si hubo relación con alguna organización; auditoría intacta.
- Pruebas: verifyCaregiverWallet191 46/46 (control negativo: con una política saboteada fallan las 5 de aislamiento), rollback 191 4/4 (con platform_feature_switches como tabla de referencia), negativa de la reversión con datos comprobada a mano, tests/caregiverWallet191.test.ts 18, suite 180 archivos/971 pruebas, build. Réplica local del CI completo (130 pasos): 191 y rollback 191 OK; verifyCaregiverIdentity190 ajustado (daba por hecho exactamente 2 interruptores) y de nuevo 58/58; «HTTP and RLS verifications (seeded demo)» falla en local en verifyDefaultCareEventTypes (app_runtime, 500 al crear agencia) IGUAL con el código de main → falla previa del entorno local, no de la 191 (en GitHub el CI de main pasó); pendiente de investigar aparte.
- Auditoría del 6-dic (tras integrar main con #311): el cierre de cuenta también se bloquea con una relación laboral activa (organization_worker_memberships) aunque la cuenta no sea miembro de la organización; al completar el cierre se borran los avisos de la cartera de su bandeja y el tipo de credencial del detalle de la auditoría. Introspección: 23 funciones app_wallet_* con dueño postgres, search_path fijo, sin SQL dinámico y sin EXECUTE para PUBLIC; app_runtime solo SELECT (sin storage_key, worker_id de archivos ni detail); ninguna política, función ni vista existente lee la cartera. Protección pendiente contra archivos maliciosos: docs/security/caregiver-wallet-file-protection.md.
- No autorizado: merge, despliegue, encender CAREGIVER_WALLET o CAREGIVER_WALLET_JOB, aprobar Ley 300/antecedentes, PR 3.

## 2026-12-06 — Cierre del PR 1 (190): respaldo cifrado, simulacro PITR y despliegue en producción

- Simulacro PITR aislado (RTO 3 min 29 s, paridad total, amcheck 0 errores) y respaldo lógico cifrado con restauración verificada (pg_dump/20261206T170749Z en etnara-prod-backups, PASS 175/175 tablas). Script auditado añadido: ops/backup/pgdump_cifrado.sh (SHA-256 fe2ebf54…84a5). Servicio temporal y volúmenes del simulacro/huérfano eliminados.
- PR #310 fusionado por Rafa (f680b41); despliegue 9e402134 SUCCESS; 190 aplicada en preDeploy; DB_RUNTIME_READINESS ready:true; /health/db 200; /caregiver-signup/legal-versions 404 (interruptor apagado); CI de main success.
- Interruptores CAREGIVER_PROFILE_SIGNUP y SHIFT_BOARD siguen APAGADOS. Pendientes de seguridad antes de encender el registro: docs/ETNARA_BACKLOG.md (PERFIL-PRO-190).
- Evidencia completa: docs/operations/backup-recovery-rollforward.md §8. Requisito nuevo del tablón (identidad verificada del publicador, municipio, direcciones protegidas) documentado en el plan para la fase SHIFT_BOARD; fuera de los PR 1–5.
- Siguiente: plan técnico del PR 2 (cartera de credenciales) para aprobación de Rafa. No implementar sin autorización.

## 2026-12-05 — 190 ETNARA Perfil Profesional · PR 1: identidad y autorregistro gratuito (rama claude/190-perfil-profesional-identidad; PR en borrador)
- Alcance aprobado por Rafa (5-dic): cuenta gratuita de cuidador sin invitación ni organización, una sola identidad, correo verificado obligatorio, un municipio de residencia y hasta 10 preferidos, perfil profesional, experiencia autodeclarada y disponibilidad, Turnstile obligatorio, consentimiento comercial separado y apagado por defecto, aislamiento completo de las organizaciones. Precisiones: apagar el registro no corta el acceso de quien ya se registró; versiones legales validadas en el servidor; límites seguros ante concurrencia; metadatos de credenciales pendientes para el PR 3 (no implementado).
- Número reservado: 190 (main iba por la 186; ninguna rama abierta usa 187–299; Connect usa 300–302). Hogares puede seguir usando 187–189.
- 190: platform_feature_switches (CAREGIVER_PROFILE_SIGNUP y SHIFT_BOARD, apagados; sin permisos para app_runtime, lectura por app_platform_feature_enabled), caregiver_legal_document_versions (TERMS/PRIVACY/MARKETING sembradas «2026-12-borrador» SIN aprobación; app_caregiver_approved_legal_version devuelve NULL sin aprobación), caregiver_signup_requests (solo hash del token, 24 h, huella HMAC del origen; sin permisos para app_runtime), app_caregiver_signup_request (DISABLED/THROTTLED/EXISTING/NEW; 3 por correo, 10 por origen y 300 globales por hora; bloqueo por correo) y app_caregiver_signup_complete (crea SOLO users + workers + perfil + preferencias; nunca organizaciones, membresías ni roles; unique_violation → ACCOUNT_EXISTS). worker_professional_profiles, worker_experience_entries (autodeclarada, máx. 20), caregiver_preferences (máx. 10 municipios por CHECK; consentimiento comercial validado por disparador contra la versión aprobada) y caregiver_availability_slots (máx. 14): RLS forzada solo el dueño (app_profile_owner_worker_id); permisos por columna; disparador que bloquea la fila del perfil antes de contar. Validadores de municipios con EXECUTE para app_runtime (los CHECK los evalúan con sus permisos).
- Backend: src/modules/caregiverProfile (validation, turnstile, caregiverSignup.service, caregiverProfile.service, routes). Rutas públicas GET /caregiver-signup/legal-versions, POST /caregiver-signup/request (responde 200 al instante y trabaja después; trampa; Turnstile; 503 sin TURNSTILE_SECRET_KEY o CAREGIVER_SIGNUP_HMAC_SECRET), POST /caregiver-signup/complete; con el interruptor apagado, 404 NOT_AVAILABLE. /me/professional-profile, /me/experience, /me/preferences con withUserContext y sin consultar el interruptor. Correos nuevos en email.service (verificación y «ya tienes cuenta»). env: TURNSTILE_SECRET_KEY, CAREGIVER_SIGNUP_HMAC_SECRET (opcionales). Manifiesto de privilegios regenerado. CI: verifyCaregiverIdentity190 y verifyMigrationRollback 190.
- Pruebas: verifyCaregiverIdentity190 58/58, rollback 190 4/4, tests/caregiverIdentity190.test.ts 20, suite completa del backend y réplica local del CI completo (ver PR).
- Sin fusionar, desplegar, migrar en producción, tocar Railway ni encender interruptores. Siguiente: revisión de Rafa del PR 1; no empezar PR 2–5 sin aprobación.

## 2026-11-28 — Hogares F6 actualizado sobre main (F0–F5, 180 y body-parser en producción; sin migración)
- Recorrido F6 14/14 con la corrección de F5 (presentes solo con entrada confirmada). Procedimientos al día: integración hecha; Hogar Demo permanente como propuesta de procedimiento definitivo (sección 2), nada ejecutado.

## 2026-11-26 — Hogares F6: ensayo integral en entorno aislado (rama claude/hogares-f6, apilada sobre claude/177-hogares-f5; PR en borrador; sin migración)
- scripts/verifyResidentialWalkthroughF6.ts: recorrido completo por la API real con la operación representativa de D9 en una base desechable (Central, establecimiento, 6 habitaciones y 12 camas, 10 residentes, 15 empleados, plantillas de día, tarde y noche, semanas publicadas y aceptadas, asignaciones, sustitución bloqueada y completada, ponches dentro, fuera, sin conexión y manual, acceso por persona, actividades, familia según D5, informes, panel, Central con Hogar Demo excluido y regresión de agencia). 14/14.
- docs/HOGARES_F6_PROCEDIMIENTOS_PRODUCCION.md: integración secuencial, creación y carga de Hogar Demo, recorrido desde el iPhone por los tres roles, regresión de agencias e independientes y criterios de cierre. Nada ejecutado en producción.

## 2026-11-26 — 177 Hogares F5: informes y portales (rama claude/177-hogares-f5, apilada sobre claude/176-hogares-f3; PR en borrador)
- Decisiones de Rafa (26-nov): en un hogar la conversación familiar es SOLO con la administración; el informe de asistencia usa un rango libre de 1 a 31 días; el hallazgo de RLS de la familia se cierra en hogares dentro de la 177 (agencias e independientes, en una corrección aparte).
- 177: app_worker_messaging_window falsa en hogares (fuera de hogares idéntica a la 132); app_platform_residential_active_residents (solo un número, solo ETNARA central, solo hogares); app_residential_family_only() y políticas RESTRICTIVE residential_family_deny en credentials, shifts, assignments, workers, organization_worker_memberships, worker_unavailability_periods, establishment_worker_assignments, establishment_settings y establishment_technical_rooms, y residential_family_own_user en users. Quien además tiene otro rol o una membresía de empleado activa conserva sus permisos. app_family_activity_authors da a la familia solo nombre y puesto del autor de las actividades de su familiar.
- Servicios: informe de asistencia por rango (mismo cálculo que la semana de F4; validadas y pendientes separadas), informe de asignaciones, panel completo (ocupación siempre; asistencia con HOGAR_PONCHES; asignaciones con HOGAR_ASIGNACIONES), family-shifts vacío en hogares, hogar y habitación en /me/care-recipients (solo hogares), campos traducibles en el historial familiar (aditivo), centro operacional sin turnos de la habitación técnica, Central con residentes activos únicos y alerta al pasar de 10 (Hogar Demo fuera).
- Pruebas: verifyResidentialPortals177 20/20, rollback 177 4/4, tests/residentialPortals177.test.ts 8. La comprobación A6 de verifyResidentialAssignments176 se actualizó a la decisión de mensajes.

## 2026-11-26 — 176 Hogares F3: asignaciones de residentes y sustituciones (rama claude/176-hogares-f3, apilada sobre claude/173-hogares-f4; PR en borrador)
- 176: shift_resident_assignments (periodos por turno, persona y residente; origen assignment/redistribution/substitution; solo se cierra, una vez, nunca hacia atrás; no se borra), shift_substitutions (solo inserción; motivo por categoría unplanned_absence/operational/schedule_change/other y nota ≤ 300, sin datos de salud; advertencia de disponibilidad confirmada; transferencias y sin cobertura), shift_coverage_alerts (motivo obligatorio; se resuelve una vez).
- Acceso: cero residentes sin asignación; con asignación, exactamente los asignados mientras el periodo está activo (API y RLS). Redistribuir, sustituir, trasladar o cancelar cierra y abre a la misma hora efectiva: nunca dos accesos a la vez. El trigger de care_recipients cierra los periodos al trasladar o desactivar (solo hogares). Eventos de cuidado: en hogares aceptan solo residentes asignados ahora, sin visita. Mensajes: solo durante la asignación.
- Sustitución (app_residential_substitute_shift, atómica): bloqueos no anulables (elegibilidad y credenciales, mismo puesto interno, autorización en el establecimiento, solape real con coberturas recortadas, ya asignada, turno terminado o cancelado); disponibilidad declarada = advertencia que se confirma; parcial (la original conserva su asignación y sus ponches) o completa antes del inicio; transferencia total o selectiva a varias personas (si el destino ya atiende al residente, su periodo continúa); aviso a ambas personas; nueva versión y publicación de la semana del calendario. Con HOGAR_CALENDARIO o HOGAR_ASIGNACIONES apagado: 403 RESIDENTIAL_SUBSTITUTION_NOT_AVAILABLE.
- Horas: weekAttendance y app_attendance_my_shifts usan la cobertura recortada; los ponches nunca se modifican y las horas no se duplican.
- Pruebas: verifyResidentialAssignments176 22/22, rollback 176, tests/residentialAssignments176.test.ts 14.

## 2026-11-26 — 173–175 Hogares F4: ponches, QR y geocerca (rama claude/173-hogares-f4, apilada sobre claude/172-hogares-f2; PR en borrador)
- 173 códigos semanales: attendance_codes (solo metadatos: semana, versión, vigencia, transición, revocación), attendance_code_events, attendance_code_attempts. El QR y el código de 6 dígitos se derivan con HMAC-SHA256 de ATTENDANCE_CODE_SECRET (fuera de la base, con identificador de clave) y nunca se guardan. Rige el lunes 00:00 AST, disponible 72 h antes, transición 0–12 h solo para cerrar sesiones abiertas con él; revocar es inmediato, prevalece y crea la versión siguiente.
- 174 ponches: attendance_punches (hora del servidor siempre; sin conexión, además la declarada; ubicación, origen, código y validación inicial; sin columnas de coordenadas: estado, distancia redondeada a 10 m y precisión) y attendance_geo_consents (propio, versionado, revocable). CHECKs: sin conexión nunca validado; validado solo en línea con código vigente/transición, dentro y sin marcas; transición solo para salir; manual de la administración con motivo, nunca para sí misma. Solo anexos.
- 175 revisión: attendance_policies (versionadas), attendance_reviews (con motivo, en bloque, solo anexos, nunca sobre ponches propios), attendance_correction_requests (aprobar crea un ponche manual justificado y el original queda «no reconocido»), attendance_alerts (fuera del perímetro, reincidencia 3 en 7 días, sesión de 16 h, intentos bloqueados; avisos sin datos personales).
- Límite de intentos: 5 fallidos por persona y 30 por establecimiento cada 15 min → 429 y alerta. Descargas del QR: 20 por establecimiento cada 24 h, sin caché, cada una en el historial.
- Rutas /organizations/:id/residential/attendance/* detrás de HOGAR_PONCHES (apagado). Trabajo programado cada 15 min (ATTENDANCE_JOB, solo hogares con el interruptor). Sin ATTENDANCE_CODE_SECRET: 503 ATTENDANCE_UNAVAILABLE.
- Pruebas: verifyResidentialAttendance173 31/31, rollback 173/174/175 4/4 cada una, tests/residentialAttendance173.test.ts 18.
- Sin fusionar, desplegar ni migrar. Producción necesitará ATTENDANCE_CODE_SECRET (variable de Railway, con autorización) antes de encender HOGAR_PONCHES.

## 2026-11-26 — 172 Hogares F2: calendario semanal (rama claude/172-hogares-f2, apilada sobre claude/171-hogares-f1; PR en borrador)
- Migración 172: schedule_templates (+ slots), schedule_weeks, schedule_week_shifts (borradores, no son turnos), schedule_week_publications (versionadas, solo añadir). Guardas SECURITY DEFINER (modalidad, establecimiento abierto, entrada publicada, dentro de la semana); RLS solo administración del hogar; política notifications_insert_schedule_week (avisos generales sin residente).
- Publicar crea turnos reales en la habitación técnica del establecimiento y asigna con assignWorkerToShiftInTransaction (elegibilidad y solape sin cambios; aviso SHIFT_ASSIGNMENT_PENDING). Republicar cancela los turnos de las entradas quitadas. La tabla shifts no cambia.
- Plantillas (día ISO, hora, duración 15–1440, rol, plazas), copiar semana, horas por persona y por día local (Puerto Rico UTC−4; turnos nocturnos repartidos), avisos de solape y duplicado. Rutas /organizations/:id/residential/schedule/* detrás de HOGAR_CALENDARIO (apagado).
- Turnos: room_id de la habitación técnica sale null en listShifts, listMyShifts, getShift, crear, editar y cancelar; establishment_name presenta el turno «del establecimiento».
- verifyResidential171Rollback ahora usa solo migraciones ≤171 (antes copiaba también las posteriores).
- verifyGatePathNormalization: en una agencia las rutas /residential/… cuentan como cerradas con 403 MODALITY_NOT_AVAILABLE (las cierra residentialGate antes del interruptor), como ya hacía G8.3; el 404 con el interruptor apagado en un hogar lo exige verifyResidentialSchedule172.
- Pruebas: verifyResidentialSchedule172 28/28, rollback 172 4/4, tests/residentialSchedule172.test.ts, npm test 856/856, manifiesto regenerado; los 90 verificadores de la CI en una base como la de la CI (bootstrap doble): 90/90.
- Sin fusionar, desplegar ni migrar. F2 queda en borrador hasta validar F1 en producción.

## 2026-11-26 — Hogares F1: preparación final (rama claude/171-hogares-f1, PR #282 en borrador)
- Actualizada sobre main 9d7e541 (F0 + F0.1, #286): contiene todas sus correcciones.
- Nuevo scripts/verifyResidential171Rollback.ts (en la CI): la 171 sobre datos de la 170; la reversión sin datos de personas deja el esquema y los datos idénticos a la 170; volver a aplicar es idempotente; con datos de personas la reversión se niega. 8/8.
- Regresión local: 171 53/53, horas del personal 18/18, 170 40/40, gate 170 20/20, rutas 19/19, 160 41/41, 163 29/29, 164, roles, Gate 7 y Finanzas sin fallos.

## 2026-11-25 — Hogares F0.1: «Horas del personal» sin facturación (rama claude/170b-hogares-f0-1, PR borrador)
- Decisión de Rafa (opción A, 25-nov 17:21): en un hogar se conservan registro, aprobación y exportación de horas, tarifa de PAGO del personal y pago ESTIMADO; nunca tarifa de facturación, facturación a familias, deducciones, contribuciones ni nómina.
- Sin migración. La modalidad la decide la base (app_org_is_residential de la organización de la sesión).
- PUT /financial-rates: en un hogar una tarifa de facturación distinta de 0 → 409 RESIDENTIAL_BILLING_NOT_AVAILABLE; solo pago → se guarda con facturación 0 (columna NOT NULL intacta). En agencias la tarifa de facturación sigue obligatoria (400 INVALID_FINANCIAL_RATE_REQUEST si falta).
- Lecturas en hogares (tarifas, horas, resumen, vista previa, cierre y lista de periodos): la facturación sale null; al aprobar horas solo se exige la tarifa de pago (facturación 0); el cierre guarda facturación 0, también de hojas antiguas.
- Revisión GPT (25-nov 19:58): el resumen del periodo agrupa por membresía (antes por nombre: dos personas con el mismo nombre, o sin nombre, se sumaban; también en agencias). El check-out (app_record_timesheet_from_checkout, 114) copia la tarifa vigente: una tarifa de facturación antigua de un hogar queda copiada en la hoja pendiente, pero nunca se devuelve ni se usa (aprobar y cerrar guardan 0). Cambiarlo en el origen exige migración (no autorizada). Consulta de solo lectura en el proyecto para contarlas en producción.
- Pruebas: verifyResidentialStaffHours 18/18 (añadidos H11 homónimos, H12 check-out real con tarifa antigua, A3 homónimos en agencia); antes 15/15 (hogar H1–H10, agencia A1–A2, independiente y aislamiento I1–I2, sin 500), tests/residentialStaffHours170b.test.ts, npm test 828/828, regresión 160/163/164/170/gate/rutas/roles/Gate7 sin cambios; manifiesto sin cambios.

## 2026-11-25 — Seguridad: normalización de rutas en las guardas (rama claude/seguridad-normalizacion-rutas, PR en borrador)
- src/middleware/gatePath.ts: canonicalGatePath/gatePathCandidates (segmentos decodificados como hace Express con los parámetros, sin barras repetidas ni finales, minúsculas) y respondGateUnavailable (503, registro solo con guarda, etapa y código).
- orgFeatureRules, modalityRules, contractEnforcementGate y featureWriteLimit comparan la forma canónica además de la original. Las reglas no cambian.
- orgFeatureGate, modalityGate y contractEnforcementGate: solo una sesión inválida continúa (401 de la ruta); no miembro 403 (en contratos, la ruta decide como antes); id inválido 400; cualquier otro fallo 503.
- Antes (main c6db21a): con un id de organización codificado o la barra final se llegaba a funcionalidades apagadas, a rutas de equipo de independientes y a operación nueva con contrato pendiente; el estado contractual ilegible dejaba crear residentes.
- Revisión 25-nov: estado contractual vacío, incompleto o inválido (sin fila, modo desconocido o nulo, «satisfecho» nulo, modo restrictivo sin fecha) → 503; antes, sin fila o sin fecha se dejaba operar. HEAD sigue a GET en las reglas que se leen con el interruptor apagado.
- Pruebas: verifyGatePathNormalization 19/19 (en main 8/19; incluye G7 estado contractual y G8 accesos legítimos de administración, supervisora, cuidador y familiar en ambos modos, GET y HEAD), tests/gatePathNormalization.test.ts.

## Current Status

## 2026-11-25 — 171 Hogares F1: establecimientos, unidades y habitaciones (rama claude/171-hogares-f1, apilada sobre claude/170-hogares-f0; PR en borrador hacia la rama de F0)
- Migración 171: General, unidad y habitación técnicas idempotentes (ids estables), geocerca (establishment_settings + historial), room_profiles (camas), historial de ubicación de residentes, cierre (app_residential_close_establishment). Guardas en la base: técnica sin residentes ni cambios fuera del cierre; unidades/habitaciones con reglas de archivo; residente en habitación activa de su establecimiento; establecimiento de hogar solo se archiva con el cierre. units/rooms: escritura solo administración de hogares, sin DELETE (antes cualquier miembro podía con SQL directo). Reversión se niega con datos de personas.
- API /organizations/:id/residential/{establishments,units,rooms,residents,…}; Central excluye las piezas técnicas de sus conteos. Convención: docs/RESIDENTIAL_TECHNICAL_ROOM.md.
- Pruebas: verifyResidentialEstablishments171 45/45, rollback 171 4/4 (units rooms como referencia), 170 40/40 (su reversión ahora se prueba con migraciones ≤170), npm test 812/812, verificadores de establecimientos, autorización y aislamiento en verde (superusuario y app_runtime).
- Ronda 25-nov (aprobación de Rafa 07:22): el cierre archiva solo los vínculos del personal con el establecimiento cerrado (establishment_worker/admin_assignments) y guarda sus ids en establishment_closures.archived_worker_link_ids / archived_admin_link_ids; nunca toca membresías, usuarios, credenciales, roles ni vínculos con otros establecimientos (S1–S4). Sin tope de camas (solo entero >= 1; el límite de 20 no estaba aprobado). Traslado entre establecimientos bloqueado con turnos vigentes o futuros (RESIDENTIAL_TRANSFER_ACTIVE_SHIFTS) y contrato para F3 en las pruebas. La General existente se adopta sin modificarla. Rutas genéricas no pueden usar la habitación técnica (care-recipients 409, /shifts 400).
- Pruebas: verifyResidentialEstablishments171 53/53, rollback 171 4/4, npm test 816/816.
- Sin fusionar, desplegar ni migrar en producción. No crear las piezas de 171 en los hogares existentes sin autorización (impacto: ops-readonly/hogares-f1-171-impacto-solo-lectura.sql).

## 2026-11-25 — 164 Fase 1 independientes (rama claude/164-fase1-independientes, PR borrador)
- Migración 164 (sin tablas): filtro BEFORE INSERT en notifications (en una práctica no se crean los avisos de gestión/turno dirigidos a la propia persona operativa; familia, mensajes y vencimientos igual); app_org_admin_invitation_is_independent(token_hash).
- Servicio: una práctica nace con EN_CAMINO y SHIFT_REPORTS encendidos (historial de interruptores con motivo); la inspección de la invitación devuelve `independent`; activar una cuenta nueva de práctica exige `professionalName` (PROFESSIONAL_NAME_REQUIRED) y lo guarda con savePracticeProfile (auditado); aceptar con cuenta existente lo admite opcional.
- Llegadas (revisión 25-nov 08:59): la 164 NO toca shift_arrivals; una llegada lejos/sin ubicación conserva needs_review y queda sin revisar (nunca verificada); en una práctica la revisión responde 409 ARRIVAL_REVIEW_NOT_APPLICABLE (sin autoaprobación) y el aviso de revisión a sí misma no se crea.
- Pruebas: verifyIndependentPractice164 20/20, rollback 164 4/4, 160 41/41, 161 33/33 (ajustado: nombre al activar; C30 simula cuenta sin nombre), 163 29/29, npm test 794/794, manifiesto al día.
- Pendiente: CI del PR; portal (textos y campo de nombre) en ETNARAMVP rama claude/fase1-independientes.

## 2026-11-24 — 161 revisión final de seguridad (rama claude/161-autodeclarados-informe-proveedor, PR #277 borrador)
- Corregido: aprobación de agencia que sobrevivía a cambios de la titular (app_reset_declared_credential_reviews: datos o archivo nuevo → «pendiente» en todas las organizaciones); evidencia de un autodeclarado solo por su titular (guarda 149 + trigger en document_versions + servicio); app_is_independent_operator solo responde sobre la persona de la sesión.
- Corregido (bloqueo de piloto): iniciar la visita volvía a exigir «eligible»; ahora acepta la confirmación expresa guardada en assignments.self_declaration_confirmed_at (solo independientes; trigger lo impide en agencias).
- Nuevo: nombre profesional (PUT /practice/profile, auditado); «Informe del proveedor» exige nombre (servicio + base: PROVIDER_NAME_REQUIRED); adjuntos con el flujo seguro existente (/me/credentials/.../documents).
- Pruebas: verifySelfDeclared161 33/33 (S3 local), 160 41/41, rollback 4/4, npm test 810/810, CI local 81/82 (el fallo era un error de tipos del verificador, corregido después).

## 2026-11-23 — 161 PR C: documentos autodeclarados, elegibilidad propia e «Informe del proveedor» — rama claude/161-autodeclarados-informe-proveedor (apilada sobre claude/160b-mi-practica), PR borrador
- Migración 161: credentials.declared_by_holder (origen inmutable) y shift_reports.published_by_provider; app_is_independent_operator(); guarda 149 + rama 161 (solo su titular operativa en su práctica; nadie más lo crea/edita; no se borra); requisitos de independientes sin revisión de la organización; guarda 128 + excepción «Informe del proveedor»; proyección familiar 129 + publishedByProvider. Reversión se niega si ya hay datos autodeclarados o informes del proveedor.
- Elegibilidad: independiente = solo su política (opcional); faltante/vencido → confirmation_required. Agencias: un autodeclarado solo cuenta con SU revisión aprobada (sin herencia).
- Autoasignación: 409 SELF_DECLARATION_CONFIRMATION_REQUIRED (lo que falta + aviso); confirmSelfDeclaration:true asigna y audita SELF_DECLARATION_CONFIRMED.
- /practice/documents (GET/POST/PATCH) y /practice/requirements (PUT); POST /shift-reports/:id/publish-as-provider; PDF familiar sin «Aprobado por la agencia» en informes del proveedor.
- Pruebas: verifySelfDeclared161 24/24, verifyIndependentModality160 41/41 (B1 adaptado: sin política propia ya se asigna), rollback 161 4/4, unitarias 809/809 (1 aserción de fuente actualizada: caregiverEligibilityOwnership), CI local 82/82.

## 2026-11-23 — 160 PR B «Mi práctica» (backend) — rama claude/160b-mi-practica (apilada sobre claude/160-modalidad-independiente-central), PR borrador
- POST /organizations/:id/me/shifts/:shiftId/self-assign: el independiente asigna y acepta su turno en UNA transacción con assignWorkerToShiftInTransaction (elegibilidad intacta) + chequeo de su agenda en todas sus organizaciones; auditoría SHIFT_SELF_ASSIGNED. Agencias y hogares: 403 SELF_ASSIGN_INDEPENDENT_ONLY. Punto de enganche del PR C (confirmación de documentos autodeclarados) documentado en selfAssignMyShift.
- modalityRules: también cierra compliance/audit, compliance/agent y my-agency-conversation en independientes.
- verifyIndependentModality160: 41/41 (B1–B10: bloqueo sin requisitos, autoasignación, actividades, mensajes, persona que también trabaja para una agencia, agenda única, aislamiento, agencias sin cambios). Unitarias 6/6. Sin migración nueva; manifiesto sin cambios.
- Siguiente: PR C (documentos autodeclarados, confirmación registrada, «Informe del proveedor»).

## 2026-11-23 — 160: Cuidador independiente, PR A (Central y activación) — rama claude/160-modalidad-independiente-central, PR borrador, sin desplegar
- 159 quedó en producción (23-nov, despliegue 87598f45) y validada en LaCasita.
- 160: platform_modalities (INDEPENDENT_PROVIDER apagada; app_runtime no puede leerla ni escribirla) + app_platform_modality_enabled(); trigger en organizations: no se crea un independiente con la modalidad apagada y el tipo es inmutable salvo app_ops_change_organization_type (solo propietario de migraciones, motivo, auditado, nunca hacia/desde INDEPENDENT_PROVIDER).
- Una sola persona operativa (solo en INDEPENDENT_PROVIDER): guardas en user_roles, organization_worker_memberships y access_invitations → INDEPENDENT_SINGLE_OPERATOR.
- app_activate_organization_admin_invitation = 085 + bloque «160»: en un independiente añade WORKER, perfil único (crea o reutiliza, regla de la 159) y ficha INDEPENDENT_CAREGIVER; auditoría INDEPENDENT_OPERATOR_PROVISIONED.
- Backend: Central acepta INDEPENDENT_PROVIDER, GET /platform/organization-types, errores 409; middleware modalityGate (antes de orgFeatureGate) cierra rutas de equipo con 403 MODALITY_NOT_AVAILABLE solo en independientes.
- Pruebas: verifyIndependentModality160 31/31 (incluye no regresión de agencias y hogares), rollback 4/4, tests/independentModality160 5/5, manifiesto regenerado (+2), CI local completa.
- Siguiente: PR B (portal por modalidad). Hasta entonces el panel de un independiente muestra módulos de agencia (p. ej. el centro operacional responde 403). La modalidad sigue apagada en producción.

## 2026-11-23 — 159: una persona, un perfil de cuidador al aceptar invitaciones (LaCasita) — rama claude/159-perfil-unico-invitaciones, PR borrador, sin desplegar
- Causa (producción, 23-nov): workers.user_id UNIQUE; la invitación de cuidador intentaba vincular una ficha nueva a una cuenta que ya tenía perfil → workers_user_id_key → 500 (12 veces).
- 159 redefine solo la rama de cuidador de app_activate_access_invitation (046): con perfil propio, la membresía de la organización pasa a apuntar al perfil único (auditado WORKER_PROFILE_LINKED_ON_ACCEPT); ya cuidadora en la organización → WORKER_ALREADY_IN_ORGANIZATION; ficha provisional no vacía → WORKER_PROFILE_CONFLICT. Nada se borra. Backend traduce ambos códigos y convierte workers_user_id_key en WORKER_PROFILE_CONFLICT (nunca 500).
- Archivos: migrations/159, ops/159 rollback (restaura 046 exacta), accessInvitations.service, verifyWorkerProfileLink159 (19/19), rollback 4/4, tests/workerProfileLink159, CI. Manifiesto sin cambios.
- Siguiente: revisión de Rafa. Nada se fusiona, despliega ni migra en producción sin su autorización.

## 2026-11-21 — 158: herramientas de Central para contratos — rama claude/central-contratos-admin, PR borrador, sin desplegar
- Objetivo: administrar contratos desde ETNARA Central sin consola de base de datos. Reutiliza las rutas y controles del módulo (152/153/156/157); no lo reconstruye.
- 158: un documento de PRUEBA puede dirigirse a una agencia (`contract_documents_scope`; los oficiales siguen siendo generales y la Orden exige su agencia). El aislamiento ya lo aplicaba la base desde 153 (lectura de versiones, guarda de aceptaciones, documentos obligatorios). `app_platform_contract_eligible_signatories(org)`: solo superadministración; administradoras activas (misma regla que la designación); devuelve cuenta y correo.
- API: `POST /platform/contracts/documents` acepta `organizationId` (solo isTest; 422 CONTRACT_SCOPE_TEST_ONLY); `GET /platform/contracts` trae agencia del documento; `POST …/retire` acepta `reason` (auditado, nunca borra); `GET /platform/contracts/organizations/:org/eligible-signatories`.
- Archivos: migrations/158, ops/158 rollback (se niega con documentos dirigidos), contracts.service, contracts.routes, verifyContract158 (16/16), tests/contractsCentral158, manifiesto, CI. CI local completo 76/76; 152/153/156/157 sin cambios en su resultado.
- Siguiente: revisión de Rafa. Nada se fusiona, despliega, migra en producción ni activa sin su autorización.

## 2026-11-21 — 157: interruptor «Contratos» por agencia — rama claude/contratos-interruptor-agencia, PR borrador, sin desplegar
- CONTRACTS se suma a los interruptores de Central (108): apagado por defecto, solo Central, con motivo y auditoría. orgFeatureGate: /organizations/:org/contracts y /role-terms → 404 FEATURE_NOT_ENABLED si la agencia no lo tiene (lecturas incluidas).
- La base (app_runtime) exige el interruptor para nuevos códigos, aceptaciones, descargas registradas y aceptaciones de términos (CONTRACT_ORGANIZATION_NOT_ENABLED). Apagarlo no borra contratos ni constancias; Central sigue viéndolos.
- No salta controles globales: CONTRACTS_MODULE, aprobación jurídica, publicación oficial, designación, firmas de prueba y CONTRACTS_ENFORCEMENT intactos.
- Archivos: migrations/157, ops/157 rollback, orgFeatureRules, platformOrganizationFeatures, contracts.service (mapeo), verifyContract157 (16/16), fixtures de 152/153/156 con CONTRACTS encendido, tests/contractsSwitch157, manifiesto, CI.

## 2026-11-21 — 156: Contrato Oficial v1.1 — Word original, aprobación verificada y términos por función — rama claude/contrato-oficial-156, PR borrador, sin desplegar
- Word original (.docx) por versión en `contract_source_files`: SHA-256 calculado por la base, igual al declarado, inmutable (sin UPDATE/DELETE/TRUNCATE). Lo carga Central; lo descarga la administración de la agencia (registro «docx» + auditoría).
- Aprobación jurídica verificada: `POST …/legal-approval` con nombre, fecha y referencia + huellas del texto y del Word; la base fija `legal_approved_source_sha256`. Un SERVICE_AGREEMENT oficial no se publica sin referencia completa ni Word aprobado guardado.
- Términos por función (`role_terms_versions`, `user_role_terms_acceptances`): solo líneas íntegras del contrato fuente (Anexo E); confirmación jurídica propia + contrato fuente aprobado para publicar; aceptación individual por función (SUPERVISOR → Administración, WORKER → Cuidadores, FAMILY → Familiares); historial sin sobrescritura. No bloquea nada.
- Archivos: migrations/156, ops/156 rollback, contracts.roleTerms.ts, contractsOfficial.service.ts, contracts.routes.ts, contracts.service.ts, verifyContract156 (29/29; 33/33 con el Oficial v1.1 local), tests/contractOfficial156, manifiesto de privilegios, CI. Aparte: fechas relativas en tests/smartmatchGate5Privacy (caducaban el 21-nov).
- Siguiente: revisión de Rafa; nada se fusiona, despliega ni publica sin su autorización.

## 2026-11-16 — 155: SmartMatch «Hay una nueva oportunidad» (bell + push) — rama claude/smartmatch-push-new-opportunity, PR borrador, sin desplegar
- Al publicar una oportunidad interna, aviso a cada cuidador activo de esa agencia (rol WORKER + membresía de trabajador activa). Push solo si la agencia tiene PUSH_NOTIFICATIONS; respeta silencio nocturno; máx. 1 push cada 30 min por persona (el resto, solo campana); al cubrirse/cancelarse/vencer se marcan leídos y se descartan los push pendientes. Texto fijo, sin municipio, horario ni persona.
- Archivos: migrations/155, ops/155 rollback (desregistra 155), notifications.service (texto), pushTarget (/caregiver/smartmatch), verifySmartMatchNewOpportunityPush (21/21), verifyPushNotifications S20 (92/92), verifyMigrationRollback acepta tablas de referencia (155 4/4, 154 4/4), tests/push155, CI.
- Siguiente: revisión de Rafa; fusión/despliegue solo con su autorización; probar en Casa Demo con SMARTMATCH y PUSH_NOTIFICATIONS encendidos.

## 2026-11-09 — Etapa 0: invitaciones de administrador sin token para ETNARA Central (rama claude/session-continuation-q649y3, sin migraciones, sin desplegar)
- **Qué cambia:** `POST /platform/organizations/:id/admin-invitations` ya no devuelve `activationToken`; `emailDelivery` queda reducido a `{status, error?: EMAIL_NOT_CONFIGURED|EMAIL_SEND_FAILED}` (nunca el mensaje ni el id del proveedor).
- **Nuevo** (`platformAdminInvitations.service.ts`):
  - `GET …/admin-invitations` para consultar el estado, con `resendable`/`revocable`;
  - `POST …/:invitationId/resend`: rota el token y renueva 7 días. Si el correo falla, la rotación se revierte (el último enlace sigue valiendo) y solo se audita el intento;
  - `POST …/:invitationId/revoke`.
- **Límites de reenvío:** 5 por invitación y hora (contados en `audit_log` con la fila bloqueada) y 20 por usuario de Central y hora (en memoria).
- **Alcance:** solo las invitaciones creadas por Central. Son las que tienen la auditoría `ORG_ADMIN_INVITATION_CREATED`, o las anteriores a esta etapa cuyo invitador es administrador de la plataforma sin membresía activa en esa agencia. Las invitaciones de equipo de la propia agencia no cambian.
- **Auditoría** (`audit_log`, `organization_id` = `target_organization_id` = agencia, como el resto de registros): `ORG_ADMIN_INVITATION_CREATED`, `_RESENT`, `_RESEND_FAILED`, `_REVOKED`. No se guarda el token, el hash, el correo del invitado ni texto del proveedor.
- **Sin cambios:** activación, roles, login y las invitaciones de equipo, de cuidadores y de familia. El hallazgo ADMIN/ORGANIZATION_ADMIN quedó cerrado (071/085 ya lo corrigieron).
- **Rol de base de datos en producción (verificado en los logs de despliegue, solo lectura):** el despliegue activo `3f339e1e` (commit `2723dcc`, desde el 5-nov) arranca con `DB_RUNTIME_ROLE` `app_runtime`, `superuser:false`, `bypassrls:false`, `ownsPublicTables:0`, `requireRestricted:true`. El cambio desde `postgres` ocurrió el 31-oct a las 22:58 UTC. La nota del 26-oct («producción conecta como postgres») es anterior a ese cambio.
- **Pruebas** (base desechable local, PostgreSQL 16):
  - `verifyCentralAdminInvitations`: 44/44 como app_runtime y 43/43 como superusuario (el proveedor de correo se intercepta en memoria; no se envía nada);
  - unitarias: 728/728;
  - regresión: `verifyTeamAndAdminAuthority` 28/28, `verifyStaffRolesAndExistingAccounts` 18/18, `verifyDefaultCareEventTypes` 26/26 en ambos modos, `verifyRuntimeAdminTables` 18/18, `verifyTenantPolicyClosure` 22/22, `verifySecurityAudit` 22/22, `verifyPlatformPhiBoundary` PASS;
  - build y manifiesto de privilegios al día.
  - El script se añadió a `etnara-ci.yml`.
- **Siguiente paso exacto:** revisión de Rafa. No fusionar ni desplegar sin autorización. El despliegue va primero en el frontend (tolera ambas respuestas) y después en el backend. Reversión: `git revert` (sin datos que restaurar).

## 2026-11-04 — 148: tipos de registro de cuidado por defecto para cada agencia (A1) — PR, sin desplegar
- **Hallazgo A1 (validación de agencias fundadoras, 4-nov):** una agencia creada por ETNARA Central no tenía filas en `organization_care_event_types`; todo registro de cuidado respondía 409 `EVENT_TYPE_NOT_ENABLED`. Solo `seedDemo` las insertaba (por eso Casa Demo funcionaba).
- **Migración 148:** disparador `AFTER INSERT ON organizations` (SECURITY DEFINER, solo filas de la agencia nueva, `ON CONFLICT DO NOTHING`) con los 8 tipos de Casa Demo; relleno solo de agencias **sin ninguna fila** y no archivadas; registro `care_event_type_default_grants` (sin acceso para app_runtime). Nunca UPDATE ni DELETE de configuración existente. PHOTO incluido como en Casa Demo: sigue rechazado mientras el módulo de fotos esté apagado.
- **Fixtures:** 4 verificadores que insertaban esa configuración ahora usan `ON CONFLICT DO NOTHING` (las agencias de prueba ya nacen con los tipos).
- **Pruebas:** `verifyDefaultCareEventTypes` 26/26 en ambos modos; `verifyDefaultCareEventTypesRollback` 19/19 (esquema idéntico a 147 tras R1 y R2); unitarias 684/684; batería de CI completa en local.
- **Despliegue y reversión:** `ops/148_default_care_event_types_despliegue.md`. No fusionar ni desplegar sin autorización de Rafa.
- **Siguiente paso exacto:** con autorización, D1 (consulta de solo lectura) y D2 (fusionar).

## 2026-11-03 — Fotos v2: endurecimiento tras la auditoría (migración 145) — solo local
- **Solo local, rama `claude/activity-photos-v2-hardening`** (sobre #250 `442811c`, sin publicar). Producción sin cambios. `PHOTO_RETENTION_JOB` sigue en `off`; política de 30 días `PROVISIONAL`.
- **H1, eliminación masiva:**
  - El bucket debe probar su identidad antes de cualquier purga o conciliación: marcador `_etnara/storage-identity.json` igual al de `photo_storage_identity`. Procedimiento en `ops/145_photo_storage_identity.md`.
  - Un archivo ausente es solo un hallazgo (`photo_missing_findings`). Se marca como eliminado solo con la política APPROVED, tras una segunda conciliación ≥ 24 h después y sin retenciones.
  - Frenos: `MISSING_ANOMALY`, `STORAGE_ERRORS`, `ORPHAN_ANOMALY` y `PURGE_HALTED`. Una imagen sin archivo responde 404, no 500.
- **M1:** la cuidadora recibe `PHOTO_KEPT_BY_AGENCY` para cualquier retención.
- **M2:** `audit_log_photo_scope`: ETNARA central no lee acciones de fotos, consentimientos ni autorizaciones; las de retención legal solo las lee ORGANIZATION_ADMIN.
- **M3:** `app_runtime` sin INSERT ni UPDATE en `family_relationships.photo_receipt(_at)` (privilegio por columna).
- **M4 / §6:** `app_runtime` sin SELECT en `hold_reason`, `legal_hold_basis`, `legal_hold_reference`, `legal_hold_by_user_id`, `review_reason`, `deletion_reason` ni `care_event_photo_events.reason`.
  - Se leen con `app_photo_confidential()` y `app_photo_history()`; la base y la referencia legales solo las recibe la administración.
- **M5:** las notificaciones y el aviso funcionan contra una base sin 144/145. Regla de despliegue: migraciones antes que el código.
- **L1:** la subida tardía ya no da 500. **I2:** `app_photo_hold_active` comprueba la agencia.
- **§4:** `app_org_admin_gap_notify()`: un aviso por episodio, tras 24 h, a la supervisión (`AGENCY_NO_ACTIVE_ADMIN`) y a ETNARA central (`PLATFORM_AGENCY_NO_ACTIVE_ADMIN`). `AGENCY_ADMIN_GAP_NOTICE=off` lo detiene.
- **§5:** con `ACTIVITY_PHOTOS` apagado, modo `legal-review` para ORGANIZATION_ADMIN.
  - Lista de retenciones legales, revisar y levantar; ver la imagen queda auditado.
  - Se mantiene el aviso diario.
  - Central recibe un sí/no al apagar, sin bloqueo. Endpoint `GET …/activity-photos/mode`.
- Pruebas: `verifyActivityPhotoHardening.ts` (paso nuevo en CI); suites de fotos 041–045b actualizadas donde el comportamiento cambió a propósito; reversión probada.

## 2026-11-02 — Fotos v2: D1 (ventana de «Quitar foto») y D2 (aviso diario de retenciones legales vencidas, migración 144) — solo local
- **Solo local, rama `claude/activity-photos-v2-legal-hold`** (sobre #250, sin publicar). Producción sin cambios.
- **D1 (aprobado):** la cuidadora puede quitar su foto solo hasta 1 h después de cerrar la visita, con confirmación y auditoría, y nunca mientras haya una retención vigente (ordinaria o legal).
  - `GET …/care-events/:id/photo` ahora devuelve `canRemove=false` y `keptByAgency=true` en ese caso, nunca el motivo.
  - El backend responde 409 `PHOTO_ON_HOLD` o `PHOTO_ON_LEGAL_HOLD`.
- **D2 (aprobado), migración 144:** `app_photo_legal_review_notify()` crea un aviso en la app (`PHOTO_LEGAL_HOLD_REVIEW_OVERDUE`) para cada ORGANIZATION_ADMIN activo de cada agencia con `ACTIVITY_PHOTOS` encendido y revisiones legales vencidas.
  - Lleva solo la cifra (`item_count`) y apunta a la agencia.
  - Un aviso por persona, agencia y día de Puerto Rico (índice único). No hay correo ni SMS.
  - Worker `startLegalReviewNoticeWorker` (cada hora; la base lo limita a una vez al día). Es independiente de `PHOTO_RETENTION_JOB`; `PHOTO_LEGAL_HOLD_NOTICE=off` lo detiene.
  - Filtro `GET …/activity-photos?legalReview=overdue`.
  - La reversión `ops/144…rollback.sql` borra solo esos recordatorios y deja intactas las retenciones.
- Pruebas: `verifyActivityPhotoLegalNotice.ts` 16/16 (paso nuevo en CI); unitarias 684/684; reversión y reaplicación de 144 idénticas.

## 2026-11-02 — Fotos v2: retención legal (migración 143, rama local claude/activity-photos-v2-legal-hold, sobre #249)
- **Solo local:** sin push ni despliegue. Producción sin cambios. `PHOTO_RETENTION_JOB` en `off` por defecto; política de 30 días `PROVISIONAL`.
- **Retención legal** para fotos sujetas a una obligación vigente:
  - solo ORGANIZATION_ADMIN;
  - base 10–300 caracteres, referencia opcional, revisión ≤ 90 días;
  - **sin límite ordinario y nunca caduca sola** (la revisión vencida solo genera la alerta `PHOTO_LEGAL_HOLD_REVIEW_OVERDUE`);
  - bloquea toda eliminación (manual, de la cuidadora, por vencimiento y por conciliación), incluso para el dueño de la tabla;
  - se puede colocar después del vencimiento mientras no esté eliminada.
- `POST /organizations/:org/activity-photos/:id/legal-hold` (PLACE, REVIEW, RELEASE). Historial `LEGAL_HOLD_*` y auditoría.
- La reversión `ops/143…rollback.sql` restaura 141/142 y aborta si alguna vez hubo una retención legal.
- Pruebas: unitarias 684/684; verificador de conservación 24/24; reversión y reaplicación idénticas.

## 2026-10-26 — Seguridad: comprobación del rol de base de datos al arrancar (claude/runtime-role-hardening, PR #226, sin migraciones)

- Hallazgo crítico: producción conecta como `postgres` (superusuario: `DATABASE_URL` → `etnara-care-staging-db.DATABASE_URL`, `POSTGRES_USER=postgres`; `MIGRATIONS_DATABASE_URL` referencia al propio `DATABASE_URL`). RLS no se aplica en producción; el aislamiento depende solo del código.
- `src/config/dbRuntimeRole.ts`: antes de escuchar, solo lectura: `DB_RUNTIME_ROLE` y `DB_RUNTIME_READINESS` (manifiesto `runtimePrivileges.generated.json`). **No bloquea por defecto** (base inaccesible o error de inspección → se registra y arranca igual). Solo con `DB_STARTUP_FAIL_CLOSED=true` / `REQUIRE_RESTRICTED_DB_ROLE=true` (para el cambio a app_runtime) puede negarse a arrancar.
- `scripts/verifyStartupRoleCheck.ts` 8/8 en CI. `scripts/verifyRuntimeRole.ts` (puerta previa) sin cambios.
- La migración 130 (archivos profesionales) y la sonda entre agencias están en un PR aparte (claude/stored-files-130), porque cambian políticas y permisos.
- Siguiente: aprobación de Rafa para la etapa A del plan `claude/seguridad-rol-app-runtime-auditoria-y-plan.md`.

## 2026-10-26 — Facturación: logos de agencia hasta 5 MB, optimizados (feat/billing-logo-5mb, sin migración)

- `src/modules/images/logoImage.ts` (reutilizable): PNG, JPEG o WebP por bytes mágicos, hasta 5 MB; orientación aplicada, metadatos fuera, `fit: inside` hasta 800 px sin ampliar, PNG de paleta con transparencia (logos planos pocos KB; con degradados < ~100 KB); nunca guarda el original. Solo reutiliza `detectKind` de Fotos de actividad (su flujo no cambia). Máximo 2 procesos a la vez (503 LOGO_BUSY).
- `uploadLogo`: el permiso «manage» se comprueba ANTES de procesar y otra vez al guardar; códigos LOGO_EMPTY 400, LOGO_TOO_LARGE 413 (también desde el lector del cuerpo), LOGO_TYPE_NOT_ALLOWED/LOGO_UNREADABLE 415, LOGO_TOO_SMALL 422. Mismas claves `logo_object_key`/`logo_sha256`; las facturas emitidas conservan el logo por hash.
- Pruebas: `tests/billingLogo.test.ts` (6) y verifyBillingF23 E03 ampliado (WebP, PNG grande, > 5 MB, otra agencia y Central rechazadas): 22/22; unitarias 664/664.

## 2026-10-25 — Informe de Turno F3: familia y PDF (claude/shift-report-f3, migración 129, sobre F2)

- **129:** solo funciones. Lectura familiar de informes APPROVED con relación activa, rol FAMILY y SHIFT_REPORTS; secciones autorizadas; nunca Central. PDF en el servidor desde la misma proyección, con evento PDF_DOWNLOADED.
- **TS:** `shiftReportsFamily.service.ts` y `shiftReportPdf.ts` (pdfkit 0.15.2 y @types/pdfkit 0.13.9, las mismas versiones que #221); rutas `care-recipients/:rid/shift-reports`; regla de SHIFT_REPORTS.
- **Pruebas:** verifyShiftReportsF3 28/28; batería completa en una base nueva; unitarias 612/612; rollback y reaplicación limpios.

## 2026-10-25 — Facturación Premium F2.3: emisión, numeración, PDF, almacenamiento privado, anulación (claude/facturacion-f2-3)

- 127 (aditiva; depende de 124): billing_settings (perfil emisor, show_caregiver_name apagado, retención ≥ 6 años,
  logo, validación contributiva con nota obligatoria), invoice_series (prefijo FAC por defecto, contador por agencia
  bloqueado dentro de la transacción de emisión: sin huecos, nunca baja, prefijo fijo tras la primera emisión),
  invoices emitidas/anuladas con instantáneas congeladas, invoice_documents (original / void_copy, SHA-256,
  inmutables), feriados ya facturados no se pueden cambiar (HOLIDAY_INVOICED). Rollback protegido (aborta con datos).
- Emitir: una transacción (bloqueadores → 409 ISSUE_BLOCKED: SETTINGS_INCOMPLETE, TAX_CONFIG_NOT_VALIDATED,
  STORAGE_NOT_CONFIGURED; número; instantáneas; PDF; objeto privado; documento; eventos). Anular con motivo libera
  las reservas (invoice_voided) y genera copia ANULADA; la factura emitida nunca se edita ni se borra.
- PDF (pdfkit, carta, español) solo desde las instantáneas; sin datos clínicos; nombre del cuidador solo si la
  agencia lo activa. Almacenamiento: bucket propio BILLING_STORAGE_* (rechaza compartir con documentos/fotos),
  descarga autenticada verificando SHA-256, sin URLs firmadas, Cache-Control no-store, auditada.
- Sin IVU precargado ni exenciones supuestas: la emisión real queda bloqueada hasta que la agencia valide su
  configuración contributiva y exista el bucket (no creado: requiere autorización de infraestructura).
- verifyBillingF23 18/18 (E01–E18, con moto), en los dos flujos de CI; unitarias 588; batería completa en verde.
- Marca ANULADA centrada (traslado al centro de la página y giro). El PDF es determinista y se construye solo con
  datos congelados (instantáneas, líneas inmutables con el nombre del cuidador congelado, logo por hash; el
  original nunca lleva la marca): billingRecovery + scripts/billingRecoverDocument.ts reconstruyen un PDF perdido
  y solo lo escriben en la MISMA clave si su SHA-256 coincide (si no, se restaura de la copia diaria). No toca la
  factura.
- Copia diaria independiente (billingBackup + scripts/billingDailyCopy.ts): solo añade, verifica cada SHA-256, nunca
  borra ni sobrescribe, manifiesto diario con claves y huellas; credenciales del bucket de copia solo en el trabajo de
  copia (nunca en el backend). La recuperación prueba primero la copia y luego la reconstrucción verificada.
  NO configurada en producción (requiere autorización). Lista para AWS S3 con versionado + Object Lock
  (BILLING_BACKUP_STORAGE_OBJECT_LOCK=COMPLIANCE|GOVERNANCE: retención por objeto = retention_until de la factura;
  la restauración busca la versión cuyo SHA-256 coincide). verifyBillingF23 22/22 (E19 recuperación, E20 marca,
  E21 copia, E22 Object Lock local). Bucket etnara-billing-documents creado en Railway (ams) el 25-oct, sin conectar.
- Sin autorización: fusionar, desplegar, crear el bucket de producción.

## 2026-10-25 — Informe de Turno F2: revisión de la cuidadora (claude/shift-report-f2, migración 128)

- **Auditoría final de F1:** sin fallos. 45/45 con casos nuevos: dos cuidadoras en un turno, incidentes de otra cuidadora o de otro día, horas por cuidadora, aprobado congelado.
- **128:** constructor único en la base; borrador automático y aviso SHIFT_REPORT_READY; lectura de la cuidadora solo de lo suyo (RLS); observación final y envío dentro de 24 h (funciones protegidas); devolución con nota (SHIFT_REPORT_RETURNED); plazo vencido = sigue DRAFT para la agencia; aprobado inmutable con las columnas nuevas.
- **TS:** se quitó el constructor TS. El servicio de la agencia usa `app_shift_report_ensure` y `refresh`, y se añade return. Nuevo servicio de la cuidadora y worker `startShiftReportWorker`.
- **Pruebas:** verifyShiftReportsF2 25/25 y F1 45/45; batería completa en una base nueva, incluidas las suites con datos demo; unitarias 607/607; rollback abortado con datos, limpio sin ellos y reaplicado.

## 2026-10-25 — Facturación Premium F2.2: borradores, reservas, tramos nocturnos, IVU configurable (claude/facturacion-f2-2)

- 124 (aditiva): finance_service_tax (versiones por fecha, solo añadir; taxable con tasa / exempt con base legal /
  pending; nada precargado), invoices (solo draft y discarded: no se puede emitir hasta F2.3), invoice_lines
  (shift / manual / discount; nunca se borran: removed_at + motivo), invoice_line_segments (D8) e
  invoice_shift_claims (una reserva viva por turno, índice único parcial). RLS por capacidad (view u draft para
  leer, draft para escribir, manage para el IVU), platform deny, sin DELETE, guards también para el dueño.
- Turnos aptos: solo con horas aprobadas, del pagador y período (fecha de inicio PR). Tramos en cada medianoche de
  PR con la tarifa, feriado y prioridad de su fecha; mínimo y redondeo una vez; tolerancia 15 min solo avisa; día
  parcial o tarifa faltante → no se factura hasta que la agencia lo resuelva.
- Líneas manuales y descuentos con justificación y tratamiento de IVU explícito; nunca sustituyen un turno
  reservado (MANUAL_LINE_DUPLICATES_SHIFT). Borradores con row_version (DRAFT_CHANGED); «tarifa cambió» y
  recalcular solo a petición; descartar y recuperar (14 días, solo marcados, con motivo) liberan reservas.
- verifyBillingF22 18/18 (D01–D18; 25 importes calculados a mano en billingCalc.test), en los dos flujos de CI;
  unitarias 580; batería completa de CI en verde; rollback probado.
- Decisiones aprobadas 25-oct: D1 opción C (minutos aprobados repartidos en proporción al tiempo real de cada tramo;
  nunca se inventan horas: más aprobado que real → APPROVED_EXCEEDS_RECORDED), D2 mínimo y redondeo de la tarifa
  del comienzo del turno, una vez; D4 opción B (varias hojas aprobadas que no se solapan se suman, con referencia a
  cada hoja; solapes → TIMESHEETS_OVERLAP). Traza en invoice_line_segments.rules/timesheet_id y invoice_lines.timesheet_ids.
  verifyBillingF22 19/19 (D19 nuevo); billingCalc con ejemplos numéricos y 2,000 casos de propiedad.
- Sin autorización: fusionar, desplegar, emitir (F2.3).

## 2026-10-25 — Informe de Turno F1 (claude/shift-report-f1, migración 126)

- **Numeración:** 126 (la 124 la tomó antes #218 Facturación F2.2 y la 125 es la corrección de documentos #220).
- **126 (aditiva):**
  - SHIFT_REPORTS se suma a los interruptores, apagado para todas las agencias.
  - `shift_reports` es una foto fija de los registros existentes por visita (cuidadora y turno).
  - `shift_report_events` es el historial, de solo añadir.
  - Un informe aprobado es inmutable (también para el dueño) y nunca se borra.
  - Solo administradores y supervisores autorizados (`app_can_review_shift_reports`); `platform_phi_deny` en las tres tablas; GRANT explícitos sin DELETE.
- **API:**
  - `GET /shift-reports` (crea borradores de visitas terminadas en los últimos 7 días);
  - `GET /shifts/:id/shift-reports`;
  - `POST /shift-reports/:id/refresh` (solo DRAFT);
  - `POST /shift-reports/:id/approve` (`expectedGeneratedAt`, secciones familiares, resumen).
- **Permiso de revisión (decisión de Rafa, 25-oct):** administradores, y supervisores solo con autorización expresa de un administrador (`shift_report_reviewers`: solo se revoca, nunca se borra). Independiente de Finanzas, SmartMatch y Horas. Nadie aprueba el informe de su propia visita (servicio y trigger).
- **Contrato F2–F5:** `docs/SHIFT_REPORTS.md`.
- **Pruebas:**
  - `verifyShiftReportsF1` 41/41;
  - batería completa en una base nueva (Gate 6 93/93, Gate 7 36/36, PHI, SmartMatch, Finanzas, Facturación…);
  - unitarias 586/586 y `shiftReportsF1.test.ts`;
  - rollback abortado con datos; vacío → revertido y reaplicado.

## 2026-10-25 — Documentos de residentes y del establecimiento: acceso arreglado (claude/resident-documents-access-fix)

- Bug confirmado en producción: 066/067 nunca dieron GRANT a app_runtime (42501) y sus políticas leían
  app.current_organization_id (el backend solo pone app.current_org_id); el EXISTS de 066 se comparaba consigo
  mismo. Resultado: listar/subir/abrir/archivar documentos (y la revisión ETNARA Verified) daban 500.
- 125 (aditiva, idempotente): SELECT+INSERT y UPDATE solo de columnas de archivo (y de revisión en
  establecimiento); sin DELETE; PUBLIC cerrado; FORCE RLS. Políticas recreadas con app.current_org_id y columnas
  calificadas. Residentes: gestores de la agencia (admin/supervisor) y admin del establecimiento; nunca
  cuidadoras, familiares, otra agencia ni ETNARA central (platform_phi_deny se mantiene). Establecimiento: la
  agencia igual; ETNARA central solo lee los vigentes y aprueba/rechaza (trigger: central no archiva ni edita;
  la agencia no se autoaprueba; nuevos siempre «pending»).
- Subida: si el INSERT falla después de subir el archivo, se borra ese archivo (best effort, log sin nombres).
- scripts/auditDocumentOrphans.ts: auditoría SOLO LECTURA de archivos huérfanos (solo conteos por agencia);
  pide AUDIT_READ_ONLY_CONFIRM=yes fuera de local. No se corrió contra producción.
- verifyDocumentAccess 23/23 en los dos flujos de CI; verifyPlatformPhiBoundary ya no acepta 42501 en
  resident_documents. Rollback ops/125 probado (vuelve a romper la función, a propósito) y reaplicado.
- Pendiente (fuera de alcance): un admin de establecimiento sin rol de gestor no ve care_recipients, así que no
  llega a documentos de residentes; rutas de documentos responden 500 (no 403) si se usa otra organización.
- Sin autorización: fusionar, desplegar, correr la auditoría en producción, borrar huérfanos.

## 2026-10-25 — Facturación Premium F2.1: interruptor FACTURACION, permisos y seguridad (claude/facturacion-f2-1)

- 123 (aditiva; solo cambian las dos listas CHECK de interruptores): FACTURACION apagado para todas las agencias
  (no crea filas); solo ETNARA central lo cambia (PUT existente, motivo); exige FINANZAS también en la base
  (FEATURE_REQUIRES_FINANZAS). Facturación usable solo con los dos encendidos; con uno apagado, modo consulta.
- billing_permissions: view/draft/issue/void/manage por administrador de la agencia; solo se revocan (nunca se
  borran ni editan, también para el dueño); solo valen mientras la persona es ORGANIZATION_ADMIN activo; el último
  gestor no se puede revocar (bloqueo por agencia; el servicio espera el mismo bloqueo antes de comprobar al actor).
- Un solo administrador al encender: recibe los 5 permisos. Varios: ETNARA central designa al gestor
  (GET /platform/organizations/:id/billing-admins solo correos; POST /billing-manager con motivo). Central no lee
  billing_permissions ni importes (platform_finance_deny + funciones SECURITY DEFINER sin dinero).
- Puerta: GET /billing/* pasa con FACTURACION apagado (consulta); escrituras 404. FINANZAS apagado → 409
  BILLING_READ_ONLY. Auditoría: finance_events (valores) y audit_log FINANCE_BILLING_* (solo ids, oculta a
  supervisor y central).
- verifyBillingF21 12/12 (3 ejecuciones seguidas), en los dos flujos de CI; unitarias 561; batería completa de CI
  en verde. Rollback probado (aborta con historial; sin historial deja 122 y reaplica 123 limpia).
- Siguiente: frontend F2.1 (PR dependiente). Sin autorización: fusionar, desplegar, activar FACTURACION.

## 2026-10-25 — «Pegar ubicación»: PIN propuesto por el familiar y enlaces cortos de mapas (claude/location-paste)

- 122 (solo columnas nuevas en care_recipient_location_change_requests): proposed_latitude/longitude, par
  obligatorio y límites de Puerto Rico; GRANT INSERT por columna (nunca UPDATE). Direcciones, puntos, turnos,
  historial y políticas intactos (huella antes/después idéntica sobre datos creados con main). Idempotente
  (runner y SQL directo dos veces). Rollback probado (main 93/93 y 36/36 después) y reaplicado;
  ops/122_family_location_rollback_assessment.sql (solo lectura, solo conteos) antes de revertir.
- Aprobar aplica el PIN solo con usePoint:true (una pantalla anterior que no lo muestra nunca lo aplica) y SIN
  confirmar (regla 105): la cuidadora no recibe coordenadas hasta que un gestor confirme el punto.
- POST /maps/resolve-link: solo enlaces cortos de Google/Apple, hosts permitidos en cada salto, https, 5 saltos,
  4 s, sin cookies/referer/cuerpo, nunca devuelve ni registra el enlace, 20/10 min por usuario,
  MAP_LINK_RESOLVER=off. Parser compartido con el frontend (mapLinks.ts, copia idéntica).
- verifyLocationPaste 33/33 (P, I, R1–R10, C1–C4 cuidadoras, M1–M7, Z1 logs), en los dos flujos de CI; unitarias
  577; Gate 6 93/93; Gate 7 36/36; En Camino 27/27; batería completa de CI en verde.
- Compatibilidad probada con pantallas reales: portal actual + backend nuevo y portal nuevo + backend anterior.
- Siguiente: autorización de Rafa para fusionar #216 (migración 122) y después ETNARAMVP #235.

## 2026-10-25 — Finanzas F1.1 backend: cancelar cambios programados, desactivar feriados, margen negativo (claude/finanzas-f1-1)

- 121 (solo columnas nuevas y guards; shifts, timesheets, worker_financial_rates y el check-out intactos):
  finance_rates.superseded_by_rate_id / superseded_previous_to (qué versión cerró a cuál, relleno exacto por misma
  transacción) y cancelled_* (cancelar solo si empieza después de hoy PR; la versión cancelada se conserva y deja de
  contar; se reabre la anterior hasta donde terminaba). finance_holidays.active + deactivated_* (motivo; nunca se borra;
  añadir la fecha otra vez la reactiva). Guards también para el dueño de la base.
- POST /finance/rates/:id/cancel y /finance/holidays/:date/deactivate (motivo, admin, FINANZAS). grossMargin.negative
  (aviso, nunca bloqueo). Fechas imposibles → 400 INVALID_DATE.
- Corrección de interbloqueo: cancel y end toman primero el bloqueo del servicio (como createRate). endRate tenía el
  orden invertido desde F1 (raro: dos administradores a la vez). 40P01/40001 → 409 FINANCE_CONCURRENT_CHANGE.
- Numerada 121: el 120 lo usa #214 (invitaciones familiares), así no chocan sea cual sea el orden.
- verifyFinanceF11 22/22 (control con el orden de bloqueo anterior: 7 errores 500 en C09b); F1 28/28; F0 30/30;
  121 aplicada sobre datos de F1 (relleno correcto); rollback probado (aborta con cancelaciones; sin ellas deja la
  función de la 119 idéntica).
- verifyGate7Journey A3: la prueba calcula si cada visita cae en el día PR (fallaba entre 23:00 y 24:00 PR). Sin
  cambios en En Camino.

## 2026-10-24 — Finanzas F1 backend: servicios y tarifas diferenciadas (claude/finanzas-f1-servicios-tarifas)

- 119 (solo tablas nuevas; shifts, timesheets, worker_financial_rates y el check-out intactos): finance_services
  (unidad hora/turno/día/fijo, inmutable; se desactiva, no se borra), finance_rates (cobro y pago separados; general,
  por cliente o por cuidador; estándar o feriado; versiones por fecha PR, inmutables, sin solapes con bloqueo por línea),
  billing_clients (+ residentes, un pagador principal), finance_holidays, recipient_finance_defaults, shift_finance_terms
  (servicio, pagador y unidades del turno; bloqueados cuando las horas del turno están aprobadas).
- Seguridad: admin de la agencia; escrituras solo con FINANZAS encendido (también en la base); negación RESTRICTIVE a
  ETNARA central; valores en finance_events, audit_log solo ids (FINANCE_*).
- Resolución: cobro = cliente → general; pago = excepción del cuidador → general; en feriado de la agencia primero las
  versiones de feriado. financeCalc.ts: enteros, redondeo mitad hacia arriba; día incompleto según la regla (revisión,
  proporcional o medio día fijo); margen bruto estimado (no es ganancia neta).
- API /organizations/:id/finance/* y /shifts/:id/finance, detrás de FINANZAS y del límite de escrituras.
- verifyFinanceServicesRates 28/28 (sobre main el verificador no llega a ejecutarse: no existen rutas ni tablas);
  npm test 504/504; rollback probado (limpio y abortado con datos).
- Siguiente: frontend (Finanzas → Servicios y Tarifas) en ETNARAMVP; gate F1. FINANZAS sigue apagado.

## 2026-10-24 — Finanzas F0: base financiera segura (claude/finanzas-f0-base-segura)

- Contexto: plan en Project doc claude/finanzas-auditoria-y-plan.md; F1 (servicios y tarifas) detenido hasta el PASS de F0.
- 118 (solo estrecha accesos, no modifica datos; no toca app_record_timesheet_from_checkout):
  interruptor FINANZAS (apagado); audit_log: filas de acciones financieras solo para ORGANIZATION_ADMIN y nunca
  ETNARA central (H-01: cuidadores, supervisores y central leían tarifas e importes; confirmado por ejecución);
  finance_events append-only, solo admin; negación RESTRICTIVE a central en timesheets, worker_financial_rates,
  pay_periods, pay_period_timesheets y finance_events; hoja aprobada y vínculo de periodo inmutables (H-03).
- Código: tarifas, aprobación y cierre de periodo escriben valores en finance_events y en audit_log solo ids;
  rangos de fecha en días de Puerto Rico (H-04: 21:30 AST caía en el día siguiente); periodo solapado → 409
  PAY_PERIOD_OVERLAP (H-05: era 500 con el mensaje de PostgreSQL en la respuesta); los 500 de periodos ya no
  devuelven el mensaje de la base de datos.
- Corrección del informe: H-02 (supervisor en RLS) ya estaba cerrado por 085 (*_admin_only); se re-verifica.
- verifyFinanceFoundation 22/22; control negativo sin 118: 10/22. npm test 487/487. Rollback probado (limpio y abortado).
- Siguiente: gate PASS de Rafa → F1 (servicios y tarifas). FINANZAS sigue apagado en todas las agencias.

## 2026-10-24 — PR 0: recuperación de contraseña por correo (claude/password-recovery-email)

- POST /auth/password-reset/request ahora responde de inmediato y crea el token y envía el correo después
  (antes esperaba al proveedor solo si la cuenta existía: ~410 ms frente a ~6 ms, revelaba la cuenta).
- Contador propio para las solicitudes de recuperación (`reset:<correo>`): pedir enlaces para un correo ya no
  bloquea el inicio de sesión de esa persona durante 15 min.
- Registro de errores: solo clase de error y SQLSTATE, nunca el correo.
- verifyPasswordRecovery 11/11 (en ambos CI), control negativo sobre main 8/11. Dos verificadores que leían el
  token justo después de la solicitud esperan ahora hasta 3 s.
- Frontend: páginas /forgot-password y /reset-password (PR del frontend). Teléfono/SMS: diseño aprobado, sin implementar.

## 2026-10-24 — Activity photos PR 2: upload, review, family viewing, HEIC (claude/activity-photos-upload, #208 draft)

- 116: one photo per activity, family access log (managers read), checked functions for upload, view,
  consent form and review with optimistic concurrency (`expectedStatus` → 409 PHOTO_STATUS_CHANGED).
- Separate private bucket `etnara-activity-photos` (Railway, ams) created 2026-10-24 with Rafa's
  approval; `PHOTO_STORAGE_*` set on the backend only as references (no redeploy). No public links,
  no presigned URLs; images streamed by the backend with permission checks on every request.
- Server-side sanitising: JPEG/PNG/WebP/AVIF via sharp; iPhone HEIC/HEIF via libheif (WASM, heic-decode
  2.1.0) in a worker thread (2 at once + 8 queued, then 503 PHOTO_BUSY; 30 s timeout; > 50 MP refused
  before decoding). Output always re-encoded JPEG, no EXIF/GPS/XMP/ICC (checked).
- Tests (synthetic images only, fixtures in tests/fixtures/*.heic): upload verifier 25/25, security
  31/31, npm test 500/500, full regression green. ACTIVITY_PHOTOS off everywhere; 180-day deletion off.
- Eligibility (approved by Rafa 2026-10-24): GET .../shifts/:id/photo-eligibility and
  .../care-events/:id/photo-eligibility → only { canAttach }. Upload re-checks everything (org, resident,
  author still with an ACCEPTED assignment on a non-cancelled shift, ≤ 12 h, consent) and holds the capture
  consent FOR SHARE until commit (revocation first → 409; revocation later waits). Verifier 33/33.
- Storage self-check at backend start (log PHOTO_STORAGE_SELF_CHECK, yes/no only) + scripts/checkPhotoStorage.ts.
- Next: Rafa's authorization to merge/deploy #208; frontend PR 3 (Caregiver Portal capture/upload).

## 2026-10-23 — Security & production-readiness audit, SmartMatch Gates 4-7 (claude/smartmatch-gate1-rls)

- Three independent reviews (RLS/permissions, integrity/concurrency, frontend/deps) + own checks of
  production compatibility. Report: Project doc claude/smartmatch-audit-report.md.
- 107 (narrows access, no data deleted): users writes own-row only (CRITICAL, pre-existing 014: any
  member could overwrite another user's email/password at DB level); shifts worker policy SELECT +
  status-only (HIGH: caregiver could move/re-point/delete their shift); cancelled shift final, completed
  only re-opens via check-in; schedule locked once journey/arrival exist; family_relationships reads
  scoped to people the reader is authorised for, inserts managers only (self-insert removed); Tower
  restrictive deny on notifications (own only) and SmartMatch tables; cross-agency jobs refuse user
  sessions; «Llegué» window (start-2h..end); upcoming shifts pinned to their address (backfill +
  trigger); history append-only; alert dedupe/closing on cancel/rejection; batch journey states;
  FILLED cancellable when its shift lost the caregiver.
- Code: updateShift manager-only (HIGH, HTTP); legacy PUT location keeps unsent fields, locks, notifies;
  arrival race → replay; review note hidden from caregivers; per-session write limit on new routes;
  «Hoy en ruta» range predicate + overnight; proxy-addr 2.0.8; ARRIVAL_ERROR code-only log.
- verifySecurityAudit 22/22 (negative control without 107: 9/22); CI replica 21/21; npm test 443/443.
- Compatibility: production frontend (main) against this backend 5/5; main's verifiers on the new
  schema pass except Phase 12.1 address save (rollback limitation: roll forward, backup first).

## 2026-10-23 — Gate 7 «ETNARA En Camino» (claude/smartmatch-gate1-rls)

- Decisions (user): all active authorised relatives see the journey; declared delays shown as declared
  (never an ETA); «Voy en camino» from start-2h to start+1h; agency alerts: no departure 30 min before
  (preventive), no arrival start+15 (existing 101), declared delay >= 30; family notices en camino,
  llegó, retraso, iniciado, finalizado; arrival under review shown to family only as «Llegada
  registrada»; delay reasons are categories (no free text). No GPS, no tracking, no routes, no ETA.
- 106: shift_journey_events (append-only, no coordinate columns, FORCE RLS + platform_phi_deny; insert
  by the assigned caregiver only; BEFORE INSERT validation in the DB: accepted assignment, confirmed
  shift, window, before arrival/check-in, delays <= 3 and not repeated, advisory lock per shift);
  app_shift_journey_state (derived: UNASSIGNED..CANCELLED; family gets no review flag); family notices
  via app_notify_shift_family (accepted assignment, not cancelled, can_receive_notifications,
  deduplicated); SHIFT_NOT_EN_ROUTE (worker tick) and SHIFT_DELAY_REPORTED (>= 30) to managers,
  resolved by departure / arrival / check-in.
- Reused: shift_arrivals, verification_events, SHIFT_STARTED / SHIFT_COMPLETED (no duplicate family
  notices), family-shifts endpoint (+journey), 60 s worker.
- Fixed (pre-existing): SHIFT_COMPLETED was never sent (status set to completed before notifying; 076
  hides completed shifts from the caregiver). Now notified first, same transaction.
- API: GET/POST .../shifts/:id/journey[/en-route|/delay] (idempotent, clientEventId, 404 when not the
  caller's shift), GET .../operations/journeys (managers). verifyGate7Journey 36/36 (added to both CI
  workflows); staging verifier G13-G15; npm test 437/437; CI replica 20/20.

## 2026-10-23 — Gate 6 close: family write authority, approvals vs shifts (claude/smartmatch-gate1-rls)

- Finding (wider than reported): family_relationships_own_or_staff (014, FOR ALL, no WITH CHECK) let any
  active member -- relatives (they hold an active membership) and caregivers -- update/insert/delete
  relationships in their org at DB level: own can_view_photos / can_participate_in_verification,
  re-point to another person, self-insert, revoke/delete others. HTTP: POST .../family/:id/revoke had no
  role check (any member could revoke another family's access).
- 104: reads unchanged (family_relationships_read = 014 USING); UPDATE/DELETE managers only; INSERT
  managers, or self-insert from own pending unexpired family invitation with default permissions
  (SECURITY DEFINER app_family_invitation_allows_self_insert); subject immutable trigger. Revoke route
  manager-only (403 FAMILY_MANAGER_ONLY). Secure access activation (SECURITY DEFINER) unaffected.
- 105: street / municipality / establishment change also clears the GPS confirmation (ZIP alone does not).
- Approving a family correction that changes the address used by upcoming shifts needs
  confirmUpcomingShifts:true (409 UPCOMING_SHIFTS_NEED_CONFIRMATION); shifts are never rewritten;
  assigned caregivers get SHIFT_LOCATION_CHANGED (also on the admin's own place edit).
- Noted, not fixed: legacy POST /family-invitations/accept fails since 086 (invitee cannot re-read the
  invitation); the product uses /access-invitations.
- Verifier 93/93 (control without 104: 4 FP checks fail); staging verifier 67; npm test 428/428; CI replica 19/19.

## 2026-10-23 — Gate 6 fix: GPS confirmation separate from address verification (claude/smartmatch-gate1-rls)

- iPhone finding: «Verificada» appeared without an exact point and navigation went to a street
  approximation. Two independent states now: verified_at (written address checked) and
  gps_confirmed_at/gps_confirmed_by_user_id (an admin explicitly confirmed the map point).
- 103 (additive): the two columns + CHECKs (pair; confirmed requires lat/lng); reverify trigger now
  clears verified_at on written-address edits and gps_confirmed_* on lat/lng edits; history kinds
  GPS_CONFIRMED / GPS_CHANGED. Existing rows keep verified_at; legacy coordinates stay unconfirmed.
- POST .../service-locations/:id/confirm-gps (managers; {latitude, longitude, confirm:true}; PR bounds).
  Shift service-location returns coordinates only when GPS is confirmed (+ gpsConfirmed); options
  carry gpsConfirmed; arrival proximity uses only confirmed coordinates (else NO_REFERENCE).
- verifyGate6ServiceLocations 82/82 (negative control 78/82); staging verifier +G9..G11 (66 checks,
  read-only probes); npm test 423/423; CI PostgreSQL replica 19/19.

## 2026-10-23 — Gate 6: service location, arrival, FILLED cancellation (claude/smartmatch-gate1-rls)

- User decisions: OpenStreetMap map without geocoding; proximity computed on the server and
  discarded (result + rounded distance only, radius 200 m); "Llegué" + "Iniciar" + "Finalizar";
  family address permission per relative, off by default.
- 100: care_recipient_locations (084) extended, not replaced: several addresses (primary/alternates),
  ZIP, verification (cleared on edit), establishment reuse without copy, history trigger, worker
  access log, shifts.service_location_id + audited changes, worker reads only the address of a shift
  assigned now, family read behind can_view_service_location (manager-only trigger), family
  correction requests with notifications. FORCE RLS + platform_phi_deny on every new table.
- 101: worker_location_consents (versioned, revocable), shift_arrivals (no coordinate columns,
  review path), SHIFT_LATE_ARRIVAL notices (app_notify_late_shift_arrivals + API background worker).
  Check-in/out no longer store device coordinates.
- 102: FILLED -> CANCELLED with reason category; blocked while a linked shift is active.
- verifyGate6ServiceLocations.ts 70/70 (negative control 66/70); staging verifier 61 checks; seed adds
  a synthetic address and familia@agencia-a.invalid. Full CI PostgreSQL replica 19/19.

## 2026-10-23 — SmartMatch Gate 5: Crear turno con esta cuidadora (claude/smartmatch-gate1-rls)

- Decision (user, option A): approval keeps meaning FILLED, no assignment. A separate admin action
  creates ONE real shift in the existing Turnos module, schedule/role fixed to the opportunity.
- Migration 099 (additive): smartmatch_opportunities.shift_id (unique, composite FK same agency,
  only FILLED, write-once trigger); shift_private_instructions (FORCE RLS: agency managers + the
  assigned worker via app_worker_has_shift_assignment; no family policy; platform_phi_deny).
  Reason: shifts rows are readable by family (shifts_family_read) -- instructions never go there.
- Turnos services: extracted insertShiftInTransaction / assignWorkerToShiftInTransaction (existing
  endpoints call them; behavior unchanged). POST .../smartmatch/opportunities/:id/shift does lock,
  re-validation (membership, credentials, availability, active recipient of the agency), shift,
  assignment (eligibility, duplicates, overlaps, SHIFT_ASSIGNMENT_PENDING), instructions, link in
  ONE transaction. GET .../shift-draft; GET/PUT .../shifts/:id/private-instructions.
- verifySmartMatchShifts.ts 30/30 (CI); staging verifier now 52 checks (T0-T9, cancels its shift).
- Gate 1 guard test tightened: only the RESTRICTIVE platform_phi_deny may mention app_is_superadmin().

## 2026-10-23 — SmartMatch Gate 5: notifications + privacy validation (claude/smartmatch-gate1-rls)

- Migration 098: AFTER INSERT trigger on smartmatch_application_events writes into the existing
  `notifications` table (in_app, no care_recipient_id). SUBMITTED -> every active admin of the
  same agency (not the applicant); APPROVED/REJECTED/CLOSED(OPPORTUNITY_FILLED) -> the caregiver,
  and the admins' SUBMITTED notification is marked read. Partial unique index makes it idempotent.
- Role label: predefined options or validated free text (no digits, honorifics, clinical or
  address words, max 60). Region must be one of the 78 Puerto Rico municipalities.
- Event history exposes consent_version on SUBMITTED (auditable consent).
- verifySmartMatchNotifications.ts 25/25 (12/25 without 098); verifySmartMatchDecisions.ts 49/49
  (E7 credential revoked after review -> blocked, H6 consent); staging HTTP verifier 44 checks.
- Next: Turnos integration ("Crear turno con esta cuidadora"), architecture review first.

## 2026-10-22 — SmartMatch Gate 3: integration hardening, two-agency flow (claude/smartmatch-gate1-rls)

- Catalog audit of every SmartMatch policy/grant/trigger found 4 gaps, each confirmed as
  app_runtime: FILLED could be reopened; schedule/place/role editable after publishing;
  opportunities insertable as PUBLISHED/FILLED; withdrawals could carry decision data.
  Migration 097 closes them (status-machine trigger binding every writer, terms locked
  after publish, INTERNAL DRAFT-only insert with server ids/timestamps, clean withdrawal).
- Publishing: any administrator of the agency may publish its drafts (was creator-only).
- scripts/verifySmartMatchTwoAgencyFlow.ts: 66 HTTP checks, two agencies in parallel,
  cross-agency/family/supervisor/platform attacks, history privacy, zero assignments.
  Negative controls: without 097 -> 69/77 RLS; old publish rule -> 58/64 flow.
- Railway etnara-smartmatch-staging: DATABASE_URL references its own Postgres (isolated)
  but as the superuser, i.e. RLS would be bypassed; NODE_ENV invalid. See Gate 3 report.

## 2026-10-22 — SmartMatch Gate 2: agency decisions, re-apply, history (claude/smartmatch-gate1-rls)

- Migration 096: re-apply after withdrawal (partial unique index: one non-withdrawn
  application per caregiver/opportunity; rejected/approved still block); deferred
  constraint trigger rejects a submission that commits after the opportunity closed;
  agency decision UPDATE policy (admin of own agency, PENDING only, never own
  application, signed by session user); approval CHECK requires server checks (COALESCE:
  a NULL CHECK would otherwise pass); append-only smartmatch_application_events written
  only by trigger (not audit_log: every org member can read audit_log); opportunity
  policy split so an admin other than the creator can mark FILLED (092's FOR ALL
  WITH CHECK created_by = me blocked it); created_by/organization_id not updatable.
- Service/routes (smartmatch.applications.*): apply (consent v1), withdraw, my-applications,
  review queue, review with live checks, decision (lock opportunity -> application, fresh
  credentials via evaluateWorkerEligibilityInTransaction, availability, consent; blocks when
  unverifiable; FILLED, no assignment; closes other pending as OPPORTUNITY_FILLED), events.
- scripts/verifySmartMatchDecisions.ts: 47 HTTP checks incl. concurrency (stress 15/15);
  verifySmartMatchRls.ts now 63 checks. Both wired into CI.
- Next step (Gate 3/4): integration hardening, then frontend-v23 UI.

## 2026-10-22 — SmartMatch Gate 1: real caregiver role, network lock, applications RLS (claude/smartmatch-gate1-rls)

- Root cause of the RLS recursion seen in Gate 0: the SmartMatch branch predated main's
  079/081 recursion fixes. Not schema drift: confirmed read-only via the live deploy log
  (079/081 registered; no SmartMatch migrations applied there). Main merged into this branch.
- Migration 095: caregiver access = WORKER role + active worker membership (094 required a
  non-existent CAREGIVER role, so discovery always returned 0 rows); NETWORK blocked by a
  CHECK constraint (applies to every writer); caregiver submit/read/withdraw policies with
  required consent (consented_at + consent_version); organization_id denormalized onto
  applications with a composite FK so policies are acyclic under FORCE RLS; agency
  policies moved onto app_is_org_admin(). No approve/reject privilege for app_runtime.
- scripts/verifySmartMatchRls.ts: 47 attacks as app_runtime on the real migration chain
  (wired into etnara-ci.yml and smartmatch-postgres.yml, which no longer uses a fake schema).
  Negative control without 095: 37/47 (detects role and NETWORK bugs).
- Next step (Gate 2): transactional decision function + endpoints (apply, withdraw,
  my-applications, eligibility, approve/reject → FILLED, no assignment).
## 2026-10-22 — Phase 12.4 offline check-in/out + caregiver session (gate/12.4-offline-mode)

- Migration 087 (additive): verification_events.client_event_id (unique per
  org + worker membership) and recorded_offline. Definer
  app_find_own_verification_event() answers a late retry for the caller's own
  record after the visit closed (076 hides it otherwise).
- check-in/out accept clientEventId, occurredAt, recordedOffline. occurredAt:
  not in the future (2 min skew), not older than 7 days, check-out after its
  check-in. A retry returns the stored row (200, replayed); concurrent
  retries are safe (ON CONFLICT). recorded_offline = device waited for
  signal OR arrived > 2 min late. Timesheet hours use the real times.
- getVerification exposes recordedOffline; agency timesheets expose
  recorded_offline.
- Login: caregiver-only accounts (only WORKER, active) get
  WORKER_SESSION_DURATION_HOURS (default 168, max 168) and keepSignedIn=true.
  Staff, family and platform keep SESSION_DURATION_HOURS.
- scripts/verifyOfflineCheckInOut.ts (17 checks, in CI). Full regression on
  a fresh DB: all verify scripts PASS; 338 unit tests.

## 2026-10-22 — Phase 12.4a close open tenant policies (gate/12.4a-close-open-tenant-policies)

- Migration 086: the PERMISSIVE FOR ALL "<table>_tenant_isolation" policy on 12
  tables (assignments, assignment_history, consent_records, family_invitations,
  organization_memberships, organization_worker_memberships, professional_scope,
  user_roles, verification_events, verification_overrides, worker_eligibility,
  worker_roles) let any active member (family, caregiver) read AND write every
  row of the organization. Each is now RESTRICTIVE (same org + active
  membership, or platform; self lookup and legacy token lookup kept).
- Reads: structural tables keep a member_read inside the agency (messaging,
  notifications and /me depend on it). verification_events and assignments
  writes go only through the existing manager / own-worker / family policies;
  check-ins are no longer readable by other caregivers.
- Writes: managers (definer helper), establishment admins for caregiver
  memberships and eligibility, the caregiver for its own eligibility. 085
  authority still limits memberships/roles.
- New definer helpers: app_is_any_establishment_admin(),
  app_is_own_worker_membership(id), app_shift_has_open_check_in(shift) — used by
  check-out so a co-worker still on the shift keeps it in progress.
- scripts/verifyTenantPolicyClosure.ts (22 checks, in CI): failed 13/22 before
  086, 22/22 after. Full regression on a fresh DB: all verify scripts PASS;
  332 unit tests; HTTP smoke identical to baseline.
- Follow-ups: tighten reads on structural tables per role; legacy
  POST /family-invitations/accept is unused and already blocked by 085.

## 2026-10-22 — Phase 12.3 staff roles + existing accounts (gate/12.3-staff-roles-existing-accounts)

- POST /organizations/:id/team/roles {membershipId | workerMembershipId, role,
  enabled}: ORGANIZATION_ADMIN gives or removes SUPERVISOR/ADMINISTRATOR to
  someone already in the agency. A caregiver keeps WORKER (decision: both
  roles). Guards: cannot remove own admin, never the last admin (advisory
  lock), caregiver must have an activated account. RLS from 085 unchanged.
- Team list exposes workerMembershipId for staff who also work shifts.
- POST /platform/admin-invitations/accept (authenticated): an existing ETNARA
  account accepts a staff invitation; the SQL function checks the invited email
  is this user (INVITATION_IDENTITY_MISMATCH otherwise).
- Verification: scripts/verifyStaffRolesAndExistingAccounts.ts 18/18 in CI.
  No migration.

## 2026-10-22 — Phase 12.2 team invitations + administrator authority (gate/12.2-team-invitations-admin-authority)

- Migration 085:
  - SECURITY DEFINER helpers app_is_org_admin(), app_is_org_manager_definer(), app_role_code().
  - CLOSED A PRIVILEGE GAP: user_roles and organization_memberships had one
    permissive FOR ALL policy without WITH CHECK, so any active member
    (caregiver, family) could write roles/memberships directly as app_runtime.
    RESTRICTIVE write policies now require an org administrator or the
    platform; a supervisor may grant only WORKER/FAMILY. No app code wrote
    these tables as app_runtime (all writes are SECURITY DEFINER functions).
  - access_invitations.staff_role (ORGANIZATION_ADMIN | SUPERVISOR) for type
    organization_admin; trigger defaults to ORGANIZATION_ADMIN; only org admins
    or the platform may read/create/change these rows. Activation grants
    staff_role; inspection shows "Supervisor de la organización".
  - Rates, timesheets and pay periods: RESTRICTIVE admin-only policies.
- New module team: GET /organizations/:id/team, POST .../team/invitations
  {email, role}, POST .../team/invitations/:id/revoke — ORGANIZATION_ADMIN only.
- Timesheet and pay-period services require app_is_org_admin(); pay-period
  routes now return 403 (was 500) when forbidden.
- Verification: scripts/verifyTeamAndAdminAuthority.ts 28/28 in CI.
- Limitation: inviting an email that already has an ETNARA account is not
  supported yet (ACCOUNT_ALREADY_EXISTS, unchanged activation behavior).

## 2026-10-22 — Agency plain language (fix/agency-plain-language)

- Planning and coverage texts use real Spanish plurals instead of "(s)"/"(es)".
- Operational alerts name the resident by preferred name when set
  (COALESCE(preferred_name, first + last)), matching the agency screens.
- Test: tests/fixAgencyPlainLanguage.test.ts. No migration or API-shape change.

## 2026-10-22 — Coverage truth + alert time (fix/coverage-truth-and-alert-time)

- Workforce planning counts a shift as covered only with an ACCEPTED
  assignment (same rule as operations.service `!shift.accepted`). Texts now say
  "cuidador confirmado".
- Operational alert detail formats the shift start in America/Puerto_Rico
  without seconds (`formatShiftStart`); Railway runs in UTC, so the old
  `toLocaleString("es-PR")` showed times 4 hours off.
- Test: tests/fixCoverageTruthAndAlertTime.test.ts. No migration, no RLS change.
- Pairs with ETNARAMVP fix/agency-coverage-compliance-truth.

## 2026-10-21 — Phase 12.0 offline-safe care events (gate/12.0-offline-safe-care-events)

- Migration 083 (renumbered from 080 to avoid a clash) adds nullable `care_events.client_event_id` with a partial
  unique index on (organization_id, organization_worker_membership_id,
  client_event_id). Additive only; RLS policies unchanged.
- POST care-events accepts optional `clientEventId` and `occurredAt`. A retry
  returns the stored row (200, `replayed: true`) before the active-visit guard;
  concurrent retries resolve through ON CONFLICT DO NOTHING; no duplicate
  family notification. `occurredAt` must be at or after the active check-in and
  no more than 2 minutes in the future. Reusing an id for another record is 409.
- After check-out the shift is invisible to the worker (076), so the app must
  deliver pending records before letting the caregiver finish the visit.
- FOUND AND FIXED (migration 081): 076 made app_worker_has_shift_assignment read
  shifts and verification_events, whose worker policies call the same helper.
  Under app_runtime this recursed until PostgreSQL killed the backend (signal 9)
  and restarted the whole server when a caregiver accepted a shift. 081 keeps
  the 076 body verbatim and makes the helper SECURITY DEFINER with a fixed
  search_path (same pattern as 079).
- FOUND, NOT FIXED: accepting an assignment logs "messaging synchronization
  failed: could not determine data type of parameter $4" in
  syncAssignedWorkerConversationAccess; the acceptance succeeds but the worker
  may not be added to the recipient conversation.
- Validation on fresh PostgreSQL 16: bootstrap x2, tenant isolation, platform
  PHI boundary, invitation activation, new verifyCareEventIdempotency (17/17),
  76 files / 250 tests, build and diff check pass.
- Exact next step: Rafa's gate PASS, then deploy; the Railway pre-deploy bootstrap applies 083 before
  the frontend offline queue ships.

## 2026-10-21 — Fix: caregiver never joined the recipient conversation (fix/assignment-messaging-sync)

- Accepting a shift logged "messaging synchronization failed: could not
  determine data type of parameter $4" from an untyped `${roomId} IS NOT NULL`.
- Root cause was deeper: message_threads_read only shows threads the user already
  participates in, so the accepting worker could never SELECT the thread to join.
  Even with the cast the INSERT…SELECT inserted 0 rows.
- The thread is now resolved with the existing SECURITY DEFINER helper
  app_find_family_thread_id() (migration 035); the INSERT stays under
  message_thread_participants_write (self only, authorized recipient only).
  No new privileged function, no RLS change.
- verifyAssignmentMessagingSync.ts: 3/6 before the fix, 7/7 after, including a
  direct RLS attack (joining an unassigned recipient's thread is rejected). Wired into CI.
- Regression: tenant isolation, platform PHI, invitations, 88 files / 272 tests,
  build and diff check pass.

Project: ETNARA Care
Repository: ETNARA-Backend
Branch: phase-10/10.0-multi-agency-compliance

## 2026-10-21 — Phase 12.1 recipient address and directions

- Migration 084 adds `care_recipient_locations` (address line, municipality,
  access notes, optional paired coordinates) in its own table so RLS controls
  the address independently of the recipient row.
- Managers (ORGANIZATION_ADMIN, SUPERVISOR) read and write. A worker reads only
  while `app_worker_has_recipient_assignment()` is true (assigned, not-ended
  shift or open visit) and never writes. Family members and platform
  administrators get no access. No DELETE grant; clearing is an UPDATE.
- A SECURITY DEFINER trigger rejects a location whose organization differs from
  its recipient's (CARE_RECIPIENT_LOCATION_ORG_MISMATCH).
- New routes: GET and PUT `/organizations/:organizationId/care-recipients/:recipientId/location`.
- Verification: `scripts/verifyRecipientLocationAccess.ts` (21/21, HTTP + RLS
  attacks) added to CI; the table is included in the platform PHI boundary.
- Exact next step: gate PASS from Rafa, then the frontend (agency edit fields,
  caregiver "Cómo llegar" card). Publish only after Railway returns and 084 is applied.

## 2026-09-27 — Phase 10.0 multi-agency establishments

- Reuses the existing organization tenant and locations hierarchy; no parallel
  agency or establishment model was created.
- A user may belong to multiple organizations, but every request operates
  against exactly one selected organization and always filters by its ID.
- Organization managers can list, create, edit, archive and reactivate their
  establishments. Physical deletion is unavailable and changes are audited.
- PostgreSQL RLS independently enforces tenant membership for reads and
  manager authority plus tenant identity for writes.
- No Puerto Rico regulatory requirement or automatic compliance rule was
  introduced in this phase.
- Exact next step: complete local validation, publish the coordinated PRs,
  merge only after CI passes, and verify Railway before the frontend deploy.

## 2026-09-26 — Phase 9.4 B2B Agent Center stability close

- Preserved Operations, Compliance, Coverage and Care Quality as independent
  manager-only contracts with their own immutable audit records.
- The coordinated Agent Center is intentionally a frontend composition and
  introduces no duplicate backend decision engine or aggregate data contract.
- Family remains outside every organization-wide briefing and no regulatory
  requirement was added or inferred.
- Added dedicated Phase 7.9 regression coverage for manager authority,
  organization isolation, immutable pay-period snapshots and exception gates.
- Published and merged in backend PR #57 after TypeScript, all 106 tests,
  build, CI and PostgreSQL 16 validation passed.

## 2026-09-26 — Phase 9.3 assisted Care Quality Agent

- Added a manager-requested quality briefing derived from completed shifts,
  verification events, configured required care events, open observations and
  incidents without documented follow-up.
- The agent ranks at most five objective documentation gaps and opens the
  existing human workflow without modifying any care record.
- Each run records organization-scoped counts and priority keys in immutable
  manager-only history. Family receives no route or contract.
- No external model receives data, and the agent cannot create/edit notes,
  review observations, resolve incidents or make clinical conclusions.
- Published and merged in backend PR #56 after TypeScript, all 104 tests,
  build, PostgreSQL 16 validation and CI passed; Railway serves the protected
  quality-agent route.

## 2026-09-26 — Phase 9.2 assisted Coverage Agent

- Added a manager-requested coverage briefing for real uncovered shifts in the
  next seven days.
- The agent reuses fresh coverage recommendations, reads the latest staged
  campaign and ranks at most five shifts by urgency and current response state.
- Recommendations open the existing shift workflow; no offer, assignment,
  cancellation, eligibility change or campaign mutation occurs automatically.
- Each run records organization-scoped counts and priority shift IDs in
  immutable manager-only history. Family receives no route or contract.
- Published and merged in backend PR #55 after 100/100 tests, build, PostgreSQL
  16 validation and CI passed; Railway serves the protected agent route.

## 2026-09-26 — Phase 9.1 assisted Compliance Agent

- Added a manager-requested compliance briefing using fresh eligibility,
  platform/organization verification state and real 30-day expirations.
- The agent ranks at most five active caregivers, explains blockers and opens
  the existing profile or policy workflow without changing any record.
- Each run records organization-scoped counts and priority membership IDs in
  immutable manager-only history.
- Family receives no route. No external model receives data, and the agent
  cannot approve/reject credentials, change eligibility, activate workers,
  upload documents or modify policy.
- Published and merged in backend PR #54 after 96/96 tests, build, PostgreSQL
  16 validation and CI passed; Railway serves the protected agent route.

## 2026-09-26 — Phase 9.0 assisted Operations Agent

- Added a manager-requested advisory briefing derived only from the real
  Phase 8.0 operational center.
- The agent ranks at most five current priorities, explains each reason and
  recommends the existing human workflow without performing the action.
- Every run is organization-scoped and immutably audited with its counts and
  priority alert keys; only managers can read the history.
- No data is sent to an external model. Family receives no route, and the
  agent cannot assign/cancel shifts, approve records or make clinical decisions.
- Published and merged in backend PR #53 after 92/92 tests, build, PostgreSQL
  16 validation and CI passed; Railway serves the protected agent route.

## 2026-09-26 — Phase 8.0 agency operations and automation

- Added a manager-only center derived from real shifts, verification events,
  credentials, incidents and timesheets.
- Alerts cover uncovered shifts, missed check-ins, expiring credentials,
  unresolved incidents and hours requiring review.
- Escalation revalidates the source, is idempotent and auditable, and notifies
  active Supervisors without making the underlying decision automatically.
- Published and merged in backend PR #52 after 88/88 tests, build, PostgreSQL
  16 validation and CI passed; Railway serves the protected endpoint.

## 2026-09-22 — Phase 7.8 timesheets, billing and payroll preparation

- A completed, accepted shift now produces one idempotent timesheet from its
  paired check-in and check-out. Workers cannot insert financial records or
  read rates directly.
- Organization managers can configure hourly worker-pay and agency-bill rates,
  review recorded time, approve it or dispute it with an explanation.
- Approved totals use integer cents and a frozen rate snapshot, so later rate
  changes do not rewrite history. Approved records cannot be reopened.
- Rate changes and every timesheet decision are recorded in the append-only
  audit log; all financial data remains organization-scoped and unavailable to
  Family.
- This phase calculates preparation totals only. ETNARA does not move money,
  execute payroll or issue invoices.
- Backend TypeScript build and all 85 tests pass locally.
- Exact next step: validate migration 058 on PostgreSQL 16, review the final
  diff and publish with the frontend only after explicit authorization.

## 2026-09-22 — Phase 7.7 planning runtime hotfix

- Fixed the live forecast query by explicitly casting all planning-horizon
  parameters to PostgreSQL `integer` before date arithmetic.
- Preserved the existing manager authorization, tenant context, eligibility
  rules and read-only planning behavior.
- Added a regression that requires every date-arithmetic horizon parameter to
  remain explicitly typed.
- Backend PR #48 was merged after TypeScript, build, all 80 tests, PostgreSQL
  validation and diff-safety checks passed.
- Railway remains healthy and serves the forecast route behind authentication.
- Exact next step: validate one authenticated live forecast from Administration.

## 2026-09-21 — Phase 7.7 predictive workforce planning

- Added a manager-only, organization-scoped forecast for 7, 14 or 30 days.
- Demand comes from real scheduled shifts and their required operational role;
  migration 057 safely backfills existing shifts from active assignments.
- Known capacity uses only currently eligible workers, declared weekly
  availability and future unavailability periods. Unconfigured availability is
  reported as uncertainty and is never invented as capacity.
- The forecast explains daily and role-specific coverage gaps, uncovered
  shifts and upcoming credential expirations without creating or changing an
  assignment.
- New shift assignments preserve the required role, and coverage campaigns
  retain the same role label.
- Backend TypeScript build and all 79 tests pass locally.
- Exact next step: validate migration 057 on PostgreSQL 16, review the final
  diff and publish only after explicit authorization.

## 2026-09-21 — Phase 7.6.2 compliance self-service

- Eligibility now selects the most specific requirement set for the worker's
  organization and internal role, with organization and platform fallbacks.
- Organization managers can read and update credential requirements by worker
  role through tenant-scoped endpoints; no endpoint accepts a manual aptitude
  value.
- Every policy change records before/after snapshots in the append-only audit
  log, and the compliance history also includes worker activation changes.
- Migration 056 requires real Admin/Supervisor authority at the RLS layer for
  organization requirement-set writes, in addition to the service guard.
- Backend PR #44 was merged after build, 75/75 tests, PostgreSQL migration
  validation and every CI check passed.
- Credential-document upload remains intentionally deferred to the final
  technical close and does not block this phase.
- Railway applied migration 056, remains healthy and serves the protected route.
- Exact next step: validate one role-policy change in the live Admin portal.

## 2026-09-20 — Caregiver identity hotfix

- Added an authenticated, tenant-scoped self-profile endpoint that resolves a
  caregiver only from the session user and active organization.
- The endpoint returns the real worker display name and organization-specific
  internal role without weakening workforce RLS or exposing another worker.
- Backend PR #42 was merged after TypeScript, 72/72 tests and all CI checks
  passed; Railway serves the new protected endpoint.
- Exact next step: validate Carlos and Rafael after signing out and back in.

## 2026-09-20 — Phase 7.6.1 platform credential verification

- Added a platform-only queue of real, current credential documents across
  organizations; organization roles cannot grant access to it.
- Platform decisions are now bound to the current stored-file version, retain
  immutable history and require an audit note on rejection.
- Work eligibility reads only the latest decision for the current file, so a
  replacement document returns to pending and a rejection blocks assignment.
- Document downloads use short-lived private URLs after platform authority and
  current-file ownership are revalidated.
- `/me` exposes independently verified platform authority, and only the exact
  demo administrator is seeded into that authority table.
- Backend PR #40 was merged after TypeScript, 71/71 tests, migration 055 and
  the full idempotent migration set passed on PostgreSQL 16.
- Railway deployed successfully: health returns HTTP 200 and the new protected
  verification-queue route returns the expected HTTP 401 without a session.
- Exact next step: validate one real document approval and one rejection using
  the demo platform administrator.

## 2026-09-20 — Demo caregiver eligibility correction

- The eligibility engine remains authoritative: active membership alone never
  grants permission to work.
- Staging bootstrap now gives every active caregiver in the exact organization
  `Cuidado en Casa Demo` a complete set of valid, fictitious and platform-
  verified demo credentials.
- The correction is idempotent, never changes another organization, never
  weakens RLS and preserves expired or revoked credential history by creating a
  new valid demo record only when necessary.
- This supplies eligible demo candidates to validate Phase 7.5 staged waves
  while the real platform-verifier workflow remains separate.
- Backend TypeScript build and all 67 tests pass.
- Exact next step: review the final diff, commit locally and publish only after
  explicit authorization.

## 2026-09-20 — Phase 7.5 staged coverage escalation

- A coverage campaign now snapshots every currently recommended candidate and
  exposes only one ranked wave of three caregivers at a time.
- Each wave has a bounded 30-minute response window. A concurrency-safe
  background worker expires unanswered offers and activates the next wave;
  an all-declined wave progresses immediately.
- One interested response stops further escalation. ETNARA never creates an
  assignment; Administration retains the existing final assignment action.
- Queued caregivers cannot see an offer before activation and every caregiver
  continues to receive only the work window and requested role.
- Assignment or cancellation withdraws pending and queued offers without
  deleting campaign history. Exhausted campaigns can be retried explicitly.
- Backend PR #37 was merged after TypeScript, 67/67 tests, PostgreSQL 16
  migration validation, invitation verification and diff safety passed.
- Railway applied migration 054 and the production health endpoint returned
  HTTP 200 before the frontend was published.
- Exact next step: validate one timed second-wave progression with real roles.

## 2026-09-20 — Coverage-offer response hotfix

- Live validation reproduced an HTTP 500 after María selected "Estoy
  disponible" on a valid Phase 7.4 offer.
- The worker transaction was attempting to enumerate privileged manager
  memberships directly; tenant RLS correctly blocks that lookup.
- Migration 053 adds a narrowly scoped, validated SECURITY DEFINER notifier,
  matching the established assignment-response notification pattern.
- Published and merged in backend PR #36; Railway deployment and the live
  caregiver response were successfully validated.

## 2026-09-20 — Phase 7.4 collaborative open-shift offers

- Administration can offer an uncovered shift to the three highest-ranked
  eligible and available caregivers without creating an assignment.
- Caregivers receive only the work window and requested role; resident identity,
  care plans and clinical information remain unavailable before assignment.
- Each caregiver explicitly answers available or unavailable, and Administration
  sees the responses while retaining mandatory final assignment control.
- Campaigns and offers are organization-scoped with row-level security,
  duplicate-open-campaign protection and transactional shift-state locking.
- A final assignment closes the campaign and withdraws every pending offer.
- Backend TypeScript build and all 61 tests pass.
- Published and merged in backend PR #34. Pull-request CI, PostgreSQL 16
  migration validation and Railway deployment passed; health returned HTTP 200
  and the protected coverage-offer route is live.
- Exact next step: validate one Admin → caregiver → Admin response cycle using
  real organization roles.

## 2026-09-20 — Availability save hotfix

- Added `PUT` to the exact-origin CORS allowlist so the GitHub Pages caregiver
  portal can complete the availability-save preflight.
- Added migration 051 granting the least-privilege `app_runtime` role access to
  the three availability tables; tenant RLS remains authoritative.
- Backend TypeScript build and all 57 tests pass.
- Exact next step: publish and validate the live preflight and save workflow.

## 2026-09-20 — Phase 7.3 worker-declared availability

- Caregivers can maintain their own weekly work windows and future periods of
  unavailability through an authenticated, organization-scoped API.
- Migration 050 stores availability separately from assignments, protects it
  with manager-or-self row-level security and preserves eligibility as the
  authoritative work gate.
- Coverage recommendations now explain declared availability and exclude a
  configured caregiver when the proposed turn falls outside it or overlaps a
  time-off block.
- Unconfigured availability remains a visible, non-blocking rollout state;
  ETNARA never creates an assignment from a recommendation.
- Backend TypeScript build and all 56 tests pass.
- Published and merged in backend PR #31. Pull-request and post-merge CI passed;
  Railway health returned HTTP 200 and the protected availability route is live.
- Exact next step: validate one saved caregiver schedule and one blocked
  coverage recommendation through the live role workflow.

## 2026-09-19 — Phase 7.2 assisted coverage intelligence

- Added a manager-only recommendation endpoint for a real resident and shift
  window; it performs no assignment mutation.
- Candidates are ranked deterministically from fresh work eligibility,
  schedule conflicts, completed-shift continuity and upcoming seven-day load.
- Ineligible workers and workers with overlapping pending/accepted shifts are
  never marked recommended, and every candidate includes reasons and blockers.
- Backend TypeScript build and all 53 tests pass.
- Published and merged in backend PR #30. Pull-request and post-merge CI
  passed; Railway health returned HTTP 200 and the protected recommendation
  route returned the expected unauthenticated response.
- Exact next step: validate one recommended and one blocked candidate through
  the live Administration workflow.

## 2026-09-19 — Phase 7.1 individual care plans

- Activated the existing versioned `care_plans` model through a real API.
- Plan details now have a validated structure for support level, goals,
  instructions, precautions and caregiver tasks.
- Saving creates a new version, supersedes the prior active version and never
  deletes plan history.
- Migration 049 narrows plan reads to managers and assigned workers and limits
  writes to managers; Family receives no raw plan endpoint.
- Backend TypeScript build and all 50 tests pass.
- Phase 7.1 was published and merged in backend PR #29; CI and Railway health
  validation passed before the paired frontend deployment.

## 2026-09-15 — Phase 6 end-to-end operational synchronization

- Check-in and final checkout now create idempotent, recipient-scoped in-app
  notifications for active organization managers and opted-in authorized
  Family members.
- Notification responses expose the shift destination without leaking
  verification method, location or other operational details to Family.
- The accepted-assignment and current work-eligibility gates remain
  authoritative before check-in; care activities still require an active
  visit, and incident/message authorization remains unchanged.
- Phase 5.9 private-document transport remains deferred and isolated.
- Backend build and all 47 tests pass.
- Exact next step: publish the coordinated Phase 6 backend/frontend changes
  after explicit authorization, deploy backend first, then validate one full
  Admin → María → Family turn in staging.

## 2026-09-13 — Secure credential upload hotfix

- Live Safari validation proved that credential metadata saves correctly while
  direct browser PUTs to the Railway bucket are blocked by bucket CORS.
- Added an authenticated, manager-only binary upload endpoint that validates
  organization/worker/credential/file ownership, MIME type and the declared
  byte length before the backend writes the private object to Railway storage.
- The existing completion step still performs a HEAD check and preserves the
  immutable document-version and review history.
- No authentication, RLS, Family exposure or database schema changed.
- Local TypeScript build and all 42 backend tests pass.
- Exact next step: publish, merge, wait for Railway, then deploy the paired
  frontend and validate one PDF/JPG/PNG upload from Safari.

### Live follow-up

- The frontend and backend hotfixes were confirmed live, but Railway still
  returns a generic server error while writing or verifying the object.
- Added bounded diagnostics containing only operation, error name/code and HTTP
  status. No tenant, worker, credential, filename, object key, request body,
  database statement or storage secret is logged.
- Exact next step: deploy the diagnostic, reproduce once, inspect Railway logs,
  then correct the proven storage-provider response.

## Current Backend Checkpoint

The recovered backend work is implemented, reviewed, and published in draft PR #3:

- migrations 038/039
- messaging auto-participant fix
- idempotent participant backfill
- notifications for care events
- notifications for incidents
- family-safe curated endpoints for observations
- family-safe curated endpoints for incidents
- family-safe curated endpoints for shifts / check-in / check-out
- security fix blocking Family from raw / uncurated endpoints
- regression testing for Family data leakage

Additional corrections completed:

- Family access requires an active FAMILY membership.
- Family observations are limited to reviewed records.
- Failed migrations roll back and are not marked as applied.
- Migration execution is protected by an advisory lock.
- The demo password is supplied through `DEMO_PASSWORD`, never source code.
- Local build, 9 tests, and npm audit pass.
- GitHub CI passed on the published backend commit.

## Mandatory Next Step

PostgreSQL 16 validation now passes: all migrations install from an empty
database and a second bootstrap completes idempotently. Obtain explicit approval
before merging PR #3 and deploying it to Railway.

## Current Product Priority

Establish reliable real-data connectivity between:

- Caregiver / Worker
- Family
- Administration

Priority order:

1. Messaging
2. Administration real data
3. Care timeline / care events
4. Shifts / check-in / check-out
5. Notifications
6. Family-safe observations / incidents

## Deployment Notes

Backend staging is deployed on Railway.

Frontend is deployed through GitHub Pages.

Verify actual deployment configuration before changing deployment behavior.

## Session Handoff

### 2026-09-12 — Phase 5.4 actionable notifications and safe cancellation

- Notification responses now include the family-safe recipient id and resolve
  assignment notifications to their shift through an owner-checked,
  narrowly-scoped SECURITY DEFINER helper.
- Administrative cancellation preserves the shift and assignment history and
  is limited atomically to future, unstarted `unassigned` or `confirmed`
  shifts; invalid state changes return a conflict.
- Public helper execution is revoked; only `app_runtime` may execute it.
- Local TypeScript build and all 27 backend tests pass.
- Exact next step: publish the backend PR, pass PostgreSQL 16 migration checks,
  merge, and verify Railway migration 044 before publishing the frontend.

### 2026-09-11 — Phase 5.3 manager assignment notifications

- Confirmed live that caregiver accept/reject succeeds while the Admin inbox
  remains empty.
- Root cause: the caregiver RLS context cannot enumerate privileged manager
  memberships, so the previous notification query inserted zero rows without
  raising an error.
- Added a narrowly-scoped, idempotent SECURITY DEFINER function that first
  proves the caller is the active assigned worker and the stored response
  matches the requested notification type, then notifies only active Admins
  and Supervisors in the same organization.
- Public execution is revoked; only `app_runtime` can call the helper.
- Local TypeScript build and all 25 backend tests pass.
- Exact next step: publish, pass PostgreSQL CI, merge, verify Railway migration
  043, then validate one fresh response appears in the Admin inbox.

### 2026-09-10 — Assignment-response production diagnostics

- The caregiver shift list and detail now load, but accepting or rejecting a
  pending assignment still returns `INTERNAL_ERROR` in Railway.
- Added bounded server-side logging for unmatched `respondToMyAssignment`
  failures: operation, error name/message, and PostgreSQL code only.
- Client responses remain generic and no request body, user ID, organization
  ID, shift ID, SQL text, or clinical data is logged.
- Exact next step: deploy this diagnostic hotfix, reproduce one assignment
  response, and use the Railway error to implement the smallest proven fix.

### 2026-09-10 — Caregiver shift production diagnostics

- Railway bootstrap now completes and migration 042 is recorded, but the live
  caregiver shifts endpoint still returns `INTERNAL_ERROR`.
- Added bounded server-side logging for unmatched `listMyShifts` failures:
  operation, error name/message, and PostgreSQL code only.
- Client responses remain generic and no request body, user ID, organization
  ID, SQL text, or clinical data is logged.
- Exact next step: deploy this diagnostic hotfix, reproduce the read-only
  caregiver shifts request, and use the resulting Railway error to implement
  the smallest corrective migration or query fix.

### 2026-09-09 — Railway migration startup hotfix

- Live caregiver reads and assignment responses returned `INTERNAL_ERROR`
  after Phase 5.2 because Railway started the API without applying migration
  042 to its persistent database.
- Production startup now runs the existing idempotent staging bootstrap before
  launching the server, applying only migrations not recorded in
  `schema_migrations` and preserving existing data.
- A regression test requires the migration gate to remain in the production
  start command.
- Exact next step: validate, publish, merge after approval, then verify the
  caregiver shifts endpoint and assignment response against Railway.

### 2026-09-09 — Phase 5.2 assignment responses

- New assignments start pending; pre-existing assignments migrate as accepted.
- The authenticated assigned worker can accept or reject exactly once.
- Check-in requires an accepted assignment.
- Rejection preserves the response record and releases the shift for a new
  assignment; rejected records do not grant coverage or messaging access.
- The assigned worker and organization managers receive in-app notifications.
- Local build and all 20 backend tests pass; GitHub CI will validate every
  migration twice against PostgreSQL 16.
- Exact next step: publish the coordinated backend PR and wait for CI before
  requesting merge authorization.

### 2026-09-08 — Family-safe caregiver identity and credentials

- Family shift summaries now include the assigned caregiver display name and
  only verified, active credential summaries; document and internal review
  fields remain excluded.
- Added authenticated caregiver `GET /organizations/:id/me/credentials` using
  the worker resolved from the session rather than a client-supplied worker ID.
- Demo seed adds idempotent, explicitly fictitious verified credentials for
  María, including CPR expiring in 45 days to validate the warning state.
- Raw credential routes now reject Family; only managers/platform admins and
  the worker themself may access them.
- Backend build and 15/15 tests pass.
- Production remains unchanged. Exact next step: final diff review, commit, and
  request authorization to publish the coordinated backend PR first.

### Completed
- Backend recovery and security review completed.
- Draft backend PR #3 published.
- Local TypeScript/build/tests/audit validation passed.

### Files Changed
- Backend family-safe access, messaging, notifications, migrations, and tests.
- `.github/workflows/etnara-ci.yml` adds real PostgreSQL migration validation.

### Tests Run
- 9 local tests passed.
- TypeScript/build passed.
- npm audit reports 0 vulnerabilities.
- GitHub CI initial run passed.

### Failures / Risks
- No known validation failures remain.
- Railway deployment and post-deployment checks remain pending.
- Railway deployment remains intentionally untouched.

### Uncommitted Work
- This final validation checkpoint only.

### Exact Next Step
- With user approval, merge PR #3, monitor Railway, and verify migrations 038-040.

## 2026-09-07 — Demo shift eligibility gate

- Branch: `fix/demo-shift-eligibility`
- The staging bootstrap now creates one idempotent, organization-scoped demo
  requirement set named `Demo: membresía activa`.
- It intentionally has no mandatory credential requirements, so active demo
  worker memberships can pass the existing eligibility engine during real shift
  assignment and check-in.
- It never creates or changes a global requirement set or another organization.
- Backend TypeScript build passes; 10 tests pass.
- Exact next step: publish this isolated PR, merge only with user approval,
  monitor Railway bootstrap, then deploy the paired frontend shifts PR.

## 2026-09-07 — Assignment-to-messaging follow-up

- Branch: `fix/worker-actions-messaging`
- New worker assignments now add the linked worker user to existing
  family_agency conversations for the exact direct or room-based recipient
  context, idempotently and inside the assignment transaction.
- Migration 041 backfills workers assigned after migration 039, including the
  current live-test assignment.
- Backend TypeScript build passes; 11 tests pass.
- Exact next step: publish the isolated PR and merge only with user approval,
  then deploy the paired V23 care-actions PR.

## 19-dic-2026 · Auditoría Duet, frente 1 (B-010, A-010, A-008), apilado sobre B-007 (#371)

- Rama `claude/duet-frente1-asistencia-hojas`, migración 225 con su reversión en `ops/`.
- **B-010:** una precisión de ubicación inverosímil (< 3 m) o ausente deja la llegada «Llegué» NEAR y el ponche del hogar
  para revisión. El método «PIN» ya se rechaza desde B-007.
- **A-010:** tarifa propia y revisión de la propia hoja → 403. La base lo impone con disparadores.
- **A-008:** periodos de pago sin solaparse (disparador con bloqueo por agencia). Las hojas tardías entran una vez
  como ajuste en el siguiente cierre. La vista previa marca lo guardado y la diferencia.
- **Pruebas:**
  - `scripts/verifyDuetFrente1.ts`: 21/21 en ambos modos.
  - `verifyDuetB007`: 30/30 en ambos modos.
  - Finanzas, independiente, horas del hogar, autoridad y Gate 6 en verde.
  - vitest en verde salvo `edgeSecurityHttp` (timeout por carga del laboratorio, falla igual en la base #371).
  - Reversión comprobada en una base desechable.
- **Recomendaciones de la ficha no implementadas:** rotación del PIN por persona o más frecuente (B-010); inmutabilidad
  de `pay_periods` salvo función auditada (A-008).
- **Siguiente paso:** revisión de GPT y DUET. Sin merge ni despliegue.
## 19-dic-2026 · DUET-B-013 (documentos de residentes y establecimientos)

Rama `claude/duet-b013-documentos`, PR en borrador (frontend: ETNARAMVP, rama del mismo nombre).

- **Tipos.** Lista cerrada: PDF, JPEG y PNG. El tipo se comprueba por los bytes iniciales y debe coincidir con el declarado. Lo demás recibe 415 `UNSUPPORTED_DOCUMENT_TYPE`.
- **Metadatos.** Viajan en la cabecera `X-Document-Metadata` (JSON en base64url, permitida en CORS). Durante la transición se sigue aceptando la query.
- **Claves de los objetos.** Las nuevas son `<prefijo>/<id>/file`, sin nombre original. Las antiguas se siguen leyendo desde `storage_key`.
- **Descargas.** Siempre `attachment`, con el nombre neutro `documento-<id8>.<ext>`. Si el tipo guardado está fuera de la lista, se sirve como octet-stream.
- **Pruebas.** `tests/duetB013Documents.test.ts` (13 pruebas). Hoy la suite completa da 1153/1154. El fallo es `edgeSecurityHttp` H18 por tiempo de espera local, y también falla sobre `main` limpio.
- **Pendiente.** Quitar la lectura de la query cuando el frontend con la cabecera esté publicado.
