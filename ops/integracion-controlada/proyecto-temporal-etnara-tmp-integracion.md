# Proyecto temporal `etnara-tmp-integracion` (Railway): inventario (13-dic-2026)

Solo documentación. **No se elimina ni se detiene nada** sin decisión de Rafa. Fuente: plano de control de Railway
(solo lectura), métricas de los últimos 7 días y precios publicados de Railway: memoria a $10 por GB/mes, CPU a $20
por vCPU/mes, volumen a $0,15 por GB/mes y salida de red a $0,05 por GB. No se leyó ningún valor de variable.

Entorno `ensayo`, región us-east4, creado el 1-dic-2026. Es el ensayo integrado de Care y Connect, accesible solo por un
túnel de Cloudflare (sin dominios públicos de Railway).

| Servicio | Finalidad (según su origen y configuración) | Memoria media | CPU media | Disco | Costo estimado / mes |
|---|---|---|---|---|---|
| care-db | PostgreSQL **18** de Care para el ensayo (volumen de 50 GB asignado) | 0,062 GB | 0,001 | 0,88 GB | ≈ $0,78 |
| care-api | Backend de Care, rama `tmp-integracion-api` | 0,291 GB | 0,001 | — | ≈ $2,94 |
| care-portal | Portal de Care, rama `tmp-integracion-portal` | 0,033 GB | 0,000 | — | ≈ $0,34 |
| connect-db | PostgreSQL **16** de Connect (volumen de 2 GB) | 0,095 GB | 0,004 | 0,18 GB | ≈ $1,07 |
| connect-api | API de Connect, rama `entorno-temporal-integracion` | 0,069 GB | 0,001 | — | ≈ $0,71 |
| buzon | Buzón y notificador de correo de Connect (`dist/mailer.js`): recoge los correos del ensayo sin enviarlos fuera | 0,055 GB | 0,005 | — | ≈ $0,66 |
| preparador | Tarea única de preparación (semilla y usuarios del ensayo); no se reinicia y no consume ahora; volumen de estado de 500 MB | 0 | 0 | 0,03 GB | ≈ $0,01 |
| cloudflared | Túnel de Cloudflare que da acceso privado al ensayo (Cloudflare Access) | 0,037 GB | 0,010 | — | ≈ $0,57 |
| **Total** | | | | | **≈ $7 / mes (≈ $0,24 / día)** |

Notas:
- Estimación con el uso medio de 7 días, sin la tarifa del plan ni la salida de red. Railway puede facturar los
  volúmenes por el tamaño asignado o por el usado; si es por el asignado, care-db sumaría hasta ≈ $7,50 / mes (50 GB).
  Conviene confirmarlo en la factura del espacio de trabajo antes de decidir.
- Contiene credenciales propias del ensayo (variables `PW_*`, `PG_ADMIN_*`, `TUNNEL_TOKEN`, `CF_ACCESS_*`): si se
  retira, se retiran con él. Los nombres constan aquí; los valores no se leyeron.
- No se usará para D-02: comparte servidor con Connect y los roles de PostgreSQL son de todo el servidor (decisión de
  Rafa del 13-dic).
