# Propuesta · Lectura directa y de solo lectura de `schema_migrations` (staging y producción)

Estado: **propuesta, NO ejecutada** (12-dic-2026). Requiere autorización expresa de Rafa antes de crear cualquier recurso.

## Objetivo

Confirmar, leyendo la tabla misma, que ninguna versión de `198_network_job_offers.sql` está registrada, y obtener la última migración aplicada en cada entorno. Hoy esto se sabe indirectamente, por el registro del ejecutor de migraciones y por las fechas de git.

## Entornos (identificados el 12-dic en Railway)

| | Producción | Staging |
|---|---|---|
| Proyecto | `hopeful-education` (f273ef8c-4794-4f1c-95c1-1e38a20af013) | `etnara-smartmatch-staging` (30d0b5d2-8398-45a1-ba30-6d7237488505) |
| Entorno | `production` (ce3de819-5507-4544-9a16-333f9101b864) | `staging` (4cff4d3f-4b5f-44d7-b688-5ded6444660e) |
| Servicio de la base | `etnara-care-staging-db` (1f01e1f3-605f-417b-b7db-a9ccb2389c51) | `Postgres` (6f1cb22c-9594-48c1-804f-b2f003b15892) |
| Credencial **por referencia** | `${{etnara-care-staging-db.DATABASE_URL}}` | `${{Postgres.DATABASE_URL}}` |

## Recursos temporales (uno por entorno)

- Servicio vacío `etnara-tmp-lectura-migraciones`, imagen `postgres:18-alpine`, **sin dominio**, red privada de Railway, política de reinicio **NEVER**, 0,5 vCPU / 512 MB, sin volumen.
- Una sola variable: `SOURCE_DATABASE_URL` como **referencia** a la variable de la base (tabla de arriba). Nadie copia ni ve el valor: Railway lo resuelve dentro del contenedor y no aparece en los registros. Ninguna variable sellada se lee ni se crea.
- Comando de arranque (lo único que ejecuta):

```sh
PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=5000' \
psql "$SOURCE_DATABASE_URL" -X -A -t -v ON_ERROR_STOP=1 -c "
SELECT json_build_object(
  'total',            count(*),
  'ultima_por_nombre', max(filename),
  'ultima_por_fecha',  (SELECT filename FROM schema_migrations ORDER BY applied_at DESC, filename DESC LIMIT 1),
  'fecha_ultima',      max(applied_at),
  'tiene_198',         bool_or(filename LIKE '198\_%'),
  'archivos_198',      COALESCE(json_agg(filename) FILTER (WHERE filename LIKE '198\_%'), '[]'::json),
  'tablas_network',    (SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'network\_%')
) FROM schema_migrations;" ; echo LECTURA_FIN
```

- La sesión es de solo lectura (`default_transaction_read_only=on`) con límite de 5 s. Solo toca `schema_migrations` (nombres de archivo y fechas) y el catálogo `pg_tables` (como comprobación cruzada: tablas `network_*` creadas por fuera del ejecutor). **No consulta ninguna tabla con datos de personas.** El resultado es una sola línea JSON en el registro del despliegue.
- La salida no contiene la URL ni ningún secreto (`psql` no la imprime; `-X` ignora archivos de configuración).

## Procedimiento

1. Rafa autoriza por escrito este procedimiento (y el gasto).
2. Crear el servicio en **staging** con la configuración anterior. Railway lo deja como cambio pendiente; se aplica con la tarjeta de aprobación de Rafa.
3. Leer la línea JSON del registro de despliegue y anotarla en `docs/operations/backup-recovery-rollforward.md`.
4. Eliminar el servicio (con aprobación) y comprobar que no queda ningún recurso temporal ni cambio pendiente.
5. Repetir 2–4 en **producción**. Antes, comprobar el estado de la base (conexiones, bloqueos) en solo lectura; no se ejecuta durante un despliegue ni durante una auditoría activa.
6. Informe: última migración aplicada, presencia o ausencia de la 198, tablas `network_*`, y confirmación de limpieza.

## Costo y riesgo

- Costo estimado: menos de US$0,01 por entorno (el contenedor vive unos segundos; sin almacenamiento ni salida a Internet).
- Impacto en producción: una conexión de solo lectura durante menos de 1 s (la base usa 2–4 de 500 conexiones).
- Riesgos: crear un servicio en el proyecto de producción es un cambio de infraestructura (por eso requiere autorización); la credencial usada es la del propietario de la base, mitigado con la sesión de solo lectura, el límite de tiempo y una consulta fija. No se modifica la base, no se tocan respaldos, PITR ni interruptores.
- Precedente: el mismo patrón (servicio temporal, credencial por referencia, solo lectura, eliminación al terminar) se usó con autorización para los respaldos cifrados del 6 al 9-dic (§8 de `backup-recovery-rollforward.md`).
