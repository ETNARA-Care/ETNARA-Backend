# Integración controlada de #385 (DUET-N-001)

**Fecha:** 27-dic-2026, 11 p. m. AST.
**Autorización:** Rafa, 27-dic 11:01 p. m., para *preparar* la integración.
**Estado:** pendiente de la autorización final de fusión y despliegue. No se fusionó ni se desplegó nada.

La verificación se hizo en solo lectura de GitHub y Railway.

## 1. Commit y base

| Comprobación | Resultado |
|---|---|
| Cabeza de #385 | `7748153`, la misma del dictamen de GPT (issuecomment-8137348132) |
| Base | `main` está en `b128635`, sin commits nuevos. `main` está contenido en la cabeza |
| Estado del PR | Borrador, `mergeable: true`. Queda bloqueado por ser borrador y por las protecciones de `main` |
| Diff funcional (`src`, `tests`, `scripts`, `.github`) | Idéntico al auditado `f254a92 → f29b737`. Solo cambian las cabeceras `index` y `@@`, porque cambió la base |
| Archivos | 6, con 353 líneas añadidas y 0 borradas: `src/config/db.ts` (+15), `scripts/verifyDbConnectionLoss.ts`, `tests/dbClientErrorListener.test.ts`, `etnara-ci.yml` (+12, ningún paso eliminado) y dos documentos |
| Migraciones | **Ninguna.** No hay cambio de esquema |

## 2. CI

- Ejecución 52193362185, sobre `7748153`.
- `validate-backend` (PostgreSQL 16): 166/166.
- `passkeys-pg18` (PostgreSQL 18): 18/18.
- `verifyDbConnectionLoss`: 8/8 en las dos bases.
- GPT lo comprobó en GitHub: 184/184 pasos.

## 3. Qué cambia en producción

`pool.on("connect")` añade un escuchador de `error` a cada cliente de PostgreSQL:
- Si PostgreSQL corta la conexión de un cliente en uso, hoy el proceso entero termina. Con el cambio, solo falla la petición que lo usaba, y el pool descarta el cliente roto.
- El registro guarda solo `name` y `code`, sin el mensaje ni datos de conexión.
- No toca autenticación, RLS, rutas ni interruptores.

## 4. Producción

- Los tres servicios están en línea, sin fallos en las últimas 24 h.
- El despliegue activo es `89477a06` (#375).
- El parche preparado `056b9dd2` y el servicio `etnara-tmp-pgdump-respaldo` siguen sin tocar.

## 5. Respaldo

- Hay 10 copias, todas conservadas hasta que se borren. La más reciente es *Pre-225 PR375*, del 27-dic a las 19:03 UTC, de 1.257 MB.
- Como #385 no tiene migración, esa copia permite recuperar el esquema.
- Los datos posteriores (sesiones, la prueba R5) no están en ninguna copia.
- **Propuesta:** antes de fusionar, crear la copia *Pre-PR385*, como en las integraciones anteriores.
  - Ocupa unos 156 MB de volumen propio, como cada copia anterior.
  - Es un pequeño coste de almacenamiento y necesita tu autorización.
  - Sin ella se integra con la copia de las 19:03 UTC.
- **Limitación ya registrada:** la restauración nunca se ha ensayado en una base aparte (acta comercial, §5.5).

## 6. Reversión

- El despliegue anterior, `89477a06`, se puede volver a desplegar en Railway.
- Al no haber migración, no hay que revertir datos ni esquema.
- La alternativa es un PR que revierta `src/config/db.ts`.

## 7. PR congelados

- #365, #386 y #388 no se tocaron. Siguen en borrador, en `10df2aa`, `6ef166c` y `f113db0`.
- #388 no comparte archivos con #385.
- #365 y #386 comparten con #385 `etnara-ci.yml`, `AGENT_STATE.md` y `ETNARA_BACKLOG.md`. Tras fusionar #385 necesitarán actualizarse sobre `main` cuando les toque. Eso no cambia nada en ellos ahora.

## 8. Condiciones de seguridad

- No toca credenciales, MFA, interruptores, Network ni Connect.
- No genera gastos, salvo la copia del §5 si se autoriza.
- **Observación del historial de CI (acta, §8):** Railway despliega `main` sin esperar a la CI. Al fusionar #385 conviene vigilar la CI del push en `main` y el arranque del despliegue antes de darlo por bueno.

## 9. Pasos propuestos para la autorización final

1. (Opcional, con autorización de gasto de almacenamiento) Crear la copia *Pre-PR385*.
2. Pasar #385 a listo y fusionarlo con un merge commit normal, sin bypass de administrador. Lo hace el propietario o el ejecutor con su autorización expresa.
3. Railway despliega `main`. Vigilar el arranque, la CI del push y los registros (sin 5xx ni errores) durante 30–60 minutos.
4. Si algo falla, volver a desplegar `89477a06`.

## 10. Ejecución y vigilancia (28-dic-2026, de 03:07 a 04:10 UTC)

Autorización final de Rafa: 27-dic, 11:07 p. m. AST.

| Paso | Resultado |
|---|---|
| Respaldo | `994ba7eb` «Pre-PR385 N001», de 1.261 MB, con **17 MB propios**. Unos $0.0026 al mes |
| Aprobación | `rafaelvegafigueroa-eng`, APPROVED sobre `7748153` (03:06:18 UTC) |
| Fusión | Merge normal con candado de SHA, sin bypass. Resultado: `main` `0d83bfe`, a las 03:09:05 UTC |
| Despliegue | `9d42bcb8`, SUCCESS. Sin migraciones nuevas. `app_runtime` sin BYPASSRLS. `DB_RUNTIME_READINESS ready:true`. `PHOTO_STORAGE_SELF_CHECK PASS` |
| CI de `main` | Ejecución 52214673156, en verde: `validate-backend` 166/166 y `passkeys-pg18` 18/18 |
| HTTP | 0 peticiones en la ventana. No hubo tráfico, así que no hay 5xx |
| Registros | 0 errores o avisos de la app, aparte del SIGTERM esperado del contenedor anterior `89477a06`. 0 `PostgreSQL client error`. 0 ERROR, FATAL o PANIC en PostgreSQL. Las líneas «error» de pgBackRest son INFO del archivado de WAL |
| Memoria | Backend estable entre 191 y 198 MB (antes, unos 324 MB). Base de datos estable en unos 224 MB |
| CPU | Backend por debajo de 0,007 núcleos. Base de datos por debajo de 0,009 |
| Reversión | `89477a06` sigue disponible para volver a desplegarse |
| PR congelados | #365, #386 y #388 sin cambios. Network, Connect y MFA sin tocar |

**Resultado:** integración conforme.

**Limitación:** no hubo tráfico real en la ventana. La protección contra un corte de PostgreSQL con un cliente en uso está probada en la CI (`verifyDbConnectionLoss` 8/8), no en producción.
