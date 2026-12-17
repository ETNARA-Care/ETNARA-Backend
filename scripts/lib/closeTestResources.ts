/**
 * Recursos de prueba de los verificadores de Wallet (191, 192, 193): arranque de S3 local (moto) con detección de
 * puertos ocupados, y cierre determinista de conexiones, procesos y bases ficticias, también cuando una prueba falla.
 *
 * Causa raíz del fallo intermitente original (job PostgreSQL 18 de la CI): en pg-pool 3.x, `pool.end()` resuelve en
 * cuanto ha PEDIDO el cierre de cada cliente inactivo (`_remove` llama a `client.end()` sin esperarlo). Si el
 * `DROP DATABASE … WITH (FORCE)` llega antes de que el servidor procese esa despedida, PostgreSQL termina el backend
 * (FATAL 57P01); el cliente, todavía con el escuchador de inactividad del pool, reemite el error en el pool, y un pool
 * sin manejador de `error` tumba el proceso. Nada aquí reintenta ni oculta errores: se espera a que cada recurso
 * esté de verdad cerrado, y cualquier fallo del cierre se informa y hace fallar el verificador.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, request, type Server } from "node:http";
import { createServer as createNetServer } from "node:net";
import type pg from "pg";

/** fetch nativo capturado al cargar el módulo: los verificadores sustituyen globalThis.fetch después. */
const nativeFetch = globalThis.fetch;

/** Rechaza con un mensaje explícito si la promesa no se resuelve antes del plazo. No resuelve en silencio. */
export async function withDeadline<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`Plazo de ${ms} ms agotado: ${what}`)), ms); });
  try { return await Promise.race([promise, deadline]); } finally { clearTimeout(timer); }
}

/**
 * Termina el pool y espera el evento `remove` de cada cliente (emitido cuando su conexión ya cerró). Todos los
 * clientes deben haber terminado de conectar antes (en estos verificadores cada conexión se espera).
 */
export async function endPoolFully(pool: pg.Pool): Promise<void> {
  const pending = pool.totalCount;
  let removed = 0;
  const closed = new Promise<void>((resolve) => {
    if (pending === 0) { resolve(); return; }
    pool.on("remove", () => { removed += 1; if (removed >= pending) resolve(); });
  });
  await pool.end();
  await closed;
}

/** Cierra un servidor HTTP de prueba (incluidas las conexiones keep-alive) y espera a que termine. */
export async function closeHttpServer(server: Server): Promise<void> {
  if (!server.listening) return;
  const closed = new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  server.closeAllConnections();
  await closed;
}

/** Detiene un proceso hijo y espera a que salga. */
export async function stopChildProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  child.kill();
  await exited;
}

/** Falla con un mensaje explícito si el puerto ya está en uso (p. ej., un moto huérfano de otra ejecución). */
export async function assertPortFree(port: number, host = "127.0.0.1"): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", (err: NodeJS.ErrnoException) => reject(err.code === "EADDRINUSE"
      ? new Error(`El puerto ${host}:${port} ya está en uso (¿un proceso de otra ejecución?). Libéralo o elige otro con WALLET_TEST_S3_PORT.`)
      : err));
    probe.listen(port, host, () => probe.close(() => resolve()));
  });
}

/**
 * Arranca moto (S3 local) en un puerto que debe estar libre y espera a que responda. Falla si el proceso sale antes
 * de estar listo o si el que responde no es el proceso arrancado.
 */
export async function startLocalS3(port: number, python = process.env.PHOTO_TEST_PYTHON ?? "python3"): Promise<{ child: ChildProcess; endpoint: string; log: () => string }> {
  await assertPortFree(port);
  const out: string[] = [];
  const child = spawn(python, ["-m", "moto.server", "-H", "127.0.0.1", "-p", String(port)], { stdio: ["ignore", "pipe", "pipe"] });
  child.stdout?.on("data", (d) => out.push(String(d)));
  child.stderr?.on("data", (d) => out.push(String(d)));
  const endpoint = `http://127.0.0.1:${port}`;
  const log = () => out.join("").slice(-800);
  // Listo solo cuando el PROPIO proceso anuncia que escucha en ese puerto y además responde: si otro proceso ocupara
  // el puerto entre la comprobación y el arranque, moto no podría enlazarlo, saldría y se detecta aquí.
  const ownReadyLine = `Running on ${endpoint}`;
  for (let i = 0; ; i++) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`S3 local (moto) salió antes de estar listo: ${log()}`);
    if (out.join("").includes(ownReadyLine)) {
      try { await nativeFetch(endpoint); break; } catch { /* aún no acepta conexiones */ }
    }
    if (i >= 360) { await stopChildProcess(child); throw new Error(`S3 local (moto) no arrancó: ${log()}`); }
    await new Promise((r) => setTimeout(r, 250));
  }
  if (child.exitCode !== null || child.signalCode !== null) throw new Error(`S3 local (moto) salió tras arrancar en el puerto ${port}: ${log()}`);
  return { child, endpoint, log };
}

/**
 * Proxy de prueba delante de moto. Reenvía todo sin cambios; cuando se arma con `holdNext(n, size)`, las n
 * próximas respuestas GET 200 de ese tamaño envían su primer fragmento y se detienen en el origen hasta `release()`.
 * Así la transmisión del backend queda activa de forma comprobable (sin esperas fijas): `held` se resuelve cuando
 * las n están retenidas.
 */
