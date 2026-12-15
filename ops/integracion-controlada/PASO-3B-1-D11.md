# Paso 3B-1 · Paquete D-11 (fusión y despliegue controlado del PR #350)

**Estado:** preparado. **No autorizado todavía.** Sin merge, despliegue, variables, migraciones ni activación de MFA.

## 1. Dictamen y determinaciones

**GPT, 15-dic, 18:26 AST** (sobre INFORME-PASO-3B-1-CONSOLIDADO.pdf): **FAVORABLE A LA FUSIÓN CONTROLADA, CON
CONDICIONES.** PR #350, commit `848e41e094065d3b71115bd5942d20f971252de6`.

| # | Pregunta de DUET | Determinación | Plazo |
|---|---|---|---|
| 1 | Corrección de concurrencia | Se pospone | **Obligatoria antes de 3B-6** |
| 2 | C-1 | Se corrige en 3B-2; MFA sigue desactivado | 3B-2 |
| 3 | Alcance de R-07 | Validado **solo** para MFA, recuperación de contraseña e invitaciones. Contratos y correos de cuidadores: corrección **obligatoria antes de la apertura comercial** (R07-RESTO) | Antes de la apertura comercial |
| 4 | Derivación del código de correo | **HKDF** y hash con clave, en una corrección específica | **Antes de activar MFA (3B-5)** |

- **Observaciones de DUET registradas** (detalle en INFORME-PASO-3B-1-CONSOLIDADO.pdf): incluye el **fallo temporal de
  `edgeSecurityHttp`**, que **no se clasifica como regresión confirmada**. CI oficial del commit evaluado: verde.
- **Antes de 3B-6 hay que resolver además:**
  - el manejo del QR (un secreto nuevo en cada inicio);
  - las caducidades vistas desde la pantalla;
  - los bloqueos por reintentos;
  - los envíos no confirmados (`emailDelivery: "unconfirmed"`);
  - los tiempos de espera del frontend.
- **B-004** sigue abierto hasta 3C; **REC-PASO2-1**, hasta validar el proceso completo de recuperación.

## 2. Comprobaciones en solo lectura (15-dic, 22:26 UTC)

