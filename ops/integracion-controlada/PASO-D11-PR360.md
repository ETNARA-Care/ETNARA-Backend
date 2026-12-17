# D-11 · Merge y despliegue controlado del PR #360 (O-3B3-1..3) · PREPARADO, NO EJECUTADO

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
