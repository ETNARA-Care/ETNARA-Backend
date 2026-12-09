<!--
Plantilla de PR del ESDS v1.0.0-propuesta — PROPUESTA, NO VIGENTE.
Se trasladará a .github/pull_request_template.md solo con autorización expresa.
-->

## Qué cambia y por qué

<!-- Una o dos frases. Enlace a la decisión o tarea que lo autoriza (TRA-1). -->

## Nivel de riesgo ESDS

- [ ] R0 · Trivial   - [ ] R1 · Bajo   - [ ] R2 · Medio   - [ ] R3 · Alto

Justificación (una línea):

Requisitos ESDS tocados (códigos, p. ej. AIS-5, CAR-3, ARC-1):

## Evidencia

<!-- Comandos ejecutados y resultado. Solo cuenta lo ejecutado. -->

- Pruebas:
- Aislamiento con dos organizaciones (R2+):
- Control negativo: la prueba falla sin la corrección (R2+):
- Concurrencia (si hay «comprobar y después actuar»):
- Rollback de migración (si aplica):
- Revisión independiente (R2 ligera, R3 completa): dictamen y revisor

## Definición de terminado

- [ ] CI en verde y diff revisado: sin cambios ajenos ni secretos
- [ ] Ningún control rebajado para pasar pruebas (PRO-2)
- [ ] Interruptores nuevos apagados; bloqueantes de activación listados (PRO-3)
- [ ] Riesgos residuales escritos (R2+)
- [ ] Respaldo previsto según el protocolo por riesgo (R2+, si hay migración)
- [ ] Registro de estado del repositorio actualizado

## Autorizaciones

- [ ] No fusionar ni desplegar sin autorización expresa de Rafa
- [ ] R3: quien escribió el cambio no lo aprueba (PRO-1)
