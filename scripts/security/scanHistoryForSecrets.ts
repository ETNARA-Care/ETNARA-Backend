/**
 * Análisis automatizado de secretos en TODO el historial de Git (auditoría 8-dic-2026, punto 10).
 * Sin herramientas externas: recorre `git log --all -p` y busca claves con forma real (Stripe, OpenAI, Anthropic,
 * AWS, GitHub, Slack, Google, Resend, Mapbox secreto, claves privadas y URLs de Postgres con contraseña hacia hosts
 * alojados). Nunca imprime el secreto: solo commit corto, archivo y el tipo de clave.
 *   npx tsx scripts/security/scanHistoryForSecrets.ts      (requiere un clon con historial: fetch-depth 0)
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export const SECRET_PATTERNS: Array<[string, RegExp]> = [
  ["stripe", /\b(sk|rk)_live_[0-9a-zA-Z]{10,}/],
  ["openai", /\bsk-proj-[0-9A-Za-z_-]{20,}/],
  ["anthropic", /\bsk-ant-[0-9A-Za-z_-]{20,}/],
  ["aws", /\bAKIA[0-9A-Z]{16}\b/],
  ["github", /\b(ghp_[0-9A-Za-z]{30,}|github_pat_[0-9A-Za-z_]{30,}|gho_[0-9A-Za-z]{30,})/],
  ["slack", /\bxox[abprs]-[0-9A-Za-z-]{10,}/],
  ["google", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["resend", /\bre_[0-9A-Za-z]{24,}\b/],
  ["mapbox-secret", /\bsk\.eyJ[0-9A-Za-z_-]{20,}/],
  ["private-key", /-----BEGIN (RSA |EC |OPENSSH |DSA |)PRIVATE KEY-----/],
  ["postgres-url-hosted", /postgres(ql)?:\/\/[^:\s"'`]+:[^@\s"'`$<{]{8,}@[^\s"'`/]*(rlwy\.net|railway\.app|supabase\.co|neon\.tech|amazonaws\.com)/],
];

/** Formas claramente ficticias que aparecen en pruebas (nunca un secreto real). */
const ALLOW = [/AKIAIOSFODNN7EXAMPLE/, /AKIAABCDEFGHIJKLMNOP/];

export function findSecrets(line: string): string[] {
  if (ALLOW.some((a) => a.test(line))) return [];
  return SECRET_PATTERNS.filter(([, re]) => re.test(line)).map(([name]) => name);
}

async function main() {
  const git = spawn("git", ["log", "--all", "-p", "--no-color", "--no-ext-diff", "--format=@@COMMIT %h"], { stdio: ["ignore", "pipe", "inherit"] });
  const rl = createInterface({ input: git.stdout, crlfDelay: Infinity });
  let commit = "", file = "", commits = 0;
  const hits = new Set<string>();
  for await (const line of rl) {
    if (line.startsWith("@@COMMIT ")) { commit = line.slice(9); commits++; continue; }
    if (line.startsWith("+++ b/")) { file = line.slice(6); continue; }
    if (!line.startsWith("+") || line.startsWith("+++")) continue;
    if (/\.(png|jpe?g|webp|pdf|zip|gz|woff2?|ico)$/i.test(file)) continue;
    for (const kind of findSecrets(line)) hits.add(`${commit} ${file} ${kind}`);
  }
  const code: number = await new Promise((r) => git.on("close", r));
  if (code !== 0) throw new Error(`git log terminó con ${code}`);
  if (commits < 2) throw new Error("Historial incompleto: clona con fetch-depth 0");
  if (hits.size) {
    console.log(`SECRET_SCAN FAIL ${hits.size} hallazgo(s) en ${commits} commits (valores ocultos):`);
    for (const h of hits) console.log(`- ${h}`);
    process.exit(1);
  }
  console.log(`SECRET_SCAN PASS ${commits} commits revisados, 0 hallazgos`);
}

if (process.argv[1]?.endsWith("scanHistoryForSecrets.ts")) main().catch((e) => { console.error(e); process.exit(1); });
