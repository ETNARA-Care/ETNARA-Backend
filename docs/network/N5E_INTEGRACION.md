# N5E · Integración, validación y apertura privada de ETNARA Network

Autorizado por Rafa el 16-dic-2026 a las 10:08 AST. El alcance son solo las etapas L1–L7 y G1.

Lo que N5E **no** hace:

- fusionar a `main` ni desplegar;
- cambiar Railway, Cloudflare, producción ni staging;
- crear, eliminar o restaurar respaldos;
- encender interruptores;
- aplicar o descartar los 2 cambios pendientes del servicio de respaldo;
- tocar las ramas congeladas.

Este documento es la guía para el despliegue y la reversión **cuando se autoricen**. Las cifras de los apartados 6, 9 y 10 se obtuvieron en local, con datos ficticios.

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

**Migraciones del bloque:** 198, 212, 213, 214, 215, 216 y **218** (compatibilidad de la 213 con PostgreSQL 16 y 17; apartado 9).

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

## 3. Procedimiento de recuperación

Orden de preferencia, de la opción más segura a la más invasiva. Cada paso en producción requiere autorización expresa de Rafa.

### 3.1 Primero: revertir el código y conservar el esquema

1. Apagar los interruptores de Network (`SHIFT_BOARD`; si hace falta, el producto `NETWORK` de las organizaciones).
2. Volver a desplegar el código de `main` anterior: reversión del PR en GitHub y despliegue normal.
3. **Dejar todas las migraciones aplicadas** (198, 212–216, 218), con la evidencia dentro de la base.

Funciona en todos los estados ensayados:

| Estado de la base | Simulacro |
| --- | --- |
| Las 7 de Network aplicadas | S5 |
| Despliegue parcial (198–213) | S5b |
| Con el esquema completo de Network y 217, 220 y 228 aplicadas (producción hoy) | S6c-PROD, S7e |
| Tras la reversión ordinaria del esquema (solo laboratorio) | S6h-LAB |

No toca la evidencia ni Passkeys. **Es la única recuperación permitida si la 217 ya está en producción.**

### 3.2 Solo si es necesario y seguro: reversión ordinaria del esquema

> **Hoy no es aplicable en producción (24-dic).** `main` ya contiene la 217 (Passkeys), la 220 (RLS) y la 228 (formulario de demostración). Con ellas aplicadas, la reversión de la 216 se niega sin cambiar nada (S6b-PROD), y la 217 nunca se revierte (decisión de Rafa, 16-dic 19:23). Revertirla borraría las llaves de acceso, y revertir la 228, las solicitudes de demostración. La recuperación permitida es la del **código** (3.1; S6c-PROD y S7e). Lo que sigue describe la reversión **histórica de laboratorio** (S6-LAB): en un clon desechable se revierten antes 228 → 220 → 217, y después la cadena de Network.

Requisitos: la 217 y cualquier migración posterior a la 216 **no** deben estar aplicadas (salvo la 218, que es de Network). El código anterior ya debe estar desplegado.

Una a la vez: `ops/218…` → `216…` → `215` → `214` → `213` → `212`.

- La 218 solo devuelve la comprobación de auditoría a INVOKER. En PostgreSQL 18 no cambia nada.
- Cada guion de 212–216 se niega si queda aplicada una migración posterior, y **conserva la evidencia y su protección**: decisiones, eventos, reportes, la cola de avisos y el historial de la organización.
- La reversión de la 216 entrega en el acto los avisos pendientes, una sola vez (S6b2). Hacerla justo después de una ventana (07:00 o 17:00).

**Antes de revertir, preservar la evidencia fuera de la base:**

- exportar a CSV cada tabla de Network, sus avisos (`notifications` `NETWORK_%`) y el documento legal `NETWORK_APPLICATIONS`;
- guardar un manifiesto con el sha256 de cada archivo, con permisos 600 y acceso restringido;
- conservar el respaldo de volumen;
- no borrar nunca el texto original de los reportes.

### 3.3 No disponible: borrar Network (la 198)

