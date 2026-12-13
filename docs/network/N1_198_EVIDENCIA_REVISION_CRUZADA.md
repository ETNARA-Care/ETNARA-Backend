# N1 (migración 198) · Paquete de evidencia para la revisión cruzada (GPT)

Fecha: 12-dic-2026 (actualizado tras el commit 4782b76) · Preparado por Claude (sesión de implementación) · Estado: **PR #339 en borrador, sin fusionar ni desplegar; interruptores apagados; N2 no comenzado.**

Este documento reúne todo lo necesario para que un revisor externo (GPT) revise N1 de forma independiente y en solo lectura. No contiene datos personales, credenciales ni variables selladas.

---

## 1. Qué se revisa

| Elemento | Valor |
|---|---|
| Repositorio | `ETNARA-Care/ETNARA-Backend` |
| PR | #339 (borrador), rama `claude/198-network-ofertas` |
| Commit final | `4782b76d34575931b758b9b18e936ee412fd7127` |
| Base del ciclo de correcciones | `912f575` (commit revisado en la primera R3) |
| Diferencia 912f575 → 4782b76 | 10 archivos, +742 / −71 |
| CI del commit final | **ETNARA CI** run `49020442500`: success (20:08–20:40 UTC, 12-dic) · **SmartMatch isolated PostgreSQL security** run `49020442548`: success. (Commit anterior ab9ebdf: runs `48421250060` y `48421249794`, success.) |

SHA-256 en `4782b76`:

```
af06becfe847e2ebabeffcb1cab9b28dcdca99bb810825ce8bf16a61b95be774  migrations/198_network_job_offers.sql
641e25959d4810878835082cdcac2c6fc7d476150cd9c6910645e4b9049c932f  ops/198_network_job_offers.rollback.sql
783f063da591e0e055800954af4284552267eeec0a1b2bca4510439aeb3ed0f4  scripts/verifyNetworkOffers198.ts
```

Archivos tocados en el ciclo: `migrations/198_network_job_offers.sql`, `ops/198_network_job_offers.rollback.sql`, `scripts/verifyNetworkOffers198.ts`, `scripts/verifyOrganizationProducts197.ts`, `src/config/runtimePrivileges.generated.json`, `src/middleware/featureWriteLimit.ts`, `src/modules/network/network.routes.ts`, `src/modules/network/network.service.ts`, `tests/networkOffers198.test.ts`, `.github/workflows/etnara-ci.yml` (solo el nombre de un paso).

## 2. Requisitos del propietario que N1 debe cumplir (verbatim resumido)

- Ofertas pausadas, suspendidas o con identidad revocada impiden nuevas solicitudes, aceptaciones, divulgación de contactos, lectura de credenciales y confirmaciones de contratación.
- Retirar solicitudes y revocar consentimientos se permite aunque la oferta esté pausada.
- Denuncias de ofertas vencidas (decisión del 12-dic): se pueden denunciar sin revelar si existen aceptaciones activas; pasan a revisión de Central y no suspenden automáticamente las contrataciones pendientes.
- Reportes (M4): correo verificado y perfil profesional; 48 h de antigüedad para contar hacia la pausa automática; máximo 5 por cuenta cada 24 h; uno por cuidadora y oferta; los de cuentas nuevas llegan igual a Central; Central puede intervenir de inmediato; **no** se exige haber solicitado la oferta.
- La identidad de quien reporta queda protegida frente a las organizaciones; solo trazabilidad interna restringida.
- Vencimientos en tiempo real, sin depender solo de tareas programadas.
- Cuentas ficticias y prueba real de autorregistro para el teléfono profesional.
- No debilitar controles existentes para que pasen las pruebas. Sin merge, sin despliegue, interruptores apagados, sin N2.

## 3. Historia de revisiones independientes (R3)

Cada revisión la hizo una sesión distinta, de solo lectura, sobre una copia aislada del commit.

| Ronda | Commit revisado | Veredicto | Hallazgos |
|---|---|---|---|
| 1 | 912f575 | Aprobado con condiciones | A1, A2, M1–M4, B1–B8 |
| 2 | 54d73a6 | **No aprobado** | N1 (Alta), N2–N5 |
| 3 | 73be200 | Aprobado con condiciones | R1, R2 (Media), R3, R4, R5, R6 (Baja) |
| 4 | a89c63b | Aprobado con condiciones | F1, F2 (Baja), F3 (Info) |
| 5 | ab9ebdf | Aprobado | 2 Bajas y 1 Info no bloqueantes |
| 6 | 4782b76 | **Aprobado** | Cambio por decisión del propietario sobre denuncias de vencidas; 2 Bajas y 1 Info (ver §5) |

