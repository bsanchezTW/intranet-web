const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { EventEmitter, once } = require("node:events");

const { createProcessLifecycle } = require("../src/services/errorLog/processLifecycle");
const { createErrorLog } = require("../src/services/errorLog/errorLogStore");

function setup({ options, recordFinal } = {}) {
  const rows = [];
  let done;
  const exited = new Promise((resolve) => {
    done = resolve;
  });
  const lifecycle = createProcessLifecycle({
    errorLog: { recordFinal: recordFinal || (async (row) => rows.push(row)) },
    exit: done,
    options,
  });
  return { rows, exited, lifecycle };
}

async function silent(run) {
  const { error } = console;
  console.error = () => {};
  try {
    return await run();
  } finally {
    console.error = error;
  }
}

async function listen(handler) {
  const server = http.createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

test("proceso: una caída registra el motivo y deja terminar las respuestas en curso", () =>
  silent(async () => {
    const { rows, exited, lifecycle } = setup();
    const proc = new EventEmitter();
    let arrived;
    const inFlight = new Promise((resolve) => {
      arrived = resolve;
    });
    const { server, url } = await listen((req, res) => {
      arrived();
      setTimeout(() => res.end("completa"), 200);
    });
    lifecycle.attach(server, { proc });
    const pending = fetch(url).then((r) => r.text());
    await inFlight;

    proc.emit("uncaughtException", Object.assign(new Error("boom"), { code: "EX" }));
    assert.equal(server.listening, false, "ya no acepta conexiones nuevas");
    assert.equal(await pending, "completa");
    assert.equal(await exited, 1);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].level, "error");
    assert.equal(rows[0].scope, "proceso");
    assert.equal(rows[0].message, "proceso caído: boom");
    assert.equal(rows[0].code, "EX");
    assert.ok(rows[0].stack.includes("boom"));
  }));

test("proceso: termina aunque una respuesta no acabe y la base no conteste", () =>
  silent(async () => {
    const { exited, lifecycle } = setup({
      options: { drainMs: 50, recordMs: 50 },
      recordFinal: () => new Promise(() => {}),
    });
    const { server, url } = await listen(() => {});
    lifecycle.attach(server, { proc: new EventEmitter() });
    const pending = fetch(url).catch(() => null);
    await once(server, "request");
    lifecycle.onUncaught(new Error("boom"));
    assert.equal(await exited, 1);
    server.closeAllConnections();
    await pending;
  }));

test("proceso: Passenger y las señales cierran con código 0 y una sola fila", async () => {
  for (const [emitirPassenger, evento, motivo] of [
    [true, "exit", "proceso cerrado: Passenger recicló el proceso"],
    [false, "SIGTERM", "proceso cerrado: SIGTERM"],
  ]) {
    const { rows, exited, lifecycle } = setup();
    const proc = new EventEmitter();
    const passenger = new EventEmitter();
    lifecycle.attach(null, { proc, passenger });
    const origen = emitirPassenger ? passenger : proc;
    origen.emit(evento);
    origen.emit(evento);
    assert.equal(await exited, 0);
    assert.deepEqual(rows, [{ scope: "proceso", level: "info", message: motivo }]);
  }
});

test("errorLog: el motivo del cierre se escribe aunque el tope esté agotado", async () => {
  const inserts = [];
  const db = {
    query: async (sql, params) => {
      if (sql.includes("INSERT INTO")) inserts.push(params);
      return { rows: [] };
    },
  };
  const log = createErrorLog({ db, schema: "peru", options: { maxPerMinute: 0 } });
  assert.equal(await log.record({ scope: "a", message: "1" }), false);
  assert.equal(await log.recordFinal({ level: "error", scope: "proceso", message: "proceso caído: x" }), true);
  assert.equal(inserts.length, 1);
});
