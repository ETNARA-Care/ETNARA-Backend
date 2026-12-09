#!/usr/bin/env bash
# Controles negativos permanentes de la validación transversal de archivos (8-dic-2026).
# Copia el código a un directorio temporal, introduce UN defecto y exige que tests/uploadEntryPoints.test.ts FALLE en la
# prueba que lo cubre. Si la prueba pasara con el defecto, el control sería inútil y este paso falla.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"

run_mutant() {
  local name="$1" file="$2" mode="$3" find="$4" replace="$5" expect="$6"
  local tmp; tmp="$(mktemp -d)"
  cp -R "$repo/src" "$repo/tests" "$repo/package.json" "$repo/tsconfig.json" "$tmp/"
  cp "$repo"/vitest.config.* "$tmp/" 2>/dev/null || true
  ln -s "$repo/node_modules" "$tmp/node_modules"
  python3 - "$tmp/$file" "$mode" "$find" "$replace" <<'PY'
import sys
path, mode, find, replace = sys.argv[1:5]
s = open(path).read()
if mode == "append":
    s += replace
else:
    if s.count(find) != 1:
        sys.exit(f"el patrón de la mutación aparece {s.count(find)} veces en {path}: actualiza el control")
    s = s.replace(find, replace)
open(path, "w").write(s)
PY
  local out; set +e; out="$(cd "$tmp" && npx vitest run tests/uploadEntryPoints.test.ts 2>&1)"; local code=$?; set -e
  rm -rf "$tmp"
  if [ "$code" -eq 0 ]; then echo "MUTANTE $name SOBREVIVIÓ"; exit 1; fi
  # Con terminal, vitest marca la prueba con «×»; en el CI (sin terminal) la nombra en la línea «FAIL … > prueba».
  if ! grep -E "×|FAIL" <<<"$out" | grep -qF "${expect}"; then echo "MUTANTE $name: falló, pero no en «${expect}»"; echo "$out" | tail -30; exit 1; fi
  echo "MUTANTE $name detectado"
}

run_mutant "consentimiento-sin-inspección-de-PDF" src/modules/activityPhotos/imageSanitizer.ts replace \
  '    try { inspectPdf(input); } catch { throw new UnsupportedImageError("PHOTO_CONSENT_PDF_REJECTED"); }' '    // mutación' "photoConsentForm:"
run_mutant "cartera-sin-inspección-de-PDF" src/modules/caregiverWallet/walletFileInspection.ts replace \
  $'    inspectPdf(body);\n    out = body;' $'    out = body;' "caregiverWalletFile:"
run_mutant "documentos-de-establecimiento-sin-reescritura" src/modules/storage/uploadEntryPoints.ts replace \
  'maxBytes: 10 * 1024 * 1024, reencodeImages: true },
  /** Documentos de residentes' 'maxBytes: 10 * 1024 * 1024, reencodeImages: false },
  /** Documentos de residentes' "cada punto de entrada acepta sus tipos legítimos"
run_mutant "ruta-binaria-sin-registrar" src/modules/billing/billing.routes.ts append '' \
  $'\nrouter.post(`${base}/settings/stamp`, requireAuth, express.raw({ type: () => true, limit: 1000 }), async () => undefined);\n' \
  "las rutas con cuerpo binario del backend son exactamente las del registro"
run_mutant "url-firmada-de-subida" src/modules/storage/objectStorage.ts append '' \
  $'\nexport async function presignPut(k: string) { const { s3, bucket } = client(); return getSignedUrl(s3, new PutObjectCommand({ Bucket: bucket, Key: k }), { expiresIn: 300 }); }\n' \
  "no existe ninguna URL firmada de SUBIDA"
echo "UPLOAD_ENTRY_POINTS_MUTATION_CONTROL 5/5 detectados"
