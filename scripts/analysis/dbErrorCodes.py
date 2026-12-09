#!/usr/bin/env python3
# Clasificación estática de los códigos RAISE EXCEPTION de las migraciones que no aparecen literalmente en src/.
# Solo lee el repositorio; no se conecta a ninguna base. Uso: python3 scripts/analysis/dbErrorCodes.py <repo> [salida]
import re,glob,json,os,collections,sys
root=os.path.abspath(sys.argv[1]); outdir=os.path.abspath(sys.argv[2] if len(sys.argv)>2 else '.'); os.chdir(root)
migs=sorted(glob.glob('migrations/*.sql'))
mig_text={m:open(m).read() for m in migs}
src_files=[f for f in glob.glob('src/**/*.ts',recursive=True)]
src="\n".join(open(f).read() for f in src_files)
raised=sorted({c for t in mig_text.values() for c in re.findall(r"RAISE EXCEPTION '([A-Z][A-Z0-9_]{4,})'",t)})
codes=[c for c in raised if c not in src]
out=[]
for code in codes:
    hits=[]
    for m,t in mig_text.items():
        for mm in re.finditer(r"RAISE EXCEPTION '%s'"%re.escape(code), t):
            fn=re.findall(r"CREATE (?:OR REPLACE )?FUNCTION\s+(?:public\.)?([a-z0-9_]+)\s*\(", t[:mm.start()])
            errc=re.search(r"USING ERRCODE\s*=\s*'(\w+)'", t[mm.end():mm.end()+80])
            hits.append((m,fn[-1] if fn else None, errc.group(1) if errc else None))
    fns=sorted({h[1] for h in hits if h[1]})
    trig=[]
    for m,t in mig_text.items():
        for f in fns:
            for tm in re.finditer(r"CREATE TRIGGER\s+(\w+)\s+((?:BEFORE|AFTER)[^;]*?)\s+ON\s+(?:public\.)?(\w+)[^;]*?EXECUTE (?:FUNCTION|PROCEDURE)\s+(?:public\.)?%s\b"%f, t, re.S):
                trig.append({"trigger":tm.group(1),"when":" ".join(tm.group(2).split())[:70],"table":tm.group(3)})
    called=[f for f in fns if re.search(r"\b%s\s*\("%f, src)]
    # SQL functions that call these functions and are themselves called from src (one level)
    callers=set()
    for m,t in mig_text.items():
        for f in fns:
            for cm in re.finditer(r"\b%s\s*\("%f, t):
                enc=re.findall(r"CREATE (?:OR REPLACE )?FUNCTION\s+(?:public\.)?([a-z0-9_]+)\s*\(", t[:cm.start()])
                if enc and enc[-1]!=f: callers.add(enc[-1])
    callers_src=sorted(c for c in callers if re.search(r"\b%s\s*\("%c, src))
    tables=sorted({x["table"] for x in trig})
    written=[tb for tb in tables if re.search(r"(INSERT INTO|UPDATE|DELETE FROM)\s+(public\.)?%s\b"%tb, src, re.I)]
    if called or callers_src: via="A"   # función llamada desde la API (directa o vía otra función)
    elif written: via="B"               # disparador sobre una tabla que la API escribe
    elif trig: via="C"                  # disparador sobre una tabla que la API no escribe directamente
    elif fns: via="D"                   # función que la API no llama
    else: via="E"                       # bloque DO / migración
    out.append({"code":code,"via":via,"functions":fns,"sqlstate":sorted({h[2] for h in hits if h[2]}),"migrations":sorted({os.path.basename(h[0])[:3] for h in hits}),
                "triggers":trig,"called_from_src":called,"via_functions":callers_src,"tables_written_by_src":written})
print(len(out), collections.Counter(o["via"] for o in out))

