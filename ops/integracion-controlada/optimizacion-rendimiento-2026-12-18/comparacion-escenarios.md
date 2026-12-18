# Comparación A/B/C/D — laboratorio local (18-dic-2026)

Generado por `perf/scen_report.py` a partir de los archivos de cada ejecución (carpeta de evidencia). Mismo laboratorio, datos sintéticos, configuración y perfil de carga para los cuatro escenarios; base nueva por ejecución. Objetivo del plan: **lecturas p95 ≤ 300 ms**.

## 1. Resumen por escenario y nivel (repetición 1)

| Escenario | Usuarios | Peticiones/s | Lecturas p50 / p95 / p99 (ms) | Escrituras p95 (ms) | ¿Lecturas p95 ≤ 300? | Errores | Tiempos agotados | Fugas | Sondeos denegados | CPU máq. media / máx. | Postgres CPU p95 | RSS backend máx. (MB) | Conexiones activas p95 / máx. | En espera (máx.) | Parada |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A | 40 | 3.0 | 34 / 641 / 1220 | 108 | **no** | 0.00 % | 0 | 0 | 57/57 | 16 % / 50 % | 65 % | 327 | 1 / 3 | 0 | no |
| B | 40 | 3.0 | 35 / 603 / 921 | 109 | **no** | 0.00 % | 0 | 0 | 54/54 | 14 % / 33 % | 50 % | 303 | 1 / 2 | 0 | no |
| C | 40 | 3.0 | 33 / 520 / 813 | 103 | **no** | 0.00 % | 0 | 0 | 57/57 | 14 % / 34 % | 50 % | 304 | 1 / 2 | 0 | no |
| D | 40 | 3.0 | 35 / 464 / 748 | 115 | **no** | 0.00 % | 0 | 0 | 57/57 | 13 % / 39 % | 47 % | 307 | 1 / 3 | 0 | no |
| A | 100 | 7.5 | 39 / 674 / 1368 | 175 | **no** | 0.00 % | 0 | 0 | 201/201 | 39 % / 88 % | 125 % | 329 | 3 / 5 | 0 | no |
| B | 100 | 7.5 | 36 / 575 / 895 | 136 | **no** | 0.00 % | 0 | 0 | 204/204 | 31 % / 66 % | 99 % | 309 | 2 / 3 | 0 | no |
| C | 100 | 7.4 | 39 / 589 / 993 | 173 | **no** | 0.00 % | 0 | 0 | 186/186 | 35 % / 76 % | 105 % | 309 | 3 / 7 | 0 | no |
| D | 100 | 7.4 | 43 / 577 / 1021 | 180 | **no** | 0.00 % | 0 | 0 | 189/189 | 35 % / 80 % | 102 % | 311 | 2 / 4 | 0 | no |
| A | 250 | 13.4 | 1060 / 5141 / 7926 | 3538 | **no** | 0.00 % | 0 | 0 | 190/190 | 75 % / 100 % | 189 % | 370 | 10 / 10 | 1 | sí (saturación) |
| B | 250 | 16.9 | 231 / 2850 / 4989 | 2269 | **no** | 0.00 % | 0 | 0 | 447/447 | 81 % / 100 % | 189 % | 419 | 9 / 10 | 0 | no |
| C | 250 | 15.7 | 1480 / 4615 / 7090 | 3809 | **no** | 0.00 % | 0 | 0 | 480/480 | 88 % / 100 % | 189 % | 382 | 10 / 10 | 4 | no |
| D | 250 | 16.8 | 403 / 3127 / 4735 | 2352 | **no** | 0.00 % | 0 | 0 | 408/408 | 82 % / 100 % | 188 % | 374 | 9 / 10 | 0 | no |

CPU en % de un núcleo por proceso (la máquina tiene 2: 200 % = todo). «En espera»: conexiones activas que esperan algo que no es el cliente (bloqueos, E/S…). Un tiempo agotado contaría como error.

