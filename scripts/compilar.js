#!/usr/bin/env node
/**
 * Compila los componentes React de src/client a src/public/js/compilado.
 *
 *   npm run build            compila una vez (minificado, para producción)
 *   npm run build:watch      recompila al guardar (para desarrollo)
 *   npm run build:check      falla si lo compilado no corresponde a las fuentes
 *
 * Lo compilado se versiona en git: el despliegue (git archive → zip → cPanel)
 * no corre este paso, y el servidor no necesita React ni esbuild para
 * funcionar. Cada archivo lleva en su primera línea la huella de las fuentes
 * con que se generó; test/client-build.test.js la compara para que no se
 * publique un JS viejo.
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const FUENTES = path.join(ROOT, "src", "client");
const SALIDA = path.join(ROOT, "src", "public", "js", "compilado");

/** Un archivo compilado por cada pantalla que usa React. */
const ENTRADAS = {
  "gastos-form": path.join(FUENTES, "gastos", "index.jsx"),
};

const PREFIJO_HUELLA = "/* Generado por scripts/compilar.js desde src/client. No editar. huella:";

function archivosDe(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? archivosDe(full) : [full];
  });
}

function versionDe(paquete) {
  return require(path.join(ROOT, "node_modules", paquete, "package.json")).version;
}

/**
 * Huella de todo lo que determina el JS compilado: las fuentes (con saltos de
 * línea normalizados, para que no cambie entre Windows y Linux), este script
 * y las versiones de React y esbuild.
 */
function huellaFuentes() {
  const hash = crypto.createHash("sha256");
  for (const file of archivosDe(FUENTES).sort()) {
    const relativo = path.relative(FUENTES, file).split(path.sep).join("/");
    const contenido = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    hash.update(relativo + "\0" + contenido + "\0");
  }
  // Las opciones de compilación de este archivo también cambian el resultado.
  hash.update(fs.readFileSync(__filename, "utf8").replace(/\r\n/g, "\n") + "\0");
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8"));
  for (const paquete of ["react", "react-dom", "scheduler", "esbuild"]) {
    const entrada = lock.packages && lock.packages["node_modules/" + paquete];
    hash.update(paquete + "@" + (entrada ? entrada.version : "?") + "\0");
  }
  return hash.digest("hex").slice(0, 16);
}

/** La huella con que se generó cada archivo compilado, o null si falta. */
function huellasCompiladas() {
  const out = {};
  for (const nombre of Object.keys(ENTRADAS)) {
    const archivo = path.join(SALIDA, nombre + ".js");
    if (!fs.existsSync(archivo)) {
      out[nombre] = null;
      continue;
    }
    const primera = fs.readFileSync(archivo, "utf8").split("\n", 1)[0];
    const m = primera.startsWith(PREFIJO_HUELLA) ? /huella:([0-9a-f]+)/.exec(primera) : null;
    out[nombre] = m ? m[1] : null;
  }
  return out;
}

function opciones(huella, { minificar }) {
  return {
    entryPoints: ENTRADAS,
    outdir: SALIDA,
    bundle: true,
    format: "iife",
    target: ["es2020"],
    jsx: "automatic",
    // jsconfig.json (del editor) dice "jsx": "react" y esbuild lo leería por
    // encima de la opción anterior; aquí manda el runtime automático.
    tsconfigRaw: { compilerOptions: { jsx: "react-jsx" } },
    minify: minificar,
    sourcemap: minificar ? false : "inline",
    legalComments: "eof",
    charset: "utf8",
    define: { "process.env.NODE_ENV": JSON.stringify(minificar ? "production" : "development") },
    banner: { js: `${PREFIJO_HUELLA}${huella} */` },
    logLevel: "info",
  };
}

async function compilar() {
  const esbuild = require("esbuild");
  await esbuild.build(opciones(huellaFuentes(), { minificar: true }));
}

/**
 * Modo desarrollo: recompila al guardar, sin minificar y con mapa de fuentes.
 * Lo generado así no se debe commitear: antes de hacerlo, `npm run build`.
 */
async function vigilar() {
  const esbuild = require("esbuild");
  const ctx = await esbuild.context(opciones("desarrollo", { minificar: false }));
  await ctx.watch();
  console.log("[compilar] vigilando src/client… (Ctrl+C para salir; antes de commitear, npm run build)");
}

function comprobar() {
  const esperada = huellaFuentes();
  const viejas = Object.entries(huellasCompiladas()).filter(([, h]) => h !== esperada);
  if (viejas.length) {
    console.error(
      `[compilar] Desactualizado: ${viejas.map(([n]) => n).join(", ")}. Corre npm run build y commitea el resultado.`,
    );
    process.exit(1);
  }
  console.log("[compilar] Lo compilado corresponde a las fuentes.");
}

module.exports = { huellaFuentes, huellasCompiladas, ENTRADAS, SALIDA };

if (require.main === module) {
  const modo = process.argv[2];
  const tarea = modo === "--watch" ? vigilar : modo === "--check" ? comprobar : compilar;
  Promise.resolve(tarea()).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