## 4. Matriz de hallazgos, correcciones y evidencia

Las pruebas son del verificador `scripts/verifyNetworkOffers198.ts` (67/67 en 4782b76) salvo que se indique otra cosa.

| Id | Hallazgo | Corrección | Commit | Prueba |
|---|---|---|---|---|
| A1 | El teléfono compartido salía de `users.phone` | Se comparte `worker_professional_profiles.contact_phone`; sin él no se puede marcar «compartir teléfono» (`NETWORK_CONTACT_PHONE_MISSING`) | 54d73a6 | A1a, A1b (autorregistro real por correo), A1c |
| A2 | Ofertas pausadas/suspendidas/identidad revocada seguían avanzando | `app_network_offer_block` en solicitar, seleccionar, aceptar, contacto, credenciales y contratación; retirar, declinar y revocar siguen abiertos | 54d73a6 | A2a, A2b, A2c, A2d, M2b |
| M1 | Plazas y vencimientos dependían de la tarea | Cálculo en vivo (plazas, listado, solicitar, seleccionar) | 54d73a6 | M1 |
| M2 | Organización suspendida mantenía ofertas | Disparador pausa con `SUSPENDED`; reanudar exige organización activa (también Central) | 54d73a6 | M2, M2b |
| M3 | Lectura de credenciales ignoraba `CAREGIVER_WALLET` | Bloqueo con `NETWORK_CREDENTIALS_UNAVAILABLE` | 54d73a6 | M3 |
| M4 | Reportes abusivos | Controles del propietario (§2) | 54d73a6 | M4a, M4b, M4c |
| B1 | Sin límite de escrituras / borradores ilimitados | `/network` en `featureWriteLimit` (120/min por sesión); 100 borradores | 54d73a6 | B1 |
| B2 | Huecos del filtro | Correos deletreados, @usuario, separadores, siglas de salud como palabra completa | 54d73a6, 73be200 | B2 |
| B3 | La auditoría guardaba quién reportó | `actor_user_id` NULL en `OFFER_REPORTED` | 54d73a6 | M4b |
| B4 | Perfil visible tras estados terminales | Perfil y credenciales ocultos; contacto de contratación 30 días | 54d73a6, 73be200 | B4, B4b |
| B5 | Tarea con SHIFT_BOARD apagado | Devuelve `skipped` | 54d73a6 | B5 |
| B6 | Modo de contratación recalculado | `accept_mode` fijado al aceptar; `NETWORK_HIRE_MODE_CHANGED` | 54d73a6 | B6 |
| B7 | Identidad sin vencimiento | Vencimiento obligatorio, máximo 5 años | 54d73a6 | B7 |
| B8 | 197 excluía `/network/` por prefijo | Lista exacta de 13 rutas | 54d73a6 | 197 H0 (28/28) |
| N1 (Alta) | Pausa de Central/reportes se perdía al vencer | La tarea no vence esas ofertas; solo libera sus solicitudes abiertas; Central puede cerrarlas | 73be200 | N1 |
| N2 | Revocar unión IN_ETNARA bloqueaba la plaza | Revocar retira la solicitud (WITHDRAWN) | 73be200 | N2 |
| N3 | Huecos del filtro | Formas espaciadas, [at]/(dot), «IG:», siglas con puntos | 73be200 | B2 |
| N4 | Archivada ≠ suspendida | `archived_at` en bloqueo, listado, reanudar y disparador | 73be200 | N4 |
| N5 | Logo y republicación tras DISMISSED | Logo solo con organización activa e identidad vigente; DISMISSED solo republica si podría publicarse | 73be200 | N5 |
| R1 | Cerrar una retención la liberaba | Queda «cerrada por Central»; Central toma ofertas cerradas por la organización | a89c63b | R1, R1b |
| R2 | Reportes sobre pausada por otro motivo | Pasa a retención por reportes; `org_resume` respeta el umbral | a89c63b | R2 |
| R3 | Pausadas vencidas para siempre | RESUME/DISMISSED de una vencida la vencen (`app_network_expire_offer_internal`) | a89c63b | R3 |
| R4 | Lista de la cuidadora y archivadas | `offer_paused` mira `archived_at` | a89c63b | R4 |
| R5 | Migración registrada por nombre | Verificado: 198 no aplicada en ningún entorno (§6) | — | §6 |
| R6 | Falsos positivos del filtro | Aceptado; E.L.A. bloqueado provisionalmente (§8) | — | B2 |
| F1 | Denuncias de ofertas vencidas | ab9ebdf: se reportaban solo con aceptaciones vivas y se retenían. **4782b76 (decisión del 12-dic):** cualquier vencida se denuncia con la misma respuesta, tenga o no aceptaciones; va a Central; nunca retiene sola | ab9ebdf, 4782b76 | F1, F1b |
| F2 | Central solo pausaba PUBLISHED | Central retiene pausadas por otro motivo y vencidas con aceptaciones (intervención inmediata) | ab9ebdf | F2, F1b |