## 2. Variación frente a A (repetición 1)

| Usuarios | Métrica | B | C | D |
|---|---|---|---|---|
| 40 | Lecturas p95 | -6 % | -19 % | -28 % |
| 40 | Lecturas p50 | +3 % | -2 % | +5 % |
| 40 | Escrituras p95 | +1 % | -5 % | +7 % |
| 40 | Peticiones/s | -1 % | +1 % | +1 % |
| 40 | CPU de Postgres (media) | -17 % | -15 % | -25 % |
| 40 | Evaluaciones RLS por petición | -37 % | -28 % | -50 % |
| 100 | Lecturas p95 | -15 % | -13 % | -14 % |
| 100 | Lecturas p50 | -6 % | +0 % | +10 % |
| 100 | Escrituras p95 | -22 % | -1 % | +3 % |
| 100 | Peticiones/s | -0 % | -0 % | -1 % |
| 100 | CPU de Postgres (media) | -21 % | -11 % | -13 % |
| 100 | Evaluaciones RLS por petición | -36 % | -26 % | -48 % |
| 250 | Lecturas p95 | -45 % | -10 % | -39 % |
| 250 | Lecturas p50 | -78 % | +40 % | -62 % |
| 250 | Escrituras p95 | -36 % | +8 % | -34 % |
| 250 | Peticiones/s | +26 % | +17 % | +25 % |
| 250 | CPU de Postgres (media) | +9 % | +18 % | +9 % |
| 250 | Evaluaciones RLS por petición | -30 % | -21 % | -41 % |

## 3. Rutas: p50 / p95 / p99 (ms), repetición 1

### 40 usuarios

| Ruta | A | B | C | D | D frente a A (p95) |
|---|---|---|---|---|---|
| GET shifts (admin list) | 1145 / 1675 / 2098 | 774 / 1257 / 1315 | 549 / 859 / 991 | 482 / 815 / 943 | -51 % |
| GET operations/center | 653 / 930 / 1008 | 648 / 988 / 1072 | 694 / 1027 / 1051 | 611 / 1002 / 1253 | +8 % |
| GET family-shifts | 255 / 472 / 681 | 138 / 219 / 408 | 260 / 400 / 483 | 139 / 221 / 422 | -53 % |
| GET care-recipients | 132 / 194 / 212 | 140 / 201 / 214 | 145 / 226 / 307 | 138 / 211 / 272 | +9 % |
| GET me/shifts | 103 / 178 / 259 | 69 / 101 / 112 | 99 / 151 / 223 | 65 / 120 / 169 | -32 % |
| GET shift care-events | 79 / 130 / 162 | 74 / 163 / 193 | 75 / 145 / 158 | 75 / 145 / 191 | +11 % |
| GET conversations | 55 / 113 / 138 | 57 / 93 / 107 | 55 / 99 / 134 | 56 / 95 / 134 | -16 % |
| POST care-event | 70 / 112 / 147 | 72 / 111 / 197 | 72 / 105 / 149 | 74 / 128 / 181 | +14 % |
| POST /auth/login | 51 / 81 / 94 | 53 / 74 / 80 | 47 / 68 / 87 | 50 / 77 / 92 | -5 % |
| GET timeline | 53 / 78 / 106 | 56 / 80 / 115 | 51 / 79 / 93 | 50 / 83 / 122 | +6 % |
| GET messages | 43 / 69 / 76 | 49 / 69 / 101 | 46 / 65 / 81 | 44 / 88 / 121 | +27 % |
| GET me/care-recipients | 47 / 65 / 75 | 46 / 63 / 77 | 49 / 79 / 112 | 45 / 72 / 98 | +12 % |
| POST message | 36 / 52 / 63 | 36 / 46 / 47 | 34 / 53 / 56 | 34 / 53 / 55 | +1 % |
| GET workers | 25 / 40 / 72 | 25 / 63 / 82 | 26 / 49 / 87 | 26 / 74 / 101 | +84 % |
| GET shift | 22 / 34 / 75 | 22 / 34 / 47 | 22 / 39 / 58 | 21 / 41 / 63 | +20 % |
| GET /me | 13 / 25 / 45 | 14 / 24 / 36 | 13 / 23 / 25 | 13 / 24 / 33 | -5 % |
| GET observations | 13 / 23 / 33 | 12 / 22 / 27 | 12 / 22 / 39 | 13 / 23 / 34 | -2 % |
| GET incidents | 13 / 22 / 29 | 12 / 19 / 22 | 11 / 20 / 22 | 13 / 16 / 30 | -29 % |
| GET caregiver-conversations | 13 / 19 / 31 | 12 / 22 / 32 | 12 / 23 / 37 | 13 / 23 / 43 | +21 % |
| probe other agency | 8 / 15 / 23 | 7 / 15 / 19 | 7 / 12 / 17 | 7 / 14 / 18 | -7 % |
| GET notifications | 8 / 14 / 22 | 8 / 13 / 19 | 8 / 15 / 24 | 8 / 13 / 19 | -6 % |

