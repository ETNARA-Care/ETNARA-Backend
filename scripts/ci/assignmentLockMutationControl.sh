#!/usr/bin/env bash
# Controles negativos permanentes del cerrojo de evidencia (8-dic-2026, backend #330).
# Copia el código a un directorio temporal, QUITA el cerrojo en un punto y exige que verifyAssignmentRemovalHistory
# FALLE justo en la comprobación de atomicidad que ese cerrojo protege. Si la prueba pasara sin el cerrojo, el control
# sería inútil y este paso falla. No toca el código real ni la base fuera de la desechable del CI.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
[ "${ETNARA_DISPOSABLE_DB:-}" = "true" ] || { echo "Requiere ETNARA_DISPOSABLE_DB=true"; exit 2; }

run_mutant() {
  local name="$1" file="$2" pattern="$3" expect="$4"
  local tmp; tmp="$(mktemp -d)"
  cp -R "$repo/src" "$repo/scripts" "$repo/package.json" "$repo/tsconfig.json" "$tmp/"
  ln -s "$repo/node_modules" "$tmp/node_modules"
  # Quita SOLO la primera llamada al cerrojo dentro de la función indicada.
  python3 - "$tmp/$file" "$pattern" <<'PY'
import sys
path, fn = sys.argv[1], sys.argv[2]
s = open(path).read()
start = s.index(fn)
call = "await lockShiftEvidence("
at = s.index(call, start)
end = s.index(";", at) + 1
s = s[:at] + "/* mutación: sin cerrojo */" + s[end:]
open(path, "w").write(s)
PY
  local out; set +e; out="$(cd "$tmp" && npx tsx scripts/verifyAssignmentRemovalHistory.ts 2>&1)"; local code=$?; set -e
  rm -rf "$tmp"
  if [ "$code" -eq 0 ]; then echo "MUTANTE $name SOBREVIVIÓ: la prueba pasó sin el cerrojo"; exit 1; fi
  if ! grep -qE "^\| ${expect}[^|]*\| FAIL" <<<"$out"; then echo "MUTANTE $name: falló, pero no en la comprobación esperada («${expect}»)"; echo "$out" | tail -25; exit 1; fi
  echo "MUTANTE $name detectado (falla «${expect}…»)"
}

run_mutant "retiro-sin-cerrojo" "src/modules/assignments/auditableRemoval.service.ts" "export async function removeAssignmentAudited" "Atomicidad: con el cerrojo tomado por un escritor"
run_mutant "entrada-sin-cerrojo" "src/modules/verification/verification.service.ts" "export async function checkIn(" "Atomicidad: con el cerrojo tomado por el retiro"
echo "ASSIGNMENT_LOCK_MUTATION_CONTROL 2/2 detectados"
