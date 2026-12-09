#!/usr/bin/env bash
# Controles negativos permanentes del paquete de investigación histórica (9-dic-2026): cada mutación quita una garantía
# y verifyHistoricalInvestigationReadOnly debe FALLAR en la comprobación que la cubre.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
[ "${ETNARA_DISPOSABLE_DB:-}" = "true" ] || { echo "Requiere ETNARA_DISPOSABLE_DB=true"; exit 2; }
run_mutant() {
  local name="$1" file="$2" find="$3" replace="$4" expect="$5"
  local tmp; tmp="$(mktemp -d)"
  cp -R "$repo/src" "$repo/scripts" "$repo/migrations" "$repo/ops" "$repo/package.json" "$repo/tsconfig.json" "$tmp/"
  ln -s "$repo/node_modules" "$tmp/node_modules"
  python3 - "$tmp/$file" "$find" "$replace" <<'PY'
import sys
path, find, replace = sys.argv[1:4]
s = open(path).read()
if s.count(find) != 1: sys.exit(f"el patrón aparece {s.count(find)} veces en {path}: actualiza el control")
open(path, "w").write(s.replace(find, replace))
PY
  local out; set +e; out="$(cd "$tmp" && npx tsx scripts/verifyHistoricalInvestigationReadOnly.ts 2>&1)"; local code=$?; set -e
  rm -rf "$tmp"
  if [ "$code" -eq 0 ]; then echo "MUTANTE $name SOBREVIVIÓ"; exit 1; fi
  if ! grep -qE "^FAIL \| ${expect}" <<<"$out"; then echo "MUTANTE $name: falló, pero no en «${expect}»"; echo "$out" | tail -20; exit 1; fi
  echo "MUTANTE $name detectado"
}
D=ops/investigacion-historica
run_mutant "lector-con-lectura-de-tablas" "$D/01_preparar.sql" "GRANT USAGE ON SCHEMA etnara_inv TO etnara_inv_reader;" \
  "GRANT USAGE ON SCHEMA etnara_inv TO etnara_inv_reader; GRANT USAGE ON SCHEMA public TO etnara_inv_reader; GRANT SELECT ON public.verification_events TO etnara_inv_reader;" "R1\."
run_mutant "eliminación-incompleta" "$D/03_eliminar.sql" "DROP ROLE IF EXISTS etnara_inv_reader;" "-- mutación" "N10\."
run_mutant "confirma-en-vez-de-deshacer" "$D/investigar.mjs" 'await c.query("ROLLBACK").catch(() => undefined);' 'await c.query("COMMIT").catch(() => undefined);' "R6\."
run_mutant "función-con-identificadores" "$D/02_funcion.sql" "SELECT c.clase, ve.event_type, count(*) AS n," "SELECT c.clase, ve.event_type, min(ve.organization_id::text) AS org, count(*) AS n," "R3\."
echo "HISTORICAL_INVESTIGATION_MUTATION_CONTROL 4/4 detectados"
