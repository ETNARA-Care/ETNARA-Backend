/**
 * Cloudflare Turnstile: verificación en el servidor (obligatoria para el autorregistro de cuidadores).
 * Falla cerrada: sin llave, sin respuesta válida o con error de red, el resultado es «no verificado».
 * Nunca registra el token, la llave ni la dirección de la persona.
 */
const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export async function verifyTurnstile(secret: string | undefined, token: string | undefined, remoteIp?: string): Promise<boolean> {
  if (!secret || !token) return false;
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (remoteIp) body.set("remoteip", remoteIp);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(VERIFY_URL, { method: "POST", body, signal: controller.signal });
      if (!res.ok) return false;
      const result = (await res.json()) as { success?: unknown };
      return result.success === true;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
}
