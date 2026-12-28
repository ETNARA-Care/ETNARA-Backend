# Acta definitiva de cierre comercial · Auditoría integral de ETNARA Care

**Fecha:** 27 de diciembre de 2026 (AST).
**Propietario:** Rafa.
**Ejecución:** Claude.
**Revisión:** GPT.
**Dictamen independiente:** DUET (auditores A y B).
**Estado:** CERRADA el 27-dic-2026, con las cuatro conformidades (§7 y §10).

**Antecedente:** el acta de cierre técnico `cdeb609` (20-dic) y el expediente único `EXPEDIENTE-UNICO-CIERRE-FINAL.md` (24-dic).

**Alcance.** Este acta cierra los bloqueos comerciales L1–L5 de la auditoría integral existente. No abre una auditoría nueva ni amplía el alcance. La activación de MFA (M1–M6) y la validación de capacidad para 1.000 usuarios simultáneos (C1) son fases independientes.

**Cómo se reunió la evidencia:** solo lectura de GitHub y de Railway (despliegues, registros de arranque, métricas y registros de la aplicación). No se repitió ninguna prueba ya aprobada. Solo se cambió la contraseña de la cuenta demo desechable de auditoría, del propietario, en la prueba R5 (§2). Ninguna cuenta de clientes cambió. No hubo despliegues, gastos ni cambios en producción, Network o Connect.

## 1. Las seis integraciones comerciales, desplegadas

| PR | Hallazgo | Fusión en `main` | Despliegue en producción | Migración (registro de arranque) | CI oficial antes de fusionar |
|---|---|---|---|---|---|
| #372 | L1 · B-011 | `cb1a42a`, 25-dic 22:11 UTC | `3cf5b652` | `OK: 221` (25-dic 22:11) | 161/161 · 17/17 · SmartMatch |
| #373 + MVP #360 | L1 · B-013 | `f706c23` / `58f65f3`, 26-dic 13:45 UTC | `15366b64` | — (sin migración) | 160/160 · 17/17 · SmartMatch; MVP verde |
| #376 | L4 · R07-RESTO | `66eeb98`, 26-dic 20:25 UTC | `0410f137` | `OK: 227` (26-dic 20:26) | 163/163 · 17/17 · SmartMatch |
| #379 | L1 · B-001 + B-002 | `16c936b`, 27-dic 01:52 UTC | `6da43ed9` | `OK: 223` (27-dic 01:53) | 161/161 · 17/17 · SmartMatch |
| #377 + MVP #361 | L1 · B-025 + B-012 | `a75bd14` / `37b0918`, 27-dic 13:34 UTC | `61bd36df` | `OK: 224` (27-dic 13:35) | 160/160 · 17/17 · SmartMatch; MVP verde |
| #375 | L1 · B-010, A-010, A-008 | `b128635`, 27-dic 19:05 UTC | **`89477a06` (activo)** | `OK: 225` (27-dic 19:06) | 165/165 · 17/17 · SmartMatch |

**Los seis juntos.** El PR #387 [NO INTEGRAR], con los seis combinados sobre `main`, dio 165/165 · 17/17 · SmartMatch y 1267/1267 en vitest.

**Diff funcional frente a lo auditado.** Idéntico, salvo las resoluciones de conflicto documentadas:
- #373: la lista CORS queda con `X-ETNARA-Device` y `X-Document-Metadata`.
- #377: una sola importación de `createHash`.

**La 225 en producción.** Se aplicó sin error. Eso confirma que no había llegadas incompatibles con la nueva regla, el riesgo señalado en `PR375-225-INTEGRACION.md`.

