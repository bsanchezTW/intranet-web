// Reducción de las fotos de eventos antes de guardarlas.
//
// Las fotos llegan tal cual salen de la cámara o el teléfono (4-10 MB,
// 4000-6000 px). En Storage solo hace falta una copia que se vea bien a
// pantalla completa: se guarda con el lado mayor en MAX_EDGE y JPEG a
// JPEG_QUALITY, normalmente 0,4-0,9 MB. La orientación EXIF se aplica al
// leer (@napi-rs/canvas la respeta), así que la copia queda derecha aunque
// pierda los metadatos.

const path = require("node:path");

const MAX_EDGE = 2560;
const JPEG_QUALITY = 82;
// GIF puede ser animado y SVG no es mapa de bits: se guardan como vienen.
const REDUCIBLE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".bmp", ".avif"]);

function isReducible(fileName) {
  return REDUCIBLE_EXTENSIONS.has(path.extname(String(fileName || "")).toLowerCase());
}

/** "IMG 0001.HEIC.png" → "IMG 0001.HEIC.jpg" */
function jpegName(fileName) {
  const name = String(fileName || "foto");
  const ext = path.extname(name);
  return `${ext ? name.slice(0, -ext.length) : name}.jpg`;
}

function targetSize(width, height, maxEdge = MAX_EDGE) {
  const scale = Math.min(1, maxEdge / width, maxEdge / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scaled: scale < 1,
  };
}

async function renderReduced(buffer, { maxEdge = MAX_EDGE, quality = JPEG_QUALITY } = {}) {
  const { loadImage, createCanvas } = require("@napi-rs/canvas");
  const image = await loadImage(buffer);
  if (!image.width || !image.height) throw new Error("La imagen no tiene dimensiones.");
  const { width, height } = targetSize(image.width, image.height, maxEdge);
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff"; // las transparencias de un PNG quedan sobre blanco
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, 0, 0, width, height);
  return canvas.toBuffer("image/jpeg", quality);
}

/**
 * Devuelve { buffer, fileName } con la foto reducida en JPEG, o null si no
 * corresponde (formato no reducible) o no conviene (la copia no pesa menos).
 */
async function reduce(buffer, fileName, deps = {}) {
  if (!isReducible(fileName) || !buffer?.length) return null;
  const render = deps.render || renderReduced;
  const reduced = await render(buffer);
  if (!reduced?.length || reduced.length >= buffer.length) return null;
  return { buffer: reduced, fileName: jpegName(fileName) };
}

module.exports = {
  MAX_EDGE,
  JPEG_QUALITY,
  isReducible,
  jpegName,
  targetSize,
  renderReduced,
  reduce,
};
