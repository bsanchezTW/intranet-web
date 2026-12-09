const { MODULES } = require("./catalog");
const { COUNTRY_CODES, getCurrentCountry } = require("../../config/country");
const { getFeatures, isFeatureEnabled } = require("../../config/features");

/**
 * Visibilidad de módulos por país: el superadmin oculta o muestra un módulo
 * entero en Chile, en Perú o en los dos (Gestión de Permisos → Visibilidad).
 *
 * Es una capa encima de config/features.js: la matriz dice qué módulos EXISTEN
 * en cada país (código, rutas y tablas); esto decide si se MUESTRAN. Sólo se
 * puede ocultar o volver a mostrar lo que existe: encender en un país un
 * módulo que no está construido para él sigue siendo un cambio de código.
 *
 * Un módulo oculto:
 *   - no da ningún permiso, ni al superadmin (resolver.can), así que
 *     desaparece de menús, inicio y botones, y sus rutas lo rechazan;
 *   - apaga su feature en las vistas y en requireFeature (404).
 * Las asignaciones de permisos no se tocan: al volver a mostrarlo, cada
 * persona recupera lo que tenía.
 *
 * Este archivo es puro (sin base): guarda la foto en memoria. La carga y el
 * guardado están en moduleVisibilityStore.js.
 */

/** Sin estos nadie podría entrar a la intranet. */
const ALWAYS_VISIBLE = Object.freeze(["inicio", "perfil"]);

/** país → Set de módulos ocultos. */
let hiddenByCountry = new Map();

function code(country) {
  return String(country || "").trim().toUpperCase();
}

function moduleDefinition(module) {
  return MODULES.find((m) => m.module === module) || null;
}

/** ¿Existe el módulo en el país? (matriz de features). */
function moduleExistsIn(module, country) {
  const mod = moduleDefinition(module);
  if (!mod) return false;
  return !mod.feature || getFeatures(code(country))[mod.feature] === true;
}

function canHide(module) {
  return Boolean(moduleDefinition(module)) && !ALWAYS_VISIBLE.includes(module);
}

/**
 * Reemplaza la foto con las filas de shared.module_visibility
 * ({ country_code, module, visible }). Ignora módulos desconocidos y los que
 * no se pueden ocultar.
 */
function setRows(rows = []) {
  const next = new Map();
  for (const row of rows) {
    if (!row || row.visible !== false) continue;
    const country = code(row.country_code);
    if (!COUNTRY_CODES.includes(country) || !canHide(row.module)) continue;
    if (!next.has(country)) next.set(country, new Set());
    next.get(country).add(row.module);
  }
  hiddenByCountry = next;
}

function isModuleHidden(module, country = getCurrentCountry()) {
  const set = hiddenByCountry.get(code(country));
  return Boolean(set && set.has(module));
}

function hiddenModules(country = getCurrentCountry()) {
  return new Set(hiddenByCountry.get(code(country)) || []);
}

/** ¿La feature está encendida y su módulo a la vista? Para requireFeature. */
function isFeatureVisible(feature, country = getCurrentCountry()) {
  if (!isFeatureEnabled(feature, country)) return false;
  return !MODULES.some((m) => m.feature === feature && isModuleHidden(m.module, country));
}

/** Copia de las features del país con las de módulos ocultos apagadas. */
function visibleFeatures(country = getCurrentCountry()) {
  const features = { ...getFeatures(code(country)) };
  for (const mod of MODULES) {
    if (mod.feature && isModuleHidden(mod.module, country)) features[mod.feature] = false;
  }
  return features;
}

/**
 * ¿Es una foto o video de evento (`eventos/<slug>/…`) con «Eventos y galería»
 * oculto? Entonces /content y /media no lo sirven: apagar el módulo corta las
 * descargas de Storage, no solo las páginas.
 */
function isEventMediaHidden(relativePath, country = getCurrentCountry()) {
  const clean = String(relativePath || "").replace(/^\/+/, "");
  if (!clean.startsWith("eventos/") || !clean.slice("eventos/".length).split("/")[0]) return false;
  return isModuleHidden("eventos", country);
}

/**
 * Tabla para la pantalla: cada módulo con su estado en cada país.
 *   [{ module, label, canHide, countries: { CL: { exists, visible }, PE: … } }]
 */
function visibilityMatrix() {
  return MODULES.map((mod) => {
    const countries = {};
    for (const country of COUNTRY_CODES) {
      const exists = moduleExistsIn(mod.module, country);
      countries[country] = { exists, visible: exists && !isModuleHidden(mod.module, country) };
    }
    return { module: mod.module, label: mod.label, canHide: canHide(mod.module), countries };
  });
}

module.exports = {
  ALWAYS_VISIBLE,
  moduleDefinition,
  moduleExistsIn,
  canHide,
  setRows,
  isModuleHidden,
  hiddenModules,
  isFeatureVisible,
  visibleFeatures,
  isEventMediaHidden,
  visibilityMatrix,
};
