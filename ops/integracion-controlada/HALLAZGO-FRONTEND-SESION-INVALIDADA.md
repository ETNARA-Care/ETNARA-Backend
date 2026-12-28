# Hallazgo FE-SESION-401: la interfaz no gestiona una sesión invalidada

**Origen:** prueba R5, 27-dic-2026 (AST). **Repositorio afectado:** ETNARAMVP (`frontend-v23`), `main` 37b0918.
**Severidad:** baja (experiencia de usuario). **Seguridad:** sin impacto. **Bloquea el cierre comercial:** no.
**Estado:** registrado. No se cambió código. La corrección queda fuera de esta auditoría y requiere autorización.

## Qué se observó

- Tras el cambio de contraseña, el propietario abrió la app con una sesión anterior a las 10:31 p. m. AST.
- Inicio y Turnos mostraron «Error del servidor» («Algo falló de nuestro lado…»).
- La app no cerró la sesión local ni llevó al inicio de sesión.

## Qué hizo el servidor (correcto)

Registros HTTP de Railway, solo lectura:
- Desde las 10:31:23 p. m. AST, todas las peticiones de las sesiones anteriores se rechazaron con **401**.
- Fueron 77, desde dos clientes; incluida una escritura (`POST /me/notifications/read-all`).
- Ninguna respuesta 5xx. Ninguna línea warn ni error.

No se mostró ni se modificó ningún dato con la sesión revocada.

## Causa en el código

1. Las páginas muestran el estado «servidor» ante **cualquier** error, también un 401. Por ejemplo:
   - `src/pages/agency/AgencyShiftsPage.tsx:479`
   - `src/pages/agency/practice/PracticeHomePage.tsx:48`
   - El mismo patrón (`<ErrorState kind="server" …>`) aparece en 44 archivos.
2. `AuthProvider.endSession()` (`src/auth/AuthProvider.tsx:262`) existe para «la sesión terminó en el servidor». Solo lo usa la cola de registros del cuidador (`src/features/caregiver/CareEventQueueProvider.tsx:251`), y solo cuando la persona pulsa para volver a entrar.

## Comportamiento esperado

Ante un 401 en una sesión abierta, la interfaz debería:
- mostrar «Tu sesión terminó. Vuelve a iniciar sesión.», el texto que ya usan `wallet.ts` y `professionalProfile.ts`;
- cerrar la sesión local con `endSession()`, sin borrar los registros pendientes del cuidador;
- llevar al inicio de sesión.

## Propuesta (no ejecutada)

- Hacer un tratamiento central del 401 en el cliente de la API o en `AuthProvider`, en lugar de cambiar las 44 páginas.
- Añadir una prueba que simule un 401 en Inicio y Turnos.
- Debe ser un PR propio en ETNARAMVP, con autorización del propietario. No forma parte del cierre comercial.