# ---- refinamiento: operación del disparador frente a lo que hace la API, categoría semántica, HTTP sugerido
def ops_of(when): return [o for o in ("INSERT","UPDATE","DELETE") if o in when.upper()]
def api_does(op, table):
    pat={"INSERT":r"INSERT INTO\s+(public\.)?%s\b","UPDATE":r"UPDATE\s+(public\.)?%s\b","DELETE":r"DELETE FROM\s+(public\.)?%s\b"}[op]%table
    return re.search(pat, src, re.I) is not None
def _category(code):
    c=code
    if re.search(r"IMMUTABLE|APPEND_ONLY|NO_DELETE|NOT_DELETABLE|HISTORY_KEPT|REVOKE_ONLY|ONLY_REVOCABLE|LINK_IMMUTABLE|HISTORICAL", c): return ("inmutabilidad","409")
    if re.search(r"AUTH_REQUIRED", c): return ("autenticación","401")
    if re.search(r"_ONLY$|ONLY_|FORBIDDEN|MANAGER_ONLY|OPS_ONLY|PLATFORM_ONLY|NOT_ALLOWED|CANNOT_|ADMIN_ROLE", c) and "BACKGROUND_JOB_ONLY" not in c: return ("autorización","403")
    if re.search(r"BACKGROUND_JOB_ONLY|PROVISIONING_SOURCE|CONTEXT_REQUIRED|SESSION_MISMATCH", c): return ("interno del sistema","500 (error de programación)")
    if re.search(r"NOT_FOUND|MISSING", c): return ("no encontrado","404")
    if re.search(r"MISMATCH|INVALID|REQUIRED|WINDOW|LIMIT|UNCHANGED|TIME_|MUST_START|DRAFT", c): return ("validación de datos","400/422")
    if re.search(r"ALREADY|CONFLICT|NOT_ACTIVE|NOT_ACCEPTED|OPEN|RESOLVED|ARRIVED|KEPT", c): return ("conflicto de estado","409")
    return ("otros","revisar")
OVERRIDES={
 "PHOTO_JOB_BATCH_TOO_LARGE":("interno del sistema","500 (error de programación)"),"PHOTO_PURGE_DISABLED":("interno del sistema","500 (error de programación)"),
 "PHOTO_STARTS_PENDING":("interno del sistema","500 (error de programación)"),"UNEXPECTED_TABLE":("interno del sistema","500 (error de programación)"),
 "RESIDENTIAL_ARCHIVE_NOT_DELETE":("inmutabilidad","409"),"SHIFT_FIELDS_LOCKED":("inmutabilidad","409"),"SHIFT_SCHEDULE_LOCKED":("inmutabilidad","409"),
 "SMARTMATCH_TERMS_LOCKED_AFTER_PUBLISH":("inmutabilidad","409"),
 "RESIDENTIAL_TECHNICAL_PROTECTED":("inmutabilidad","404 (no revelar la unidad técnica)"),"RESIDENTIAL_TECHNICAL_ROOM_NO_RESIDENTS":("inmutabilidad","404 (no revelar la unidad técnica)"),
 "RESIDENTIAL_ORG_NOT_VISIBLE":("no encontrado","404"),
 "RESIDENTIAL_ASSIGNMENT_RESIDENT_NOT_HERE":("validación de datos","400/422"),"RESIDENTIAL_SCHEDULE_OUTSIDE_WEEK":("validación de datos","400/422"),
 "RESIDENTIAL_SUBSTITUTION_RETROACTIVE":("validación de datos","400/422"),
}
for _c in ["RESIDENTIAL_ASSIGNMENT_DUPLICATE","RESIDENTIAL_CLOSURE_ACTIVE_ASSIGNMENTS","RESIDENTIAL_CLOSURE_ACTIVE_RESIDENTS","RESIDENTIAL_CLOSURE_FUTURE_SHIFTS",
  "RESIDENTIAL_NAME_TAKEN","RESIDENTIAL_ROOM_HAS_RESIDENTS","RESIDENTIAL_TRANSFER_ACTIVE_SHIFTS","RESIDENTIAL_UNIT_ARCHIVED","RESIDENTIAL_UNIT_HAS_ACTIVE_ROOMS",
  "SHIFT_STATUS_CANCELLED_IS_FINAL","SHIFT_STATUS_COMPLETED_IS_FINAL","SHIFT_STATUS_REQUIRES_CHECK_IN","SMARTMATCH_LINKED_SHIFT_ACTIVE"]: OVERRIDES[_c]=("conflicto de estado","409")
