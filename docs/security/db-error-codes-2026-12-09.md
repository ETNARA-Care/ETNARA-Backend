# Clasificación de los códigos de error de la base sin traducción literal en la API (9-dic-2026)

Línea de corrección y estabilización. **No son vulnerabilidades confirmadas.** Cada código es una guarda de la base de datos que *impide* una operación: si la API llega a ella sin validar antes, el resultado es un 500 en lugar de un 4xx claro (disponibilidad, diagnóstico y experiencia), pero la regla de negocio se cumple. La clasificación es **estática** (código y migraciones de main); ninguna fila se considera confirmada hasta que una prueba ejecutada la alcance (protocolo, regla 1). Se transfiere a la Auditoría Maestra.

**Corrección del dato del 8-dic:** se informó de «127 códigos sin traducción». Es el número de códigos que no aparecen literalmente en `src/`; 33 de ellos (`RESIDENTIAL_*`, `ATTENDANCE_*`) sí se traducen mediante `src/modules/residential/residentialErrors.ts` (P0001 → 409/403/404) y otros 73 usan un SQLSTATE (23514, 23503, 42501) que algunas rutas traducen y otras no.

Reproducible: `python3 scripts/analysis/dbErrorCodes.py . /tmp/salida` (genera `codes.json` y esta tabla).

## Criterios

- **Vía**: A, la API llama a la función (directa o mediante otra función); B, disparador sobre una tabla que la API escribe; C, disparador sobre una tabla que la API no escribe; D, función que la API no llama.
- **Alcance**: *posible* si la API llama a la función o hace la operación (INSERT/UPDATE/DELETE) que dispara la guarda; *improbable* si la tabla se escribe pero no con esa operación; *no alcanzable* si nada de la API llega a ella.
- **Categoría y HTTP sugerido**: inmutabilidad → 409; autorización → 403; autenticación → 401; validación de datos → 400/422; conflicto de estado → 409; no encontrado → 404; interno del sistema → se mantiene 500 (solo lo provoca un error de programación).
- **Prioridad**: alta = alcance posible y error que un dato de usuario puede provocar (validación, conflicto, no encontrado); media = alcance posible y defensa en profundidad (inmutabilidad, autorización); baja = improbable o no alcanzable.
- **Seguridad**: las guardas de autorización alcanzables son las únicas con relevancia de seguridad directa: si se alcanzan, falta la comprobación en la API y la base la está supliendo (el control funciona; la defensa en profundidad pasa a ser la primera línea).

## Resumen

| Prioridad | Códigos |
|---|---|
| alta | 49 |
| media | 55 |
| baja | 23 |

| Traducción existente | Códigos |
|---|---|
| sí | 33 |
| parcial | 73 |
| no | 21 |

## Relevancia de seguridad

Solo las guardas de autorización alcanzables tienen relevancia de seguridad directa, y en sentido defensivo: si una prueba las alcanza, la base está supliendo una comprobación que falta en la API (el control funciona; deja de ser defensa en profundidad). Ninguna se considera vulnerabilidad sin una prueba ejecutada.

| Código | Alcance | HTTP sugerido |
|---|---|---|
| `ESTABLISHMENT_DOCUMENT_PLATFORM_CANNOT_ARCHIVE` | posible: la API hace la operación que dispara la guarda | 403 |
| `ESTABLISHMENT_DOCUMENT_REVIEW_IS_PLATFORM_ONLY` | posible: la API hace la operación que dispara la guarda | 403 |
| `FAMILY_LOCATION_PERMISSION_MANAGER_ONLY` | posible: la API hace la operación que dispara la guarda | 403 |
| `NETWORK_ONLY_ADMIN_ROLE` | posible: la API llama a la función | 403 |
| `ORGANIZATION_PRODUCT_CHANGE_FORBIDDEN` | posible: la API hace la operación que dispara la guarda | 403 |
| `PHOTO_JOB_ONLY` | posible: la API llama a la función | 403 |
| `SELF_DECLARATION_INDEPENDENT_ONLY` | posible: la API hace la operación que dispara la guarda | 403 |
| `MODALITY_AUTHORIZATION_OPS_ONLY` | no alcanzable desde la API (función sin llamadas) | 403 |
| `ORGANIZATION_TYPE_CHANGE_NOT_ALLOWED` | no alcanzable desde la API (función sin llamadas) | 403 |

