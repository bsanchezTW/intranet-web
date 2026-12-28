/**
 * Cierre del proceso: deja escrito por qué terminó y no corta a medias lo que
 * se está respondiendo.
 *
 * Si el proceso muere con peticiones en curso, Passenger responde a cada una
 * «Incomplete response received from application» (502), también a quienes no
 * causaron el fallo. Aquí, ante una excepción no capturada o un apagado:
 *
 *   1. Se deja de aceptar conexiones. Passenger lo nota en la siguiente y
 *      manda esa petición a otro proceso.
 *   2. Las respuestas en curso tienen drainMs para terminar.
 *   3. Se registra el motivo en <schema>.app_errors (scope "proceso").
 *   4. El proceso termina siempre: tras una excepción no capturada su estado
 *      no es fiable y no se sigue atendiendo con él.
 *
 * Un SIGKILL (el hosting, por memoria) no se puede interceptar: lo informa
 * el proceso siguiente con lo que quedó en la caja negra (blackBox.js).
 *
 *   SELECT at, pid, level, message, uptime_s, rss_mb FROM peru.app_errors
 *   WHERE scope = 'proceso' ORDER BY at DESC;
 */

const DEFAULTS = Object.freeze({ drainMs: 5000, recordMs: 3000 });
const IDLE_SWEEP_MS = 100;

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Resuelve cuando no quedan respuestas en curso. */
function drain(server) {
  return new Promise((resolve) => {
    if (!server || !server.listening) {
      resolve();
      return;
    }
    // Una conexión keep-alive queda ociosa al terminar su respuesta y
    // retendría el cierre hasta keepAliveTimeout.
    const sweep = setInterval(() => server.closeIdleConnections(), IDLE_SWEEP_MS);
    server.close(() => {
      clearInterval(sweep);
      resolve();
    });
  });
}

function createProcessLifecycle({
  errorLog,
  blackBox = null,
  exit = (code) => process.exit(code),
  options = {},
} = {}) {
  const cfg = { ...DEFAULTS, ...options };
  let server = null;
  let closing = false;

  async function close(entry, code) {
    closing = true;
    try {
      if (blackBox) blackBox.markClosing(entry.message);
      const [, recorded] = await Promise.all([
        Promise.race([drain(server), wait(cfg.drainMs)]),
        Promise.race([errorLog.recordFinal({ scope: "proceso", ...entry }), wait(cfg.recordMs)]),
      ]);
      if (blackBox && recorded === true) blackBox.remove();
    } catch (err) {
      console.error("[proceso] fallo al cerrar:", err);
    } finally {
      exit(code);
    }
  }

  function onUncaught(err) {
    // Directo a la consola: si la base no responde, es el único rastro.
    console.error("[proceso] excepción no capturada:", err);
    if (closing) return undefined;
    const message = err && err.message ? err.message : String(err);
    return close(
      {
        level: "error",
        message: `proceso caído: ${message}`,
        code: err && err.code != null ? String(err.code) : null,
        stack: err && err.stack ? err.stack : null,
      },
      1,
    );
  }

  function onShutdown(reason) {
    if (closing) {
      // Segundo Ctrl+C: no esperar más.
      if (reason === "SIGINT") exit(130);
      return undefined;
    }
    return close({ level: "info", message: `proceso cerrado: ${reason}` }, 0);
  }

  /** Engancha los eventos. Sólo con el servidor escuchando, no en los tests. */
  function attach(httpServer, { proc = process, passenger = null } = {}) {
    server = httpServer;
    proc.on("uncaughtException", onUncaught);
    proc.on("SIGTERM", () => onShutdown("SIGTERM"));
    proc.on("SIGINT", () => onShutdown("SIGINT"));
    // Passenger no manda señal al reciclar: cierra stdin y su cargador emite
    // "exit". Con este oyente el cargador ya no sale solo; salimos nosotros.
    if (passenger && typeof passenger.on === "function") {
      passenger.on("exit", () => onShutdown("Passenger recicló el proceso"));
    }
  }

  return { attach, onUncaught, onShutdown };
}

module.exports = { createProcessLifecycle, DEFAULTS };
