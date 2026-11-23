const db = require("../../db");
const logger = require("../../utils/logger");
const { COUNTRY_CODES, getCurrentCountry } = require("../../config/country");
const visibility = require("./moduleVisibility");

/**
 * Carga y guarda la visibilidad de módulos (shared.module_visibility, común a
 * Chile y Perú). La foto vive en memoria (moduleVisibility.js) y se refresca
 * cada REFRESH_MS: así el cambio hecho desde la otra intranet llega solo, y
 * el de esta vale al instante porque se recarga al guardar.
 *
 * Si la tabla no existe todavía (supabase/shared/schema.sql sin aplicar),
 * todos los módulos quedan visibles y se avisa una vez en el log.
 */

const TABLE = "shared.module_visibility";
const REFRESH_MS = 30 * 1000;

class VisibilityInputError extends Error {}

let missingTableWarned = false;
let timer = null;

async function refresh() {
  try {
    const { rows } = await db.query(`SELECT country_code, module, visible FROM ${TABLE}`);
    visibility.setRows(rows);
    missingTableWarned = false;
    return true;
  } catch (err) {
    if (err && err.code === "42P01") {
      if (!missingTableWarned) {
        logger.warn("permisos.visibilidad", new Error(`Falta ${TABLE}: aplica supabase/shared/schema.sql. Todos los módulos quedan visibles.`));
        missingTableWarned = true;
      }
      visibility.setRows([]);
      return false;
    }
    // Un corte de red no debe mostrar de golpe lo que estaba oculto: se
    // conserva la última foto.
    logger.warn("permisos.visibilidad", err);
    return false;
  }
}

function startAutoRefresh() {
  if (timer) return timer;
  timer = setInterval(refresh, REFRESH_MS);
  if (typeof timer.unref === "function") timer.unref();
  return timer;
}

/** Última modificación por país y módulo, para la pantalla. */
async function listChanges() {
  try {
    const { rows } = await db.query(
      `SELECT country_code, module, visible, updated_by_name, updated_from, updated_at FROM ${TABLE}`,
    );
    const byKey = new Map();
    for (const r of rows) byKey.set(`${r.country_code}:${r.module}`, r);
    return byKey;
  } catch (err) {
    if (err && err.code === "42P01") return new Map();
    throw err;
  }
}

/**
 * Muestra u oculta `module` en `countries`. Valida que el módulo se pueda
 * ocultar y que exista en cada país; deja constancia en perm_audit de esta
 * intranet (la otra ve el cambio en la pantalla, con quién y desde dónde).
 */
async function setVisibility({ module, countries, visible, actorId = null, actorName = null }) {
  const mod = visibility.moduleDefinition(module);
  if (!mod) throw new VisibilityInputError("Ese módulo no existe.");
  if (!visibility.canHide(module)) {
    throw new VisibilityInputError(`${mod.label} no se puede ocultar: sin él nadie podría entrar a la intranet.`);
  }
  const targets = [...new Set((countries || []).map((c) => String(c || "").trim().toUpperCase()))];
  if (!targets.length || targets.some((c) => !COUNTRY_CODES.includes(c))) {
    throw new VisibilityInputError("Elige Chile, Perú o los dos.");
  }
  const missing = targets.filter((c) => !visibility.moduleExistsIn(module, c));
  if (missing.length) {
    throw new VisibilityInputError(
      `${mod.label} no existe en ${missing.map(countryName).join(" ni en ")}: no se puede mostrar ni ocultar ahí.`,
    );
  }

  const client = await db.getClient();
  try {
    await client.query("BEGIN");
    const { rows: before } = await client.query(
      `SELECT country_code, visible FROM ${TABLE} WHERE module = $1 AND country_code = ANY($2) FOR UPDATE`,
      [module, targets],
    );
    const antes = Object.fromEntries(targets.map((c) => [c, true]));
    for (const r of before) antes[r.country_code] = r.visible;

    for (const country of targets) {
      await client.query(
        `INSERT INTO ${TABLE} (country_code, module, visible, updated_by, updated_by_name, updated_from, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW())
         ON CONFLICT (country_code, module) DO UPDATE
           SET visible = EXCLUDED.visible, updated_by = EXCLUDED.updated_by,
               updated_by_name = EXCLUDED.updated_by_name, updated_from = EXCLUDED.updated_from,
               updated_at = NOW()`,
        [country, module, Boolean(visible), actorId, actorName, getCurrentCountry()],
      );
    }

    const despues = Object.fromEntries(targets.map((c) => [c, Boolean(visible)]));
    await client.query(
      `INSERT INTO perm_audit (actor_user_id, action, entity_type, entity_id, old_value, new_value, note)
       VALUES ($1, $2, 'modulo', NULL, $3::jsonb, $4::jsonb, $5)`,
      [
        actorId,
        visible ? "modulo.mostrar" : "modulo.ocultar",
        JSON.stringify({ module, visible: antes }),
        JSON.stringify({ module, visible: despues }),
        `${mod.label}: ${visible ? "visible" : "oculto"} en ${targets.map(countryName).join(" y ")}.`,
      ],
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    if (err && err.code === "42P01") {
      throw new VisibilityInputError("Falta la tabla de visibilidad en la base: aplica supabase/shared/schema.sql.");
    }
    throw err;
  } finally {
    client.release();
  }
  await refresh();
}

function countryName(country) {
  return { CL: "Chile", PE: "Perú" }[country] || country;
}

module.exports = {
  TABLE,
  REFRESH_MS,
  VisibilityInputError,
  refresh,
  startAutoRefresh,
  listChanges,
  setVisibility,
  countryName,
};
