# Investigación histórica de evidencia de servicio, en solo lectura (9-dic-2026)

**Estado: preparado y probado en local. No se ha ejecutado en producción.** Ejecutarlo requiere la autorización expresa
de Rafa, que aún no la ha dado para crear nada en producción.

## Qué responde

Ocho consultas, siempre en forma de **conteos agregados** por clase de organización (real, demostración, ficticia), con
el número de organizaciones afectadas. El resultado nunca incluye ids, nombres, correos, notas, motivos ni contenido.

| # | Pregunta |
|---|---|
| Q1 | Correcciones (supervisor u «omitida») sin asignación aceptada hoy, y sin un retiro auditado posterior que lo explique |
| Q2 | Salidas corregidas sin una entrada anterior de la misma persona en el turno |
| Q3 | Entradas corregidas en turnos cancelados o con un cierre sin servicio vigente |
| Q4 | Retiros de asignación hechos cuando ya había evidencia de servicio (backend #330) |
| Q5 | Evidencia huérfana: entradas o salidas sin ninguna asignación de esa persona en el turno |
| Q6 | Ponches manuales de hogares sin asignación aceptada, en turnos cancelados o con una hora posterior a su registro |
| Q7 | Exposición real del ponche manual: organizaciones con HOGAR_PONCHES encendido |
| Q8 | Rastro disponible: correcciones registradas frente a las que quedaron en `audit_log` (desde la 154, 14-nov) |

El SQL exacto está en `02_funcion.sql`. La clasificación de organizaciones es heurística y se describe allí. Ante la
duda, una organización cuenta como **real**, para no esconder nada en las otras clases. Su número por clase sale junto
al resultado para poder contrastarla.

## Tablas y permisos

Solo se leen 13 tablas: `organizations`, `organization_memberships`, `users` (únicamente el dominio del correo, para
clasificar), `verification_events`, `verification_overrides`, `assignments`, `assignment_removal_audit`, `shifts`,
`shift_attention_closures`, `care_events`, `attendance_punches`, `organization_features` y `audit_log`.

| Rol temporal | Puede | No puede |
|---|---|---|
| `etnara_inv_owner` | Ser dueño de la función. Tiene `SELECT` en esas 13 tablas y **BYPASSRLS** | Iniciar sesión, escribir o tocar otras tablas |
| `etnara_inv_reader` | Iniciar sesión (1 conexión, caduca en 2 h) y ejecutar la función | Leer cualquier tabla, escribir (ni siquiera desactivando el modo solo lectura), crear objetos o asumir el rol dueño |

**Por qué hace falta BYPASSRLS, y solo en el dueño.** Los conteos recorren todas las organizaciones, y tres de las
tablas tienen `FORCE ROW LEVEL SECURITY`. Sin BYPASSRLS, la función no vería nada. Ese permiso queda encerrado en un
rol que no puede iniciar sesión y que solo puede leer esas 13 tablas. Quien se conecta (el lector) no tiene BYPASSRLS
ni ningún privilegio sobre tablas: solo puede llamar a la función, que devuelve conteos.

**Lo que no se usa:**

- Superusuario: no se usa para consultar. La conexión de migraciones solo crea y elimina los roles y la función.
- Credenciales de escritura: no se usan.
- Un servicio nuevo: no se crea.
- La base nunca se abre a internet. Hoy no tiene proxy TCP.

## Mecanismo de acceso

`investigar.mjs` se ejecuta una sola vez **dentro del contenedor del backend existente** (`etnara-care-backend-staging`),
con `railway ssh`. Ese contenedor ya está en la red privada y ya tiene `MIGRATIONS_DATABASE_URL`. El script:

1. En una sola transacción con la conexión de migraciones:
   - crea los roles (`01_preparar.sql`);
   - genera una contraseña aleatoria que nunca se imprime ni se guarda;
   - fija la caducidad a 2 h y el permiso de conexión;
   - crea la función (`02_funcion.sql`) como `etnara_inv_owner`;
   - comprueba que los privilegios son exactamente los previstos. Si algo no cuadra, se deshace todo.
2. Con el rol lector: `BEGIN READ ONLY`, una sola llamada a la función, `ROLLBACK`. Imprime el JSON.
3. **Siempre**, también si algo falla, elimina la función, el esquema y los roles (`03_eliminar.sql`) y comprueba que
   no queda nada.

Hay dos formas de tener los archivos en el contenedor:

- Pegarlos en `/tmp` durante la sesión de `railway ssh`, sin desplegar nada. Es la opción recomendada.
- Desplegar este PR, que solo añade archivos en `ops/` y no cambia el comportamiento de la API. Esto requiere una
  autorización de despliegue.

```sh
railway ssh --project hopeful-education --service etnara-care-backend-staging
cd /tmp/investigacion && node investigar.mjs > resultado.json
```

`pg` se resuelve desde los `node_modules` del backend; si se pegan en `/tmp`, se ejecuta con
`NODE_PATH=/app/node_modules`, o se copia la carpeta dentro de `/app`.

## Aislamiento

- Producción no se toca en escritura. El lector no tiene privilegios de escritura, y el verificador comprueba que
  ninguna fila de las 13 tablas cambia.
- Los roles de PostgreSQL son del **clúster entero**. El Postgres de ETNARA Care (`etnara-care-staging-db`) solo sirve
  esta base. Los nombres `etnara_inv_*` quedan reservados: si existieran, la preparación se detiene.
- El resultado sale por la salida estándar del `railway ssh`. Los registros del script no contienen la URL, la
  contraseña ni datos.

## Límites de tiempo, conexiones y consumo

| Límite | Valor |
|---|---|
| Conexiones del lector | 1 |
| Caducidad del lector | 2 horas |
| `statement_timeout` | 30 s |
| `lock_timeout` | 5 s |
| Inactividad en transacción | 60 s |
| Inactividad de sesión | 300 s |
| `work_mem` | 16 MB |
| Transacción | solo lectura |

Consumo: una consulta agregada de pocos segundos sobre el CPU y la memoria que el backend y la base ya tienen. Sin
servicios ni volúmenes nuevos. Costo adicional prácticamente nulo.

## Eliminación y revocación

`03_eliminar.sql` se ejecuta siempre al final:

1. Corta cualquier sesión del lector.
2. Borra el esquema y la función.
3. Revoca los privilegios.
4. Borra los dos roles; la contraseña desaparece con el rol.
5. Comprueba que no queda nada.

Si se interrumpiera la sesión, `node investigar.mjs --solo-eliminar` lo repite. Aun sin eso, el lector caduca solo a
las 2 horas.

## Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| Copia del entorno con `fork-create` de Railway | La copia levanta también el backend con las mismas variables de producción: almacenamiento (`STORAGE_*`, `PHOTO_STORAGE_*`, `BILLING_STORAGE_*`), correo (`RESEND_API_KEY`) y push (`VAPID_*`). Sus tareas programadas podrían enviar correos o push reales, o borrar archivos reales. Además duplicaría datos personales |
| Consola de datos del panel de Railway | Entra como superusuario |
| Servicio temporal como `etnara-precheck` | Excluido por Rafa |
| Abrir la base con un proxy TCP | La expone a internet |

## Pruebas

- `scripts/verifyHistoricalInvestigationReadOnly.ts` (en el CI), **14/14**. Ejecuta el procedimiento completo contra
  una base desechable con el esquema real y demuestra:
  - que el resultado no tiene identificadores;
  - que no cambia ninguna fila;
  - que no deja restos, ni siquiera con un fallo a mitad;
  - y los controles negativos: el lector no lee tablas, no escribe, no crea objetos, no asume el dueño y solo tiene
    una conexión; el dueño no inicia sesión.
- `scripts/ci/historicalInvestigationMutationControl.sh` (en el CI): tres defectos introducidos (lector con lectura de
  tablas, eliminación incompleta, función que devuelve identificadores) y los tres detectados.
