# Protocolo obligatorio de seguridad de ETNARA (v1, 8-dic-2026)

Aplica a todo cambio y a toda auditoría de ETNARA Care (backend y frontend). Después se extiende a ETNARA Connect,
ETNARA Network y ETNARA Service Agent. Lo aprobó Rafa el 8-dic-2026 tras la auditoría retrospectiva, que demostró que
la metodología anterior dejaba pasar fallos reales.

Por qué existe: las auditorías anteriores comprobaban que cada funcionalidad cumpliera lo que prometía, casi siempre
por el camino correcto y a veces leyendo el código en lugar de ejecutarlo. No comprobaban reglas de todo el sistema,
combinaciones de estado y acción, concurrencia ni que la petición llegara de verdad a la autorización. Así pasaron
durante semanas el retiro de asignaciones con evidencia, la corrección del supervisor sin asignación y las subidas sin
inspección del contenido.

## 1. Reglas

1. **Solo cuenta lo ejecutado.** Un control está verificado cuando una prueba lo ejecuta contra la aplicación real
   (HTTP, app_runtime, base desechable). Leer el código o comprobar cadenas en el fuente es, como mucho, complemento.
2. **Invariantes escritas.** Cada módulo declara las reglas que nunca deben violarse (por ejemplo: «toda evidencia de
   servicio pertenece a una asignación aceptada», «nada histórico se borra», «ninguna fila de otra organización es
   visible»). Cada invariante tiene una prueba que crea el estado y comprueba la huella de las tablas afectadas.
3. **Matriz de estados × acciones.** Toda ruta que crea, cambia o borra estado se prueba en cada estado relevante del
   objeto (pendiente, aceptado, en curso, completado, cancelado, cerrado, desactivado, reasignado, con o sin evidencia,
   con varias personas). Una celda sin prueba es «no verificada».
4. **Concurrencia.** Todo «comprobar y después actuar» se prueba reteniendo el cerrojo o la fila en otra transacción,
   en los dos órdenes, y con ráfagas simultáneas. Sin prueba de concurrencia, el control es «parcial».
5. **Llegar al control.** Las pruebas de autorización usan cuerpos válidos: si la validación responde antes que la
   autorización (400/422), la ruta es «no verificada», nunca aprobada.
6. **Nada ambiguo cuenta como aprobado.** Cualquier 5xx es fallo. Lo no verificado se informa aparte, con su número.
7. **Control negativo obligatorio.** Cada prueba nueva demuestra que falla con el código defectuoso: con el código
   anterior o con una mutación automática en CI (`scripts/ci/*MutationControl.sh`). Una prueba que nunca falla no
   protege nada.
8. **Inventario por clase.** Al añadir un control (cerrojo, inspección de archivos, guarda de modalidad), se buscan
   todos los puntos de esa clase y una prueba falla si aparece uno nuevo que lo esquiva (como el escaneo del cerrojo de
   evidencia o el registro de puntos de entrada de archivos).
9. **Retrospectiva por clase.** Cada fallo encontrado abre la búsqueda del mismo patrón en todo el código, y se
   registra cuándo se introdujo, qué auditorías corrieron mientras existía y por qué no lo vieron.
10. **Revisión independiente.** Quien escribe el código no aprueba su propia auditoría. Cada PR lleva la revisión de
    otra cuenta; lo crítico, además, una verificación hecha por un agente que no escribió el cambio.
11. **Datos.** Solo datos ficticios y bases desechables para pruebas destructivas. Producción solo se consulta en
    lectura, con autorización expresa, transacción READ ONLY y resultados agregados.
12. **El CI en verde no certifica.** Un módulo no se declara seguro porque su CI pase; se declara según la tabla de
    niveles y los criterios de cierre.

## 1 bis. Cómo lo hace cumplir el CI

`scripts/ci/securityProtocolGate.ts` corre en cada ejecución del CI y lo falla si:

- G1: un verificador (`scripts/verify*.ts`) no se ejecuta en el CI y no está justificado en `docs/security/protocol-baseline.json`.
- G2: un control de mutación (`scripts/ci/*MutationControl.sh`) no se ejecuta en el CI.
- G3: un verificador que hace peticiones HTTP no comprueba que no hubo respuestas 5xx (los anteriores al protocolo
  están congelados en la línea base, que solo puede encogerse).
- G4: una prueba o verificador acepta un 5xx como válido sin la marca `protocolo: 5xx esperado` y su motivo.
- G5: el registro `docs/security/control-levels.json` tiene un nivel fuera de 1–6, un nivel 1, 5 o 6 sin evidencia
  existente, o un nivel 1 sin control negativo o sin evidencia que corra en el CI.
- G6: un PR cambia código de `src/modules` o una migración sin cambiar ninguna prueba, verificador o control.

`tests/securityProtocolGate.test.ts` demuestra que cada regla falla con un repositorio que la incumple.

## 2. Niveles de cada control

| Nivel | Significado |
|---|---|
| 1. Verificado mediante ejecución | Prueba ejecutada contra la app real, con control negativo, en CI |
| 2. Verificado parcialmente | Falta alguna dimensión: concurrencia, un estado, una modalidad, el control negativo o la ruta HTTP |
| 3. No verificado | Sin prueba ejecutada bajo este estándar (incluye todo lo auditado solo con la metodología anterior) |
| 4. Defectuoso | Fallo demostrado, aún sin corrección |
| 5. Corregido, pendiente de despliegue | Corrección con pruebas y CI en verde, sin merge o sin despliegue |
| 6. Corregido y verificado en producción | Desplegado y comprobado en producción (lectura, prueba de humo o registro) |

## 3. Ficha por módulo (obligatoria en cada auditoría)

1. Reglas de negocio que nunca deben violarse (invariantes).
2. Permisos y límites de acceso: roles, organización, modalidad (agencia, hogar, independiente), familia, Central.
3. Combinaciones de estados y acciones.
4. Operaciones simultáneas y su protocolo de cerrojos.
5. Pérdidas o modificaciones indebidas de datos posibles (borrados, sobrescrituras, historial).
6. Validaciones que pueden impedir que una prueba llegue al control de seguridad.
7. Dependencias con otros módulos (quién escribe lo que este módulo lee, y al revés).
8. Pruebas funcionales, adversariales y de regresión.
9. Controles negativos que demuestran que esas pruebas detectan los defectos.

Cada control de la ficha lleva su nivel (sección 2) y la prueba que lo sostiene.

## 4. Criterios de cierre de un módulo

- Todas las invariantes con prueba ejecutada y control negativo (nivel 1).
- Matriz de estados × acciones completa para las rutas que cambian estado.
- Barrido IDOR con cuerpos válidos: 0 escrituras no verificadas y 0 respuestas 5xx en el módulo.
- Cada «comprobar y después actuar» con prueba de concurrencia.
- Ningún control en nivel 3 o 4 en lo crítico (evidencia de servicio, dinero, datos de salud, identidad y acceso).
- Retrospectiva hecha para cada fallo encontrado.
- Revisión independiente registrada.
- Lo desplegado, comprobado en producción (nivel 6) con consultas de solo lectura autorizadas.

## 5. Líneas de trabajo

Seguridad y desarrollo siguen separadas y coordinadas por la matriz compartida del informe de seguridad. El desarrollo
autorizado no se detiene; un PR de desarrollo que toque un módulo en recertificación cumple este protocolo para lo que
cambia. Ningún merge, despliegue, migración ni activación sin autorización expresa de Rafa.
