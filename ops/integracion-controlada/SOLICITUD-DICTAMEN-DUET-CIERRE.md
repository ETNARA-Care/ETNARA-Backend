# Solicitud de dictamen independiente a DUET · cierre de la auditoría integral

**19-dic-2026.** Rafa la reenvía a los auditores A y B y a GPT.

**Restricciones.** No se integra nada sin este dictamen y la autorización expresa de Rafa. No hubo merges, despliegues, gastos ni cambios en producción, Network o Connect. #357 (`511329c`) y #369 (`1a4e178`) siguen congelados. Todos los datos de prueba son sintéticos.

## 1. Qué se pide

Para cada hallazgo, confirmar o rechazar que la corrección lo cierra. Cada fila trae su prueba de verificación, que falla sin la corrección y pasa con ella. El criterio de cierre es el de `05-PLAN` §3: la prueba de la ficha pasa y el otro auditor la reproduce.

### ETNARA-Backend

| Bloqueo / hallazgo | PR · commit | Base | Prueba (antes → después) |
|---|---|---|---|
| L2 · B-007 (y B-009, A-013) | #371 · `af17ce2` | main | Parche D-07 sin cambios de contenido; `duetB007PunchesPayroll` |
| L1 · B-011 | #372 · `9ec1f79` (221) | main | K5/K6 en `verifyResidentialAttendance173`: 40/42 → 42/42 |
| L1 · B-013 | #373 · `6634e5c` | main | `tests/duetB013Documents.test.ts` (13) |
| L1 · B-001 + B-002 | #379 · `6eb3ab4` (223) | #346 | `verifyDuetB001B002`: 26/42 → 42/42; pruebas B-T1/T2/T4/T5 del auditor B: 1 fila → 0 |
| L1 · B-025 + B-012 | #377 · `38fdfe0` (224) | #346 | `verifyDuetB025`: 2/13 → 13/13; `verifyDuetB012`: 3/10 → 10/10 |
| L1 · B-010, A-010, A-008 | #375 · `2bed68d` (225) | #371 | `verifyDuetFrente1`: 21/21 (pruebas T9.2 y T9.3); B-007 sigue 30/30 |
| L3 · B-003 | #374 · `97bb02b` | #357 | `verifyB003AccountLimit`: 5/7 → 7/7 (corregido según el dictamen) |
| L4 · R07-RESTO | #376 · `501b3da` (227) | main | `verifyR07Resto`: contratos 9/9 y cuidadores 8/8 (sin la corrección, el envío se queda esperando sin límite) |
| M1 · 3B1-HKDF y M2 · 3B1-CONC | #378 · `677e645` | #357 | `verifyMfaHkdfConcurrency`: 3/9 → 9/9 |

### ETNARAMVP

| Bloqueo / hallazgo | PR · commit | Prueba |
|---|---|---|
| M2 · **C-1** (pregunta 2, p. 4) | #358 · `d10471f` | `tests/mfa-login-b004.test.mjs`: falla sin la corrección (5/6) y pasa con ella. Total 645/645 en la CI oficial |
| B-013 (frontend) | #360 · `a23b221` | `duet-b013-documents.test.mjs`; CI en verde |
| B-025 (frontend) | #361 · `59393be` | Pruebas estáticas, lint y build; CI en verde |
| O-5 (dictamen del 18-dic) | #359 · `40f04f3` | Verificación en navegador: 15/15 y 0 muestras con turnos ajenos (`verificacion-o5-2026-12-18/`) |

## 2. Compatibilidad conjunta

La CI oficial solo corre en PR hacia `main`, así que los PR apilados no tienen CI propia. El PR **#380 [NO INTEGRAR]** fusiona `main` con todos los PR del backend, en el orden de la tabla. Su resultado en la CI oficial está en el §5.

Al combinarlos aparecieron estos conflictos e incompatibilidades. Cada PR tendrá que resolverlos igual cuando se integre:

