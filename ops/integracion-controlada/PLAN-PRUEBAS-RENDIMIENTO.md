# Plan de pruebas de rendimiento — 40, 100, 250 y 500 usuarios simultáneos

Preparado el 17-dic-2026 a petición de Rafa (21:15 AST): «preparar el plan de pruebas de rendimiento de ETNARA Care
para 40, 100, 250 y 500 usuarios simultáneos». **Es un plan para revisar, no se ha ejecutado nada.** No hay carga contra
producción, ni servicios nuevos, ni gasto.

## 0. Reglas

- **Nunca contra producción** (`etnara-care-backend-staging-production-…`) sin autorización expresa de Rafa para esa
  ejecución concreta: fecha, hora, nivel y duración.
- Los niveles 1 a 3 (§4) se hacen en **laboratorio local sin coste**: la misma imagen del backend, Postgres 16/18 local
  y datos sintéticos. No hay pacientes ni personas reales.
- Cuentas de prueba sintéticas, creadas solo en la base de laboratorio. Ninguna cuenta real ni demo de producción.
- Los resultados no incluyen datos personales, tokens ni URLs privadas.
- Una prueba en un entorno de Railway (§6) tendría coste. Requiere autorización aparte, presupuesto y su eliminación
  después.

## 1. Qué significa «usuarios simultáneos»

Personas con sesión abierta que usan la app a la vez, cada una con pausas realistas entre acciones (de 5 a 20 s, al
azar). No son 500 peticiones en el mismo milisegundo. Una cifra orientativa: 500 usuarios con 10 s de pausa media
generan unas 50 peticiones por segundo. La prueba de pico (§4, nivel 4) mide aparte la ráfaga.

## 2. Datos del backend que condicionan la prueba (main f997034)

| Elemento | Valor | Efecto en la prueba |
|---|---|---|
| Conexiones a Postgres | `PGPOOL_MAX`, por defecto **10** por instancia | Es el cuello de botella probable. Se mide la espera por conexión |
| Límite de inicio de sesión | 50 por IP, 5 por cuenta e IP, y 10 por cuenta cada 15 min (en memoria) | Si todos inician sesión desde una sola máquina, la prueba se bloquea a sí misma. Hay que iniciar las sesiones de forma escalonada o reutilizarlas (§3) |
| Límite de escrituras por sesión | 120 por minuto en SmartMatch, ubicación, llegada, fotos, facturación y finanzas | Sin efecto con pausas realistas. Se verifica que nadie llegue a 429 |
| Limitadores en memoria | Por instancia | Con más de una réplica, los límites se reparten. Hoy hay una sola instancia |
| SR01 (#357) | Prueba de laboratorio | No demuestra el objetivo de menos de 200 ms con 500 en producción. Este plan es el que lo mediría |

## 3. Escenarios (mezcla por rol)

Recorridos con datos sintéticos y aislamiento por organización.

| Rol | % | Recorrido por usuario (repetido con pausas) |
|---|---|---|
| Cuidador/a | 55 % | Hoy → turnos → detalle de turno → registrar cuidado (1 escritura) → mensajes (leer y, a veces, enviar) |
| Familia | 25 % | Hoy → actividad → mensajes → notificaciones |
| Administración/agencia | 20 % | Panel → residentes → turnos → incidentes → operaciones (listas paginadas) |

- **Inicio de sesión:** se crean las sesiones una vez, antes de la carga, a un ritmo dentro de los límites. Durante la
  prueba se reutiliza el token. El inicio de sesión se mide aparte (§4, nivel 4).
- **Fuera:** subida de fotos y archivos, correo (Resend), push, mapas externos y llaves de acceso. Generan coste o
  dependen de terceros; se prueban aparte con dobles locales.

## 4. Niveles y rampa

| Nivel | Usuarios | Rampa | Sostenido | Dónde |
|---|---|---|---|---|
| 1 | 40 | 2 min | 10 min | Laboratorio |
| 2 | 100 | 3 min | 15 min | Laboratorio |
| 3 | 250 | 5 min | 15 min | Laboratorio |
| 4 | 500 | 5 min | 20 min, más un pico de 60 s con pausa mínima | Laboratorio; y solo con autorización, en un entorno aislado (§6) |

Cada nivel solo empieza si el anterior cumplió los criterios (§5).

## 5. Métricas y criterios

| Métrica | Criterio de aprobado (propuesta para que la decidan GPT y Rafa) |
|---|---|
| Latencia lecturas p95 / p99 | ≤ 300 ms / ≤ 800 ms |
| Latencia escrituras p95 / p99 | ≤ 500 ms / ≤ 1 200 ms |
| Errores (5xx y errores de conexión) | < 0,5 % y ningún 5xx repetido en una misma ruta |
| 429 no esperados | 0 |
| Espera por conexión de Postgres | p95 < 50 ms. Pool lleno de forma sostenida → hallazgo |
| CPU y memoria del backend | < 80 % sostenido, sin crecimiento continuo de memoria |
| Base de datos | Sin bloqueos largos, nada en `pg_stat_activity` esperando más de 1 s, ninguna consulta nueva > 500 ms |
| Aislamiento | 0 respuestas con datos de otra organización (comprobación por muestreo en cada nivel) |

**Se detiene de inmediato si:** los errores superan el 2 % durante 1 minuto, aparece cualquier dato cruzado entre
organizaciones, el pool está agotado más de 2 minutos o algo distinto a lo esperado. En ese caso se deja constancia y
no se sigue subiendo.

## 6. Entorno aislado en Railway (opcional, con autorización y coste)

Solo si el laboratorio no basta para dar el dato de 500 con la infraestructura real:

- un entorno nuevo con base y backend propios, sin datos de producción y sin tocar ETNARA Network;
- se estima el coste antes de pedir la autorización;
- se elimina al terminar (eliminarlo requiere también la autorización de Rafa, porque es un recurso).

Producción no se usa para medir carga.

## 7. Herramienta y entregables

- **k6** (código abierto, se ejecuta en local, sin servicio de pago). Los scripts van en el repositorio, en
  `perf/` (rama aparte), junto con el generador de datos sintéticos.
- **Se entrega por nivel:** tabla de p50/p95/p99 por ruta, tasa de errores, curva de usuarios frente a latencia, uso
  del pool, CPU y memoria, las cinco consultas más lentas, hallazgos y su recomendación (p. ej. ajustar `PGPOOL_MAX`,
  añadir un índice o paginar).

## 8. Pasos siguientes (cada uno con autorización)

1. Rafa, GPT y DUET aprueban este plan y los criterios del §5.
2. Claude prepara los scripts de k6 y el generador de datos sintéticos (rama y PR en borrador) y ejecuta los niveles 1 a
   3 en el laboratorio.
3. Informe de resultados. Decisión sobre el nivel 4 y, si hiciera falta, sobre el entorno aislado (§6).