def category(code):
    if code in OVERRIDES: return OVERRIDES[code]
    return _category(code)
for o in out:
    reach=[]
    for t in o["triggers"]:
        for op in ops_of(t["when"]):
            if api_does(op, t["table"]): reach.append(f'{op} {t["table"]}')
    o["trigger_ops_by_api"]=sorted(set(reach))
    cat,http=category(o["code"])
    o["categoria"]=cat; o["http"]=http
    if o["via"]=="A": o["alcance"]="posible: la API llama a la función"
    elif o["trigger_ops_by_api"]: o["alcance"]="posible: la API hace la operación que dispara la guarda"
    elif o["via"] in ("B","C"): o["alcance"]="improbable: la API no hace la operación que dispara la guarda"
    else: o["alcance"]="no alcanzable desde la API (función sin llamadas)"
    # prioridad: alcanzable + dato de usuario → alta; alcanzable + defensa → media; no alcanzable → baja
    if o["alcance"].startswith("posible") and cat in ("validación de datos","conflicto de estado","no encontrado"): o["prioridad"]="alta"
    elif o["alcance"].startswith("posible"): o["prioridad"]="media"
    else: o["prioridad"]="baja"
print(collections.Counter(o["alcance"].split(":")[0] for o in out), collections.Counter(o["prioridad"] for o in out), collections.Counter(o["categoria"] for o in out))

# ---- traductores genéricos existentes en la API (no se ven buscando el código literal)
RES=re.compile(r"^(RESIDENTIAL_[A-Z_]+|ATTENDANCE_[A-Z_]+|MODALITY_NOT_AVAILABLE)$")
for o in out:
    states=o["sqlstate"] or ["P0001"]
    if RES.match(o["code"]) and all(s=="P0001" for s in states):
        o["traduccion_existente"]="sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares"
    elif RES.match(o["code"]):
        o["traduccion_existente"]=f"no: SQLSTATE {','.join(states)} distinto de P0001, el traductor de hogares no lo reconoce"
    elif any(s in ("23514","23503","23505","42501") for s in states):
        o["traduccion_existente"]=f"parcial: SQLSTATE {','.join(states)}; solo algunas rutas traducen ese SQLSTATE"
    else:
        o["traduccion_existente"]="no"
print(collections.Counter(o["traduccion_existente"].split(":")[0] for o in out))
print([ (o["code"],o["sqlstate"]) for o in out if o["traduccion_existente"].startswith("no: SQLSTATE")][:20])
json.dump(out,open(os.path.join(outdir,'codes.json'),'w'),ensure_ascii=False,indent=1)

