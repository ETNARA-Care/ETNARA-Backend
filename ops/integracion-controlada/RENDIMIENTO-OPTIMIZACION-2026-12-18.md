# Optimización controlada de rendimiento: PR A (RLS) y PR B (paginación de turnos)

Informe comparativo · laboratorio local · 18-dic-2026.

Autorización de Rafa (18-dic, 07:29 y 07:33 AST): preparar dos PR independientes en borrador y medir, solo en el
laboratorio local, cuatro escenarios (A, B, C y D) con 40, 100 y 250 usuarios.

**Restricciones que se respetaron:**
- Nada en producción ni en Railway; no se tocaron ETNARA Network ni Connect.
- El PR #357 sigue congelado.
- No se modificaron contratos ni controles de autorización funcional.
- Sin gastos, merges ni despliegues; sin desactivar hooks ni CI.

> **Antes de cualquier integración se necesita la revisión independiente de GPT y DUET.**
>
> Estos resultados vienen de una máquina de 2 vCPU en la que la base de datos, el backend y el generador de carga
> comparten CPU. Sirven para comparar escenarios en igualdad de condiciones; **no son la capacidad de producción**.
> Detalles del laboratorio: `RENDIMIENTO-LAB-2026-12-17.md`, §2.

## 1. Resumen

| | A · main | B · solo RLS | C · solo paginación | D · ambas |
|---|---|---|---|---|
| Lecturas p95 con 40 usuarios (rep. 1 · rep. 2) | 641 · 602 ms | 603 · 564 | 520 · 518 | **464 · 442** |
| Lecturas p95 con 100 usuarios (rep. 1 · rep. 2) | 674 · 681 ms | 575 · 562 | 589 · 561 | **577 · 479** |
| Lecturas p50 / p95 con 250 usuarios | 1 060 / 5 141 ms | **231 / 2 850** | 1 480 / 4 615 | 403 / 3 127 |
| Peticiones/s con 250 | 13,4 (detenido por saturación a los 8 min) | 16,9 | 15,7 | 16,8 |
| Evaluaciones RLS por petición (40 · 100 · 250) | 774 · 806 · 817 | 490 · 517 · 574 | 559 · 599 · 648 | **390 · 421 · 479** |
| Errores · tiempos agotados · fugas entre agencias | 0 · 0 · 0 | 0 · 0 · 0 | 0 · 0 · 0 | 0 · 0 · 0 |
| Sondeos a otra agencia denegados | todos | todos | todos | todos |

**Conclusiones:**

1. **No se cumple el objetivo de lecturas p95 ≤ 300 ms en ningún escenario.** En D, con 40 usuarios, solo dos rutas
   lo superan:
   - **centro de operaciones**, ~1 s: hallazgo aparte (PERF-OPS-005); se pidió no corregirlo aquí;
   - **lista de turnos de la agencia**, 815 ms (antes 1 675). Lo que queda de su coste está en dos cosas que se dejaron
     fuera a propósito: el filtro de autorización por fila de su propia consulta (PERF-SHIFTS-007) y la política
     `shifts_admin_supervisor_full_tenant`, excluida para mantener la equivalencia exacta (§3.3).

   Con 40 usuarios en D (las dos repeticiones), todas las demás rutas están dentro del objetivo. **Con 100 usuarios
   no**: además de esas dos, superan los 300 ms los eventos del turno del cuidador (325–377 ms), los residentes en
   administración (303–321 ms) y, en la repetición 1, los turnos del residente para familia (339 ms).
2. **Aislamiento y estabilidad intactos** en las 20 ejecuciones (4 escenarios, 3 niveles y la repetición): 0 errores,
   0 tiempos agotados, 0 fugas, todos los sondeos a otra agencia denegados y 0 errores de Postgres.
3. **D es el mejor escenario con poca y media carga, y B el mejor con 250:**
   - con 40 usuarios, D baja la p95 de lecturas un 28 % y las evaluaciones RLS por petición un 50 %;
   - con 250, B y D sostienen un 25 % más de peticiones por segundo y bajan la mediana entre un 62 % y un 78 %;
   - A se saturó y se detuvo; B, C y D aguantaron los 20 minutos, aunque al límite (CPU al 100 % en los picos).
4. **C (solo paginación) mejora sobre todo la lista de turnos** (p95 1 675 → 859 ms con 40 usuarios). Con 250 empeora
   la mediana general (+40 %), porque el resto de rutas sigue igual de caro y la lista ya no actúa de cuello de
   botella. Por eso su valor real aparece combinada con PR A (D).
