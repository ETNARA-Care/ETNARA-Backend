# Registro de remediación: pendientes surgidos de la integración controlada (actualizado 14-dic-2026, cierre del paso 2)

El registro principal es `05-PLAN-REMEDIACION-30.md` del paquete de DUET; sus identificadores (B-xxx, A-xxx, R-xx, D-xx)
**no se repiten aquí**. Este archivo solo recoge lo que surgió o cambió durante la integración, con su vínculo a DUET
cuando lo hay.

| ID | Origen | Estado | Qué falta | Vínculo |
|---|---|---|---|---|
| PUSH-211 | La limpieza de Web Push fallaba (23514) desde el 10-dic | **Cerrado**, nivel 6 (13-dic) | — | #347 y la 211 |
| B-003 / O-A2 | El limitador de inicio de sesión se puede vaciar llenando el almacén | **Abierto, prioridad antes del lanzamiento comercial** (Rafa, 14-dic). Oleada 1 de DUET; #344 lo encarece pero no lo cierra | Limitador persistente por cuenta | 05-PLAN, dictamen A |
| REC-PASO2-1 | Recuperación de contraseña: no se verificó en producción ni la llegada del correo ni el cambio completo, y sus límites viven en memoria | Abierto, **media provisional** (GPT, 14-dic). **No se cierra con la recepción sola** | E1a, E1b y E2 de 3B-3 (proceso completo validado); limitador persistente (B-003) | PASO-2 §10.3 y §10.4 |
| CORS-PASO2-1 | En producción no se observaron las cabeceras CORS ni se probaron orígenes ajenos; lo cubre la CI | Informativo | Observarlo cuando se active Cloudflare | PASO-2 §10.3 |
| PASO2 | Backend #344 desplegado (6def808, b93a12a0) | **Cerrado** (14-dic, GPT conforme con observaciones) | — | PASO-2-INFORME-GPT |
| PASO1-OBS-1 | #343 y #344: la vigilancia no tuvo tráfico y la prueba funcional se delegó en DUET | Aceptado por Rafa con observaciones (14-dic) | Resultado de las pruebas de DUET (sección 11 de PASO-1) | PASO-1-EVIDENCIA |
| INT-ORIGEN-1 | `ALLOWED_ORIGIN` mantiene `https://etnara-care.github.io`, que ya no hace falta | Abierto (decisión) | Quitarlo cuando se active Cloudflare; es un cambio de variable | PASO-2 §4 |
| INT-HEALTH-1 | `HEALTH_DB_TOKEN` no debe definirse sin decidir el monitor | Abierto (decisión) | D-08 | R-04 |
| D04-OBS-1 | Una hoja de horas pendiente de demostración (50 min fuera de la ventana de la 200) | Abierto (decisión) | Revisarla o dejarla antes del paso 5 | D-04, D-01 K1c |
| D05-OBS-1 | La única membresía que revocaría la 210 es de una organización de demostración, pero usa un correo personal y no se ha confirmado que la persona sea ficticia | Cerrado como D-05; queda la observación | Opcional: confirmar quién es antes del paso 4 | D-01 K2b |
| D01-OBS-1 | La consola de datos de Railway no abre la sesión en solo lectura | Informativo | Para futuras consultas: un `SELECT` revisado por ejecución | D-01 |
| INT-PG18-1 | La CI usa PostgreSQL 16 y producción 18 | Abierto | D-02: instalación oficial bloqueada por la red de la sesión, o ensayo con infraestructura si Rafa lo decide | D-02, R-03 |
| INT-TMP-1 | El proyecto `etnara-tmp-integracion` (ocho servicios, ≈ $7/mes o más) sigue activo | Abierto (decisión) | Retirarlo o conservarlo | Inventario del 13-dic |
| INT-CONFLICTO-1 | B-007 cambia los mismos archivos que mis PR abiertos #334 y #340 | Abierto | Actualizar #334 y #340 después del paso 5 | PLAN-v3 §2 |
| INT-CI-1 | El paso 193 de la CI necesita la corrección de B-007 0004 (R-18); solo se comprobará en GitHub al convertir B-007 en PR | Abierto | D-07, paso 5 | R-18 |
| D10-CORRECCION | El 13-dic se dio D-10 por resuelto porque el respaldo n.º 12 se creó sin error. El 14-dic a las 20:53 UTC, Railway rechazó «Antes de 199 (#345)» con «Plan limit of 10 backups per volume exceeded». **D-10 no estaba resuelto**: el límite de 10 se aplica (hay 12 manuales) | **Abierto.** El paso 3A se hizo con la excepción (b) autorizada por Rafa (14-dic 16:54 AST), sin borrar ningún respaldo | **Alternativa conservadora elegida** por Rafa (14-dic): presentar los 3 más antiguos y alternativas de retención sin separación obligatoria de 7 días; nada borrado | PASO-3B-PAQUETE-EJECUCION §1 | D-10, D-01 R6, PASO-3 §5 |
| PASO3A | Backend #345 desplegado (b429367, 9d584609), 199 aplicada, segundo factor inactivo | **Cerrado definitivamente** (14-dic, 19:55 AST): GPT conforme con observaciones y conformidad final del Auditor B (PASO-3A-EVIDENCIA §8.6) | — | PASO-3A-INFORME-GPT §11 |
| B-004 | Segundo factor para cuentas privilegiadas | **Abierto** hasta validar 3C (GPT, 14-dic). Desplegado e inactivo (3A); la inscripción voluntaria va antes de la obligatoria, opción (ii) | 3B (siete autorizaciones) y 3C | PASO-3B-PAQUETE-EJECUCION |

| 3B-0 | Respaldos: borrados 70f04c86, 6bd293e7 y 1503efd7 (por Rafa, 14-dic) | **Cerrado** 14-dic | Quedan 9 de 10 (1 hueco; objetivo ≥ 2). PITR activo. #4 y #5 de #341 intactos. Política R1–R3, borrados futuros por id |
| D10-INC-1 | Borrado no contemplado de `3a495c4c` (25-oct 17:14 UTC) durante la segunda fase de D-10 | **Aceptado** por Rafa (14-dic, 20:17) | Irreversible; contenido no verificado; causa sin atribuir. Quedan 6 respaldos, que se conservan |
| D10-FASE2 | Borrados autorizados de `e332ea9c` y `1a84b873` | Hecho | 6 de 10; PITR activo; #341 intacto. Estimación original corregida: 884 MB (DUET), no 980 |
| INV-PGDUMP-1 | `etnara-tmp-pgdump-respaldo` (`d54232b1`) en el proyecto de producción, sin documentar, nunca desplegado, con 2 cambios pendientes | **Abierto** | No aplicar, desplegar, eliminar ni leer secretos. Coste ≈ $0 |
| IC-1 | Pérdida de un código de recuperación si falla Resend al cambiar de aplicación (regresión de R-07) | Diseño favorable | Corrección obligatoria en 3B-1; pruebas M37–M42 antes de pedir la fusión |
| IC-3 | Inscripción solo para la cuenta de Rafa durante 3B | Diseño | Backend y frontend; M45–M48 |
| TTL-1 | Caducidades de 5, 10 y 15 minutos descuadradas | Diseño | §2.2 quinquies |
| 3B-4 | Respaldo «Antes de 3B segundo factor (#345)» `3962244c-6028-4d41-b27f-139b787ad932` | **Cerrado** 15-dic 00:21 UTC | 1108 MB / 17 MB exclusivos; se conserva hasta que se borre; ≈ $0,003 al mes. 7 de 10. Disponible para restaurar, sin prueba de restauración |
| 3B-1 | R-07 + IC-1 + IC-3 + caducidades: backend PR #350 (borrador), commit `848e41e` sobre `b429367` | Implementado; CI verde (154/154) | Pendiente: revisión de GPT y validación de DUET; después, D-11. Sin merge, despliegue, migración ni variables |
| 3B-1 dictamen | GPT 15-dic: favorable a la fusión controlada con condiciones (PR #350, `848e41e`) | D-11 preparado | Ver PASO-3B-1-D11.md |
| 3B1-CONC | Corrección de concurrencia (DUET, pregunta 1) | Abierto | **Obligatorio antes de 3B-6** |
| C-1 | DUET, pregunta 2 | Abierto | Se corrige en 3B-2; MFA desactivado |
| R07-RESTO | Contratos y correos de cuidadores sin tiempo límite ni idempotencia | Abierto | **Obligatorio antes de la apertura comercial** |
| 3B1-HKDF | HKDF y hash con clave para el código de correo | Abierto | **Obligatorio antes de activar MFA** |
| 3B1-UX | QR, caducidades, bloqueos, envíos no confirmados y tiempos de espera del frontend | Abierto | Antes de 3B-6 |
| CI-EDGE-1 | Fallo temporal de `edgeSecurityHttp` en la validación de DUET | Observación | No es una regresión confirmada; se vigila |
| INV-PGDUMP-1 (actualización) | `d54232b1` y el parche `056b9dd2` pertenecen a la línea N1 (respaldo cifrado antes de #339). La frase sellada de Rafa está pendiente de aplicar. El servicio no tiene fuente, así que no ejecuta nada | **Se recomienda no descartarlo** | Si se descarta, se pierde la frase de N1; comprobarlo antes y después del despliegue de #350 |
| 3B-1 · inscripciones | Consulta de solo lectura de Rafa el 15-dic: 0 / 0 / 0 / 0 | Satisfactoria (GPT) | Evidencia en PASO-3B-1-D11.md §2 |
| 3B-1 D-11 | Merge `768ba19` y despliegue `058a66ea` SUCCESS (15-dic, 23:20 UTC). 30 min sin errores ni 5xx; el parche `056b9dd2` no se aplicó | **Desplegado** | Pendiente: confirmación manual de Rafa (inicio de sesión y correo de recuperación) |
| 3B-1 / D-11 | Inicio de sesión y recuperación de contraseña confirmados en Railway (16-dic, 00:32 UTC): login 200 sin reto, reset 200 y «accepted by provider»; 0 errores y 0 respuestas 5xx | **CERRADO** (15-dic, 20:33 AST) | Siguiente: 3B-3 (PASO-3B-3-PLAN.md) |
