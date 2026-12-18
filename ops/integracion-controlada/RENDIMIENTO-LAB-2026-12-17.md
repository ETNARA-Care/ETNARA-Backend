# Pruebas de rendimiento en laboratorio local — 40, 100 y 250 usuarios (17/18-dic-2026)

Autorización de Rafa (17-dic, 21:44 AST): preparar y ejecutar pruebas **locales** con 40, 100 y 250 usuarios
simultáneos, **sin gastos**, simulando cuidadores, familiares y administradores de distintas agencias. Se pidió:

- verificar aislamiento, estabilidad, tiempos, CPU, memoria, conexiones y consultas lentas;
- comparar main con el PR #357;
- documentar los recursos del laboratorio;
- detenerse ante fuga, caída o saturación significativa.

**Lo que se respetó:**
- Nada contra producción: los scripts rechazan direcciones que no sean locales.
- Sin infraestructura nueva ni gasto.
- Ningún merge ni despliegue.
- PR #357 congelado: se ejecutó tal cual, en 511329c, con el árbol limpio.
- Sin datos reales: todo es sintético («Agencia Lab NN», direcciones `@lab.invalid`).

> **Estos resultados NO son la capacidad de producción.**
>
> - Es una máquina de 2 núcleos en la que la base de datos, el backend y el generador de carga comparten CPU.
> - Las cifras sirven para **comparar versiones y encontrar cuellos de botella**, no para prometer un número de
>   usuarios.
> - Ver §2 y §8.

## 1. Resultado en una página