5. **Repeticiones:** las diferencias del mismo escenario entre las dos pasadas van del −6 % al +1 %, salvo D con 100
   (−17 %, a favor). El orden A > B > C > D se mantiene con 40 en las dos.

## 2. Qué se midió y cómo

- **Escenarios:** A = main (f997034). B = PR A (03c6c7d). C = PR B backend (4b99f38). D = main + PR A + PR B, en una
  rama local sin publicar (`claude/perf-lab-combined-local`, 1e0a383).
  - En C y D el recorrido de administración llama a la lista como lo hace el frontend de PR B: primera página de
    turnos operativos, `?open=1&limit=50`.
- **Condiciones iguales para todos:**
  - base nueva por escenario, creada con el bootstrap de su propio código;
  - la misma siembra sintética: 10 agencias, 280 usuarios, 30 días de historial;
  - el mismo Postgres 16 local, con la misma configuración (`pg_stat_statements` y `track_functions=all` en todos);
  - el backend arrancado como en producción (`tsx`, `NODE_ENV=production`, `PGPOOL_MAX=10`, rol `app_runtime` con RLS
    y sin bypass);
  - el mismo perfil de k6: 55/25/20 % de cuidadores, familias y administración, pausas de 5 a 20 s, rampas de 2, 3 y
    5 minutos y 10, 15 y 15 minutos sostenidos.
- **Criterios de parada, iguales para todos:**
  - automáticos: errores por encima del 2 % o cualquier fuga, en k6 y en el orquestador;
  - saturación: a las 96 muestras (8 minutos), si la CPU de la máquina estuvo al 98 % o más en al menos la mitad, el
    nivel se detiene y queda constancia en `STOPPED`. Solo se activó en A con 250 usuarios (49 de 96 muestras).
- **Repetición:** una segunda pasada con 40 y 100 usuarios en orden inverso (D, C, B, A), para compensar la deriva de
  la máquina.
- **Incidencias:**
  - El entorno de trabajo se reinició durante C con 250. C ya había terminado 40 y 100, y su base (con los datos de
    esos niveles) se conservó; C con 250 se ejecutó sobre esa misma base, como los demás escenarios. Queda registrado
    en `run.log`.
  - El orquestador tomó al principio la parada por saturación de A como un aborto. Se corrigió: solo se detiene todo
    ante una fuga real o más de un 2 % de errores. Los datos de A no se vieron afectados.
- **Métricas registradas por ejecución:**
  - latencias p50, p95 y p99 por ruta; peticiones por segundo;
  - CPU y memoria por proceso y de la máquina;
  - conexiones de Postgres por estado y las que están en espera;
  - consultas más costosas (`pg_stat_statements`);
  - llamadas a cada función de permiso (`pg_stat_user_functions`);
  - errores, tiempos agotados y consultas de más de 500 ms;
  - aislamiento: un escaneo de cada respuesta y sondeos a otra agencia.

Tablas completas (resumen, variación frente a A, rutas, evaluaciones RLS, consultas y repeticiones):
**`optimizacion-rendimiento-2026-12-18/comparacion-escenarios.md`**.

**Rutas clave, p95 en ms (repetición 1):**

| Ruta | Usuarios | A | B | C | D |
|---|---|---|---|---|---|
| Lista de turnos de la agencia | 40 | 1 675 | 1 257 | 859 | 815 |
| | 100 | 1 883 | 1 284 | 1 130 | 1 171 |
| | 250 | 10 277 | 5 917 | 6 580 | 5 035 |
| Turnos del residente (familia) | 40 | 472 | 219 | 400 | 221 |
| | 100 | 565 | 240 | 644 | 339 |
| Turnos del cuidador | 40 | 178 | 101 | 151 | 120 |
| | 100 | 226 | 120 | 264 | 184 |
| Centro de operaciones (fuera de alcance) | 40 | 930 | 988 | 1 027 | 1 002 |
| | 100 | 1 146 | 1 063 | 1 567 | 1 358 |

El centro de operaciones con 100 usuarios parece peor en C y D en la repetición 1, pero en la repetición 2 es mejor
(A 1 374, C 1 242, D 1 154). Es variación de la p95 en una ruta con pocas peticiones (~200 por ejecución); las medianas
son parecidas en los cuatro escenarios. Ningún PR toca su código.

## 3. PR A — RLS (#369, borrador)

### 3.1 Qué cambia

Migración 220, **7 políticas** de `shifts` y `assignments`. Cada llamada exacta `fn()` a cuatro funciones pasa a
`(SELECT fn())`, que Postgres evalúa una vez por consulta en lugar de una vez por fila. Las funciones son
`app_is_superadmin`, `app_is_org_manager`, `app_has_active_membership` y `app_family_only_member`. No cambia nada más.
Justificación política por política: `docs/RLS-220-JUSTIFICACION.md`, en el PR.

