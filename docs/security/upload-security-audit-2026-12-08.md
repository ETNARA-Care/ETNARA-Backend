# Auditoría de seguridad de 14 puntos — punto 12: subida y entrega de archivos (8-dic-2026)

Commit auditado: `d90e33f0274c6314d76d604ba9b97d2d8331806a` (main). Es el mismo commit desplegado en Railway
(servicio etnara-care-backend-staging, despliegue `c0a213bb`, 8-dic-2026 14:15 UTC).

## Hallazgo (confirmado en ejecución, no solo por lectura)

`POST …/establishments/:id/documents` y `POST …/residents/:id/documents` guardaban el `Content-Type` que enviaba el
navegador, sin mirar el contenido, y la URL firmada lo devolvía `inline` con ese mismo tipo. Con
`scripts/verifyUploadSecurity.ts` contra `d90e33f` (base y S3 locales, app_runtime): HTML, SVG con script, `.doc`,
un ejecutable ELF y un PDF con JavaScript se aceptaron (201) y se guardaron; un registro `text/html` se entregó como
`text/html` en línea. Resultado: **7/28 PASS** (salida completa abajo). Con esta rama: **28/28 PASS**.

Impacto: una cuenta con permiso de gestión (o robada) podía dejar una página HTML que se abre en el dominio del
bucket al consultarla otra persona (phishing, robo de credenciales escritas en la página). No alcanza la sesión de la
app (otro origen y el token vive en sessionStorage).

## Inventario de endpoints de subida

| Endpoint | Antes | Ahora |
|---|---|---|
| Documentos de establecimiento | sin inspección | PDF/JPEG/PNG por contenido; imágenes reescritas |
| Documentos de residentes | sin inspección | PDF, imágenes (reescritas como JPEG) y .docx estricto |
| Credenciales (cuidador y agencia) | solo Content-Type declarado | contenido = tipo declarado; PDF inspeccionado; imagen decodificada entera (sin reescribir: tamaño ya registrado) |
| Formulario de consentimiento de fotos | PDF guardado sin inspección | PDF inspeccionado |
| Word original de contratos (Central) | solo el nombre .docx | .docx estricto |
| Cartera del cuidador (191) | inspección completa | sin cambios |
| Fotos de actividad | reescritura por contenido | sin cambios |
| Logo de facturación | firma + reproceso | sin cambios |

Prueba que lo mantiene: `tests/uploadInspection.test.ts` falla si aparece otro llamador de `uploadPrivateObject`.

## Controles

- Lista explícita por endpoint; el tipo lo decide la firma + estructura. Nunca HTML, SVG, XML, `.doc` (OLE), RTF,
  ejecutables, ZIP genéricos.
- PDF: inspección de la cartera (JavaScript/Launch/incrustados/XFA/cifrado, también comprimidos u ofuscados; tope de
  40 MB descomprimidos).
- Imágenes: decodificación completa con límite de 60 MP y reescritura a JPEG (elimina políglotas y EXIF/GPS).
- `.docx`: sin datos antes/después del ZIP ni comentario, sin ZIP64 ni cifrado, rutas y nombres seguros y únicos,
  ≤1000 entradas, ≤60 MB declarados, ratio ≤150, sin macros/ActiveX/incrustados; solo se descomprime
  `[Content_Types].xml` (≤1 MB) y se verifica el tipo principal.
- Tamaño: el cuerpo se lee con tope real (413) y solo con sesión; antes se seguía leyendo aunque se descartara.
- Memoria: como mucho 3 inspecciones a la vez y 12 en cola; después 503 `UPLOAD_BUSY`.
- Entrega por URL firmada: solo PDF/JPEG/PNG/WebP en línea; Word como descarga; cualquier otro tipo guardado (también
  registros antiguos) como `application/octet-stream` + `attachment`; `Cache-Control: private, no-store`; nombre con
  `filename*` UTF-8. S3 no permite `X-Content-Type-Options` en una URL firmada: el tipo neutro es la defensa. Las
  descargas transmitidas por el backend ya llevaban `nosniff` + `CSP sandbox`.

## Riesgo residual

- La inspección de PDF es heurística; no sustituye un antivirus (ya registrado como bloqueante de activación).
- Los PDF guardados antes de este cambio no se reinspeccionan (se entregan como PDF). Ver consultas de solo lectura en
  `ops/upload-security-readonly-review.sql`.
- `.doc` antiguo deja de aceptarse en documentos de residentes (la pantalla lo ofrecía); el PR del frontend ajusta el selector.