## Tabla completa

| Código | Prioridad | Categoría | Vía | Alcance | Traducción existente | HTTP sugerido | Funciones / disparadores |
|---|---|---|---|---|---|---|---|
| `ATTENDANCE_CODE_VERSION_CONFLICT` | alta | conflicto de estado | B | posible: la API hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 409 | app_attendance_code_guard · disp.: attendance_codes |
| `ATTENDANCE_POLICY_VERSION_CONFLICT` | alta | conflicto de estado | B | posible: la API hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 409 | app_attendance_policy_guard · disp.: attendance_policies |
| `JOURNEY_ALREADY_ARRIVED` | alta | conflicto de estado | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_shift_journey_validate · disp.: shift_journey_events |
| `JOURNEY_ASSIGNMENT_NOT_ACCEPTED` | alta | conflicto de estado | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_shift_journey_validate · disp.: shift_journey_events |
| `JOURNEY_SHIFT_NOT_ACTIVE` | alta | conflicto de estado | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_shift_journey_validate · disp.: shift_journey_events |
| `LOCATION_CHANGE_REQUEST_ALREADY_RESOLVED` | alta | conflicto de estado | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_location_change_request_transition · disp.: care_recipient_location_change_requests |
| `RESIDENTIAL_ASSIGNMENT_DUPLICATE` | alta | conflicto de estado | A | posible: la API llama a la función | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 409 | app_residential_assignment_guard · disp.: shift_resident_assignments |
| `RESIDENTIAL_CLOSURE_ACTIVE_ASSIGNMENTS` | alta | conflicto de estado | A | posible: la API llama a la función | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 409 | app_residential_close_establishment |
| `RESIDENTIAL_CLOSURE_ACTIVE_RESIDENTS` | alta | conflicto de estado | A | posible: la API llama a la función | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 409 | app_residential_close_establishment |
| `RESIDENTIAL_CLOSURE_FUTURE_SHIFTS` | alta | conflicto de estado | A | posible: la API llama a la función | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 409 | app_residential_close_establishment |
| `RESIDENTIAL_NAME_TAKEN` | alta | conflicto de estado | B | posible: la API hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 409 | app_residential_room_guard, app_residential_unit_guard · disp.: rooms, units |
| `RESIDENTIAL_ROOM_HAS_RESIDENTS` | alta | conflicto de estado | B | posible: la API hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 409 | app_residential_room_guard · disp.: rooms |
| `RESIDENTIAL_TRANSFER_ACTIVE_SHIFTS` | alta | conflicto de estado | B | posible: la API hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 409 | app_residential_recipient_room_guard · disp.: care_recipients |
| `RESIDENTIAL_UNIT_ARCHIVED` | alta | conflicto de estado | B | posible: la API hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 409 | app_residential_room_guard · disp.: rooms |
| `RESIDENTIAL_UNIT_HAS_ACTIVE_ROOMS` | alta | conflicto de estado | B | posible: la API hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 409 | app_residential_unit_guard · disp.: units |
| `SHIFT_ARRIVAL_ALREADY_REVIEWED` | alta | conflicto de estado | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_shift_arrival_guard · disp.: shift_arrivals |
| `SHIFT_STATUS_CANCELLED_IS_FINAL` | alta | conflicto de estado | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_shift_core_guard, app_shift_update_guard · disp.: shifts |
| `SHIFT_STATUS_COMPLETED_IS_FINAL` | alta | conflicto de estado | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_shift_core_guard, app_shift_update_guard · disp.: shifts |
| `SHIFT_STATUS_REQUIRES_CHECK_IN` | alta | conflicto de estado | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_shift_update_guard · disp.: shifts |
| `SMARTMATCH_LINKED_SHIFT_ACTIVE` | alta | conflicto de estado | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_smartmatch_opportunity_transition · disp.: smartmatch_opportunities |
| `PHOTO_RETENTION_POLICY_MISSING` | alta | no encontrado | A | posible: la API llama a la función | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 404 | app_attach_activity_photo |
| `RESIDENTIAL_ORG_NOT_VISIBLE` | alta | no encontrado | A | posible: la API llama a la función | no: SQLSTATE 42501 distinto de P0001, el traductor de hogares no lo reconoce | 404 | app_org_is_residential |
| `ATTENDANCE_CODE_MISMATCH` | alta | validación de datos | B | posible: la API hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 400/422 | app_attendance_punch_guard · disp.: attendance_punches |
| `ATTENDANCE_SHIFT_MISMATCH` | alta | validación de datos | B | posible: la API hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 400/422 | app_attendance_punch_guard · disp.: attendance_punches |
| `CARE_RECIPIENT_LOCATION_ORG_MISMATCH` | alta | validación de datos | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 400/422 | app_care_recipient_location_same_org · disp.: care_recipient_locations |
| `CONTRACT_PUBLISHER_REQUIRED` | alta | validación de datos | B | posible: la API hace la operación que dispara la guarda | no | 400/422 | app_contract_version_guard, app_role_terms_version_guard · disp.: contract_document_versions, role_terms_versions |
| `CONTRACT_VERSION_MUST_START_AS_DRAFT` | alta | validación de datos | B | posible: la API hace la operación que dispara la guarda | no | 400/422 | app_contract_version_guard · disp.: contract_document_versions |
| `INCIDENT_MUST_START_OPEN` | alta | validación de datos | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 400/422 | app_incident_guard · disp.: incidents |
| `INVALID_SIGNUP_REQUEST` | alta | validación de datos | A | posible: la API llama a la función | no | 400/422 | app_caregiver_signup_request |
| `INVOICE_MUST_START_AS_DRAFT` | alta | validación de datos | B | posible: la API hace la operación que dispara la guarda | no | 400/422 | app_billing_f22_guard · disp.: invoice_documents |
| `JOURNEY_DELAY_LIMIT` | alta | validación de datos | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 400/422 | app_shift_journey_validate · disp.: shift_journey_events |
| `JOURNEY_DELAY_UNCHANGED` | alta | validación de datos | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 400/422 | app_shift_journey_validate · disp.: shift_journey_events |
| `JOURNEY_OUTSIDE_WINDOW` | alta | validación de datos | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 400/422 | app_shift_journey_validate · disp.: shift_journey_events |
| `JOURNEY_TIME_INVALID` | alta | validación de datos | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 400/422 | app_shift_journey_validate · disp.: shift_journey_events |
| `PHOTO_EVENT_MISMATCH` | alta | validación de datos | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 400/422 | app_care_event_photo_guard · disp.: care_event_photos |
| `PHOTO_FILE_MISMATCH` | alta | validación de datos | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 400/422 | app_care_event_photo_guard · disp.: care_event_photos |
| `PHOTO_INVALID_FILE` | alta | validación de datos | A | posible: la API llama a la función | no | 400/422 | app_create_activity_photo, app_create_photo_consent_form |
| `PHOTO_JOB_INVALID` | alta | validación de datos | A | posible: la API llama a la función | no | 400/422 | app_photo_missing_record |
| `PHOTO_STORAGE_IDENTITY_INVALID` | alta | validación de datos | A | posible: la API llama a la función | no | 400/422 | app_photo_bind_storage_identity |
| `PHOTO_STORAGE_KEY_MISMATCH` | alta | validación de datos | A | posible: la API llama a la función | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 400/422 | app_create_activity_photo, app_create_photo_consent_form |
| `RESIDENTIAL_ASSIGNMENT_RESIDENT_NOT_HERE` | alta | validación de datos | A | posible: la API llama a la función | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 400/422 | app_residential_assignment_guard · disp.: shift_resident_assignments |
| `RESIDENTIAL_ASSIGNMENT_SHIFT_MISMATCH` | alta | validación de datos | A | posible: la API llama a la función | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 400/422 | app_residential_assignment_guard · disp.: shift_resident_assignments |
| `RESIDENTIAL_CLOSURE_REQUIRED` | alta | validación de datos | A | posible: la API llama a la función | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 400/422 | app_residential_location_guard · disp.: locations |
| `RESIDENTIAL_INVALID_NAME` | alta | validación de datos | B | posible: la API hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 400/422 | app_residential_room_guard, app_residential_unit_guard · disp.: rooms, units |
| `RESIDENTIAL_REASON_REQUIRED` | alta | validación de datos | A | posible: la API llama a la función | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 400/422 | app_residential_close_establishment, app_residential_settings_guard · disp.: establishment_settings |
| `RESIDENTIAL_SCHEDULE_OUTSIDE_WEEK` | alta | validación de datos | B | posible: la API hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 400/422 | app_schedule_entry_guard · disp.: schedule_week_shifts |
| `RESIDENTIAL_SCHEDULE_SHIFT_MISMATCH` | alta | validación de datos | B | posible: la API hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 400/422 | app_schedule_entry_guard · disp.: schedule_week_shifts |
| `SHIFT_SERVICE_LOCATION_MISMATCH` | alta | validación de datos | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 400/422 | app_shift_service_location_matches · disp.: shifts |
| `SMARTMATCH_CANCELLATION_REASON_REQUIRED` | alta | validación de datos | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 400/422 | app_smartmatch_opportunity_transition · disp.: smartmatch_opportunities |
| `AUTH_REQUIRED` | media | autenticación | A | posible: la API llama a la función | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 401 | app_caregiver_export_my_data |
| `ESTABLISHMENT_DOCUMENT_PLATFORM_CANNOT_ARCHIVE` | media | autorización | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 403 | app_establishment_document_update_guard · disp.: establishment_documents |
| `ESTABLISHMENT_DOCUMENT_REVIEW_IS_PLATFORM_ONLY` | media | autorización | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 403 | app_establishment_document_update_guard · disp.: establishment_documents |
| `FAMILY_LOCATION_PERMISSION_MANAGER_ONLY` | media | autorización | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 403 | app_family_location_permission_guard · disp.: family_relationships |
| `NETWORK_ONLY_ADMIN_ROLE` | media | autorización | A | posible: la API llama a la función | no | 403 | app_network_only_roles_guard · disp.: user_roles |
| `ORGANIZATION_PRODUCT_CHANGE_FORBIDDEN` | media | autorización | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 403 | app_organization_products_guard · disp.: organizations |
| `PHOTO_JOB_ONLY` | media | autorización | A | posible: la API llama a la función | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 403 | app_photo_job_guard |
| `SELF_DECLARATION_INDEPENDENT_ONLY` | media | autorización | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 403 | app_assignment_self_declaration_guard · disp.: assignments |
| `ATTENDANCE_IMMUTABLE` | media | inmutabilidad | B | posible: la API hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 409 | app_attendance_alert_guard, app_attendance_code_guard · disp.: attendance_alerts, attendance_codes, attendance_correction_r |
| `CARE_RECIPIENT_LOCATION_OWNER_IMMUTABLE` | media | inmutabilidad | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_care_recipient_location_reverify · disp.: care_recipient_locations |
| `CONTRACT_HISTORY_IMMUTABLE` | media | inmutabilidad | A | posible: la API llama a la función | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 409 | app_contract_download_guard, app_contract_no_truncate · disp.: contract_document_downloads |
| `CREDENTIAL_SELF_DECLARED_NOT_DELETABLE` | media | inmutabilidad | A | posible: la API llama a la función | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 409 | app_credential_write_guard · disp.: credentials |
| `DOWNLOAD_AUDIT_APPEND_ONLY` | media | inmutabilidad | A | posible: la API llama a la función | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 409 | app_credential_document_downloads_immutable · disp.: credential_document_downloads |
| `ESTABLISHMENT_DOCUMENT_REVIEW_IS_HISTORICAL` | media | inmutabilidad | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 409 | app_establishment_document_update_guard · disp.: establishment_documents |
| `FAMILY_RELATIONSHIP_SUBJECT_IMMUTABLE` | media | inmutabilidad | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 409 | app_family_relationship_immutable_subject · disp.: family_relationships |
| `FINANCE_SERVICE_NO_DELETE` | media | inmutabilidad | B | posible: la API hace la operación que dispara la guarda | no | 409 | app_finance_service_guard · disp.: finance_services |
| `INCIDENT_CLOSER_NOT_DELETABLE` | media | inmutabilidad | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_incident_closure_authorizers_guard · disp.: incident_closure_authorizers |
| `INCIDENT_CLOSER_REVOKE_ONLY` | media | inmutabilidad | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_incident_closure_authorizers_guard · disp.: incident_closure_authorizers |
| `INCIDENT_NOT_DELETABLE` | media | inmutabilidad | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_incident_guard · disp.: incidents |
| `LOCATION_CHANGE_REQUEST_IMMUTABLE` | media | inmutabilidad | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_location_change_request_transition · disp.: care_recipient_location_change_requests |
| `LOCATION_CONSENT_IMMUTABLE` | media | inmutabilidad | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_worker_location_consent_guard · disp.: worker_location_consents |
| `PHOTO_HISTORY_KEPT` | media | inmutabilidad | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_care_event_photo_guard · disp.: care_event_photos |
| `PHOTO_IDENTITY_IMMUTABLE` | media | inmutabilidad | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_care_event_photo_guard · disp.: care_event_photos |
| `RESIDENTIAL_ARCHIVE_NOT_DELETE` | media | inmutabilidad | B | posible: la API hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 409 | app_residential_room_guard, app_residential_unit_guard · disp.: rooms, units |
| `RESIDENTIAL_ASSIGNMENT_IMMUTABLE` | media | inmutabilidad | A | posible: la API llama a la función | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 409 | app_residential_assignment_guard, app_residential_coverage_alert_guard · disp.: shift_coverage_alerts, shift_resident_assignments |
| `RESIDENTIAL_PROFILE_IMMUTABLE_KEY` | media | inmutabilidad | B | posible: la API hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 409 | app_residential_room_profile_guard, app_residential_settings_guard · disp.: establishment_settings, room_profiles |
| `RESIDENTIAL_ROOM_LOCATION_IMMUTABLE` | media | inmutabilidad | B | posible: la API hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 409 | app_residential_room_guard · disp.: rooms |
| `RESIDENTIAL_SCHEDULE_IMMUTABLE` | media | inmutabilidad | B | posible: la API hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 409 | app_schedule_entry_guard, app_schedule_template_guard · disp.: schedule_templates, schedule_week_shifts, schedule_weeks |
| `RESIDENTIAL_TECHNICAL_PROTECTED` | media | inmutabilidad | B | posible: la API hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 404 (no revelar la unidad técnica) | app_residential_room_guard, app_residential_room_profile_guard · disp.: room_profiles, rooms, units |
| `RESIDENTIAL_TECHNICAL_ROOM_NO_RESIDENTS` | media | inmutabilidad | B | posible: la API hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 404 (no revelar la unidad técnica) | app_residential_recipient_room_guard · disp.: care_recipients |
| `RESIDENTIAL_UNIT_LOCATION_IMMUTABLE` | media | inmutabilidad | B | posible: la API hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 409 | app_residential_unit_guard · disp.: units |
| `SEGMENT_IMMUTABLE` | media | inmutabilidad | B | posible: la API hace la operación que dispara la guarda | no | 409 | app_billing_f22_guard · disp.: invoice_documents |
| `SHIFT_ARRIVAL_IMMUTABLE` | media | inmutabilidad | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_shift_arrival_guard · disp.: shift_arrivals |
| `SHIFT_FIELDS_LOCKED` | media | inmutabilidad | A | posible: la API llama a la función | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 409 | app_shift_core_guard, app_shift_update_guard · disp.: shifts |
| `SHIFT_FINANCE_TERMS_IMMUTABLE` | media | inmutabilidad | B | posible: la API hace la operación que dispara la guarda | no | 409 | app_shift_finance_terms_guard · disp.: shift_finance_terms |
| `SHIFT_FINANCE_TERMS_NO_DELETE` | media | inmutabilidad | B | posible: la API hace la operación que dispara la guarda | no | 409 | app_shift_finance_terms_guard · disp.: shift_finance_terms |
| `SHIFT_REPORT_APPROVED_IMMUTABLE` | media | inmutabilidad | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_shift_report_guard · disp.: shift_reports |
| `SHIFT_REPORT_IDENTITY_IMMUTABLE` | media | inmutabilidad | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_shift_report_guard · disp.: shift_reports |
| `SHIFT_REPORT_NOT_DELETABLE` | media | inmutabilidad | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_shift_report_guard · disp.: shift_reports |
| `SHIFT_REPORT_REVIEWER_NOT_DELETABLE` | media | inmutabilidad | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_shift_report_reviewers_guard · disp.: shift_report_reviewers |
| `SHIFT_REPORT_REVIEWER_REVOKE_ONLY` | media | inmutabilidad | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_shift_report_reviewers_guard · disp.: shift_report_reviewers |
| `SHIFT_SCHEDULE_LOCKED` | media | inmutabilidad | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_shift_update_guard · disp.: shifts |
| `SMARTMATCH_CANCELLATION_IMMUTABLE` | media | inmutabilidad | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_smartmatch_opportunity_transition · disp.: smartmatch_opportunities |
| `SMARTMATCH_EXPIRY_IMMUTABLE` | media | inmutabilidad | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_smartmatch_opportunity_transition · disp.: smartmatch_opportunities |
| `SMARTMATCH_SHIFT_LINK_IMMUTABLE` | media | inmutabilidad | B | posible: la API hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_smartmatch_opportunity_shift_link · disp.: smartmatch_opportunities |
| `SMARTMATCH_TERMS_LOCKED_AFTER_PUBLISH` | media | inmutabilidad | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_smartmatch_opportunity_transition · disp.: smartmatch_opportunities |
| `STORED_FILE_IDENTITY_IMMUTABLE` | media | inmutabilidad | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_stored_files_purpose_guard · disp.: stored_files |
| `TIMESHEET_IMMUTABLE` | media | inmutabilidad | B | posible: la API hace la operación que dispara la guarda | no | 409 | app_timesheet_approved_immutable · disp.: timesheets |
| `ATTENDANCE_SESSION_MISMATCH` | media | interno del sistema | B | posible: la API hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 500 (error de programación) | app_attendance_punch_guard · disp.: attendance_punches |
| `BACKGROUND_JOB_ONLY` | media | interno del sistema | A | posible: la API llama a la función | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 500 (error de programación) | app_assert_background_job, app_org_admin_gap_notify |
| `DOWNLOAD_CONTEXT_REQUIRED` | media | interno del sistema | A | posible: la API llama a la función | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 500 (error de programación) | app_issue_credential_document_download |
| `PHOTO_JOB_BATCH_TOO_LARGE` | media | interno del sistema | A | posible: la API llama a la función | no | 500 (error de programación) | app_photo_classify_keys, app_photo_confidential |
| `PHOTO_PURGE_DISABLED` | media | interno del sistema | A | posible: la API llama a la función | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 500 (error de programación) | app_photo_mark_expired |
| `PHOTO_STARTS_PENDING` | media | interno del sistema | A | posible: la API llama a la función | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 500 (error de programación) | app_care_event_photo_guard · disp.: care_event_photos |
| `UNEXPECTED_TABLE` | media | interno del sistema | A | posible: la API llama a la función | no | 500 (error de programación) | app_caregiver_profile_child_limit · disp.: caregiver_availability_slots, worker_experience_entries |
| `MODALITY_AUTHORIZATION_OPS_ONLY` | baja | autorización | D | no alcanzable desde la API (función sin llamadas) | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 403 | app_ops_authorize_modality_activation, app_ops_revoke_modality_activation |
| `ORGANIZATION_TYPE_CHANGE_NOT_ALLOWED` | baja | autorización | D | no alcanzable desde la API (función sin llamadas) | no | 403 | app_ops_change_organization_type |
| `MODALITY_AUTHORIZATION_ALREADY_OPEN` | baja | conflicto de estado | D | no alcanzable desde la API (función sin llamadas) | parcial: SQLSTATE 23505; solo algunas rutas traducen ese SQLSTATE | 409 | app_ops_authorize_modality_activation |
| `SMARTMATCH_OPPORTUNITY_NOT_OPEN` | baja | conflicto de estado | D | no alcanzable desde la API (función sin llamadas) | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_smartmatch_assert_opportunity_open |
| `HISTORY_APPEND_ONLY` | baja | inmutabilidad | B | improbable: la API no hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_append_only_141, app_care_event_photo_events_append_only · disp.: care_event_photo_events, care_recipient_location_events, fam |
| `MODALITY_AUDIT_APPEND_ONLY` | baja | inmutabilidad | C | improbable: la API no hace la operación que dispara la guarda | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 409 | app_platform_modality_events_immutable · disp.: platform_modality_events |
| `MODALITY_AUTHORIZATION_APPEND_ONLY` | baja | inmutabilidad | C | improbable: la API no hace la operación que dispara la guarda | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 409 | app_platform_modality_authorization_guard · disp.: platform_modality_activation_authorizations |
| `OPERATIONAL_ACTIVATION_IMMUTABLE` | baja | inmutabilidad | C | improbable: la API no hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_operational_pending_activation_guard · disp.: operational_pending_activation |
| `ORGANIZATION_FEATURE_EVENTS_APPEND_ONLY` | baja | inmutabilidad | B | improbable: la API no hace la operación que dispara la guarda | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 409 | app_feature_events_append_only · disp.: organization_feature_events |
| `ORGANIZATION_PRODUCT_EVENTS_APPEND_ONLY` | baja | inmutabilidad | C | improbable: la API no hace la operación que dispara la guarda | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 409 | app_product_events_append_only · disp.: organization_product_events |
| `PAY_PERIOD_LINK_IMMUTABLE` | baja | inmutabilidad | B | improbable: la API no hace la operación que dispara la guarda | no | 409 | app_pay_period_link_immutable · disp.: pay_period_timesheets |
| `PHOTO_CONSENT_APPEND_ONLY` | baja | inmutabilidad | C | improbable: la API no hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_photo_consent_guard · disp.: consent_records |
| `PHOTO_CONSENT_ONLY_REVOCABLE` | baja | inmutabilidad | C | improbable: la API no hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_photo_consent_guard · disp.: consent_records |
| `RESIDENTIAL_HISTORY_APPEND_ONLY` | baja | inmutabilidad | B | improbable: la API no hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 409 | app_residential_append_only · disp.: attendance_code_attempts, attendance_code_events, attendance |
| `SHIFT_CLOSURE_IMMUTABLE` | baja | inmutabilidad | C | improbable: la API no hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_shift_attention_closures_guard · disp.: shift_attention_closures |
| `SHIFT_JOURNEY_EVENT_IMMUTABLE` | baja | inmutabilidad | B | improbable: la API no hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_shift_journey_immutable · disp.: shift_journey_events |
| `SHIFT_REPORT_HISTORY_APPEND_ONLY` | baja | inmutabilidad | B | improbable: la API no hace la operación que dispara la guarda | parcial: SQLSTATE 23514; solo algunas rutas traducen ese SQLSTATE | 409 | app_shift_report_events_append_only · disp.: shift_report_events |
| `SMARTMATCH_EVENTS_APPEND_ONLY` | baja | inmutabilidad | C | improbable: la API no hace la operación que dispara la guarda | parcial: SQLSTATE 42501; solo algunas rutas traducen ese SQLSTATE | 409 | app_smartmatch_events_immutable · disp.: smartmatch_application_events, smartmatch_opportunity_events |
| `INVALID_PROVISIONING_SOURCE` | baja | interno del sistema | D | no alcanzable desde la API (función sin llamadas) | no | 500 (error de programación) | app_provision_default_care_event_types |
| `MODALITY_AUTHORIZATION_WINDOW_INVALID` | baja | validación de datos | D | no alcanzable desde la API (función sin llamadas) | no | 400/422 | app_ops_authorize_modality_activation |
| `ORGANIZATION_TYPE_CHANGE_REASON_REQUIRED` | baja | validación de datos | D | no alcanzable desde la API (función sin llamadas) | no | 400/422 | app_ops_change_organization_type |
| `RESIDENTIAL_SUBSTITUTION_RETROACTIVE` | baja | validación de datos | C | improbable: la API no hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 400/422 | app_residential_substitution_guard · disp.: shift_substitutions |
| `RESIDENTIAL_SUBSTITUTION_SHIFT_MISMATCH` | baja | validación de datos | C | improbable: la API no hace la operación que dispara la guarda | sí: residentialErrors.ts (P0001 → 409/403/404) en las rutas de hogares | 400/422 | app_residential_substitution_guard · disp.: shift_substitutions |

## Siguiente paso (Auditoría Maestra)

Para cada código de prioridad alta: una prueba HTTP que intente alcanzarlo con datos válidos de usuario. Si responde 500, traducirlo al HTTP sugerido en la ruta (no con un traductor global que pueda esconder errores reales). Los de prioridad media: confirmar que la API valida antes; si la base es la única barrera, documentarlo. Los de baja: sin acción.
