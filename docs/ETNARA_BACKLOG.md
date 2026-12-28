# ETNARA Backlog

## In Progress

### DUET-N-001 — Una conexión de PostgreSQL cortada en uso ya no tumba el backend
- Rama claude/duet-n001-cliente-pg-cortado, sin migración, PR en borrador. NO autorizado: merge, despliegue.
- Debe entrar antes, o a la vez, que cualquier límite de tiempo de sesión en la base (DUET-B-016). B-016 no se corrige aquí.
### DUET-B001-B002-223 — Rol vigente exigido en la base de datos (auditoría Duet: B-001, B-002)

- Estado: PR borrador apilado sobre #346. Migración 223 con verificador y reversión. Falta la revisión de GPT y DUET. Sin merge ni despliegue.
- Cierre (05-PLAN §3): que `verifyDuetB001B002.ts` y las pruebas B-T1, B-T2, B-T4 y B-T5 del auditor B den 0 filas sobre el commit desplegado, y que lo reproduzca el auditor A.

### WEB-DEMO — Formulario público de demostración de etnaracare.com
- Rama claude/web-demo-requests, migración 228, PR en borrador. Apagado por defecto (`PUBLIC_DEMO_REQUESTS`).
- Pendiente: revisión, texto de privacidad (abogada), autorización de Rafa para fusionar, aplicar 228, encender la
  variable en Railway y conectar el sitio (`FORM_ENDPOINT`).
### MFA-3BP — Llaves de acceso (passkeys) como segundo factor, aprobación independiente, cuentas demo (3B-P)
- Estado: PR en borrador (rama `claude/3bp-passkeys`), migración 217. Sin merge, despliegue ni activación.
- Hecho: llaves WebAuthn, primera llave privilegiada con aprobación independiente, ceremonia de arranque, exención
  demo con aislamiento (A12 y controles 1–6), límites persistentes, TOTP apagado por defecto.
- Siguiente: revisión de GPT y DUET; decidir la desviación SR01; designar aprobadores; 3B-5 (piloto) con autorización.

### NETWORK-218 — Compatibilidad del disparador de auditoría de la 213 con PostgreSQL 16 y 17 (16-dic)
- Migración 218 aditiva en #359 (reserva #361). Pendiente: aprobación de Rafa y respuesta de la Auditoría Maestra en #358.

