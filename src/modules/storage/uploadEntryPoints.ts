import type { UploadKind } from "./uploadInspection.js";

/**
 * Registro ÚNICO de los puntos de entrada de archivos del backend (8-dic-2026, validación transversal).
 *
 * Cada ruta que recibe bytes de un archivo está aquí, con su lista de tipos, su tope y la inspección que la protege.
 * tests/uploadEntryPoints.test.ts falla si aparece un lector de cuerpo binario (express.raw / rawUpload) que no esté
 * registrado, si una ruta registrada desaparece, si la inspección declarada deja de llamarse donde se dice, si algo
 * escribe en el almacenamiento fuera de los módulos permitidos, o si vuelve a existir una URL firmada de SUBIDA
 * (el navegador escribiría directo en el bucket sin pasar por ninguna inspección).
 *
 * Esto es validación ESTRUCTURAL: el tipo real por su firma y estructura, contenido activo de PDF y Word, reescritura
 * de imágenes, topes de tamaño y descompresión. NO es un antivirus: no busca malware por firmas ni comportamiento.
 * El análisis antivirus es una capa aparte (docs/security/caregiver-wallet-file-protection.md, pendiente).
 */

/** Políticas de la inspección común (inspectUpload). Las rutas las usan tal cual: no repiten listas ni topes. */
export const UPLOAD_POLICIES = {
  /** Documentos del establecimiento (hogares): PDF o imagen; las imágenes se reescriben como JPEG. */
  establishmentDocument: { allowed: ["pdf", "jpeg", "png"] as readonly UploadKind[], maxBytes: 10 * 1024 * 1024, reencodeImages: true },
  /** Documentos de residentes: PDF, imágenes (reescritas como JPEG) y Word .docx estricto. */
  residentDocument: { allowed: ["pdf", "jpeg", "png", "webp", "heic", "docx"] as readonly UploadKind[], maxBytes: 10 * 1024 * 1024, reencodeImages: true },
  /**
   * Credenciales (cuidador y agencia): PDF o imagen, sin reescritura porque el tamaño exacto quedó registrado al
   * iniciar la subida; la imagen se decodifica entera. El tope real es env.STORAGE_MAX_FILE_BYTES (lo pasa la ruta).
   */
  credentialDocument: { allowed: ["pdf", "jpeg", "png"] as readonly UploadKind[], reencodeImages: false },
} as const;

export type UploadEntryPoint = {
  /** Método y ruta exactos, tal como aparecen en el router. */
  route: string;
  /** Archivo del router donde se lee el cuerpo binario. */
  routerFile: string;
  /** Inspección que protege la entrada y el archivo donde se llama (antes de guardar nada). */
  inspector: string;
  inspectorCallFile: string;
  /** Tipos aceptados y lo que se guarda. */
  accepts: string;
  stores: string;
};

