# Solicitud de dictamen independiente definitivo a DUET (auditores A y B) · 24-dic-2026

Rafa la reenvía a DUET y a GPT. La base de la solicitud es `EXPEDIENTE-UNICO-CIERRE-FINAL.md`.

## Qué se pide

1. **Integrado desde el acta `cdeb609`.** Confirmar que lo que ya está en `main` coincide con lo auditado:
   - #346, #371, #383, #370 + #359, #384 (#357 + C-L1 de #380) y #374.
   - Frontend: #358.
   - La comprobación: el diff funcional de cada PR integrado es idéntico al aprobado.
2. **#378 (M1 + M2).** Se piden tres cosas:
   - Dictamen sobre su cabeza `f1de182`. Su diff funcional contra `main` es idéntico al auditado `677e645`.
   - Confirmar que 3B1-CONC es la carrera corregida: liberar la reserva solo si el hash y `updated_at` siguen siendo los suyos.
   - Indicar la severidad de que los códigos de recuperación sigan con SHA-256 sin clave.
3. **Clasificación de lo abierto.** Confirmar o corregir la tabla del §4 del expediente, que separa lo que impide el cierre de la auditoría de lo que solo impide activar MFA o afirmar una capacidad.
4. **Criterio de cierre final.** Lo que proponemos:
   - los 6 PR de L1 y L4 integrados y desplegados, con su CI oficial y los K de solo lectura;
   - las evidencias de L5 aportadas por el propietario;
   - el dictamen de DUET.

   Las fases de MFA (M1–M6) y de capacidad (C1) se cierran por separado, sin reabrir la auditoría.

## Qué no se pide

- Una auditoría nueva.
- Volver a probar componentes que no cambiaron.