### NETWORK-N5E — Integración, validación y apertura privada (L1–L7 en curso, 16-dic)
- PR de integración #359 (backend) y #355 (frontend) en borrador contra main: NO fusionar (fusionar = desplegar).
- Pendiente de autorización: I1 (entorno aislado), I2 (copia de esquema), I3 (dispositivos), I4 (NETWORK_JOB, respaldos, despliegue).
- Decisiones abiertas: orden Network/Passkeys o guardas de reversión solo de Network (#358); lista de cuidadoras del piloto
  (opciones A/B/C en N5E_INTEGRACION.md §7); retirar PostgreSQL 16 de la CI cuando se autorice.
- Observación previa (no de Network): una membresía sin rol o una familia sin relación activa vuelve a /login sin mensaje.

### WALLET-CI-CIERRE — Estabilidad de los verificadores de Wallet 191, 192 y 193 (solo pruebas)
- Rama claude/wallet-191-192-cierre-pruebas, PR #362 en borrador. Autorizado por Rafa el 17-dic-2026. Sin cambios en la lógica de Wallet, migraciones, permisos ni seguridad.
- Cierre: en pg-pool 3.x, `pool.end()` resuelve antes de que cada conexión cierre. El `DROP DATABASE … WITH (FORCE)` inmediato terminaba esos backends (57P01), y `rtPool`, sin manejador de `error`, tumbaba el proceso. scripts/lib/closeTestResources.ts espera el cierre real de cada recurso.
- Limpieza ante fallos: cada recurso (conexiones, servidor, moto, base ficticia) se registra al crearse y se cierra también cuando una prueba lanza, ante errores no capturados y con SIGINT/SIGTERM. Un cierre fallido hace fallar el verificador. Solo SIGKILL, que no se puede atender, la evita.
- Puertos: antes de arrancar moto se comprueba que el puerto está libre. Solo se da por listo cuando el propio moto anuncia que escucha en ese puerto y responde.
- Cobertura: X4 y X5 ya no detienen al cliente, sino la lectura de S3. El caso de cliente detenido lo ejerce X10 (lector lento) dentro de la medición de memoria de X8.
- 192, X4 y X5: ya no hay esperas fijas. Un proxy de prueba delante de moto retiene la lectura de S3 tras su primer fragmento. Con la transmisión activa (comprobado en el limitador real), se prueba el cupo y la revocación.

### MFA-3B1 — R-07, IC-1, IC-3 y caducidades alineadas (paso 3B-1 de la integración controlada)
- PR en borrador (rama claude/3b1-r07-ic1-ic3). Envío del código tras el COMMIT con idempotencia y tiempo límite; el
  código de recuperación se gasta al confirmar el cambio de app; inscripción voluntaria solo para MFA_PILOT_USER_IDS.
- Pendiente: revisión de GPT y DUET, y la D-11 de Rafa. Después: 3B-3 (pruebas reales de correo), 3B-5 (clave y lista
  piloto), 3B-2 (pantalla) y 3B-6.

### DUET-B004-MFA — Segundo factor para plataforma y administración de agencia (auditoría Duet)
- Rama claude/duet-b004-mfa-login, migración 199, PR en borrador. Frontend: ETNARAMVP rama claude/duet-b004-mfa-login.
- Hecho: TOTP + códigos de recuperación, bloqueo persistente por cuenta del código, login de tiempo constante (A-001), rehash (A-005).
- Incluye el PR #344 por merge. Procedimiento de desbloqueo y orden de despliegue en docs/security/mfa-b004-second-factor.md. SQL de soporte por casos que aborta si no toca las filas esperadas, y cierre de sesiones al cambiar la app (verificación A v3). Pendiente: nueva verificación del auditor A y aprobación de Rafa.
### CF-FASE0 — Remediación Cloudflare Fase 0 (backend): IP, límites, CORS, /health/db, cabecera secreta

- Hallazgos CF-H13, CF-H14, CF-H17, CF-H18, CF-H19, CF-H20 del registro maestro de seguridad. Rama claude/cf-fase0-borde-ip-limites. Todo desactivado por defecto (ORIGIN_VERIFY_MODE=off, HEALTH_DB_TOKEN sin definir).
- Pendiente de Rafa: confirmar el valor de ALLOWED_ORIGIN en Railway; aprobar merge y despliegue. H15 (endpoint único) va en ETNARAMVP.

### NETWORK-N5C — Liberación individual, pausa voluntaria y reanudación por la organización (215)
- Rama claude/n5c-network-liberacion-pausa (sobre N5B `b2e603b`), PR en borrador. NO autorizado: merge ni despliegue. Depende de N5B (214), N5A (212/213), #339 y del Issue #349.
- Orden de despliegue (cuando se autorice): después de 214; luego el frontend N5C (detecta `capabilities.orgPause`, `release`, `decisions` y, en Central, `orgDecisions`). El frontend N5C funciona igual con un backend sin 215.
- **Despliegue conjunto obligatorio:** backend N5C y frontend N5C van juntos (liberar exige `confirm: true`; un backend anterior rechaza ese cuerpo y este backend rechaza el del frontend anterior). Las capacidades de la organización se calculan según la 215 esté aplicada de verdad.
- Riesgo residual documentado: si Central reanuda una retención por reportes con una pausa voluntaria debajo sin descartar los reportes, estos siguen pendientes y, cuando la organización reanude, la oferta vuelve a quedar retenida por reportes. Recomendación operativa: descartar o confirmar los reportes en lugar de reanudar.
- Vuelta atrás: `ops/215…rollback.sql` se niega mientras haya ofertas en pausa voluntaria, visibles o debajo de una retención (reanudarlas o cerrarlas antes). Mismo requisito que N5B: tras una apertura real, suspender antes las operaciones afectadas.

### NETWORK-PRIV-HORAS / N5P — Privacidad de las horas exactas de reportes y avisos (216) · OBLIGATORIO antes de la apertura privada
- Implementado en la rama claude/n5p-network-privacidad-horas (sobre N5C `ae96112`), PR en borrador. NO autorizado: merge ni despliegue.
- Orden de despliegue: código N5P → migración 216 → frontend N5P (solo textos, en cualquier orden). No aplicar la 216 sin el código N5P (los avisos se diferirían sin entregarse).
- Riesgo residual (sin anonimato absoluto): con la retención inmediata, consultar el estado de la oferta repetidamente revela cuándo se alcanzó el umbral. Ver `docs/network/PRIVACIDAD_HORAS_REPORTES.md`.

### NETWORK-N5B — Avisos de identidad, paginación, motivos por categoría y cursor de auditoría (214)
- Rama claude/n5b-network-avisos-paginacion (sobre N5A, `4261bd4`), PR en borrador. NO autorizado: merge ni despliegue. Depende de N5A (212/213), de #339 y del Issue #349.
- Contenido: A5 (avisos de identidad por vencer a Central a 30 y 7 días y al vencer; recordatorio de 7 días a la organización; idempotentes; fecha de Puerto Rico), A6 (ofertas y reportes paginados con cursor), motivos por categoría con nota de hasta 200, nombres en motivos sin falsos positivos por palabras corrientes, auditoría con «hasta» fijo (asOf) y detección de filas tardías.
- Orden de despliegue (cuando se autorice): después de 213 y su código de fase 2; luego el frontend N5B (detecta `capabilities.reasonCodes`, `pagedLists`, `identityExpiring`, `auditAsOf`). El frontend N5B funciona igual con un backend de N5A o de N4.
- Vuelta atrás ordinaria: `ops/214…rollback.sql`, luego `ops/213…`, luego `ops/212…` (cada una se niega si la siguiente sigue aplicada). Conservan la evidencia, su protección, la fase 2 (al revertir solo 214) y los avisos ya enviados; reaplicar no repite avisos.
- **Después de cualquier apertura con usuarios reales, ninguna reversión se ejecuta con Central operando:** antes hay que suspender las operaciones administrativas afectadas (moderación de reportes, acciones sobre ofertas y cambios de límites) y la tarea periódica (`NETWORK_JOB`), y volver el código a la versión anterior. Si no, la interfaz llamaría a funciones que ya no existen.
- Reserva de migraciones: 214 = N5B (usada). **Propuesta para N5C: 215** (libre en las 349 ramas remotas a 15-dic). La 216 queda sin reservar.

### NETWORK-N5A — Auditoría administrativa de ETNARA Network (212 fase 1 y 213 fase 2)
- Rama claude/n5a-network-auditoria (sobre N1 #339), PR en borrador. NO autorizado: merge ni despliegue. Depende de #339 y del Issue #349.
- Orden de despliegue (cuando se autorice):
  1. N1 (198), con su respaldo;
  2. 212 con el código de fase 1;
  3. frontend N5A (detecta `capabilities.auditV2`);
  4. 213 con el código de fase 2, cuando no quede ningún frontend N4 en uso y SIEMPRE antes de cualquier apertura con usuarios reales.
- Vuelta atrás ordinaria: `ops/213…rollback.sql` y luego `ops/212…rollback.sql`. Conservan toda la evidencia y su protección; reaplicar la mantiene idéntica.

### PUSH-211 — Limpieza de Web Push bloqueada desde el 10-dic (23514)
- Rama claude/push-limpieza-motivo, migración 211, PR en borrador. NO autorizado: merge, despliegue.
- Pendiente tras desplegar: confirmar en registros «PUSH_CLEANUP {…}» y ausencia de «PUSH_CLEANUP failed».
### DUET-B008-210 — Revocación de accesos que se propaga (auditoría Duet: B-008/B-028, A-003, A-006)
- Status: **Rama claude/duet-b008-revocacion, PR en borrador (12-dic-2026).** NO autorizado: merge, despliegue. Pendiente: verificación por un auditor en su laboratorio y aprobación de Rafa.
- Pendientes fuera de esta rama: interfaz en ETNARAMVP para retirar administración de hogar y dar de baja a una persona; auditoría de cada lectura de ficha y versionado de alergias (R-B008-6/8); las sesiones solo se cierran si la persona no tiene otra organización activa.
### DUET-B007-200 — Ponches retrodatados no llegan a nómina (auditoría integral Duet)
- Status: **Rama claude/duet-b007-ponches-nomina, sin merge ni despliegue.** Corrige DUET-B-007, C9.05, DUET-A-013 y el matiz de B-009. v2 corrige O-1, O-2, O-3 y O-5 de la verificación del auditor A. Pendiente: re-verificación por A y autorización de Rafa.
- Pendientes residuales: margen configurable por agencia; ventana también en la base (disparador); motivo obligatorio para ponches sin conexión; doble aprobación; aviso de rectificación a la familia; historial de alertas; bloqueo total de autoaprobación (A-010); validación real del PIN (B-010); O-4 (visita sin conexión dentro de la gracia se factura con la aprobación normal); O-6 (sin ajuste posterior de hojas excluidas por turno no prestado); O-8 (código WORKER_NOT_ELIGIBLE duplicado); validar el CHECK NOT VALID tras revisar datos (O-9). v3: el listado de hojas ya usa el mismo tope de facturación que el cierre. Frontend: mensajes para APPROVED_EXCEEDS_RECORDED, EXTRA_MINUTES_NEED_ANOTHER_APPROVER, SUPERVISOR_OVERRIDE_OWN_VISIT_FORBIDDEN, CHECK_IN_OUTSIDE_WINDOW y shiftNotServed.

### PERFIL-PRO-FOTO — Fotografía de perfil opcional (mejora futura, NO priorizada)
- Status: **Documentada, no implementar** (Rafa, 8-dic-2026). Prioridad: terminar Perfil Profesional, Wallet y Turnos Disponibles.
- Alcance propuesto: una foto opcional en Perfil → Datos; cambiar/borrar; incluida en «Descargar mis datos»; privada (solo su dueña). Compartirla con organizaciones requeriría aprobación aparte y consentimiento, como la Wallet.
- Seguridad propuesta: recodificación en el servidor (sin EXIF/GPS ni contenido oculto), JPEG/PNG/HEIC ≤ 5 MB a 512×512, bucket privado existente, lectura solo por el backend con sesión (nunca URL pública), RLS, auditoría y borrado completo al borrar o cerrar la cuenta. Antivirus como pendiente antes de activar. Interruptor propio apagado.
- Costo: sin infraestructura nueva.

### PERFIL-PRO-194 — ETNARA Perfil Profesional · PR 4: registro y perfil profesional del cuidador (interfaz)

- Status: **Backend en producción (194, PR #317, 8-dic-2026), todo APAGADO; frontend #324 pendiente de autorización.** Plan y P1–P6 aprobados. Plan: https://claude.ai/artifact/2VcmRCVK1wrzYYiAtgHr2s
- Backend: migración 194 (CAREGIVER_PROFILE_EXISTING apagado, alta desde cuenta existente, teléfono privado, preferencias P3, exportación, purga). Frontend: `/cuidadores/*`, `/profesional/*`, tarjeta en «Mi perfil», cuentas sin organización → `/profesional`.
- Auditoría: docs/security/caregiver-profile-194-security-audit.md.
- BLOQUEANTES DE ACTIVACIÓN: textos legales aprobados y publicados; Turnstile (clave pública en GitHub `TURNSTILE_SITE_KEY`, secreta en Railway) con autorización; `CAREGIVER_SIGNUP_PURGE_JOB` con autorización; respaldo cifrado previo; pendientes de los PR 1–3b (antivirus, legales).
- NO autorizado: merge, despliegue, activación.

### PERFIL-PRO-193 — ETNARA Perfil Profesional · PR 3b: verificación documental por la organización y elegibilidad

- Status: **Desplegado en producción el 7-dic-2026** (PR #315, merge 056e35b, despliegue 4d49e0fd; 193 aplicada; readiness OK; auditoría posterior en docs/operations/backup-recovery-rollforward.md §8.8). Todo APAGADO. Respaldo previo `pg_dump/20261207T174906Z/` PASS. NO autorizado: activar ningún interruptor ni empezar el PR 4.
- Decisiones: D1-A (revocar no cancela la asignación ya hecha; avisa a la administración y bloquea asignaciones nuevas; excepciones: vencimiento, fraude confirmado, impedimento legal); D2 (solo personal autorizado con acceso vigente, y que haya abierto esa versión); D3 (doble interruptor: CAREGIVER_WALLET_VERIFICATION + opción CARTERA_VERIFICACION por organización); D4 (independientes excluidos); D5 (cualquier cambio de datos o documento exige verificar de nuevo).
- Interruptores: todos APAGADOS; ninguna organización con CARTERA_VERIFICACION. Con todo apagado la elegibilidad es idéntica (verificado).
- BLOQUEANTES DE ACTIVACIÓN (no de desarrollo): antivirus (sin contratar) y aprobaciones legales (incluida la conservación de verificaciones y el texto que distingue verificación documental de acreditación oficial).
- PENDIENTES OBLIGATORIOS ANTES DE ACTIVAR (riesgos residuales, docs/security/caregiver-wallet-sharing-privacy-and-links.md §4): (1) freno de emergencia distinto en agencias y hogares — decidir; (2) freno de hogares solo en la entrada; (3) avisos solo en la app — decidir canal; (4) aprobación legal del aviso, de la conservación y de los motivos de rechazo; (5) antivirus; (6) prueba de carga con el interruptor encendido en entorno aislado; (7) aceptación en ETNARAMVP; (8) respaldo verificado justo antes y autorización por interruptor.
- 7-dic 12:01: revisión de Rafa atendida (consultas con todo apagado = 0; suplentes de hogares con base guardada y freno de ponches para fraude/impedimento/vencimiento; avisos con tipo propio, sin duplicados y con detalle; guardia de la 191 por archivo y función).

### PERFIL-PRO-192 — ETNARA Perfil Profesional · PR 3a: consentimiento, acceso de la organización y revocación

- Status: **Desplegado en producción el 7-dic-2026** (PR #313, merge f7a5fe2, despliegue 2ff3d368; 192 aplicada; readiness OK; auditoría posterior GO). Todo APAGADO. Respaldo cifrado previo al merge `pg_dump/20261207T112909Z/` PASS. Incluye los ajustes de Rafa del 6-dic 22:34 y la opción B del 7-dic 05:15: organización suspendida o archivada sin acceso; fin de la relación laboral revoca; nombre profesional en el registro de accesos (migración 192 + verifyCaregiverWalletSharing192 60/60 + rollback 192 4/4 + tests/walletSharing192.test.ts). Todo APAGADO; texto WALLET_SHARING sin aprobación legal (la base rechaza conceder). Not authorized: turning on CAREGIVER_WALLET/CAREGIVER_WALLET_JOB, approving WALLET_SHARING, enabling LEY_300/BACKGROUND_CHECK, starting PR 3b.
- Diseño: ver docs/AGENT_STATE.md (6-dic-2026, 192). Acceso de la organización = interruptor + persona autorizada (admin o supervisión) con rol activo + relación laboral activa + concesión activa + tipo habilitado, comprobado en la base en cada llamada.
- 7-dic-2026: opción B implementada. Las organizaciones descargan a través del backend en streaming, sin URL firmada; repite las comprobaciones durante el envío, verifica sha256, sin caché, cupos 2/8 y tope de 60/h por persona. Costo estimado de salida de Railway ≈ $0,08/mes en piloto y ≈ $2,25/mes con 50 organizaciones (docs/security/caregiver-wallet-sharing-privacy-and-links.md §2).
- BLOQUEANTES DE ACTIVACIÓN (obligatorios): antivirus o protección dedicada contra archivos maliciosos (sin contratar) y todas las aprobaciones legales de abajo.
- Pendientes legales antes de encender: (0) visibilidad del nombre profesional del personal para la cuidadora: se mantiene por decisión de Rafa del 7-dic, sujeta a aprobación (evaluación en el documento de seguridad, §1); (1) texto de consentimiento WALLET_SHARING aprobado (versión, quién y cuándo); (2) si se mantiene el alcance METADATA para vinculaciones nuevas; (3) Ley 300 y antecedentes: si se pueden guardar y compartir y con qué retención; (4) conservación de la evidencia (concesiones y registro de accesos) y de las verificaciones de la organización (3b); (5) resuelto con la opción B: ya no hay URL emitida a organizaciones.
- PR 3b: en curso como PERFIL-PRO-193.

### PERFIL-PRO-191 — ETNARA Perfil Profesional · PR 2: cartera de credenciales del cuidador

- Status: **Desplegado en producción el 6-dic-2026** (PR #312, main be1dfc0, despliegue 1ccabc11; 191 aplicada; readiness OK). CAREGIVER_WALLET y CAREGIVER_WALLET_JOB APAGADOS. Not authorized: turning on the wallet or its job, enabling LEY_300/BACKGROUND_CHECK in the wallet.
- Diseño: tablas propias del cuidador, aisladas por construcción del sistema de credenciales de las agencias (ninguna política/función existente las lee). Ver docs/AGENT_STATE.md (6-dic-2026).
- Before turning on CAREGIVER_WALLET: PR 3a (192) desplegado y WALLET_SHARING aprobado; aprobación legal para guardar Ley 300/antecedentes y su retención (si no, siguen apagados en el catálogo); CAREGIVER_WALLET_JOB=on en el backend; Resend con cupo para los avisos; respaldo verificado antes de encender; decisión sobre la protección contra archivos maliciosos (docs/security/caregiver-wallet-file-protection.md: heurística implementada, antivirus dedicado PENDIENTE y sin contratar).

### PERFIL-PRO-190 — ETNARA Perfil Profesional · PR 1: identidad y autorregistro gratuito del cuidador

- Status: **Desplegado en producción el 6-dic-2026** (PR #310, merge f680b41, despliegue 9e402134; migración 190 aplicada; readiness OK; CI de main success). Interruptores CAREGIVER_PROFILE_SIGNUP y SHIFT_BOARD APAGADOS; versiones legales sembradas SIN aprobación. Evidencia: docs/operations/backup-recovery-rollforward.md §8. Not authorized: Railway variables (TURNSTILE_SECRET_KEY, CAREGIVER_SIGNUP_HMAC_SECRET), turning on any switch, approving legal versions, starting PR 2.
- Plan aprobado (5-dic-2026): 3 migraciones y 5 PR. PR 2 cartera digital de credenciales; PR 3 consentimiento, revocación y control de acceso (incluye la decisión legal pendiente sobre metadatos de credenciales, NO implementada en el PR 1); PR 4 interfaz de registro y perfil; PR 5 interfaz de cartera y permisos. No empezar ninguno sin aprobación de Rafa. Hogares y pilotos de agencias tienen prioridad.
- Pendientes de seguridad antes de encender CAREGIVER_PROFILE_SIGNUP (todos obligatorios; ninguno hecho):
  1. Purga de caregiver_signup_requests vencidas (hallazgo medio de la auditoría del PR 1): trabajo periódico o función que borre solicitudes vencidas/consumidas pasadas 24 h, con prueba; hoy la tabla solo crece.
  2. Revisión legal y aprobación registrada en caregiver_legal_document_versions (términos, privacidad, consentimiento comercial); consulta de la Ley 417 antes del tablón.
  3. TURNSTILE_SECRET_KEY y CAREGIVER_SIGNUP_HMAC_SECRET en Railway, con autorización; sin ellos /caregiver-signup/request responde 503.
  4. Resend: dominio verificado y cupo suficiente para el volumen esperado; probar los correos de verificación y «ya tienes cuenta».
  5. Una sola instancia del backend mientras el limitador de intentos viva en memoria (o mover el limitador a la base antes de escalar).
  6. Interfaz de registro y verificación (PR 4, ruta /cuidadores/registro/verificar) desplegada y probada de punta a punta.
  7. Cierre de cuenta y borrado de datos del cuidador disponibles (PR 2) antes de aceptar registros públicos.
  8. Alertas operativas: volumen de solicitudes, respuestas THROTTLED y fallos de Turnstile/Resend visibles en logs.
  9. Respaldo verificado inmediatamente antes de encender el interruptor (procedimiento de docs/operations/backup-recovery-rollforward.md §8.2).

### CARE-TYPES-148 — Tipos de registro de cuidado por defecto para agencias nuevas (A1, bloqueante del piloto)

- Status: PR de backend (migración 148 + verifyDefaultCareEventTypes 26/26 en ambos modos + rollback 19/19). Sin cambios en el portal. Not authorized: merge, deploy, applying 148 in production.
- Next: D1 (consulta de solo lectura en producción) y D2 (fusionar) según ops/148_default_care_event_types_despliegue.md.


### BILL-F2.3 — Facturación Premium F2.3 (issue, numbering, PDF, private storage, void, audit)

- Status: backend PR (migration 127 + verifyBillingF23 18/18); portal PR next. Depends on F2.2 (#218). Not authorized: merge, deploy, creating the production billing bucket. Real issuing stays blocked until the agency validates its tax configuration.

- Informe de Turno: F1 desplegado (126). F2 en PR (128): revisión de la cuidadora. F2 (revisión de la cuidadora, 24 h), F3 (familia y PDF en el servidor) y F4 (avisos y correcciones) documentados en docs/SHIFT_REPORTS.md. F5 pospuesta.

### BILL-F2.2 — Facturación Premium F2.2 (drafts, reservations, overnight segments, tax treatment)

- Status: backend PR (migration 124 + verifyBillingF22 18/18); portal PR next. Depends on F2.1 (deployed). Not authorized: merge, deploy, issuing (F2.3).

- Informe de Turno: F1 en PR (126), borrador. F2 (revisión de la cuidadora, 24 h), F3 (familia y PDF en el servidor) y F4 (avisos y correcciones) documentados en docs/SHIFT_REPORTS.md. F5 pospuesta.

### DOC-ACCESS-FIX — Resident and establishment documents return 500 (grants, GUC, EXISTS)

- Status: draft backend PR (migration 125 + verifyDocumentAccess 23/23, orphan audit read-only). Not authorized: merge, deploy, running the orphan audit against production, deleting any stored file.
- Next: after deploy, run scripts/auditDocumentOrphans.ts (read only, AUDIT_READ_ONLY_CONFIRM=yes) and decide on orphans separately.
- Follow-ups: establishment admins without a manager role cannot see care_recipients (so no resident documents); document routes map a foreign-organization request to 500 instead of 403.

### BILL-F2.1 — Facturación Premium F2.1 (FACTURACION switch, billing permissions, security)

- Status: deployed 25-oct (backend b6d02c1, portal 1b5cbdd). FACTURACION off for every agency until Rafa turns it on for Casa Demo.

### LOC-PASTE — «Pegar ubicación» (family PIN proposal, safe short-link expansion)

- Status: PR #216 (migration 122 + verifyLocationPaste 33/33) and ETNARAMVP #235 ready; final checks done. Not authorized: merge, deploy.

### FIN-F1.1 — Finanzas F1.1 (cancel scheduled rates, deactivate holidays, negative margin)

- Status: PR open (migration 121 + verifyFinanceF11 22/22). Not authorized: merge, deploy, FINANZAS changes, F2.

### FIN-F1 — Finanzas F1 services and differentiated rates

- Status: backend ready for review (migration 119 + verifyFinanceServicesRates 28/28); frontend in progress.
- Next: F1 gate. Not authorized: merge, deploy, FINANZAS on, F2.

### FIN-F0 — Finanzas F0 safe financial foundation (backend)

- Status: ready for review (gate). Migration 118 + verifyFinanceFoundation (22/22).
- Next: FIN-F1 services catalog and differentiated rates (client vs caregiver, per-client rates with
  effective dates, optional per-caregiver pay exceptions, day unit: partial days left to the admin,
  private-person payers). Pilot protection: no change to check-out, SmartMatch or En Camino; FINANZAS off.

### ETN-042 — Phase 12.4 offline mode (backend)

- Status: ready for review (gate). Migration 087 + verifyOfflineCheckInOut.
- Next: Face ID / fingerprint unlock (WebAuthn). Decision pending: encrypted
  cache of today's shifts so the app opens with no signal after being closed.

### ETN-041 — Phase 12.4a close open tenant_isolation policies

- Status: ready for review (gate). Migration 086 + verifyTenantPolicyClosure.
- Next: Phase 12.4 offline mode (7-day caregiver session, encrypted queue,
  offline check-in/out marked "registrada sin conexión").

### ETN-040 — Phase 12.2 agency team invitations and administrator authority
- agency administrators invite administrators and supervisors
- only ORGANIZATION_ADMIN invites; supervisors cannot see money
- close direct role/membership writes by non-administrators (RLS)

Status: Backend gate on `gate/12.2-team-invitations-admin-authority`; frontend pending.

### ETN-039 — Phase 12.1 recipient address and directions
- store the visit address in `care_recipient_locations` with its own RLS
- managers read and write; assigned workers read only during a live assignment
- family and platform administrators have no access; no delete
- strict payload validation and paired coordinates
- HTTP + RLS verification in CI

Status: Backend implemented on `gate/12.1-recipient-address`; awaiting gate
PASS. Frontend pending. Publish after Railway returns and 084 is applied.
### BPH12-001 — Phase 12.0 offline-safe care events
- idempotent care event creation with device `clientEventId`
- device `occurredAt` bounded by the active visit
- migration 081 fixes the shift-assignment RLS recursion introduced by 076

Status: Gate implemented and verified locally; awaiting PASS.

### BUG — assignment acceptance messaging sync
- `syncAssignedWorkerConversationAccess` fails with "could not determine data
  type of parameter $4"; acceptance succeeds, conversation access may not.

Status: Found during Phase 12.0; not started.
### BUG — assignment acceptance messaging sync
- caregivers were never added to the recipient conversation on acceptance
- fixed by resolving the thread with app_find_family_thread_id() and casting parameters

Status: Fixed on `fix/assignment-messaging-sync`; verified 7/7 against PostgreSQL 16.

### ETN-038 — Phase 10.0 multi-agency establishments
- reuse organizations as the legal tenant and locations as establishments
- require one explicit active organization for every operation
- manager-only establishment create/update/archive/reactivate
- preserve history with audit records and no physical delete route
- harden location RLS with explicit read and manager-write policies
- do not encode unvalidated regulatory requirements

Status: Implemented locally on `phase-10/10.0-multi-agency-compliance`;
validation and coordinated publication are pending.

### ETN-037 — Phase 9.4 B2B Agent Center stability close

- preserve the four existing manager-authorized agent contracts
- document the frontend-only coordination boundary and independent audits
- add dedicated Phase 7.9 regression coverage for pay-period integrity
- introduce no new agent mutation, Family route or regulatory rule

Status: Complete — published and merged in PR #57; TypeScript, build,
all 106 tests and diff safety pass. PostgreSQL 16 validation remains in CI.

---

### ETN-036 — Phase 9.3 assisted Care Quality Agent

- inspect completed shifts for verification and required-documentation gaps
- prioritize open observations and incidents without documented follow-up
- recommend existing human workflows without modifying care records
- audit each manager-requested run with organization isolation
- prohibit clinical conclusions, Family exposure and autonomous record changes

Status: Complete — published and merged in backend PR #56; CI, PostgreSQL 16
validation and Railway protected-route checks passed.

---

### ETN-035 — Phase 9.2 assisted Coverage Agent

- analyze real uncovered shifts, latest campaigns and current eligible options
- rank no more than five priorities by urgency and response state
- recommend the existing offer or assignment workflow without mutating it
- audit each manager-requested run with organization isolation
- keep Family, autonomous assignment and external model providers outside the contract

Status: Complete — published and merged in backend PR #55; CI, PostgreSQL 16
validation and Railway protected-route checks passed.

---

### ETN-034 — Phase 9.1 assisted Compliance Agent

- analyze active caregivers from fresh eligibility and credential expirations
- prioritize rejected, revoked, expired, missing and pending requirements
- recommend existing human workflows without modifying compliance state
- audit each manager-requested run with organization isolation
- keep Family and external model providers outside the contract

Status: Complete — published and merged in backend PR #54; CI, PostgreSQL 16
validation and Railway protected-route checks passed.

---

### ETN-033 — Phase 9.0 assisted Operations Agent

- generate an explainable manager-requested briefing from current alerts
- rank no more than five real priorities with existing-workflow destinations
- audit every run without storing invented narrative or clinical conclusions
- require human confirmation and prohibit autonomous operational decisions
- keep Family and external model providers outside the contract

Status: Complete — published and merged in backend PR #53; CI, PostgreSQL 16
validation and Railway protected-route checks passed.

---

### ETN-032 — Phase 8.0 agency operations and automation

- derive five manager-only alert categories from real records
- provide a daily priority summary and direct action destinations
- escalate active alerts idempotently to Supervisors with audit history
- preserve human decisions and prevent Family access

Status: Complete — published and merged in backend PR #52; CI, PostgreSQL 16
validation and Railway protected-route checks passed.

---

### ETN-031 — Phase 7.7 planning runtime hotfix

- cast forecast horizon parameters before PostgreSQL date arithmetic
- preserve manager-only, organization-scoped and read-only behavior
- validate the deployed forecast endpoint after Railway finishes

Status: Complete — published and merged in backend PR #48; CI passed and
Railway health plus protected-route checks succeeded.

---

### ETN-030 — Phase 7.7 predictive workforce planning

- forecast workforce capacity for the next 7, 14 or 30 days
- compare real shift demand by role with eligible declared availability
- explain coverage gaps, uncovered shifts, uncertainty and credential expiry
- remain read-only and preserve human assignment authority
- keep the contract manager-only and organization-scoped

Status: Implemented locally on `phase-7/7.7-predictive-workforce`; TypeScript
build and 79/79 tests pass. PostgreSQL 16 migration validation remains before
publication.

---

### ETN-026 — Demo caregiver eligibility correction

- provision valid fictitious credentials only inside `Cuidado en Casa Demo`
- include every active demo caregiver so staged waves can be exercised
- keep production eligibility, platform verification and RLS authoritative
- preserve credential history and idempotent staging bootstrap behavior

Status: Implemented locally; backend TypeScript build and all 67 tests pass.
Publication requires explicit authorization.

---

### ETN-025 — Phase 7.5 staged coverage escalation

- keep a ranked, auditable queue for every open coverage campaign
- activate only one wave of three caregivers with a bounded response window
- advance automatically after timeout or immediately after an all-declined wave
- stop escalation on interest while preserving mandatory human assignment
- hide queued offers from caregivers and preserve pre-assignment privacy
- withdraw pending and queued offers when a shift is assigned or cancelled

Status: Complete — published and merged in backend PR #37; CI, PostgreSQL 16
migration validation and Railway deployment passed.

---

### ETN-023 — Availability save hotfix

- permit `PUT` in the production portal's exact-origin CORS policy
- grant availability-table operations to the least-privilege runtime role
- preserve row-level tenant isolation and authenticated self-only writes

Status: Implemented locally; backend build and 57/57 tests pass. Publication
authorized.

---

### ETN-022 — Phase 7.3 worker-declared availability

- let each linked caregiver maintain weekly work windows and time-off blocks
- protect availability with organization-scoped manager-or-self RLS
- incorporate declared availability into explainable coverage recommendations
- keep unconfigured availability non-blocking during rollout
- preserve eligibility gates and explicit human assignment confirmation

Status: Published and merged in backend PR #31. Pull-request and post-merge CI
passed; Railway health and protected-route checks succeeded.

---

### ETN-021 — Phase 7.2 assisted coverage intelligence

- rank active caregivers for a real resident and shift window
- require current work eligibility and exclude schedule conflicts
- explain continuity and upcoming seven-day workload without inventing data
- keep the recommendation read-only and require human assignment confirmation

Status: Published and merged in backend PR #30. Pull-request and post-merge CI
passed; Railway health and protected-route checks succeeded.

---

### ETN-020 — Phase 7.1 individual care plans

- create versioned, resident-scoped care plans with support level, goals,
  instructions, precautions and structured tasks
- restrict plan management to organization managers
- allow read access only to managers and workers assigned to the resident
- preserve every previous version and prohibit deletion
- keep Family off the raw operational care-plan contract

Status: Published and merged in backend PR #29; CI and Railway health checks
passed before the paired frontend deployment.

---

### ETN-019 — Phase 6 end-to-end operational synchronization

- notify authorized Admin and Family when an accepted caregiver starts or
  completes a shift
- preserve accepted-assignment and current work-eligibility gates
- keep notifications recipient-scoped, idempotent and Family-safe
- validate the same shift across Admin, Caregiver and Family

Status: Implemented locally; backend build and 47/47 tests pass. Coordinated
publication requires explicit authorization.

---

### ETN-017 — Safari-safe private credential upload

- proxy the authenticated document body through the backend when the private
  Railway bucket does not authorize cross-origin browser PUTs
- validate manager authority, tenant ownership, MIME type and exact byte size
- preserve the existing private bucket, completion verification and versioning

Status: Implemented locally; build and 42/42 tests pass. Publication authorized.

Live follow-up: browser and API deployments are current, but the server-to-
bucket operation still fails. Bounded provider diagnostics are being deployed;
the next correction must follow the actual Railway error code.

---

### ETN-015 — Phase 5.4 actionable assignment notifications

- resolve user-owned assignment notifications to their shift
- preserve assignment ids as the audited related entity
- restrict cancellation to future, unstarted shifts
- preserve cancelled shift and assignment history

Status: Implemented and validated locally; PR publication pending.

---

### ETN-014 — Diagnose live assignment-response failure

- preserve the generic `INTERNAL_ERROR` client response
- log only bounded technical metadata for `respondToMyAssignment`
- reproduce against Railway and correct the proven database/query fault

Status: Diagnostic logging implemented; TypeScript build and all 23 tests pass.

---

### ETN-013 — Diagnose live caregiver shift read failure

- preserve the generic `INTERNAL_ERROR` client response
- log only bounded technical metadata for `listMyShifts`
- reproduce against Railway and correct the proven database/query fault

Status: Diagnostic logging implemented; TypeScript build and all 22 tests pass.

---

### ETN-012 — Railway migration startup gate

- apply pending migrations before serving requests
- preserve the existing idempotent migration ledger and demo seed
- block deployment when the production database cannot be upgraded safely
- verify the live caregiver shift and assignment-response contracts

Status: Hotfix implemented locally; validation and PR publication in progress.

---

### ETN-011 — Caregiver assignment response

- pending → accepted/rejected transition
- assigned-worker-only response authority
- check-in gate and duplicate-response protection
- caregiver/admin notifications
- rejected assignment audit preservation

Status: Implemented and validated locally on `phase-5/assignment-responses`;
PR publication in progress.

---

### ETN-010 — Family-safe caregiver credentials

- add caregiver self-credential summary
- add assigned caregiver name and verified credential summary to family shifts
- seed idempotent demo credentials for María
- preserve document and internal review privacy

Status: Implemented and validated locally on
`feature/shift-incidents-credentials`; PR publication pending.

---

### ETN-003 — Commit and push backend
- draft PR #3 published
- PostgreSQL validation found and corrected migration 017 database-name coupling
- additive migration 040 ensures existing databases receive the correct grant
- all migrations and a second idempotent bootstrap passed on PostgreSQL 16
- merge and Railway deployment intentionally pending

---

## Next

### ETN-029 — Phase 7.6.2 compliance self-service
- manager-only credential requirements by caregiver role
- exact eligibility causes continue to come from the authoritative engine
- append-only audit history for policy and membership-status changes
- RLS-enforced Admin/Supervisor write authority
- local build and 75/75 tests pass

Status: Complete — published and merged in PR #44; all CI and PostgreSQL\nmigration checks passed, and Railway serves the protected route.

### ETN-028 — Caregiver self-identity correction
- resolve the real worker profile from authenticated user + active organization
- preserve tenant RLS and return no other caregiver identity
- local build and 72/72 tests pass

Status: Complete — published and merged in PR #42; CI and Railway deployment
passed.

### ETN-027 — Phase 7.6.1 platform credential verification
- independent platform-admin authority
- current-file verification queue and private document access
- auditable verify/reject decisions with required rejection notes
- automatic eligibility recalculation without a manual apt override
- local build and 71/71 tests pass

Status: Complete — published and merged in PR #40; PostgreSQL 16 migration
validation and Railway deployment passed.

### ETN-024 — Phase 7.4 collaborative open-shift offers
- secure, tenant-scoped offer campaigns for uncovered shifts
- first controlled wave targets the top three eligible recommendations
- caregiver interest never creates an automatic assignment
- final assignment closes the campaign and withdraws pending offers
- local build and 61/61 tests pass

Status: Complete — published and merged in PR #34; CI, PostgreSQL 16 migration
validation and Railway deployment passed.

### ETN-004 — Connect Administration to real backend data
Repository: ETNARAMVP

- rewrite AgencyResidentProfilePage.tsx
- remove mock data where real backend endpoints exist
- preserve current UI

### ETN-005 — Messaging across Worker / Family / Admin
- verify authorized participants
- verify backfill
- verify no duplicate threads/participants
- verify admin visibility

### ETN-006 — Real-data shifts and check-in/out
- caregiver writes
- admin sees operational data
- family sees family-safe summary

### ETN-007 — Notifications
- messages
- care events
- incidents
- correct recipients by role

### ETN-008 — Family-safe observations and incidents
- curated endpoints
- correct RLS
- no raw data leakage

### ETN-009 — End-to-end role validation
Test with:
- maria@demo.etnara.care
- familia@demo.etnara.care
- admin@demo.etnara.care

Validate the same care recipient across all roles.

---

## Completed

### SETUP-001 — Create AGENTS.md
Status: Complete

### SETUP-002 — Create AGENT_STATE.md
Status: Complete

### ETN-001 — Recover previous backend work
Status: Complete

### ETN-002 — Backend review and security validation
Status: Complete — TypeScript, build, 9 tests, authorization review, leak regression, and dependency audit passed.

---

## Rules

- Work on one backlog item at a time.
- Do not silently expand scope.
- Update AGENT_STATE after each task.
- Mark items complete only after validation.
- If a session ends early, preserve the exact next step.
