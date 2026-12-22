const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const ejs = require("ejs");

process.env.COUNTRY = "CL";

const {
  getMenuBoard,
  saveWeek,
  purgePastWeeks,
  weekContext,
  weekRange,
} = require("../src/services/casino/lunchMenuService");

/*
  Menú semanal del casino: qué semana se muestra y cuál se puede cargar sale de
  la fecha en Chile, sin depender de ninguna tarea.
*/

// Chile en diciembre es UTC-3: las 03:00Z son las 00:00 locales.
const VIERNES_2359 = new Date("2026-12-26T02:59:59Z");
const SABADO_0000 = new Date("2026-12-26T03:00:00Z");
const DOMINGO_2359 = new Date("2026-12-28T02:59:59Z");
const LUNES_0000 = new Date("2026-12-28T03:00:00Z");
const MARTES = new Date("2026-12-22T15:00:00Z");

/** Base en memoria con las tres consultas del servicio. */
function menuDb({ holidays = [], failMenu = false } = {}) {
  const rows = new Map();
  return {
    rows,
    async query(sql, params) {
      const q = sql.replace(/\s+/g, " ").trim();
      if (q.startsWith("SELECT week_start")) {
        if (failMenu) throw new Error("sin conexión");
        return { rows: [...rows.values()].filter((r) => params[0].includes(r.week_start)) };
      }
      if (q.includes("FROM public_holidays")) {
        return {
          rows: holidays.filter(
            (h) => params[1].includes(h.holiday_date) || (h.is_recurring && params[2].includes(h.holiday_date.slice(5))),
          ),
        };
      }
      if (q.startsWith("INSERT INTO lunch_menu_weeks")) {
        const [week, numbers, dishes, noLunch, updatedBy] = params;
        numbers.forEach((n, i) => {
          rows.set(`${week}#${n}`, {
            week_start: week, day_number: n, dish_name: dishes[i], no_lunch: noLunch[i], updated_by: updatedBy,
          });
        });
        return { rowCount: numbers.length };
      }
      if (q.startsWith("DELETE FROM lunch_menu_weeks WHERE week_start <")) {
        const viejas = [...rows].filter(([, r]) => r.week_start < params[0]);
        viejas.forEach(([k]) => rows.delete(k));
        return { rowCount: viejas.length };
      }
      throw new Error(`Consulta no simulada: ${q}`);
    },
  };
}

const inicios = (now) => weekContext(now).editable.map((w) => w.start);

describe("qué semana toca", () => {
  it("cambia el sábado a las 00:00 y vuelve a mostrarse el lunes a las 00:00", () => {
    assert.deepEqual([weekContext(VIERNES_2359).weekend, inicios(VIERNES_2359)], [false, ["2026-12-21", "2026-12-28"]]);
    assert.deepEqual([weekContext(SABADO_0000).weekend, inicios(SABADO_0000)], [true, ["2026-12-28"]]);
    assert.deepEqual([weekContext(DOMINGO_2359).weekend, inicios(DOMINGO_2359)], [true, ["2026-12-28"]]);
    assert.deepEqual([weekContext(LUNES_0000).weekend, inicios(LUNES_0000)], [false, ["2026-12-28", "2027-01-04"]]);
  });

  it("también en invierno, con Chile en UTC-4", () => {
    assert.equal(weekContext(new Date("2026-07-04T03:59:59Z")).weekend, false);
    assert.equal(weekContext(new Date("2026-07-04T04:00:00Z")).weekend, true);
  });

  it("escribe el rango dentro de un mes y entre dos", () => {
    assert.equal(weekRange("2026-12-21"), "21 al 25 de diciembre");
    assert.equal(weekRange("2026-12-28"), "28 de diciembre al 1 de enero");
  });
});

describe("estado del widget", () => {
  it("lo cargado el viernes para la próxima semana aparece solo el lunes", async () => {
    const client = menuDb();
    await saveWeek({ weekStart: "2026-12-21", body: { plato_1: "Vieja" }, now: VIERNES_2359, client });
    await saveWeek({ weekStart: "2026-12-28", body: { plato_1: "Cazuela" }, now: VIERNES_2359, client });
    const estado = async (now) => {
      const b = await getMenuBoard({ now, client });
      return [b.state, b.week.days[0].dish];
    };
    assert.deepEqual(await estado(VIERNES_2359), ["menu", "Vieja"]);
    assert.deepEqual(await estado(SABADO_0000), ["finde", "Cazuela"]);
    assert.deepEqual(await estado(LUNES_0000), ["menu", "Cazuela"]);
  });

  it("sin datos nuevos, el lunes queda vacío en vez de repetir la semana pasada", async () => {
    const client = menuDb();
    await saveWeek({ weekStart: "2026-12-21", body: { plato_1: "Vieja" }, now: MARTES, client });
    assert.equal((await getMenuBoard({ now: LUNES_0000, client })).state, "vacio");
  });

  it("marca feriados, también los recurrentes de otro año, sin contar como menú cargado", async () => {
    const holidays = [
      { holiday_date: "2025-12-25", name: "Navidad", is_recurring: true },
      { holiday_date: "2025-12-24", name: "Sólo 2025", is_recurring: false },
    ];
    const board = await getMenuBoard({ now: MARTES, client: menuDb({ holidays }) });
    assert.deepEqual(board.week.days.map((d) => d.holiday), [null, null, null, null, "Navidad"]);
    assert.deepEqual(board.week.days.map((d) => d.isToday), [false, true, false, false, false]);
    assert.equal(board.state, "vacio");
  });

  it("si la base falla no dice que nadie lo puso ni deja editar a ciegas", async () => {
    const board = await getMenuBoard({ now: MARTES, client: menuDb({ failMenu: true }) });
    assert.equal(board.state, "error");
    assert.deepEqual(board.editable, []);
  });
});

