# Validación transversal de archivos (8-dic-2026)

Se apila sobre el backend #321, que añade la inspección común (`uploadInspection.ts`) en las cinco entradas que no
inspeccionaban. Este cambio no repite esa inspección: crea el **registro único** de puntos de entrada y las pruebas que
impiden que una entrada quede fuera.

## Puntos de entrada (registro: `src/modules/storage/uploadEntryPoints.ts`)

| Entrada | Ruta | Acepta | Inspección | Guarda |
|---|---|---|---|---|
| Documentos de establecimiento | `POST …/establishments/:id/documents` | PDF, JPEG, PNG (10 MB) | `inspectUpload` | PDF tal cual; imágenes reescritas como JPEG |
| Documentos de residentes | `POST …/residents/:id/documents` | PDF, JPEG, PNG, WebP, HEIC, .docx (10 MB) | `inspectUpload` | PDF y .docx tal cual; imágenes reescritas |
| Credenciales del cuidador | `POST …/me/credentials/:id/documents/:fileId/content` | PDF, JPEG, PNG, mismo tipo y tamaño registrados | `inspectUpload` sin reescritura | tal cual |
| Credenciales (agencia) | `POST …/workers/:id/credentials/:id/documents/:fileId/content` | igual | igual | tal cual |
| Word de contratos (Central) | `POST /platform/contracts/versions/:id/source-file` | .docx estricto (10 MB) | `inspectDocx` | tal cual |
| Cartera del cuidador | `POST /me/wallet/credentials/:id/files` | PDF, JPEG, PNG (10 MB) | `inspectWalletUpload` | PDF tal cual; imágenes reescritas |
| Fotos de actividad | `POST …/care-events/:id/photo` | JPEG, PNG, WebP, HEIC | `sanitizeImage` | siempre JPEG reescrito, sin metadatos |
| Consentimiento de fotos | `POST …/care-recipients/:id/photo-consents` | PDF o imagen | `sanitizeConsentForm` | PDF inspeccionado; imágenes reescritas |
| Logo de facturación | `POST …/billing/settings/logo` | PNG, JPEG, WebP (5 MB) | `processLogo` | un PNG optimizado; el original nunca |

No hay otras: ni formularios multiparte, ni archivos en base64 dentro de JSON, ni URL firmadas de subida. La única que
existía (`createPrivateUploadUrl`) no la usaba nadie y se eliminó: con ella el navegador escribía directo en el bucket.

Cada entrada conserva sus restricciones propias (tipos, topes, reescritura o no). Las listas y topes de las entradas
comunes ya no se repiten en cada router: vienen de `UPLOAD_POLICIES`.

## Pruebas

- `tests/uploadEntryPoints.test.ts`
  - **Cobertura (estática):** las rutas con cuerpo binario son exactamente las del registro; la inspección declarada
    se llama donde se dice; solo cuatro módulos escriben en el almacenamiento; no hay URL firmada de subida, ni
    bibliotecas multiparte, ni decodificación de archivos en base64.
  - **Matriz (ejecutada):** la inspección real de las 9 entradas rechaza HTML, SVG con script, .doc, RTF, ejecutables
    ELF y Windows, ZIP genérico, PDF con JavaScript comprimido, archivo vacío, imagen diminuta y PNG truncado; acepta
    sus tipos legítimos; guarda solo tipos seguros; las entradas que reescriben no conservan EXIF.
  - **Controles negativos:** la matriz detecta una inspección que lo acepta todo y otra que solo mira el tipo declarado.
- `scripts/ci/uploadEntryPointsMutationControl.sh` (CI): cinco defectos introducidos a propósito, cada uno detectado.

## Qué NO es

Es validación **estructural**. No es un antivirus: no detecta malware por firmas ni por comportamiento, ni exploits en
decodificadores de imagen o PDF. La capa antivirus sigue pendiente (`docs/security/caregiver-wallet-file-protection.md`).

## Riesgo residual

- **Credenciales:** las imágenes se validan sin reescribirse (el tamaño exacto se registró al iniciar la subida).
  Conservan EXIF (posible ubicación GPS) y cualquier dato añadido detrás de la imagen. Se entregan siempre como imagen,
  así que el navegador no lo ejecuta. Corregirlo exige cambiar el flujo de subida en dos pasos (decisión pendiente).
- Los archivos guardados antes de #321 no se reinspeccionan (ver `ops/upload-security-readonly-review.sql`).
- La inspección de PDF es heurística.
- Cobertura HTTP: #321 prueba por HTTP los documentos de establecimiento y de residentes. Las demás entradas se
  verifican por la inspección real más la cobertura estática de que la ruta la llama; la prueba HTTP de cada una entra
  en la recertificación.
