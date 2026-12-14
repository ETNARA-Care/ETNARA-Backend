# ETNARA Backlog

## In Progress

### ESTAB-193-K3 — [HECHO: #338 en producción, 9-dic] Wallet 193: 500 intermitente en la carrera asignación ↔ revocación (estabilizar, sin debilitar la prueba)
- Visto en la CI del PR #332 (8-dic, commit 3ce5994): `verifyCaregiverWalletVerification193` H1 «Ningún 500» falló una vez con `POST /organizations/:id/shifts/:id/assignments 500`. K3 (integridad) pasó. Pasó al reintentar la CI, 3 veces en local y en 120 carreras en local. No lo causa la 197 (no toca asignaciones ni la cartera).
- Causa: la asignación evalúa la elegibilidad (verificación vigente), inserta y luego llama a `app_wallet_record_assignment_basis`, que vuelve a comprobar la vigencia. Si la cuidadora revoca el acceso justo entre ambos pasos, la función lanza `WALLET_BASIS_INVALID` (correcto) y la transacción se deshace, pero `assignments.routes.ts` (handleError) no reconoce ese código: responde 500 y no lo registra.
- Riesgo en producción: bajo. No hay pérdida ni incoherencia de datos (la asignación no se crea y nunca queda apoyada en una verificación revocada). El efecto es un 500 genérico para la administración en una coincidencia de milisegundos, sin registro para diagnosticar. Solo con la verificación de la cartera encendida (hoy apagada).
- Arreglo propuesto (PR aparte, sin migración, requiere aprobación): mapear `WALLET_BASIS_INVALID` → 409 `WALLET_VERIFICATION_CHANGED` («La verificación cambió; vuelve a evaluar») y registrar con código fijo cualquier 500 no clasificado de esas rutas. La prueba H1 se mantiene igual; se añade una comprobación determinista de que esa carrera responde 409.

