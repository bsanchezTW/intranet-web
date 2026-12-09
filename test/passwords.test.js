const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const { hashPassword, verifyPassword, isLegacyHash, CURRENT } = require("../src/services/auth/passwords");

/*
  Contraseñas: PBKDF2-SHA256 600 000 asíncrono con sus parámetros en el
  propio hash. scrypt (que falla por memoria en el hosting de Perú) y el
  PBKDF2 hex antiguo se aceptan para migrarlos al iniciar sesión.
*/

function legacy(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.pbkdf2Sync(password, Buffer.from(salt, "hex"), 120000, 32, "sha256").toString("hex");
  return { password_hash: hash, password_salt: salt };
}

function scryptHash(password, { N = 16384, r = 8, p = 5 } = {}) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 32, { N, r, p, maxmem: 64 * 1024 * 1024 });
  return `scrypt$N=${N},r=${r},p=${p}$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

describe("hashPassword / verifyPassword", () => {
  it("el hash nuevo es PBKDF2-SHA256 600 000 con sus parámetros y sin columna de sal", async () => {
    const { hash, salt } = await hashPassword("Clave#2026");
    assert.match(hash, /^pbkdf2-sha256\$i=600000\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    assert.equal(salt, null);
    assert.equal(CURRENT.iterations, 600000);
    assert.deepEqual(await verifyPassword("Clave#2026", { password_hash: hash }), { ok: true, needsRehash: false });
    assert.equal((await verifyPassword("clave#2026", { password_hash: hash })).ok, false);
    assert.equal(isLegacyHash(hash), false);
  });

  it("acepta scrypt (el formato anterior) y pide migrarlo", async () => {
    const guardado = scryptHash("Clave#2026");
    assert.deepEqual(await verifyPassword("Clave#2026", { password_hash: guardado }), { ok: true, needsRehash: true });
    assert.deepEqual(await verifyPassword("otra", { password_hash: guardado }), { ok: false, needsRehash: false });
    assert.equal(isLegacyHash(guardado), false);
  });

  it("scrypt sin memoria («Deriving bits failed») se reintenta; otros errores no", async () => {
    const guardado = { password_hash: scryptHash("x", { N: 1024, r: 8, p: 1 }) };
    let intentos = 0;
    const flaky = async (...args) => {
      intentos += 1;
      if (intentos < 3) throw new Error("Deriving bits failed");
      return crypto.scryptSync(args[0], args[1], args[2], args[3]);
    };
    const deps = { scrypt: flaky, retryDelaysMs: [1, 1] };
    assert.deepEqual(await verifyPassword("x", guardado, deps), { ok: true, needsRehash: true });
    assert.equal(intentos, 3);

    intentos = 0;
    const siempre = async () => {
      intentos += 1;
      throw new Error("Deriving bits failed");
    };
    await assert.rejects(verifyPassword("x", guardado, { scrypt: siempre, retryDelaysMs: [1, 1] }), /Deriving bits failed/);
    assert.equal(intentos, 3, "1 intento + 2 reintentos");

    intentos = 0;
    const otro = async () => {
      intentos += 1;
      throw new Error("otra cosa");
    };
    await assert.rejects(verifyPassword("x", guardado, { scrypt: otro, retryDelaysMs: [1, 1] }), /otra cosa/);
    assert.equal(intentos, 1);
  });

  it("un PBKDF2 nuevo alterado para pedir horas de CPU se rechaza sin calcular", async () => {
    for (const malo of ["pbkdf2-sha256$i=999999999$AAAA$AAAA", "pbkdf2-sha256$i=0$AAAA$AAAA", "pbkdf2-sha256$x$AAAA$AAAA", "pbkdf2-sha256$basura"]) {
      assert.deepEqual(await verifyPassword("x", { password_hash: malo }), { ok: false, needsRehash: false }, malo);
    }
  });

  it("dos hashes de la misma clave son distintos (sal aleatoria)", async () => {
    const [a, b] = await Promise.all([hashPassword("x"), hashPassword("x")]);
    assert.notEqual(a.hash, b.hash);
  });

  it("acepta el PBKDF2 antiguo y pide migrarlo", async () => {
    const guardado = legacy("Vieja#2026");
    assert.equal(isLegacyHash(guardado.password_hash), true);
    assert.deepEqual(await verifyPassword("Vieja#2026", guardado), { ok: true, needsRehash: true });
    assert.deepEqual(await verifyPassword("otra", guardado), { ok: false, needsRehash: false });
    assert.equal((await verifyPassword("Vieja#2026", { password_hash: guardado.password_hash })).ok, false, "sin sal no hay verificación");
  });

  it("un PBKDF2 nuevo con menos iteraciones pide rehash", async () => {
    const salt = crypto.randomBytes(16);
    const derived = crypto.pbkdf2Sync("x", salt, 1000, 32, "sha256");
    const viejo = `pbkdf2-sha256$i=1000$${salt.toString("base64url")}$${derived.toString("base64url")}`;
    assert.deepEqual(await verifyPassword("x", { password_hash: viejo }), { ok: true, needsRehash: true });
  });

  it("un hash alterado para pedir memoria enorme se rechaza sin calcular", async () => {
    for (const malo of [
      "scrypt$N=1073741824,r=8,p=5$AAAA$AAAA",
      "scrypt$N=1000,r=8,p=5$AAAA$AAAA",
      "scrypt$N=16384,r=999,p=5$AAAA$AAAA",
      "scrypt$N=16384$AAAA$AAAA",
      "scrypt$basura",
    ]) {
      assert.deepEqual(await verifyPassword("x", { password_hash: malo }), { ok: false, needsRehash: false }, malo);
    }
  });

  it("vacíos o tipos raros no verifican", async () => {
    assert.equal((await verifyPassword("x", {})).ok, false);
    assert.equal((await verifyPassword("x", { password_hash: null })).ok, false);
    assert.equal((await verifyPassword(undefined, legacy("x"))).ok, false);
  });

  it("no bloquea el event loop mientras calcula", async () => {
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 1);
    await Promise.all([hashPassword("a"), hashPassword("b"), hashPassword("c")]);
    clearInterval(timer);
    assert.ok(ticks > 0, "el intervalo siguió corriendo durante el hash");
  });
});