### 100 usuarios

| Ruta | A | B | C | D | D frente a A (p95) |
|---|---|---|---|---|---|
| GET shifts (admin list) | 1159 / 1883 / 3179 | 770 / 1284 / 1887 | 609 / 1130 / 1664 | 640 / 1171 / 2059 | -38 % |
| GET operations/center | 700 / 1146 / 1701 | 599 / 1063 / 1715 | 760 / 1567 / 2019 | 799 / 1358 / 1963 | +18 % |
| GET family-shifts | 274 / 565 / 732 | 136 / 240 / 294 | 274 / 644 / 1065 | 176 / 339 / 497 | -40 % |
| GET shift care-events | 138 / 333 / 481 | 129 / 279 / 374 | 149 / 380 / 555 | 160 / 377 / 563 | +13 % |
| GET care-recipients | 138 / 301 / 479 | 136 / 237 / 301 | 148 / 308 / 613 | 174 / 321 / 467 | +7 % |
| GET me/shifts | 101 / 226 / 321 | 61 / 120 / 197 | 111 / 264 / 459 | 77 / 184 / 277 | -19 % |
| POST care-event | 74 / 182 / 272 | 69 / 137 / 224 | 78 / 176 / 302 | 89 / 192 / 330 | +5 % |
| GET timeline | 55 / 143 / 208 | 51 / 109 / 181 | 56 / 138 / 238 | 64 / 135 / 187 | -6 % |
| GET conversations | 55 / 126 / 197 | 54 / 109 / 142 | 55 / 136 / 264 | 59 / 160 / 224 | +28 % |
| GET messages | 47 / 120 / 143 | 45 / 97 / 125 | 48 / 129 / 169 | 54 / 116 / 173 | -3 % |
| GET me/care-recipients | 45 / 117 / 184 | 44 / 94 / 152 | 48 / 124 / 191 | 52 / 122 / 202 | +5 % |
| POST /auth/login | 51 / 105 / 158 | 48 / 77 / 119 | 50 / 77 / 140 | 51 / 117 / 154 | +12 % |
| POST message | 36 / 74 / 111 | 34 / 86 / 118 | 39 / 111 / 198 | 40 / 100 / 188 | +35 % |
| GET workers | 26 / 63 / 108 | 24 / 59 / 82 | 27 / 70 / 144 | 30 / 71 / 121 | +12 % |
| GET shift | 23 / 63 / 98 | 20 / 47 / 78 | 22 / 57 / 95 | 25 / 67 / 113 | +8 % |
| GET caregiver-conversations | 13 / 33 / 53 | 11 / 27 / 47 | 13 / 35 / 77 | 14 / 36 / 78 | +8 % |
| GET observations | 13 / 33 / 56 | 12 / 28 / 50 | 13 / 36 / 69 | 15 / 38 / 63 | +14 % |
| GET /me | 13 / 31 / 54 | 12 / 27 / 44 | 14 / 40 / 74 | 14 / 34 / 52 | +8 % |
| GET incidents | 13 / 31 / 66 | 12 / 28 / 42 | 13 / 35 / 73 | 15 / 35 / 69 | +12 % |
| GET notifications | 8 / 22 / 41 | 7 / 17 / 35 | 8 / 21 / 42 | 9 / 24 / 51 | +6 % |
| probe other agency | 7 / 20 / 31 | 6 / 15 / 20 | 6 / 18 / 30 | 7 / 21 / 36 | +8 % |

