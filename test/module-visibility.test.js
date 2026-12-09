const { describe, it, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

process.env.COUNTRY = process.env.COUNTRY || "CL";

const visibility = require("../src/services/permissions/moduleVisibility");
const { computePermissions } = require("../src/services/permissions/resolver");
const { getCatalog } = require("../src/services/permissions/catalog");
const { resolveHomeQuickAccess } = require("../src/services/homeQuickAccess");
const { getFeatures } = require("../src/config/features");

/**
 * Visibilidad de módulos por país (Gestión de Permisos → Visibilidad): un
 * módulo oculto no da permisos a nadie, apaga su feature y sus accesos, y
 * sólo se puede ocultar lo que existe en el país.
 */

const CL = getCatalog("CL");
const PE = getCatalog("PE");

function foto(users, assignments = []) {
  return {
    users: new Map(users.map((u) => [u.id, u])),
    areas: [{ id: 1, parent_area_id: null, manager_user_id: null }],
    sets: new Map(),
    assignments,
  };
}

const concede = (userId, key) => ({
  id: Math.floor(Math.random() * 1e6),
  principal_type: "user",
  area_id: null,
  user_id: userId,
  include_subareas: false,
  set_id: null,
  permission_key: key,
  scope: null,
  scope_area_ids: [],
  scope_include_subareas: false,
  effect: "concede",
  valid_from: null,
  valid_until: null,
});

describe("moduleVisibility", () => {
  beforeEach(() => visibility.setRows([]));
  after(() => visibility.setRows([]));

  it("sin filas, todo visible", () => {
    assert.equal(visibility.isModuleHidden("noticias", "CL"), false);
    assert.equal(visibility.hiddenModules("PE").size, 0);
  });

  it("oculta por país, no en el otro", () => {
    visibility.setRows([{ country_code: "PE", module: "noticias", visible: false }]);
    assert.equal(visibility.isModuleHidden("noticias", "PE"), true);
    assert.equal(visibility.isModuleHidden("noticias", "CL"), false);
  });

  it("una fila visible=true no oculta, e Inicio y Mi perfil nunca se ocultan", () => {
    visibility.setRows([
      { country_code: "CL", module: "noticias", visible: true },
      { country_code: "CL", module: "inicio", visible: false },
      { country_code: "CL", module: "perfil", visible: false },
      { country_code: "CL", module: "no_existe", visible: false },
    ]);
    assert.equal(visibility.hiddenModules("CL").size, 0);
    assert.equal(visibility.canHide("inicio"), false);
    assert.equal(visibility.canHide("noticias"), true);
  });

  it("apaga la feature del módulo oculto, sin tocar la matriz", () => {
    visibility.setRows([{ country_code: "PE", module: "vacaciones", visible: false }]);
    assert.equal(visibility.isFeatureVisible("vacations", "PE"), false);
    assert.equal(visibility.visibleFeatures("PE").vacations, false);
    assert.equal(getFeatures("PE").vacations, true);
    // Lo que no existe en el país sigue sin existir.
    assert.equal(visibility.isFeatureVisible("vacations", "CL"), false);
  });

  it("con «Eventos y galería» oculto, sus fotos y miniaturas no se sirven en ese país", () => {
    assert.equal(visibility.isEventMediaHidden("eventos/connect/foto.jpg", "CL"), false, "visible: se sirve");
    visibility.setRows([{ country_code: "CL", module: "eventos", visible: false }]);
    assert.equal(visibility.isEventMediaHidden("eventos/connect/foto.jpg", "CL"), true);
    assert.equal(visibility.isEventMediaHidden("eventos/connect/thumbs/foto.jpg", "CL"), true);
    assert.equal(visibility.isEventMediaHidden("/eventos/connect/video.mp4", "CL"), true);
    assert.equal(visibility.isEventMediaHidden("eventos/connect/foto.jpg", "PE"), false, "solo en el país oculto");
    assert.equal(visibility.isEventMediaHidden("noticias/foto.jpg", "CL"), false, "lo demás sigue igual");
    assert.equal(visibility.isEventMediaHidden("eventos/", "CL"), false);
  });

  it("el inicio saca la galería de eventos si el módulo está oculto", async () => {
    const ejs = require("ejs");
    const fs = require("node:fs");
    const vista = fs.readFileSync(path.join(__dirname, "../src/views/home.ejs"), "utf8");
    const inicio = vista.indexOf("<!-- Galería Transworld");
    const fin = vista.indexOf("</section>", inicio) + "</section>".length;
    const bloque = vista.slice(inicio, vista.indexOf("<% } %>", fin) + "<% } %>".length);
    const render = (hiddenModules) =>
      ejs.render(`<% const imagenesGaleria = []; %>${bloque}`, { hiddenModules, include: () => "" });
    assert.match(render(new Set()), /id="home-gallery-title"/);
    assert.doesNotMatch(render(new Set(["eventos"])), /home-gallery/);
  });

  it("la matriz dice dónde existe cada módulo", () => {
    const fila = visibility.visibilityMatrix().find((m) => m.module === "letras");
    assert.deepEqual(fila.countries.CL, { exists: false, visible: false });
    assert.deepEqual(fila.countries.PE, { exists: true, visible: true });
    assert.equal(visibility.moduleExistsIn("noticias", "CL"), true);
    assert.equal(visibility.moduleExistsIn("noticias", "PE"), true);
  });
});

describe("resolver con módulos ocultos", () => {
  beforeEach(() => visibility.setRows([]));
  after(() => visibility.setRows([]));

  const users = [
    { id: 10, active: true, work_area_id: 1 },
    { id: 90, active: true, work_area_id: 1, is_superadmin: true },
  ];

  it("nadie tiene un permiso de un módulo oculto, ni el superadmin", () => {
    const snap = foto(users, [concede(10, "noticias.acceso")]);
    assert.equal(computePermissions(snap, { id: 10 }, { catalog: CL }).can("noticias.acceso"), true);

    visibility.setRows([{ country_code: "CL", module: "noticias", visible: false }]);
    const persona = computePermissions(snap, { id: 10 }, { catalog: CL });
    const superadmin = computePermissions(snap, { id: 90 }, { catalog: CL });
    assert.equal(persona.can("noticias.acceso"), false);
    assert.equal(superadmin.can("noticias.acceso"), false);
    assert.equal(superadmin.can("eventos.acceso"), true);
    assert.equal(superadmin.keys().some((k) => k.startsWith("noticias.")), false);
  });

  it("ocultar en Chile no cambia Perú", () => {
    visibility.setRows([{ country_code: "CL", module: "noticias", visible: false }]);
    const snap = foto(users);
    assert.equal(computePermissions(snap, { id: 90 }, { catalog: PE }).can("noticias.acceso"), true);
  });

  it("un permiso con alcance de un módulo oculto no da cobertura ni filtro", () => {
    visibility.setRows([{ country_code: "PE", module: "vacaciones", visible: false }]);
    const sa = computePermissions(foto(users), { id: 90 }, { catalog: PE });
    assert.equal(sa.coverage("vacaciones.solicitud.ver"), null);
    assert.equal(sa.sqlFilter("vacaciones.solicitud.ver", { ownerColumn: "r.user_id" }).clause, "FALSE");
  });
});

describe("accesos rápidos del inicio", () => {
  it("quita los de módulos ocultos", () => {
    const base = { countryCode: "PE", features: getFeatures("PE"), preference: null, corporateSite: "https://example.test" };
    const todos = resolveHomeQuickAccess(base).defaults;
    assert.ok(todos.includes("vacaciones"));
    assert.ok(todos.includes("galeria"));
    const sin = resolveHomeQuickAccess({ ...base, hiddenModules: new Set(["vacaciones", "eventos"]) }).defaults;
    assert.equal(sin.includes("vacaciones"), false);
    assert.equal(sin.includes("galeria"), false);
    assert.ok(sin.includes("noticias"));
  });
});

describe("setVisibility (validaciones)", () => {
  const SRC = path.join(__dirname, "..", "src");
  const dbId = require.resolve(path.join(SRC, "db.js"));
  const storeId = require.resolve(path.join(SRC, "services/permissions/moduleVisibilityStore.js"));
  let prevDb;
  let store;
  let consultas;

  beforeEach(() => {
    consultas = [];
    const client = {
      async query(sql, params) {
        consultas.push({ sql: String(sql).replace(/\s+/g, " ").trim(), params });
        return { rows: [] };
      },
      release() {},
    };
    prevDb = require.cache[dbId];
    require.cache[dbId] = {
      id: dbId,
      filename: dbId,
      loaded: true,
      exports: { getClient: async () => client, query: client.query },
    };
    delete require.cache[storeId];
    store = require(storeId);
  });

  after(() => {
    if (prevDb) require.cache[dbId] = prevDb;
    else delete require.cache[dbId];
    delete require.cache[storeId];
    visibility.setRows([]);
  });

  it("no oculta Inicio", async () => {
    await assert.rejects(
      store.setVisibility({ module: "inicio", countries: ["CL"], visible: false }),
      store.VisibilityInputError,
    );
    assert.equal(consultas.length, 0);
  });

  it("no toca un módulo en un país donde no existe", async () => {
    await assert.rejects(
      store.setVisibility({ module: "letras", countries: ["CL"], visible: false }),
      /no existe en Chile/,
    );
    assert.equal(consultas.length, 0);
  });

  it("guarda una fila por país y deja constancia en la auditoría", async () => {
    await store.setVisibility({ module: "noticias", countries: ["CL", "PE"], visible: false, actorId: 7, actorName: "Ana" });
    const upserts = consultas.filter((q) => q.sql.startsWith("INSERT INTO shared.module_visibility"));
    assert.deepEqual(upserts.map((q) => q.params[0]), ["CL", "PE"]);
    assert.ok(upserts.every((q) => q.params[2] === false && q.params[4] === "Ana"));
    const auditoria = consultas.find((q) => q.sql.startsWith("INSERT INTO perm_audit"));
    assert.equal(auditoria.params[1], "modulo.ocultar");
    assert.ok(consultas.some((q) => q.sql === "COMMIT"));
  });
});
