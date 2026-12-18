# Paso 1 · Frontend (ETNARAMVP #343 y #344): evidencia para la revisión de GPT (13-dic-2026)

**Estado: preparado. Sin merge ni despliegue.** El merge en `main` de ETNARAMVP publica GitHub Pages automáticamente
(`deploy.yml`, `on: push: main`). Por eso cada merge es un despliegue y necesita la autorización D-11 de Rafa.

## 1. Actualización respecto a `main`

| PR | Rama | Commit | Detrás de `main` (0cad190) | Revisado por DUET |
|---|---|---|---|---|
| #343 | `claude/cf-fase0-endpoint-unico` | `00e4d08` | **0** commits; no hizo falta actualizar | Sí, el mismo commit (fila del canal principal en `06-EVIDENCIAS-CONSOLIDADAS.md`) |
| #344 | `claude/duet-b004-mfa-login` | `038f54d` | **0** commits; no hizo falta actualizar | Sí, el mismo commit (auditor A, conforme) |

Los dos están al día con `main`, así que no se reescribió nada. El alcance es exactamente el revisado.

## 2. Alcance (sin cambios respecto a DUET)

- **#343 (Cloudflare fase 0, H15):** 5 archivos.
  - `.env.production` y `.env.example` quedan solo con comentarios: antes apuntaban a backends retirados (`d460`, `b0b7`).
  - La única fuente de la URL es `VITE_API_URL` en `deploy.yml` y en la CI, ambas con el backend activo `…-2a3a`.
  - Dos pruebas nuevas en `tests/deployment-endpoint.test.mjs`, más la documentación.
  - No cambia ningún código de la aplicación.
- **#344 (B-004, pantallas de segundo factor):** 9 archivos.
  - `api/auth.ts`, `AuthProvider.tsx`, `MfaStep.tsx` y `LoginPage.tsx`, más las dos páginas de invitación.
  - Textos en español e inglés.
  - Prueba `tests/mfa-login-b004.test.mjs`.

## 3. Pruebas

- **CI oficial de GitHub:** `validate-frontend` en verde en los dos PR. Es el único control obligatorio de `main`.
  - #343: 12-dic 16:38 UTC.
  - #344: 12-dic 20:54 UTC.
