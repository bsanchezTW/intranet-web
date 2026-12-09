const test = require("node:test");
const assert = require("node:assert/strict");

const { createErrorLog } = require("../src/services/errorLog/errorLogStore");
const logger = require("../src/utils/logger");

const fixedMemory = () => ({ rss_mb: 300, heap_mb: 120, external_mb: 40, max_rss_mb: 310, free_mb: 900 });

function fakeDb({ failInserts = false } = {}) {
  const calls = [];
  return {
    calls,
    inserts: () => calls.filter((c) => c.sql.includes("INSERT INTO")),
    query: async (sql, params) => {
      calls.push({ sql, params });
      if (failInserts && sql.includes("INSERT INTO")) throw new Error("sin base");
      return { rows: [], rowCount: 0 };
    },
  };
}

test("errorLog: crea la tabla del país y guarda mensaje, ruta y memoria", async () => {
  const db = fakeDb();
  const log = createErrorLog({ db, schema: "peru", memory: fixedMemory });
  assert.equal(await log.record({ scope: "auth", message: "scrypt falló", code: "ERR_X", route: "POST /login", stack: "Error: x" }), true);
  assert.ok(db.calls[0].sql.includes("CREATE TABLE IF NOT EXISTS peru.app_errors"));
  const [insert] = db.inserts();
  assert.ok(insert.sql.includes("INSERT INTO peru.app_errors"));
  const p = insert.params;
  assert.deepEqual(p.slice(0, 7), ["error", "auth", "scrypt falló", "ERR_X", "POST /login", "Error: x", 1]);
  assert.equal(p[9], 300); // rss_mb
  assert.equal(p[13], 900); // free_mb
});

test("errorLog: junta repetidos en un minuto y respeta el tope", async () => {
  let t = 1_000_000;
  const db = fakeDb();
  const log = createErrorLog({ db, schema: "chile", now: () => t, memory: fixedMemory, options: { maxPerMinute: 3 } });
  await log.record({ scope: "auth", message: "igual" });
  await log.record({ scope: "auth", message: "igual" });
  await log.record({ scope: "auth", message: "igual" });
  assert.equal(db.inserts().length, 1);
  t += 61_000;
  await log.record({ scope: "auth", message: "igual" });
  assert.equal(db.inserts().at(-1).params[6], 3, "la fila nueva cuenta los 2 omitidos + ella");
  await log.record({ scope: "a", message: "1" });
  await log.record({ scope: "a", message: "2" });
  await log.record({ scope: "a", message: "3" });
  assert.equal(db.inserts().length, 4, "tope de 3 por minuto");
});

test("errorLog: si la base falla no lanza y se calla un rato", async () => {
  let t = 5_000_000;
  const db = fakeDb({ failInserts: true });
  const warn = console.warn;
  console.warn = () => {};
  try {
    const log = createErrorLog({ db, schema: "peru", now: () => t, memory: fixedMemory });
    assert.equal(await log.record({ scope: "x", message: "1" }), false);
    assert.equal(await log.record({ scope: "x", message: "2" }), false);
    assert.equal(db.inserts().length, 1, "en silencio tras el fallo");
  } finally {
    console.warn = warn;
  }
  assert.throws(() => createErrorLog({ db, schema: "peru; drop" }), /schema inválido/);
});

test("logger.error manda el error y la ruta al registro", () => {
  const seen = [];
  const error = console.error;
  console.error = () => {};
  try {
    logger.setErrorSink((entry) => {
      seen.push(entry);
      return Promise.reject(new Error("ignorado"));
    });
    const err = Object.assign(new Error("memory limit exceeded"), { code: "ERR_CRYPTO" });
    logger.error("auth", err, { route: "POST /login" });
    logger.setErrorSink(() => {
      throw new Error("tampoco rompe");
    });
    logger.error("auth", "otro");
  } finally {
    logger.setErrorSink(null);
    logger.reset();
    console.error = error;
  }
  assert.equal(seen.length, 1);
  assert.deepEqual(
    { scope: seen[0].scope, message: seen[0].message, code: seen[0].code, route: seen[0].route },
    { scope: "auth", message: "memory limit exceeded", code: "ERR_CRYPTO", route: "POST /login" },
  );
  assert.ok(seen[0].stack.includes("memory limit exceeded"));
});