## Evidencia: `scripts/verifyUploadSecurity.ts` contra `d90e33f` (antes)

| Comprobación | Resultado | Detalle |
|---|---|---|
| La app de la prueba corre como app_runtime sin poder saltarse RLS | PASS | {"r":"app_runtime","bypass":false} |
| [establecimiento] HTML declarado como PDF: 415 UPLOAD_TYPE_NOT_ALLOWED | FAIL | 201 undefined |
| [establecimiento] HTML declarado como text/html: 415 UPLOAD_TYPE_NOT_ALLOWED | FAIL | 201 undefined |
| [establecimiento] SVG con script declarado como PNG: 415 UPLOAD_TYPE_NOT_ALLOWED | FAIL | 201 undefined |
| [establecimiento] Word antiguo (.doc, OLE): 415 UPLOAD_TYPE_NOT_ALLOWED | FAIL | 201 undefined |
| [establecimiento] Ejecutable ELF como PDF: 415 UPLOAD_TYPE_NOT_ALLOWED | FAIL | 201 undefined |
| [establecimiento] PDF con JavaScript comprimido: 422 UPLOAD_PDF_ACTIVE_CONTENT | FAIL | 201 undefined |
| [establecimiento] PDF declarado como imagen: 415 UPLOAD_TYPE_MISMATCH | FAIL | 201 undefined |
| [establecimiento] Más de 10 MB: 413 FILE_TOO_LARGE | PASS | 413 FILE_TOO_LARGE |
| [establecimiento] Ningún rechazo dejó fila ni objeto | FAIL | {"rows":[0,7],"objects":[0,7]} |
| [residente] HTML declarado como PDF: 415 UPLOAD_TYPE_NOT_ALLOWED | FAIL | 201 undefined |
| [residente] HTML declarado como text/html: 415 UPLOAD_TYPE_NOT_ALLOWED | FAIL | 201 undefined |
| [residente] SVG con script declarado como PNG: 415 UPLOAD_TYPE_NOT_ALLOWED | FAIL | 201 undefined |
| [residente] Word antiguo (.doc, OLE): 415 UPLOAD_TYPE_NOT_ALLOWED | FAIL | 201 undefined |
| [residente] Ejecutable ELF como PDF: 415 UPLOAD_TYPE_NOT_ALLOWED | FAIL | 201 undefined |
| [residente] PDF con JavaScript comprimido: 422 UPLOAD_PDF_ACTIVE_CONTENT | FAIL | 201 undefined |
| [residente] PDF declarado como imagen: 415 UPLOAD_TYPE_MISMATCH | FAIL | 201 undefined |
| [residente] Más de 10 MB: 413 FILE_TOO_LARGE | PASS | 413 FILE_TOO_LARGE |
| [residente] Ningún rechazo dejó fila ni objeto | FAIL | {"rows":[7,14],"objects":[7,14]} |
| Sin sesión: 401 antes de leer el cuerpo | PASS | 401 |
| [establecimiento] PDF limpio: 201 con tipo application/pdf | PASS | 201 |
| [establecimiento] Word no está en su lista: 415 | FAIL | 201 |
| [residente] Imagen con HTML pegado: 201, guardada como JPEG reescrito sin el HTML, nombre con extensión real | FAIL | {"status":201,"type":"image/png","name":"receta.png.html"} |
| [residente] Word .docx real: 201 | PASS | 201 |
| Entrega PDF: en línea con application/pdf y no-store | FAIL | {"status":200,"type":"application/pdf","disposition":"inline; filename=\"Licencia sanitaria.pdf\"","cache":null} |
| Entrega Word: siempre como descarga | FAIL | {"status":200,"type":"application/vnd.openxmlformats-officedocument.wordprocessingml.document","disposition":"inline; filename=\"plan de cuidado.docx\"","cache":null} |
| Registro antiguo text/html: se entrega como application/octet-stream y descarga forzada | FAIL | {"status":200,"type":"text/html","disposition":"inline; filename=\"viejo.html\"","cache":null} |
| El registro antiguo no se modificó (solo cambia cómo se entrega) | PASS | {"content_type":"text/html"} |

7/28 PASS

## Evidencia: la misma prueba con esta rama (después)

