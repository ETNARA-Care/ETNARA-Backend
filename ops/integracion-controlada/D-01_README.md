# D-01 · Comprobaciones de solo lectura (integración controlada, 13-dic-2026)

**Estado: preparado para revisión. NO EJECUTADO.** Requiere la autorización expresa de Rafa. Las consultas de impacto
K1, K1c, K2, K2b, K2c y K3 del plan de DUET se incorporarán sin duplicar cuando se reciban.

## Parte A · Railway (plano de control, sin tocar la base). Ya hecho el 13-dic, se reutiliza

| Comprobación | Resultado (13-dic, 14:34 UTC) |
|---|---|
| Motor de producción | PostgreSQL **18** (`postgres-ssl:18`), standalone, sin PgBouncer |
| Recuperación a un punto (PITR) | **Activada** |
| Copias del volumen | 12. Para #347: «Antes de 211 (#347) limpieza Web Push», 13-dic 17:16 UTC, 1093 MB, se conserva hasta borrarla (id 123b07ad). Antes: «Pre-Security-Patch Backup», 13-dic 04:49 UTC, caduca 12-ene. Sin programación automática |
| Volumen | 5 GB, 1,1 GB usados (22 %); datos 27 MB, WAL 134 MB |
| Carga | 2 de 500 conexiones, 0 en transacción inactiva, 0 bloqueos, 0 interbloqueos |
| Último despliegue del backend | 9-dic 11:34 UTC, `main` 749f2f1 (#338). Nada desplegado después |
| Registros | Desde el 10-dic 23:51 UTC, «PUSH_TICK failed 23514» cada 15 min: es la limpieza (corrige #347) |

**Diferencia detectada:** la CI usa `postgres:16` y producción `18`. Es el motivo de D-02.

Pendiente en Railway, también de solo lectura: los **nombres** de las variables del backend (nunca los valores) para
comprobar que no falta ninguna que exijan #344/#345 (`MFA_*`, `ORIGIN_VERIFY_*`, `HEALTH_DB_TOKEN`).

## Parte B · Base de datos: `D-01_solo_lectura.sql`

- Una transacción `READ ONLY` (PostgreSQL rechaza cualquier escritura o DDL), con límites de 15 s por consulta, 2 s de bloqueo y 30 s de inactividad. Termina en `ROLLBACK`.
- Solo conteos, nombres de objetos y fechas; ningún dato de personas. No crea roles ni funciones y no necesita `BYPASSRLS`.
- Bloques:
  - **R1** motor;
  - **R2–R3** migraciones aplicadas frente a main (esperado: 193, la última 197, ninguna de 198/199/210/211);
  - **R4** `app_runtime` sin superusuario ni BYPASSRLS, y ningún resto `etnara_inv`;
  - **R5** transacciones largas y bloqueos;
  - **R6** extensiones;
  - **R7** acumulación de la limpieza de push para #347;
  - **R8** confirma que la función aún tiene el defecto.
- Probado en una base desechable con las 193 migraciones de main: 26 filas, `rc=0`. Una escritura dentro de la misma transacción es rechazada.

Ejecución (solo con autorización), desde el contenedor del backend, sin abrir la base:

```
railway ssh --service etnara-care-backend-staging
psql "$MIGRATIONS_DATABASE_URL" -X -A -t -F' | ' -v ON_ERROR_STOP=1 -f ops/integracion-controlada/D-01_solo_lectura.sql
```

(El archivo llega al contenedor solo cuando esta rama esté desplegada; alternativa: pegar el SQL en `psql` dentro de
`railway ssh`. No se copia nada fuera de Railway.)

## Criterios para dar D-01 por bueno

R2 = 193 y 197; R2 pendientes = 0; R4 sin superusuario ni BYPASSRLS y 0 restos; R5 sin transacciones de más de 60 s.
Cualquier diferencia se informa antes de seguir y no se corrige desde D-01.
