/** Lector mínimo de los pasos del workflow (nombre, env y run) para las pruebas; evita una dependencia de YAML. */
export interface Step { name: string; env: Record<string, string>; run: string }
export function parse(text: string): Step[] {
  const steps: Step[] = [];
  const lines = text.split("\n");
  let cur: Step | null = null;
  let mode: "none" | "env" | "run" = "none";
  let runIndent = 0;
  for (const raw of lines) {
    const step = /^ {6}- name: (.*)$/.exec(raw);
    if (step) { cur = { name: step[1], env: {}, run: "" }; steps.push(cur); mode = "none"; continue; }
    if (!cur) continue;
    if (/^ {8}env:\s*$/.test(raw)) { mode = "env"; continue; }
    const runInline = /^ {8}run: (?!\|)(.*)$/.exec(raw);
    if (runInline) { cur.run = runInline[1]; mode = "none"; continue; }
    if (/^ {8}run: \|\s*$/.test(raw)) { mode = "run"; runIndent = 10; continue; }
    if (mode === "env") {
      const kv = /^ {10}([A-Z0-9_]+):\s*"?([^"#]*?)"?\s*(#.*)?$/.exec(raw);
      if (kv) { cur.env[kv[1]] = kv[2]; continue; }
      if (/^ {8}\S/.test(raw)) mode = "none";
    }
    if (mode === "run") {
      if (raw.startsWith(" ".repeat(runIndent)) || raw.trim() === "") { cur.run += raw.slice(runIndent) + "\n"; continue; }
      mode = "none";
    }
  }
  return steps;
}