### 250 usuarios

| Ruta | A | B | C | D | D frente a A (p95) |
|---|---|---|---|---|---|
| GET shifts (admin list) | 6075 / 10277 / 11589 | 2942 / 5917 / 6613 | 3987 / 6580 / 7134 | 2393 / 5035 / 6108 | -51 % |
| GET operations/center | 4033 / 9447 / 13328 | 2119 / 6765 / 8130 | 5756 / 10178 / 11962 | 2839 / 7032 / 8952 | -26 % |
| GET family-shifts | 1856 / 5586 / 7287 | 545 / 2597 / 3232 | 2546 / 4855 / 5973 | 798 / 3045 / 3897 | -45 % |
| GET shift care-events | 1852 / 4682 / 6920 | 1146 / 3829 / 4611 | 2801 / 5473 / 6442 | 1498 / 4100 / 5333 | -12 % |
| GET me/shifts | 1196 / 4481 / 6241 | 260 / 2308 / 2876 | 1681 / 4153 / 4962 | 412 / 2410 / 3335 | -46 % |
| GET workers | 1155 / 4315 / 5357 | 102 / 2118 / 2820 | 1354 / 3832 / 4891 | 274 / 2493 / 3311 | -42 % |
| GET shift | 903 / 3882 / 5247 | 90 / 2024 / 2642 | 1238 / 3584 / 4401 | 164 / 2144 / 3073 | -45 % |
| GET timeline | 720 / 3858 / 6079 | 226 / 2057 / 2644 | 1374 / 3775 / 4604 | 316 / 2408 / 3263 | -38 % |
| GET messages | 1022 / 3857 / 6493 | 215 / 2236 / 3181 | 1383 / 3738 / 4474 | 302 / 2239 / 3262 | -42 % |
| probe other agency | 31 / 3709 / 5429 | 23 / 1892 / 2771 | 1006 / 3113 / 3719 | 48 / 1565 / 2723 | -58 % |
| POST care-event | 1164 / 3538 / 5752 | 298 / 2295 / 3047 | 1565 / 3867 / 4726 | 437 / 2398 / 3426 | -32 % |
| GET care-recipients | 961 / 3442 / 5119 | 581 / 2728 / 3104 | 1784 / 4285 / 5084 | 737 / 2969 / 3759 | -14 % |
| GET caregiver-conversations | 793 / 3357 / 5237 | 55 / 2045 / 2817 | 1216 / 3509 / 4364 | 131 / 2131 / 3046 | -37 % |
| GET /me | 421 / 3227 / 5227 | 49 / 1914 / 2652 | 1140 / 3509 / 4397 | 107 / 2120 / 2997 | -34 % |
| POST message | 539 / 3118 / 5497 | 149 / 2022 / 2793 | 1409 / 3480 / 4261 | 180 / 2041 / 3063 | -35 % |
| GET conversations | 1035 / 3091 / 5670 | 197 / 2129 / 2753 | 1368 / 3700 / 4543 | 292 / 2292 / 3359 | -26 % |
| GET observations | 1008 / 2861 / 4088 | 57 / 1933 / 2703 | 1115 / 3408 / 4054 | 141 / 2131 / 3073 | -26 % |
| GET me/care-recipients | 372 / 2857 / 5125 | 174 / 2203 / 2794 | 1322 / 3531 / 4475 | 273 / 2167 / 3254 | -24 % |
| GET incidents | 456 / 2807 / 5241 | 62 / 2037 / 2736 | 1179 / 3554 / 4381 | 124 / 2320 / 3394 | -17 % |
| GET notifications | 632 / 2241 / 4642 | 35 / 1437 / 1987 | 873 / 2699 / 3545 | 100 / 1605 / 2350 | -28 % |
| POST /auth/login | 79 / 2086 / 3530 | 56 / 454 / 1069 | 70 / 1819 / 2873 | 60 / 746 / 1817 | -64 % |

