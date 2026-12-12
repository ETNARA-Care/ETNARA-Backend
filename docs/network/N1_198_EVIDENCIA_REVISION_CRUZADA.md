# N1 (migración 198) · Paquete de evidencia para la revisión cruzada (GPT)

Fecha: 12-dic-2026 · Preparado por Claude (sesión de implementación) · Estado: **PR #339 en borrador, sin fusionar ni desplegar; interruptores apagados; N2 no comenzado.**

Este documento reúne todo lo necesario para que un revisor externo (GPT) revise N1 de forma independiente y en solo lectura. No contiene datos personales, credenciales ni variables selladas.

---

## 1. Qué se revisa

| Elemento | Valor |
|---|---|
| Repositorio | `ETNARA-Care/ETNARA-Backend` |
| PR | #339 (borrador), rama `claude/198-network-ofertas` |
| Commit final | `ab9ebdf2e124423ba8869f53c95f729fd5263309` |
| Base del ciclo de correcciones | `912f575` (commit revisado en la primera R3) |
| Diferencia 912f575 → ab9ebdf | 10 archivos, +719 / −71 |
| CI del commit final | **ETNARA CI** run `48421250060`: success (22:32–23:06 UTC, 9-dic) · **SmartMatch isolated PostgreSQL security** run `48421249794`: success (jobs `migration-prefix-gate` y `tenant-isolation`) |

SHA-256 en `ab9ebdf`:

```
11d446d25d59df9924c4e561d5709cc2c840e08ef6fd840aac5081fbc85a53db  migrations/198_network_job_offers.sql
641e25959d4810878835082cdcac2c6fc7d476150cd9c6910645e4b9049c932f  ops/198_network_job_offers.rollback.sql
a32a71b8fa1beac81325deac44db9ccfbdab24e3ad1b656e1221552b61208200  scripts/verifyNetworkOffers198.ts
```

Archivos tocados en el ciclo: `migrations/198_network_job_offers.sql`, `ops/198_network_job_offers.rollback.sql`, `scripts/verifyNetworkOffers198.ts`, `scripts/verifyOrganizationProducts197.ts`, `src/config/runtimePrivileges.generated.json`, `src/middleware/featureWriteLimit.ts`, `src/modules/network/network.routes.ts`, `src/modules/network/network.service.ts`, `tests/networkOffers198.test.ts`, `.github/workflows/etnara-ci.yml` (solo el nombre de un paso).

## 2. Requisitos del propietario que N1 debe cumplir (verbatim resumido)

- Ofertas pausadas, suspendidas o con identidad revocada impiden nuevas solicitudes, aceptaciones, divulgación de contactos, lectura de credenciales y confirmaciones de contratación.
- Retirar solicitudes y revocar consentimientos se permite aunque la oferta esté pausada.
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
| 5 | ab9ebdf | **Aprobado** | 2 Bajas y 1 Info no bloqueantes (ver §5) |

## 4. Matriz de hallazgos, correcciones y evidencia

Las pruebas son del verificador `scripts/verifyNetworkOffers198.ts` (66/66 en ab9ebdf) salvo que se indique otra cosa.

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
| F1 | Vencida con aceptaciones vivas no se podía retener | Se reporta y retiene; al liberar vuelve a EXPIRED | ab9ebdf | F1 |
| F2 | Central solo pausaba PUBLISHED | Central retiene pausadas por otro motivo y vencidas con aceptaciones | ab9ebdf | F2 |

Otras pruebas en ab9ebdf (local): rollback 198 4/4; unitarias 1080/1080; 193 73/73; 194 30/30; 190 59/59; 192 61/61; 191 46/46 (dos corridas). CI de GitHub en verde.

Nota de CI: la CI de 73be200 falló en `verifyCaregiverWallet191` por un corte de conexión (`terminating connection due to administrator command`), sin prueba fallida. 191 no depende de Network; pasó en local y en la CI de a89c63b y ab9ebdf. Clasificado como intermitente.

## 5. Informe completo de la quinta revisión independiente (sobre ab9ebdf)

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
- Limitación: no se leyó `schema_migrations` directamente (exigiría la credencial de la base). La conclusión se apoya en el registro del ejecutor y en las fechas; una aplicación manual fuera del ejecutor no dejaría rastro en estos registros.