**Estado de producción** (lectura del 27-dic, de 19:05 UTC a 00:12 UTC del 28-dic):
- **Arranque de `89477a06`:** `DB_RUNTIME_READINESS` listo, con 356 privilegios y 250 funciones comprobados y ninguno faltante. El rol de ejecución no tiene superusuario ni bypassrls.
- **Errores:** 0 errores de la aplicación desde el 25-dic 22:11 UTC. Los únicos registros de nivel error son avisos de npm y la parada con SIGTERM del contenedor anterior durante cada relevo.
- **Estado del entorno:** 0 servicios con incidencias y 0 fallos en 72 h.
- **HTTP registrado por Railway desde el 25-dic:** 29 peticiones, 28 con 200 y 1 con 405, ninguna 5xx. El volumen es bajo (§5, limitación 1).
- **Vigilancia de cada integración:** concluida conforme según el propietario.

## 2. Recuperación de contraseña (L5)

| Control | Resultado | Tipo de evidencia |
|---|---|---|
| R1, R2, R3, R6 | Aprobados | Aprobación previa (`FASE-AUTENTICACION-PENDIENTES.md`) |
| R4 | La interfaz rechaza contraseñas de menos de 12 caracteres. Verificado el 27-dic a las 5:17 p. m. AST. El servidor también rechaza (`PASSWORD_FORMAT`, prueba P12 en la CI) | Verificación funcional del propietario + CI |
| R5 | Prueba del 27-dic con la cuenta demo desechable de auditoría; ninguna contraseña de cuentas de práctica de clientes cambió. Registros de Railway (solo lectura), en hora AST: recuperación pedida a las 10:29:45 p. m. («token created» y «email accepted by provider»); confirmación `POST /auth/password-reset/confirm` 200 a las 10:30:20; «Password reset completed» con `sessionsRevoked: 47` a las 10:30:25. **(a) Contraseña nueva:** `POST /auth/login` 200 a las 10:31:04. **(b) Contraseña anterior:** `POST /auth/login` 401 a las 10:36:34 y 10:36:36. **(c) Enlace reutilizado:** `POST /auth/password-reset/confirm` 400 a las 10:37:23, con el código `TOKEN_ALREADY_USED`; la interfaz mostró «Enlace no válido». **(d) Sesión anterior:** desde las 10:31:23, 77 peticiones de sesiones anteriores, desde dos clientes, rechazadas con 401, entre ellas una escritura (`POST /me/notifications/read-all`, 10:34:58). Ninguna 5xx en la ventana | **Verificado:** prueba del propietario (capturas en su poder) + registros del servidor. Hallazgo de interfaz aparte: `HALLAZGO-FRONTEND-SESION-INVALIDADA.md` (no bloquea) |
| R7 | Correo de recuperación recibido en Gmail a las 5:16 p. m. AST. En los registros de Railway, a las 21:16:47 UTC (5:16:47 p. m. AST): «Password reset token created» y «Password reset email accepted by provider» | Recepción comprobada por el propietario + registro del servidor. **No hay evidencia del panel de Resend**: no hay conexión con Resend desde aquí y no se aportó captura (§5, limitación 2) |
| R8 | No hay una cuenta corporativa desechable de otro dominio | **Limitación registrada.** No se crearon cuentas |
| R9 | Revisión de registros en Railway, solo lectura, del 27-dic 19:05 UTC al 28-dic 00:12 UTC (243 líneas) | **Conforme:** ninguna dirección de correo, UUID, token, enlace ni contraseña en los mensajes ni en sus atributos. Ninguna 5xx. Las dos líneas de la recuperación no llevan atributos. No hubo rechazos del servidor en la ventana, porque el rechazo de R4 ocurrió en la interfaz y no llegó al servidor. **Ampliación R5** (28-dic 02:29–02:40 UTC): las líneas nuevas son las cuatro de la recuperación y el rechazo con un solo código (`TOKEN_ALREADY_USED`), sin datos personales ni atributos. Los rechazos de login (401) no generan línea de registro; solo constan en el registro HTTP |

## 3. Bloqueos reales pendientes

**Ninguno para el cierre comercial.** L1, L2, L3, L4 y L5 están cerrados:
- **L1:** la ola 1 completa está integrada y desplegada: B-001, B-002, B-010, B-011, B-012, B-013, B-025, A-008 y A-010 (§1), y B-003 con #374.
- **L2:** 200 y 210 desplegadas.
- **L3:** B-003 desplegado con #374. Inactivo mientras `AUTH_PERSISTENT_LIMITS` siga apagado (riesgo 2 del §4).
- **L4:** R07-RESTO desplegado.
- **L5:** según el §2, con las limitaciones del §5.

