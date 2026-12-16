# N5E · Integración, validación y apertura privada de ETNARA Network

Autorizado por Rafa el 16-dic-2026 a las 10:08 AST. El alcance son solo las etapas L1–L7 y G1.

Lo que N5E **no** hace:

- fusionar a `main` ni desplegar;
- cambiar Railway, Cloudflare, producción ni staging;
- crear, eliminar o restaurar respaldos;
- encender interruptores;
- aplicar o descartar los 2 cambios pendientes del servicio de respaldo;
- tocar las ramas congeladas.

Este documento es la guía para el despliegue y la reversión **cuando se autoricen**. Las cifras de los apartados 6 y 7 se obtuvieron en local, con datos ficticios.

## 1. Ramas y PR

| Repositorio | Rama de integración | PR (borrador) | Base |
| --- | --- | --- | --- |
| ETNARA-Backend | `integracion/network-backend` | #359 contra `main` | `main` `768ba19` + cadena congelada hasta `0470a87` (#339 → #352 → #353 → #354 → #355) |
| ETNARAMVP | `integracion/network-frontend` | #355 contra `main` | `2047527` (N5D), que ya contiene `main` `fc36159` |

Los PR congelados y sus ramas no se modificaron. Los PR de integración existen para que corra la CI oficial: **fusionarlos es desplegar** (backend vía `preDeploy`; frontend vía GitHub Pages).

**Conflictos con `main` (backend).** Se resolvieron así:

- `src/app.ts` conserva entera la versión de `main`, con la verificación de origen de Cloudflare Fase 0, el CORS endurecido, `/health/db` con token y las rutas MFA. Solo se añade `networkRoutes`.
- `docs/AGENT_STATE.md` y `docs/ETNARA_BACKLOG.md` conservan ambos lados.

Frente a `main`, ninguna línea de seguridad se elimina ni se debilita. Los únicos cambios de middleware son los de N1, ya revisados en #339.

## 2. Despliegue en bloque (alternativa preferida)

Con un solo despliegue, el `preDeploy` (`npm run bootstrap:staging`) aplica 198, 212, 213, 214, 215 y 216 **antes** de que arranque el código nuevo. Cada archivo va en su propia transacción, bajo el candado de migraciones. Si uno falla:

- ese archivo se revierte entero;
- los anteriores quedan aplicados;
- Railway aborta el despliegue y el código anterior sigue sirviendo.

Los simulacros S1–S5 (apartado 6) muestran que el código de `main` funciona con cualquiera de esos estados.

**Condiciones previas.** Todas requieren autorización expresa de Rafa y ninguna la ejecuta N5E:

1. Respuesta escrita de la Auditoría Maestra en el Issue #349 (respaldos) y en el #358 (coordinación).
2. `NETWORK_JOB=on` encendido y **comprobado en un despliegue anterior**, con el indicador del apartado 4: `healthy: true`.
3. Respaldo de volumen inmediatamente antes, con el espacio medido por el límite del 50 %, y respaldo lógico cifrado con restauración aislada verificada. Se conservan los 12 respaldos existentes.
4. CI oficial en verde sobre el commit exacto que se fusione, más una revisión independiente sobre ese mismo commit. Si cambia algo, se repiten ambas (RR2 de N1).
5. Los 2 cambios pendientes del servicio `etnara-tmp-pgdump-respaldo` aplicados o descartados por su responsable **antes**. Si no, cualquier despliegue aceptado desde Railway los llevaría consigo.
6. Interruptores de Network apagados al desplegar. Encender después, por separado, también requiere autorización.

**Orden:**

1. backend (fusión del PR de integración y `preDeploy`);
2. comprobación (`DB_RUNTIME_READINESS` listo, `/health/db` 200, `job-status` sano, sin 5xx);
3. frontend.

El frontend funciona con un backend con o sin Network, así que también puede ir antes. Se recomienda después para revisar el backend con calma.

## 3. Reversión y evidencia

**Primera opción (la más segura): revertir el código y dejar el esquema.**

1. Apagar los interruptores de Network.
2. Volver a desplegar el código de `main` anterior.
3. Dejar las migraciones aplicadas.

El S5 y el S6h demuestran que el código de `main` funciona con las 6 migraciones aplicadas, tras un despliegue parcial y tras la reversión ordinaria. No se toca la evidencia.

**Reversión ordinaria del esquema (si hiciera falta).** Una a la vez: `ops/216…` → `215` → `214` → `213` → `212`. Cada guion se niega si queda aplicada una migración posterior de Network, y **conserva la evidencia y su protección**: decisiones, eventos, reportes, la cola de avisos y el historial de la organización.

