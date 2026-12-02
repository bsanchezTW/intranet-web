/**
 * Capacidades disponibles por país.
 *
 * Una feature responde "¿esta instancia tiene esta capacidad?", no "¿esta
 * instancia es Perú?". Así la lógica funcional deja de depender de la
 * geografía y agregar un país es completar una columna, no repartir ifs.
 *
 * OJO: una feature apagada no es solo ocultar el botón. Hay que proteger
 * también la ruta y la operación de backend — para eso está requireFeature en
 * middlewares/requireFeature.js.
 *
 * Las diferencias que NO son features:
 *   - mismo comportamiento con otros valores  → config/country.js
 *   - misma capacidad con otras reglas        → policy (p. ej. VacationEngine)
 */

const { COUNTRY_CODES, getCurrentCountry } = require("./country");

/** Claves de capacidad. Toda clave debe declararse para TODOS los países. */
const FEATURE_KEYS = [
  "linkedinFeed",
  "chileUfIndicator",
  "lunchMenu",
  "claudeAssistant",
  "supportTickets",
  "homeQuickAccess",
  "chileHrPortals",
  "expenseCenter",
  "expenseRequests",
  "vacations",
  "billsOfExchange",
  "logistics",
];

const FEATURE_MATRIX = {
  CL: {
    // Feed de comunicaciones LinkedIn (tabla linkedin_posts + OAuth).
    linkedinFeed: true,
    // Contador UF en home (mindicador.cl; indicador chileno).
    chileUfIndicator: true,
    // Menú semanal del casino en el home.
    lunchMenu: true,
    // Asistente Claude (FAB + /claude).
    claudeAssistant: true,
    // Ticketera de Soporte (/soporte).
    supportTickets: true,
    // Barra de accesos rápidos del home. El conjunto por país está en
    // services/homeQuickAccess.js. En Chile los seis primeros son sitio,
    // Academy, Rex+, ACHS, Caja y Soporte; organigrama, noticias, galería,
    // apps y rendiciones quedan disponibles para personalizar.
    homeQuickAccess: true,
    // Portales RRHH chilenos: Rex+, ACHS y Caja Los Andes (home, menú, footer).
    chileHrPortals: true,
    // Centro de gastos: centros de costo en RRHH y base del módulo de gastos.
    expenseCenter: true,
    // Rendiciones y solicitudes de fondos (/gastos y sección Finanzas de
    // Procesos).
    expenseRequests: true,
    // Vacaciones de la intranet: en Chile se solicitan en Rex+.
    vacations: false,
    // Letras de cambio: el talonario y el girador (RUC) son de Transworld Perú.
    billsOfExchange: false,
    // Logística (/logistica, sección de Procesos): hojas de ruta y checklist
    // de vehículos. En desarrollo: sin permisos asignados no aparece a nadie.
    logistics: true,
  },
  PE: {
    // Feed de LinkedIn: la misma página de empresa y la misma app de
    // LinkedIn que Chile. El token y los posts quedan en el schema de Perú,
    // así que alguien con «Conectar la cuenta de LinkedIn» la conecta aquí.
    linkedinFeed: true,
    // UF es un indicador chileno; no aplica en la home de Perú.
    chileUfIndicator: false,
    // El casino / menú de almuerzo es de la oficina de Chile.
    lunchMenu: false,
    // Asistente Claude (FAB + /claude). El catálogo oculta tickets si Soporte está apagado.
    claudeAssistant: true,
    // Perú no opera ticketera ni mesa de ayuda en esta intranet.
    supportTickets: false,
    // Barra de accesos rápidos del home. En Perú el conjunto es sitio,
    // Academy, vacaciones, organigrama, noticias, galería y apps.
    homeQuickAccess: true,
    // Rex+, ACHS y Caja Los Andes son portales chilenos; no se ofrecen en Perú.
    chileHrPortals: false,
    // Centros de costo en RRHH: por ahora sólo se usan en Chile (base de las
    // rendiciones). No es la sección Finanzas de Procesos.
    expenseCenter: false,
    // Rendiciones y la sección Finanzas de Procesos son sólo de Chile.
    expenseRequests: false,
    // Solicitud y gestión de vacaciones: el módulo se desarrolla para Perú.
    vacations: true,
    // Letras de cambio giradas por Transworld Power and Telecom S.A.C.
    // (/letras, sección Finanzas de Procesos). Sólo el área de Finanzas.
    billsOfExchange: true,
    // Logística: el mismo módulo que en Chile, con su flota y sus registros.
    logistics: true,
  },
};

// Chequeo de exhaustividad al cargar: equivale al Record<Country, Record<Key,
// bool>> de TypeScript. Si alguien agrega una feature y olvida un país, la app
// no arranca en vez de comportarse de forma indefinida en producción.
for (const code of COUNTRY_CODES) {
  const config = FEATURE_MATRIX[code];
  if (!config) {
    throw new Error(`FEATURE_MATRIX no declara el país ${code}.`);
  }
  const missing = FEATURE_KEYS.filter((key) => typeof config[key] !== "boolean");
  if (missing.length) {
    throw new Error(
      `FEATURE_MATRIX[${code}] no declara: ${missing.join(", ")}.`,
    );
  }
  const unknown = Object.keys(config).filter((key) => !FEATURE_KEYS.includes(key));
  if (unknown.length) {
    throw new Error(
      `FEATURE_MATRIX[${code}] declara claves que no están en FEATURE_KEYS: ${unknown.join(", ")}.`,
    );
  }
}

function getFeatures(countryCode = getCurrentCountry()) {
  const code = String(countryCode || "").toUpperCase();
  const features = FEATURE_MATRIX[code];
  if (!features) {
    throw new Error(`País sin features declaradas: ${countryCode}`);
  }
  return features;
}

function isFeatureEnabled(feature, countryCode = getCurrentCountry()) {
  if (!FEATURE_KEYS.includes(feature)) {
    throw new Error(
      `Feature desconocida: "${feature}". Agrégala a FEATURE_KEYS y a todos los países.`,
    );
  }
  return getFeatures(countryCode)[feature];
}

/** Lanza si la capacidad no existe en esta instancia. Para backend/jobs. */
function requireFeature(feature, countryCode = getCurrentCountry()) {
  if (!isFeatureEnabled(feature, countryCode)) {
    const err = new Error(
      `La funcionalidad "${feature}" no está disponible en ${countryCode}.`,
    );
    err.code = "FEATURE_DISABLED";
    err.feature = feature;
    throw err;
  }
}

module.exports = {
  FEATURE_KEYS,
  FEATURE_MATRIX,
  getFeatures,
  isFeatureEnabled,
  requireFeature,
};