### NETWORK-OFERTAS — ETNARA Network · Ofertas de trabajo (SHIFT_BOARD)
- Status: **Plan y maquetas presentados (8-dic-2026); implementación NO autorizada.** Plan: https://claude.ai/artifact/TUq8xeJKatXRTMjQNSWmso
- 4 PR: N1 backend (migración 197: ofertas, solicitudes, límites configurables, identidad verificada de la organización, elección con bloqueo, avisos), N2 cuidadora, N3 portal administrativo, N4 ETNARA Central. Unas 11 jornadas (con N0: productos por organización). Sin infraestructura nueva.
- Ajustes del 8-dic (17:25) incorporados al plan: verificación de organizaciones con evidencias y revocación, Wallet intacta (referencias con lectura acotada y consentimiento propio), selección ≠ contratación confirmada, dirección tras la incorporación, reportes, aviso de remuneración. 9 jornadas.
- Fase 1 consolidada (8-dic, 18:14). **N0 (197) DESPLEGADO** (PR #332, merge a6ff081, despliegue 0b2716b8, 9-dic 02:15 UTC). Todas las organizaciones con Care y sin Network; interruptores apagados. **N1 (198) en PR borrador #339** (commit final ab9ebdf tras cinco revisiones R3; quinta APROBADO; CI en verde; riesgos residuales en NETWORK-N1-RIESGOS). Siguiente: revisión de Rafa; N2 no comienza sin aprobación. N1 usará la 198 y no comienza sin aprobación.
- Decisión 8-dic (17:44): Network con o sin Care (care_enabled/network_enabled por organización, puerta de productos cerrada por defecto, modo solo Network). Nuevo N0 antes de N1; 5 PR; ~11 jornadas. Impacto presentado; pendiente de aprobación.
- Fase 2 (solo documentada): ETNARA Plus, suscripciones integradas, pagos o nómina externos, prevención de impagos, evaluación legal y financiera. No implementar.
- Bloqueantes de activación: consulta legal (Ley 417-1947), consentimiento para solicitudes, y textos de ETNARA Network publicados; registro de cuidadoras encendido; respaldo cifrado previo; pruebas de seguridad; al menos una organización verificada.
### NETWORK-N1-RIESGOS — Riesgos residuales de N1 (198) tras cinco revisiones R3 (12-dic-2026)
- Estado (13-dic): PR #339 actualizado con main (211) en **84aeac1** sin cambios en N1 (huellas de 198 idénticas); séptima revisión APROBADO; CI en verde (run 49173379459). Antes: commit funcional **4782b76** (decisión del 12-dic sobre denuncias de vencidas); sexta revisión independiente APROBADO; CI en verde (run 49020442500). Antes: ab9ebdf, quinta revisión APROBADO, CI en verde. Sin merge, sin despliegue, interruptores apagados, N2 no comenzado. Evidencia: docs/network/N1_198_EVIDENCIA_REVISION_CRUZADA.md. Pendiente: revisión cruzada de GPT.
- Migración 198 NO aplicada: producción (hopeful-education/production) termina en 197; staging (etnara-smartmatch-staging/staging) en 109 como máximo, sin despliegues desde el 23-oct.
- Bloquean el DESPLIEGUE: RR1 respaldo de volumen nuevo y verificado antes de la 198 (ya no hay «cuota 10/10»: hoy hay 12 respaldos; el límite de Railway es el 50 % del volumen; ver docs/network/N1_CIERRE_PREPARACION_FINAL.md §3); RR2 desplegar exactamente 84aeac1 (la 198 se registra por nombre; cualquier cambio posterior exige nueva revisión).
- Bloquean la ACTIVACIÓN PÚBLICA: RR3 bloqueantes ya acordados (Ley 417-1947, consentimiento y textos de Network, registro de cuidadoras, organización verificada); RR4 límite de escrituras en memoria por sesión → una sola réplica o limitador compartido; RR5 procedimiento y tiempo de respuesta de Central para retenciones vencidas (sin salida automática, ocupan cupo); RR6 (resuelto por decisión de Rafa, 12-dic, commit 4782b76): las ofertas vencidas se denuncian sin revelar si hay aceptaciones activas, van a Central y no suspenden contrataciones pendientes; queda como condición operativa el tiempo de respuesta de Central.
- No bloquean: RR7 Central no convierte REPORTS→CENTRAL ni pausa FILLED/CLOSED/EXPIRED sin aceptaciones (solo CLOSE; mejora para N4); RR8 filtro de texto con huecos (números en palabras, «insta ana», arroba de ancho completo) y falsos positivos; RR9 cerrar y volver a publicar reinicia los reportes; RR10 `email_verified` depende de enlaces usados (revisar si se añade cambio de correo); RR11 RESUME de Central reabre aunque haya reportes sobre el umbral; RR12 fallo intermitente de CI en verifyCaregiverWallet191 (corte de conexión, 73be200); RR13 saturación posible de la cola de Central con denuncias de vencidas antiguas (sin límite de antigüedad; opción: plazo por fechas públicas o agrupar avisos); RR14 oráculo de estado FILLED/CLOSED/DRAFT 404 vs EXPIRED 201 (info, previo); RR15 falta prueba de PUBLISHED con plazo vencido no procesada que alcanza el umbral.
- E.L.A.: bloqueado provisionalmente (decisión de Rafa, 12-dic). Falso positivo conocido en Puerto Rico: «E.L.A.»/«ELA» = Estado Libre Asociado («Empleado del E.L.A.») y «Ela» como nombre propio; se rechazan como HEALTH. Revisar antes de la activación pública. También rechaza «Pago @ 15».
- Pruebas recomendadas por la quinta revisión (no añadidas para no ampliar el alcance sin autorización): reportar EXPIRED sin ACCEPTED → 404; PAUSE de Central sobre EXPIRED con ACCEPTED; tarea tras la retención F1; DISMISSED sobre retención de una oferta vencida → EXPIRED.

### N1-DEP-349 — Despliegue de N1 bloqueado por el Issue #349
- Determinación escrita e independiente de la Auditoría Maestra sobre conservación de respaldos (4 preguntas). La sesión de implementación no la emite.

### OPS-RESPALDOS-VOLUMEN — Respaldos de volumen de producción (12 al 14-dic; límite: 50 % del volumen de 5 GB)
- Más reciente: 123b07ad «Antes de 211 (#347)» (13-dic 17:16 UTC). Automático de Railway cbf3105c «Pre-Security-Patch Backup» (13-dic 04:49) caduca el 12-ene-2027. La referencia anterior a «10/10» quedó desactualizada.
- 70f04c86 (23-oct): **conservar** hasta que la Auditoría Maestra determine por escrito que no lo necesita (decisión de Rafa, 12-dic).
- Mejor candidato a eliminación: **e332ea9c** (25-oct 13:24), cubierto por 1a84b873 una hora después (mismo tamaño). Segundo: 1503efd7. Evaluación en docs/network/N1_198_EVIDENCIA_REVISION_CRUZADA.md §9.1. Nada eliminado; requiere 2FA de Rafa y confirmación de la Auditoría Maestra.
- Lectura directa de schema_migrations: propuesta en docs/operations/PROPUESTA_LECTURA_SCHEMA_MIGRATIONS.md (no ejecutada; requiere autorización).

### TEST-HIGIENE-198-TELEFONOS — Colisión aleatoria de teléfonos en verifyNetworkOffers198 (Baja, después de N1)
- El verificador genera `939000` + 4 dígitos aleatorios para ~60 cuentas ficticias; una ejecución local (13-dic, PG 16.15) falló con `users_phone_key` antes de las comprobaciones. Propuesta: teléfonos secuenciales o únicos por ejecución. No se corrige en #339 (alcance congelado en 84aeac1).

### TEST-HIGIENE-VITEST-DIST — Vitest 4 recoge pruebas compiladas en dist/ (Baja, PR aparte)
- En copias con `dist/` compilado, `npx vitest run` cuenta 197 archivos / 1080 pruebas (11 archivos duplicados de etnaraTower); en copia limpia y CI, 186 / 1055. Propuesta: `vitest.config` con `exclude: [...configDefaults.exclude, "dist/**"]`. Verificadores que no crean su base (p. ej. verifyPushNotifications) deben correrse sobre una base nueva.

### STAGING-PG-DESPLIEGUE-0951 — Aclarar el despliegue de la base de staging del 13-dic 09:51 UTC (pendiente)
- La base `Postgres` de etnara-smartmatch-staging tiene un despliegue 6902f038-c9e8-45bb-83cc-f378d6a3fd86 del 13-dic-2026 09:51 UTC, ajeno a la verificación de schema_migrations. Pendiente de aclaración formal; no modificado (decisión de Rafa, 13-dic). Indicio: segundos antes hay un respaldo automático de Railway «Pre-Security-Patch Backup» (staging e01568b5; producción cbf3105c a las 04:49), lo que apunta a un parche de seguridad de la plataforma. También: la base de producción tuvo un despliegue 8fc858f4 el 13-dic 04:49 UTC.
- Staging conserva 6 cambios pendientes previos (patch 7a535b68: eliminar recursos de ensayo de octubre); no aplicados.

### PROD-PUSH-TICK-23514 — RESUELTO (13-dic) por la migración 211 (PR #347)
- Producción registraba `PUSH_TICK failed {code: '23514'}` cada 15 min desde el 10-dic 23:51 UTC (motivo con dígitos en `app_push_cleanup`). Otra sesión desplegó #347 (211) el 13-dic; la 211 se aplicó a las 18:05:40 UTC y la limpieza corrió bien a las 18:05:49 (`PUSH_CLEANUP {"stale":1,…}`). Último error: 17:54:04 UTC; ninguno después (comprobado el 14-dic 01:59 UTC).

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