**La 198 ya no se puede revertir una vez aplicada la 216, haya datos o no.** El guion de la 198 (escrito antes) no puede borrar `network_offers` mientras exista la cola de avisos de la 216, que conserva su reversión y que tiene una FK hacia esa tabla. El guion falla **entero, sin cambiar nada** (S6c), incluso con la confirmación `etnara.rollback_198_confirm`; su comentario («con la confirmación se borra todo») ya no describe la realidad. Así lo prevé la propia 212: borrar la evidencia exige autorización expresa, respaldo previo y un procedimiento aparte, que no existe todavía y no se preparó en N5E.

**Antes de revertir, preservar la evidencia:**

- exportar a CSV cada tabla de Network, sus avisos (`notifications` `NETWORK_%`) y el documento legal `NETWORK_APPLICATIONS`;
- guardar un manifiesto con el sha256 de cada archivo, con permisos 600 y acceso restringido;
- no borrar nunca el texto original de los reportes.

La exportación es la copia de la evidencia fuera de la base. Dentro de la base, la evidencia permanece: las reversiones 216 → 212 la conservan, y la 198 ya no puede borrarla (S6c). El respaldo de volumen se conserva.

**Reversión de la 216.** Entrega en el acto los avisos pendientes. Hacerla justo después de una ventana (07:00 o 17:00).

**Dependencias reales con Passkeys (217) y Connect (300–302)** (S7):

- Passkeys se aplica sin errores encima de Network.
- Ningún objeto de Passkeys depende de objetos de Network.
- La única relación es la guarda **por número** de la reversión de la 216, que se niega si hay una migración 217 o superior.
- Con la 217 aplicada, revertir Network exige revertir antes la 217 con su propio guion. El orden de ese caso está ensayado.

**Estrategia que no retrasa Passkeys ni debilita guardas:**

- Passkeys y cualquier corrección de seguridad pueden ir **antes** que Network.
- Con la 217 en producción, la **única** reversión de Network permitida es la del código (apagar los interruptores y volver a desplegar `main`), dejando el esquema. El S5 y el S6h demuestran que funciona.
- **Prohibido en producción:** revertir la 217 para poder revertir Network. Su guion (`ops/217_mfa_passkeys.rollback.sql`) borra las llaves inscritas y el registro de seguridad, y solo vale antes de que se usen. Volver a aplicarla recrea tablas vacías y se pierden llaves y auditoría. El S7d solo demuestra el orden de las guardas en una base desechable.
- Si hiciera falta revertir el esquema de Network con la 217 aplicada, la única vía es que las guardas de Network comprueben solo migraciones de Network. Exige autorización adicional y revisión; **no se cambió**. Se consultó a la Auditoría Maestra en el #358.

## 4. Indicador interno de NETWORK_JOB

`GET /platform/network/job-status`, solo para ETNARA Central con sesión iniciada (401 sin sesión; 403 para organizaciones y cuidadoras).

Devuelve `networkJob`, `startedAt`, `lastTickAt`, `lastTickOk`, `lastTickDeliveredNotices`, `ticks`, `failedTicks`, `intervalMinutes`, `minutesSinceLastTick`, `overdueNotices` y `healthy`.

`healthy` exige que la tarea esté encendida, que su última ejecución haya sido correcta hace 15 minutos o menos, y que no quede ningún aviso diferido cuya ventana ya pasó.

**Límites:**

- No es público.
- No lleva variables, secretos, direcciones ni datos personales.
- Lleva `Cache-Control: no-store`.
- No necesita migración.
- El estado vive en memoria del proceso, válido con una sola réplica (RR4 de N1).
- La variable sola no lo pone sano: hace falta una ejecución real.

Lo verifica `scripts/verifyNetworkJobStatusN5E.ts` (7/7), en los dos trabajos de CI. En el registro, `NETWORK_JOB_STARTED` aparece al arrancar.

## 5. Vigilancia (ya disponible, solo lectura)

| Señal | Fuente | Umbral |
| --- | --- | --- |
| Tarea viva y sana | `job-status` (`healthy`, `minutesSinceLastTick`) | `healthy: false` o más de 15 minutos sin ejecución |
| Avisos atrasados | `job-status.overdueNotices`; registro `NETWORK_DEFERRED_NOTICES_OVERDUE` | Cualquiera mayor que 0 tras una ventana |
| Entregas fallidas | Registro `Network deferred notices failed`, `failedTicks` | Cualquiera |
| Errores de la tarea | Registro `Network job failed` | Cualquiera |
| Una sola réplica | Inventario de Railway | Exactamente 1 |