## 4. Evaluaciones RLS por petición (llamadas a funciones de permiso ÷ peticiones del nivel)

| Usuarios | A | B | C | D |
|---|---|---|---|---|
| 40 | 774 | 490 | 559 | 390 |
| 100 | 806 | 517 | 599 | 421 |
| 250 | 817 | 574 | 648 | 479 |

Totales por función (no comparables entre niveles detenidos por saturación, que duran menos):

| Usuarios | Función | A | B | C | D |
|---|---|---|---|---|---|
| 40 | `app_is_superadmin` | 654 211 | 378 694 | 540 952 | 325 848 |
| 40 | `app_is_org_manager` | 137 121 | 99 230 | 80 429 | 71 463 |
| 40 | `app_has_active_membership` | 372 047 | 247 361 | 231 317 | 192 544 |
| 40 | `app_family_only_member` | 180 406 | 37 362 | 151 299 | 37 816 |
| 40 | `app_residential_family_only` | 141 780 | 141 662 | 113 541 | 114 396 |
| 40 | `app_is_org_admin` | 155 460 | 109 364 | 99 116 | 81 769 |
| 40 | `app_is_org_manager_definer` | 152 942 | 114 943 | 96 346 | 87 394 |
| 100 | `app_is_superadmin` | 2 522 837 | 1 500 726 | 2 101 506 | 1 293 006 |
| 100 | `app_is_org_manager` | 517 128 | 376 190 | 307 211 | 271 838 |
| 100 | `app_has_active_membership` | 1 420 232 | 957 464 | 895 917 | 748 963 |
| 100 | `app_family_only_member` | 683 512 | 152 768 | 578 587 | 152 819 |
| 100 | `app_residential_family_only` | 542 028 | 541 488 | 436 669 | 437 199 |
| 100 | `app_is_org_admin` | 591 866 | 420 812 | 381 814 | 316 452 |
| 100 | `app_is_org_manager_definer` | 582 086 | 441 015 | 372 236 | 336 715 |
| 250 | `app_is_superadmin` | 2 057 936 | 4 406 131 | 5 421 421 | 3 892 969 |
| 250 | `app_is_org_manager` | 391 025 | 950 765 | 727 740 | 694 272 |
| 250 | `app_has_active_membership` | 1 103 924 | 2 580 685 | 2 257 985 | 2 067 077 |
| 250 | `app_family_only_member` | 566 550 | 523 823 | 1 440 233 | 523 288 |
| 250 | `app_residential_family_only` | 456 748 | 1 461 175 | 1 118 205 | 1 204 384 |
| 250 | `app_is_org_admin` | 457 561 | 1 112 665 | 947 043 | 856 284 |
| 250 | `app_is_org_manager_definer` | 448 936 | 1 159 815 | 920 463 | 903 002 |

Incluye llamadas desde políticas y desde funciones SECURITY DEFINER; los niveles detenidos por saturación duran menos (ver §1).

## 5. Consultas más costosas (tiempo total en base, top 3 por escenario, 100 usuarios)

**A · main (referencia)**