Otras pruebas en 4782b76 (local): rollback 198 4/4; unitarias 1080/1080. En ab9ebdf además: 193 73/73; 194 30/30; 190 59/59; 192 61/61; 191 46/46 (dos corridas). CI de GitHub en verde.

Nota de CI: la CI de 73be200 falló en `verifyCaregiverWallet191` por un corte de conexión (`terminating connection due to administrator command`), sin prueba fallida. 191 no depende de Network; pasó en local y en la CI de a89c63b y ab9ebdf. Clasificado como intermitente.

## 5. Informes de las revisiones independientes 6 y 5

### 5.1 Sexta revisión (sobre 4782b76): informe completo

**Veredicto: APROBADO.** Sin hallazgos de severidad Alta ni Media.

**1. La decisión del 12-dic está implementada tal cual.**
- La admisión de la denuncia ya no depende de las aceptaciones: `migrations/198_network_job_offers.sql:1033` solo mira el estado (`PUBLISHED`/`PAUSED`/`EXPIRED`); se quitó el `EXISTS ... ACCEPTED`.
- Respuesta idéntica con y sin aceptaciones: mismo orden de errores (correo → NOT_FOUND → texto → ALREADY_REPORTED → REPORT_LIMIT, L1028-1043), mismas escrituras (reporte y `OFFER_REPORTED` sin actor), misma notificación solo a Central y misma respuesta HTTP `201 {ok:true}` (`src/modules/network/network.routes.ts:104-108`). Ninguna consulta depende de `network_applications`: no hay oráculo por tiempo de respuesta.
- Sin retención automática de vencidas: la retención (L1057-1058) exige `expires_at > now() AND starts_at > now()`, lo que cubre también las PUBLISHED/PAUSED con el plazo pasado aún no procesadas por la tarea. El CHECK `expires_at <= starts_at` (L97) hace redundante la condición de `starts_at`.
- Sin aviso distinto a la organización: `NETWORK_OFFERS_PAUSED` solo se envía en esa rama.
- Central conserva la intervención: PAUSE de una vencida con ACCEPTED vivo (L1268-1269; solo Central ve esa condición), UPHELD la cierra como Central (L1239-1241), CLOSE acepta EXPIRED (L1279).

**2. Sin regresiones.** R2 en su lugar (L1058; prueba R2 pasa). Retenciones de Central/reportes no se pierden: la tarea las excluye (L1300) y solo libera solicitudes abiertas (L1313); al cerrarse quedan «cerradas por Central» (L572); la organización no las reanuda (L541). F2 intacto (L1268). Bloqueos de pausa intactos (`app_network_offer_block`, L358); retiro y revocación siguen permitidos (A2c).

**3. Abuso.** Ninguna forma crítica nueva; siguen vigentes los controles M4.

**4. Pruebas F1 y F1b** (`scripts/verifyNetworkOffers198.ts:563-605`) ejercen el cambio de verdad: denunciantes con 3 días de antigüedad (cuentan para el umbral, así que «no se retiene» no se cumple por defecto); vencida con aceptación frente a vencida sin aceptaciones (mismo 201, mismas claves); contacto disponible tras las denuncias y 3 denuncias en la cola de Central; F1b cubre la retención de Central (bloquea contacto y contratación, sobrevive a la tarea, al liberarse vuelve a EXPIRED).