Una alerta automática en Railway sería un recurso nuevo y requiere autorización. Mientras tanto, Central consulta el indicador después de cada ventana.

## 6. Simulacros (L4)

Están en `scripts/n5e/simulacrosMigracion.ts`, en un clúster PostgreSQL 18 aislado. P0 es la base equivalente a producción: migraciones de `main` más los datos ficticios de Care. Resultados en el apartado 8.

- **S1. Bloque.** Las 6 migraciones en un despliegue, con su duración; datos de Care idénticos; idempotente.
- **S2. Fallo inyectado al final de cada una de las 6.** Esa migración no deja nada y las anteriores quedan. El esquema es exactamente el del paso previo y los datos de Care no cambian. El reintento queda idéntico a S1.
- **S3. Proceso muerto (`kill -9`) a mitad de la 214.** No queda nada a medias, el candado se libera y el reintento termina completo.
- **S4. Dos despliegues a la vez.** El candado los ordena y el resultado es idéntico.
- **S5. Código de `main` con las 6 aplicadas** (la ventana del `preDeploy`) **y tras un despliegue parcial** (198–213). Inicia sesión, `/me` y avisos responden; una notificación de Care se guarda y no se difiere.
- **S6. Reversión con datos del escenario de L3.** Evidencia exportada con sha256 (13 conjuntos). Reversión ordinaria 216 → 212 correcta. La 198 con confirmación se niega sin dejar nada a medias. Frente a P0 solo quedan objetos de Network; los datos de Care son idénticos y la evidencia sigue en la base. El código de `main` funciona sobre ese estado.
- **S7. Passkeys (217).** Se aplica encima, sin dependencias de objetos; la guarda de la 216 se niega con la 217 aplicada y procede al revertirla.

## 7. Lista de acceso para cuidadoras en el piloto privado (evaluación, sin implementar)

**Hoy.** `SHIFT_BOARD` enciende Network para toda la plataforma. Las organizaciones del piloto se limitan con el producto `NETWORK` (lo asigna Central, con motivo) y la identidad verificada. Cualquier cuidadora con perfil profesional vería sus ofertas. El perfil profesional depende de `CAREGIVER_PROFILE_SIGNUP` (altas nuevas, hoy apagado) y de las cuentas que ya lo tengan.

| Opción | Qué limita | Cambio | Riesgos | Para quitarla |
| --- | --- | --- | --- | --- |
| A. Sin lista; altas cerradas (`CAREGIVER_PROFILE_SIGNUP` apagado) | Solo ven ofertas quienes ya tienen perfil profesional | Ninguno | No sirve si hay muchos perfiles existentes; no permite elegir cuáles | Nada que quitar |
| B. Lista de cuidadoras invitadas (tabla nueva y comprobación en `app_network_require_caregiver`) | Exactamente las invitadas por Central | Migración 218 o posterior, funciones, pantalla en Central, pruebas | Es una funcionalidad nueva (hoy congelada); se gestionan datos de quién está invitado; hay que retirarla al abrir | Una migración de retirada |
| C. Ofertas visibles solo para cuidadoras ya vinculadas a las organizaciones del piloto | El círculo de cada organización | Cambia la regla de búsqueda de 198 | Contradice el propósito de Network (encontrar personal nuevo) | Revertir la regla |

**Recomendación para decidir.** Primero, medir cuántos perfiles profesionales hay hoy en producción (lo hace la Auditoría Maestra o Rafa, en modo lectura). Si son pocos y conocidos, la opción A basta para el piloto. Si no, la opción B, como fase aparte con su propia autorización, revisión y migración.

## 8. Requisitos legales y condiciones de apertura (lista para validar con un abogado en Puerto Rico)

No es asesoría legal: solo reúne lo registrado en N1 (RR3, RR5 y RR6), N5P y N5E.

**Antes de la apertura privada:**

- [ ] Opinión legal escrita sobre la Ley 417-1947 (agencias de empleo) aplicada a Network.
- [ ] Textos de Network y consentimiento `NETWORK_APPLICATIONS` publicados y versionados (la regla 196 exige un documento aprobado y publicado), con la aceptación registrada.
- [ ] Aviso de privacidad que explique los riesgos residuales de inferencia temporal (`PRIVACIDAD_HORAS_REPORTES.md`), sin prometer anonimato absoluto en ningún texto (condición 4).
- [ ] Política de conservación de reportes y evidencia, con acceso restringido.
- [ ] Procedimiento de Central con tiempos de respuesta: retenciones vencidas, reportes, moderación (RR5 y RR6).
- [ ] Procedimiento de incidentes: quién pausa Network (interruptor y producto) y cómo se avisa.
- [ ] Canal de soporte para las organizaciones y cuidadoras del piloto.
- [ ] Una sola réplica del backend, o un limitador compartido (RR4).
- [ ] 1 a 3 organizaciones invitadas y verificadas, una duración acotada (por ejemplo, 30 días), una revisión semanal del apartado 5 y un criterio de pausa escrito.
- [ ] Decisión sobre la lista de cuidadoras (apartado 7).

