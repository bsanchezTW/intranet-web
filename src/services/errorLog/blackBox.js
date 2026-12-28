/**
 * Caja negra: qué hacía un proceso que murió sin poder avisar.
 *
 * Un SIGKILL del hosting o el aborto de V8 al quedarse sin memoria no pasan
 * por JavaScript: no hay cómo registrarlos desde el propio proceso. Por eso
 * cada uno mantiene un archivo local con su última memoria y las peticiones
 * en curso, y el siguiente que arranca lee los de procesos ya muertos y los
 * pasa a <schema>.app_errors (scope "proceso"). Un cierre registrado
 * (processLifecycle) borra el suyo: si queda, es que nadie avisó.
 *
 * No se usa process.report: en un fallo fatal escribe las variables de
 * entorno, con las claves, aunque excludeEnv esté activo, y con un tope de
 * memoria impuesto desde fuera ni siquiera llega a generarse.
 *
 * Aquí sólo van memoria, método y ruta sin query. Se escribe sobre un archivo
 * ya abierto y sin fsync: cuesta microsegundos y sobrevive a la muerte del
 * proceso (no a la del servidor).
 */

const fs = require("node:fs");
const path = require("node:path");
const { processMemory } = require("./processLimits");

const DEFAULT_DIR = path.join(__dirname, "..", "..", "..", "logs", "procesos");
const FILE_BYTES = 4096;
const MAX_ROUTES = 5;
const BEAT_MS = 1000;
// Un pid reutilizado por otro programa parece vivo: decide el latido.
const STALE_MS = 60 * 1000;

/** Ruta sin query y con los tramos largos (firmas, tokens) recortados. */
function safeRoute(req) {
  const pathname = String(req.originalUrl || req.url || "").split("?")[0];
  const masked = pathname
    .split("/")
    .map((part) => (part.length > 24 ? `${part.slice(0, 6)}…` : part))
    .join("/");
  return `${req.method} ${masked.slice(0, 120)}`;
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

function describeDeath(state) {
  const seconds = Math.max(0, Math.round((state.at - state.startedAt) / 1000));
  const memory = state.memory || {};
  const routes = Array.isArray(state.routes) ? state.routes : [];
  const active = routes.map((r) => `${r.route} (${((state.at - r.since) / 1000).toFixed(1)} s)`);
  const more = state.active > routes.length ? ` y ${state.active - routes.length} más` : "";
  return [
    `proceso muerto sin cierre: pid ${state.pid}, versión ${state.version}, vivió ${seconds} s`,
    `última señal ${new Date(state.at).toISOString()}`,
    `memoria residente ${memory.rss} MB (máx. ${memory.peak}), datos ${memory.data} MB, virtual ${memory.virtual} MB`,
    `atendió ${state.served} peticiones`,
    active.length ? `en curso: ${active.join(", ")}${more}` : "sin peticiones en curso",
    ...(state.closing ? [`se estaba cerrando: ${state.closing}`] : []),
  ].join("; ");
}

function createBlackBox({
  country,
  version,
  dir = DEFAULT_DIR,
  pid = process.pid,
  now = () => Date.now(),
  memory = processMemory,
  alive = isAlive,
} = {}) {
  const prefix = `${country}-`;
  const file = path.join(dir, `${prefix}${pid}.json`);
  const active = new Map();
  let nextId = 0;
  let served = 0;
  let startedAt = 0;
  let closing = null;
  let lastMemory = null;
  let fd = null;
  let timer = null;

  function write() {
    if (fd === null) return;
    const routes = [...active.values()].slice(0, MAX_ROUTES);
    const state = {
      pid, version, startedAt, at: now(), served, closing, memory: lastMemory, active: active.size, routes,
    };
    // Largo fijo: así una escritura corta no deja restos de la anterior.
    const block = Buffer.alloc(FILE_BYTES, " ");
    block.write(JSON.stringify(state));
    try {
      fs.writeSync(fd, block, 0, FILE_BYTES, 0);
    } catch (err) {
      stop();
      console.warn(`[proceso] caja negra desactivada: ${err.message}`);
    }
  }

  function beat() {
    lastMemory = memory();
    write();
  }

  function start() {
    if (fd !== null) return;
    startedAt = now();
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fd = fs.openSync(file, "w", 0o600);
    } catch (err) {
      console.warn(`[proceso] sin caja negra: ${err.message}`);
      return;
    }
    beat();
    timer = setInterval(beat, BEAT_MS);
    timer.unref();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ya no se usa.
      }
    }
    fd = null;
  }

  /** Deja anotado el motivo por si el registro en la base no alcanza. */
  function markClosing(reason) {
    closing = String(reason).slice(0, 300);
    write();
  }

  /** El cierre quedó en la base: el archivo sobra. */
  function remove() {
    stop();
    fs.rmSync(file, { force: true });
  }

  function middleware(req, res, next) {
    if (fd === null) return next();
    const id = (nextId += 1);
    active.set(id, { route: safeRoute(req), since: now() });
    write();
    res.once("close", () => {
      active.delete(id);
      served += 1;
      write();
    });
    return next();
  }

  /** Pasa al registro los archivos de procesos de este país ya muertos. */
  async function collect(record) {
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch {
      return 0;
    }
    let found = 0;
    for (const name of names) {
      if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;
      const deadPid = Number(name.slice(prefix.length, -".json".length));
      const source = path.join(dir, name);
      const claimed = `${source}.${pid}`;
      try {
        if (deadPid === pid) continue;
        const idle = now() - fs.statSync(source).mtimeMs;
        if (alive(deadPid) && idle < STALE_MS) continue;
        // Renombrar es atómico: si arrancan dos a la vez, sólo uno lo toma.
        fs.renameSync(source, claimed);
        const state = JSON.parse(fs.readFileSync(claimed, "utf8"));
        const saved = await record({ level: "error", scope: "proceso", message: describeDeath(state) });
        // Sin base, vuelve a su nombre para el próximo arranque.
        if (saved) fs.rmSync(claimed, { force: true });
        else fs.renameSync(claimed, source);
        if (saved) found += 1;
      } catch (err) {
        if (err.code !== "ENOENT") {
          console.warn(`[proceso] no se pudo leer ${name}: ${err.message}`);
          fs.rmSync(claimed, { force: true });
        }
      }
    }
    return found;
  }

  return { start, stop, remove, markClosing, middleware, collect, file };
}

module.exports = { createBlackBox, describeDeath, safeRoute };
