import { sql } from "kysely";
import { db } from "../../config/db.js";
import { idempotencyKeyFor, loadEmailConfig, postResendEmail, type EmailConfig, type EmailDeliveryResult } from "../email/email.service.js";
import type { DemoRequestInput } from "./demoRequests.schema.js";

/** Tope global de la base de datos (migración 228). */
export class DemoRequestsCapReached extends Error {
  constructor() { super("DEMO_REQUESTS_DAILY_CAP"); }
}

/** Guarda la solicitud y devuelve su id. La aplicación no puede leer la tabla: solo ejecutar esta función. */
export async function saveDemoRequest(input: DemoRequestInput): Promise<string> {
  try {
    const r = await sql<{ id: string }>`SELECT app_public_demo_request_create(
      ${input.nombre}, ${input.agencia}, ${input.telefono}, ${input.email ?? null}, ${input.empleados},
      ${input.tipo}, ${input.plan ?? null}, ${input.mensaje ?? null}, ${input.fundadora}) AS id`.execute(db);
    return r.rows[0].id;
  } catch (error) {
    if (error instanceof Error && error.message.includes("DEMO_REQUESTS_DAILY_CAP")) throw new DemoRequestsCapReached();
    throw error;
  }
}

function escapeHtml(text: string): string {
  const map: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return text.replace(/[&<>"']/g, (c) => map[c]);
}

/** Aviso interno para ETNARA. Todo lo que escribió el visitante va escapado; el asunto no lleva datos personales. */
export function renderDemoRequestNotice(input: DemoRequestInput): { subject: string; html: string } {
  const rows: Array<[string, string | undefined]> = [
    ["Nombre", input.nombre],
    ["Agencia u hogar", input.agencia],
    ["Teléfono", input.telefono],
    ["Correo", input.email],
    ["Cuidadores o empleados", input.empleados],
    ["Tipo", input.tipo],
    ["Plan de interés", input.plan],
    ["Programa de agencias fundadoras", input.fundadora ? "Sí, le interesa" : undefined],
    ["Mensaje", input.mensaje],
  ];
  const body = rows
    .filter((r): r is [string, string] => Boolean(r[1]))
    .map(([label, value]) => `<p><strong>${label}:</strong> ${escapeHtml(value).replace(/\n/g, "<br>")}</p>`)
    .join("\n");
  return {
    subject: "Nueva solicitud de demostración desde etnaracare.com",
    html: `<div style="font-family: Arial, sans-serif; max-width: 600px;">\n<h2>Nueva solicitud de demostración</h2>\n${body}\n<p style="color:#666;font-size:12px;">Enviada desde el formulario de etnaracare.com.</p>\n</div>`,
  };
}

const RETRY_DELAYS_MS = [0, 5_000, 30_000];

/**
 * Envía el aviso a ETNARA después de guardar. Hasta tres intentos con la misma clave de idempotencia (Resend no
 * duplica). Si ninguno sale, la solicitud sigue guardada con notified_at vacío, queda un error en el registro
 * con el id (sin nombre, teléfono, correo ni mensaje) y el reintento programado (demoRequests.worker.ts) insiste.
 */
export async function notifyDemoRequest(
  id: string,
  input: DemoRequestInput,
  recipient: string,
  deps: {
    config?: EmailConfig;
    send?: typeof postResendEmail;
    markNotified?: (id: string) => Promise<void>;
    sleep?: (ms: number) => Promise<void>;
    /** Esperas antes de cada intento. El reintento programado hace uno solo por pasada: [0]. */
    delays?: readonly number[];
  } = {},
): Promise<boolean> {
  const config = deps.config ?? loadEmailConfig();
  const send = deps.send ?? postResendEmail;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const markNotified = deps.markNotified ?? (async (rid: string) => { await sql`SELECT app_public_demo_request_mark_notified(${rid}::uuid)`.execute(db); });
  const mail = renderDemoRequestNotice(input);
  let last: EmailDeliveryResult | undefined;
  for (const delay of deps.delays ?? RETRY_DELAYS_MS) {
    if (delay) await sleep(delay);
    last = await send({ from: `${config.senderName} <${config.senderEmail}>`, to: recipient, subject: mail.subject, html: mail.html }, config, { idempotencyKey: idempotencyKeyFor("demo-request", id) });
    if (last.status === "sent") {
      await markNotified(id);
      return true;
    }
    if (last.outcome === "rejected" || last.outcome === "mismatch") break; // no cambiará reintentando
  }
  console.error("DEMO_REQUEST_NOTIFY_FAILED", { id, outcome: last?.outcome });
  return false;
}

interface UnnotifiedRow {
  id: string; contact_name: string; organization_name: string; phone: string; email: string | null; team_size: string;
  organization_type: string; plan_interest: string | null; message: string | null; founding_program: boolean;
}

/** Toma de la base las solicitudes que siguen sin avisar (la base limita cuántas, cuántas veces y hasta cuándo). */
export async function claimUnnotifiedDemoRequests(): Promise<Array<{ id: string; input: DemoRequestInput }>> {
  const r = await sql<UnnotifiedRow>`SELECT * FROM app_public_demo_request_claim_unnotified()`.execute(db);
  return r.rows.map((row) => ({
    id: row.id,
    input: {
      nombre: row.contact_name, agencia: row.organization_name, telefono: row.phone, email: row.email ?? undefined,
      empleados: row.team_size as DemoRequestInput["empleados"], tipo: row.organization_type as DemoRequestInput["tipo"],
      plan: row.plan_interest ?? undefined, mensaje: row.message ?? undefined, fundadora: row.founding_program, sitio: "",
    },
  }));
}
