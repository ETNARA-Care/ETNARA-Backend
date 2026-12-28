# 229 (PROVISIONAL) · Fotos de perfil: identidad del almacenamiento, reversión y alertas

Esta es una propuesta de laboratorio (DUET-FOTO-219, quinta entrega). No está autorizada para integrar ni desplegar.

La limpieza de archivos está **apagada por defecto** (`PROFILE_PHOTO_CLEANUP_JOB=off`). Mientras esté apagada no hay borrados automáticos.

El backend sigue borrando al momento el archivo de una foto cambiada o eliminada, siempre después de comprobar la identidad. Sin identidad vinculada no se sube ninguna foto (503 `PROFILE_PHOTO_STORAGE_UNBOUND`), así que nunca hay un archivo que no se pueda borrar con la comprobación. Si la identidad se pierde después, el pedido **no** borra: la fila queda pendiente.

El proceso necesita conocer su entorno (`ETNARA_ENVIRONMENT` o `RAILWAY_ENVIRONMENT_ID`). Railway fija la segunda en cada servicio; sin ninguna de las dos, las subidas se rechazan y no se borra nada.

## 1. Qué se vincula

| Dónde | Qué |
|---|---|
| Base (`profile_photo_storage_identity`, una fila) | `marker` (uuid aleatorio), `environment` y `bucket_fingerprint` |
| Bucket de documentos (`_etnara/profile-photo-storage-identity.json`) | `{"marker":"<el mismo uuid>","environment":"<el mismo entorno>"}` |
| Proceso del backend | Entorno: `ETNARA_ENVIRONMENT` si está fijada; si no, `RAILWAY_ENVIRONMENT_ID`. Huella: los 32 primeros caracteres hexadecimales de `sha256("<host del STORAGE_ENDPOINT en minúsculas>|<STORAGE_BUCKET>")` |

Antes de **cada** DeleteObject de una foto de perfil, sea el borrado inmediato del pedido, el de una subida abandonada o el de la tarea, el backend comprueba cinco cosas:
1. el bucket responde;
2. el marcador del bucket, **leído en ese momento**, es el de la base;
3. el entorno del proceso es el vinculado;
4. el entorno del marcador es el vinculado;
5. la huella del bucket configurado es la vinculada.

Si algo no cuadra, **no se envía el DeleteObject** y la fila queda pendiente.

Las mismas cinco comprobaciones se hacen **inmediatamente antes de cada PUT** de una foto, aunque la base ya tenga un marcador vinculado. Si algo no cuadra, **no se envía el PUT**: la reserva se anula sin dejar nada en la cola y la persona recibe 503 `PROFILE_PHOTO_STORAGE_IDENTITY`. Entre la comprobación y el PUT no hay ninguna consulta a la base.

Si al bucket le falta el marcador de una vinculación hecha por la primera subida (el PUT del marcador falló, se perdió su respuesta o el proceso cayó a mitad), la comprobación previa al PUT lo completa con **el mismo marcador de la base**, y solo si: la base sigue sin fotos ni borrados pendientes; el entorno y la huella son los vinculados; y el bucket no tiene ningún marcador ni objeto `profile-photos/`. Nunca adopta ni sobrescribe un marcador ajeno.

## 2. Vincular un despliegue nuevo (automático)

La primera subida de una foto vincula sola (`bound_by = first_upload`), y también la primera pasada de la tarea (`simulate` u `on`, `bound_by = job`), **solo si** se cumplen todas estas condiciones:
- en la base no hay identidad, ni fotos de perfil, ni borrados pendientes, ni reservas;
- en el bucket no hay marcador ni ningún objeto `profile-photos/`.

Si no se cumplen, la tarea se detiene con `IDENTITY_UNBOUND`, las subidas se rechazan con 503 y no se borra nada: hay que seguir la sección 3. Este es el caso de un entorno donde la 219 ya tiene fotos, o un marcador o archivos `profile-photos/` en el bucket, en el momento de aplicar la 229. Antes de aplicarla, mirar el bucket y la base de ese entorno para saber cuál de las dos secciones toca.

