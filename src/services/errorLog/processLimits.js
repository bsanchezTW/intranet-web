const fs = require("node:fs");
const v8 = require("node:v8");

/**
 * Memoria del proceso y topes que le impone el servidor, leídos de /proc.
 * Fuera de Linux, o si el hosting oculta /proc, los datos faltan y ya.
 */

const KB_PER_MB = 1024;
const MB = 1024 * 1024;

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function parseStatus(text) {
  const mb = (key) => {
    const found = new RegExp(`^${key}:\\s+(\\d+) kB`, "m").exec(text);
    return found ? Math.round(Number(found[1]) / KB_PER_MB) : null;
  };
  return { rss: mb("VmRSS"), peak: mb("VmHWM"), virtual: mb("VmSize"), data: mb("VmData") };
}

function parseLimits(text) {
  const soft = (name) => {
    const found = new RegExp(`^${name}\\s+(\\S+)`, "m").exec(text);
    return found ? found[1] : null;
  };
  const inMb = (value) => (value && /^\d+$/.test(value) ? `${Math.round(Number(value) / MB)} MB` : value);
  return {
    virtual: inMb(soft("Max address space")),
    data: inMb(soft("Max data size")),
    rss: inMb(soft("Max resident set")),
    processes: soft("Max processes"),
    files: soft("Max open files"),
  };
}

function processMemory() {
  return parseStatus(readText("/proc/self/status"));
}

/** Tope del cgroup (contenedor de la cuenta), si lo hay. */
function cgroupLimit() {
  const bytes = typeof process.constrainedMemory === "function" ? process.constrainedMemory() : 0;
  // Sin tope, el kernel informa 0 o un número enorme.
  return bytes > 0 && bytes < 2 ** 50 ? `${Math.round(bytes / MB)} MB` : "sin tope";
}

function describeLimits({
  limits = parseLimits(readText("/proc/self/limits")),
  memory = processMemory(),
  cgroup = cgroupLimit(),
  heapMb = Math.round(v8.getHeapStatistics().heap_size_limit / MB),
} = {}) {
  const show = (value) => (value == null ? "?" : value);
  return [
    `memoria virtual ${show(memory.virtual)} MB (tope ${show(limits.virtual)})`,
    `datos ${show(memory.data)} MB (tope ${show(limits.data)})`,
    `residente ${show(memory.rss)} MB (tope ${show(limits.rss)})`,
    `cgroup ${cgroup}`,
    `heap de Node hasta ${heapMb} MB`,
    `procesos ${show(limits.processes)}`,
    `archivos ${show(limits.files)}`,
  ].join("; ");
}

module.exports = { describeLimits, processMemory, parseLimits, parseStatus };