**Antes de la apertura comercial (solo se enumeran):**

- piloto cerrado sin incidentes graves;
- pruebas en dispositivos reales aprobadas (VoiceOver, TalkBack, Safari iOS);
- precios y facturación de Network definidos y autorizados;
- capacidad de Central para el volumen esperado;
- revisión legal final.

## 9. Resultados (16-dic-2026, datos ficticios)

**CI y pruebas del backend:**

- Vitest sin duplicados compilados: de 1175 a 1150 pruebas, con los 192 archivos fuente.
- CI oficial, trabajo `validate-backend-pg18` (PostgreSQL 18, la versión de producción): completo en verde sobre `f849510`.
- CI oficial, trabajo `validate-backend` (PostgreSQL 16): falla **solo** el verificador de la 198, y únicamente por PostgreSQL 16 (ver «Hallazgo» abajo).

**Pruebas contra el backend real local** (`scripts/n5e/servidorE2E.ts` y `frontend-v23/scripts/n5e-real`):

- Flujos de Network F1–F10: 10/10.
- Regresión de Care R1–R8: 8/8. Incluye autenticación, permisos, SmartMatch, Wallet, hogares, Familia, notificaciones y MFA obligatorio (inscripción con código por correo y app, y nuevo inicio de sesión).
- Recorrido de 12 cuentas y 90 pantallas: ninguna respuesta de 400 o más no prevista y ningún error de consola. Los 404 previstos son los del módulo de contratos apagado y de los turnos sin lugar de servicio.

**Simulacros S1–S7:** 40/40. Tras la revisión independiente incluyen además:

- la reversión desde el estado parcial (S5c);
- la entrega única del aviso pendiente al revertir la 216 (S6b2);
- un delta de esquema explícito por nombre (S6d);
- Passkeys fijada en `d02ce85`.

El bloque de 6 migraciones tardó entre 121 y 173 ms con el volumen ficticio (en producción, medir en el entorno aislado).

**Indicador `job-status`:** 8/8. Tras la revisión:

- una entrega fallida cuenta como ejecución fallida;
- hay un margen de 10 minutos tras cada ventana;
- se añade la prueba J6.

Matriz de autorización: 114/114.

**Revisión independiente (L7):** aprobada con observaciones. Confirmó A (PostgreSQL 16 y 17) y B (la 198 no se puede revertir tras la 216). Sus observaciones quedaron así:

- corregidas: la estrategia de Passkeys, la versión 18, la evidencia sin commit, los huecos de los simulacros, las aserciones débiles, el indicador y el bloqueo de salidas del servidor E2E;
- pendientes de decisión: el trabajo con PostgreSQL 16 y las guardas de Network.

**Hallazgo: PostgreSQL 16 y el disparador diferido de la 213.**

- `app_network_decision_audit_required` es un disparador de restricción diferido y no es `SECURITY DEFINER`.
- PostgreSQL 18 cambió el rol con el que se ejecutan los disparadores diferidos ([notas de la versión 18](https://www.postgresql.org/docs/release/18/)): desde la 18 lo hace el rol que los encoló; hasta la 17, el que confirma. Afecta a PostgreSQL 16 y 17.
- En PostgreSQL 16 y 17, al confirmar, `app_runtime` no puede leer `network_events`, y Central recibe un 500 al cambiar ajustes, revisar reportes o actuar sobre ofertas. En 18 funciona.
- En la CI oficial, el trabajo con PostgreSQL 16 (`validate-backend`, comprobación requerida) queda en rojo en ese paso y los 10 pasos siguientes no corren en 16; sí corren en el trabajo con 18.
- Reproducido en local: falla en 16; con `ALTER FUNCTION … SECURITY DEFINER` en una base desechable, funciona.
- No se cambió: exige una migración nueva (218 o superior, tras Passkeys) o retirar PostgreSQL 16 de la CI. Las dos cosas necesitan autorización.

**Observaciones anteriores a Network.** Una cuenta con membresía sin rol, una familia sin relación activa o una cuidadora sin ficha de trabajadora vuelve a `/login` sin ningún mensaje.
