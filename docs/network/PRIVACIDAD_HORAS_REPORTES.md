# Privacidad de las horas exactas de reportes y avisos (N5P · migración 216)

**Estado:** IMPLEMENTADO en rama aislada (`claude/n5p-network-privacidad-horas`, sobre N5C). Requisito obligatorio antes de la
apertura privada. Sin fusionar ni desplegar. Autorizado por Rafa el 15-dic-2026 (21:26).

## Qué se protege y qué no se promete

Se trata de que una organización no pueda deducir **quién** reportó una oferta a partir de **cuándo** ocurrió algo.

**No hay anonimato absoluto.** La retención sigue siendo inmediata, por decisión de Rafa (se retrasa el aviso, no la
protección). Por eso quedan vías indirectas, descritas abajo, que reducen el riesgo pero no lo eliminan. Lo que sí garantiza
la 216 es que ningún dato **enviado** por ETNARA a la organización lleva la hora del reporte, y que Central solo lo ve por fecha.

## Decisiones aplicadas (Rafa, 15-dic 21:26)

| # | Decisión | Implementación |
|---|---|---|
| 1 | Avisos a la organización en dos ventanas: 07:00 y 17:00 de Puerto Rico | Cola `network_deferred_org_notices` y `app_network_notice_window` (siguiente ventana estrictamente posterior; Puerto Rico no usa horario de verano). El aviso entregado lleva la **hora de la ventana**, no la del reporte ni la de la entrega. |
| 2 | Las retenciones automáticas siguen siendo inmediatas, con las condiciones de siempre | 198 y 215 sin cambios. |
| 3 | Se retrasa el aviso, no la protección | Un disparador sobre `notifications` intercepta solo el aviso `NETWORK_OFFERS_PAUSED` creado en la misma transacción que una retención por reportes. |
| 4 | Central puede intervenir de inmediato | Su aviso `NETWORK_REPORT_PENDING` sigue llegando al momento. Ahora es uno por oferta y persona mientras no lo lea, para que no fije la hora de cada reporte. El reporte que **retiene** la oferta avisa siempre, para que Central sepa de inmediato que la organización ya está afectada. |
| 5 | Central ve los reportes solo por fecha | Las listas de 212 y 214 se redefinen con la **misma firma**: `created_at` es el mediodía de Puerto Rico de la fecha, el orden es (fecha, id) y el cursor va por fecha. La de 198, sin uso, deja de estar disponible para `app_runtime`. |

**Evidencia original:** `network_offer_reports.created_at`, `network_events.occurred_at` y `network_deferred_org_notices.created_at`
se conservan intactos. Solo tienen acceso el propietario de la base y las auditorías internas; `app_runtime` no puede leerlos
(comprobado en P0 y P11).

## Evaluación de inferencia temporal

| Vía | Quién | Antes | Con la 216 |
|---|---|---|---|
| Aviso a la organización por retención por reportes (198 y disparador de 215) | Organización | Hora exacta | **Cerrada.** Llega a las 07:00 o a las 17:00, con esa hora; varias retenciones de la misma oferta antes de una ventana dan un solo aviso. Solo indica que la retención ocurrió desde la ventana anterior (como máximo 10 h de día y 14 h de noche). |
| Respuestas de la API de la organización (ficha y lista de ofertas) | Organización | Sin hora de retención (verificado) | Igual: ni `pausedAt`, ni `updatedAt`, ni contadores de reportes (P4). |
| **Estado de la oferta** (consultar la ficha una y otra vez) | Organización | Hora exacta, con la precisión de cada consulta | **Riesgo residual inherente a la retención inmediata.** No se oculta el estado: ocultarlo retrasaría la protección o haría fallar acciones de forma engañosa. |
| Lista pública de ofertas (desaparece al retenerse) | Cualquiera (p. ej. una cuenta de cuidadora que colabore con la organización) | Igual que el estado | Residual, igual que el estado. |
| Reanudar (198 o 215) rechazado por reportes pendientes | Organización | Indica que hay reportes pendientes | Residual. Solo informa que se alcanzó el umbral (≥ 2 personas distintas por defecto), lo mismo que el estado. |
| Contadores (`pendingReports`) | Solo Central | Central | Central (moderación). |
| Lista de reportes de Central (198, 212 y 214) | Central | Hora exacta, orden por hora y cursor con microsegundos | **Cerrada.** Solo fecha; dentro del día el orden es por id; el cursor lleva la fecha (P5). Un cursor emitido antes de la 216 vuelve a empezar ese día: puede repetir filas de ese día, nunca saltarlas (P5b). |
| Ficha de oferta de Central | Central | Sin horas de reportes | Igual (P6). |
| Auditoría de Central | Central | `OFFER_PAUSED_REPORTS` solo con el día (214); `OFFER_REPORTED` excluido | Igual (P6). |
| Aviso inmediato a Central (`NETWORK_REPORT_PENDING`) | Central | Uno por reporte, con hora | **Reducido.** Uno por oferta mientras no se lea, más el del reporte que retiene la oferta: su llegada fija esas horas. Es inherente a la decisión 4 (intervenir de inmediato). |
| **Acciones inmediatas de Central** (retener o cerrar la oferta poco después de un reporte) | Organización | Aviso inmediato | **Residual por la decisión 4.** El aviso de una acción de Central (`NETWORK_OFFERS_PAUSED` por Central, `NETWORK_OFFER_CLOSED_BY_CENTRAL`) llega al momento y no lleva la hora del reporte, pero si Central actúa a los pocos minutos, su hora se acerca a la del reporte. Recomendación operativa: cuando no haya urgencia, decidir sobre los reportes en bloques (por ejemplo, en las mismas ventanas). |
| Reversión de la 216 poco después de un reporte | Organización | — | **Residual.** La reversión entrega en el acto los avisos pendientes; si ocurre poco después de un reporte, su hora se acerca a la de ese reporte. Recomendación: revertir justo después de una ventana. |
| Cursores de auditoría | Central | Cerrado en N5B (asOf, solo el día) | Igual. |

