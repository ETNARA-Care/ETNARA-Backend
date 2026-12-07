#!/usr/bin/env bash
# ETNARA - verificacion de SOLO LECTURA de los respaldos logicos cifrados que ya estan en etnara-prod-backups.
# Para cada prefijo pg_dump/<fecha>/: descarga db.dump.gpg, globals.sql.gpg y SHA256SUMS y comprueba que el SHA-256
# de cada archivo cifrado coincide con el registrado al crearlo. NO descifra, NO escribe, NO borra en el bucket.
# Salida permitida en logs: prefijos, tamanos, hashes y OK/FAIL. Nunca credenciales.
# Se ejecuta en el servicio temporal ANTES y DESPUES de pgdump_cifrado.sh (mismas variables S3_* por referencia).
set -Eeuo pipefail
set +x
umask 077
export LC_ALL=C.UTF-8

say()  { printf '%s\n' "$*"; }
fail() { say "[FAIL] previos: $1"; exit 1; }
sanitize() { sed -E "s/\"[^\"]*\"/\"…\"/g; s/'[^']*'/'…'/g" | cut -c1-160 | head -n "${1:-3}"; }

LABEL="${1:-verificacion}"
for v in S3_ENDPOINT S3_BUCKET S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY; do
  [[ -n "${!v:-}" ]] || fail "falta la variable ${v}"
done
if ! command -v aws >/dev/null || ! command -v sha256sum >/dev/null; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq >/dev/null 2>&1 || fail "apt-get update"
  apt-get install -y -qq --no-install-recommends awscli ca-certificates >/dev/null 2>&1 || fail "apt-get install"
fi

WORK="$(mktemp -d /tmp/etnara-prev.XXXXXX)"
mkdir -p "$WORK/aws"
cat > "$WORK/aws/config" <<EOF
[default]
region = ${S3_REGION:-auto}
s3 =
    addressing_style = ${S3_ADDRESSING_STYLE:-auto}
EOF
cleanup() { rm -rf -- "$WORK"; }
trap cleanup EXIT
s3() {
  AWS_CONFIG_FILE="$WORK/aws/config" AWS_SHARED_CREDENTIALS_FILE=/dev/null \
  AWS_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY" \
  aws --endpoint-url "$S3_ENDPOINT" "$@"
}

say "[previos:${LABEL}] listando pg_dump/ (solo lectura)"
PREFIXES=$(s3 s3api list-objects-v2 --bucket "$S3_BUCKET" --prefix "pg_dump/" --delimiter "/" \
  --query 'CommonPrefixes[].Prefix' --output text 2>"$WORK/err") || fail "listado ($(sanitize 1 <"$WORK/err"))"
[[ -n "$PREFIXES" && "$PREFIXES" != "None" ]] || fail "no hay respaldos previos"

N=0
for P in $PREFIXES; do
  [[ "$P" =~ ^pg_dump/[0-9]{8}T[0-9]{6}Z/$ ]] || { say "[previos:${LABEL}] prefijo ignorado (formato no esperado)"; continue; }
  D="$WORK/$(basename "$P")"; mkdir -p "$D"
  for f in db.dump.gpg globals.sql.gpg SHA256SUMS; do
    s3 s3 cp --only-show-errors "s3://$S3_BUCKET/${P}${f}" "$D/$f" 2>"$WORK/err" || fail "descarga ${P}${f} ($(sanitize 1 <"$WORK/err"))"
  done
  for f in db.dump.gpg globals.sql.gpg; do
    want=$(awk -v n="$f" '$2==n {print $1}' "$D/SHA256SUMS")
    got=$(sha256sum "$D/$f" | cut -d' ' -f1)
    [[ -n "$want" && "$want" == "$got" ]] || fail "${P}${f}: SHA-256 no coincide con SHA256SUMS"
    say "[previos:${LABEL}] ${P}${f} $(stat -c %s "$D/$f") bytes sha256=${got} OK"
  done
  rm -rf -- "$D"
  N=$((N + 1))
done
(( N > 0 )) || fail "ningun prefijo valido"
say "[previos:${LABEL}] PASS: ${N} respaldo(s) intacto(s)"