| Comprobación | Resultado | ¿Cumple? |
|---|---|---|
| PR #350 | Abierto, borrador, cabeza `848e41e094065d3b71115bd5942d20f971252de6` (= commit evaluado). Fusionable; bloqueado solo por la aprobación pendiente | ✅ |
| `main` | `b4293676702ccf4ca900b4beee9e699c68754660` (#345), **0 commits nuevos** desde la base del PR: no hace falta actualizar la rama ni volver a pasar CI | ✅ |
| CI oficial de `848e41e` | validate-backend ✅ (154/154 pasos, 01:27 UTC), tenant-isolation ✅, migration-prefix-gate ✅ | ✅ |
| Respaldo `3962244c-6028-4d41-b27f-139b787ad932` | Listado, 1108 MB (155 MB solo en él), se conserva hasta que se borre. 7 de 10 | ✅ |
| PITR | Activo. Base sin cambios pendientes; 0 transacciones abiertas | ✅ |
| `MFA_ENCRYPTION_KEY` | **No definida** (Railway lista solo nombres; no se leyeron valores) | ✅ |
| `MFA_ENFORCEMENT` | No definida → el código usa `off` por defecto | ✅ |
| `MFA_PILOT_USER_IDS` | No definida → vacía → nadie puede inscribirse | ✅ |
| Despliegue actual | `9d584609` SUCCESS sobre `b429367`; se puede volver a él | ✅ |
| Inscripciones activas | Consulta de §4 ejecutada por Rafa el 15-dic (≈ 18:30 AST): **`0 \| 0 \| 0 \| 0`** (filas, activos, pendientes, códigos de recuperación). GPT la acepta | ✅ |
| **Cambio pendiente en el entorno** | **Parche `056b9dd2`:** añade `BACKUP_GPG_PASSPHRASE` (dos veces) **solo** a `etnara-tmp-pgdump-respaldo` (INV-PGDUMP-1). No toca el backend | ⚠️ Ver §3 |

## 3. Cambio pendiente del entorno `056b9dd2` (INV-PGDUMP-1): investigación de solo lectura (15-dic)

**De quién es.** Pertenece a otra línea de trabajo activa: la sesión de **ETNARA Network / N1** («Autorregistro
gratuito de cuidadores»).

- **Creación del servicio:** esa sesión creó `etnara-tmp-pgdump-respaldo` (`d54232b1`) el **14-dic**, con las
  variables por referencia, los dos scripts auditados y la orden de arranque. Su finalidad es el **respaldo lógico
  cifrado previo al merge de N1** (PR #339, migración 198).
- **Petición a Rafa:** la misma sesión pidió a Rafa sellar `BACKUP_GPG_PASSPHRASE` en ese servicio.
- **El parche:** son esas dos altas de la variable sellada; aparece dos veces, con valor oculto.
- **Estado de N1:** según esa sesión, **sin fusionar ni desplegar**, así que el respaldo sigue pendiente. Los
  servicios temporales anteriores (`800fd57f`, `27deb519`, `e37ecffc`, `fb0555eb`, `3e7ed7c9`) siguieron el mismo
  patrón y se borraron después de usarse.

**¿Puede ejecutarse algo si se aplica?** **No.**

- El servicio **no tiene fuente** (ni imagen ni repositorio), y figura con «Latest deployment: none» y reinicio NEVER.
- Aplicar el parche solo guarda la variable. Ya se hizo así varias veces en esa línea: la imagen `postgres:18` se
  conecta después, en un paso aparte y autorizado.
- Por tanto, aunque el despliegue automático del PR #350 aplicara los cambios pendientes, **no se haría ningún volcado
  ni habría coste**. Ese comportamiento de Railway no está documentado.

**¿Descartarlo afecta a otras sesiones?** **Sí.**

- Se borraría la frase sellada que Rafa introdujo para N1, y tendría que volver a introducirla antes del respaldo
  de N1.
- Además, el parche pertenece a esa línea, no a la integración controlada.

**Recomendación: no descartarlo (opción A).**

- Se deja intacto y se comprueba antes y después del despliegue de #350 que:
  - el parche `056b9dd2` sigue igual;
  - `pgdump` no tiene fuente ni despliegue.
- Si el despliegue lo aplicara, solo quedaría guardada la variable, sin ejecutar nada. Se registraría y se avisaría
  a la línea de N1.

## 4. Consulta de solo lectura para Rafa (pestaña Data de Railway, una sola)

```sql
SELECT count(*) AS filas, count(*) FILTER (WHERE enabled_at IS NOT NULL) AS activos, count(*) FILTER (WHERE pending_secret_sealed IS NOT NULL) AS pendientes, (SELECT count(*) FROM mfa_recovery_codes) AS codigos_recuperacion FROM user_mfa;
```

- **Esperado:** `0 | 0 | 0 | 0`. Devuelve solo números.
- **Revisada:** sin INSERT, UPDATE, DELETE, DROP, ALTER, CREATE, GRANT, TRUNCATE, COPY ni SET.
- **Si algo no es 0:** me detengo antes del merge.

## 5. Procedimiento D-11 (cuando se autorice)

1. **Verificación previa** (solo lectura), repitiendo §2:
   - la cabeza del PR sigue en `848e41e`;
   - `main` sigue en `b429367`;
   - CI verde;
   - el respaldo existe y PITR está activo;
   - siguen sin definirse las 3 variables;
   - el parche `pgdump` está igual;
   - la consulta de §4 da 0.

   Si algo cambió, me detengo.
2. **Pasar el PR de borrador a listo para revisión.** Rafa aprueba en GitHub **ese commit exacto**.
3. **Merge fijado al sha:** `PUT /pulls/350/merge` con `sha=848e41e…`. Sin saltarse la protección de `main`.
4. **Railway despliega automáticamente** el commit de merge. `bootstrap:staging` no tiene migraciones nuevas que
   aplicar.
5. **Comprobaciones posteriores** (30 minutos):
   - el despliegue está en SUCCESS y **su commit es el del merge**;
   - los registros de arranque muestran `DB_RUNTIME_ROLE` y `DB_RUNTIME_READINESS` correctos, sin migraciones nuevas;
   - `/health` responde 200;
   - en los registros no aparece `MFA_NOT_CONFIGURED` en el arranque, ni `Resend API error`, `Email delivery failed`,
     `MFA email not delivered` o `IDEMPOTENCY_MISMATCH`;
   - tasa de errores 5xx igual que antes del despliegue;
   - Rafa inicia sesión normalmente en app.etnaracare.com, con MFA inactivo;
   - **recuperación de contraseña:** Rafa la pide para su propia cuenta y comprueba que llega el correo (no hace falta
     completarla). En los registros no debe aparecer error de envío;
   - **invitaciones:** no se crea ninguna invitación real. Se vigila en los registros que no haya errores de envío
     durante la ventana; la regresión ya está cubierta por las pruebas de CI;
   - **servicio `pgdump`:** sigue sin desplegar y con el parche pendiente igual (§3).
6. **Registro:** commit de merge, id del despliegue, hora UTC y resultados.

## 6. Reversión

- **Cuándo:**
  - el despliegue falla;
  - aumentan los 5xx;
  - falla el inicio de sesión;
  - fallan los correos de recuperación o de invitación;
  - aparece un comportamiento de MFA con la función desactivada.
- **Cómo:** volver en Railway al despliegue `9d584609` (`b429367`). No hay migración, ni datos que deshacer, ni
  variables que retirar. Después, revertir el merge en `main` con un PR de reversión, con autorización, para que el
  despliegue automático no lo vuelva a desplegar.
- **Datos:** con MFA inactivo el código nuevo no escribe en `user_mfa`. La base no cambia; no hace falta PITR ni el
  respaldo `3962244c`, que se mantienen como salvaguarda.

## 7. Correcciones pendientes registradas

| Id | Qué | Antes de |
|---|---|---|
| 3B1-CONC | Corrección de concurrencia (pregunta 1 de DUET) | 3B-6 |
| C-1 | Pantalla (pregunta 2) | 3B-2 |
| R07-RESTO | Tiempo límite e idempotencia en contratos y correos de cuidadores | Apertura comercial |
| 3B1-HKDF | HKDF para la subclave y hash con clave para el código de correo | 3B-5 (activar MFA) |
| 3B1-UX | QR, caducidades, bloqueos, envíos no confirmados y tiempos de espera del frontend | 3B-6 |
| CI-EDGE-1 | Fallo temporal de `edgeSecurityHttp` (no se clasifica como regresión confirmada) | Se vigila |
