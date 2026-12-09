# Investigación histórica de evidencia de servicio (solo lectura, solo reversión)

**Estado: NO EJECUTADO. Pendiente de autorización expresa de Rafa.** Nada de esta carpeta se ha ejecutado en producción.
Aunque los roles solo existirían dentro de una transacción que siempre se deshace, `etnara_inv_owner` tiene `BYPASSRLS`:
crearlo, aunque sea sin confirmar, requiere la aprobación adicional específica que pidió Rafa («No crear todavía roles
con BYPASSRLS en producción»).

## Qué responde

Si, antes de las correcciones de #334 y #330, quedaron en la base registros de servicio sin una relación válida entre
cuidador y turno. Solo devuelve **conteos agregados** por clase de organización (`real`, `demostracion`, `ficticia`) y el
número de organizaciones de cada clase. Nunca ids, nombres, correos, notas, motivos ni contenido.

## Las ocho consultas (texto exacto en `02_funcion.sql`)

| # | Pregunta | Tablas |
|---|---|---|
| Q1 | Correcciones (supervisor u «omitida») sin asignación aceptada hoy y sin un retiro auditado posterior que lo explique; por tipo de evento, con rango de fechas | verification_events, assignments, assignment_removal_audit |
| Q2 | Salidas corregidas sin entrada anterior de la misma persona en el turno | verification_events |
| Q3 | Entradas corregidas en turnos cancelados o con cierre «sin servicio» vigente | verification_events, shifts, shift_attention_closures |
| Q4 | Retiros de asignación de una persona con evidencia de servicio (verificación, nota o ponche) en ese turno | assignment_removal_audit, verification_events, care_events, attendance_punches |
| Q5 | Evidencia huérfana: entradas o salidas sin ninguna asignación de esa persona en ese turno, por contexto | verification_events, assignments |
| Q6 | Ponches manuales de hogares sin asignación aceptada, en turnos cancelados o con hora posterior a su registro | attendance_punches, assignments, shifts |
| Q7 | Exposición real: organizaciones con HOGAR_PONCHES encendido o apagado | organization_features |
| Q8 | Rastro disponible: correcciones en verification_overrides frente a las registradas en audit_log | verification_overrides, audit_log |

Clasificación (conservadora: en caso de duda, `real`, para no esconder nada en las otras clases):

- `ficticia`: ningún miembro tiene un correo fuera de los dominios reservados para pruebas (`*.example`, `*.test`, `*.invalid`, `localhost`, `example.com/.org/.net`) ni de `demo.etnara.care`.
- `demostracion`: igual, pero con «demo» en el nombre o algún miembro de `demo.etnara.care`; o una organización con miembros reales y «demo» en el nombre.
- `real`: el resto.

## La función

`etnara_inv.resumen() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public`.
Su dueño es `etnara_inv_owner`; `EXECUTE` se revoca de `PUBLIC` y se concede solo a `etnara_inv_reader`. Es `STABLE`
(solo consultas) y no tiene parámetros.

## Los dos roles

| | `etnara_inv_owner` | `etnara_inv_reader` |
|---|---|---|
| Inicio de sesión | NOLOGIN, sin contraseña | NOLOGIN, sin contraseña |
| Superusuario, CREATEDB, CREATEROLE, REPLICATION | no | no |
| BYPASSRLS | **sí** (los conteos cruzan organizaciones y tres tablas tienen FORCE RLS: assignment_removal_audit, organization_features, shift_attention_closures) | no |
| Tablas | solo SELECT en 13 tablas: las 10 de las consultas más organizations, organization_memberships y users (para la clase) | ninguna |
| Otros | dueño del esquema `etnara_inv` y de la función | USAGE del esquema y EXECUTE de la función |

`investigar.mjs` comprueba estos atributos dentro de la transacción antes de consultar y aborta si difieren.

## Cómo se ejecutaría (solo con autorización)

Dentro del contenedor del backend existente (`railway ssh` al servicio etnara-care-backend-staging): sin servicio nuevo,
sin abrir la base a internet, con la red privada y `MIGRATIONS_DATABASE_URL` que el backend ya tiene.

```
node ops/investigacion-historica/investigar.mjs > resultado.json
```

Una sola conexión (`application_name = etnara-investigacion`) y una sola transacción:

