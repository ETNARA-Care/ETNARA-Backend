# N5C · Liberación de solicitudes aceptadas y pausa voluntaria de ofertas: diseño (para aprobación)

- Fecha: 15-dic-2026. Rama `claude/n5c-network-liberacion-pausa` (sobre N5B `b2e603b`). Solo documentación: **no hay código hasta que Rafa apruebe este diseño y las decisiones D1–D8.**
- Migración: **215** (libre en las 350 ramas remotas, 15-dic).
- No cambia: 198 (sus funciones), SmartMatch, Wallet, operaciones de ETNARA Care. Todo va en funciones nuevas que envuelven a las de 198 en la misma transacción, como N5A/N5B.

## 1. Liberar una solicitud aceptada (organización)

| | |
|---|---|
| Transición | `ACCEPTED` → `CLOSED` (estado terminal que ya existe). Implementado: evento `APPLICATION_CLOSED` de 198 + fila `RELEASE` en `network_org_decisions`, que es lo que distingue una liberación (la auditoría de Central muestra la fuente ORGANIZATION y no duplica el cierre) |
| Quién | Administración activa de la organización de la solicitud (`app_network_require_org_admin`) |
| Requisitos | Solicitud en `ACCEPTED`. Implementado: **categoría de motivo obligatoria**; nota interna opcional de 10–300 caracteres (obligatoria con «Otro motivo»; mismo filtro sin oráculo de N5B); **confirmación obligatoria también en la API** (`confirm: true`) además del diálogo |
| Nunca | `HIRED` (contratación confirmada), ni ninguna otra solicitud de la oferta |

Efectos, en una sola transacción (bloqueo oferta → solicitud, el mismo orden que 198):
1. La solicitud pasa a `CLOSED` con `ended_at` (función de 198 `app_network_end_application`).
2. Se borran sus credenciales compartidas (`network_application_credentials`): la organización deja de poder leerlas.
3. El contacto compartido deja de leerse (198 solo lo da con `ACCEPTED` o `HIRED` < 30 días).
4. El consentimiento de unión no se usa: no se crea ninguna membresía.
5. La plaza queda libre (`app_network_seats_taken` cuenta `ACCEPTED`); la organización puede seleccionar a otra persona si la oferta sigue publicada.
6. La oferta no cambia de estado. Las demás solicitudes y las contrataciones confirmadas no se tocan.
7. Aviso a la cuidadora (`NETWORK_APPLICATION_RELEASED`), con texto propio.
8. Registro en el historial de decisiones de la organización (sección 4).

Concurrencia: si a la vez la cuidadora retira la solicitud o revoca el consentimiento, o la organización confirma la contratación, la segunda operación encuentra el estado ya cambiado y falla con `NETWORK_APPLICATION_STATE`, sin efectos.
La cuidadora no puede volver a solicitar la misma oferta (198 lo impide: una solicitud por oferta y persona).

## 2. Pausa voluntaria (organización)

| | |
|---|---|
| Transición | `PUBLISHED` → `PAUSED` con motivo de pausa `ORGANIZATION` |
| Quién | Administración activa de la organización |
| Solo desde | `PUBLISHED`. **Nunca** sustituye una retención: `CENTRAL`, `REPORTS`, `IDENTITY`, `NETWORK_OFF` ni `SUSPENDED` |
| Plazos | No se amplía nada: ni la fecha de cierre de solicitudes (`expires_at`) ni los plazos de aceptación |

Efectos sobre las solicitudes existentes mientras dure la pausa:

| Estado | Qué pasa |
|---|---|
| `SUBMITTED` / `SHORTLISTED` | Siguen. La cuidadora puede retirarse. La organización puede preseleccionar o rechazar, pero no seleccionar (198 exige oferta publicada) |
| `SELECTED` | **D4** (recomendación: no se puede pausar mientras haya selecciones vigentes) |
| `ACCEPTED` | Siguen aceptadas. Mientras dure la pausa no se confirma la contratación ni se leen contacto ni credenciales (regla de 198 para cualquier pausa). **D5** |
| `HIRED` | Intactas |

Además: la oferta deja de verse y de recibir solicitudes. Si vence estando pausada, la tarea periódica de 198 la vence como hoy (termina las abiertas, no las aceptadas).

Retenciones más fuertes mientras está en pausa voluntaria:
- Central retiene: pasa a `CENTRAL` en la misma transacción. Central puede liberar o cerrar como siempre.
- Reportes que alcanzan el umbral: un trigger nuevo sobre los reportes convierte la pausa voluntaria en `REPORTS` en el momento. La organización no puede esquivar la retención pausando antes.
- Identidad vencida, Network apagado o suspensión: la oferta sigue en pausa voluntaria, pero no se puede reanudar hasta que se resuelva (y las acciones siguen bloqueadas por 198).

## 3. Reanudación (organización)

`PAUSED(ORGANIZATION)` → `PUBLISHED`, solo si se cumplen todas estas condiciones:
- la organización está activa, con Network y la identidad vigente;
- la oferta no ha vencido y el turno no ha empezado;
- no alcanza el umbral de reportes (si lo alcanza, queda en `REPORTS`);
- **D7**: el límite de ofertas activas.