### 3.2 Cómo se eligieron, sin cambios masivos

1. **Perfil:** las 18 rutas de los recorridos, con todos sus planes reales (`auto_explain`). Por tabla, se contaron
   las filas que pasaban por un filtro de política con estas funciones. Las primeras fueron `shifts` (2 888 por
   pasada) y `assignments` (1 084).
2. **Pasos aplicados y medidos uno a uno.** Cada paso se midió con una comparación pareada: un servidor por estado,
   25 rondas, orden alternado y las mismas respuestas byte a byte.
   - `shifts`: centro de operaciones 669 → 264 ms; lista 1 157 → 807 ms.
   - `assignments`: lista 807 → 408 ms; turnos del cuidador 103 → 65 ms.
   - `workers` + membresías: **descartado**, la línea de tiempo de familia pasó de 45 a 77 ms (+71 %). Causa en el
     plan: la subconsulta de la política de `workers` dejó el índice por `worker_id` y pasó a recorrer las membresías
     de la agencia.
   - Otras 4 tablas: **descartadas**, sin beneficio medible.
3. **Equivalencia estricta como requisito.** Al probarla aparecieron dos casos, y se excluyeron:
   - `app_residential_family_only()` puede lanzar 42501. Evaluada una vez por consulta, aparecía un error donde antes
     se devolvían 0 filas. El generador ahora excluye automáticamente toda función cuyo grafo de llamadas pueda lanzar
     errores.
   - `shifts_admin_supervisor_full_tenant`: un `DELETE` en `shifts` desde un contexto sin membresía pasaba de error a
     «0 filas».

### 3.3 Opción no incluida, para decisión de GPT y DUET

Incluir `shifts_admin_supervisor_full_tenant` (8 políticas) da más beneficio en administración, en la comparación
pareada:

| Ruta | main | 8 políticas | 7 políticas |
|---|---|---|---|
| Centro de operaciones | 877 ms | 437 ms | 783 ms |
| Lista de turnos | 1 160 ms | 598 ms | 785 ms |

Su única diferencia observada: `DELETE FROM shifts` desde un contexto **sin membresía** pasa de error 42501 a 0 filas
afectadas. No se borra nada en ningún caso, la app no borra turnos y el contexto de la app rechaza antes a quien no es
miembro. Aun así no es idéntico, por eso no se incluyó. Evidencia: `equivalencia/verify-opcion-8-politicas.json`.

### 3.4 Pruebas

- **Equivalencia** (`scripts/verifyRlsInitplanEquivalence.ts`):
  - 75 contextos × 189 tablas con RLS: **48 750 comprobaciones**, cada una con SELECT (hash de filas), UPDATE, DELETE e
    INSERT de filas reales, todo revertido. **0 diferencias.**
  - Estructura de las 531 políticas: solo cambian las 7 y solo por el envoltorio. RLS sigue activo y forzado igual;
    `app_runtime` sigue sin bypass.
  - **294/294 comprobaciones por rol**, positivas y negativas, en multi-rol, varias agencias, membresías revocadas e
    invitadas, sin rol, familia con relación revocada, agencia suspendida y administrador de plataforma.
- **Reversión** en base desechable: el catálogo de políticas vuelve al mismo hash que main. Aplicar o revertir dos
  veces no cambia nada.
- **Suite:** `npm test` 1141/1141, `tsc` y build.
- **Verificadores existentes de aislamiento** y acceso: mismos resultados que en main.

## 4. PR B — Paginación de turnos (#370 backend, ETNARAMVP #359 frontend; borradores)

- **Backend:**
  - Sin parámetros, la ruta responde igual que antes.
  - Con `limit` (máximo 200), `cursor` y `open`: orden estable `(scheduled_start, id)` y cursor exacto, sin
    duplicados ni omisiones; filtros de fecha validados.
  - Misma autorización y la misma regla de la habitación técnica.
  - La página se elige antes de calcular sus datos: la primera página de 50 bajó de 1 261 a 790 ms.
  - Índice compuesto evaluado dos veces con comparación pareada: **sin beneficio, no se añade**.
- **Frontend:**
  - La página de turnos de la agencia carga páginas de 50 con «Cargar más turnos».
  - Con un backend sin paginación se comporta igual que hoy.
  - El resumen de supervisión y el portal de profesional independiente siguen igual (PERF-SUPERVISION-001).
