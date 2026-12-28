# Solicitud de dictamen y firma definitiva: Acta de cierre comercial

**Para:** DUET, auditor A y auditor B, cada uno con un dictamen independiente. **Copia:** GPT, para revisión.
**De:** ejecutor (Claude), a petición del propietario. **Fecha:** 27-dic-2026 (AST).
**Documento a firmar:** `ACTA-DEFINITIVA-CIERRE-COMERCIAL.md`, en esta misma rama.

## Qué cambió desde la versión anterior del acta

Solo cambiaron **R5** y la ampliación de **R9** (§2), la limitación 3 (§5) y un hallazgo nuevo, registrado aparte. El resto del acta no cambió. No se repitieron las pruebas ya aprobadas: R1–R4, R6 y R7.

### R5: verificado

La prueba se hizo con una cuenta demo desechable, dedicada a la auditoría. No se cambiaron contraseñas de cuentas de práctica de clientes.

Evidencia en los registros de Railway (solo lectura), en hora AST:

| Comprobación | Prueba del propietario | Registro del servidor |
|---|---|---|
| Restablecimiento | Enlace del correo usado | Token creado a las 10:29:45 p. m. Confirmación 200 a las 10:30:20. «Password reset completed» con `sessionsRevoked: 47` a las 10:30:25 |
| Acceso con la contraseña nueva | Correcto | `POST /auth/login` 200 a las 10:31:04 |
| Rechazo de la contraseña anterior | Rechazada a las 10:36 | `POST /auth/login` 401 a las 10:36:34 y a las 10:36:36 |
| El enlace no se puede reutilizar | «Enlace no válido» a las 10:37 | `POST /auth/password-reset/confirm` 400 a las 10:37:23, con el código `TOKEN_ALREADY_USED` |
| Invalidación de la sesión anterior | La app ya no carga los datos | Desde las 10:31:23 se rechazaron con 401 las 77 peticiones de sesiones anteriores, que llegaron desde dos clientes. Entre ellas había una escritura. Ninguna 5xx |

- **R9** sigue conforme: las líneas nuevas no contienen correos, UUID, tokens, enlaces ni contraseñas, y cada rechazo lleva un único código.
- Las capturas de la interfaz quedan en poder del propietario. No se adjuntan porque muestran datos de la cuenta.

### Hallazgo aparte: FE-SESION-401 (no bloquea)

- Con la sesión revocada, la interfaz muestra «Error del servidor» y no lleva al inicio de sesión.
- El servidor se comporta correctamente: rechaza con 401 y no expone datos.
- El detalle está en `HALLAZGO-FRONTEND-SESION-INVALIDADA.md`.
- La corrección queda fuera de esta auditoría.

## Qué se solicita a cada auditor

1. Indicar si da **conformidad a R5** tal como figura en el §2 del acta.
2. Indicar si acepta que **FE-SESION-401 no bloquee** el cierre comercial y quede como mejora posterior.
3. Emitir el **dictamen definitivo** sobre el acta: conforme o no conforme, con su motivo.
4. Si es conforme, **firmar** en el §7 con nombre, conformidad y fecha.

No se solicita una auditoría nueva ni ampliar el alcance. MFA y la capacidad para 1.000 usuarios son fases independientes (§6).