La organización nunca reanuda `CENTRAL`, `REPORTS` ni `SUSPENDED`. 198 ya le permite reanudar `IDENTITY` y `NETWORK_OFF`, y eso no cambia.

## 4. Historial

- Tabla nueva `network_org_decisions`, de solo adición y protegida igual que la de Central:
  - quién, cuándo, organización, oferta, solicitud;
  - acción `RELEASE`, `PAUSE` o `RESUME`;
  - motivo y resultado que decidió el servidor.
- Se puede leer:
  - la organización: su historial en la ficha de la oferta;
  - Central: en Auditoría, como fuente nueva «Decisiones de organizaciones»;
  - la cuidadora: solo lo que diga **D2**.
- Nunca aparece quién reportó.

## 5. Notificaciones

| Hecho | A quién |
|---|---|
| Liberación | La cuidadora liberada |
| Pausa voluntaria | **D6** (recomendación: cuidadoras con solicitud abierta o aceptada) |
| Reanudación | Las mismas que recibieron el aviso de pausa |
| Pausa convertida en retención (Central o reportes) | La organización, como hoy |

## 6. Cambio de esquema que toca una tabla de 198 (**D1**)

`network_offers.paused_reason` solo admite `REPORTS`, `CENTRAL`, `IDENTITY`, `NETWORK_OFF` y `SUSPENDED`. La pausa voluntaria necesita añadir `ORGANIZATION` a esa restricción. Es un cambio que solo añade un valor, pero afecta a una tabla de N1.

Reversión de la 215:
- se niega mientras quede alguna oferta en pausa voluntaria;
- antes de revertir hay que suspender las operaciones afectadas.

## 7. Decisiones de negocio que necesito (D1–D8)

- **D1.** Ampliar la restricción de `paused_reason` de 198 con `ORGANIZATION`. Recomendación: **sí** (no hay alternativa limpia: una pausa sin estado `PAUSED` no bloquearía las solicitudes).
- **D2.** ¿La cuidadora liberada ve el motivo? Recomendación: **ve una categoría** (p. ej. «La organización cubrió el turno de otra forma») y no el texto libre.
- **D3.** ¿Se puede liberar con la oferta pausada, retenida, vencida o cerrada? Recomendación: **sí, en cualquier estado mientras la solicitud siga aceptada.** Liberar solo termina un compromiso, no reabre nada.
- **D4.** Selecciones vigentes (`SELECTED`) al pausar. Recomendación: **no se puede pausar** hasta que se resuelvan, porque la cuidadora no podría aceptar durante la pausa y su plazo (que no se amplía) seguiría corriendo. Alternativa: pausar igual y avisarle.
- **D5.** Aceptadas durante la pausa voluntaria. Recomendación: **quedan aceptadas y en espera.** La contratación, el contacto y las credenciales se reanudan con la oferta. Alternativa: impedir pausar con aceptadas.
- **D6.** ¿A quién se avisa de la pausa y de la reanudación? Recomendación: cuidadoras con solicitud `SUBMITTED`, `SHORTLISTED` o `ACCEPTED`.
- **D7.** ¿Reanudar exige estar por debajo del límite de ofertas activas por organización? Recomendación: **sí** (pausar no debe servir para saltarse el límite).
- **D8.** ¿Límite contra pausar y reanudar repetidamente? Recomendación: **no por ahora**. Queda en el historial y Central lo ve.

## 8. Pruebas previstas

PostgreSQL 18 local con datos ficticios, y verificador nuevo de la 215. Cubre:
- cada transición y cada rechazo;
- aislamiento entre organizaciones;
- concurrencia: liberar frente a retirarse, revocar o contratar; pausar frente a Central y a reportes;
- plazas y accesos derivados;
- atomicidad ante fallo forzado;
- permisos, RLS, SECURITY DEFINER y `search_path`;
- reversión y reaplicación;
- regresión completa: N1, 212, 213, 214 y `npm test`.

En el frontend:
- navegador para la organización, la cuidadora y Central;
- compatibilidad con un backend sin 215;
- accesibilidad, más una revisión independiente.

## Cambios tras la revisión independiente (R1, 15-dic)

- **La pausa voluntaria sigue debajo de una retención.** Si Central levanta su retención (RESUME) o descarta los reportes de una oferta que la organización había pausado y no reanudó, la oferta vuelve a `PAUSED/ORGANIZATION`, no se publica sola ni se avisa «reanudada». Se reconoce por la última decisión PAUSE/RESUME del historial (disparador `network_offers_keep_org_pause`, sin tocar 198). La reversión de la 215 se niega también en ese caso.
- **Una oferta ya vencida no se retiene por reportes** estando en pausa voluntaria (igual que F1 de 198).
- **Avisos:** se omite un aviso solo si el más reciente de esa solicitud es igual y no se ha leído; así el último aviso siempre refleja el estado.
- **Código sin la 215** (desplegado antes o con la 215 revertida): la lista de la cuidadora y la reanudación de 198 siguen funcionando.
- **Nota interna:** la longitud se cuenta en caracteres, igual que la base y el contador del navegador.