- **Pruebas:**
  - `scripts/verifyShiftsPagination.ts`: **71/71**. Cubre todas las páginas con todos los filtros y límites, los
    roles, la validación y la inserción de un turno entre páginas.
  - `npm test` 1147/1147; frontend 640/640; typecheck, lint y build.

## 5. Riesgos residuales

1. **PR A:**
   - El cambio de coste de las funciones puede cambiar planes. Se midió en las rutas de los recorridos (se detectó y
     descartó una regresión), pero no en todas las consultas de la app.
   - Con más datos, o con Postgres 18 en producción, los planes pueden ser otros. Antes de activar en producción
     conviene repetir los planes de esas rutas allí, en solo lectura.
   - Las 7 políticas quedan protegidas por la comprobación md5: si otra migración las cambia antes, la 220 se
     detiene y no las sobrescribe.
2. **PR B:**
   - El orden de la lista paginada añade `id` como desempate; la lista sin paginar no cambia.
   - Con historial muy grande, `open=1` sigue evaluando todos los turnos de la agencia antes de paginar, porque el
     filtro y RLS van por fila. La mejora de fondo es PR A más PERF-SHIFTS-007.
   - La pantalla muestra 50 turnos y «Cargar más»: cambia la experiencia para agencias con más de 50 turnos
     operativos.
3. **Objetivo de 300 ms no cumplido** en administración: centro de operaciones y lista de turnos.
4. **Laboratorio:** 2 vCPU compartidas, Postgres 16, sin red. Los valores absolutos no se trasladan a producción.

## 6. Hallazgos registrados en el backlog, sin corregir aquí

- **OBS-CE-003:** 500 sin registro en `POST …/care-events`.
- **SEED-DEMO-004:** asignación demo `pending`, por verificar.
- **PERF-OPS-005:** centro de operaciones.
- **AUTH-RLS-006:** un miembro sin rol lee las asignaciones de su agencia (preexistente, igual en main).
- **PERF-SHIFTS-007:** filtro de autorización por fila en la propia consulta de la lista.
- **PERF-SUPERVISION-001:** en ETNARAMVP, el resumen de supervisión descarga todos los turnos y hace una petición por
  turno.

## 7. Recomendación técnica

1. **Revisión de GPT y DUET de PR A (7 políticas) y PR B**, juntos o por separado.
   - Ambos son reversibles, no cambian contratos y no reducen ninguna protección.
   - La combinación D es la que más mejora con carga baja y media.
2. **Decidir la opción de 8 políticas** (§3.3), que es la que más acerca la lista de turnos y el centro de operaciones
   al objetivo.
3. **Para llegar a ≤ 300 ms** en administración hacen falta los hallazgos PERF-OPS-005 y PERF-SHIFTS-007, cada uno
   con su prueba de equivalencia. No bastan estos dos PR.
4. **Antes de cualquier activación:** planes de las rutas medidas en producción (solo lectura y con autorización), y
   un plan de despliegue con su reversión (migración 220 y su rollback).

## 8. Evidencia (`optimizacion-rendimiento-2026-12-18/`, con `SHA256SUMS`)

- **`escenarios/`:** una carpeta por ejecución (`A-r1-40` … `D-r2-100`) con:
  - `summary.json` de k6 y `resources.csv` (muestras cada 5 s);
  - `function_calls.tsv` (evaluaciones RLS), `top_total.tsv` y `slowest_mean.tsv`;
  - `started`, `ended` y `k6_exit`;
  - recuentos de consultas de más de 500 ms, errores de Postgres y tiempos agotados;
  - `STOPPED`, donde aplica.

  Además, `run.log`.
- **`comparacion-escenarios.md`:** las tablas comparativas completas.
- **`rls-pasos/`:**
  - tiempos y llamadas por ruta de cada paso (`timing-s0…s4.json`);
  - filas evaluadas por política (`plan-rows-*.json`);
  - los planes completos de `auto_explain` (`plans-s*.log.gz`);
  - las comparaciones pareadas (`interleaved-*.json`);
  - el SQL de cada paso.
- **`equivalencia/`:**
  - resultado del verificador para las 7 políticas (PR A), la variante y la opción de 8;
  - `policies.json`, con el texto y el md5 de cada política antes y después;
  - `helpers.json`, con las propiedades de cada función.
- **`paginacion/`:** salida completa del verificador de PR B (71/71).
- **Herramientas:** rama `claude/perf-lab-local` (PR #366), carpetas `perf/` y `perf/rls/`.
- **No contiene** datos personales, contraseñas, tokens ni URLs privadas. Solo direcciones inventadas `@lab.invalid`;
  se comprobó que la contraseña del laboratorio y la del rol no aparecen.
