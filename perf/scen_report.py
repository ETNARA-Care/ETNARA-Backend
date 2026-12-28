#!/usr/bin/env python3
"""perf/scen_report.py <scen dir> <out.md>: comparative report for scenarios A (main), B (PR A RLS), C (PR B pagination),
D (both). Reads, per run <S>-r<R>-<level>/: summary.json (k6), resources.csv (sampler), function_calls.tsv,
top_total.tsv, pg_slow_over/err counts, STOPPED. Spanish output; numbers only from the files."""
import csv, json, os, statistics as st, sys
D, OUT = sys.argv[1], sys.argv[2]
SC = {"A": "A · main (referencia)", "B": "B · solo RLS (PR A)", "C": "C · solo paginación (PR B)", "D": "D · ambas"}
LEVELS = [40, 100, 250]
HELPERS = ["app_is_superadmin", "app_is_org_manager", "app_has_active_membership", "app_family_only_member", "app_residential_family_only",
           "app_is_org_admin", "app_is_org_manager_definer"]

def load(s, r, l):
    p = f"{D}/{s}-r{r}-{l}"
    if not os.path.exists(f"{p}/summary.json"): return None
    m = json.load(open(f"{p}/summary.json"))["metrics"]
    rows = list(csv.DictReader(open(f"{p}/resources.csv")))
    col = lambda c: [float(x[c]) for x in rows if x.get(c) not in ("", None)]
    fc = {}
    if os.path.exists(f"{p}/function_calls.tsv"):
        for line in open(f"{p}/function_calls.tsv"):
            f = line.rstrip("\n").split("\t")
            if len(f) >= 2 and f[1].isdigit(): fc[f[0]] = int(f[1])
    top = [l.rstrip("\n").split("\t") for l in open(f"{p}/top_total.tsv")] if os.path.exists(f"{p}/top_total.tsv") else []
    started, ended = open(f"{p}/started").read().strip(), open(f"{p}/ended").read().strip()
    return {"m": m, "col": col, "fc": fc, "top": top, "stopped": open(f"{p}/STOPPED").read().strip() if os.path.exists(f"{p}/STOPPED") else "",
            "slow": int(open(f"{p}/pg_slow_over_500ms_count").read()) if os.path.exists(f"{p}/pg_slow_over_500ms_count") else None,
            "started": started, "ended": ended,
            "timeouts": sum(1 for line in open(f"{p}/k6.txt", errors="ignore") if "request timeout" in line) if os.path.exists(f"{p}/k6.txt") else None}

def v(run, metric, stat):
    return run["m"].get(metric, {}).get("values", {}).get(stat)
def pct(x, ref):
    return "—" if x is None or not ref else f"{100 * (x / ref - 1):+.0f} %"
def q95(a):
    a = sorted(a); return a[min(len(a) - 1, int(.95 * len(a)))] if a else 0

runs = {(s, r, l): load(s, r, l) for s in SC for r in (1, 2) for l in LEVELS}
L = []; w = L.append
w("# Comparación A/B/C/D — laboratorio local (18-dic-2026)\n")
w("Generado por `perf/scen_report.py` a partir de los archivos de cada ejecución (carpeta de evidencia). Mismo laboratorio, datos sintéticos, configuración y perfil de carga para los cuatro escenarios; base nueva por ejecución. Objetivo del plan: **lecturas p95 ≤ 300 ms**.\n")

w("## 1. Resumen por escenario y nivel (repetición 1)\n")
w("| Escenario | Usuarios | Peticiones/s | Lecturas p50 / p95 / p99 (ms) | Escrituras p95 (ms) | ¿Lecturas p95 ≤ 300? | Errores | Tiempos agotados | Fugas | Sondeos denegados | CPU máq. media / máx. | Postgres CPU p95 | RSS backend máx. (MB) | Conexiones activas p95 / máx. | En espera (máx.) | Parada |")
w("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|")
for l in LEVELS:
    for s in SC:
        x = runs[(s, 1, l)]
        if not x: w(f"| {s} | {l} | (sin datos) |||||||||||||"); continue
        rd = "http_req_duration{kind:read}"; wr = "http_req_duration{kind:write}"
        p95 = v(x, rd, "p(95)")
        cpu = x["col"]("cpu_machine_pct"); pg = x["col"]("cpu_postgres_pct"); rss = x["col"]("rss_backend_mb"); act = x["col"]("db_active"); wt = x["col"]("db_waiting")
        denied = (v(x, "cross_org_probe_denied", "passes") or 0); probes = denied + (v(x, "cross_org_probe_denied", "fails") or 0)
        w(f"| {s} | {l} | {v(x, 'http_reqs', 'rate'):.1f} | {v(x, rd, 'med'):.0f} / {p95:.0f} / {v(x, rd, 'p(99)'):.0f} | {v(x, wr, 'p(95)'):.0f} | {'sí' if p95 <= 300 else '**no**'} | "
          f"{100 * v(x, 'http_req_failed', 'rate'):.2f} % | {x['timeouts'] if x['timeouts'] is not None else '—'} | {int(v(x, 'isolation_leak', 'count') or 0)} | {int(denied)}/{int(probes)} | "
          f"{st.mean(cpu):.0f} % / {max(cpu):.0f} % | {q95(pg):.0f} % | {max(rss):.0f} | {q95(act):.0f} / {max(act):.0f} | {max(wt) if wt else 0:.0f} | {'sí (saturación)' if x['stopped'] else 'no'} |")
