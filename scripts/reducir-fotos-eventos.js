#!/usr/bin/env node
/**
 * Reduce las fotos de eventos que ya están en Supabase Storage.
 *
 * Desde diciembre de 2026 la intranet guarda las fotos nuevas reducidas
 * (lado mayor 2560 px, JPEG). Las subidas antes quedaron tal como salieron
 * de la cámara (~4,6 MB cada una). Este script las reemplaza por la versión
 * reducida EN LA MISMA RUTA, así que portadas, enlaces y miniaturas siguen
 * funcionando sin tocar la base. Solo procesa .jpg/.jpeg de
 * eventos/<slug>/ (no las miniaturas thumbs/) de más de --min-mb.
 *
 * El reemplazo no se puede deshacer: la foto en resolución completa se pierde.
 * Sin --confirmar solo descarga, calcula y muestra cuánto se ahorraría:
 *
 *   node scripts/reducir-fotos-eventos.js
 *   node scripts/reducir-fotos-eventos.js --pais=PE --evento=aniversario-2025
 *
 * Para reemplazar de verdad:
 *
 *   node scripts/reducir-fotos-eventos.js --confirmar
 *
 * Opciones:
 *   --pais=CL|PE      bucket del país; por defecto COUNTRY o CL
 *   --evento=<slug>   solo ese evento
 *   --min-mb=<n>      solo fotos de más de n MB (por defecto 1)
 *   --confirmar       reemplaza; sin esto es una simulación
 */

const path = require("node:path");
const dotenv = require("dotenv");

const ROOT = path.join(__dirname, "..");
const JPEG_EXTENSIONS = new Set([".jpg", ".jpeg"]);

function parseArgs(argv) {
  const args = { confirmar: false, pais: "", evento: "", minMb: 1 };
  for (const arg of argv.slice(2)) {
    if (arg === "--confirmar") args.confirmar = true;
    else if (arg === "--dry-run") args.confirmar = false;
    else if (arg.startsWith("--pais=")) args.pais = arg.slice(7).trim().toUpperCase();
    else if (arg.startsWith("--evento=")) args.evento = arg.slice(9).trim();
    else if (arg.startsWith("--min-mb=")) args.minMb = Number(arg.slice(9));
    else if (arg === "--help" || arg === "-h") args.help = true;
    else throw new Error(`Opción desconocida: ${arg} (usa --help)`);
  }
  if (!Number.isFinite(args.minMb) || args.minMb < 0) throw new Error("--min-mb tiene que ser un número");
  return args;
}

function formatBytes(bytes) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

/**
 * Fotos a reducir: JPEG directamente en eventos/<slug>/ y más pesadas que minBytes.
 * @param {Array<{relativePath: string, size?: number}>} files
 */
function planReduction(files, { minBytes = 1024 * 1024, evento = "" } = {}) {
  return files.filter((file) => {
    const parts = String(file.relativePath || "").split("/");
    if (parts.length !== 3 || parts[0] !== "eventos" || !parts[1] || !parts[2]) return false;
    if (evento && parts[1] !== evento) return false;
    if (!JPEG_EXTENSIONS.has(path.extname(parts[2]).toLowerCase())) return false;
    return (file.size || 0) > minBytes;
  });
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    console.log(require("node:fs").readFileSync(__filename, "utf8").split("*/")[0]);
    return;
  }
  if (args.pais && !["CL", "PE"].includes(args.pais)) throw new Error("--pais tiene que ser CL o PE");

  dotenv.config({ path: path.join(ROOT, ".env"), quiet: true });
  dotenv.config({ path: path.join(ROOT, ".env.local"), quiet: true });

  const { defaultStorageBucketForCountry } = require("../src/config/supabaseProjects");
  process.env.COUNTRY = args.pais || process.env.COUNTRY || "CL";
  const bucket = defaultStorageBucketForCountry(process.env.COUNTRY);
  process.env.SUPABASE_STORAGE_BUCKET = bucket;

  const { getStorageConfig } = require("../src/config/storage");
  const { createSupabaseStorageService } = require("../src/services/supabaseStorageService");
  const { renderReduced } = require("../src/services/media/eventPhotoReduce");
  const { createClient } = require("@supabase/supabase-js");

  const config = getStorageConfig();
  const storage = createSupabaseStorageService({ config: { ...config, bucket } });
  const client = createClient(config.url, config.key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const files = await storage.listFilesRecursive(args.evento ? `eventos/${args.evento}` : "eventos");
  const todo = planReduction(files, { minBytes: args.minMb * 1024 * 1024, evento: args.evento });
  const before = todo.reduce((s, f) => s + (f.size || 0), 0);
  console.log(`Bucket ${bucket}: ${todo.length} fotos de más de ${args.minMb} MB, ${formatBytes(before)}.`);
  if (!todo.length) return;

  let after = 0;
  let replaced = 0;
  let skipped = 0;
  for (const [i, file] of todo.entries()) {
    const label = `  [${i + 1}/${todo.length}] ${file.relativePath}`;
    try {
      const { data, error } = await client.storage.from(bucket).download(file.relativePath);
      if (error) throw error;
      const source = Buffer.from(await data.arrayBuffer());
      const reduced = await renderReduced(source);
      if (reduced.length >= source.length) {
        after += source.length;
        skipped += 1;
        console.log(`${label}: ya está liviana, se deja`);
        continue;
      }
      after += reduced.length;
      if (args.confirmar) {
        const { error: upErr } = await client.storage.from(bucket).upload(file.relativePath, reduced, {
          contentType: "image/jpeg",
          upsert: true,
          cacheControl: "604800",
        });
        if (upErr) throw upErr;
        replaced += 1;
      }
      console.log(`${label}: ${formatBytes(source.length)} → ${formatBytes(reduced.length)}`);
    } catch (err) {
      after += file.size || 0;
      skipped += 1;
      console.log(`${label}: ERROR ${err.message || err}`);
    }
  }

  console.log(`Total: ${formatBytes(before)} → ${formatBytes(after)} (ahorro ${formatBytes(before - after)}).`);
  if (args.confirmar) {
    console.log(`Listo. ${replaced} reemplazadas, ${skipped} sin cambios.`);
    console.log("La caché de disco de la intranet (/content) puede servir la versión anterior hasta reiniciar la app.");
  } else {
    console.log("Simulación: no se reemplazó nada. Agrega --confirmar para reemplazar.");
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}

module.exports = { planReduction, parseArgs };