**5. Ejecución.** `verifyNetworkOffers198.ts` 67/67 (el `TEST_198_FORCED_FAILURE` del registro es una falla forzada a propósito; Z2 confirma que no hubo 500); `verifyMigrationRollback.ts 198` 4/4; `vitest` 186 archivos, 1055 pruebas.

**Hallazgos (Baja/Info):**
- **B1 (Baja) – Saturación de la cola de Central.** Las vencidas se pueden denunciar sin límite de antigüedad y cada denuncia notifica a todos los administradores de plataforma (L1064-1066). Varias cuentas válidas (5/día cada una) podrían llenar la cola con ofertas viejas; necesitan el UUID, que solo conocieron mientras estaba publicada. Corrección opcional: plazo basado solo en fechas públicas (p. ej. `ends_at + 30 días`, no revela aceptaciones) o agrupar las notificaciones a Central.
- **B2 (Info, previo) – Oráculo de estado.** FILLED, CLOSED y DRAFT responden 404 al denunciar y EXPIRED 201; como una oferta pasa a FILLED solo si se contrataron todas sus plazas antes de vencer (L768), eso se puede deducir. No revela aceptaciones activas.
- **B3 (Prueba, Baja).** Falta una prueba para una PUBLISHED con el plazo pasado, no procesada por la tarea, que alcanza el umbral (por lectura del código, L1057 la excluye).

**Riesgos residuales (aceptados por la decisión):** mientras Central no actúe, una vencida muy denunciada mantiene vivas sus contrataciones pendientes; las denuncias PENDING sobre una oferta que vence no se reevalúan.

### 5.2 Quinta revisión (sobre ab9ebdf): informe completo

**Veredicto: APROBADO.** F1 y F2 quedan corregidos. No hay hallazgos de severidad Media o Alta.

**Ejecución en ab9ebdf:** `verifyNetworkOffers198.ts` 66/66 PASS (el `INTERNAL_ERROR TEST_198_FORCED_FAILURE` del log es un fallo provocado a propósito por la prueba O8); `verifyMigrationRollback.ts 198` 4/4; `vitest` 186 archivos, 1055 pruebas.

**F1: corregido** (`migrations/198_network_job_offers.sql`):
- `cg_report` (L1031-1035) acepta reportes sobre una EXPIRED con alguna ACCEPTED.
- Al umbral (L1056-1058) retiene con REPORTS las PUBLISHED (también vencidas sin procesar) y las EXPIRED.
- La retención resiste: la tarea no la vence (L1299) y su segunda pasada (L1311-1315) solo cierra SUBMITTED/SHORTLISTED/SELECTED; `offer_block` (L355) bloquea por PAUSED aunque esté vencida; cerrar por la organización deja «cerrada por Central» (L572, prueba R1b); `org_resume` (L541-543) solo acepta IDENTITY/NETWORK_OFF/SUSPENDED; el disparador de producto y la pausa por identidad (L388-389, L1335-1338) solo tocan PUBLISHED; `cg_report` no convierte CENTRAL en REPORTS, así que DISMISSED no libera una retención de Central (L1247-1252); UPHELD cierra como CENTRAL (L1238).
- Al liberarla (RESUME L1275, DISMISSED L1251) una vencida vuelve a EXPIRED con `expire_offer_internal`, sin reabrir nada; las ACCEPTED viven solo hasta `ends_at + 7 días` (L1351).
- Los CHECK se cumplen (L96, L97). Las IDENTITY/NETWORK_OFF/SUSPENDED que vencen pasan a EXPIRED y `offer_block` las sigue bloqueando.

**F2: corregido.** Central pausa (L1267-1269) PUBLISHED, PAUSED por IDENTITY/NETWORK_OFF/SUSPENDED (pasa a CENTRAL) y EXPIRED con alguna ACCEPTED; la organización no reanuda (prueba F2) y la tarea no la vence (L1299).

