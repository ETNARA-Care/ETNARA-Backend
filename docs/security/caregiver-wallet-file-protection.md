# Cartera del cuidador (191) — protección contra archivos maliciosos

Estado al 6-dic-2026: **defensa heurística implementada; antivirus dedicado PENDIENTE.** Es una condición para
encender `CAREGIVER_WALLET` en producción. No se ha contratado ningún servicio.

## 1. Lo que ya protege (PR #312, sin costo adicional)

| Riesgo | Defensa | Dónde |
|---|---|---|
| Archivo disfrazado (ejecutable con extensión `.pdf`, HTML, etc.) | El tipo se decide por la firma real del archivo y debe coincidir con el `Content-Type` declarado. Solo PDF, JPEG y PNG | `walletFileInspection.ts` (`detectKind`) |
| PDF con contenido activo | Se rechazan `/JavaScript`, `/JS`, `/Launch`, `/EmbeddedFile(s)`, `/RichMedia`, `/XFA`, `/SubmitForm`, `/ImportData`, `/GoToE`, también con nombres ofuscados (`#xx`) y dentro de flujos comprimidos (FlateDecode, `/ObjStm`) | `inspectPdf` |
| PDF cifrado (no se puede inspeccionar) | Rechazado (`/Encrypt`) | `inspectPdf` |
| PDF truncado o con cabecera falsa | Rechazado (versión `%PDF-1.0`–`2.0` al inicio y `%%EOF` al final) | `inspectPdf` |
| Bomba de compresión | Tope de 40 MB descomprimidos por archivo y 10 000 flujos | `inspectPdf` |
| Imagen con carga oculta o políglota; metadatos (EXIF, GPS, XMP, ICC) | La imagen se decodifica y se vuelve a codificar como JPEG con límite de píxeles: solo sobreviven los píxeles | `sanitizeWalletImage` |
| Tamaño | 10 MB por archivo (antes de leer el cuerpo) y 100 MB por cuidador (en la base) | rutas y migración 191 |
| Nombre malicioso (rutas, caracteres de control) | Se limpia y se fuerza la extensión del tipo real | `safeWalletFilename` |
| Ejecución en el navegador | El archivo nunca se sirve desde el dominio de ETNARA: URL firmada de 60 s del almacenamiento privado, en modo `attachment` | `walletDownloadUrl` |
| Archivo rechazado que quede guardado | La inspección ocurre antes de reservar o subir nada | `uploadWalletFile` |

Pruebas: `tests/caregiverWallet191.test.ts` y `scripts/verifyCaregiverWallet191.ts` (F1–F5).

## 2. Lo que falta: limitaciones conocidas

- La inspección de PDF es **heurística**: no interpreta el PDF completo. Puede no detectar contenido activo en
  filtros encadenados (`[/ASCII85Decode /FlateDecode]`), en flujos con otros filtros (LZW, ASCIIHex) o en
  estructuras dañadas a propósito que algunos lectores reparan.
- No detecta **malware conocido por firma**: por ejemplo, un PDF que explota una vulnerabilidad del lector sin
  usar JavaScript.
- Los PDF se guardan tal como llegan (no se «aplanan»). Una imagen sí se reescribe.

## 3. Opciones evaluadas (ninguna contratada)

| Opción | Qué aporta | Costo y operación |
|---|---|---|
| A. **ClamAV propio** (servicio `clamd` en el mismo proyecto de Railway, sin dominio público) | Firmas de malware conocidas, actualizadas a diario (`freshclam`) | Recurrente: 1–2 GB de memoria constantes más cómputo. Requiere mantener las firmas al día y vigilar el servicio |
| B. **Reescribir los PDF** (rasterizar o «aplanar» con una herramienta en el contenedor, p. ej. qpdf/Ghostscript) | Elimina cualquier estructura activa: el documento guardado solo contiene lo visible | Sin servicio externo; más CPU por subida; pierde texto seleccionable y firmas digitales del PDF original |
| C. **API de análisis de terceros** | Varios motores | Recurrente por volumen. Envía documentos sensibles (Ley 300) a un tercero: **no recomendado** |
| D. **Solo heurística actual** | Lo descrito en §1 | Sin costo; riesgo residual de §2 |

Recomendación: A, o A + B, antes de abrir la cartera al público. Hasta decidir, la cartera sigue apagada.

## 4. Condición antes de encender `CAREGIVER_WALLET`

1. Decisión del propietario entre A, B, A + B o D, con su costo aceptado por escrito.
2. Si se elige A: archivos en cuarentena (estado `pending`) hasta que el análisis responda «limpio»; si el análisis
   no responde, falla cerrado (no se activa el archivo). Pruebas con el archivo de prueba EICAR.
3. Si se elige B: conservar el SHA-256 del original en la auditoría y documentar la pérdida de firmas digitales.
4. Repetir `verifyCaregiverWallet191` y la revisión de seguridad.
