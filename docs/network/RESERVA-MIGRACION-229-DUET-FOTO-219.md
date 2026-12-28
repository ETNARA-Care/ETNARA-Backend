# Reserva documental 229 — DUET-FOTO-219

**Estado:** solicitud de reserva documental en PR borrador. No autoriza inclusión de una migración, integración ni despliegue.

## Dictámenes y disponibilidad
- Por instrucción expresa de Rafa, se registra la conformidad comunicada de GPT para preparar la reserva 229, condicionada a su reconfirmación.
- Reconfirmación en GitHub: main `b12863574daf951a411cab5a0bec49265b9b0000`; árbol completo (1078 entradas, no truncado); los 59 PR abiertos se revisaron por sus archivos cambiados, sin errores ni coincidencias de migración/reversión o archivo de reserva 229. La mención de 229 en #385 es una exclusión expresa. No se halló reserva 229 en el backlog de main. Reconfirmar antes de integrar y registrar cualquier colisión.
- Se registra asimismo el dictamen favorable comunicado de GPT para DUET-N-001, #385, cabeza `7748153a67baaaafa51cf1acc1843779d0469769`, base `b12863574daf951a411cab5a0bec49265b9b0000`. CI oficial [52193362185](https://github.com/ETNARA-Care/ETNARA-Backend/actions/runs/52193362185): 166/166 en validate-backend y 18/18 en passkeys-pg18, 184/184, comprobados directamente. #385 permanece pendiente de autorización expresa de fusión.

## Alcance reservado
- 229: limpieza fiable de archivos de foto de perfil, DUET-FOTO-219, dependencia de la 219. Nombres previstos: `migrations/229_profile_photo_storage_cleanup.sql` y `ops/229_profile_photo_storage_cleanup.rollback.sql`.
- R5 original SHA-256 `fb39e9452169b40cafd02b981f4eab946e3e78e661d9d1a067c6e38948bb585b`.
- Corrección independiente SHA-256 `c94c62dc3c005ad511c6fc9b08c65dff00a425f0a7a0367f8ecc783be1777cbd`.
- R5 corregido completo SHA-256 `d879b3c60981b71b19936034a6557a093930518aa2e45b73ddb243752b1a8c89`; conformidad en laboratorio, no aprobación de integración.
- Preservar #365 (`10df2aae2806e363d2c6bcdcc4b996921de39094`) y #386 (`6ef166c6bf8360458ce97e41e52e95109b491d0c`), así como #359 y R5 original.
- La integración de Network y FOTO-219 requiere su propia autorización y validación sobre main estable tras el cierre de #385. La 230 queda fuera del alcance. Mantener intacta la reversión 216.

## Límites
Solo documentación. No añadir SQL, pruebas, configuraciones ni código al PR. No fusionar #385, este PR ni los congelados sin autorización expresa de Rafa. No modificar producción, I1, Network ni Connect; no desplegar ni contratar recursos.