export async function startS3HoldProxy(target: string): Promise<{
  endpoint: string; server: Server;
  holdNext: (n: number, size: number) => { held: Promise<void>; release: () => void };
}> {
  const t = new URL(target);
  let armed: { left: number; size: number; heldCount: number; n: number; onHeld: () => void; released: Promise<void> } | null = null;
  const server = createServer((req, res) => {
    const headers = { ...req.headers }; delete headers.expect;
    const upstream = request({ host: t.hostname, port: t.port, method: req.method, path: req.url, headers }, (upRes) => {
      res.writeHead(upRes.statusCode ?? 502, upRes.headers);
      const a = armed;
      if (!a || a.left <= 0 || req.method !== "GET" || upRes.statusCode !== 200 || Number(upRes.headers["content-length"]) !== a.size) {
        upRes.pipe(res); return;
      }
      a.left -= 1;
      upRes.once("data", (first: Buffer) => {
        upRes.pause();
        res.write(first);
        a.heldCount += 1;
        if (a.heldCount === a.n) a.onHeld();
        void a.released.then(() => { upRes.pipe(res); upRes.resume(); });
      });
    });
    upstream.on("error", (err) => { if (!res.headersSent) { res.writeHead(502); res.end(String(err)); } else res.destroy(err); });
    res.on("close", () => { if (!res.writableFinished) upstream.destroy(); });
    req.pipe(upstream);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;
  return {
    endpoint: `http://127.0.0.1:${port}`, server,
    holdNext(n: number, size: number) {
      let release!: () => void; const released = new Promise<void>((r) => { release = r; });
      let onHeld!: () => void; const held = new Promise<void>((r) => { onHeld = r; });
      armed = { left: n, size, heldCount: 0, n, onHeld, released };
      return { held, release: () => { armed = null; release(); } };
    },
  };
}

/** Escribe en la salida sin lanzar: si la salida ya no existe, el código de salida sigue informando el fallo. */
function report(msg: string): void {
  try { process.stdout.write(`${msg}\n`); } catch { /* salida cerrada */ }
}

type Phase = "conexiones" | "procesos" | "bases";
const PHASES: Phase[] = ["conexiones", "procesos", "bases"];

/**
 * Registro de limpieza: cada recurso se registra al crearse. `run()` cierra por fases (conexiones → procesos →
 * bases ficticias), en orden inverso de creación dentro de cada fase, con plazo por paso. Se ejecuta una sola vez,
 * tanto al terminar bien como cuando una prueba lanza o hay un error no capturado; si algún cierre falla, `run()` lo
 * informa y lanza.
 */
export class TestCleanup {
  private readonly steps: { phase: Phase; name: string; fn: () => Promise<void> }[] = [];
  private static readonly MAX_EXTRA_REPORTS = 10;
  private running: Promise<void> | null = null;
  private failing = false;
  private extraReports = 0;
  add(phase: Phase, name: string, fn: () => Promise<void>): void { this.steps.push({ phase, name, fn }); }
  /** Una sola limpieza: las llamadas posteriores esperan la misma (no la cortan ni la repiten). */
  run(stepTimeoutMs = 60_000): Promise<void> {
    this.running ??= this.runSteps(stepTimeoutMs);
    return this.running;
  }
  /**
   * Camino de fallo: informa el error, completa la limpieza y sale con código 1. Si llegan más errores mientras tanto
   * (p. ej., promesas en curso que se rechazan al cerrar el servidor), se informan (como mucho MAX_EXTRA_REPORTS) y
   * esperan la misma limpieza; nunca vuelven a lanzar la limpieza ni a salir por su cuenta.
   */
  async failAndExit(error: unknown): Promise<never> {
    process.exitCode = 1;
    if (this.failing) {
      if (this.extraReports < TestCleanup.MAX_EXTRA_REPORTS) { this.extraReports += 1; report(`FATAL (adicional) ${(error as Error)?.stack ?? String(error)}`); }
      await this.run().catch(() => undefined);
      return new Promise<never>(() => undefined);
    }
    this.failing = true;
    report(`FATAL ${(error as Error)?.stack ?? String(error)}`);
    await this.run().catch((c) => report((c as Error).message));
    process.exit(1);
  }
  /** Salida del camino normal: si ya empezó un fallo (error no capturado o señal), el código es 1 aunque las pruebas pasaran. */
  exit(code: number): never {
    process.exit(this.failing ? 1 : code);
  }
  /**
   * Lleva errores no capturados y señales de interrupción al mismo camino de fallo, para no dejar recursos huérfanos.
   * Un error al escribir en la salida (p. ej., EPIPE si el lector de la tubería ya no existe) no es un fallo de la
   * prueba: no se puede informar por esa salida y no debe volver a entrar en el camino de fallo (evita un bucle).
   */
  installProcessHandlers(): void {
    for (const stream of [process.stdout, process.stderr]) stream.on("error", () => undefined);
    process.on("unhandledRejection", (e) => { void this.failAndExit(e); });
    process.on("uncaughtException", (e) => { void this.failAndExit(e); });
    for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => { void this.failAndExit(new Error(`Interrumpido por ${sig}`)); });
  }
  private async runSteps(stepTimeoutMs: number): Promise<void> {
    const errors: string[] = [];
    for (const phase of PHASES) {
      for (const s of this.steps.filter((x) => x.phase === phase).reverse()) {
        try { await withDeadline(s.fn(), stepTimeoutMs, `cierre de ${s.name}`); } catch (e) { errors.push(`${s.name}: ${(e as Error).message}`); }
      }
    }
    if (errors.length) throw new Error(`Fallo en la limpieza de recursos de prueba: ${errors.join(" | ")}`);
  }
}