La 198 ya no se puede revertir una vez aplicada la 216, haya datos o no. Su guion (escrito antes) no puede borrar `network_offers` mientras exista la cola de avisos de la 216, que la referencia por FK. Falla **entero, sin cambiar nada** (S6c), incluso con `etnara.rollback_198_confirm`; su comentario («con la confirmación se borra todo») ya no describe la realidad.

Borrar la evidencia exige autorización expresa, respaldo previo y un procedimiento aparte, como prevé la 212. Ese procedimiento no existe y no se preparó.

### 3.4 Passkeys (217) y otras correcciones de seguridad

- **Nunca** se revierte la 217 ni se eliminan credenciales de autenticación para facilitar una reversión de Network (decisión de Rafa, 16-dic, 19:23). Su guion borra las llaves inscritas y el registro de seguridad.
- Passkeys y cualquier corrección de seguridad pueden ir **antes** que Network.
- **Dependencias** (S7):
  - la 217 se aplica sin errores encima de Network;
  - ningún objeto de Passkeys depende de Network;
  - la 218 queda en vigor tanto si la 217 va antes como después (S7c y S7f).
- **La única relación entre ambas** es la guarda por número de la reversión de la 216 (217 o superior). Con la 217 aplicada, solo vale 3.1.
- Cambiar esas guardas para que comprueben solo migraciones de Network exigiría autorización adicional y revisión. **No se cambió.** Consulta pendiente en el #358.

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
- **S6 (actualizado el 24-dic sobre `main` `82fc79b`).** Con datos del escenario de L3 y evidencia exportada con sha256.
  - **S6-PROD:** con 217, 220 y 228 aplicadas, la reversión de la 216 se niega sin cambiar el esquema ni los datos de Care o de Network. El código de `main` funciona sobre el esquema completo, y esa es la recuperación permitida.
  - **S6-LAB:** en un clon, tras revertir 228 → 220 → 217 solo ahí, la cadena 218 → 212 termina y la 216 entrega el aviso pendiente una vez. Después se reaplican 217, 220 y 228; la 198 con confirmación se niega sin dejar nada a medias. Frente a P0 solo difieren objetos de Network. Los datos de Care no cambian, salvo el aviso; las tablas de 217 y 228 quedan vacías, que es por lo que esto no se hace en producción.
- **S6 (versión del 16-dic, sin 217 en `main`). Reversión con datos del escenario de L3.** Evidencia exportada con sha256 (13 conjuntos). Reversión ordinaria 216 → 212 correcta. La 198 con confirmación se niega sin dejar nada a medias. Frente a P0 solo quedan objetos de Network; los datos de Care son idénticos y la evidencia sigue en la base. El código de `main` funciona sobre ese estado.
- **S7. Passkeys (217 de `main`).** Ya está en P0, con una llave y un dispositivo de confianza ficticios. Network se aplica encima sin errores, la 218 queda en vigor y los datos de Passkeys no cambian. No hay dependencias de objetos. La reversión del esquema de Network se niega y el código de `main` funciona. En laboratorio, el orden histórico (Network primero, 217, 220 y 228 después) también funciona.
- **P0a (24-dic).** P0 tiene exactamente las migraciones de `main` (mismos archivos y contenido), incluidas 217, 220 y 228. Resultado: **47/47** (`docs/network/evidencias/N5E_SIMULACROS_2026-12-24.json`).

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

## 9. Migración 218: disparador de auditoría de la 213 compatible con PostgreSQL 16, 17 y 18

**Problema.**

