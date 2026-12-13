# Evidencia · Lectura directa de `schema_migrations` en STAGING (13-dic-2026)

Autorizada por Rafa el 13-dic-2026 (18:15 hora de PR). Procedimiento: `docs/operations/PROPUESTA_LECTURA_SCHEMA_MIGRATIONS.md`.
Copia literal de los registros de Railway (consulta RailQL `logs{service=etnara-tmp-lectura-migraciones}`), conservada fuera del servicio antes de eliminarlo.

## Entorno
- Proyecto `etnara-smartmatch-staging` (30d0b5d2-8398-45a1-ba30-6d7237488505), entorno `staging` (4cff4d3f-4b5f-44d7-b688-5ded6444660e).
- Base leída: servicio `Postgres` (6f1cb22c-9594-48c1-804f-b2f003b15892).
- Servicio temporal: `etnara-tmp-lectura-migraciones` (8a5078f6-ead0-44ad-bc43-08f02b463745), imagen pública `postgres:18-alpine`, sin dominio, sin volumen, reinicio NEVER, 0,5 vCPU / 0,5 GB.
- Credenciales solo por referencia (`${{Postgres.DATABASE_URL}}` y, sin usarse, `${{Postgres.PG*}}`); nunca leídas ni registradas.
- Sesión: `PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=5000`.

## Las cinco ejecuciones
El comando de arranque efectivo fue siempre el primero (`psql "$SOURCE_DATABASE_URL" -X -A -t -v ON_ERROR_STOP=1 -c "$QUERY_SQL"`). Tras la primera ejecución la salida no se veía en la vista de registros (Railway convierte una línea JSON en atributos y deja vacío el mensaje), así que se cambió el comando y se pidió «redeploy» cuatro veces; «redeploy» reutiliza la configuración del despliegue anterior, de modo que las cinco ejecuciones corrieron la misma consulta de solo lectura. Ningún cambio de comando posterior llegó a ejecutarse.

| # | Despliegue | Inicio (UTC) | Resultado |
|---|---|---|---|
| 1 | 3d803bb8-97f0-43fd-9da3-53fefba1b9a5 | 22:16:03.798 | igual |
| 2 | e24175e5-f6f3-490f-9dd8-cc75efcdd807 | 22:17:43.287 | igual |
| 3 | 9566890e-8c8a-4f13-ac37-b790735bd753 | 22:18:42.101 | igual |
| 4 | bd4d86be-4ca4-40e1-b8f0-217c87dc4b3e | 22:19:43.407 | igual |
| 5 | d20d78da-5bcb-4921-ae8d-afcf04868c27 | 22:20:41.347 | igual |

## Resultado (idéntico en las cinco)
```json
{"total":120,"ultima_por_nombre":"109_smartmatch_cancel_published_and_expiry.sql","ultima_por_fecha":"109_smartmatch_cancel_published_and_expiry.sql","fecha_ultima":"2026-10-23T18:34:22.87486+00:00","tiene_198":false,"archivos_198":[],"tablas_network":0,"solo_lectura":"on"}
```

## Registro (última ejecución, literal)
```
2026-12-13 22:20:38.073  Booting VM for replica 1
2026-12-13 22:20:41.347  LECTURA_INICIO
2026-12-13 22:20:41.525  (atributos) {"total":120,"ultima_por_nombre":"109_smartmatch_cancel_published_and_expiry.sql","ultima_por_fecha":"109_smartmatch_cancel_published_and_expiry.sql","fecha_ultima":"2026-10-23T18:34:22.87486+00:00","tiene_198":false,"archivos_198":[],"tablas_network":0,"solo_lectura":"on"}
2026-12-13 22:20:41.526  LECTURA_FIN
2026-12-13 22:20:41.608  Stopping VM for replica 1
```

## Conclusión
Staging: 120 migraciones; última 109 (23-oct-2026 18:34 UTC); **198 no registrada**; 0 tablas `network_*`; sesión de solo lectura confirmada. Sin anomalías en la consulta.

## Observaciones del entorno (no modificadas)
- 6 cambios pendientes previos (patch 7a535b68-40bf-41bb-9d6b-f0b9b12f86ac: eliminar rehearsal-runner, rehearsal-target-db, Postgres-restored-pitr-drill, pitr-drill-volume y rehearsal-backups-test). No aplicados.
- La base `Postgres` de staging tiene un despliegue 6902f038-c9e8-45bb-83cc-f378d6a3fd86 del 13-dic-2026 09:51 UTC, anterior a esta verificación y ajeno a ella. **Pendiente de aclaración**; no se modificó.
