# Solicitud a la Auditoría Maestra · Conservación de respaldos antes de desplegar N1 (migración 198)

Fecha: 14-dic-2026 · Solicitante: Rafa (propietario de ETNARA) · Preparado por Claude.
Respuesta solicitada: **por escrito**, antes del merge del PR #339.

## Contexto
- N1 (Network, migración 198) tiene la validación técnica cerrada (commit 84aeac1, árbol 4bf78834…; PostgreSQL 16.15 y 18.7, 11/11) y la revisión cruzada de GPT aprobada con condiciones previas al despliegue.
- Antes del merge se creará: (1) un respaldo lógico cifrado y verificado por restauración aislada; (2) un respaldo de volumen «Antes de 198 (#339) N1» inmediatamente antes del merge.
- Ningún respaldo existente se ha eliminado ni se eliminará sin autorización.

## Respaldos de volumen existentes (base de producción `etnara-care-staging-db`, 12 al 14-dic)
| Id | Fecha (UTC) | Descripción | Caducidad |
|---|---|---|---|
| 123b07ad | 13-dic 17:16 | Antes de 211 (#347) limpieza Web Push | ninguna |
| cbf3105c | 13-dic 04:49 | Pre-Security-Patch Backup (automático de Railway) | **12-ene-2027** |
| 8abc02f5 | 9-dic 01:15 | Antes de 196 (#320) y 197 N0 (#332) | ninguna |
| c4557feb, 15e316ec, d1f4bde4, 3a495c4c, 1a84b873, e332ea9c, 1503efd7, 6bd293e7 | 24 al 28-oct | Manual | ninguna |
| 70f04c86 | 23-oct 20:35 | Manual — único estado anterior al hotfix 088 y a la 107 | ninguna |

## Preguntas
1. ¿Necesita la Auditoría conservar `70f04c86` (estado anterior al hotfix de seguridad 088 y a la 107) como evidencia? ¿Hasta cuándo?
2. ¿Necesita conservar alguno de los ocho respaldos del 24 al 28-oct? Si no, ¿autoriza que en el futuro se eliminen (empezando por `e332ea9c`) cuando haga falta espacio?
3. ¿Tiene objeción a crear los dos respaldos nuevos descritos arriba?
4. El respaldo automático `cbf3105c` caduca el 12-ene-2027. ¿Debe fijarse para que no caduque?

## Mientras no haya respuesta
Se conservan los 12 respaldos. Ninguna decisión de eliminación se toma sin respuesta escrita.