## 3. Vincular un despliegue que ya tiene fotos (operador)

Cada paso es de solo lectura salvo los indicados con **(escribe)**.

1. **Tarea apagada.** Confirmar en las variables del servicio del backend de ese entorno que `PROFILE_PHOTO_CLEANUP_JOB` no es `on` ni `simulate`. Mientras no se vincule, las subidas de fotos de ese entorno se rechazan (503); conviene hacerlo justo después de aplicar la migración.
2. **Entorno.** Anotar el valor que usará el backend: `ETNARA_ENVIRONMENT` o, si no existe, `RAILWAY_ENVIRONMENT_ID` del servicio. Debe tener solo letras, números y `_ . : -`, con 80 caracteres como máximo.
3. **Bucket correcto.** En Railway, confirmar que `STORAGE_ENDPOINT` y `STORAGE_BUCKET` del backend de **ese** entorno apuntan al bucket de **ese** entorno: mismo proyecto y mismo entorno en el panel.
4. **Contenido coherente:**
   - contar los objetos `profile-photos/` del bucket y los registros de la base (`SELECT count(*) FROM caregiver_profile_photos`). La cantidad de objetos debe ser igual o mayor (los huérfanos se suman);
   - comprobar que cada `object_key` de la base existe en el bucket. Para 3 fotos elegidas al azar, comparar además el SHA-256 del archivo con la columna `sha256`;
   - confirmar que en el bucket **no** hay ya un `_etnara/profile-photo-storage-identity.json`. Si lo hay, ver la sección 4.
5. **Huella.** Calcularla en `psql`, con los valores del paso 3:

   ```sql
   SELECT left(encode(sha256(convert_to(lower('<host del endpoint>') || '|' || '<bucket>', 'UTF8')), 'hex'), 32);
   ```

   El host es solo el nombre, sin `https://` ni ruta, y con el puerto si la dirección lo lleva.
6. **(escribe) Marcador en el bucket:** subir `_etnara/profile-photo-storage-identity.json` con `{"marker":"<uuid nuevo>","environment":"<entorno del paso 2>"}`. Generar el uuid con `SELECT gen_random_uuid();`.
7. **(escribe) Identidad en la base**, como propietario:

   ```sql
   SELECT ops_profile_photo_bind_identity('<uuid>', '<entorno>', '<huella>');
   ```

8. **Comprobar:** arrancar la tarea en `simulate`. La primera pasada debe registrar `identity: OK` en `profile_photo_cleanup_runs`, sin borrar nada. Solo entonces se puede pasar a `on`, si Rafa lo autoriza.

## 4. Qué hacer ante una discrepancia

| Código | Qué significa | Qué hacer |
|---|---|---|
| `ENVIRONMENT_UNKNOWN` | El proceso no sabe en qué entorno está | Fijar `ETNARA_ENVIRONMENT` o confirmar `RAILWAY_ENVIRONMENT_ID`. No se borra nada mientras tanto |
| `IDENTITY_UNBOUND` | La base no tiene identidad | Sección 2 si es nuevo; si no, sección 3 |
| `IDENTITY_MISSING` | El bucket no tiene marcador: bucket vacío, nuevo o **equivocado** | **No** volver a crear el marcador a ciegas. Repetir los pasos 3 y 4 de la sección 3. Si el bucket es el correcto y el marcador se perdió, escribir el mismo marcador de la base |
| `IDENTITY_MISMATCH` | El marcador del bucket es otro, probablemente de otro entorno | Parar. El backend apunta casi seguro al bucket de otro entorno. Corregir las variables `STORAGE_*`; nunca sobrescribir el marcador |
| `ENVIRONMENT_MISMATCH` | El proceso o el marcador dicen otro entorno | Comprobar qué base usa ese backend (`DATABASE_URL`) y qué entorno declara. No cambiar la fila de identidad sin entender por qué |
| `BUCKET_MISMATCH` | La huella del bucket configurado no es la vinculada | Cambió el endpoint o el nombre del bucket. Si el cambio es legítimo (migración de bucket), es un procedimiento aparte: copiar los objetos, revincular con la sección 3 y borrar la fila anterior **como propietario** |
| `STORAGE_ACCESS_DENIED`, `STORAGE_BUCKET_NOT_FOUND`, `STORAGE_UNREACHABLE` | Credenciales, bucket o red | Revisar las credenciales y el estado del almacenamiento. Las filas siguen pendientes y se reintentan solas |

