# D-11 · Merge y despliegue controlado del PR #360 (O-3B3-1..3) · EJECUTADO el 17-dic-2026

Preparado el 17-dic-2026 a las 05:45 AST, tras el dictamen conforme de GPT sobre el commit `031f6ed`. **No se ejecuta
sin la autorización expresa del propietario.** MFA sigue apagado.

## Qué se despliega

- Solo código: registro de códigos de motivo en los rechazos del restablecimiento de contraseña, nivel `info` en
  «skipped» y ninguna dirección en el registro del arranque.
- **Sin migraciones, sin variables nuevas, sin cambios de RLS ni de permisos.** La respuesta al usuario no cambia.
- Archivos tocados:
  - `src/modules/auth/auth.routes.ts`
  - `src/modules/auth/auth.service.ts`
  - `scripts/decouplePlatformAdmin.ts`
  - `scripts/verifyPasswordRecovery.ts`
  - `src/config/runtimePrivileges.generated.json`

## Comprobaciones hechas (17-dic, 09:45 UTC, solo lectura)

| Comprobación | Resultado |
|---|---|
| `main` | `768ba19`, igual a lo desplegado (`058a66ea`, SUCCESS). El PR #360 parte de `768ba19`, así que no arrastra nada más |
| PR #360 | Abierto, borrador, cabeza `031f6ed`, sin conflictos («blocked» solo por la aprobación) |
| CI oficial del `031f6ed` | validate-backend, tenant-isolation y migration-prefix-gate en verde; `verifyPasswordRecovery` 18/18 |
| Respaldos | 7 de 10 (3 huecos libres; se cumple el objetivo de dos), el último es `3962244c` (15-dic). Sin programación automática |
| PITR | Activo. PostgreSQL 18; 2 conexiones de 500; disco al 23 % |
| Cambios pendientes en Railway | Solo `056b9dd2`, del servicio `etnara-tmp-pgdump-respaldo` (línea ETNARA Network/N1). **No se toca** (opción A, igual que en el D-11 de #350) |
| Despliegue | Railway despliega automáticamente cada push a `main` (`checkSuites: false`). El paso previo `bootstrap:staging` es idempotente y no encuentra migraciones pendientes |

## Compatibilidad con ETNARA Network

- **Ningún archivo de código en común** con #339, #352–#355, #359 ni #361. Solo comparten el manifiesto de
  privilegios, un archivo generado.
- **Merge de prueba** de #360 con la rama de integración `integracion/network-backend` (`a961eb7`, PR #359): **sin
  conflictos**. El manifiesto regenerado sobre el resultado es **idéntico** al combinado y TypeScript compila.
- **Migraciones:** #360 no usa ninguna. Network tiene reservadas 212–216 y 218+, y Passkeys la 217.
- **El orden no importa.** Si Network entra antes, a #360 le basta con reconstruirse sobre `main` y volver a pasar la
  CI, sin cambios manuales previstos (y al revés).

## Condiciones previas al merge (se repiten justo antes; cualquier diferencia → detenerse)

1. `main` sigue en `768ba19`. Si avanzó, #360 se actualiza sobre `main`, se espera a la CI en verde y se pide otra vez
   la aprobación.
2. La cabeza de #360 sigue en `031f6ed` y la CI está en verde.
3. No hay ningún despliegue en curso y el activo es `058a66ea` en SUCCESS.
4. En los cambios pendientes solo está `056b9dd2`, sin cambios.
5. Los 7 respaldos existen y PITR está activo.
6. Se pasa el PR a «listo para revisión» y **el propietario lo aprueba en GitHub sobre `031f6ed`**. Sin saltarse la
   protección de `main`.
7. Merge fijado a esa cabeza (`sha=031f6ed`).

## Respaldo

**No hace falta un respaldo nuevo** (protocolo proporcional al riesgo, #323): no cambia el esquema ni los datos, el
último respaldo es `3962244c` y PITR está activo. Si el propietario prefiere uno, cuesta unos 0,02–0,17 USD al mes y
deja 8 de 10 respaldos.

## Despliegue y vigilancia (30 min)

- Despliegue automático tras el merge: comprobar que pasa a SUCCESS, que `/health` responde 200 y que el registro del
  arranque dice «conectada a su cuenta dedicada», sin dirección.
- Durante 30 minutos:
  - ninguna respuesta 5xx;
  - `/auth/login` y `/auth/password-reset/*` responden como antes;
  - los rechazos del `confirm` solo escriben «Password reset confirm rejected {reason}»;
  - ninguna dirección, token, enlace ni identificador en los registros.
- Si Railway aplicara `056b9dd2`, se documenta y no se revierte (opción A).
- **No forma parte de este D-11** la prueba positiva completa de recuperación (E1b, E1c(a), E1d, E1e y Resend), que
  cerraría REC-PASO2-1. Requiere la autorización aparte del propietario. REC-PASO2-1 sigue abierto.

## Reversión

1. **Inmediata, solo código:** volver en Railway al despliegue anterior `058a66ea` (commit `768ba19`). No hay que
   deshacer nada en la base.
2. **Definitiva:** un PR que revierta el merge, con la aprobación del propietario.

Ninguno de los dos borra recursos ni datos.

---

## Ejecución (17-dic-2026, autorizada por el propietario a las 06:03 AST)

| Paso | Evidencia |
|---|---|
| Condiciones previas, repetidas a las 10:03 UTC | `main` = `768ba19`; cabeza `031f6ed`; CI en verde; activo `058a66ea` en SUCCESS; solo `056b9dd2` pendiente; 7 respaldos; PITR activo; base en buen estado. Todo coincide |
| Aprobación | El propietario aprobó en GitHub sobre `031f6ed` a las 11:04:33 UTC, sin saltarse la protección |
| Merge | A las 11:05:31 UTC, fijado a `sha=031f6ed` → commit de merge **`f997034`** |
| Despliegue | **`1f12671e`** creado a las 11:05:32 UTC → **SUCCESS**. El de antes, `058a66ea`, queda retirado y se puede restaurar |
| Arranque | `bootstrap:staging` sin migraciones nuevas, todas «SKIP». La línea del arranque dice «ETNARA Plataforma conectada a su cuenta dedicada», **sin dirección** (O-3B3-3 ✅) |
| Preparación de la base | `DB_RUNTIME_READINESS ready:true`, sin permisos ni funciones que falten; `app_runtime` sin superusuario ni bypass de RLS |
| Contenedor | Escucha desde las 11:06:24 UTC y pasa la comprobación de salud de Railway. El SIGTERM de las 11:06:31 es el **contenedor anterior** al apagarse |
| Cambio pendiente de Network `056b9dd2` | **Intacto** antes y después |
| Respaldo nuevo | No se creó (decisión del propietario) |

### Vigilancia (11:06–11:36 UTC)

- El despliegue siguió en SUCCESS y la memoria se mantuvo estable (177–188 MB).
- **Cero peticiones HTTP y cero líneas de registro de la aplicación en los 30 minutos (sin tráfico).** Por instrucción
  del propietario, **no cuenta como validación funcional**: solo se sabe que arrancó bien y que no hubo errores al
  arrancar.
- **La validación funcional queda pendiente**: el guion de abajo, que ejecuta DUET con cuentas demo.
- REC-PASO2-1 sigue abierto.

## Guion de validación funcional para DUET (cuentas demo, sin cambiar ninguna contraseña)

Requisitos:

- Una cuenta demo con buzón accesible (Gmail) y la aplicación en `https://app.etnaracare.com`.
- MFA apagado.
- **Ninguna contraseña cambia en este guion.**
- Al terminar cada paso, anotar la hora (AST). Claude contrasta los registros de Railway en solo lectura.

| # | Acción | Pantalla esperada | Registro esperado (Claude lo verifica) |
|---|---|---|---|
| V1 | «¿Olvidaste tu contraseña?» con una dirección que no exista, del tipo `prueba-v1@ejemplo.invalid` | El mensaje genérico de siempre | `info` «Password reset skipped» `ACCOUNT_NOT_FOUND`; sin envío |
| V2 | Pedir la recuperación para la cuenta demo **dos veces seguidas** (correos A y B) | Llegan dos correos | Dos «token created» y «accepted by provider» |
| V3 | Abrir el enlace del correo **A** (el primero), escribir una contraseña válida y enviar | Error genérico; **no cambia la contraseña** | «Password reset confirm rejected» `TOKEN_SUPERSEDED` |
| V4 | Abrir el enlace del correo **B** cambiando **un carácter** del final del token y enviar | Error genérico | `TOKEN_UNKNOWN` |
| V5 | Abrir el enlace **B** sin cambios y enviar una contraseña **demasiado corta** (menos de 12 caracteres) | Aviso de formato o error genérico; no cambia nada | `PASSWORD_FORMAT` |
| V6 | Comprobar que la contraseña anterior de la cuenta demo **sigue entrando** | Entra | Sin «Password reset completed» |
| V7 (opcional, a decidir por el propietario) | Esperar más de 30 minutos y enviar el enlace **B** con una contraseña válida | Error genérico | `TOKEN_EXPIRED`. **Riesgo:** si la caducidad fallara, la contraseña cambiaría (también es lo que mide esta prueba) |

Comprobaciones de Claude sobre todo el periodo:

- ninguna respuesta 5xx;
- ninguna línea con dirección, token, enlace, contraseña ni identificador (UUID);
- los rechazos solo con su código.

**Fuera de este guion** (prueba completa de REC-PASO2-1, con autorización aparte): `TOKEN_ALREADY_USED`, que
exige completar un restablecimiento, y `ACCOUNT_INACTIVE`, que exige desactivar una cuenta.