describe("guardar una semana", () => {
  const guardar = (client, body, extra = {}) =>
    saveWeek({ weekStart: "2026-12-21", body, now: MARTES, client, ...extra });

  it("acepta días vacíos y sin almuerzo, y anota quién lo hizo", async () => {
    const client = menuDb();
    await guardar(client, { plato_1: "  Pollo   asado ", plato_2: "se ignora", sin_almuerzo_2: "1" }, { userId: 7 });
    const filas = [...client.rows.values()];
    assert.deepEqual(filas.map((r) => r.dish_name), ["Pollo asado", null, null, null, null]);
    assert.deepEqual(filas.map((r) => r.no_lunch), [false, true, false, false, false]);
    assert.ok(filas.every((r) => r.updated_by === 7));
  });

  it("una semana con un solo día sin almuerzo ya cuenta como cargada", async () => {
    const client = menuDb();
    await guardar(client, { sin_almuerzo_3: "1" });
    assert.equal((await getMenuBoard({ now: MARTES, client })).state, "menu");
  });

  it("rechaza la semana vacía y los platos demasiado largos", async () => {
    const client = menuDb();
    await assert.rejects(guardar(client, { plato_1: "   " }), /al menos un plato/);
    await assert.rejects(guardar(client, { plato_1: "x".repeat(201) }), /muy largo/);
    await assert.rejects(guardar(client, { plato_1: ["a", "b"] }), /al menos un plato/);
    assert.equal(client.rows.size, 0);
  });

  it("rechaza semanas que ya no se editan o que no existen", async () => {
    const client = menuDb();
    const body = { plato_1: "Cazuela" };
    await assert.rejects(guardar(client, body, { now: SABADO_0000 }), /ya no se puede editar/);
    for (const weekStart of ["2026-12-22", "2027-01-04", undefined, "x"]) {
      await assert.rejects(guardar(client, body, { weekStart }), /ya no se puede editar/);
    }
    assert.equal(client.rows.size, 0);
  });
});

describe("limpieza", () => {
  it("de lunes a viernes conserva la semana en curso; desde el sábado la borra", async () => {
    const client = menuDb();
    await saveWeek({ weekStart: "2026-12-21", body: { plato_1: "A" }, now: MARTES, client });
    await saveWeek({ weekStart: "2026-12-28", body: { plato_1: "B" }, now: MARTES, client });
    assert.equal(await purgePastWeeks({ now: VIERNES_2359, client }), 0);
    assert.equal(await purgePastWeeks({ now: SABADO_0000, client }), 5);
    assert.ok([...client.rows.values()].every((r) => r.week_start === "2026-12-28"));
  });
});

describe("vistas del menú", () => {
  const render = (parcial, menu, permisos = ["casino.menu.editar"]) =>
    ejs.renderFile(path.join(__dirname, "../src/views/partials", parcial), { menu, can: (k) => permisos.includes(k) });

  it("cada estado muestra lo suyo", async () => {
    const client = menuDb();
    const vacio = await render("home-menu.ejs", await getMenuBoard({ now: MARTES, client }));
    assert.match(vacio, /Nadie ha puesto el menú de esta semana/);
    assert.match(vacio, /Poner el menú/);

    const finde = await render("home-menu.ejs", await getMenuBoard({ now: SABADO_0000, client }));
    assert.match(finde, /Feliz fin de semana/);
    assert.match(finde, /Estos días comes en tu casa/);
    assert.match(finde, /Preparar la próxima semana/);

    await saveWeek({ weekStart: "2026-12-21", body: { plato_1: "<b>Pollo</b>", sin_almuerzo_3: "1" }, now: MARTES, client });
    const lleno = await render("home-menu.ejs", await getMenuBoard({ now: MARTES, client }));
    assert.match(lleno, /Semana del 21 al 25 de diciembre/);
    assert.match(lleno, /&lt;b&gt;Pollo/);
    assert.match(lleno, /No habrá almuerzo/);
    assert.match(lleno, /Sin definir/);
    assert.doesNotMatch(lleno, /home-menu__velo/);
  });

  it("sin permiso de edición no hay botones, y el velo no filtra los platos cargados", async () => {
    const client = menuDb();
    await saveWeek({ weekStart: "2026-12-28", body: { plato_1: "Sorpresa" }, now: SABADO_0000, client });
    const html = await render("home-menu.ejs", await getMenuBoard({ now: SABADO_0000, client }), []);
    assert.doesNotMatch(html, /<button/);
    assert.doesNotMatch(html, /Sorpresa/);
  });

  it("el modal ofrece dos semanas de lunes a viernes y sólo la próxima en fin de semana", async () => {
    const client = menuDb();
    const semana = await render("home-menu-modal.ejs", await getMenuBoard({ now: MARTES, client }));
    assert.match(semana, /¿Qué deseas actualizar\?/);
    assert.equal(semana.match(/type="radio"/g).length, 2);
    assert.equal(semana.match(/<fieldset[^>]* disabled hidden>/g).length, 1);

    const finde = await render("home-menu-modal.ejs", await getMenuBoard({ now: SABADO_0000, client }));
    assert.doesNotMatch(finde, /type="radio"/);
    assert.match(finde, /name="semana" value="2026-12-28"/);
  });
});
