#!/usr/bin/env bash
# Control negativo de la corrección 211 (limpieza de Web Push). Cada mutante reintroduce un defecto en una copia
# del repositorio y el verificador DEBE detectarlo. Base desechable local; datos sintéticos.
#   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://postgres@localhost:5432/postgres bash scripts/ci/pushCleanupMutationControl.sh
set -uo pipefail
: "${MIGRATIONS_DATABASE_URL:?}"; [ "${ETNARA_DISPOSABLE_DB:-}" = "true" ] || { echo "Requiere ETNARA_DISPOSABLE_DB=true"; exit 2; }
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
SERVER_URL=${MIGRATIONS_DATABASE_URL%/*}
detected=0; total=0

run_mutant() { # nombre, archivo, texto original, texto mutado, comprobación que debe fallar
  local name=$1 file=$2 from=$3 to=$4 expect=$5 tmp db out
  total=$((total + 1))
  tmp=$(mktemp -d)
  (cd "$ROOT" && git ls-files -z | xargs -0 -I{} cp --parents {} "$tmp/") && ln -s "$ROOT/node_modules" "$tmp/node_modules"
  python3 - "$tmp/$file" "$from" "$to" <<'PY'
import sys; p, a, b = sys.argv[1:4]; s = open(p).read()
assert a in s, f"mutación no aplicable en {p}"; open(p, "w").write(s.replace(a, b))
PY
  db="push_mut_$$_$total"
  psql "$SERVER_URL/postgres" -qc "CREATE DATABASE $db" >/dev/null
  out=$(cd "$tmp" && MIGRATIONS_DATABASE_URL="$SERVER_URL/$db" npx tsx scripts/applyMigrationsOnly.ts >/dev/null 2>&1 \
        && MIGRATIONS_DATABASE_URL="$SERVER_URL/$db" npx tsx scripts/verifyPushNotifications.ts 2>&1)
  psql "$SERVER_URL/postgres" -qc "DROP DATABASE IF EXISTS $db WITH (FORCE)" >/dev/null
  rm -rf "$tmp"
  if echo "$out" | grep -q "FAIL $expect"; then echo "MUTANTE $name detectado"; detected=$((detected + 1));
  else echo "MUTANTE $name NO detectado"; echo "$out" | grep -E "FAIL|passed" | head -5; fi
}

run_mutant "motivo-con-digitos" migrations/211_push_cleanup_inactive_reason.sql "'INACTIVE_THIRTY_DAYS'" "'INACTIVE_30_DAYS'" "S25 full cleanup"
run_mutant "limpieza-sin-separar" src/modules/push/push.worker.ts 'report("PUSH_CLEANUP", error)' 'report("PUSH_TICK", error)' "S26 a cleanup failure"
run_mutant "sin-comprobar-membresia" migrations/147_web_push_smartmatch_activities.sql \
  "RETURN QUERY SELECT 'NO_ACTIVE_MEMBERSHIP'::text, NULL::text; RETURN;" "NULL;" "S24 phone left behind, membership revoked"

echo "PUSH_CLEANUP_MUTATION_CONTROL $detected/$total detectados"
[ "$detected" -eq "$total" ]
