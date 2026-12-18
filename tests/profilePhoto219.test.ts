import { readFileSync } from "node:fs";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { processProfilePhoto, ProfilePhotoImageError, PROFILE_PHOTO_EDGE } from "../src/modules/profilePhoto/profilePhotoImage.js";

/** 219 · foto de perfil: procesamiento de la imagen (sin base de datos). Imágenes ficticias, nunca una cara. */
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const gpsJpeg = () => sharp({ create: { width: 1200, height: 800, channels: 3, background: { r: 10, g: 90, b: 160 } } })
  .withExif({ IFD0: { ImageDescription: "GPS-FICTICIO" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "18/1 27/1 0/1" } }).jpeg().toBuffer();
const code = async (input: Buffer) => { try { await processProfilePhoto(input); return "OK"; } catch (e) { return e instanceof ProfilePhotoImageError ? e.code : String(e); } };

describe("219: procesamiento de la foto de perfil", () => {
  it("quita EXIF, GPS, XMP, IPTC e ICC y deja un JPEG cuadrado de 512 px", async () => {
    const input = await gpsJpeg();
    expect((await sharp(input).metadata()).exif).toBeTruthy();
    const out = await processProfilePhoto(input);
    const meta = await sharp(out.body).metadata();
    expect(meta.format).toBe("jpeg");
    expect([meta.width, meta.height]).toEqual([PROFILE_PHOTO_EDGE, PROFILE_PHOTO_EDGE]);
    expect(meta.exif ?? meta.xmp ?? meta.iptc ?? meta.icc).toBeUndefined();
    expect(out.body.toString("latin1")).not.toContain("GPS-FICTICIO");
    expect(out.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
  it("valida el contenido real: texto, PDF, JPEG falso, vacío, muy pequeña o muy grande se rechazan", async () => {
    expect(await code(Buffer.from("no es una imagen"))).toBe("PROFILE_PHOTO_UNSUPPORTED_TYPE");
    expect(await code(Buffer.from("%PDF-1.4\n%%EOF\n", "latin1"))).toBe("PROFILE_PHOTO_UNSUPPORTED_TYPE");
    expect(await code(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 1)]))).toBe("PROFILE_PHOTO_UNREADABLE");
    expect(await code(Buffer.alloc(0))).toBe("PROFILE_PHOTO_EMPTY");
    expect(await code(await sharp({ create: { width: 60, height: 60, channels: 3, background: "#888" } }).png().toBuffer())).toBe("PROFILE_PHOTO_TOO_SMALL");
    expect(await code(Buffer.alloc(9 * 1024 * 1024, 1))).toBe("PROFILE_PHOTO_TOO_LARGE");
  });
  it("no hay análisis biométrico ni clasificación: el módulo solo usa sharp para decodificar, recortar y codificar", () => {
    const src = read("src/modules/profilePhoto/profilePhotoImage.ts") + read("src/modules/profilePhoto/profilePhoto.service.ts");
    expect(src).not.toMatch(/\b(face|faces|facial|biometric\w*|landmarks?|classif\w*|rekognition|vision)\b|detect\(/i);
  });
  it("la migración nace apagada, sin acceso de app_runtime a las tablas y sin leer la foto fuera de sus funciones", () => {
    const m = read("migrations/219_caregiver_profile_photo.sql");
    expect(m).toMatch(/VALUES \('CAREGIVER_PROFILE_PHOTO', false,/);
    expect(m).toMatch(/REVOKE ALL ON public\.caregiver_profile_photos, public\.network_application_photo_shares/);
    expect(m).not.toMatch(/GRANT (SELECT|INSERT|UPDATE|DELETE|ALL)[^;]*ON (TABLE )?public\.caregiver_profile_photo/i);
  });
});
