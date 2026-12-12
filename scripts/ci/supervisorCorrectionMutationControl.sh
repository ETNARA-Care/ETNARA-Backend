#!/usr/bin/env bash
# Controles negativos permanentes de las correcciones del supervisor y los ponches manuales (8-dic-2026).
# Copia el código a un directorio temporal, QUITA una protección y exige que verifySupervisorCorrections FALLE justo en
# la comprobación que esa protección cubre. Si la prueba pasara sin la protección, el control sería inútil y este paso
# falla. No toca el código real ni otra base que la desechable que crea el propio verificador.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
[ "${ETNARA_DISPOSABLE_DB:-}" = "true" ] || { echo "Requiere ETNARA_DISPOSABLE_DB=true"; exit 2; }

run_mutant() {
  local name="$1" file="$2" find="$3" replace="$4" expect="$5"
  local tmp; tmp="$(mktemp -d)"
  cp -R "$repo/src" "$repo/scripts" "$repo/migrations" "$repo/package.json" "$repo/tsconfig.json" "$tmp/"
  ln -s "$repo/node_modules" "$tmp/node_modules"
  python3 - "$tmp/$file" "$find" "$replace" <<'PY'
import sys
path, find, replace = sys.argv[1], sys.argv[2], sys.argv[3]
s = open(path).read()
if s.count(find) != 1:
    sys.exit(f"el patrón de la mutación aparece {s.count(find)} veces en {path}: actualiza el control")
open(path, "w").write(s.replace(find, replace))
PY
  local out; set +e; out="$(cd "$tmp" && npx tsx scripts/verifySupervisorCorrections.ts 2>&1)"; local code=$?; set -e
  rm -rf "$tmp"
  if [ "$code" -eq 0 ]; then echo "MUTANTE $name SOBREVIVIÓ: la prueba pasó sin la protección"; exit 1; fi
  if ! grep -qE "^FAIL \| ${expect}" <<<"$out"; then echo "MUTANTE $name: falló, pero no en la comprobación esperada («${expect}»)"; echo "$out" | tail -30; exit 1; fi
  echo "MUTANTE $name detectado (falla «${expect}…»)"
}

V=src/modules/verification/verification.service.ts
run_mutant "corrección-sin-asignación-aceptada" "$V" \
  'if (!accepted.rows[0]) throw new SupervisorOverrideRefusedError("OVERRIDE_REQUIRES_ACCEPTED_ASSIGNMENT");' \
  '/* mutación: sin exigir asignación aceptada */' "A1\."
run_mutant "corrección-sin-bloqueo-de-fila" "$V" \
  "        AND organization_worker_membership_id = \${membership.id} AND response_status = 'accepted'
      LIMIT 1
      FOR UPDATE" \
  "        AND organization_worker_membership_id = \${membership.id} AND response_status = 'accepted'
      LIMIT 1" "C1\."
run_mutant "ponche-manual-sin-asignación" "src/modules/residential/attendance.service.ts" \
  'if (!relation.accepted) throw new AttendanceError("ATTENDANCE_REQUIRES_ACCEPTED_ASSIGNMENT", 409);' \
  '/* mutación: sin exigir asignación aceptada */' "H2\."
echo "SUPERVISOR_CORRECTION_MUTATION_CONTROL 3/3 detectados"
