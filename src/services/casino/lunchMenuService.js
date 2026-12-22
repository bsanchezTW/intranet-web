const db = require("../../db");
const logger = require("../../utils/logger");
const { getCurrentCountry, getTimezone } = require("../../config/country");
const { addDays, parseDateOnly } = require("../../utils/vacationDateUtils");
const { userError } = require("../../utils/publicError");

/**
 * Menú semanal del casino (tabla lunch_menu_weeks).
 *
 * Cada día se guarda con el lunes de su semana y lo que se muestra sale de la
 * fecha de hoy, así que el cambio de semana no depende de ninguna tarea:
 *
 *   lunes a viernes    la semana en curso; se puede cargar ésa o la próxima
 *   sábado y domingo   velo de fin de semana; sólo se puede cargar la próxima
 *
 * La tarea «casino-menu-limpieza» (jobRunner) borra después las semanas que ya
 * pasaron.
 */

const DAY_NAMES = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes"];
const MONTH_NAMES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];
const DISH_MAX_LENGTH = 200;

/** Fecha 'YYYY-MM-DD' de un instante en la zona horaria de la instancia. */
function localDate(now = new Date(), timeZone = getTimezone()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** «21 al 25 de diciembre» o «28 de diciembre al 1 de enero». */
function weekRange(weekStart) {
  const from = parseDateOnly(weekStart);
  const to = parseDateOnly(addDays(weekStart, 4));
  const month = (d) => MONTH_NAMES[d.getUTCMonth()];
  const start = month(from) === month(to) ? from.getUTCDate() : `${from.getUTCDate()} de ${month(from)}`;
  return `${start} al ${to.getUTCDate()} de ${month(to)}`;
}

/** Qué semana toca hoy y cuáles se pueden cargar. */
function weekContext(now = new Date(), timeZone = getTimezone()) {
  const today = localDate(now, timeZone);
  const weekday = parseDateOnly(today).getUTCDay() || 7; // 1 = lunes … 7 = domingo
  const current = addDays(today, 1 - weekday);
  const next = addDays(current, 7);
  const weekend = weekday > 5;
  return {
    today,
    weekend,
    editable: [
      ...(weekend ? [] : [{ start: current, title: "Esta semana" }]),
      { start: next, title: "Próxima semana" },
    ],
  };
}

async function loadDays(weekStarts, client) {
  const { rows } = await client.query(
    `SELECT week_start::text AS week_start, day_number, dish_name, no_lunch
       FROM lunch_menu_weeks
      WHERE week_start = ANY($1::date[])`,
    [weekStarts],
  );
  return new Map(rows.map((r) => [`${r.week_start}#${r.day_number}`, r]));
}

/** Feriados por fecha. Los recurrentes valen aunque estén cargados con otro año. */
async function loadHolidays(dates, client) {
  try {
    const { rows } = await client.query(
      `SELECT holiday_date::text AS holiday_date, name, is_recurring
         FROM public_holidays
        WHERE country_code = $1
          AND (holiday_date = ANY($2::date[])
               OR (is_recurring AND to_char(holiday_date, 'MM-DD') = ANY($3::text[])))`,
      [getCurrentCountry(), dates, dates.map((d) => d.slice(5))],
    );
    const byDate = new Map();
    for (const date of dates) {
      const holiday =
        rows.find((r) => r.holiday_date === date) ||
        rows.find((r) => r.is_recurring && r.holiday_date.slice(5) === date.slice(5));
      if (holiday) byDate.set(date, holiday.name);
    }
    return byDate;
  } catch (err) {
    // Sin feriados el menú igual sirve.
    logger.warn("casino", err);
    return new Map();
  }
}

/**
 * Lo que pinta el inicio:
 *   state     "menu" | "vacio" | "finde" | "error"
 *   week      la semana que toca mostrar (el fin de semana, la próxima)
 *   editable  semanas que ofrece el modal, con sus días
 */
async function getMenuBoard({ now = new Date(), client = db } = {}) {
  const context = weekContext(now);
  const starts = context.editable.map((w) => w.start);
  const dates = starts.flatMap((start) => DAY_NAMES.map((_, i) => addDays(start, i)));

  let failed = false;
  const [saved, holidays] = await Promise.all([
    loadDays(starts, client).catch((err) => {
      logger.error("casino", err);
      failed = true;
      return new Map();
    }),
    loadHolidays(dates, client),
  ]);

  const editable = context.editable.map((week) => ({
    ...week,
    range: weekRange(week.start),
    days: DAY_NAMES.map((name, i) => {
      const date = addDays(week.start, i);
      const row = saved.get(`${week.start}#${i + 1}`);
      return {
        number: i + 1,
        name,
        dish: (row && row.dish_name) || "",
        noLunch: Boolean(row && row.no_lunch),
        holiday: holidays.get(date) || null,
        isToday: date === context.today,
      };
    }),
  }));

  const week = editable[0];
  const loaded =
    week.days.some((d) => d.dish || d.noLunch) || week.days.every((d) => d.holiday);
  let state = loaded ? "menu" : "vacio";
  if (failed) state = "error";
  if (context.weekend) state = "finde";

  // Si no se pudo leer, no se ofrece editar: el formulario saldría en blanco
  // y al guardarlo pisaría lo que ya había.
  return { state, week, editable: failed ? [] : editable };
}

/** Días del formulario: plato_1…plato_5 y sin_almuerzo_1…sin_almuerzo_5. */
function parseDays(body = {}) {
  const days = DAY_NAMES.map((name, i) => {
    const noLunch = body[`sin_almuerzo_${i + 1}`] === "1";
    const raw = body[`plato_${i + 1}`];
    const dish = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
    if (dish.length > DISH_MAX_LENGTH) {
      throw userError(`El plato del ${name.toLowerCase()} es muy largo (máximo ${DISH_MAX_LENGTH} caracteres).`);
    }
    return { number: i + 1, dish: noLunch ? null : dish || null, noLunch };
  });
  if (!days.some((d) => d.dish || d.noLunch)) {
    throw userError("Escribe al menos un plato o marca un día sin almuerzo.");
  }
  return days;
}

/**
 * Guarda una semana completa. La semana viaja como fecha y no como «esta» o
 * «próxima»: con la página abierta desde el viernes, «esta semana» sería otra
 * al guardar el lunes.
 */
async function saveWeek({ weekStart, body, userId = null, now = new Date(), client = db }) {
  const week = weekContext(now).editable.find((w) => w.start === weekStart);
  if (!week) throw userError("Esa semana ya no se puede editar. Vuelve a abrir el menú.");
  const days = parseDays(body);
  await client.query(
    `INSERT INTO lunch_menu_weeks (week_start, day_number, dish_name, no_lunch, updated_by, updated_at)
     SELECT $1::date, d.number, d.dish, d.no_lunch, $5::integer, now()
       FROM unnest($2::smallint[], $3::text[], $4::boolean[]) AS d(number, dish, no_lunch)
     ON CONFLICT (week_start, day_number) DO UPDATE
        SET dish_name = EXCLUDED.dish_name,
            no_lunch = EXCLUDED.no_lunch,
            updated_by = EXCLUDED.updated_by,
            updated_at = EXCLUDED.updated_at`,
    [weekStart, days.map((d) => d.number), days.map((d) => d.dish), days.map((d) => d.noLunch), userId],
  );
  return week;
}

/** Borra las semanas que ya no se muestran ni se editan. Desde el sábado, también la que terminó. */
async function purgePastWeeks({ now = new Date(), client = db } = {}) {
  const result = await client.query("DELETE FROM lunch_menu_weeks WHERE week_start < $1::date", [
    weekContext(now).editable[0].start,
  ]);
  return result.rowCount || 0;
}

module.exports = { getMenuBoard, saveWeek, purgePastWeeks, weekContext, weekRange, DISH_MAX_LENGTH };