**Hallazgos nuevos:**
1. **Baja.** `cg_report` (L1031-1035): cualquier cuidadora puede reportar una EXPIRED con aceptación viva sin haber solicitado. Permite (a) un pequeño oráculo de existencia (quien conoce el UUID distingue NOT_FOUND de 201/ALREADY_REPORTED y sabe si alguien aceptó) y (b) que tres cuentas de más de 48 h con correo verificado congelen una contratación legítima vencida hasta que Central intervenga. Corrección sugerida: para EXPIRED, exigir solicitud propia y devolver el mismo NOT_FOUND si no. *(Conflicto con el requisito del propietario de no exigir haber solicitado; queda como riesgo residual pendiente de decisión.)*
2. **Baja.** `offer_action` (L1267): Central no puede convertir REPORTS en CENTRAL; si descarta reportes hasta quedar bajo el umbral, la oferta se libera sola (L1247-1252). Tampoco puede «pausar» FILLED, CLOSED(ORGANIZATION) o EXPIRED sin ACCEPTED, en las que el contacto de una HIRED se lee 30 días (L796); solo puede cerrarlas (CLOSE). Corrección opcional: permitir PAUSE sobre PAUSED/REPORTS.
3. **Info.** Cupo (L511 cuenta PUBLISHED y PAUSED): una vencida que vuelve a PAUSED ocupa cupo hasta que Central la libere o la organización la cierre. Si la tarea cierra por antigüedad las ACCEPTED (L1351) la retención queda vacía. Carrera menor: la tarea bloquea solo la solicitud, no la oferta, y puede cerrar una ACCEPTED a la vez que `cg_report` retiene → retención vacía. No hay forma de saltarse la retención; las listas de cuidadoras no se ven afectadas.

**Regresiones:** ninguna; solo se añaden pruebas (F1, F2, R1b, R4).

**Huecos de prueba recomendados:** reportar una EXPIRED sin ACCEPTED → 404; PAUSE de Central sobre EXPIRED con ACCEPTED; correr la tarea tras la retención en F1; DISMISSED sobre una retención de una oferta antes vencida → EXPIRED.

**Riesgos residuales:** las retenciones vencidas dependen de que Central actúe; los reportes PENDING sobreviven a un RESUME, así que un nuevo reporte puede volver a retener (comportamiento previo).

### Resumen de las rondas 2–4

- **Ronda 2 (54d73a6, No aprobado):** N1 Alta reproducido con sondas (pausa CENTRAL → vencimiento → contacto 200 y contratación 200). N2 plaza bloqueada tras revocar; N3 filtro; N4 archivadas; N5 logo/DISMISSED. Sin controles debilitados; rollback completo; privilegios correctos (`offer_block`, `email_verified`, `seats_taken` sin EXECUTE para app_runtime; `cg_revoke_consent` concedida y en el manifiesto).
- **Ronda 3 (73be200, Aprobado con condiciones):** R1 y R2 reproducidos con SQL en base desechable; R3, R4 bajas; R5 condición de despliegue; R6 falsos positivos («Empleado del E.L.A.», «Pago @ 15»). 45 frases del filtro probadas; sin falsos positivos en «8 a.m.», «Sra.», «EE.UU.», «Bo. Obrero».
- **Ronda 4 (a89c63b, Aprobado con condiciones):** R1–R4 corregidos; `app_network_expire_offer_internal` sin EXECUTE para app_runtime/PUBLIC, `search_path` fijo, en el rollback. F1, F2 bajas; F3 info.

## 6. Entornos verificados (solo lectura, 12-dic-2026)

Identificación inequívoca en Railway:

| Entorno | Proyecto / entorno | Servicio backend | Base | Rama desplegada |
|---|---|---|---|---|
| **Producción** | `hopeful-education` (f273ef8c-4794-4f1c-95c1-1e38a20af013) / `production` (ce3de819-5507-4544-9a16-333f9101b864) | `etnara-care-backend-staging` (a7e108bf-…) — el nombre «staging» es histórico; es el backend en producción (dominio …staging-production-2a3a.up.railway.app, `NODE_ENV=production`) | `etnara-care-staging-db` (1f01e1f3-…) | `main` 749f2f1 (despliegue 1e1587b5, 9-dic 11:34 UTC) |
| **Staging** | `etnara-smartmatch-staging` (30d0b5d2-8398-45a1-ba30-6d7237488505) / `staging` (4cff4d3f-4b5f-44d7-b688-5ded6444660e) | `smartmatch-api-staging` (803044b5-…) | `Postgres` (6f1cb22c-…) | `claude/smartmatch-gate1-rls` 0a31b72 (despliegue fbf68e99, 23-oct 22:31 UTC) |