1. **#346 contra el `main` actual** (`verifyPushNotifications.ts`): se conservan las comprobaciones de 211 y se añade la reaplicación de 210, con 32 filas en el catálogo.
2. **#357 y #373** tocan la misma lista CORS. Deben quedar `X-ETNARA-Device` y `X-Document-Metadata`. La prueba de #373 comparaba la cadena exacta; ahora comprueba la cabecera por elemento (`6634e5c`).
3. **#373 y #377** tocan `residentDocuments.service.ts`. Se combinan la clave neutra con descarga como adjunto (#373) y la auditoría de lista y descarga (#377).
4. **#376 y #377** añaden la misma importación en `email.service.ts`; debe quedar una sola.
5. **#379 y #357.** Con 223, C-L1b de `verifyPr357Corrections` recibe «0 filas» en vez del error del trigger; la marca demo queda intacta. Se adapta C-L1b y se añade C-L1c, que prueba el trigger desde la plataforma (`e100c25`, comentado en #379).
6. **#377 y las invitaciones de Central.** 224 añade su fila `ACCESS_INVITATION_CREATED` también a las invitaciones de Central, que ya escriben `ORG_ADMIN_INVITATION_CREATED`. T07 y T08 de `verifyCentralAdminInvitations` fallaban por esa fila extra. Se conservan las dos auditorías: T07 y T08 leen ahora las filas de Central, y T07b comprueba la de 224 (`38fdfe0` en #377; local 45/45 y 46/46).

**Frontend.** Hubo un conflicto en `api/client.ts`: #358 añade cabeceras a `request` y #360 las añade a `postBinary`, y se conservan las dos. Con los cuatro PR fusionados localmente: 655/655 pruebas estáticas (cifra del dictamen), tsc, lint sin errores y build.

**Orden de integración que exigen las dependencias:**
1. #346
2. #371
3. #369, y #370 junto con #359
4. #357 junto con #358
5. Cualquier orden: #372, #373 junto con #360, y #376
6. #379
7. #377 junto con #361
8. #375
9. #374
10. #378

## 3. AUTH-RLS-006: clasificación

**Hecho comprobado** (local, sintético, `app_runtime`):
- Una membresía activa **sin ningún rol** lee las 45 filas de `assignments` de su agencia (ids de turno, persona y residente).
- No lee ningún residente (`care_recipients`: 0), así que no ve nombres ni datos clínicos.
- La causa es `assignments_member_read`, una política permisiva que solo exige `app_has_active_membership()`.
- Esa política también deja a cualquier cuidador leer todas las asignaciones de la agencia en la base. La API filtra por función, de modo que solo queda expuesto lo que una consulta sin filtro llegara a devolver.

**Cómo se llega a ese estado:** basta con que una administradora quite el último rol de una persona (`team.service`). La membresía queda activa y sin roles.

**Clasificación propuesta: Baja (defensa en profundidad).** No bloquea el lanzamiento. Es el mismo patrón que B-001 («membresía activa **y** rol vigente»), pero en una tabla que 223 no cubre.

**Corrección recomendada (no aplicada, para no ampliar el alcance):** una política restrictiva como las de 223 sobre `assignments`, después de integrar #369, porque 220 reescribe esas políticas. Se pide a DUET que confirme o cambie la severidad.

## 4. Fuera del código (necesitan producción o al propietario)

- **L5:** R4 ya se rechaza en el servidor (`PASSWORD_FORMAT`, P12 en CI). Faltan las evidencias del propietario para R4, R5, R7 y R8.
- **M3–M6:** las 8 condiciones de #357, P1–P5, las pruebas con dispositivos reales y la UX de #358. Todas requieren despliegue o acción del propietario.

## 5. Resultado de la CI conjunta (#380)

**Verde: 183/183 pasos.** PR #380, commit `6d7db78`, ejecución 50526033950:
- `validate-backend`: 166/166.
- `passkeys-pg18`: 17/17.
- SmartMatch: verde.

Para llegar al verde hubo dos ejecuciones con fallos, cada uno con una sola causa ya corregida: C-L1b (punto 5 del §2) y T07/T08 (punto 6 del §2). Antes de la última ejecución se reprodujo en local el bloque completo «seeded demo», 43 scripts, sin fallos.

## 6. Preguntas a DUET

1. ¿C-1 queda cerrado con `d10471f`, tal como lo define la propuesta de passkeys para la pantalla nueva?
2. ¿3B1-CONC es la carrera que corrige #378 (liberar la reserva solo si el hash y `updated_at` siguen siendo los suyos)?
3. ¿Aceptan las adaptaciones de verificadores en las que la RLS deja una escritura en 0 filas en lugar del error del trigger, con la fila intacta? Son R2, P1 y C-L1b, con C-L1c como prueba del trigger.
4. ¿Qué severidad dan a AUTH-RLS-006?