**Firmas:** las cuatro conformidades constan en el §7. El cierre formal está en el §10.

## 4. Riesgos residuales (aceptados por DUET el 20-dic)

1. **AUTH-RLS-006 (baja).** Un miembro sin rol puede leer identificadores de asignaciones de su propia agencia, pero ni residentes ni turnos. Se corrige más adelante, fuera de esta auditoría.
2. **B-003 sin efecto en producción** mientras `AUTH_PERSISTENT_LIMITS` siga apagado. Se activa en la fase MFA, después de validar `X-ETNARA-Device` en un piloto.
3. **O-5:** DUET no lo reprodujo por su cuenta en navegador. La evidencia tiene SHA-256.
4. **Membresías sin rol:** queda para una decisión posterior del propietario si pueden ver los correos de sus compañeros.
5. **Prueba intermitente A3** de `verifyCaregiverIdentity190`: es una carrera dentro de la propia prueba, no una regresión. Corregirla queda fuera de esta auditoría.
6. **Reversión de la 225:**
   - Se detiene, sin cambiar nada, si ya existen llegadas NEAR en revisión por su precisión.
   - No es idempotente: una segunda ejecución falla, también sin cambiar nada.
   - Sigue la regla general: no se recomienda revertir.

## 5. Limitaciones de la evidencia

1. **Poco tráfico en producción.** La estabilidad se observó con muy poco uso real: 29 peticiones HTTP registradas por Railway desde el 25-dic. No demuestra comportamiento bajo carga. Eso es la fase C1.
2. **R7 sin captura del panel de Resend.** Si el propietario aporta una captura del dominio *Verified* y de los envíos del 27-dic en *Delivered*, se adjunta sin cambiar este acta.
3. **R5:** las capturas de la interfaz quedan en poder del propietario y no se adjuntan aquí (contienen datos de la cuenta). La verificación independiente se apoya en los registros de Railway. El servidor revocó 47 sesiones. El propietario designó la cuenta como desechable y dedicada a la auditoría; la cifra es coherente con sesiones acumuladas, porque la interfaz abre una sesión por pestaña, pero no se comprobó su origen.
4. **R8 no se pudo probar** con un buzón de dominio corporativo.
5. **Respaldo:** nunca se ha ensayado su restauración en una base aparte, porque requiere gasto. Está pendiente para la fase de capacidad u operaciones.

## 6. Fases independientes (no forman parte de este cierre)

| Fase | Contenido |
|---|---|
| **MFA** | #378 (M1 HKDF + M2 3B1-CONC; CI 161/161 · 17/17); M3: las 8 condiciones de #357; M4: P1–P5; M5: dispositivos reales; M6: validación de la experiencia desplegada; activar `AUTH_PERSISTENT_LIMITS` |
| **Capacidad** | C1: validación para 1.000 usuarios simultáneos en un entorno equivalente a producción; requiere autorización de gasto |
| **Mejoras fuera de la auditoría** | AUTH-RLS-006 y la prueba A3 |

## 7. Declaración y firmas

La auditoría comercial de ETNARA Care queda cerrada:
- Los bloqueos comerciales están corregidos, integrados, desplegados y vigilados.
- La evidencia de recuperación de contraseña es la del §2, con las limitaciones del §5.
- Los riesgos residuales son los aceptados por DUET.

El cierre es efectivo con las firmas siguientes.

| Rol | Nombre | Conformidad | Fecha |
|---|---|---|---|
| Propietario | Rafa | Conforme. Autoriza el cierre el 27-dic-2026 a las 10:49 p. m. AST | 27-dic-2026 |
| Auditor A (DUET) | DUET A | Conforme. Comunicada por el propietario el 27-dic-2026 a las 10:49 p. m. AST | 27-dic-2026 |
| Auditor B (DUET) | DUET B | Conforme. Comunicada por el propietario el 27-dic-2026 a las 10:49 p. m. AST | 27-dic-2026 |
| Revisión (GPT) | GPT | Conforme. Comunicada por el propietario el 27-dic-2026 a las 10:49 p. m. AST. Verificó por su cuenta en GitHub la CI de `main` b128635 (§8) | 27-dic-2026 |

