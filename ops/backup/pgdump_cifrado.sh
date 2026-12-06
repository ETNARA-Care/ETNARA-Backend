#!/usr/bin/env bash
# ETNARA - respaldo logico cifrado de etnara-care-staging-db (produccion).
# Se ejecuta UNA vez en el servicio temporal etnara-tmp-pgdump-respaldo y termina.
# Salida permitida en logs: nombres de pasos, conteos agregados, hashes SHA-256 y PASS/FAIL.
# Nunca imprime datos, credenciales ni la frase de paso.
set -Eeuo pipefail
set +x
umask 077
export LC_ALL=C.UTF-8

STEP="inicio"
RESULT="FAIL"
WORK=""
RESTORE_STARTED=0

say()  { printf '%s\n' "$*"; }
step() { STEP="$1"; say "[paso] $1"; }
fail() { say "[FAIL] ${STEP}: $1"; exit 1; }

# Mensaje de error saneado: oculta todo lo que este entre comillas (posibles valores) y corta.
sanitize() { sed -E "s/\"[^\"]*\"/\"…\"/g; s/'[^']*'/'…'/g" | cut -c1-160 | head -n "${1:-3}"; }

# ---------------------------------------------------------------------------
# 1. Secretos: se copian a variables NO exportadas y se quitan del entorno,
#    para que ningun proceso hijo (pg_dump, aws, gpg...) los herede.
# ---------------------------------------------------------------------------
step "entrada"
say "script sha256=$(sha256sum "$0" | cut -d' ' -f1)"
for v in SOURCE_DATABASE_URL BACKUP_GPG_PASSPHRASE S3_ENDPOINT S3_BUCKET S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY; do
  [[ -n "${!v:-}" ]] || fail "falta la variable ${v}"
