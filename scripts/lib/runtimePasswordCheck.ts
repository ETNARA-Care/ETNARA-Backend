/**
 * Comprobación de la contraseña de app_runtime SIN revelarla (auditoría 8-dic-2026, punto 8).
 * Devuelve solo booleanos: nunca el valor, fragmentos, longitud exacta ni huella.
 *  - placeholder: es la contraseña de ejemplo de la migración 017 o un marcador (CHANGE_ME, REPLACE_ME, …). El
 *    bootstrap se niega a aplicarla.
 *  - strong: al menos 24 caracteres y 10 distintos (p. ej. `openssl rand -hex 24`). Solo informativo, para no romper
 *    un despliegue existente; una contraseña débil se informa en el registro para rotarla con autorización.
 */
const PLACEHOLDERS = /^(change_?me.*|replace_?me.*|placeholder|password|contrase(ñ|n)a|secret|example|test|app_runtime)$/i;

export function runtimePasswordCheck(value: string): { placeholder: boolean; strong: boolean } {
  const v = String(value ?? "");
  const placeholder = v.length === 0 || v === "CHANGE_ME_IN_DEPLOYMENT" || PLACEHOLDERS.test(v.trim()) || /CHANGE_ME|REPLACE_ME/i.test(v);
  const strong = !placeholder && v.length >= 24 && new Set(v).size >= 10;
  return { placeholder, strong };
}
