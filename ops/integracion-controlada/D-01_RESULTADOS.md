# D-01 · Resultados (13-dic-2026, en curso)

**Cómo se ejecutó.** Lo ejecutó Rafa desde el teléfono, en la pestaña Data de Railway (servicio
`etnara-care-staging-db`, usuario `postgres`).

- La consola solo muestra el resultado de la última sentencia. Por eso cada bloque de DUET se ejecutó como un único
  `SELECT`, sin `BEGIN`/`ROLLBACK`.
- La sesión no estaba en solo lectura (`transaction_read_only = off`). La protección fue de procedimiento: una sola
  sentencia `SELECT` por ejecución, revisada antes y sin funciones que escriban.
- No se escribió ni se modificó ningún registro ni ninguna configuración.
- Los resultados son conteos y datos técnicos, sin nombres, correos ni ids de personas.

## Comprobaciones de base

| # | Resultado | Criterio de DUET | Estado |
|---|---|---|---|
| Base | `railway`, PostgreSQL 18.7, usuario `postgres` | Base de ETNARA Care en producción (`etnara-care-staging-db.railway.internal`, según el arranque del backend) | ✅ |
| R1 | `postgres`: superusuario y BYPASSRLS. `app_runtime`: sin superusuario, sin BYPASSRLS, sin CREATEROLE, con login | Administrador que salta RLS; `app_runtime` restringido | ✅ |
| R2 | 1 conexión `app_runtime` inactiva; ninguna `postgres` | La API usa `app_runtime` | ✅ |
| R3 | Última `211_push_cleanup_inactive_reason.sql`, total 194, ninguna de 199/200/210 | 211 · 194 · 0 | ✅ |
| R4 | `timesheets` 10 visibles; `organization_memberships` 16 visibles (estimación −1: tablas sin estadísticas) | Visibles ≈ reales; sin ceros falsos | ✅ |
| R5 | `ALLOWED_ORIGIN = https://etnara-care.github.io,https://app.etnaracare.com` (visto en el panel, sin cambios) | Solo `https`, incluye `app.etnaracare.com` | ✅ Nota: con #344 el código deja de permitir github.io por sí solo; se decide en el paso 2 si se queda en la variable |

## D-04 · B-007 (migración 200): hojas de horas existentes

- **K1** (aproximación DUET):
  - aprobadas: 2 hojas en 1 organización, 1.471 min por encima del turno; pago guardado 49.575 céntimos, factura 65.033;
  - pendientes: 1 hoja, 80 min, pago y factura en 0.
- **K1b:** 0 hojas aprobadas por encima de lo registrado.
- **K1c** (regla exacta de la 200, ±15 min):
  - aprobadas: 5 hojas en 2 organizaciones, 1.454 min que la 200 no pagaría;
  - pendientes: 1 hoja, 50 min.
- **Organizaciones afectadas** (K1-org y su confirmación sobre el conjunto de K1c): las mismas dos, ambas de
  demostración.
  - agencia HOME_CARE_AGENCY del 10-sep: nombre de demo; 5 de 7 miembros con correo de demo;
  - hogar RESIDENTIAL_CARE_HOME del 30-sep: nombre de demo; DEMO_ENVIRONMENT encendido.
- **Para D-04:** ningún cliente real afectado. Las hojas se conservan sin modificar. Sigue pendiente la decisión de Rafa
  sobre la hoja pendiente de demostración (revisarla o dejarla).

## D-05 · B-008 (migración 210): cambios del relleno — **CERRADO (Rafa, 13-dic 18:07)**

- **K2:**
  - administraciones de hogar a archivar: 0;
  - membresías a revocar: 1, en 1 organización.
- **K2b:** la agencia de demostración del 10-sep (nombre de demo). Es una exfamiliar sin vínculo activo y su correo no
  tiene patrón de demo.
- **K2b-cuenta:** usa el mismo filtro que K2b y evalúa la misma membresía (`membresias_evaluadas` = 1).
  - correo de proveedor personal común;
  - 0 membresías activas en organizaciones no demo;
  - no es cuenta de plataforma;
  - creada el 26-oct.
- **K2c:** no hace falta (K2 = 0 administraciones a archivar).
- **Decisión:** no hay que avisar a ninguna agencia real.
- **Observación para el expediente:** la única membresía afectada pertenece a una organización de demostración, pero usa
  un correo personal y **no se ha confirmado que la persona sea ficticia**.
- **La migración 210 sigue sin autorizar.**

## Pendiente

K3 (D-13), K4 y K4b (D-06).