| | 40 usuarios | 100 usuarios | 250 usuarios |
|---|---|---|---|
| Errores (5xx, conexión) | 0 % | 0 % | 0 % |
| Fugas entre agencias o residentes | 0 | 0 | 0 |
| Sondeos a otra agencia denegados (403) | 45/45 · 60/60 | 207/207 · 222/222 | 142/142 · 114/114 |
| 429 inesperados | 0 | 0 | 0 |
| Lecturas p95 (main · #357) | 753 · 724 ms | 783 · 812 ms | 6 219 · 7 398 ms |
| Escrituras p95 (main · #357) | 110 · 100 ms | 194 · 222 ms | 5 076 · 6 426 ms |
| CPU de la máquina (media · máx.) | 18 % · 49 % | 43 % · 93 % | 80 % · **100 %** |
| Conexiones del pool en uso (máx. de 10) | 5 | 10 | 10 (casi siempre) |
| Criterio del plan (lecturas p95 ≤ 300 ms) | **No cumple** | **No cumple** | **No cumple: saturado** |
| Criterio del plan (escrituras p95 ≤ 500 ms) | Cumple | Cumple | No cumple |

**Conclusiones:**

1. **Aislamiento y estabilidad: correctos en todos los niveles y en las dos versiones.**
   - Se revisaron 44 677 respuestas, contando las repeticiones. Ninguna contenía datos de otra organización, ni datos de un residente ajeno
     en el caso de la familia.
   - Todos los sondeos a otra agencia recibieron 403.
   - Hubo 0 errores del servidor, 0 errores de base de datos y 0 esperas por bloqueo, sin caídas ni reinicios.
2. **El cuello de botella es la CPU de Postgres, no el backend.**
   - A 100 usuarios, Postgres usa ~1,3 núcleos (p95) y Node ~6 %.
   - A 250 la máquina llega al 100 %; el rendimiento se queda en ~12 peticiones/s y las respuestas tardan segundos.
   - Se detuvo el nivel 250 por **saturación significativa**, como se pidió, a los ~8 minutos (rampa completa y ~3 min
     con 250).
3. **Dos pantallas de administración fallan el criterio ya con 40 usuarios:**
   - la lista de turnos (`GET /organizations/:id/shifts`, mediana 1,3 s);
   - el centro de operaciones (`GET …/operations/center`, 0,8 s).

   Sin ellas, las lecturas de cuidadores y familias están dentro del criterio a 40 y 100.
4. **PR #357 frente a main: sin diferencia significativa.**
   - Las diferencias quedan dentro de la variación de una repetición a otra:
     - #357 frente a main: lecturas p95 entre −4 % y +4 %; escrituras p95 entre −9 % y +14 %;
     - main repetido a 40 y 100: lecturas p95 entre −7 % y +2 %; escrituras p95 entre −22 % y −4 %.
   - El aumento de la p95 de lecturas a 250 en #357 (+19 %) ocurre en plena saturación, donde la variación es mayor.
     No se considera concluyente.
   - #357 no introduce ni corrige el cuello de botella principal (§5).

## 2. Laboratorio (para no confundirlo con producción)

| Elemento | Laboratorio | Producción (para comparar; no se consultó) |
|---|---|---|
| Máquina | 1 VM, **2 vCPU** Intel Xeon 2,1 GHz, 8 GB de RAM, Ubuntu 24.04 | Railway; recursos de servicio y base distintos y separados |
| Reparto | Postgres, backend y k6 **en la misma máquina** (k6 ≤ 6 % de CPU) | Base y backend en servicios separados; usuarios por Internet |
| Postgres | **16.15** local, `shared_buffers` 128 MB, `work_mem` 4 MB, configuración por defecto | **18** gestionado por Railway |
| Backend | Igual que en producción: `tsx src/index.ts`, `NODE_ENV=production`, `PGPOOL_MAX=10`, rol `app_runtime` con RLS y sin bypass | Igual |
| Red | Loopback (sin latencia) | Internet + Cloudflare: más latencia por petición |
| Datos | 10 agencias × (25 residentes, 15 cuidadores, 8 familiares, 5 administradores) = 280 usuarios; 30 días de historial: 4 650 turnos, 13 500 eventos de cuidado, 1 600 mensajes | Otro volumen; las listas sin paginar crecen con el historial |
| Extras | `pg_stat_statements` y registro de consultas de más de 500 ms (solo en el laboratorio) | — |

Por eso, cifras como «12 peticiones/s» o «se satura hacia 100–150 usuarios» describen **esta máquina**. En producción la
base no comparte CPU con el backend ni con el generador de carga y puede tener otro tamaño. A la vez, el historial
crece y hay latencia de red. El punto de saturación real solo se mediría en un entorno equivalente (plan §6, con
autorización y coste).

## 3. Método

- **Herramientas:** PR borrador #366, rama `claude/perf-lab-local`, commit `af9d4cc`. Solo añade `perf/`; no toca la
  aplicación.
  - Bases nuevas para cada versión, con el bootstrap de esa versión (main `f997034`, #357 `511329c`) y la misma siembra
    sintética.
- **Mezcla de usuarios:** 55 % cuidadores, 25 % familia, 20 % administración. Las 10 agencias participan desde el nivel
  40, y cada usuario virtual es una cuenta distinta.
- **Recorridos** (las mismas rutas que llama la app), con 5–20 s de pausa entre acciones:
  - **cuidador:** `/me`, mis turnos, turno, eventos del turno, **registrar evento**, conversaciones, notificaciones;
  - **familia:** mis residentes, línea de tiempo, turnos, conversaciones, mensajes, **enviar mensaje** (30 %),
    notificaciones;
  - **administración:** centro de operaciones, residentes, turnos, incidentes, observaciones, personal,
    conversaciones.
- **Inicio de sesión:** real (`POST /auth/login`). Cada usuario virtual sale de una IP de loopback distinta (50 en
  total), así que el límite de 50 por IP en 15 minutos se aplica sin saltárselo.
- **Aislamiento:**
  - en cada respuesta, cualquier `organization_id`/`organizationId` distinto de la agencia del usuario cuenta como
    fuga;
  - para familia, también cualquier residente al que no esté vinculada;
  - además, el 5 % de las iteraciones sondea tres rutas de otra agencia y exige 403 o 404;
  - una sola fuga detendría la prueba.
- **Rampa:**
  - 40: 2 min de subida y 10 min sostenidos;
  - 100: 3 min y 15 min;
  - 250: 5 min y 15 min, pero se detuvo a los ~8 min por saturación, en las dos versiones en el mismo punto
    (96 muestras).
- **Medición:**
  - k6 da los tiempos por ruta;
  - `sampler.py` registra cada 5 s la CPU y la memoria de cada proceso y las conexiones `app_runtime`;
  - `pg_stat_statements` da las consultas.
- **Repetición:** main a 40 y 100 se ejecutó dos veces (`main-*` y `main-r-*`). La primera se muestreó con una versión
  del muestreador que contaba mal la CPU de Postgres (conexiones que se cierran restaban). Se corrigió y se repitió.
  Las latencias de ambas coinciden (p95 de lecturas: 735/753 ms y 846/783 ms), lo que sirve de control de
  reproducibilidad. Para CPU vale solo `main-r-*`.

## 4. Resultados por ruta (mediana · p95 en ms)

**40 usuarios** (main `main-r-40` · #357):

| Ruta | main mediana | main p95 | #357 mediana | #357 p95 |
|---|---|---|---|---|
| Lista de turnos (administración) | 1 273 | 1 416 | 1 233 | 1 525 |
| Centro de operaciones | 762 | 848 | 734 | 846 |
| Turnos del residente (familia) | 287 | 368 | 287 | 342 |
| Residentes (administración) | 156 | 188 | 152 | 173 |
| El resto (14 rutas) | ≤ 120 | ≤ 300 | ≤ 120 | ≤ 300 |

**100 y 250 usuarios:** tablas completas en `rendimiento-lab-2026-12-17/rutas-100.md` y `rutas-250.md`.
- A 100, las mismas cuatro rutas encabezan la lista. Los eventos del turno suben a 185/455 ms porque la lista crece con
  cada registro.
- A 250, todas las rutas pasan de segundos: es efecto de la saturación, no de cada ruta en particular.

## 5. Por qué: diagnóstico (sin cambios; solo recomendaciones)

1. **Las políticas RLS evalúan `app_is_org_manager()` fila por fila.**
   - En 19 minutos a 100 usuarios se llamó **509 000 veces** (0,83 ms de media) y es la primera partida de tiempo en
     `pg_stat_statements`.
   - **108 políticas en 78 tablas** (turnos, asignaciones, eventos de cuidado, residentes…) la llaman directamente.
     Es igual en main y en #357.
   - La función es `STABLE SECURITY DEFINER`, así que Postgres no la reduce a una sola evaluación por consulta.
   - *Recomendación:* reescribir esas políticas como `(SELECT app_is_org_manager())` (patrón estándar para que se
     evalúe una vez por consulta), con migración nueva, pruebas RLS completas y medición antes y después. Afecta a la
     autorización, así que va en su propio PR auditado.
2. **La lista de turnos de administración no tiene paginación ni rango.**
   - La app la llama sin `dateFrom`/`dateTo` y recibe **todos** los turnos de la agencia: 465 con 30 días de
     historial, 246 KB.
   - Cada fila evalúa subconsultas y funciones. Media de 1,7 s en base de datos con 100 usuarios.
   - Empeora con cada día de historial.
   - *Recomendación:* rango por defecto (p. ej. de −7 a +14 días) o paginación en backend y frontend.
3. **Centro de operaciones** (`buildOperationsCenter`, `operations.service.ts`): su consulta de turnos tarda ~1 s de
   media en base de datos con 100 usuarios. Hay que revisar sus subconsultas por fila después de 1).
4. **Comprobación de asignación del cuidador** (`app_worker_has_shift_assignment`): 16 700 llamadas a 8,7 ms. Hay que
   revisarla junto con 1).
5. **El pool de 10 conexiones no es la causa.** Se llena porque cada consulta tarda; la CPU ya está agotada.
   Subir `PGPOOL_MAX` antes de corregir 1) y 2) no ayudaría y podría empeorar la contención.

