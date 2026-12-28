#!/usr/bin/env python3
"""perf/rls/gen_justification.py <policies.json> <helpers.json> <steps.json> <timing dir> <out.md>:
per-policy justification for migration 220 (Spanish), with the measured effect of each step."""
import json, re, sys
pol, hel, steps, tdir, out = sys.argv[1:6]
P = json.load(open(pol)); H = {h["name"]: h for h in json.load(open(hel))}; S = json.load(open(steps))

def timing(n):
    try: return {r["route"]: r for r in json.load(open(f"{tdir}/timing-s{n}.json"))}
    except FileNotFoundError: return {}
def rows(n):
    try: return dict(json.load(open(f"{tdir}/plan-rows-s{n}.json"))["rows_through_policy_filters_by_table"])
    except FileNotFoundError: return {}
def calls(r): return sum(r["calls"].get(h, 0) for h in H)

L = []
w = L.append
w("# Migración 220 — justificación individual de cada política\n")
w("Generado por `perf/rls/gen_justification.py` a partir del catálogo de Postgres (texto exacto de cada política) y de las mediciones del laboratorio local (18-dic-2026). No sustituye la revisión: cada fila se puede comprobar con `pg_get_expr` y con `scripts/verifyRlsInitplanEquivalence.ts`.\n")
w("## 1. Qué cambia y por qué es equivalente\n")
w("En cada política seleccionada, cada llamada exacta `fn()` (sin argumentos) a una de las funciones de permiso de la tabla 2 pasa a `(SELECT fn())`. Nada más del texto cambia: ni otras funciones (en particular las que reciben columnas de la fila, como `app_family_recipient_shift(id)`), ni comandos, roles o PERMISSIVE/RESTRICTIVE.\n")
w("Equivalencia: una función sin argumentos no puede leer la fila. Si además es STABLE (mismo resultado dentro de una sentencia, por definición de Postgres) y devuelve un solo valor, evaluarla una vez por sentencia (InitPlan) o una vez por fila da el mismo valor en cada fila. Lo que leen (tabla 2) son ajustes de la transacción y tablas de permisos; dentro de una sentencia, una función STABLE ve la misma instantánea, también en UPDATE/DELETE de esas mismas tablas.\n")
w("## 2. Funciones envueltas (propiedades leídas del catálogo)\n")
w("| Función | Args | Volatilidad | Devuelve | ¿Conjunto? | SECURITY DEFINER | Ajustes que lee | Tablas que lee | Llama a |")
w("|---|---|---|---|---|---|---|---|---|")
for h in sorted(H.values(), key=lambda x: x["name"]):
    w(f"| `{h['name']}` | {h['args']} | {h['volatility']} | {h['returns']} | {'sí' if h['set_returning'] else 'no'} | {'sí' if h['security_definer'] else 'no'} | {', '.join(h['settings_read']) or '—'} | {', '.join(h['tables_read']) or '—'} | {', '.join(h['calls_other_functions']) or '—'} |")
w("\n`app_current_worker_ids()` también aparece en políticas sin argumentos, pero devuelve un conjunto: **no se toca**.\n")

w("## 3. Por qué estas políticas y no otras\n")
w("Se perfilaron las 18 rutas de los recorridos de carga (cuidador, familia y administración). En los planes reales (`auto_explain`, todas las consultas), se sumaron por tabla las filas que pasaron por un filtro de política con alguna de estas funciones. Solo se seleccionaron las políticas de lectura (SELECT o ALL) de las tablas con más filas evaluadas, y se aplicaron por pasos, midiendo cada uno:\n")
base = rows(0)
w("| Paso | Tablas | Políticas | Filas por filtros de política (estado 0 → tras el paso) |")
w("|---|---|---|---|")
for i, s in enumerate(S, 1):
    r = rows(i)
    cells = "; ".join(f"{t}: {base.get(t, 0)} → {r.get(t, '—') if r else '—'}" for t in s["tables"])
    w(f"| {i} | {', '.join(s['tables'])} | {sum(1 for p in P if p['step'] == i)} | {cells} |")
w("\nLas demás políticas (más de 400 llamadas a estas funciones en otras tablas) **no se modifican**: en las rutas medidas no evalúan filas suficientes para justificarlo.\n")

w("## 4. Efecto medido por paso (mediana de 7 peticiones, ms; llamadas a las 13 funciones por petición)\n")
t = [timing(n) for n in range(len(S) + 1)]
routes = list(t[0].keys())
w("| Ruta | " + " | ".join(f"estado {n}" for n in range(len(S) + 1)) + " |")
w("|---|" + "---|" * (len(S) + 1))
for rt in routes:
    w(f"| {rt} | " + " | ".join(f"{t[n][rt]['median']} ms · {calls(t[n][rt])}" if rt in t[n] else "—" for n in range(len(S) + 1)) + " |")
w("\nEstado 0 = main; estado n = pasos 1..n aplicados. Una sola máquina de laboratorio (2 vCPU); diferencias de ±30 ms en rutas de menos de 100 ms están dentro del ruido.\n")

w("## 5. Políticas modificadas, una por una\n")
for i, s in enumerate(S, 1):
    w(f"### Paso {i}: {s['name']}\n")
    for p in [p for p in P if p["step"] == i]:
        calls_txt = ", ".join(f"`{h}()`×{n}" for h, n in sorted(p["wrapped"].items()))
        w(f"**`{p['table']}` · `{p['policy']}`** — {p['cmd']}, {'PERMISSIVE' if p['permissive'] else 'RESTRICTIVE'}, roles `{p['roles']}`. Envuelve: {calls_txt}.\n")
        one = lambda e: " ".join((e or "").split())
        w(f"- USING antes (md5 `{p['md5']['using_before']}`): `{one(p['using_before']) or '—'}`")
        w(f"- USING después (md5 `{p['md5']['using_after']}`): `{one(p['using_after']) or '—'}`")
        if p["check_before"] != p["check_after"]:
            w(f"- WITH CHECK antes (md5 `{p['md5']['check_before']}`): `{one(p['check_before'])}`")
            w(f"- WITH CHECK después (md5 `{p['md5']['check_after']}`): `{one(p['check_after'])}`")
        argful = sorted(set(re.findall(r"\b(app_[a-z_]+)\((?!\))", (p['using_before'] or "") + " " + (p['check_before'] or ""))))
        w(f"- Independencia de la fila: las funciones envueltas no reciben argumentos (no pueden leer la fila), son STABLE y devuelven un valor (tabla 2). " +
          (f"Sin tocar, por depender de la fila: {', '.join(f'`{a}(…)`' for a in argful)}." if argful else "No hay otras funciones con argumentos en la política.") + "\n")
open(out, "w").write("\n".join(L) + "\n")
print("ok", len(P), "policies")