- **Frontend combinado** (`main` + #343 + #344). Cierra R-08, que DUET no pudo ejecutar.
  - Se combinan sin conflictos.
  - Son los mismos pasos que la CI, con Node 22: `npm ci`, `typecheck`, `lint` y `npm test` (**637/637**), `build` con `VITE_API_URL` de producción, y `git diff --check`.
  - Todo correcto. Los avisos de `lint` son anteriores y están en `PlatformTowerPage.tsx`, un archivo que no se toca.
  - El bundle generado solo contiene el backend `…-2a3a` (1 aparición) y ningún backend retirado.

## 4. Compatibilidad con el backend desplegado (`main` 000af9c, despliegue 573ce4c4)

- **URL:** el frontend compila contra `etnara-care-backend-staging-production-2a3a.up.railway.app`, el dominio del
  servicio de Railway de hoy. #343 no cambia esa URL, solo quita las copias antiguas.
- **CORS:** el backend permite `https://etnara-care.github.io` en el código y `https://app.etnaracare.com` en
  `ALLOWED_ORIGIN`, según D-01 R5. Ningún PR cambia el origen.
- **Inicio de sesión:** el backend desplegado no tiene segundo factor. `/auth/login` responde
  `{ token, expiresAt, keepSignedIn }` (`auth.routes.ts:30`) y no aparece `mfaRequired` en `src/`.
- **Rutas nuevas:** ninguna página llama a las rutas de segundo factor (`/auth/mfa/*`, `/me/mfa*`) salvo después de
  recibir un desafío.

## 5. El segundo factor no interfiere mientras esté apagado

- `login()` solo entra en el paso del código si la respuesta trae `mfaRequired: true`. Si no, abre la sesión con
  `establishSession`, con los mismos datos que el código anterior.
- **Prueba ejecutada** con la función real del frontend:
  - con la forma exacta de la respuesta del backend desplegado, `isMfaChallenge(...)` devuelve `false`;
  - con un desafío, devuelve `true`.
- `MfaStep` solo se dibuja si `pendingMfa` existe, y `pendingMfa` solo se llena con un desafío.
- Las funciones de «mi segundo factor» (`/me/mfa…`) están definidas, pero **ninguna página las usa todavía**. No hay
  llamadas que darían 404 con el backend actual.
- En las páginas de invitación, el mensaje nuevo solo aparece con `MfaRequiredError`. Los demás errores conservan su
  mensaje.

## 6. Orden y procedimiento de reversión (uno por PR)

**Orden:** #343, comprobación, y después #344. Son dos ventanas separadas (D-03).

**Antes de cada merge:** CI en verde en el último commit de la rama.

- #344 se fusionará con `main` ya incluyendo #343. Tienen archivos distintos y no hay conflicto. Si GitHub pide
  actualizarla, se actualiza y se espera la CI.

**Comprobación después de cada merge (15 minutos):**

1. El workflow «Validate and deploy ETNARA V23 to GitHub Pages» termina en verde.
2. https://app.etnaracare.com carga y el inicio de sesión de una cuenta demo entra sin pedir código.
3. En los registros del backend, sin 5xx nuevos y sin `401` en bucle.

**Reversión de un PR** (por ejemplo, #344):

1. En GitHub: PR fusionado → **Revert**. Se crea un PR que deshace el merge (`git revert -m 1 <merge>`).
2. Esperar la CI (`validate-frontend`), aprobarlo y fusionarlo. Publica GitHub Pages con el frontend anterior.
3. Repetir la comprobación del punto 2.
4. Si GitHub Pages fallara al publicar: Actions → «Validate and deploy…» → **Run workflow** sobre `main` ya revertido.

**Notas sobre la reversión:**

- No hay migraciones, variables ni datos implicados, así que revertir no deja nada a medias.
- Revertir #343 vuelve a dejar las URLs antiguas en los `.env`, que no afectan a la publicación porque manda
  `deploy.yml`.
- Revertir #344 quita las pantallas de segundo factor, que con el backend actual nunca se muestran.

## 7. Pendiente

- Revisión de GPT de esta evidencia.
- Después, la autorización D-11 de Rafa por separado para #343 y para #344.

## 8. Despliegue de #343 (D-11 de Rafa, 13-dic 18:12 y 18:37 AST)

**Antes del merge:**

- Commit `00e4d08` con la aprobación de `rafaelvegafigueroa-eng` sobre ese mismo commit.
- `main` en `0cad190` y la rama sin atraso.
- `validate-frontend` en verde y `mergeable_state = clean`.
- Sin bypass.

**Merge:** `91fbd8a` (método merge, fijado al commit `00e4d08`), a las 22:37:32 UTC.

**Workflows del merge:**

- «ETNARA Frontend CI» en verde.
- «Validate and deploy ETNARA V23 to GitHub Pages» (run 49173589392) en verde:
  - compilación 22:38:43 UTC: 631/631 pruebas, con `VITE_API_URL` de producción `…-2a3a`, y paquete
    `index-BDFgBp2f.js`;
  - despliegue 22:38:55 UTC.

**Versión publicada:** `https://app.etnaracare.com/assets/index-BDFgBp2f.js` se sirve (JavaScript), así que la
versión de este merge está en línea.

**Vigilancia del backend, 22:37–22:53 UTC (16 minutos):**

- 0 peticiones HTTP, 0 errores 5xx y sin registros de error nuevos.
- No hubo tráfico: la prueba funcional desde el teléfono (inicio de sesión demo, navegación, recarga) **no había empezado
  todavía**. Queda pendiente y se documenta aquí al recibirla.

**Incidencias:** ninguna.

## 9. Cierre del #343

GPT revisó este documento (PDF de 5 páginas) y dio un dictamen **conforme con observaciones**. Rafa aceptó el cierre
funcional con las limitaciones documentadas en la sección 8: la prueba desde el teléfono no se registró durante la ventana
de vigilancia. Las observaciones anteriores se conservan.

## 10. Despliegue de #344 (D-11 de Rafa, 13-dic 21:27 y 21:58 AST)

**Antes del merge:**

- `main` estaba en `91fbd8a` (#343). La regla de `main` exige ramas al día (`strict`), así que la rama se actualizó con
  el botón de GitHub (`update-branch`). El commit resultante es `0c973c8`, un merge de `main` sin cambios propios.
- El diff del PR frente a `main` es **idéntico** al de `038f54d`, la versión revisada por DUET y GPT.
- `validate-frontend` en verde sobre `0c973c8` y `mergeable_state = clean`.
- Aprobación de `rafaelvegafigueroa-eng` sobre `0c973c8`. Sin bypass.

**Merge:** `fc36159` (método merge, fijado a `0c973c8`), a las 01:59:05 UTC del 14-dic.

**Workflows del merge:**

- «ETNARA Frontend CI» en verde.
- «Validate and deploy…» (run 49195301128) en verde:
  - compilación 01:59:56 UTC: 637/637 pruebas, con `VITE_API_URL` `…-2a3a`;
  - despliegue 02:00:10 UTC.

**Versión publicada:**

- `index-CuQRKRF-.js`, el **mismo nombre** que el paquete compilado en local el 13-dic sobre `main` + #343 + #344
  (sección 3). La compilación es reproducible: el contenido publicado es el que se probó.
- `https://app.etnaracare.com/assets/index-CuQRKRF-.js` se sirve.

**Inicio de sesión sin segundo factor:** el backend desplegado (573ce4c4, sin #345) no tiene rutas ni respuestas de
segundo factor. El frontend solo muestra el paso del código cuando recibe `mfaRequired: true`, comprobado con su propia
función en la sección 5. El inicio de sesión real lo confirma DUET (sección 11).

## 11. Pruebas funcionales delegadas en DUET (instrucciones)

**Alcance:** solo verificación de la versión publicada. No es una auditoría ni desarrollo. Se usan **solo cuentas de
demostración** (Casa Demo, Hogar Demo, práctica demo). Sin cambios de backend, variables ni segundo factor.

1. **Versión:** abrir `https://app.etnaracare.com`. En las herramientas de desarrollo (Red), confirmar que carga
   `assets/index-CuQRKRF-.js` y que las llamadas a la API van a `…-2a3a.up.railway.app`.
2. **Inicio de sesión sin código:** entrar con la administradora de Casa Demo. Debe entrar **sin pedir código**. Repetir
   con un cuidador demo y con un familiar demo.
3. **Organización seleccionada:** tras entrar, la organización activa es la esperada. Cambiar de organización si la
   cuenta tiene varias y confirmar que la pantalla se actualiza.
4. **Navegación:** Inicio, Turnos, Equipo, Mensajes y Ajustes, sin errores ni pantallas en blanco.
5. **Persistencia:** recargar en cada rol; sigue la sesión con la misma organización. En la app de la pantalla de inicio
   (PWA): cerrar y reabrir.
6. **Consola:** sin errores nuevos en rojo, en especial `MFA`, `401` en bucle o `CORS`. Anotar los avisos que ya
   existían.
7. **Invitaciones:** abrir un enlace de invitación demo ya usado o caducado; el mensaje de error es el de siempre, no el
   de «verificación en dos pasos».
8. **Escrituras automáticas:** anotar lo que las pruebas escriban por sí solas en producción (sesiones nuevas,
   `last_seen` de teléfonos con push, registros de auditoría de inicio de sesión). Son esperables; no se debe crear,
   editar ni borrar nada a propósito.
9. **Entregar:** resultado de cada punto (correcto / incidencia), capturas sin datos personales y la hora UTC.

**Si algo falla:** parar y avisar. La reversión del #344 está en la sección 6: botón **Revert** del PR, CI, aprobación y
merge.

## 12. Vigilancia posterior al despliegue de #344 (01:59–02:15 UTC, 16 minutos)

- **Backend** (despliegue 573ce4c4, sin cambios):
  - 0 peticiones HTTP, 0 errores 5xx y ningún registro de error nuevo;
  - 0 peticiones en la última hora.
  - No hay usuarios reales, así que sin la prueba de DUET no hubo tráfico que observar.
- **Frontend:** Pages publicado y paquete `index-CuQRKRF-.js` servido.
- **Incidencias:** ninguna.
- **Limitación (igual que en #343):** el inicio de sesión real, la organización seleccionada, la consola y la
  persistencia quedan para la prueba de DUET (sección 11).
