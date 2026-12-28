import { createHash } from "node:crypto";
import sharp, { type OutputInfo } from "sharp";
import { sanitizeImage, UnsupportedImageError } from "../activityPhotos/imageSanitizer.js";

/**
 * 219 · Foto de perfil: el archivo se identifica por su contenido real (bytes mágicos), nunca por el tipo declarado; se
 * decodifica entero y se vuelve a codificar como JPEG nuevo, así que desaparecen EXIF (GPS, cámara, fechas), XMP, IPTC,
 * ICC y cualquier dato añadido. Se reutiliza el saneado de las fotos de actividades (también HEIC del iPhone) y luego
 * se deja cuadrada, 512 × 512, recortando al centro: el recorte que elige la persona ya llega aplicado desde el teléfono;
 * este paso solo garantiza el formato. No se analiza la imagen: ni caras, ni rasgos, ni clasificación de ningún tipo.
 */
export const PROFILE_PHOTO_EDGE = 512;
export const PROFILE_PHOTO_MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
export const PROFILE_PHOTO_MIN_INPUT_EDGE = 128;

export class ProfilePhotoImageError extends Error {
  constructor(public readonly code: string) { super(code); this.name = "ProfilePhotoImageError"; }
}

export interface ProcessedProfilePhoto { body: Buffer; width: number; height: number; sha256: string }

export async function processProfilePhoto(input: Buffer): Promise<ProcessedProfilePhoto> {
  if (input.byteLength === 0) throw new ProfilePhotoImageError("PROFILE_PHOTO_EMPTY");
  if (input.byteLength > PROFILE_PHOTO_MAX_UPLOAD_BYTES) throw new ProfilePhotoImageError("PROFILE_PHOTO_TOO_LARGE");
  let clean: Awaited<ReturnType<typeof sanitizeImage>>;
  try {
    clean = await sanitizeImage(input);
  } catch (e) {
    if (e instanceof UnsupportedImageError) {
      if (e.message === "PHOTO_UNSUPPORTED_TYPE") throw new ProfilePhotoImageError("PROFILE_PHOTO_UNSUPPORTED_TYPE");
      if (e.message === "PHOTO_BUSY") throw new ProfilePhotoImageError("PROFILE_PHOTO_BUSY");
      throw new ProfilePhotoImageError("PROFILE_PHOTO_UNREADABLE");
    }
    throw e;
  }
  if (Math.min(clean.width, clean.height) < PROFILE_PHOTO_MIN_INPUT_EDGE) throw new ProfilePhotoImageError("PROFILE_PHOTO_TOO_SMALL");
  let out: { data: Buffer; info: OutputInfo };
  try {
    out = await sharp(clean.body, { failOn: "error" })
      .resize({ width: PROFILE_PHOTO_EDGE, height: PROFILE_PHOTO_EDGE, fit: "cover", position: "centre" })
      .jpeg({ quality: 82, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
  } catch {
    throw new ProfilePhotoImageError("PROFILE_PHOTO_UNREADABLE");
  }
  const meta = await sharp(out.data).metadata();
  if (meta.exif || meta.xmp || meta.iptc || meta.icc) throw new ProfilePhotoImageError("PROFILE_PHOTO_METADATA_NOT_REMOVED");
  return { body: out.data, width: out.info.width, height: out.info.height, sha256: createHash("sha256").update(out.data).digest("hex") };
}
