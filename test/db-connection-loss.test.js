const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { Pool } = require("pg");

const { attachPoolHandlers } = require("../src/db");
const logger = require("../src/utils/logger");

// pg-pool real con conexiones de mentira: lo que se prueba es qué oyentes
// quedan puestos al prestar y devolver.
class FakeClient extends EventEmitter {
  constructor() {
    super();
    this._queryable = true;
  }
  connect(cb) {
    process.nextTick(cb);
  }
  end(cb) {
    if (cb) process.nextTick(cb);
  }
}

function cut(client, message) {
  client._queryable = false;
  client.emit("error", new Error(message));
}

async function withLog(run) {
  const seen = [];
  const { error } = console;
  console.error = () => {};
  logger.setErrorSink((entry) => seen.push(entry.message));
  try {
    await run(seen);
  } finally {
    logger.setErrorSink(null);
    logger.reset();
    console.error = error;
  }
}

test("db: un corte con la conexión prestada no lanza, se registra y se descarta", async () => {
  await withLog(async (seen) => {
    const pool = new Pool({ Client: FakeClient });
    attachPoolHandlers(pool);
    const client = await pool.connect();
    assert.doesNotThrow(() => cut(client, "corte en pausa"));
    assert.deepEqual(seen, ["corte en pausa"]);
    client.release();
    assert.equal(pool.totalCount, 0, "la conexión rota no vuelve al pool");
    await pool.end();
  });
});

test("db: reusar conexiones no acumula oyentes y un corte ociosa se registra una vez", async () => {
  await withLog(async (seen) => {
    const pool = new Pool({ Client: FakeClient });
    attachPoolHandlers(pool);
    let client;
    for (let i = 0; i < 15; i += 1) {
      client = await pool.connect();
      assert.equal(client.listenerCount("error"), 1);
      client.release();
    }
    assert.doesNotThrow(() => cut(client, "corte ociosa"));
    assert.deepEqual(seen, ["corte ociosa"]);
    await pool.end();
  });
});
