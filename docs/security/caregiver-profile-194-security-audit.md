# Auditoría de seguridad · PR 4 (migración 194 + interfaz del Perfil Profesional)

Fecha: 7-dic-2026. Alcance: backend `claude/194-perfil-profesional-interfaz` (migración 194, rutas `/me/professional-profile/*`, purga) y frontend `claude/pr4-registro-perfil-profesional` (registro público `/cuidadores/*`, portal `/profesional/*`, tarjeta en «Mi perfil»). Todo APAGADO; sin infraestructura ni costos nuevos.

## Resultado

Sin hallazgos bloqueantes para el merge con todo apagado. Los bloqueantes de ACTIVACIÓN de los PR 1–3b siguen vigentes (§5).

## 1. Interruptores y activación

| Control | Evidencia |
|---|---|
| CAREGIVER_PROFILE_EXISTING nace apagado; la comprobación final de la 194 falla si CUALQUIER interruptor está encendido | migración 194, bloque final; verifier D1, H1 |
| Interruptores independientes (P1): registro público y alta desde cuenta existente no se habilitan entre sí | verifier I1–I3 |
| Con el interruptor apagado, las rutas nuevas responden 404 NOT_AVAILABLE; la tarjeta de «Mi perfil» no se muestra | verifier E1; prueba estática «card is hidden…» |
| Purga de solicitudes: `CAREGIVER_SIGNUP_PURGE_JOB=off` por defecto; no corre nada sin autorización | `src/config/env.ts`; `signupPurgeJob.ts` |
| Turnstile: sin `VITE_TURNSTILE_SITE_KEY` no se carga ningún script externo y el registro no se puede enviar; el servidor también lo exige | `ProfessionalUi.tsx`; prueba estática |

## 2. Identidad, organizaciones y membresías

- El alta desde una cuenta existente usa la identidad de la sesión (`app.current_user_id`), nunca un id del cuerpo. Exige una fila `workers` con usuario activo y sin cierre de cuenta pendiente.
- No crea organizaciones, membresías, roles, usuarios ni trabajadores (verifier E4 cuenta las filas antes y después).
- Unicidad: un perfil por persona; la concurrencia devuelve PROFILE_EXISTS (E5).
- Redirección: solo las cuentas autenticadas, sin organizaciones y que no son administradoras de plataforma van a `/profesional`. La selección de organización y el ruteo por rol no cambian.

## 3. Base de datos

- 3 funciones nuevas SECURITY DEFINER con `search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC` y `EXECUTE` solo para app_runtime; manifiesto de privilegios regenerado (+3).
- Columnas nuevas con CHECK (listas cerradas sin duplicados, teléfono 7–15 dígitos); `GRANT UPDATE` por columna, nunca de tabla.
- Comprobación final: ninguna función salvo la exportación lee las columnas nuevas de preferencias → la elegibilidad, SmartMatch, agencias, hogares e independientes no pueden depender de ellas (P3). Elegibilidad idéntica antes y después con preferencias cargadas (verifier P4).
- Rollback probado con datos y con guarda de confirmación (`verifyMigrationRollback 194`: 4/4).

## 4. Datos personales

- Teléfono de contacto (P4): opcional, no único, separado de `users.phone` (que sirve para entrar); solo lo ve la persona; no aparece en respuestas a organizaciones (verifier T1–T3).
- Preferencias: privadas por defecto (`open_to_opportunities` y `emergency_shifts` en false); ninguna organización las lee.
- Exportación (P5): solo con sesión; datos de la propia persona. Excluye claves de almacenamiento, sumas de archivos, nombres de quien revisó, notas internas de organizaciones y datos de terceros (verifier X1–X2, búsqueda de fugas). Descarga `attachment`, `nosniff`, `Cache-Control: no-store`; se registra `CAREGIVER_DATA_EXPORTED` en audit_log; límite propio de 5 por hora y persona (429), sin consumir el cupo de inicio de sesión de la IP (X4).
- Ningún dato personal en URLs; el token de verificación del correo viaja en la URL de un solo uso (ya existente desde el PR 1) y nunca se registra.
- Frontend: sin perfiles públicos, sin compartir, sin scripts de terceros salvo Cloudflare Turnstile (solo si hay clave). El archivo exportado se crea con un blob local y se libera.

## 5. Bloqueantes de activación (no de merge)

1. Textos legales (términos, privacidad, consentimiento de novedades) aprobados, publicados y enlazados.
2. Turnstile: clave pública (variable de GitHub `TURNSTILE_SITE_KEY`) y secreta (Railway), con autorización.
3. Purga de solicitudes (`CAREGIVER_SIGNUP_PURGE_JOB=on`), con autorización.
4. Antivirus (sin contratar) para la cartera; pendientes de docs/security/caregiver-wallet-sharing-privacy-and-links.md §4.
5. Respaldo cifrado previo al despliegue de la 194, como en las migraciones anteriores.

## 6. Observaciones no bloqueantes

- El límite de exportaciones vive en memoria del proceso: con más de una réplica sería por réplica. Hoy hay una sola réplica.
- Kit de interfaz (anterior a este PR): las pistas de los campos usan `text-[var(--text-caption)]`, que Tailwind interpreta como color y no como tamaño; se ven en tamaño normal en toda la app. No se cambia aquí para no tocar otras pantallas.
