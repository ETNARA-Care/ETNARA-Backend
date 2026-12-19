# Verificación funcional de O-5 · 18-dic-2026

Laboratorio local con datos sintéticos. El backend es #370 (`1a8a5fa`) sobre la base `o5_lab`. Hay tres agencias sintéticas, con 135 turnos operativos en las agencias 01 y 02. El usuario `multiadmin@lab.invalid` administra las agencias 01 y 02. Las pruebas se hicieron en Chrome real (Playwright). Un proxy local (`delay_proxy.py`) retrasa respuestas concretas.

No intervino producción, Railway ni ningún servicio externo. La contraseña del laboratorio se lee de un archivo local y no está en estos ficheros.

## Escenarios (`o5_functional.py`)

- **S1.** Se pide «Cargar más» en la agencia A con una respuesta retrasada 5 s. Durante la espera se cambia a la agencia B.
- **S1b.** Después se pide «Cargar más» en B. Debe traer solo turnos de B y sin duplicados.
- **S2.** Se retrasa 5 s la primera página de A. Se cambia a A y se vuelve a B antes de que llegue.
- **S3a / S3b.** Ida y vuelta A→B→A→B cada 250 ms, con retrasos aleatorios de 0 a 3 s, 5 veces. En S3a se espera cada cambio; en S3b se disparan sin esperar.
- **S4.** Flujo real de la interfaz: «Cargar más» retrasado en A, selector de organización, B y vuelta a Turnos.

En los escenarios S1–S3, el cambio de organización se hace sin desmontar la página. Para ello se llama a `setActiveOrganization` del `AuthProvider`.

`o5_trace.py` mira la pantalla cada 100 ms durante el cambio. Registra si en algún momento se ven turnos de una organización distinta de la activa.

## Resultados

| Frontend | `o5_functional.py` | Muestreo (turnos ajenos en pantalla) |
|---|---|---|
| `527e6b1` (antes de O-5) | **2/15**: fallan S1b, S2, S3 y S4 (listas mezcladas de 86 y 135 filas) | — |
| `875a241` (primera corrección de O-5) | 15/15 | **Falla:** 1 de 5 iteraciones con retrasos fuertes (la lista de A estuvo 7 s en pantalla con B activa) y 1 de 8 con retrasos solo en la lista |
| `40f04f3` (corrección completada) | **15/15** | **0 de 10** con retrasos fuertes y **0 de 8** con retrasos solo en la lista |

**Causa del fallo de `875a241`.** Las respuestas de la organización anterior ya se descartaban, pero la lista que ya estaba en pantalla seguía allí hasta que terminaba la carga de la nueva.

**Corrección (`40f04f3`, ETNARAMVP #359).** Al cambiar de organización, la página pasa a estado de carga y vacía turnos, asignaciones, ofertas, ponches, residentes y cuidadores.

**Límite observado, preexistente y no relacionado con O-5.** Con retrasos aleatorios en cada una de las ~100 peticiones por carga y cuatro cargas solapadas, el navegador acumula cola. Algunas peticiones superan el tiempo límite del cliente (20 s), y la página muestra «Error del servidor» con «Reintentar» (`fix-alldelay-diag-trace.json`). En ningún caso se mostraron datos de otra organización.
