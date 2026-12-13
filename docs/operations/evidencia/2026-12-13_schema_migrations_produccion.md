# Evidencia · Lectura directa de `schema_migrations` en PRODUCCIÓN (13-dic-2026)

Autorizada por Rafa el 13-dic-2026 (18:15 y 18:25 hora de PR), tras la limpieza verificada de staging. **Una sola ejecución.** Copia literal de los registros de Railway (RailQL `logs{service=etnara-tmp-lectura-migraciones}`), conservada fuera del servicio.

## Entorno
- Proyecto `hopeful-education` (f273ef8c-4794-4f1c-95c1-1e38a20af013), entorno `production` (ce3de819-5507-4544-9a16-333f9101b864).
- Base leída: `etnara-care-staging-db` (1f01e1f3-605f-417b-b7db-a9ccb2389c51) — es la base de producción (nombre histórico).
- Estado previo de la base (solo lectura): 2/500 conexiones, 0 bloqueos, 0 deadlocks; sin cambios pendientes en el entorno.
- Servicio temporal: `etnara-tmp-lectura-migraciones` (107b1f34-183a-4a28-b141-3801d48e4dab), imagen pública `postgres:18-alpine`, sin dominio, sin volumen, reinicio NEVER, 0,5 vCPU / 0,5 GB. Toda la configuración se fijó antes de conectar la imagen, para que el único despliegue usara el comando definitivo.
- Credencial solo por referencia (`${{etnara-care-staging-db.DATABASE_URL}}`); nunca leída ni registrada.
- Sesión: `PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=5000`.

## Ejecución única
- Despliegue 81a13aee-d778-435d-9573-3cdd1935f3d8 (22:27:14 UTC).

```
2026-12-13 22:27:16.665  Booting VM for replica 1
2026-12-13 22:27:20.313  LECTURA_INICIO
2026-12-13 22:27:21.605  (atributos) {"total":194,"ultima_por_nombre":"211_push_cleanup_inactive_reason.sql","ultima_por_fecha":"211_push_cleanup_inactive_reason.sql","fecha_ultima":"2026-12-13T18:05:39.771994+00:00","tiene_198":false,"archivos_198":[],"tablas_network":0,"solo_lectura":"on"}
2026-12-13 22:27:21.606  LECTURA_FIN
2026-12-13 22:27:21.691  Stopping VM for replica 1
```

## Conclusión
Producción: 194 migraciones registradas (coincide con los 194 archivos `.sql` de `main` en 000af9c); última `211_push_cleanup_inactive_reason.sql` (13-dic-2026 18:05 UTC, PR #347, despliegue 573ce4c4 de otra sesión); **198 no registrada**; 0 tablas `network_*`; sesión de solo lectura confirmada. Staging (ver evidencia de staging): 120, coincide con los 120 archivos de la rama desplegada 0a31b72.

## Observaciones (no modificadas)
- Desde el informe del 12-dic, producción recibió la migración 211 (PR #347, 13-dic 17:41 UTC) y la base tuvo un despliegue a las 04:49 UTC (8fc858f4). No los hice yo.
- La 211 ya está en `main`: el PR #339 (198) necesitará actualizarse con `main` antes de fusionarse; la 198 se aplicaría después de la 211 (el ejecutor aplica por nombre lo que falte; la guarda de prefijos de la CI evita colisiones).