| Comprobación | Resultado | Detalle |
|---|---|---|
| La app de la prueba corre como app_runtime sin poder saltarse RLS | PASS | {"r":"app_runtime","bypass":false} |
| [establecimiento] HTML declarado como PDF: 415 UPLOAD_TYPE_NOT_ALLOWED | PASS | 415 UPLOAD_TYPE_NOT_ALLOWED |
| [establecimiento] HTML declarado como text/html: 415 UPLOAD_TYPE_NOT_ALLOWED | PASS | 415 UPLOAD_TYPE_NOT_ALLOWED |
| [establecimiento] SVG con script declarado como PNG: 415 UPLOAD_TYPE_NOT_ALLOWED | PASS | 415 UPLOAD_TYPE_NOT_ALLOWED |
| [establecimiento] Word antiguo (.doc, OLE): 415 UPLOAD_TYPE_NOT_ALLOWED | PASS | 415 UPLOAD_TYPE_NOT_ALLOWED |
| [establecimiento] Ejecutable ELF como PDF: 415 UPLOAD_TYPE_NOT_ALLOWED | PASS | 415 UPLOAD_TYPE_NOT_ALLOWED |
| [establecimiento] PDF con JavaScript comprimido: 422 UPLOAD_PDF_ACTIVE_CONTENT | PASS | 422 UPLOAD_PDF_ACTIVE_CONTENT |
| [establecimiento] PDF declarado como imagen: 415 UPLOAD_TYPE_MISMATCH | PASS | 415 UPLOAD_TYPE_MISMATCH |
| [establecimiento] Más de 10 MB: 413 FILE_TOO_LARGE | PASS | 413 FILE_TOO_LARGE |
| [establecimiento] Ningún rechazo dejó fila ni objeto | PASS | {"rows":[0,0],"objects":[0,0]} |
| [residente] HTML declarado como PDF: 415 UPLOAD_TYPE_NOT_ALLOWED | PASS | 415 UPLOAD_TYPE_NOT_ALLOWED |
| [residente] HTML declarado como text/html: 415 UPLOAD_TYPE_NOT_ALLOWED | PASS | 415 UPLOAD_TYPE_NOT_ALLOWED |
| [residente] SVG con script declarado como PNG: 415 UPLOAD_TYPE_NOT_ALLOWED | PASS | 415 UPLOAD_TYPE_NOT_ALLOWED |
| [residente] Word antiguo (.doc, OLE): 415 UPLOAD_TYPE_NOT_ALLOWED | PASS | 415 UPLOAD_TYPE_NOT_ALLOWED |
| [residente] Ejecutable ELF como PDF: 415 UPLOAD_TYPE_NOT_ALLOWED | PASS | 415 UPLOAD_TYPE_NOT_ALLOWED |
| [residente] PDF con JavaScript comprimido: 422 UPLOAD_PDF_ACTIVE_CONTENT | PASS | 422 UPLOAD_PDF_ACTIVE_CONTENT |
| [residente] PDF declarado como imagen: 415 UPLOAD_TYPE_MISMATCH | PASS | 415 UPLOAD_TYPE_MISMATCH |
| [residente] Más de 10 MB: 413 FILE_TOO_LARGE | PASS | 413 FILE_TOO_LARGE |
| [residente] Ningún rechazo dejó fila ni objeto | PASS | {"rows":[0,0],"objects":[0,0]} |
| Sin sesión: 401 antes de leer el cuerpo | PASS | 401 |
| [establecimiento] PDF limpio: 201 con tipo application/pdf | PASS | 201 |
| [establecimiento] Word no está en su lista: 415 | PASS | 415 |
| [residente] Imagen con HTML pegado: 201, guardada como JPEG reescrito sin el HTML, nombre con extensión real | PASS | {"status":201,"type":"image/jpeg","name":"receta.jpg"} |
| [residente] Word .docx real: 201 | PASS | 201 |
| Entrega PDF: en línea con application/pdf y no-store | PASS | {"status":200,"type":"application/pdf","disposition":"inline; filename=\"Licencia sanitaria.pdf\"; filename*=UTF-8''Licencia%20sanitaria.pdf","cache":"private, no-store, max-age=0"} |
| Entrega Word: siempre como descarga | PASS | {"status":200,"type":"application/vnd.openxmlformats-officedocument.wordprocessingml.document","disposition":"attachment; filename=\"plan de cuidado.docx\"; filename*=UTF-8''plan%20de%20cuidado.docx","cache":"private, no-store, max-age=0"} |
| Registro antiguo text/html: se entrega como application/octet-stream y descarga forzada | PASS | {"status":200,"type":"application/octet-stream","disposition":"attachment; filename=\"viejo.html\"; filename*=UTF-8''viejo.html","cache":"private, no-store, max-age=0"} |
| El registro antiguo no se modificó (solo cambia cómo se entrega) | PASS | {"content_type":"text/html"} |

28/28 PASS