## 7. Riesgos residuales y su clasificación

«Despliegue» = fusionar y aplicar la 198 con los interruptores apagados. «Activación pública» = encender SHIFT_BOARD/Network para organizaciones y cuidadoras reales.

| # | Riesgo | Bloquea despliegue | Bloquea activación pública | Nota |
|---|---|---|---|---|
| RR1 | Respaldo de volumen nuevo antes de aplicar la 198 (cuota 10/10) | **Sí** | Sí | Condición ya acordada |
| RR2 | Desplegar exactamente `ab9ebdf` (la 198 se registra por nombre; cualquier cambio posterior exige nueva revisión antes del primer despliegue) | **Sí** | — | Verificado que no está aplicada (§6) |
| RR3 | Bloqueantes de activación previos (consulta legal Ley 417-1947, consentimiento y textos de Network publicados, registro de cuidadoras encendido, al menos una organización verificada) | No | **Sí** | Del plan aprobado |
| RR4 | Límite de escrituras en memoria por sesión (se reinicia al volver a iniciar sesión; no compartido entre réplicas) | No | **Condición**: una sola réplica, o limitador compartido antes de escalar | Producción tiene 1 réplica |
| RR5 | Retenciones vencidas sin salida automática (ocupan cupo; dependen de Central) | No | **Sí (operativo)**: procedimiento y tiempo de respuesta de Central definidos | Sin riesgo de seguridad |
| RR6 | Reportes sobre ofertas vencidas con aceptación viva sin haber solicitado: oráculo de existencia y posible congelación por 3 cuentas | No | **Decisión del propietario** (choca con «no exigir haber solicitado») | Baja |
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
- Recomendación: no borrarlo hasta que la Auditoría Maestra confirme por escrito que no lo necesita. Alternativa si hace falta el espacio: exportarlo cifrado antes (requiere servicio temporal y autorización).

## 10. Cómo reproducir (para el revisor)

```bash
git clone https://github.com/ETNARA-Care/ETNARA-Backend && cd ETNARA-Backend
git checkout ab9ebdf2e124423ba8869f53c95f729fd5263309
npm ci
# PostgreSQL 16+ local con usuario postgres/postgres; el verificador crea y borra su propia base
PGPASSWORD=postgres ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres npx tsx scripts/verifyNetworkOffers198.ts            # 66/66
PGPASSWORD=postgres ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres npx tsx scripts/verifyMigrationRollback.ts 198 caregiver_legal_document_versions   # 4/4
PGPASSWORD=postgres ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres npx tsx scripts/verifyOrganizationProducts197.ts      # 28/28
npx vitest run
git diff 912f575 ab9ebdf
```

## 11. Preguntas para la revisión cruzada

1. ¿Queda alguna ruta (función SQL, ruta HTTP, aviso o listado) que divulgue contacto o credenciales, o que haga avanzar una solicitud, cuando la oferta está pausada, la organización suspendida o archivada, o la identidad no vigente?
2. ¿Se puede perder o saltar una retención de Central o por reportes (cierre, reanudación, tarea periódica, revisión de reportes, cambios de producto o estado, reverificación de identidad)?
3. ¿Los controles de M4 se cumplen bajo concurrencia (límite de 5/24 h, uno por oferta, umbral)?
4. ¿Algún privilegio nuevo expone funciones internas a `app_runtime` o a PUBLIC? ¿Hay `SECURITY DEFINER` sin `search_path` fijo?
5. ¿Se debilitó algún control, guarda o prueba existente (featureWriteLimit, manifiesto de privilegios, verificador 197, pruebas unitarias)?
6. ¿Las pruebas del verificador 198 ejercitan de verdad cada hallazgo o alguna es tautológica?
7. ¿El rollback deja el esquema idéntico a la 197?
8. Opinión sobre RR6 (reportar sin haber solicitado) y sobre la clasificación de §7.

Restricciones para el revisor: solo lectura; no fusionar, desplegar, activar interruptores ni tocar Railway; no acceder a datos personales ni credenciales.
