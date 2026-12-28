const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");

const { createBlackBox, safeRoute } = require("../src/services/errorLog/blackBox");
const { parseLimits, parseStatus, describeLimits } = require("../src/services/errorLog/processLimits");
const { parseVersion } = require("../src/utils/appVersion");

const memory = () => ({ rss: 140, peak: 156, virtual: 11000, data: 170 });

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "caja-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const box = (pid, extra = {}) => {
    const created = createBlackBox({ country: "PE", version: "abc1234", dir, pid, memory, alive: () => false, ...extra });
    t.after(() => created.stop());
    return created;
  };
  return { dir, box };
}

function request(box, url) {
  const res = new EventEmitter();
  box.middleware({ method: "GET", originalUrl: url }, res, () => {});
  return res;
}

test("caja negra: el siguiente proceso informa qué hacía el que murió", async (t) => {
  const { dir, box } = setup(t);
  const dead = box(101);
  dead.start();
  request(dead, "/rrhh/personal").emit("close");
  request(dead, "/noticias?token=secreto");
  assert.equal(fs.statSync(dead.file).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(dead.file, "utf8").includes("secreto"));

  const rows = [];
  const next = box(102);
  next.start();
  assert.equal(await next.collect(async (row) => rows.push(row) > 0), 1);
  assert.equal(rows[0].level, "error");
  assert.equal(rows[0].scope, "proceso");
  assert.match(rows[0].message, /^proceso muerto sin cierre: pid 101, versión abc1234/);
  assert.match(rows[0].message, /residente 140 MB \(máx\. 156\)/);
  assert.match(rows[0].message, /atendió 1 peticiones; en curso: GET \/noticias \(/);
  assert.deepEqual(fs.readdirSync(dir), ["PE-102.json"], "se informa una vez y no toca el propio");
});

test("caja negra: no informa vivos, otro país ni cierres registrados", async (t) => {
  const { box } = setup(t);
  box(201).start();
  box(202, { country: "CL" }).start();
  const closed = box(203);
  closed.start();
  closed.remove();
  const rows = [];
  await box(204, { alive: () => true }).collect(async (row) => rows.push(row) > 0);
  assert.equal(rows.length, 0);
  // Un pid reutilizado parece vivo, pero su latido es viejo.
  const later = box(205, { alive: () => true, now: () => Date.now() + 120000 });
  await later.collect(async (row) => rows.push(row) > 0);
  assert.equal(rows.length, 1);
  assert.match(rows[0].message, /pid 201/);
});

test("caja negra: sin base conserva el archivo, y uno dañado no molesta", async (t) => {
  const { dir, box } = setup(t);
  box(301).start();
  const next = box(302);
  assert.equal(await next.collect(async () => false), 0);
  assert.deepEqual(fs.readdirSync(dir), ["PE-301.json"]);
  fs.writeFileSync(path.join(dir, "PE-303.json"), "{roto");
  const { warn } = console;
  console.warn = () => {};
  try {
    assert.equal(await next.collect(async () => true), 1);
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("caja negra: sin permiso de escritura la petición sigue igual", (t) => {
  const { dir, box } = setup(t);
  fs.writeFileSync(path.join(dir, "archivo"), "");
  const { warn } = console;
  console.warn = () => {};
  let passed = 0;
  try {
    const broken = box(401, { dir: path.join(dir, "archivo", "sub") });
    broken.start();
    broken.middleware({ method: "GET", originalUrl: "/" }, new EventEmitter(), () => (passed += 1));
  } finally {
    console.warn = warn;
  }
  assert.equal(passed, 1);
});

test("caja negra: la ruta no expone firmas ni parámetros", () => {
  const firma = "a".repeat(64);
  assert.equal(safeRoute({ method: "GET", originalUrl: `/media/${firma}/x.png?k=1` }), "GET /media/aaaaaa…/x.png");
});

test("límites: lee /proc y tolera que falte", () => {
  const limits = parseLimits(
    "Limit                     Soft Limit           Hard Limit           Units\n" +
      "Max data size             1073741824           unlimited            bytes\n" +
      "Max processes             100                  100                  processes\n" +
      "Max address space         unlimited            unlimited            bytes\n",
  );
  assert.equal(limits.data, "1024 MB");
  assert.equal(limits.processes, "100");
  assert.equal(limits.virtual, "unlimited");
  assert.equal(parseStatus("VmRSS:\t  136192 kB\n").rss, 133);
  assert.match(describeLimits({ limits: parseLimits(""), memory: parseStatus("") }), /datos \? MB \(tope \?\)/);
});

test("versión: el commit del zip o «local» en una copia de trabajo", () => {
  assert.equal(parseVersion("a9128f6\n"), "a9128f6");
  assert.equal(parseVersion("$Format:%h$"), "local");
});