w("\nCPU en % de un núcleo por proceso (la máquina tiene 2: 200 % = todo). «En espera»: conexiones activas que esperan algo que no es el cliente (bloqueos, E/S…). Un tiempo agotado contaría como error.\n")

w("## 2. Variación frente a A (repetición 1)\n")
w("| Usuarios | Métrica | B | C | D |")
w("|---|---|---|---|---|")
for l in LEVELS:
    a = runs[("A", 1, l)]
    if not a: continue
    for name, metric, stat in [("Lecturas p95", "http_req_duration{kind:read}", "p(95)"), ("Lecturas p50", "http_req_duration{kind:read}", "med"),
                               ("Escrituras p95", "http_req_duration{kind:write}", "p(95)"), ("Peticiones/s", "http_reqs", "rate")]:
        w(f"| {l} | {name} | " + " | ".join(pct(v(runs[(s, 1, l)], metric, stat) if runs[(s, 1, l)] else None, v(a, metric, stat)) for s in "BCD") + " |")
    w(f"| {l} | CPU de Postgres (media) | " + " | ".join(pct(st.mean(runs[(s, 1, l)]["col"]("cpu_postgres_pct")) if runs[(s, 1, l)] else None, st.mean(a["col"]("cpu_postgres_pct"))) for s in "BCD") + " |")
    w(f"| {l} | Evaluaciones RLS (llamadas a funciones de permiso) | " + " | ".join(pct(sum(runs[(s, 1, l)]["fc"].get(h, 0) for h in HELPERS) if runs[(s, 1, l)] else None, sum(a["fc"].get(h, 0) for h in HELPERS)) for s in "BCD") + " |")

w("\n## 3. Rutas: p50 / p95 / p99 (ms), repetición 1\n")
for l in LEVELS:
    a = runs[("A", 1, l)]
    if not a: continue
    names = sorted([k[23:-1] for k in a["m"] if k.startswith("http_req_duration{name:") and (a["m"][k]["values"].get("count") or 0) > 0],
                   key=lambda n: -a["m"][f"http_req_duration{{name:{n}}}"]["values"]["p(95)"])
    w(f"### {l} usuarios\n")
    w("| Ruta | " + " | ".join(SC[s].split(" · ")[0] for s in SC) + " | D frente a A (p95) |")
    w("|---|" + "---|" * (len(SC) + 1))
    for n in names:
        cells = []
        for s in SC:
            x = runs[(s, 1, l)]; mv = x["m"].get(f"http_req_duration{{name:{n}}}", {}).get("values") if x else None
            cells.append(f"{mv['med']:.0f} / {mv['p(95)']:.0f} / {mv['p(99)']:.0f}" if mv and mv.get("count") else "—")
        d = runs[("D", 1, l)]; dv = d["m"].get(f"http_req_duration{{name:{n}}}", {}).get("values") if d else None
        w(f"| {n} | " + " | ".join(cells) + f" | {pct(dv['p(95)'] if dv else None, a['m'][f'http_req_duration{{name:{n}}}']['values']['p(95)'])} |")
    w("")

w("## 4. Evaluaciones RLS (llamadas a funciones de permiso durante el nivel)\n")
w("| Usuarios | Función | " + " | ".join(SC) + " |")
w("|---|---|" + "---|" * len(SC))
for l in LEVELS:
    for h in HELPERS:
        w(f"| {l} | `{h}` | " + " | ".join(f"{runs[(s, 1, l)]['fc'].get(h, 0):,}".replace(",", " ") if runs[(s, 1, l)] else "—" for s in SC) + " |")
w("\nIncluye llamadas desde políticas y desde funciones SECURITY DEFINER; los niveles detenidos por saturación duran menos (ver §1).\n")

w("## 5. Consultas más costosas (tiempo total en base, top 3 por escenario, 100 usuarios)\n")
for s in SC:
    x = runs[(s, 1, 100)]
    if not x: continue
    w(f"**{SC[s]}**\n")
    for t in x["top"][:3]:
        if len(t) >= 4: w(f"- {int(float(t[0])):,} ms en {t[1]} llamadas (media {t[2]} ms): `{t[3][:140]}`".replace(",", " "))
    w("")

w("## 6. Repeticiones (variabilidad)\n")
w("Lecturas p95 (ms) en las dos repeticiones (la segunda en orden inverso D, C, B, A, para compensar deriva de la máquina):\n")
w("| Escenario | Usuarios | Rep. 1 | Rep. 2 | Diferencia | Peticiones/s rep. 1 / rep. 2 |")
w("|---|---|---|---|---|---|")
for s in SC:
    for l in (40, 100):
        a1, a2 = runs[(s, 1, l)], runs[(s, 2, l)]
        if not (a1 and a2): continue
        x1, x2 = v(a1, "http_req_duration{kind:read}", "p(95)"), v(a2, "http_req_duration{kind:read}", "p(95)")
        w(f"| {s} | {l} | {x1:.0f} | {x2:.0f} | {pct(x2, x1)} | {v(a1, 'http_reqs', 'rate'):.1f} / {v(a2, 'http_reqs', 'rate'):.1f} |")
w("")
open(OUT, "w").write("\n".join(L) + "\n")
print("ok")
