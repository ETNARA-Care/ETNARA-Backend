/**
 * Cierre determinista de los recursos de un verificador antes de `DROP DATABASE … WITH (FORCE)`.
 *
 * Causa raíz del fallo intermitente de los verificadores de Wallet 191 y 192 (job PostgreSQL 18 de la CI):
 * en pg-pool 3.x, `pool.end()` resuelve en cuanto ha PEDIDO el cierre de cada cliente inactivo
 * (`_remove` llama a `client.end()` sin esperarlo). Si el `DROP DATABASE … WITH (FORCE)` llega antes de que
 * el servidor procese esa despedida, PostgreSQL termina el backend (FATAL 57P01, "terminating connection
 * due to administrator command"); el cliente, todavía con el escuchador de inactividad del pool, reemite
 * el error en el pool, y un pool sin manejador de `error` tumba el proceso ("Unhandled 'error' event on
 * BoundPool"). No es un reintento ni oculta errores: solo espera a que cada conexión esté de verdad cerrada.
 */
import type { ChildProcess } from "node:child_process";
import type { Server } from "node:http";
import type pg from "pg";

/** Termina el pool y espera el evento `remove` de cada cliente (emitido cuando su conexión ya cerró). */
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

/** Cierra el servidor HTTP de prueba (incluidas las conexiones keep-alive) y espera a que termine. */
export async function closeHttpServer(server: Server): Promise<void> {
  const closed = new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  server.closeAllConnections();
  await closed;
}

/** Detiene un proceso hijo (moto) y espera a que salga. */
export async function stopChildProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  child.kill();
  await exited;
}
