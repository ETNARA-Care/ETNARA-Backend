#!/bin/sh
# I1 · Arranque del backend de I1: el buzón de laboratorio en segundo plano y la API de ETNARA (commit 89d073b, sin
# cambios) en primer plano, como en staging (npm start).
set -e
node scripts/i1/buzon.mjs &
exec npm start