Las cifras salen de `top_total.tsv` de cada nivel. `pg_stat_statements` con `track=all` incluye llamadas anidadas, así
que los totales se solapan: sirven para ordenar las causas, no para sumarlas.

## 6. Observaciones encontradas de paso

- **Un 500 sin registro.** `POST /organizations/:id/shifts/:id/care-events` responde 500 `INTERNAL_ERROR` sin
  escribir nada en el registro del servidor ni dar `errorId`. Lo descubrí porque mi primera siembra dejó la asignación
  en `pending` y la política RLS lo rechazó: el motivo solo apareció en el registro de Postgres. En producción, un
  fallo así sería invisible en Railway. *Recomendación:* usar `respondInternalError` en esas rutas.
- **Siembra demo, por verificar.** `scripts/seedDemo.ts` crea la asignación demo sin `response_status`, que queda
  `pending` por defecto, mientras que esa política RLS exige `accepted`. No lo he comprobado en producción, que no se
  consultó. Si el demo usara esa asignación, la cuidadora demo no podría registrar eventos.
- **Memoria del backend.** Sube de ~225 MB a ~305 MB en el nivel 40 y se estabiliza. A 250 llega a ~400 MB. No es
  evidencia de fuga, pero en 8 minutos no se puede descartar. Haría falta una prueba larga (p. ej. 2 h a 40 usuarios).