Método (sin credenciales, sin conexión a las bases, sin variables): el registro de despliegue del ejecutor de migraciones (`scripts/lib/runMigrations.ts`) lista cada archivo registrado en `schema_migrations` («SKIP (ya registrada)») en cada arranque, y la historia de git fecha la creación de la 198.

- **Producción:** en el arranque del despliegue vigente 1e1587b5 (9-dic 11:35 UTC) el registro termina en `197_organization_products_care_network.sql`; **198 no figura**. No ha habido despliegues después. Última migración aplicada: **197**.
- **Staging:** su último despliegue es del 23-oct, desde una rama cuya última migración es `109_smartmatch_cancel_published_and_expiry.sql`. Los registros de ese arranque ya no se conservan en Railway, así que la última migración exacta se infiere del código desplegado: **109** (como máximo). La 198 se creó el 8-dic-2026 (commit 6efeb93, 22:52 −04:00): el ejecutor nunca pudo aplicarla allí.
- **Otros proyectos revisados:** `etnara-tmp-integracion` (care-api desplegado el 1-dic, antes de que existiera la 198), `etnara-connect-produccion` (otro repositorio, `etnara-connect`), `etnara-prueba-inspeccion-aislada` (vacío). Ninguno pudo aplicar la 198.
- **Lectura directa de `schema_migrations` en staging (13-dic-2026 22:16 UTC, autorizada por Rafa):** servicio temporal `etnara-tmp-lectura-migraciones`, credencial por referencia, sesión de solo lectura. Resultado: 120 migraciones registradas; última `109_smartmatch_cancel_published_and_expiry.sql` (aplicada el 23-oct-2026 18:34 UTC); **198 no registrada**; 0 tablas `network_*`; `transaction_read_only = on`. Evidencia literal: `docs/operations/evidencia/2026-12-13_schema_migrations_staging.md` (cinco ejecuciones idénticas, documentadas).
- **Lectura directa en producción (13-dic-2026 22:27 UTC, una sola ejecución):** 194 migraciones registradas (= 194 archivos de `main`); última `211_push_cleanup_inactive_reason.sql` (13-dic 18:05 UTC, PR #347 de otra sesión); **198 no registrada**; 0 tablas `network_*`; `transaction_read_only = on`. Evidencia: `docs/operations/evidencia/2026-12-13_schema_migrations_produccion.md`. Nota: con la 211 en `main`, el PR #339 deberá actualizarse con `main` antes de fusionarse.
- Procedimiento: `docs/operations/PROPUESTA_LECTURA_SCHEMA_MIGRATIONS.md`.
- Limitación: no se leyó `schema_migrations` directamente (exigiría la credencial de la base). La conclusión se apoya en el registro del ejecutor y en las fechas; una aplicación manual fuera del ejecutor no dejaría rastro en estos registros.

## 7. Riesgos residuales y su clasificación

«Despliegue» = fusionar y aplicar la 198 con los interruptores apagados. «Activación pública» = encender SHIFT_BOARD/Network para organizaciones y cuidadoras reales.

| # | Riesgo | Bloquea despliegue | Bloquea activación pública | Nota |
|---|---|---|---|---|
| RR1 | Respaldo de volumen nuevo antes de aplicar la 198 (cuota 10/10) | **Sí** | Sí | Condición ya acordada |
| RR2 | Desplegar exactamente `4782b76` (la 198 se registra por nombre; cualquier cambio posterior exige nueva revisión antes del primer despliegue) | **Sí** | — | Verificado que no está aplicada (§6) |
| RR3 | Bloqueantes de activación previos (consulta legal Ley 417-1947, consentimiento y textos de Network publicados, registro de cuidadoras encendido, al menos una organización verificada) | No | **Sí** | Del plan aprobado |
| RR4 | Límite de escrituras en memoria por sesión (se reinicia al volver a iniciar sesión; no compartido entre réplicas) | No | **Condición**: una sola réplica, o limitador compartido antes de escalar | Producción tiene 1 réplica |
| RR5 | Retenciones vencidas sin salida automática (ocupan cupo; dependen de Central) | No | **Sí (operativo)**: procedimiento y tiempo de respuesta de Central definidos | Sin riesgo de seguridad |
| RR6 | Denuncias de vencidas: resuelto por la decisión del 12-dic (sin oráculo de aceptaciones, sin retención automática). Queda: mientras Central no actúe, una vencida muy denunciada mantiene sus contrataciones pendientes | No | **Sí (operativo)**: tiempo de respuesta de Central definido | Aceptado |
| RR13 | Saturación de la cola de Central con denuncias de vencidas antiguas (sin límite de antigüedad; notifica a todos los administradores de plataforma) | No | No; decisión opcional: plazo por fechas públicas o agrupar avisos | Baja |
| RR14 | Oráculo de estado: FILLED/CLOSED/DRAFT → 404 y EXPIRED → 201 al denunciar | No | No | Info, previo |
| RR15 | Falta prueba: PUBLISHED con plazo vencido no procesada que alcanza el umbral | No | No | Recomendación de prueba |
| RR7 | Central no convierte REPORTS en CENTRAL; no «pausa» FILLED/CLOSED/EXPIRED sin aceptaciones (solo CLOSE) | No | No (mejora para N4) | Baja |
| RR8 | Filtro de texto: huecos (números en palabras, «insta ana», arroba de ancho completo) y falsos positivos (E.L.A., «Pago @ 15») | No | No, con moderación de Central activa | §8 |
| RR9 | La organización puede cerrar y volver a publicar (los reportes empiezan de cero) | No | No | Mitigado por la cola de Central |
| RR10 | `email_verified` se apoya en enlaces usados (alta, invitación, restablecimiento); si se añade cambio de correo quedaría obsoleto | No | No | Revisar si se añade esa función |
| RR11 | RESUME de Central sobre una retención CENTRAL con reportes sobre el umbral la reabre | No | No | Por diseño; la pantalla muestra los pendientes |
| RR12 | Fallo intermitente de CI en 191 (corte de conexión) | No | No | Vigilar; patrón similar a ESTAB-193-K3 |

**Incidencia aparte (fuera de N1, no investigada):** desde el 10-dic 23:51 UTC el backend de producción registra cada 15 min `PUSH_TICK failed {code: '23514'}` (violación de una restricción CHECK en la tarea de avisos push). No lo causa N1 (no desplegado). Requiere diagnóstico aparte con autorización.

## 8. E.L.A. en el filtro

Decisión provisional del propietario (12-dic): **mantener E.L.A. bloqueado.** Falso positivo conocido: en Puerto Rico «E.L.A.» también es el Estado Libre Asociado («Empleado del E.L.A.», «Gobierno del ELA»); esos textos se rechazan con `NETWORK_TEXT_NOT_ALLOWED` (HEALTH) y la organización debe reformular. Revisar antes de la activación pública (opción: bloquear solo con contexto de salud o retirar ELA de la lista). Igual con «Ela» como nombre propio.

## 9. Respaldo de volumen 70f04c86 (23-oct-2026 20:35 UTC)

- Es el único respaldo de volumen anterior al hotfix de seguridad 088 (PR #203, desplegado el 23-oct por la noche) y anterior a la 107 (que cerró una vulnerabilidad CRÍTICA preexistente: cualquier miembro podía sobrescribir el correo o la contraseña de otro usuario a nivel de base). En esa época producción conectaba como superusuario (RLS no se aplicaba; hallazgo del 26-oct).
- El PITR actual solo alcanza unos días; ningún otro respaldo conserva ese estado.
- No hay en el repositorio ninguna referencia técnica ni procedimiento que dependa de él (búsqueda en `docs/`, `ops/` y `scripts/` de main y de esta rama).
- **Razón para conservarlo:** valor forense. Si la Auditoría Maestra necesitara comprobar si alguien aprovechó esas vulnerabilidades antes del 23-oct, es la única evidencia del estado previo. Ninguna obligación legal identificada exige conservar ese respaldo concreto (no soy abogado). Si contiene datos reales de salud, conservarlo también tiene coste de minimización de datos.
- **Decisión de Rafa (12-dic): conservarlo hasta que la Auditoría Maestra determine por escrito que no necesita esa evidencia.**

### 9.1 Los otros nueve respaldos de volumen: candidato a eliminación (evaluación, nada eliminado)

Base `etnara-care-staging-db` (producción), 10/10 respaldos, todos «Manual», sin programación:

| Id | Fecha (UTC) | Tamaño | Solo en él | Evaluación |
|---|---|---|---|---|
| 8abc02f5 | 9-dic 01:15 | 1046 MB | 160 MB | **Conservar.** Único respaldo de volumen del estado actual (antes de 196/197) |
| c4557feb | 28-oct 12:15 | 517 MB | 138 MB | Conservar: último del ciclo de octubre |
| 15e316ec | 27-oct 21:10 | 509 MB | 137 MB | Conservar |
| d1f4bde4 | 25-oct 21:12 | 484 MB | 140 MB | Conservar |
| 3a495c4c | 25-oct 17:14 | 482 MB | 139 MB | Conservar |
| 1a84b873 | 25-oct 14:24 | 244 MB | 134 MB | Conservar (sucesor inmediato del candidato) |
| **e332ea9c** | **25-oct 13:24** | **244 MB** | **134 MB** | **Mejor candidato** |
| 1503efd7 | 25-oct 02:27 | 211 MB | 140 MB | Segundo candidato (par de 6bd293e7, 3 h de diferencia) |
| 6bd293e7 | 24-oct 23:04 | 211 MB | 140 MB | Conservar |
| 70f04c86 | 23-oct 20:35 | 123 MB | 57 MB | **Conservar por decisión de Rafa** (§9) |

**Por qué e332ea9c:** es el respaldo cuyo estado está más cubierto por otro. `1a84b873` se tomó solo una hora después, con el mismo tamaño total (244 MB), así que borrar `e332ea9c` solo pierde la posibilidad de volver exactamente a ese intervalo de una hora del 25-oct. Ningún documento ni procedimiento del repositorio lo menciona. El estado actual queda cubierto por `8abc02f5`, PITR y cinco respaldos lógicos cifrados (6–9-dic), y ningún plan de vuelta atrás de las migraciones vigentes depende de los respaldos de octubre. Además, comparte el menor tamaño exclusivo de su tramo (134 MB), así que liberar ese espacio no pierde más datos únicos que las alternativas.

**Advertencias:** todos se llaman «Manual» y no hay registro de para qué se tomó cada uno; no se ha leído su contenido. Como la Auditoría Maestra está activa, conviene que confirme que no necesita el estado del 25-oct antes de borrarlo. Borrar exige 2FA en el panel (lo hace Rafa).

## 10. Cómo reproducir (para el revisor)

```bash
git clone https://github.com/ETNARA-Care/ETNARA-Backend && cd ETNARA-Backend
git checkout 4782b76d34575931b758b9b18e936ee412fd7127
npm ci
# PostgreSQL 16+ local con usuario postgres/postgres; el verificador crea y borra su propia base
PGPASSWORD=postgres ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres npx tsx scripts/verifyNetworkOffers198.ts            # 67/67
PGPASSWORD=postgres ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres npx tsx scripts/verifyMigrationRollback.ts 198 caregiver_legal_document_versions   # 4/4
PGPASSWORD=postgres ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres npx tsx scripts/verifyOrganizationProducts197.ts      # 28/28
npx vitest run
git diff 912f575 4782b76
```

## 11. Preguntas para la revisión cruzada

1. ¿Queda alguna ruta (función SQL, ruta HTTP, aviso o listado) que divulgue contacto o credenciales, o que haga avanzar una solicitud, cuando la oferta está pausada, la organización suspendida o archivada, o la identidad no vigente?
2. ¿Se puede perder o saltar una retención de Central o por reportes (cierre, reanudación, tarea periódica, revisión de reportes, cambios de producto o estado, reverificación de identidad)?
3. ¿Los controles de M4 se cumplen bajo concurrencia (límite de 5/24 h, uno por oferta, umbral)?
4. ¿Algún privilegio nuevo expone funciones internas a `app_runtime` o a PUBLIC? ¿Hay `SECURITY DEFINER` sin `search_path` fijo?
5. ¿Se debilitó algún control, guarda o prueba existente (featureWriteLimit, manifiesto de privilegios, verificador 197, pruebas unitarias)?
6. ¿Las pruebas del verificador 198 ejercitan de verdad cada hallazgo o alguna es tautológica?
7. ¿El rollback deja el esquema idéntico a la 197?
8. Opinión sobre la decisión de denuncias de vencidas (RR6, RR13) y sobre la clasificación de §7.

Restricciones para el revisor: solo lectura; no fusionar, desplegar, activar interruptores ni tocar Railway; no acceder a datos personales ni credenciales.