# ---- documento
d=json.loads(json.dumps(out))
order={"alta":0,"media":1,"baja":2}
d.sort(key=lambda o:(order[o["prioridad"]],o["categoria"],o["code"]))
L=[]
L.append("# Clasificación de los códigos de error de la base sin traducción literal en la API (9-dic-2026)\n")
L.append("Línea de corrección y estabilización. **No son vulnerabilidades confirmadas.** Cada código es una guarda de la base de datos que *impide* una operación: si la API llega a ella sin validar antes, el resultado es un 500 en lugar de un 4xx claro (disponibilidad, diagnóstico y experiencia), pero la regla de negocio se cumple. La clasificación es **estática** (código y migraciones de main); ninguna fila se considera confirmada hasta que una prueba ejecutada la alcance (protocolo, regla 1). Se transfiere a la Auditoría Maestra.\n")
L.append("**Corrección del dato del 8-dic:** se informó de «127 códigos sin traducción». Es el número de códigos que no aparecen literalmente en `src/`; 33 de ellos (`RESIDENTIAL_*`, `ATTENDANCE_*`) sí se traducen mediante `src/modules/residential/residentialErrors.ts` (P0001 → 409/403/404) y otros 73 usan un SQLSTATE (23514, 23503, 42501) que algunas rutas traducen y otras no.\n")
L.append("Reproducible: `python3 scripts/analysis/dbErrorCodes.py . /tmp/salida` (genera `codes.json` y esta tabla).\n")
L.append("## Criterios\n")
L.append("- **Vía**: A, la API llama a la función (directa o mediante otra función); B, disparador sobre una tabla que la API escribe; C, disparador sobre una tabla que la API no escribe; D, función que la API no llama.")
L.append("- **Alcance**: *posible* si la API llama a la función o hace la operación (INSERT/UPDATE/DELETE) que dispara la guarda; *improbable* si la tabla se escribe pero no con esa operación; *no alcanzable* si nada de la API llega a ella.")
L.append("- **Categoría y HTTP sugerido**: inmutabilidad → 409; autorización → 403; autenticación → 401; validación de datos → 400/422; conflicto de estado → 409; no encontrado → 404; interno del sistema → se mantiene 500 (solo lo provoca un error de programación).")
L.append("- **Prioridad**: alta = alcance posible y error que un dato de usuario puede provocar (validación, conflicto, no encontrado); media = alcance posible y defensa en profundidad (inmutabilidad, autorización); baja = improbable o no alcanzable.")
L.append("- **Seguridad**: las guardas de autorización alcanzables son las únicas con relevancia de seguridad directa: si se alcanzan, falta la comprobación en la API y la base la está supliendo (el control funciona; la defensa en profundidad pasa a ser la primera línea).\n")
from collections import Counter
L.append("## Resumen\n")
L.append("| Prioridad | Códigos |\n|---|---|")
for k,v in sorted(Counter(o["prioridad"] for o in d).items(), key=lambda x: order[x[0]]): L.append(f"| {k} | {v} |")
L.append("")
L.append("| Traducción existente | Códigos |\n|---|---|")
for k,v in Counter(o["traduccion_existente"].split(":")[0] for o in d).items(): L.append(f"| {k} | {v} |")
L.append("")
L.append("## Relevancia de seguridad\n")
L.append("Solo las guardas de autorización alcanzables tienen relevancia de seguridad directa, y en sentido defensivo: si una prueba las alcanza, la base está supliendo una comprobación que falta en la API (el control funciona; deja de ser defensa en profundidad). Ninguna se considera vulnerabilidad sin una prueba ejecutada.\n")
L.append("| Código | Alcance | HTTP sugerido |\n|---|---|---|")
for o in d:
    if o["categoria"]=="autorización": L.append(f'| `{o["code"]}` | {o["alcance"]} | {o["http"]} |')
L.append("")
L.append("## Tabla completa\n")
L.append("| Código | Prioridad | Categoría | Vía | Alcance | Traducción existente | HTTP sugerido | Funciones / disparadores |")
L.append("|---|---|---|---|---|---|---|---|")
for o in d:
    where=", ".join(o["functions"][:2]) + (" · disp.: "+", ".join(sorted({t["table"] for t in o["triggers"]}))[:60] if o["triggers"] else "")
    L.append(f'| `{o["code"]}` | {o["prioridad"]} | {o["categoria"]} | {o["via"]} | {o["alcance"]} | {o["traduccion_existente"]} | {o["http"]} | {where} |')
L.append("\n## Siguiente paso (Auditoría Maestra)\n")
L.append("Para cada código de prioridad alta: una prueba HTTP que intente alcanzarlo con datos válidos de usuario. Si responde 500, traducirlo al HTTP sugerido en la ruta (no con un traductor global que pueda esconder errores reales). Los de prioridad media: confirmar que la API valida antes; si la base es la única barrera, documentarlo. Los de baja: sin acción.")
open(os.path.join(outdir,'db-error-codes.md'),'w').write("\n".join(L)+"\n")
print(len(d))
