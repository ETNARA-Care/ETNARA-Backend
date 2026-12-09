# Instrucciones para agentes — ETNARA-Backend (ETNARA Care · backend)

> **ESDS v1.0.0-propuesta — PROPUESTA, NO VIGENTE.** Este archivo prepara la incorporación del ETNARA Secure
> Development Standard. Hasta que Rafa lo apruebe de forma expresa, **siguen rigiendo sin cambios** las reglas
> propias de este repositorio indicadas abajo. Nada de este archivo las rebaja.

## Reglas vigentes de este repositorio (leer primero)

- `AGENTS.md`: reglas no negociables, flujo de trabajo, migraciones, Hogares y validación por roles. **Sigue vigente.**
- Protocolo obligatorio de seguridad v1 (aprobado el 8-dic-2026): `docs/security/PROTOCOLO_SEGURIDAD.md`
  (en revisión en el PR #336). Es el anexo de verificación de ESDS y prevalece donde sea más estricto.
- Respaldo y despliegue por riesgo: `docs/operations/backup-recovery-rollforward.md`.
- Documentos de seguridad en `docs/security/` y estado en `docs/AGENT_STATE.md`.

## ESDS (cuando se apruebe)

- Estándar: `docs/esds/ESDS.md` · versión `1.0.0-propuesta` · SHA-256 `f779b5ae8598c64caf17c1c823e2f5df4729f3f001173acf67dfd74737c357e5`
- Fuente canónica única: Proyecto «ETNARA Service Agent» en claude.ai, `claude/ESDS/ESDS_v1.0.0-propuesta.md`.
  No edites la copia de este repositorio: se reemplaza entera desde la fuente canónica en un PR propio.
- Plantilla de PR propuesta: `docs/esds/PLANTILLA_PR.md`.

Una vez vigente:

1. Clasifica cada cambio como R0, R1, R2 o R3 (ESDS §4) y dilo en el plan y en el PR.
2. Cumple los requisitos del nivel (§6) y la definición de terminado (§7).
3. R2–R3: prueba con dos organizaciones, con el rol real de la app, con cuerpos válidos y con control negativo.
4. R3: pruebas adversariales y revisión independiente completa.
5. Vulnerabilidad crítica o alta confirmada: avisa a Rafa de inmediato (§8).

## Prohibiciones (ESDS §5; coinciden con instrucciones ya dadas por Rafa)

- Nadie aprueba su propio cambio R3 (PRO-1).
- Prohibido reducir controles, pruebas, líneas base o permisos para que algo pase (PRO-2).
- Prohibido activar interruptores, envíos reales, purgas o funciones sensibles sin autorización expresa (PRO-3).
- Nunca fusionar, desplegar, migrar en producción, rotar credenciales ni cambiar visibilidad o configuración sin
  autorización expresa de Rafa.
- No tocar ramas, archivos ni PR que esté trabajando otra sesión sin coordinación.

## Propio de este repositorio

- Network (Perfil Profesional, Wallet, Ofertas de trabajo), Hogares, SmartMatch, Finanzas y Facturación viven aquí:
  sus cambios aplican ESDS como cualquier otro.
- Care y Network son productos independientes: Network nunca da acceso indirecto a funciones de Care (AIS-6).