done
PASS="${BACKUP_GPG_PASSPHRASE}";            unset BACKUP_GPG_PASSPHRASE
SRC="${SOURCE_DATABASE_URL}";               unset SOURCE_DATABASE_URL DATABASE_URL
S3_KEY_ID="${S3_ACCESS_KEY_ID}";            unset S3_ACCESS_KEY_ID
S3_SECRET="${S3_SECRET_ACCESS_KEY}";        unset S3_SECRET_ACCESS_KEY
S3_REGION="${S3_REGION:-auto}"
S3_STYLE="${S3_ADDRESSING_STYLE:-auto}"
unset BACKUP_SCRIPT_B64 PGPASSWORD PGHOST PGUSER PGDATABASE PGPORT
(( ${#PASS} >= 20 )) || fail "la frase de paso tiene menos de 20 caracteres"
say "entrada: OK (variables presentes; valores no mostrados)"

WORK="$(mktemp -d /tmp/etnara-bkp.XXXXXX)"
mkdir -p "$WORK/out" "$WORK/dl" "$WORK/plain" "$WORK/gnupg" "$WORK/aws"
chmod 700 "$WORK" "$WORK"/*

cleanup() {
  local rc=$?
  set +e
  trap - ERR
  if (( RESTORE_STARTED == 1 )); then
    runuser -u postgres -- pg_ctl -D "$WORK/pgdata" -m immediate stop >/dev/null 2>&1
  fi
  if [[ -n "$WORK" && -d "$WORK" ]]; then
    find "$WORK" -type f \( -path "*/plain/*" -o -path "*/out/*" -o -path "*/dl/*" \) -exec shred -u -z {} + 2>/dev/null
    rm -rf -- "$WORK"
    say "limpieza: archivos temporales eliminados (sin cifrar y cifrados)"
  fi
  PASS=""; S3_SECRET=""; SRC=""
  if [[ "$RESULT" == "PASS" && $rc -eq 0 ]]; then say "RESULTADO FINAL: PASS"; else say "RESULTADO FINAL: FAIL (paso: ${STEP})"; fi
}
trap cleanup EXIT
trap 'say "[FAIL] ${STEP}: comando con error (linea ${LINENO})"' ERR

# ---------------------------------------------------------------------------
# 2. Herramientas (paquetes oficiales de Debian, sin costo)
# ---------------------------------------------------------------------------
step "herramientas"
if [[ "${BACKUP_SKIP_INSTALL:-0}" != "1" ]]; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq >/dev/null 2>&1 || fail "apt-get update"
  apt-get install -y -qq --no-install-recommends gnupg awscli ca-certificates >/dev/null 2>&1 || fail "apt-get install"
fi
for c in pg_dump pg_dumpall pg_restore psql initdb pg_ctl createdb gpg aws sha256sum shred runuser; do
  command -v "$c" >/dev/null || fail "no se encontro ${c}"
done
say "herramientas: pg_dump $(pg_dump --version | awk '{print $3}') / gpg $(gpg --version | awk 'NR==1{print $NF}') / $(aws --version 2>&1 | awk '{print $1}')"

export GNUPGHOME="$WORK/gnupg"
export AWS_CONFIG_FILE="$WORK/aws/config" AWS_SHARED_CREDENTIALS_FILE=/dev/null
export AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
export AWS_EC2_METADATA_DISABLED=true AWS_PAGER=""
printf '[default]\nregion = %s\ns3 =\n  addressing_style = %s\n' "$S3_REGION" "$S3_STYLE" > "$AWS_CONFIG_FILE"

# aws recibe las credenciales solo en su propio entorno, nunca por argumentos.
s3() { AWS_ACCESS_KEY_ID="$S3_KEY_ID" AWS_SECRET_ACCESS_KEY="$S3_SECRET" aws --endpoint-url "$S3_ENDPOINT" "$@"; }
# gpg recibe la frase por un descriptor de archivo, nunca por argumentos ni entorno.
gpg_sym() { gpg --batch --quiet --no-tty --yes --pinentry-mode loopback --passphrase-fd 3 "$@" 3< <(printf '%s' "$PASS"); }

export PGOPTIONS="-c default_transaction_read_only=on"
export PGCONNECT_TIMEOUT=15 PGAPPNAME=etnara-pgdump-respaldo
SRC_PSQL=(psql -X -q -At -v ON_ERROR_STOP=1 --dbname="$SRC")

# ---------------------------------------------------------------------------
# 3. Fuente: version, encoding y que la sesion sea de solo lectura
# ---------------------------------------------------------------------------
step "fuente"
read -r SRV_NUM DB_NAME DB_ENC DB_COLL DB_CTYPE RO < <("${SRC_PSQL[@]}" -F' ' -c \
  "select current_setting('server_version_num'), current_database(), pg_encoding_to_char(encoding), datcollate, datctype, current_setting('transaction_read_only') from pg_database where datname = current_database()" 2>"$WORK/src.err") \
  || fail "no se pudo conectar ($(sanitize 1 <"$WORK/src.err"))"
[[ "$RO" == "on" ]] || fail "la sesion no es de solo lectura"
DUMP_MAJOR="$(pg_dump --version | sed -E 's/.* ([0-9]+)\..*/\1/')"
SRV_MAJOR=$(( SRV_NUM / 10000 ))
(( DUMP_MAJOR >= SRV_MAJOR )) || fail "pg_dump ${DUMP_MAJOR} es mas viejo que el servidor ${SRV_MAJOR}"
say "fuente: PostgreSQL ${SRV_MAJOR} (${SRV_NUM}), encoding ${DB_ENC}, sesion de solo lectura: ${RO}"

# ---------------------------------------------------------------------------
# 4. Huella de referencia y volcado desde el MISMO snapshot
# ---------------------------------------------------------------------------
cat > "$WORK/fingerprint.sql" <<'SQL'
SET TimeZone = 'UTC'; SET DateStyle = 'ISO, YMD'; SET IntervalStyle = 'postgres';
SET extra_float_digits = 1; SET bytea_output = 'hex'; SET row_security = off;
\pset tuples_only on
\pset format unaligned
\pset fieldsep '|'
SELECT 'S|migraciones|' || count(*) || '|ultima=' || coalesce(split_part(max(filename COLLATE "C"),'_',1),'') || '|' || md5(coalesce(string_agg(filename, ',' ORDER BY filename COLLATE "C"),'')) FROM schema_migrations;
SELECT 'S|extensiones|' || count(*) || '|' || md5(coalesce(string_agg(extname||'='||extversion, ',' ORDER BY extname),'')) FROM pg_extension;
SELECT 'S|tablas|' || count(*) || '|rls=' || count(*) FILTER (WHERE c.relrowsecurity) || '|forzado=' || count(*) FILTER (WHERE c.relforcerowsecurity)
       || '|' || md5(coalesce(string_agg(n.nspname||'.'||c.relname||':'||c.relrowsecurity||c.relforcerowsecurity, ',' ORDER BY n.nspname, c.relname),''))
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp%';
SELECT 'S|columnas|' || count(*) || '|' || md5(coalesce(string_agg(table_schema||'.'||table_name||'.'||column_name||':'||data_type||':'||is_nullable||':'||regexp_replace(regexp_replace(coalesce(column_default,''),'::(character varying|text)(\[\])?','','g'),'[()[:space:]]','','g'), ',' ORDER BY table_schema, table_name, column_name),''))
  FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog','information_schema');
SELECT 'S|restricciones|' || count(*) || '|' || md5(coalesce(string_agg(conrelid::regclass::text||':'||conname||':'||regexp_replace(regexp_replace(pg_get_constraintdef(oid),'::(character varying|text)(\[\])?','','g'),'[()[:space:]]','','g'), ',' ORDER BY conrelid::regclass::text, conname),''))
  FROM pg_constraint WHERE connamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace);
SELECT 'S|indices|' || count(*) || '|' || md5(coalesce(string_agg(regexp_replace(regexp_replace(pg_get_indexdef(i.indexrelid),'::(character varying|text)(\[\])?','','g'),'[()[:space:]]','','g'), ',' ORDER BY regexp_replace(regexp_replace(pg_get_indexdef(i.indexrelid),'::(character varying|text)(\[\])?','','g'),'[()[:space:]]','','g')),''))
  FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%';
SELECT 'S|politicas|' || count(*) || '|' || md5(coalesce(string_agg(schemaname||'.'||tablename||'.'||policyname||':'||permissive||':'||cmd||':'||roles::text||':'||regexp_replace(regexp_replace(coalesce(qual,''),'::(character varying|text)(\[\])?','','g'),'[()[:space:]]','','g')||':'||regexp_replace(regexp_replace(coalesce(with_check,''),'::(character varying|text)(\[\])?','','g'),'[()[:space:]]','','g'), ',' ORDER BY schemaname, tablename, policyname),''))
  FROM pg_policies;
SELECT 'S|funciones|' || count(*) || '|secdef=' || count(*) FILTER (WHERE p.prosecdef)
       || '|' || md5(coalesce(string_agg(p.oid::regprocedure::text||':'||p.prosecdef||':'||coalesce(p.proconfig::text,'')||':'||md5(p.prosrc)||':'||coalesce(p.proacl, acldefault('f', p.proowner))::text, ',' ORDER BY p.oid::regprocedure::text),''))
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname NOT IN ('pg_catalog','information_schema')
   AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e');
SELECT 'S|triggers|' || count(*) || '|' || md5(coalesce(string_agg(regexp_replace(regexp_replace(pg_get_triggerdef(oid),'::(character varying|text)(\[\])?','','g'),'[()[:space:]]','','g'), ',' ORDER BY regexp_replace(regexp_replace(pg_get_triggerdef(oid),'::(character varying|text)(\[\])?','','g'),'[()[:space:]]','','g')),'')) FROM pg_trigger WHERE NOT tgisinternal;
SELECT 'S|vistas|' || count(*) || '|' || md5(coalesce(string_agg(n.nspname||'.'||c.relname||':'||regexp_replace(regexp_replace(pg_get_viewdef(c.oid),'::(character varying|text)(\[\])?','','g'),'[()[:space:]]','','g'), ',' ORDER BY n.nspname, c.relname),''))
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('v','m') AND n.nspname NOT IN ('pg_catalog','information_schema');
SELECT 'S|permisos_tablas|' || md5(coalesce(string_agg(n.nspname||'.'||c.relname||':'||coalesce(c.relacl, acldefault(CASE WHEN c.relkind = 'S' THEN 's'::"char" ELSE 'r'::"char" END, c.relowner))::text, ',' ORDER BY n.nspname, c.relname),''))
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%';
SELECT 'S|permisos_columnas|' || count(*) || '|' || md5(coalesce(string_agg(attrelid::regclass::text||'.'||attname||':'||attacl::text, ',' ORDER BY attrelid::regclass::text, attname),''))
  FROM pg_attribute WHERE attacl IS NOT NULL;
SELECT 'S|permisos_esquemas|' || md5(coalesce(string_agg(nspname||':'||coalesce(nspacl, acldefault('n', nspowner))::text, ',' ORDER BY nspname),'')) FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname <> 'information_schema';
SELECT 'S|permisos_por_defecto|' || count(*) || '|' || md5(coalesce(string_agg(defaclrole::regrole::text||':'||defaclnamespace::regnamespace::text||':'||defaclobjtype::text||':'||defaclacl::text, ',' ORDER BY 1),'')) FROM pg_default_acl;
SELECT 'S|secuencias|' || count(*) || '|' || md5(coalesce(string_agg(schemaname||'.'||sequencename||':'||coalesce(last_value::text,'null'), ',' ORDER BY schemaname, sequencename),'')) FROM pg_sequences;
SELECT 'S|objetos_grandes|' || count(*) FROM pg_largeobject_metadata;
SELECT 'S|roles|' || count(*) || '|' || md5(coalesce(string_agg(rolname||':'||rolsuper||rolinherit||rolcreaterole||rolcreatedb||rolcanlogin||rolreplication||rolbypassrls||':'||rolconnlimit, ',' ORDER BY rolname),''))
  FROM pg_roles WHERE rolname NOT LIKE 'pg\_%';
SELECT 'S|membresias|' || md5(coalesce(string_agg(roleid::regrole::text||'>'||member::regrole::text, ',' ORDER BY 1),'')) FROM pg_auth_members WHERE roleid::regrole::text NOT LIKE 'pg\_%';
SELECT 'S|app_runtime|' || coalesce((SELECT 'super='||rolsuper||'|bypassrls='||rolbypassrls||'|login='||rolcanlogin FROM pg_roles WHERE rolname='app_runtime'),'ausente');
-- Datos: conteo y hash de cada tabla, generado aqui y ejecutado con \gexec (no escribe nada).
SELECT format($f$SELECT 'T|%s|' || count(*) || '|' || md5(coalesce(string_agg(t::text, E'\n' ORDER BY t::text COLLATE "C"), '')) FROM ONLY %s t$f$,
              n.nspname||'.'||c.relname, format('%I.%I', n.nspname, c.relname))
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind = 'r' AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp%'
 ORDER BY n.nspname, c.relname
\gexec
SQL

step "snapshot"
coproc SNAP { psql -X -q -At -v ON_ERROR_STOP=1 --dbname="$SRC" 2>"$WORK/snap.err"; }
printf '%s\n' "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;" "SELECT pg_export_snapshot();" >&"${SNAP[1]}"
read -r -t 60 SNAPID <&"${SNAP[0]}" || fail "no se pudo exportar el snapshot ($(sanitize 1 <"$WORK/snap.err"))"
[[ "$SNAPID" =~ ^[0-9A-F-]+$ ]] || fail "identificador de snapshot inesperado"
say "snapshot: exportado (transaccion REPEATABLE READ de solo lectura)"

step "huella de referencia"
[[ -n "${SNAP_PID:-}" ]] && kill -0 "$SNAP_PID" 2>/dev/null || fail "la sesion del snapshot termino ($(sanitize 1 <"$WORK/snap.err"))"
printf '%s\n' "\\o $WORK/ref_fuente.txt" "\\i $WORK/fingerprint.sql" "\\o" "\\echo __FIN__" >&"${SNAP[1]}"
while read -r -t 600 line <&"${SNAP[0]}"; do [[ "$line" == "__FIN__" ]] && break; done
[[ "${line:-}" == "__FIN__" ]] || fail "la huella de referencia no termino ($(sanitize 1 <"$WORK/snap.err"))"
N_T_REF=$(grep -c '^T|' "$WORK/ref_fuente.txt" || true)
say "huella de referencia: $(grep -c '^S|' "$WORK/ref_fuente.txt") elementos de esquema, ${N_T_REF} tablas"

step "pg_dump"
pg_dump --dbname="$SRC" --snapshot="$SNAPID" --format=custom --compress=6 --lock-wait-timeout=30s \
  --no-password --file="$WORK/plain/db.dump" 2>"$WORK/dump.err" \
  || fail "pg_dump ($(sanitize 2 <"$WORK/dump.err"))"
printf '%s\n' "COMMIT;" "\\q" >&"${SNAP[1]}"
wait "$SNAP_PID" 2>/dev/null || true
say "pg_dump: OK ($(stat -c %s "$WORK/plain/db.dump") bytes)"

step "pg_dumpall globales"
pg_dumpall --dbname="$SRC" --globals-only --no-role-passwords --no-password \
  --file="$WORK/plain/globals.sql" 2>"$WORK/globals.err" \
  || fail "pg_dumpall ($(sanitize 2 <"$WORK/globals.err"))"
grep -qiE "PASSWORD '|SCRAM-SHA-256\\$|md5[0-9a-f]{32}" "$WORK/plain/globals.sql" && fail "el archivo de roles contiene contrasenas"
say "pg_dumpall: OK ($(grep -c '^CREATE ROLE' "$WORK/plain/globals.sql") roles, sin contrasenas)"

# ---------------------------------------------------------------------------
# 5. Hash, cifrado AES-256 y borrado inmediato de los archivos sin cifrar
# ---------------------------------------------------------------------------
step "cifrado"
H_DB=$(sha256sum "$WORK/plain/db.dump" | cut -d' ' -f1)
H_GL=$(sha256sum "$WORK/plain/globals.sql" | cut -d' ' -f1)
for f in db.dump globals.sql; do
  gpg_sym --symmetric --cipher-algo AES256 --s2k-mode 3 --s2k-digest-algo SHA512 --s2k-count 65011712 \
    --compress-algo none --force-mdc --output "$WORK/out/$f.gpg" "$WORK/plain/$f" 2>"$WORK/gpg.err" \
    || fail "gpg ($(sanitize 1 <"$WORK/gpg.err"))"
done
shred -u -z "$WORK/plain/db.dump" "$WORK/plain/globals.sql"
HC_DB=$(sha256sum "$WORK/out/db.dump.gpg" | cut -d' ' -f1)
HC_GL=$(sha256sum "$WORK/out/globals.sql.gpg" | cut -d' ' -f1)
TS=$(date -u +%Y%m%dT%H%M%SZ)
cat > "$WORK/out/SHA256SUMS" <<EOF
# ETNARA respaldo logico ${TS} - PostgreSQL ${SRV_NUM} - base ${DB_NAME}
# Cifrado: OpenPGP simetrico AES-256, S2K SHA-512 iterado. Descifrar con: gpg --decrypt ARCHIVO.gpg
${HC_DB}  db.dump.gpg
${HC_GL}  globals.sql.gpg
# Hash del contenido sin cifrar (verificar despues de descifrar):
${H_DB}  db.dump
${H_GL}  globals.sql
EOF
say "cifrado: OK; sin cifrar borrados con shred"
say "sha256 db.dump=${H_DB}"
say "sha256 globals.sql=${H_GL}"
say "sha256 db.dump.gpg=${HC_DB}"
say "sha256 globals.sql.gpg=${HC_GL}"

# ---------------------------------------------------------------------------
# 6. Subida a etnara-prod-backups (prefijo nuevo; nunca sobrescribe ni borra)
# ---------------------------------------------------------------------------
step "subida"
PREFIX="pg_dump/${TS}"
EXISTING=$(s3 s3api list-objects-v2 --bucket "$S3_BUCKET" --prefix "$PREFIX/" --query 'KeyCount' --output text 2>"$WORK/s3.err") \
  || fail "no se pudo listar el bucket ($(sanitize 1 <"$WORK/s3.err"))"
[[ "$EXISTING" == "0" || "$EXISTING" == "None" ]] || fail "el prefijo ya existe; no se sobrescribe"
for f in db.dump.gpg globals.sql.gpg SHA256SUMS; do
  s3 s3 cp --only-show-errors "$WORK/out/$f" "s3://$S3_BUCKET/$PREFIX/$f" 2>"$WORK/s3.err" || fail "subida de $f ($(sanitize 1 <"$WORK/s3.err"))"
done
shred -u -z "$WORK"/out/*.gpg
say "subida: OK (prefijo ${PREFIX}/, 3 objetos)"

# ---------------------------------------------------------------------------
# 7. Descarga desde el bucket y verificacion de integridad
# ---------------------------------------------------------------------------
step "descarga y verificacion"
for f in db.dump.gpg globals.sql.gpg; do
  s3 s3 cp --only-show-errors "s3://$S3_BUCKET/$PREFIX/$f" "$WORK/dl/$f" 2>"$WORK/s3.err" || fail "descarga de $f ($(sanitize 1 <"$WORK/s3.err"))"
done
[[ "$(sha256sum "$WORK/dl/db.dump.gpg" | cut -d' ' -f1)" == "$HC_DB" ]] || fail "SHA-256 de db.dump.gpg no coincide tras descargar"
[[ "$(sha256sum "$WORK/dl/globals.sql.gpg" | cut -d' ' -f1)" == "$HC_GL" ]] || fail "SHA-256 de globals.sql.gpg no coincide tras descargar"
say "descarga: SHA-256 cifrados coinciden"
for f in db.dump globals.sql; do
  gpg_sym --decrypt --output "$WORK/plain/$f" "$WORK/dl/$f.gpg" 2>"$WORK/gpg.err" || fail "descifrado de $f ($(sanitize 1 <"$WORK/gpg.err"))"
done
[[ "$(sha256sum "$WORK/plain/db.dump" | cut -d' ' -f1)" == "$H_DB" ]] || fail "SHA-256 de db.dump descifrado no coincide"
[[ "$(sha256sum "$WORK/plain/globals.sql" | cut -d' ' -f1)" == "$H_GL" ]] || fail "SHA-256 de globals.sql descifrado no coincide"
say "descifrado: OK; SHA-256 sin cifrar coinciden con los originales"

# ---------------------------------------------------------------------------
# 8. Restauracion aislada: Postgres efimero sin red (solo socket local)
# ---------------------------------------------------------------------------
step "restauracion aislada"
PGBIN="$(dirname "$(command -v initdb)")"
mkdir -p "$WORK/pgdata" "$WORK/sock" "$WORK/pglog"; chown postgres:postgres "$WORK/pgdata" "$WORK/sock" "$WORK/pglog"; chmod 711 "$WORK"
runuser -u postgres -- "$PGBIN/initdb" -D "$WORK/pgdata" -U postgres --auth=trust -E "$DB_ENC" \
  --lc-collate="$DB_COLL" --lc-ctype="$DB_CTYPE" --data-checksums >"$WORK/initdb.log" 2>&1 \
  || fail "initdb ($(sanitize 1 <"$WORK/initdb.log"))"
RESTORE_STARTED=1
runuser -u postgres -- "$PGBIN/pg_ctl" -D "$WORK/pgdata" -l "$WORK/pglog/pg.log" -w -t 60 \
  -o "-c listen_addresses='' -c unix_socket_directories='$WORK/sock' -c port=5439 -c fsync=off" start >/dev/null 2>&1 \
  || fail "no arranco el Postgres efimero"
LOCAL=(-h "$WORK/sock" -p 5439 -U postgres)
unset PGOPTIONS
psql -X -q "${LOCAL[@]}" -d postgres -f "$WORK/plain/globals.sql" >/dev/null 2>"$WORK/rglobals.err" || true
G_ERR=$(grep -c 'ERROR' "$WORK/rglobals.err" || true)
G_EXPECTED=$(grep -c 'role "postgres" already exists' "$WORK/rglobals.err" || true)
(( G_ERR == G_EXPECTED )) || fail "roles: $((G_ERR - G_EXPECTED)) errores inesperados ($(grep ERROR "$WORK/rglobals.err" | grep -v 'role "postgres" already exists' | sanitize 2))"
say "roles restaurados: OK (${G_EXPECTED} aviso esperado: postgres ya existe)"
createdb "${LOCAL[@]}" -T template0 -E "$DB_ENC" --lc-collate="$DB_COLL" --lc-ctype="$DB_CTYPE" "$DB_NAME" 2>"$WORK/createdb.err" \
  || fail "createdb ($(sanitize 1 <"$WORK/createdb.err"))"
pg_restore "${LOCAL[@]}" -d "$DB_NAME" --exit-on-error --no-password "$WORK/plain/db.dump" 2>"$WORK/restore.err" \
  || fail "pg_restore ($(grep -E 'error' "$WORK/restore.err" | sanitize 3))"
shred -u -z "$WORK/plain/db.dump" "$WORK/plain/globals.sql" "$WORK"/dl/*.gpg
say "pg_restore: OK, sin errores; copias descargadas borradas"

# ---------------------------------------------------------------------------
# 9. Comparacion contra la huella de referencia (mismo snapshot del volcado)
# ---------------------------------------------------------------------------
step "comparacion"
psql -X -q -At -v ON_ERROR_STOP=1 "${LOCAL[@]}" -d "$DB_NAME" -o "$WORK/ref_restaurada.txt" -f "$WORK/fingerprint.sql" 2>"$WORK/fp.err" \
  || fail "huella de la restauracion ($(sanitize 1 <"$WORK/fp.err"))"
sort "$WORK/ref_fuente.txt" > "$WORK/a"; sort "$WORK/ref_restaurada.txt" > "$WORK/b"
S_DIFF=$(comm -3 <(grep '^S|' "$WORK/a") <(grep '^S|' "$WORK/b") | sed -E 's/^\t//' | cut -d'|' -f2 | sort -u)
T_DIFF=$(comm -3 <(grep '^T|' "$WORK/a") <(grep '^T|' "$WORK/b") | sed -E 's/^\t//' | cut -d'|' -f2 | sort -u)
N_T=$(grep -c '^T|' "$WORK/b" || true)
ROWS=$(grep '^T|' "$WORK/a" | awk -F'|' '{s+=$3} END{print s+0}')
grep '^S|' "$WORK/a" | grep -vE '^S\|(permisos_|roles|membresias|columnas|restricciones|indices|politicas|funciones|triggers|vistas|secuencias|extensiones)' | cut -d'|' -f2- | sed 's/|[0-9a-f]\{32\}$//; s/^/referencia: /'
for k in extensiones columnas restricciones indices politicas funciones triggers vistas secuencias roles permisos_columnas permisos_por_defecto; do
  grep "^S|$k|" "$WORK/a" | cut -d'|' -f2- | sed -E 's/\|[0-9a-f]{32}$//; s/^/referencia: /'
done
if [[ -z "$S_DIFF" && -z "$T_DIFF" && "$N_T" == "$N_T_REF" ]]; then
  say "comparacion: PASS (esquema, permisos, roles y ${N_T}/${N_T_REF} tablas identicas; ${ROWS} filas)"
else
  [[ -n "$S_DIFF" ]] && say "diferencias de esquema: $(tr '\n' ' ' <<<"$S_DIFF")"
  [[ -n "$T_DIFF" ]] && say "tablas con datos distintos: $(wc -l <<<"$T_DIFF") ($(head -n 10 <<<"$T_DIFF" | tr '\n' ' '))"
  fail "la restauracion no coincide con la referencia"
fi

RESULT="PASS"
say "ubicacion: s3://<etnara-prod-backups>/${PREFIX}/ (db.dump.gpg, globals.sql.gpg, SHA256SUMS)"