## 5. Reversión de la 229

La reversión (`ops/229_profile_photo_storage_cleanup.rollback.sql`) **se niega a seguir**, sin cambiar nada, si no se cumple todo esto:

1. **Pausa activa:** `SELECT ops_profile_photo_cleanup_pause('reversión 229');`. Desde ese momento la base rechaza reservar, registrar y eliminar fotos (`PROFILE_PHOTO_MAINTENANCE`, 503 para la persona), y la tarea termina cada pasada sin tocar nada (`PAUSED`).
2. **Interruptor apagado:** `CAREGIVER_PROFILE_PHOTO` en `false`.
3. **Ninguna pasada de la tarea en curso:** nadie tiene el candado 219229.
4. **Ninguna otra sesión ejecutando funciones de la foto.**
5. **Ninguna reserva de subida sin vencer:** como mucho hay que esperar 15 minutos tras la pausa.

Lo que la base **no** puede comprobar:
- que ninguna instancia del backend arranque la tarea más tarde. Hay que poner `PROFILE_PHOTO_CLEANUP_JOB=off` antes;
- un PUT del almacenamiento que siga en vuelo sin reserva. Lo recogen la vigilancia o el barrido si la 229 se vuelve a aplicar.

La reversión conserva las obligaciones pendientes, las filas aún en vigilancia y la identidad en tablas `ops_…_preserved`, que no borra. Volver a aplicar la 229 las restaura. Después de revertir hay que desplegar un backend sin la 229: el backend de la 229 no puede subir fotos sin sus funciones. Para terminar, `ops_profile_photo_cleanup_resume()` no hace falta, porque la tabla de pausa desaparece con la reversión.

Uso: `psql "$MIGRATIONS_DATABASE_URL" -v ON_ERROR_STOP=1 -f ops/229_profile_photo_storage_cleanup.rollback.sql`

## 6. Alertas: DECIDIDO, NO IMPLEMENTADO

**Decisión de Rafa (24 dic 2026, 15:22 AST):** opción 2, **aviso dentro de la aplicación y correo electrónico para Central.**

Condiciones que fijó:
- en I1, **solo correo simulado**, sin envíos reales;
- las alertas **no incluyen** fotografías, datos personales, claves de almacenamiento ni enlaces privados. Solo el código de la alerta, los conteos y la hora.

**Estado:** decidido, **no programado**. La autorización de código de la quinta entrega cubre solo la comprobación previa a la subida, así que el envío de alertas queda para un cambio aparte, con su propia autorización.

**Hoy**, hasta que se programe:
- **Registro del backend:** cada pasada con problemas escribe una línea `[profile-photo-cleanup] ALERTA` en el registro (Railway → servicio → registros), solo con conteos y códigos;
- **Base:** `profile_photo_cleanup_runs` guarda cada pasada (90 días) y `app_profile_photo_cleanup_alerts()` devuelve las alertas vigentes: `GAVE_UP`, `OVERDUE_24H`, `CLAIMS_ABANDONED`, `REAPPEARED`, `PAUSED`, `LAST_RUN_HALTED` y `NO_RECENT_RUN`;
- nadie recibe un aviso activo.

**Para cuando se programe:**
- **Aviso en la app:** reutilizar el patrón de avisos que ya llegan a Central (como el de agencias sin administración activa, de la 145).
- **Correo:** el proveedor de correo que ya usa el backend, a una dirección de Central que Rafa indique. En I1, con el envío simulado, sin salir nada.
- **Contenido de ambos:** solo el código de la alerta, los conteos y la hora; nunca claves, nombres, fotos ni enlaces.