Con la retención inmediata, la vía principal que queda es **consultar el estado repetidamente**. El umbral exige varias
personas distintas y la organización no sabe cuántas ni cuáles reportaron. Aun así, si muy pocas cuidadoras tuvieron contacto
con la oferta justo antes del cambio, la organización podría sospechar de ellas. Por decisión 2 no se aplica la mitigación de
«pocas solicitantes».

## Entrega de los avisos diferidos

- **Tarea:** la periódica de Network (`NETWORK_JOB`, cada 5 minutos) llama a `app_network_deferred_notices_tick()`, que solo
  entrega lo vencido.
- **Sin pérdidas ni duplicados:**
  - cada fila se bloquea (`FOR UPDATE SKIP LOCKED`), se entrega a la administración activa en ese momento y se marca, todo en una
    sola transacción;
  - si el proceso se interrumpe o la transacción se deshace, la fila queda pendiente;
  - si dos procesos corren a la vez, la entrega ocurre una sola vez;
  - repetir la tarea no duplica nada (P7);
  - la cola no se puede borrar, vaciar ni alterar; solo admite marcar una fila como entregada una vez (P11).
- **Independiente del resto de la tarea:** la entrega va primero, en su propia transacción, y también con Network apagado. Un
  fallo de la tarea de 198 o de 214 no la bloquea.
- **Con la tarea apagada** (`NETWORK_JOB` distinto de `on`), los avisos se quedan en la cola y se entregan cuando vuelva a correr,
  con la hora de su ventana. Antes de la 216 el aviso no dependía de la tarea. Por eso, al arrancar con la tarea apagada, el
  servidor registra `NETWORK_DEFERRED_NOTICES_OVERDUE {count}` si hay avisos vencidos (solo el número).
- **Organización sin administración activa en la ventana:** el aviso se marca entregado a 0 personas. Es el mismo
  comportamiento de 198 cuando no hay a quién avisar.

## Despliegue compatible (cuando se autorice)

El contrato de la API no cambia: las listas mantienen la misma firma y las mismas columnas. El código de N5P funciona con o sin
la 216 (la tarea omite la entrega si la función no existe), y el de N5C funciona con la 216.

0. **Condición previa obligatoria:** confirmar que `NETWORK_JOB=on` en el entorno de destino. Sin la tarea, los avisos a las
   organizaciones no se entregarían. No se ha leído ni cambiado ningún interruptor ni variable.
1. Desplegar el backend N5P (código). Hasta aplicar la 216, el registro `DB_RUNTIME_READINESS` indicará que falta
   `app_network_deferred_notices_tick`; no afecta al servicio.
2. Aplicar la migración 216.
3. Desplegar el frontend N5P (solo textos). Puede ir antes o después: funciona con cualquiera de los dos backends.

**No aplicar la 216 con el código de N5C sin el de N5P:** los avisos se diferirían pero nadie los entregaría hasta desplegar N5P.

## Reversión

`ops/216_network_privacidad_horas.rollback.sql` (se niega si hay migraciones posteriores aplicadas; la de 215 se niega mientras la 216 esté aplicada):

1. Entrega en el acto los avisos pendientes, una sola vez y con la hora de la reversión (no la del reporte; si la reversión ocurre poco después de un reporte, ver el riesgo residual «Reversión de la 216» en la tabla). Si la
   reversión falla, todo se deshace y siguen pendientes.
2. Quita el disparador, las funciones de entrega y las demás funciones nuevas, y el índice por fecha. Restaura el **texto exacto** de las listas de 212 y 214 (con
   hora) y devuelve a `app_runtime` la de 198.
3. Conserva la cola (evidencia) con su protección.

No hace falta volver antes el código. Después de una apertura con usuarios reales, suspender antes la moderación de reportes.
Reaplicar la 216 no repite ninguna entrega (P12b).

## Pruebas

`scripts/verifyNetworkN5P216.ts` (PostgreSQL 18, datos ficticios, base desechable): 18/18. La prueba P13 enumera las únicas
vías que crean una retención por reportes (198 `cg_report`, el disparador de 215 y la reanudación de 215): si aparece otra, falla
y obliga a revisar que registre `OFFER_PAUSED_REPORTS` antes de avisar. Las de 212 y 214 se ejecutan sin la
216, porque prueban las listas con hora de su fase; la de 215, con la 216 aplicada.
