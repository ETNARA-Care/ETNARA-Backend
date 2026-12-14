# Paso 3A · Backend #345 (segundo factor inactivo) y migración 199: informe consolidado para GPT (14-dic-2026)

## 1. Autorización y condiciones previas

- **D-11 de Rafa** (14-dic, 16:35, 16:53 y 16:54 AST): solo #345, commit `66d1df7`, paso 3A con el segundo factor
  inactivo y sin cambios de variables.

**Excepción de respaldo:**

- Rafa autorizó primero la opción (a), un respaldo nuevo con coste.
- Railway lo rechazó a las 20:53 UTC: «Plan limit of 10 backups per volume exceeded». Ya hay 12 respaldos manuales.
- Rafa **no** autorizó borrar ninguno y aprobó **excepcionalmente la opción (b)**: sin respaldo nuevo.
- **D-10 sigue abierto:** falta una política de retención de respaldos antes de las próximas migraciones de mayor riesgo.

| Condición (reconfirmada a las 20:55 UTC) | Resultado |
|---|---|
| PITR | **Activo** (`describe-database`, 20:55:02 UTC) |
| Respaldo del 13-dic | «Antes de 211 (#347) limpieza Web Push», 17:16 UTC del 13-dic, 1.093 MB, **disponible** y conservado hasta borrarlo |
| Integridad del commit | La rama y el PR apuntan a `66d1df7b77486d1e12093af2544e88c79d21be0a`; `mergeable_state = clean` |
| Compatibilidad | `main` en `6def808` (en producción), sin atraso; alcance idéntico a `419469f` (PASO-3 §1) |
| CI oficial | `validate-backend`, `tenant-isolation` y `migration-prefix-gate` en verde sobre `66d1df7` |
| Aprobación | `rafaelvegafigueroa-eng`, APPROVED sobre `66d1df7`; sin bypass |
| Variables | Sin cambios: `MFA_ENFORCEMENT` no existe (vale `off`); `MFA_ENCRYPTION_KEY` no existe |

## 2. Merge y despliegue

- **Merge:** `b429367` (fijado a `66d1df7`), a las 20:55:12 UTC. Solo #345.
- **Railway:** despliegue `9d584609`, en marcha a las 20:56:04 UTC. El anterior, `b93a12a0`, está retirado y sigue
  disponible para volver atrás.

## 3. Migración 199, arranque y rol restringido (extractos sin secretos)

```
Advisory lock adquirido.
  OK: 199_mfa_totp_privileged.sql
Advisory lock liberado.
Bootstrap completo.
DB_RUNTIME_ROLE {"role":"app_runtime","superuser":false,"bypassrls":false,"rlsEnabledTables":189,"publicTables":196,...}
DB_RUNTIME_READINESS {"appRuntimeSafe":true,"checkedTablePrivileges":347,"missingTablePrivileges":[],"missingFunctions":[],"ready":true}
ETNARA Care backend listening on port 3000 (production)
PHOTO_STORAGE_SELF_CHECK PASS
```

- **Tablas:** pasan de 193 a **196**, y las que tienen RLS de 186 a **189**. Son `user_mfa`, `mfa_recovery_codes` y
  `mfa_challenges`, con RLS forzada.
- **Privilegios comprobados:** pasan de 337 a **347**, y no falta ninguno.
- No hubo errores de `env`: con `MFA_ENFORCEMENT=off` y sin clave, la app arranca, como se esperaba.

## 4. Estabilidad (observación del 14-dic, 20:56–21:26 UTC)

- **0 peticiones HTTP**, 0 errores 5xx, 0 `401` y 0 `429` en bucle. Ningún registro de error ni aviso después del
  arranque.
- **Limitación:** no hubo tráfico; ETNARA Care no tiene usuarios reales y la prueba de DUET no había empezado dentro de la
  ventana. Se confirma un arranque y un funcionamiento estables, no el comportamiento con peticiones.

## 5. Escrituras automáticas: recálculo de hashes de contraseña (A-005)

- **Mecanismo** (`auth.service.ts`, `rehashIfNeeded`):
  - después de una contraseña correcta, si el hash guardado se hizo con parámetros scrypt distintos de los actuales
    (`N=16384, r=8, p=1`), se ejecuta `UPDATE users SET password_hash, updated_at` sobre esa cuenta;
  - es de mejor esfuerzo: un fallo nunca bloquea la entrada y deja el registro «Password rehash failed», sin datos.
- **Alcance esperado: ninguno.** Los parámetros no han cambiado desde que existe el código (commit `6b72fb8`,
  17-ago-2026). Todos los hashes creados por la aplicación ya usan los actuales, así que `needsRehash` devuelve `false`
  y no se escribe nada.
- La excepción teórica sería un hash creado fuera de la aplicación con otros parámetros; no consta ninguno.
- **Cómo se observaría:** un recálculo correcto no deja registro; solo los fallos lo dejan. Medirlo exactamente exigiría
  una consulta de solo lectura (`updated_at` frente a la hora del inicio de sesión), que no está autorizada. **Ningún
  «Password rehash failed» en la ventana.**
- **Otras escrituras de 3A:**
  - la rotación habitual de la contraseña de `app_runtime` en `bootstrap:staging`;
  - el registro de la migración en `schema_migrations`;
  - las tres tablas nuevas, vacías.
- **Escrituras de la prueba de DUET:** pendientes. Esperadas: filas en `sessions` y, si hubiera, el recálculo descrito.
  No se escribe en las tablas del segundo factor sin `MFA_ENCRYPTION_KEY`.

## 6. Validación independiente (DUET)

- **Estado:** pendiente; se pidió a Rafa a las 20:56 UTC.
- **Guion** (`PASO-3-PAQUETE.md` §9):
  - entrada **sin código** en los tres roles;
  - cierre de sesión y nueva entrada;
  - que el portal no muestre nada de segundo factor;
  - horas UTC y escrituras.
- Sus resultados se añadirán aquí antes de cerrar el paso, como en el paso 2.

## 7. Incidencias

Una, ya resuelta: el respaldo previo fue rechazado por el límite del plan (§1). Se aplicó la excepción (b) autorizada y
D-10 queda abierto.

## 8. Riesgos residuales

| Riesgo | Situación |
|---|---|
| D-10: límite de 10 respaldos por volumen, con 12 manuales | Abierto; hay que decidir la retención antes de las migraciones de mayor riesgo (pasos 4 y 5, y la activación 3B/3C) |
| B-004 sigue sin cerrar | Esperado: se cierra con 3C (`on`) |
| Sin pantalla de inscripción voluntaria | Propuesta 3B, no implementada |
| R-07 | Propuesta 3B: corregir antes de definir la clave |
| B-003 y REC-PASO2-1 | Abiertos (paso 2) |

## 9. Reversión (no hizo falta)

- Botón **Revert** del merge, o Rollback en Railway a `b93a12a0` y después el Revert.
- La 199 puede quedarse: son tablas vacías que el código anterior ignora.
- Quitarla requiere el SQL comentado al final de la migración, copiado tal cual. No está autorizado: borrar tablas está
  excluido.

## 10. Estado

Paso 3A desplegado con el segundo factor inactivo y estable. **Se detiene aquí** a la espera de la prueba de DUET y del
dictamen de GPT. 3B y 3C siguen sin autorizar.
