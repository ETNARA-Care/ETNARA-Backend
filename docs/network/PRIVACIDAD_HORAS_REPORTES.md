# Privacidad de las horas exactas de reportes y avisos — requisito obligatorio antes de la apertura privada

**Estado:** REQUISITO REGISTRADO + PROPUESTA (sin implementar). Ordenado por Rafa el 15-dic-2026 al aprobar N5C:
«Registrar la privacidad de las horas exactas de reportes y notificaciones como requisito obligatorio antes de la apertura
privada. Preparar una solución separada sin modificar N1.»

No se modifica la migración 198 (N1) ni ninguna migración congelada. La solución propuesta iría en una migración nueva
(**216**, a reservar solo si Rafa la aprueba) que redefine funciones, como ya hicieron 212–215. Nada de esto es parte de N5C.

## Qué se protege

Que nadie fuera de ETNARA Central pueda deducir **quién reportó** una oferta por **cuándo** ocurrió algo. El riesgo real es la
organización: si sabe la hora exacta en que su oferta quedó retenida por reportes, puede cruzarla con la actividad de las
cuidadoras (quién solicitó, retiró o rechazó justo antes) y señalar a quien reportó.

## Inventario verificado (código en `b2e603b`/`68a7a49`)

| # | Dónde queda la hora exacta | Quién la ve | Estado |
|---|---|---|---|
| H1 | `notifications.created_at` del aviso `NETWORK_OFFERS_PAUSED` que 198 crea a las administradoras de la organización en el mismo instante del reporte que alcanza el umbral (`app_network_report_offer`, 198 l. ~1062) | **Organización** | **Abierto** — es la fuga principal |
| H2 | El cambio de estado de la oferta a `PAUSED/REPORTS` (la organización puede consultar su oferta repetidamente y ver cuándo cambió) | Organización | Inherente: acotable, no eliminable sin retrasar la retención |
| H3 | `network_offer_reports.created_at` en la lista de reportes de Central | Central | Aceptable (Central decide sobre reportes); se propone mostrarla por día igualmente |
| H4 | `notifications.created_at` de `NETWORK_REPORT_PENDING` a Central | Central | Igual que H3 |
| H5 | Auditoría: `OFFER_PAUSED_REPORTS` | Central | **Cerrado en N5B (214)**: solo día |
| H6 | Auditoría: `OFFER_REPORTED` | — | **Cerrado**: 212/214 lo excluyen de la auditoría; el evento no guarda quién reportó |
| H7 | N5C (215): la conversión de una pausa voluntaria a `REPORTS` también avisa a la organización al instante | Organización | **Abierto**, mismo caso que H1 (215 reutiliza `app_network_notify_admins`) |

## Propuesta (para decisión de Rafa)

**P1 · Aviso diferido a la organización (cierra H1 y H7).** 216 redefine `app_network_report_offer` (y el disparador de 215)
para que **no** inserte el aviso a la organización en el momento; en su lugar deja una fila en una tabla de avisos diferidos
(`network_deferred_org_notices`, RLS forzada, sin permisos) y una tarea idempotente la entrega en una ventana fija diaria
(propuesta: 07:00 hora de Puerto Rico), con `created_at` = la ventana, no el reporte. La retención de la oferta **sigue
siendo inmediata** (seguridad primero). Sin servicios nuevos en Railway: la tarea se engancha al programador que ya ejecuta
los avisos de vencimiento de identidad (214).

**P2 · Estado sin hora fina (acota H2).** La organización ya no recibe `pausedAt` (verificado: las vistas de organización no lo
devuelven). Se documenta como riesgo residual que, consultando su oferta a menudo, puede ver el cambio; con umbral ≥ 2
reportes distintos y P1, el cruce deja de señalar a una persona concreta salvo con muy pocas solicitantes. Mitigación
adicional opcional: no retener por reportes ofertas con menos de N solicitantes vivas hasta revisión de Central (decisión comercial).

**P3 · Central por día (H3, H4).** Las rutas de Central muestran la fecha del reporte por día (mismo criterio de 214). Opcional:
Central confía en ETNARA, pero reduce lo que se expone si una cuenta de Central se ve comprometida.

## Decisiones que requiere

- D-P1: ¿ventana diaria única (07:00) o dos (07:00 y 17:00)?
- D-P2: ¿se aplica la mitigación de «pocas solicitantes»?
- D-P3: ¿se aplica P3 en Central?
- Reservar el prefijo 216 para esto (solo si se aprueba).

## Criterio de cierre (antes de la apertura privada)

Verificador con PostgreSQL 18 y datos ficticios: tras el reporte que alcanza el umbral, ninguna fila de `notifications` de la
organización tiene `created_at` entre el reporte y la ventana; la entrega es única aunque la tarea corra dos veces; la retención
es inmediata; Central sigue recibiendo su aviso.