1. Se niega a empezar si hay restos `etnara_inv` confirmados.
2. `BEGIN` y límites: `statement_timeout 30s`, `lock_timeout 5s`, `idle_in_transaction_session_timeout 60s`, `work_mem 16MB`.
3. `01_preparar.sql`: roles, esquema y `SELECT` del dueño. Después `SET LOCAL ROLE etnara_inv_owner` y `02_funcion.sql`; `RESET ROLE`; revocación de `PUBLIC` y `EXECUTE` al lector.
4. Comprobación de privilegios.
5. `SET LOCAL ROLE etnara_inv_reader` y una llamada a `etnara_inv.resumen()`.
6. `ROLLBACK`, siempre, en un bloque `finally`. Desde la misma conexión, ya fuera de la transacción, comprueba que no queda ningún rol, esquema ni función.

Solo se imprime el JSON de conteos; los mensajes de progreso van a stderr y nunca incluyen la URL ni credenciales.

**Condiciones previas que habría que confirmar, también con autorización y en modo lectura:** el usuario de
`MIGRATIONS_DATABASE_URL` debe poder crear un rol con `BYPASSRLS` (superusuario o, en PostgreSQL 16, `CREATEROLE` con
`BYPASSRLS` propio) y poder hacer `SET ROLE` al rol creado. Si no puede, el script falla en el paso 3 y no queda nada; no
se debe resolver ampliando permisos sin una nueva decisión.

## Restricciones

- Ninguna escritura en tablas de la aplicación. El verificador compara la huella de las tablas antes y después.
- Nada se confirma. Los roles son de clúster, pero sin confirmar ninguna otra sesión ni base los ve.
- No se usan credenciales nuevas ni se modifican las existentes. No hay superusuario adicional.
- No sale ningún dato personal; el resultado se puede compartir tal cual.
- Una sola ejecución. Repetirla requiere otra autorización.

## Si la sesión se interrumpe

- **Corte del cliente** (se cae `railway ssh`, el proceso muere, se cierra la terminal): PostgreSQL deshace la transacción abierta al cerrarse la conexión. Si la conexión queda colgada, `idle_in_transaction_session_timeout` la cierra a los 60 s. Una consulta en curso se corta a los 30 s (`statement_timeout`).
- **Fallo a mitad** (permisos, timeout, error SQL): el `finally` ejecuta `ROLLBACK` y comprueba que no quedan restos.
- **Caída o reinicio del servidor de base de datos**: una transacción sin confirmar no sobrevive a la recuperación.
- En ningún caso pueden quedar roles con `BYPASSRLS`, porque nunca se confirman.

## Eliminación verificable

No hay nada que eliminar si el proceso sigue el diseño. La comprobación final (paso 6) y cualquier comprobación posterior
son estas consultas de solo lectura, que deben devolver 0:

```sql
SELECT count(*) FROM pg_roles WHERE rolname LIKE 'etnara_inv_%';
SELECT count(*) FROM pg_namespace WHERE nspname = 'etnara_inv';
SELECT count(*) FROM pg_stat_activity WHERE application_name = 'etnara-investigacion';
```

Red de seguridad, solo si una de las dos primeras no da 0 (no debería ocurrir):
`node investigar.mjs --solo-eliminar`. Ejecuta `03_eliminar.sql` (cierra sesiones del lector, borra el esquema y la
función, revoca, elimina los roles) y vuelve a comprobar que no queda nada.

## Evidencia (base desechable, datos ficticios)

- `scripts/verifyHistoricalInvestigationReadOnly.ts`, 16/16. Cubre:
  - resultado agregado por clase;
  - ausencia de identificadores y de secretos;
  - ninguna fila modificada y ningún resto;
  - ningún rol puede iniciar sesión y solo el dueño tiene `BYPASSRLS`;
  - el lector no puede leer tablas, escribir ni crear objetos, y el dueño no puede escribir;
  - otras sesiones no ven nada durante la ejecución;
  - un `SIGKILL` a mitad no deja nada;
  - con restos confirmados la ejecución se niega y `--solo-eliminar` limpia.
- `scripts/ci/historicalInvestigationMutationControl.sh`, cuatro mutaciones que el verificador debe detectar:
  - lector con `SELECT`;
  - `03` sin `DROP ROLE`;
  - `COMMIT` en lugar de `ROLLBACK`;
  - función que devuelve un id.
- Ambos se ejecutan en CI.
