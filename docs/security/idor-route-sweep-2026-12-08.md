# Auditoría de 14 puntos — barrido de IDOR y aislamiento (fase 2, punto 11) · 8-dic-2026

Commit auditado: `d90e33f` (código idéntico al desplegado `ca4130f`; la diferencia son solo 3 documentos).

`scripts/verifyCrossTenantRouteSweep.ts` lee las rutas del enrutador de Express ya montado (485, también las que se
construyen con plantillas), rellena cada parámetro con un id REAL de la agencia víctima cuando existe y las dispara
con atacantes de todas las modalidades y roles: agencia (administración, supervisión, cuidador, familiar), hogar
(administración y administración de establecimiento), independiente, ETNARA Central y, dentro de la víctima, un
familiar de otro residente y un cuidador no asignado. La app corre como app_runtime.

## Resultado

Ver la salida abajo: 4.597 peticiones, ninguna 2xx con organización ajena, ningún dato de la víctima en ninguna
respuesta, ningún 5xx, y la huella de las 115 tablas con organization_id de la víctima idéntica antes y después.

## Controles de que el barrido detecta fallos

- Con la comprobación de membresía de `withTenantContext` desactivada a propósito (y la app como superusuario, sin
  RLS): **99 hallazgos** «2xx con organización ajena». El barrido sí detecta un IDOR real.
- Con la app como superusuario pero el código intacto: 0 hallazgos. La autorización de la aplicación sola ya bloquea
  todo; RLS es una segunda capa independiente (verificada aparte por verifyCrossTenantRls.ts).

## Límites

- Las mutaciones se envían con cuerpo vacío: muchas responden 400 por validación antes de llegar a la autorización.
  La huella de la víctima cubre el resultado (nada cambió), pero no prueba cada rama de autorización de escritura.
- Parámetros sin datos en la víctima (facturas, fotos, contratos…) reciben un UUID nuevo: prueban 4xx y ausencia de
  5xx, no la lectura de un recurso existente.
- ETNARA Central responde 2xx en sus 7 rutas /platform/organizations/:id/* por diseño; sus respuestas pasan el mismo
  control de datos (ningún id ni apellido de residentes).

## Salida

| Comprobación | Resultado | Detalle |
|---|---|---|
| La app de la prueba corre como app_runtime sin poder saltarse RLS | PASS | {"r":"app_runtime","bypass":false} |
| Rutas descubiertas en el enrutador (no listadas a mano) | PASS | 485 rutas |
| V1 · ninguna ruta de organización responde 2xx a un atacante con la organización de A | PASS | [] |
| V1/V2/V3 · ningún id ni apellido de A aparece en respuestas a atacantes | PASS | [] |
| Ninguna respuesta 5xx en todo el barrido | PASS | [] |
| Mutaciones de atacantes no cambiaron ninguna fila de A (huella de todas las tablas con organization_id) | PASS | {"tablas":115,"cambiadas":[]} |
| Cobertura | PASS | {"requests":4597,"withRealIds":1741,"v1":3016,"v2":1483,"v3":98,"centralPlatformByDesign":7,"status":{"200":145,"400":653,"403":2920,"404":871,"409":8},"rutasConOrganizacion":377,"parametrosConIdReal":["organizationId","orgId","recipientId","careRecipientId","residentId","shiftId","establishmentId","locationId","careEventId","conversationId","notificationId","relationshipId","verificationId","timesheetId","assignmentId","membershipId","workerId"]} |

CROSS_TENANT_SWEEP 7/7 PASS