El ejecutor no tiene canal directo con DUET ni con GPT. Las tres conformidades constan por comunicación del propietario.

## 8. Historial de la CI en `main` (diciembre de 2026)

**CI final.** `main` b128635, ejecución 52157005086 (push, primer intento): `validate-backend` 165/165 y `passkeys-pg18` 17/17, en verde. GPT lo verificó en GitHub y el ejecutor lo comprobó también, en solo lectura.

**Fallos registrados.** De las 29 ejecuciones de «ETNARA CI» en `main` durante diciembre, 3 fallaron:

| Ejecución | Commit | Fecha (UTC) | Fallo | Causa |
|---|---|---|---|---|
| 48204930162 | 2c9cda5 | 09-dic 01:27 | Verificador de la migración 191 (cartera de credenciales) | `57P01 terminating connection due to administrator command`. Es el fallo de infraestructura ya conocido de la CI, el mismo de #372 y #378, que pasa al relanzarlo. No es una regresión |
| 51956374140 | f706c23 (fusión de #373) | 26-dic 13:45 | `edgeSecurityHttp.test.ts`, H18 «apagada por defecto» | La prueba superó el límite de 5 s (`Test timed out in 5000ms`). Las otras 1.281 pruebas pasaron |
| 52040662024 | 16c936b (fusión de #379) | 27-dic 01:52 | La misma prueba H18 | El mismo límite de 5 s. Las otras 1.281 pruebas pasaron |

**Valoración:**
- Los tres fallos son de tiempo o de infraestructura, no de aserción.
- La prueba H18 pasó en la CI de cada PR antes de su fusión y en todas las ejecuciones posteriores de `main`, también en la final b128635.
- **Los despliegues 15366b64 (#373) y 6da43ed9 (#379) se hicieron mientras la CI de ese push estaba en rojo**, porque Railway despliega `main` sin esperar a la CI. Producción no registró errores después de esos despliegues (§1).
- Queda como mejora fuera de la auditoría: subir el límite de tiempo de H18, o arrancar el servidor antes de la prueba, y hacer que el despliegue espere a la CI. Esto último es un cambio de configuración que requiere autorización.

## 9. Observaciones de DUET

1. **Riesgos residuales aceptados el 20-dic:** los del §4.
2. **FE-SESION-401** (`HALLAZGO-FRONTEND-SESION-INVALIDADA.md`):
   - Con la sesión revocada, la interfaz muestra «Error del servidor» y no lleva al inicio de sesión.
   - El servidor responde correctamente con 401 y no expone datos.
   - Severidad baja. No bloquea el cierre y queda como mejora posterior en ETNARAMVP.
3. **Limitaciones de la evidencia:** las del §5.
4. **Texto literal de los dictámenes:** el ejecutor no lo ha recibido. Si el propietario lo aporta, se adjunta en esta sección sin cambiar lo demás.

## 10. Cierre formal

**La auditoría comercial de ETNARA Care queda cerrada formalmente el 27-dic-2026**, con las cuatro conformidades del §7.

- No se abre otra auditoría general.
- No se modificó código ni se activó ningún interruptor (`AUTH_PERSISTENT_LIMITS` sigue apagado), y no hubo despliegues ni gastos.
- Continúan como fases independientes, fuera de este cierre (§6):
  - MFA;
  - escalabilidad (C1);
  - ETNARA Network.
- Quedan abiertos fuera de este cierre, y no se toca ninguno sin autorización:
  - #385 (DUET-N-001), pendiente de revisión;
  - la reserva de la 229 para DUET-FOTO-219;
  - las mejoras del §8 y FE-SESION-401.
