#!/usr/bin/env node
/**
 * Borra las copias sobrantes de las imágenes de LinkedIn en Supabase Storage.
 *
 * Hasta diciembre de 2026 el feed de LinkedIn del inicio volvía a subir las
 * imágenes de sus tres publicaciones en cada ronda (cada 15 min, en cada
 * proceso), siempre con un nombre nuevo: miles de copias en linkedin_posts/
 * (~2 GB). Desde el arreglo cada publicación tiene una sola imagen, en una
 * ruta fija. Este script deja solo las imágenes que usa la tabla
 * linkedin_posts del país y borra el resto.
 *
 * Correrlo DESPUÉS de desplegar el arreglo: con el código anterior en
 * producción siguen apareciendo copias nuevas. Por las dudas no toca
 * archivos de la última hora.
 *
 * Sin --confirmar solo muestra lo que borraría y cuánto espacio libera:
 *
 *   node scripts/limpiar-linkedin-storage.js
 *   node scripts/limpiar-linkedin-storage.js --pais=PE
 *
 * Para borrar de verdad:
 *
 *   node scripts/limpiar-linkedin-storage.js --confirmar
 *
 * Opciones:
 *   --pais=CL|PE   país (bucket y tabla linkedin_posts); por defecto COUNTRY o CL
 *   --confirmar    borra; sin esto es una simulación
 */

const path = require("node:path");
const dotenv = require("dotenv");

const ROOT = path.join(__dirname, "..");
const BATCH_SIZE = 500;
const RECENT_MS = 60 * 60 * 1000;

function parseArgs(argv) {
  const args = { confirmar: false, pais: "" };
  for (const arg of argv.slice(2)) {
    if (arg === "--confirmar") args.confirmar = true;
    else if (arg === "--dry-run") args.confirmar = false;
    else if (arg.startsWith("--pais=")) args.pais = arg.slice("--pais=".length).trim().toUpperCase();
    else if (arg === "--help" || arg === "-h") args.help = true;
    else throw new Error(`Opción desconocida: ${arg} (usa --help)`);
  }
  return args;
}

function formatBytes(bytes) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

/** "/content/linkedin_posts/a%20b.jpg" → "linkedin_posts/a b.jpg" (o "" si no es del Storage). */
function storedPathFromUrl(url) {
  const value = String(url || "");
  if (!value.startsWith("/content/")) return "";
  try {
    return decodeURIComponent(value.slice("/content/".length));
  } catch {
    return "";
  }
}

/**
 * Qué se borra: todo linkedin_posts/ menos lo que usa la tabla y lo reciente.
 * @param {Array<{relativePath: string, size?: number, created_at?: Date|null}>} files
 * @param {Set<string>} keep
 */
function planDeletion(files, keep, now = Date.now()) {
  return files.filter((file) => {
    if (keep.has(file.relativePath)) return false;
    const created = file.created_at instanceof Date ? file.created_at.getTime() : 0;
    return !(created && now - created < RECENT_MS);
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

  const {
    defaultStorageBucketForCountry,
    applyCountryPoolerUser,
  } = require("../src/config/supabaseProjects");
  process.env.COUNTRY = args.pais || process.env.COUNTRY || "CL";
  const bucket = defaultStorageBucketForCountry(process.env.COUNTRY);
  process.env.SUPABASE_STORAGE_BUCKET = bucket;
  // Usuario de base del país (intranet_chile / intranet_peru), como scripts/dev.js:
  // con el del .env tal cual, la conexión falla en local.
  applyCountryPoolerUser(process.env);

  const { getStorageConfig } = require("../src/config/storage");
  const { createSupabaseStorageService } = require("../src/services/supabaseStorageService");
  const { LINKEDIN_IMAGES_FOLDER } = require("../src/services/linkedinService");
  const db = require("../src/db");

  try {
    let rows = [];
    try {
      ({ rows } = await db.query("SELECT image_url FROM linkedin_posts"));
    } catch (err) {
      if (!db.isMissingRelationError(err)) throw err;
      console.log(`${process.env.COUNTRY} no tiene tabla linkedin_posts: no hay imágenes en uso.`);
    }
    const keep = new Set(rows.map((r) => storedPathFromUrl(r.image_url)).filter(Boolean));

    const storage = createSupabaseStorageService({ config: { ...getStorageConfig(), bucket } });
    const files = await storage.listFilesRecursive(LINKEDIN_IMAGES_FOLDER);
    const toDelete = planDeletion(files, keep);
    const total = files.reduce((s, f) => s + (f.size || 0), 0);
    const freed = toDelete.reduce((s, f) => s + (f.size || 0), 0);

    console.log(`Bucket ${bucket}, carpeta ${LINKEDIN_IMAGES_FOLDER}/: ${files.length} archivos, ${formatBytes(total)}.`);
    console.log(`En uso por linkedin_posts: ${keep.size}${[...keep].map((k) => `\n  ${k}`).join("")}`);
    console.log(`A borrar: ${toDelete.length} archivos, ${formatBytes(freed)}.`);

    if (!toDelete.length) return;
    if (!args.confirmar) {
      console.log("Simulación: no se borró nada. Agrega --confirmar para borrar.");
      return;
    }

    const { createClient } = require("@supabase/supabase-js");
    const config = getStorageConfig();
    const client = createClient(config.url, config.key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    let deleted = 0;
    const paths = toDelete.map((f) => f.relativePath);
    for (let i = 0; i < paths.length; i += BATCH_SIZE) {
      const batch = paths.slice(i, i + BATCH_SIZE);
      const { data, error } = await client.storage.from(bucket).remove(batch);
      if (error) throw error;
      deleted += Array.isArray(data) ? data.length : batch.length;
      console.log(`  ${deleted}/${paths.length} borrados`);
    }
    console.log(`Listo. ${deleted} archivos borrados, ~${formatBytes(freed)} liberados.`);
  } finally {
    await db.pool.end().catch(() => {});
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}

module.exports = { planDeletion, storedPathFromUrl };