## 7. Criterios de parada

- Ninguno de los criterios automáticos se activó: errores > 2 %, cualquier fuga.
- Los dos niveles de 250 se detuvieron a mano por **saturación significativa** y sostenida, según la instrucción:
  - main: CPU de la máquina ≥ 98 % en 55 de 96 muestras;
  - #357: CPU ≥ 98 % en 59 de 97 muestras;
  - en ambos, el pool con 8–10 conexiones activas.
- Quedó constancia en `STOPPED` de cada uno.

## 8. Límites de esta evidencia

- Laboratorio de 2 núcleos compartidos (§2). No es la capacidad de producción.
- Postgres 16 en el laboratorio frente a 18 en producción, con configuración por defecto.
- Sin latencia de red, sin Cloudflare y sin Resend, push, fotos ni mapas: están fuera de alcance, según el plan.
- Volumen de datos pequeño (30 días). Las listas sin paginar serán más lentas con más historial.
- Pocas repeticiones: una por nivel y versión, más la repetición de main a 40 y 100.

## 9. Evidencia verificable

Carpeta `rendimiento-lab-2026-12-17/`, una subcarpeta por nivel. Cada una contiene:
- `summary.json` (k6 completo);
- `resources.csv` (muestras cada 5 s);
- `top_total.tsv` y `slowest_mean.tsv` (consultas);
- `started`, `ended` y `k6_exit`;
- los recuentos de consultas de más de 500 ms y de errores de Postgres;
- `STOPPED`, donde aplica.

Además: `resumen-niveles.txt`, `rutas-*.md`, `run-all.log` y `SHA256SUMS`.

- **Reproducir:** rama `claude/perf-lab-local` (`af9d4cc`), `perf/README.md` y `perf/run-all.sh`.
- **Requisitos:** Postgres local con `pg_stat_statements` y k6 v1.4.2 (sha256 del paquete en el README).
- **No contiene:** datos personales, contraseñas, tokens ni URLs privadas. Se comprobó que la contraseña de laboratorio
  y la del rol no aparecen en ningún resultado. La lista de usuarios sintéticos no se incluye; se regenera con la
  siembra.

## 10. Pasos siguientes propuestos (cada uno requiere autorización)

1. GPT y DUET revisan este informe y la evidencia.
2. PR para 1) (políticas RLS con `(SELECT …)`) y otro para 2) (rango o paginación en la lista de turnos), con medición
   antes y después en este mismo laboratorio.
3. Registrar el 500 de eventos de cuidado (§6) y revisar la siembra demo.
4. Prueba larga de memoria (2 h a 40 usuarios, en el laboratorio).
5. Solo después: decidir si medir 500 usuarios en un entorno aislado (plan §6, con coste).
