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

- Cerrado el 8-dic (V4): con cuerpo vacío, 48 de las 201 escrituras respondían 400/422 por validación antes de la
  autorización. Cada una tiene ahora un cuerpo válido (datos ficticios, ids reales de A). Los 476 envíos de atacantes
  recibieron 403/404; el actor legítimo de A pasó la validación con el mismo cuerpo en las 48 (ningún 400/422); la
  huella de A y sus 26 tablas de auditoría, eventos, avisos e intentos quedaron sin cambios. Resultado: 201 de 201
  escrituras con la autorización comprobada. Una ruta nueva que responda 400 sin cuerpo en el catálogo hace fallar el CI.
- Parámetros sin datos en la víctima (facturas, fotos, contratos…) reciben un UUID nuevo: prueban 4xx y ausencia de
  5xx, no la lectura de un recurso existente.
- ETNARA Central responde 2xx en sus 7 rutas /platform/organizations/:id/* por diseño; sus respuestas pasan el mismo
  control de datos (ningún id ni apellido de residentes).

## Salida (8-dic, con V4)

| Comprobación | Resultado | Detalle |
|---|---|---|
| La app de la prueba corre como app_runtime sin poder saltarse RLS | PASS | {"r":"app_runtime","bypass":false} |
| Rutas descubiertas en el enrutador (no listadas a mano) | PASS | 485 rutas |
| V1 · ninguna ruta de organización responde 2xx a un atacante con la organización de A | PASS | [] |
| V1/V2/V3 · ningún id ni apellido de A aparece en respuestas a atacantes | PASS | [] |
| Ninguna respuesta 5xx en todo el barrido | PASS | [] |
| Mutaciones de atacantes no cambiaron ninguna fila de A (huella de todas las tablas con organization_id) | PASS | {"tablas":115,"cambiadas":[]} |
| V4 · cada escritura que respondía 400/422 con cuerpo vacío tiene un cuerpo válido en el catálogo | PASS | {"pendientes":48,"sinCuerpo":[]} |
| V4 · con cuerpo VÁLIDO, todos los atacantes reciben 401/403/404 (nunca 2xx, 400/422 ni 409) | PASS | {"solicitudes":476,"noDenegadas":[]} |
| V4 · control: el actor legítimo de A pasa la validación con el mismo cuerpo (no 400/422) | PASS | {"rutas":48,"cuerpoInvalido":[],"estados":{"200":9,"201":11,"403":7,"404":15,"409":6}} |
| V4 · sin efectos secundarios en A: auditoría, eventos, avisos e intentos sin filas nuevas tras los atacantes | PASS | {"tablas":26,"cambiadas":[]} |
| Escrituras con autorización COMPROBADA (403/404 con la organización ajena; V1 con cuerpo vacío o V4 con cuerpo válido) | PASS | 201 de 201 (V4: 48) |
| Escrituras NO verificadas (400/422 antes de la autorización y sin cuerpo válido comprobado) | PASS | 0 de 201 |
| Cobertura | PASS | {"requests":5073,"withRealIds":1733,"v1":3016,"v2":1483,"v3":98,"centralPlatformByDesign":7,"status":{"200":145,"400":653,"403":2920,"404":871,"409":8},"rutasConOrganizacion":377,"parametrosConIdReal":["organizationId","orgId","recipientId","careRecipientId","residentId","shiftId","establishmentId","locationId","careEventId","conversationId","notificationId","relationshipId","verificationId","assignmentId","membershipId","workerId"]} |

CROSS_TENANT_SWEEP 13/13 PASS

El barrido levanta su propio S3 local (moto, sin servicios externos): la subida legítima del control termina en 200. Ninguna respuesta 5xx se acepta como válida, ni en atacantes ni en el control. Error encontrado por el control V4 (500 al retirar una asignación con hoja de horas): se corrige en un PR aparte (backend, rama claude/seguridad-retiro-asignacion-historica).

### V4 por ruta (estados de los atacantes → estado del actor legítimo de control):
- PATCH /organizations/:organizationId/care-recipients/:recipientId · atacantes 403 · control admin 200
- PATCH /organizations/:organizationId/shifts/:shiftId · atacantes 403 · control admin 200
- PATCH /organizations/:organizationId/shifts/:shiftId/assignments/:assignmentId · atacantes 403 · control admin 409
- PATCH /organizations/:organizationId/workers/:workerId/credentials/:credentialId · atacantes 403/404 · control admin 200
- PATCH /platform/organizations/:organizationId/lifecycle · atacantes 403 · control central 409
- POST /organizations/:orgId/wallet-verifications/:verificationId/annul · atacantes 403 · control admin 403
- POST /organizations/:orgId/wallet-viewers · atacantes 403 · control admin 200
- POST /organizations/:orgId/workers/:workerId/shared-credentials/:grantId/verification · atacantes 403/404 · control admin 404
- POST /organizations/:organizationId/access-invitations · atacantes 403 · control admin 201
- POST /organizations/:organizationId/care-recipients · atacantes 403 · control admin 201
- POST /organizations/:organizationId/care-recipients/:recipientId/care-plan · atacantes 403 · control admin 201
- POST /organizations/:organizationId/care-recipients/:recipientId/family-invitations · atacantes 403 · control admin 201
- POST /organizations/:organizationId/care-recipients/:recipientId/location-change-requests/:requestId/resolve · atacantes 403 · control admin 404
- POST /organizations/:organizationId/care-recipients/:recipientId/service-locations · atacantes 403 · control admin 201
- POST /organizations/:organizationId/care-recipients/:recipientId/service-locations/:locationId/confirm-gps · atacantes 403 · control admin 404
- POST /organizations/:organizationId/care-recipients/:recipientId/service-locations/reassign-shifts · atacantes 403 · control admin 404
- POST /organizations/:organizationId/conversations/:conversationId/messages · atacantes 403/404 · control admin 404
- POST /organizations/:organizationId/incident-closers · atacantes 403 · control admin 409
- POST /organizations/:organizationId/incidents · atacantes 403/404 · control admin 403
- POST /organizations/:organizationId/incidents/:incidentId/assign · atacantes 403 · control admin 404
- POST /organizations/:organizationId/incidents/:incidentId/attachments · atacantes 403/404 · control admin 404
- POST /organizations/:organizationId/incidents/:incidentId/status · atacantes 403 · control admin 404
- POST /organizations/:organizationId/incidents/:incidentId/timeline · atacantes 403/404 · control admin 404
- POST /organizations/:organizationId/me/credentials/:credentialId/documents/:fileId/content · atacantes 403/404 · control worker 404
- POST /organizations/:organizationId/me/credentials/:credentialId/documents/upload-url · atacantes 403/404 · control worker 404
- POST /organizations/:organizationId/me/shifts/:shiftId/respond · atacantes 403/404 · control worker 404
- POST /organizations/:organizationId/observations · atacantes 403/404 · control admin 403
- POST /organizations/:organizationId/observations/:observationId/escalate · atacantes 403 · control admin 404
- POST /organizations/:organizationId/practice/documents · atacantes 403 · control admin 403
- POST /organizations/:organizationId/shift-closures/:closureId/rectify · atacantes 403 · control admin 404
- POST /organizations/:organizationId/shifts · atacantes 403 · control admin 201
- POST /organizations/:organizationId/shifts/:shiftId/assignments · atacantes 403 · control admin 201
- POST /organizations/:organizationId/shifts/:shiftId/care-events · atacantes 403/404 · control admin 403
- POST /organizations/:organizationId/shifts/:shiftId/check-in · atacantes 403/404 · control worker 404
- POST /organizations/:organizationId/shifts/:shiftId/close-without-service · atacantes 403 · control admin 409
- POST /organizations/:organizationId/shifts/:shiftId/verification/omitted-visit-correction · atacantes 403 · control admin 409
- POST /organizations/:organizationId/shifts/:shiftId/verification/supervisor-override · atacantes 403 · control admin 201
- POST /organizations/:organizationId/workers/:workerId/credentials · atacantes 403/404 · control admin 201
- POST /organizations/:organizationId/workers/:workerId/credentials/:credentialId/documents/:fileId/content · atacantes 403 · control admin 200
- POST /organizations/:organizationId/workers/:workerId/credentials/:credentialId/documents/upload-url · atacantes 403 · control admin 201
- POST /platform/organizations/:organizationId/admin-invitations · atacantes 403 · control central 201
- POST /platform/organizations/:organizationId/billing-manager · atacantes 403 · control central 409
- PUT /organizations/:organizationId/care-recipients/:recipientId/family-location-permissions/:relationshipId · atacantes 403 · control admin 200
- PUT /organizations/:organizationId/compliance/configuration · atacantes 403 · control admin 200
- PUT /organizations/:organizationId/me/availability · atacantes 403/404 · control worker 200
- PUT /organizations/:organizationId/practice/profile · atacantes 403 · control admin 403
- PUT /organizations/:organizationId/practice/requirements · atacantes 403 · control admin 403
- PUT /platform/organizations/:organizationId/features/:featureCode · atacantes 403 · control central 200
