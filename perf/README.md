# perf/ — local load tests (laboratorio)

Herramientas para las pruebas de rendimiento autorizadas por Rafa el 17-dic-2026 (21:44 AST): 40, 100 y 250 usuarios
simultáneos **solo en laboratorio local, sin gastos**. Plan: `ops/integracion-controlada/PLAN-PRUEBAS-RENDIMIENTO.md`
(PR #348).

**No se usa contra producción.** `journeys.js` rechaza cualquier `BASE_URL` que no sea loopback, y `seedSynthetic.ts`
rechaza cualquier base que no sea local y desechable (`assertDisposableDatabase`).

| Archivo | Qué hace |
|---|---|
| `seedSynthetic.ts` | 10 agencias inventadas («Agencia Lab NN»), cada una con 5 administradores, 15 cuidadores, 8 familiares y 25 residentes, y 30 días de turnos, eventos de cuidado y mensajes. Una sola contraseña de laboratorio (`LAB_USER_PW`), que no se imprime. Se niega a sembrar dos veces |
| `k6/journeys.js` | Recorridos por rol (55 % cuidadores, 25 % familia, 20 % administración), pausas de 5 a 20 s, inicio de sesión real. Detecta datos de otra organización (o, en familia, de otro residente) y se detiene si los encuentra. Tiempos por ruta |
| `sampler.py` | Cada 5 s: CPU y memoria del backend, de Postgres y de k6; CPU de la máquina; conexiones `app_runtime` por estado y esperas por bloqueo |
| `run-level.sh` | Un nivel: reinicia `pg_stat_statements`, arranca el muestreo, ejecuta k6 y guarda las consultas más lentas y el registro de Postgres |
| `run-all.sh` | Bases nuevas y, para cada versión (main y #357), 40 → 100 → 250 usuarios. Si un nivel se aborta, no sigue |

Los resultados se guardan en `perf/out/` (ignorado por git). Lo que se entrega se copia al informe.

## Requisitos

- Postgres local con `pg_stat_statements` en `shared_preload_libraries`, y `log_min_duration_statement=500` para
  registrar las consultas lentas.
- k6 v1.4.2 (binario oficial de GitHub; `sha256 c827501f…cfe6facd28` del `.tar.gz`). Se ejecuta con
  `--no-usage-report` para que no salga nada de la máquina.
- El backend se arranca como en producción (`tsx src/index.ts`, `NODE_ENV=production`, `PGPOOL_MAX=10`), conectado
  con el rol `app_runtime`: con RLS, sin bypass.
