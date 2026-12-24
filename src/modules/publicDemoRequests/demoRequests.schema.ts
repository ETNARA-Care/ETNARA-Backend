import { z } from "zod";

/**
 * Formulario público del sitio etnaracare.com (docs en ETNARA-Website: docs/formulario-backend.md).
 * Las listas son las del formulario publicado; si el sitio cambia una opción, hay que cambiarla aquí.
 * Estricto: un campo desconocido es un rechazo, para que el contrato no crezca sin revisión.
 */
export const TEAM_SIZES = ["Solo yo", "1 a 10", "11 a 20", "Más de 20"] as const;
export const ORGANIZATION_TYPES = [
  "Cuidador independiente",
  "Agencia de cuido en el hogar",
  "Hogar o égida de adultos mayores",
  "Centro de día para adultos",
  "Ambos",
] as const;

/** Sin caracteres de control (saltos de línea incluidos): estos campos van en el asunto o en una línea del aviso. */
const singleLine = (max: number) =>
  z.string().trim().min(1).max(max).refine((v) => !/[\u0000-\u001f\u007f]/.test(v), "CONTROL_CHARACTERS");

export const demoRequestSchema = z
  .object({
    nombre: singleLine(120),
    agencia: singleLine(160),
    telefono: singleLine(30),
    email: z.string().trim().max(254).email().optional(),
    empleados: z.enum(TEAM_SIZES),
    tipo: z.enum(ORGANIZATION_TYPES),
    plan: singleLine(60).optional(),
    // El mensaje admite saltos de línea y tabuladores, pero ningún otro carácter de control.
    mensaje: z.string().trim().min(1).max(1000).refine((v) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v), "CONTROL_CHARACTERS").optional(),
    fundadora: z.boolean().optional().default(false),
    // Campo trampa: un visitante real lo deja vacío. Se acepta cualquier texto corto para poder descartar en silencio.
    sitio: z.string().max(200).optional().default(""),
  })
  .strict();

export type DemoRequestInput = z.infer<typeof demoRequestSchema>;
