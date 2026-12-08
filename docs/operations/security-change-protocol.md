# Cambios de seguridad sin migración: clasificación por impacto real y vuelta atrás verificable

Complementa el protocolo de respaldos proporcional al riesgo (`backup-recovery-rollforward.md` §9), que clasifica los
PR **con migración**. Aquí se clasifican los PR **sin migración** que cambian controles de seguridad (subidas, entrega
de documentos, autenticación, sesiones, arranque, CI). Propuesto el 8-dic-2026; vale cuando Rafa lo apruebe. Cada paso
que toca producción sigue requiriendo su autorización expresa.

## 1. Niveles por impacto real

| Nivel | Cuándo | Requisitos antes del merge |
|---|---|---|
| **Sin impacto en producción** | Solo pruebas, CI, documentación o `.gitignore` | CI en verde |
| **Bajo** | Código que no cambia autenticación, sesiones, permisos, arranque ni lo que se acepta o entrega a usuarios | CI en verde; despliegue anterior anotado (ID y commit); seguimiento de 30 min |
| **Medio** | Cambia qué se acepta o se entrega (subidas, descargas, cabeceras), autenticación, sesiones, contraseñas, el `preDeploy`/bootstrap o controles de aceptación | Todo lo de bajo **más** ensayo de vuelta atrás (§2) en local con la base del CI, verificación ligera del archivado PITR (§9.4) justo antes del merge y prueba de humo posterior escrita en el PR |
| **Alto** | Reescribe datos sin migración (scripts de mantenimiento) o puede dejar sin acceso a cuentas existentes (p. ej. segundo factor obligatorio) | Se trata como una migración de nivel **alto** de §9.2, más un procedimiento de recuperación de acceso probado |

El PR indica nivel y justificación; prevalece la clasificación de Rafa.

## 2. Vuelta atrás verificable (código sin migración)

1. **Antes:** anotar el ID del despliegue vigente en Railway y su commit; confirmar en la lista de despliegues que figura «can roll back».
2. **Compatibilidad:** sin migración, el esquema no cambia, así que el código anterior funciona sobre la misma base. Para nivel medio se **ensaya**: con la base del CI después de ejecutar las pruebas del PR (datos creados por el código nuevo), se arranca el commit anterior y se repiten las pruebas de integración del área afectada; deben pasar.
3. **Después del merge:** `/health`, línea `DB_RUNTIME_ROLE` (app_runtime, sin BYPASSRLS), 0 respuestas 5xx nuevas en 30 min y la prueba de humo del PR.
4. **Si falla:** *Redeploy* del despliegue anotado en el paso 1 (o revertir el commit en `main`) y repetir el paso 3 sobre él. Se registra la evidencia en `AGENT_STATE`.
5. **Datos creados entre medias:** se documenta qué crea el código nuevo que el anterior debe seguir leyendo (p. ej. imágenes reescritas como JPEG: el código anterior las sirve igual).

## 3. Clasificación de los PR abiertos el 8-dic-2026

| PR | Nivel | Justificación |
|---|---|---|
| Backend #321 (subidas y entrega) | **Medio** | Cambia qué se acepta y cómo se entregan los documentos; no toca datos ni esquema; vuelta atrás = redesplegar |
| ETNARAMVP #326 (mensajes) | Bajo | Solo textos y el selector de archivos |
| Backend #322 (secretos y bootstrap) | **Medio** | Toca el `preDeploy`: si la contraseña de app_runtime fuera un marcador, el despliegue se detiene (falla cerrada) |
| ETNARAMVP #325, #327, #328; Backend #324, #325, #326, #327 | Sin impacto / bajo | CI, pruebas, `.gitignore` o una dependencia del frontend sin cambio de código (#327: bajo) |
| Segundo factor de ETNARA Central (por hacer) | **Alto** | Puede dejar sin acceso a la única cuenta de Central: exige migración y recuperación de acceso probada |