- 321 715 ms en 517128 llamadas (media 0.62 ms): `-- True only for ORGANIZATION_ADMIN or SUPERVISOR in the current org. -- Used to grant broad tenant-wide read access; plain WORKER membershi`
- 296 928 ms en 232 llamadas (media 1279.86 ms): `SELECT s.id  s.organization_id  s.care_recipient_id  CASE WHEN app_is_technical_room(s.room_id) THEN $2 ELSE s.room_id END AS room_id  s.sch`
- 170 902 ms en 232 llamadas (media 736.65 ms): `SELECT s.id  s.scheduled_start  s.scheduled_end  COALESCE(NULLIF(trim(cr.preferred_name)  $2)  trim(concat_ws($3  cr.first_name  cr.last_nam`

**B · solo RLS (PR A)**

- 215 268 ms en 376190 llamadas (media 0.57 ms): `-- True only for ORGANIZATION_ADMIN or SUPERVISOR in the current org. -- Used to grant broad tenant-wide read access; plain WORKER membershi`
- 193 497 ms en 232 llamadas (media 834.04 ms): `SELECT s.id  s.organization_id  s.care_recipient_id  CASE WHEN app_is_technical_room(s.room_id) THEN $2 ELSE s.room_id END AS room_id  s.sch`
- 147 813 ms en 232 llamadas (media 637.13 ms): `SELECT s.id  s.scheduled_start  s.scheduled_end  COALESCE(NULLIF(trim(cr.preferred_name)  $2)  trim(concat_ws($3  cr.first_name  cr.last_nam`

**C · solo paginación (PR B)**

- 230 183 ms en 307211 llamadas (media 0.75 ms): `-- True only for ORGANIZATION_ADMIN or SUPERVISOR in the current org. -- Used to grant broad tenant-wide read access; plain WORKER membershi`
- 187 560 ms en 231 llamadas (media 811.95 ms): `SELECT s.id  s.scheduled_start  s.scheduled_end  COALESCE(NULLIF(trim(cr.preferred_name)  $2)  trim(concat_ws($3  cr.first_name  cr.last_nam`
- 152 277 ms en 231 llamadas (media 659.21 ms): `SELECT s.id  s.organization_id  s.care_recipient_id  CASE WHEN app_is_technical_room(s.room_id) THEN $3 ELSE s.room_id END AS room_id  s.sch`

**D · ambas**

- 213 273 ms en 271838 llamadas (media 0.78 ms): `-- True only for ORGANIZATION_ADMIN or SUPERVISOR in the current org. -- Used to grant broad tenant-wide read access; plain WORKER membershi`
- 190 762 ms en 232 llamadas (media 822.25 ms): `SELECT s.id  s.scheduled_start  s.scheduled_end  COALESCE(NULLIF(trim(cr.preferred_name)  $2)  trim(concat_ws($3  cr.first_name  cr.last_nam`
- 159 104 ms en 232 llamadas (media 685.79 ms): `SELECT s.id  s.organization_id  s.care_recipient_id  CASE WHEN app_is_technical_room(s.room_id) THEN $3 ELSE s.room_id END AS room_id  s.sch`

## 6. Repeticiones (variabilidad)

Lecturas p95 (ms) en las dos repeticiones (la segunda en orden inverso D, C, B, A, para compensar deriva de la máquina):

| Escenario | Usuarios | Rep. 1 | Rep. 2 | Diferencia | Peticiones/s rep. 1 / rep. 2 |
|---|---|---|---|---|---|
| A | 40 | 641 | 602 | -6 % | 3.0 / 3.0 |
| A | 100 | 674 | 681 | +1 % | 7.5 / 7.4 |
| B | 40 | 603 | 564 | -6 % | 3.0 / 3.0 |
| B | 100 | 575 | 562 | -2 % | 7.5 / 7.4 |
| C | 40 | 520 | 518 | -1 % | 3.0 / 3.0 |
| C | 100 | 589 | 561 | -5 % | 7.4 / 7.5 |
| D | 40 | 464 | 442 | -5 % | 3.0 / 3.0 |
| D | 100 | 577 | 479 | -17 % | 7.4 / 7.4 |