- `network_events_decision_audit_required` (213) es un disparador de restricción **diferido**.
- Hasta PostgreSQL 17, los disparadores diferidos se ejecutan con el rol que **confirma** la transacción (`app_runtime`), que no puede leer `network_events`. Toda acción de Central falla con un 500.
- Desde PostgreSQL 18 ([notas de la versión](https://www.postgresql.org/docs/release/18/)), se ejecutan con el rol que **encoló** el disparador. Ese rol es `postgres`, porque el evento lo inserta una función `SECURITY DEFINER` suya.
- Reproducido el 16-dic con la misma prueba mínima: falla en 16.15 y 17.12; funciona en 18.7.

**Corrección (`migrations/218_network_disparador_auditoria_pg16.sql`, aditiva).**

- La función del disparador pasa a `SECURITY DEFINER`, con `search_path = pg_catalog, public` y sin `EXECUTE` para `PUBLIC` ni `app_runtime`.
- Antes de cambiar nada, la migración comprueba que:
  - la función es la de la 213;
  - su propietario es el de `network_events`;
  - el disparador sigue diferido.
- Al final comprueba el resultado.
- No modifica la 213 ni ninguna migración congelada, y no toca objetos de MFA ni Passkeys.
- Reversión: `ops/218_network_disparador_auditoria_pg16.rollback.sql`.
- La comprobación previa exige el cuerpo **exacto** de la 213 (md5). Si en algún entorno difiriera, aunque fuera por los finales de línea, el `preDeploy` se detendría en la 218 sin cambiar nada. Es intencionado: falla de forma segura.

**Evaluación de menor privilegio:**

| Opción | Privilegio que añade | Problema | Decisión |
| --- | --- | --- | --- |
| `SECURITY DEFINER` en la función del disparador | Ninguno nuevo: la función se ejecuta en 16 y 17 con el mismo rol con el que ya se ejecuta hoy en 18 | — | **Elegida** |
| `GRANT SELECT` de las dos tablas a `app_runtime` | Lectura directa de eventos y decisiones de Network para toda la aplicación | Amplía el acceso; las políticas RLS dependerían solo del contexto | Descartada |
| Un rol propio, sin inicio de sesión, dueño de la función | Un rol nuevo de clúster | Con RLS forzada y políticas solo para `app_runtime`, ese rol no vería filas y la regla fallaría siempre; harían falta políticas nuevas | Descartada |
| Disparador no diferido | — | Rompe la regla: la decisión se inserta después del evento en la misma transacción | Descartada |

**Propietario y RLS.** El propietario de la función es el rol de migraciones: `postgres`, superusuario, en todas las pruebas; en producción, quien sea dueño de `network_events`. La migración se niega si la función y `network_events` no tienen el mismo dueño (no comprueba que sea superusuario). Como superusuario, sus lecturas no pasan por la RLS, **exactamente igual que hoy en PostgreSQL 18**: allí el disparador ya se ejecuta como `postgres`, porque lo encola una función `SECURITY DEFINER` de `postgres`. Tampoco cambia quién controla la fila `NEW`: solo funciones `SECURITY DEFINER` de `postgres` pueden insertar en `network_events`. Passkeys (217) usa el mismo patrón en su disparador. Si una migración futura redefiniera la función con `CREATE OR REPLACE` sin `SECURITY DEFINER`, volvería a INVOKER; el verificador lo detecta en la CI con PostgreSQL 16 (T1, T3).

**Por qué no hay escalamiento (verificador `scripts/verifyNetworkAuditTrigger218.ts`, 8/8 en PostgreSQL 16, 17 y 18; T1–T6, T7a y T7b):**

- **No invocable:** nadie puede llamar a la función fuera de un disparador. `app_runtime` no tiene `EXECUTE` y el propio propietario recibe error si la llama directamente.
- **No expone datos:** su cuerpo solo cuenta filas por claves del evento recién insertado, y solo devuelve `NULL` o lanza `NETWORK_AUDIT_REQUIRED`.
- **Permisos intactos:** `app_runtime` sigue sin privilegios sobre `network_events` y `network_admin_decisions`; la RLS de ambas sigue forzada, con su política.
- **La regla se mantiene:** un evento de Central sin su decisión con motivo se sigue rechazando al confirmar.
- **Aislamiento:** sin contexto de Central, la acción de Central se rechaza.
- **Reversión e idempotencia:** la reversión vuelve a INVOKER y reaplicar la 218 deja el mismo estado.
- **Control negativo (T7a):** con la 218 revertida, la misma acción de Central como `app_runtime` falla con «permission denied» en PostgreSQL 16 y 17 (y funciona en 18). Demuestra que el verificador detecta la falta de la 218 y que la corrección es la que lo resuelve.

## 10. Resultados (16-dic-2026, datos ficticios; la 218 en el apartado 9)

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

## 11. Integración de laboratorio con la foto de perfil (219) y R5 corregido (229), 28-dic-2026

Autorizado por Rafa el 28-dic-2026 a las 07:16 AST, **solo en laboratorio**. Nada de esto se fusiona ni se despliega. Los commits congelados no se tocan: #386 `6ef166c`, #365 `10df2aa`, #359 `89d073b`, R5 original `bf96e19` (`fb39e945…`) y su corrección `ab6737a`.

**Rama.** `lab/integracion-network-foto219-r5-2026-12-28`, sobre `main` `0d83bfe` (con #385 ya fusionado):

1. Fusión de #386. Un conflicto en la CI, resuelto por unión. El trabajo `validate-backend-pg18` recibe los pasos que `main` añadió después de `82fc79b`: DUET-N-001, R07-RESTO, las reversiones 221, 227 y 223, y las líneas de siembra 223, 224 y 225. La siembra de PG18 sigue sin ejecutar la 210 y la 200: esa diferencia ya existía en `6ef166c`, tal como la revisó GPT.
2. Fusión de #365. Seis conflictos previstos:
   - `src/app.ts`: la línea de `main` más `profilePhotoRoutes` después de `networkRoutes`.
   - Verificadores 212–216: al revertir, primero las 217+ y después la 219; al reaplicar, primero la 219 y después las 217+.
3. R5 original (`cherry-pick` de `bf96e19`), sin conflictos.
4. R5 corregido (`cherry-pick` de `ab6737a`). Conflictos solo en los verificadores 212–216:
   - La pausa de la 229 va antes de revertir las 217+.
   - En las cadenas de cierre, las 217+ vuelven en seguida tras revertir la 216, como en #386, porque la sesión de Central depende de la 217 (P12a). La excepción es la 229: depende de la 219 y vuelve con `applyPendingMigrations`.
   - El ayudante `scripts/lib/laterThan216Migrations.ts` sigue idéntico a `6ef166c`.

**Bloque del despliegue.** Son nueve migraciones, en el orden del ejecutor: 198, 212, 213, 214, 215, 216, 218, 219 y 229. La 219 da de alta el interruptor `CAREGIVER_PROFILE_PHOTO` **apagado**. Ninguna otra fila de `platform_feature_switches` cambia.

**Recuperación.** No cambia lo que dice el apartado 3: en producción, la única recuperación permitida es la del código. Lo nuevo es esto:

- La reversión de la 216 también se niega por la 219 y la 229, ambas posteriores a la 216.
- La reversión de la 229 exige que la pausa de mantenimiento de las fotos esté activa.
- Con la 219 aplicada, la 198 con confirmación también se niega: `network_application_photo_shares` depende de `network_applications`.

**Simulacros N5E adaptados.** Los cambios respecto a la versión de #386:

- P0 es `main` sin ninguna de las nueve migraciones del bloque.
- S6-LAB pausa la 229, revierte la 219 y todas las 217+ ajenas a Network (de la 229 a la 217), y la lista esperada se lee de `schema_migrations`.
- S6c se comprueba en dos momentos: sin la 219 y con ella.
- S6e compara con un clon de control. La reversión de Network no cambia nada de Care, salvo el aviso que entrega la 216. Lo único que cambia en el control es `trusted_devices`, que vacía la reversión de la 217, solo en laboratorio.

| Servidor | N5E | CI local completa (pasos del workflow) |
| --- | --- | --- |
| PostgreSQL 16.15 | 54/54 | `validate-backend`: 172/172 |
| PostgreSQL 18.7 | 54/54 | `validate-backend-pg18` y `passkeys-pg18`: en el informe de entrega |

El detalle está en `docs/network/evidencias/N5E_SIMULACROS_2026-12-28.json`.