export const UPLOAD_ENTRY_POINTS: Record<string, UploadEntryPoint> = {
  establishmentDocument: {
    route: "POST /organizations/:organizationId/establishments/:establishmentId/documents",
    routerFile: "src/modules/establishmentDocuments/establishmentDocuments.routes.ts",
    inspector: "inspectUpload", inspectorCallFile: "src/modules/establishmentDocuments/establishmentDocuments.routes.ts",
    accepts: "PDF, JPEG, PNG (10 MB)", stores: "PDF tal cual; imágenes reescritas como JPEG",
  },
  residentDocument: {
    route: "POST /organizations/:organizationId/establishments/:establishmentId/residents/:recipientId/documents",
    routerFile: "src/modules/residentDocuments/residentDocuments.routes.ts",
    inspector: "inspectUpload", inspectorCallFile: "src/modules/residentDocuments/residentDocuments.routes.ts",
    accepts: "PDF, JPEG, PNG, WebP, HEIC, .docx (10 MB)", stores: "PDF y .docx tal cual; imágenes reescritas como JPEG",
  },
  credentialDocumentSelf: {
    route: "POST /organizations/:organizationId/me/credentials/:credentialId/documents/:fileId/content",
    routerFile: "src/modules/credentialing/credentialing.routes.ts",
    inspector: "inspectUpload", inspectorCallFile: "src/modules/credentialing/credentialing.routes.ts",
    accepts: "PDF, JPEG, PNG; debe coincidir con el tipo y el tamaño registrados", stores: "tal cual (imagen validada sin reescribir)",
  },
  credentialDocumentAgency: {
    route: "POST /organizations/:organizationId/workers/:workerId/credentials/:credentialId/documents/:fileId/content",
    routerFile: "src/modules/credentialing/credentialing.routes.ts",
    inspector: "inspectUpload", inspectorCallFile: "src/modules/credentialing/credentialing.routes.ts",
    accepts: "PDF, JPEG, PNG; debe coincidir con el tipo y el tamaño registrados", stores: "tal cual (imagen validada sin reescribir)",
  },
  contractSourceFile: {
    route: "POST /platform/contracts/versions/:versionId/source-file",
    routerFile: "src/modules/contracts/contracts.routes.ts",
    inspector: "inspectDocx", inspectorCallFile: "src/modules/contracts/contractsOfficial.service.ts",
    accepts: "Word .docx estricto (10 MB), solo ETNARA Central", stores: "tal cual, con SHA-256 calculado por la base",
  },
  caregiverWalletFile: {
    route: "POST /me/wallet/credentials/:credentialId/files",
    routerFile: "src/modules/caregiverWallet/caregiverWallet.routes.ts",
    inspector: "inspectWalletUpload", inspectorCallFile: "src/modules/caregiverWallet/caregiverWallet.service.ts",
    accepts: "PDF, JPEG, PNG (10 MB); debe coincidir con el tipo declarado", stores: "PDF tal cual; imágenes reescritas como JPEG",
  },
  activityPhoto: {
    route: "POST /organizations/:organizationId/care-events/:careEventId/photo",
    routerFile: "src/modules/activityPhotos/activityPhotos.routes.ts",
    inspector: "sanitizeImage", inspectorCallFile: "src/modules/activityPhotos/activityPhotos.service.ts",
    accepts: "JPEG, PNG, WebP, HEIC (env.PHOTO_MAX_UPLOAD_BYTES)", stores: "siempre JPEG reescrito, sin metadatos",
  },
  photoConsentForm: {
    route: "POST /organizations/:organizationId/care-recipients/:careRecipientId/photo-consents",
    routerFile: "src/modules/activityPhotos/activityPhotos.routes.ts",
    inspector: "sanitizeConsentForm", inspectorCallFile: "src/modules/activityPhotos/activityPhotos.service.ts",
    accepts: "PDF o imagen (env.PHOTO_MAX_UPLOAD_BYTES)", stores: "PDF inspeccionado tal cual; imágenes reescritas como JPEG",
  },
  billingLogo: {
    route: "POST /organizations/:organizationId/billing/settings/logo",
    routerFile: "src/modules/billing/billing.routes.ts",
    inspector: "processLogo", inspectorCallFile: "src/modules/billing/issue.service.ts",
    accepts: "PNG, JPEG, WebP (5 MB)", stores: "un PNG optimizado (≤ 800 px), sin metadatos; el original nunca se guarda",
  },
};

/**
 * Módulos que pueden escribir en el almacenamiento de objetos. Todo lo demás escribe a través de ellos.
 * objectStorage: los archivos subidos, siempre después de su inspección. photoStorage: fotos ya reescritas y
 * archivos técnicos del propio servidor. billingStorage y billingBackup: PDF de facturas que genera el servidor y
 * sus copias; no reciben archivos de usuarios.
 */
export const STORAGE_WRITER_MODULES = [
  "src/modules/storage/objectStorage.ts",
  "src/modules/activityPhotos/photoStorage.ts",
  "src/modules/billing/billingStorage.ts",
  "src/modules/billing/billingBackup.ts",
] as const;
