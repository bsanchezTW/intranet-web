const crypto = require("node:crypto");
const { promisify } = require("node:util");

/**
 * Hash de contraseñas.
 *
 * Historia:
 *   1. PBKDF2-SHA256, 120 000 iteraciones, síncrono, hash hex + sal hex en
 *      otra columna (password_salt).
 *   2. scrypt N=2^14, r=8, p=5. Necesita ~16 MB de un bloque por cálculo, y
 *      en el hosting compartido de Perú (límite de memoria de la cuenta)
 *      OpenSSL a veces no los consigue: «Deriving bits failed» y el login
 *      responde 500 hasta que la cuenta tiene margen (dic-2026, registrado en
 *      peru.app_errors).
 *   3. Ahora: PBKDF2-SHA256 con 600 000 iteraciones (lo que pide OWASP),
 *      asíncrono (pool de libuv) y sin memoria apreciable:
 *
 *        pbkdf2-sha256$i=600000$<sal base64url>$<hash base64url>
 *
 * verifyPassword acepta los tres formatos y avisa `needsRehash` para los
 * dos anteriores: quien verifica una contraseña correcta guarda el hash
 * nuevo. Un scrypt que falla por memoria se reintenta un par de veces.
 */

const scryptAsync = promisify(crypto.scrypt);
const pbkdf2Async = promisify(crypto.pbkdf2);

const CURRENT = Object.freeze({
  algorithm: "pbkdf2-sha256",
  digest: "sha256",
  iterations: 600000,
  keylen: 32,
  saltBytes: 16,
});
const LEGACY_PBKDF2 = Object.freeze({ iterations: 120000, keylen: 32, digest: "sha256" });
// Tope de memoria para scrypt: 128 * N * r con margen (Node rechaza por
// encima de 32 MB por omisión).
const MAX_MEM = 64 * 1024 * 1024;
const SCRYPT_PREFIX = "scrypt";
const PBKDF2_PREFIX = CURRENT.algorithm;
// Un hash alterado no debe poder pedir horas de CPU.
const MAX_ITERATIONS = 5_000_000;
const SCRYPT_RETRY_DELAYS_MS = [150, 600];

function encodePbkdf2(iterations, salt, hash) {
  return `${PBKDF2_PREFIX}$i=${iterations}$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

function parsePbkdf2(stored) {
  const parts = String(stored).split("$");
  if (parts.length !== 4 || parts[0] !== PBKDF2_PREFIX) return null;
  const match = /^i=(\d+)$/.exec(parts[1]);
  const iterations = match ? Number(match[1]) : NaN;
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_ITERATIONS) return null;
  const salt = Buffer.from(parts[2], "base64url");
  const hash = Buffer.from(parts[3], "base64url");
  if (!salt.length || !hash.length) return null;
  return { iterations, salt, hash };
}

function parseScrypt(stored) {
  const parts = String(stored).split("$");
  if (parts.length !== 4 || parts[0] !== SCRYPT_PREFIX) return null;
  const params = Object.fromEntries(
    parts[1].split(",").map((kv) => {
      const [k, v] = kv.split("=");
      return [k, Number(v)];
    }),
  );
  const { N, r, p } = params;
  if (![N, r, p].every((n) => Number.isInteger(n) && n > 0)) return null;
  // N potencia de 2 y valores acotados: un hash alterado no debe poder
  // pedir gigas de memoria.
  if ((N & (N - 1)) !== 0 || N > 1 << 20 || r > 32 || p > 64) return null;
  const salt = Buffer.from(parts[2], "base64url");
  const hash = Buffer.from(parts[3], "base64url");
  if (!salt.length || !hash.length) return null;
  return { N, r, p, salt, hash };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * scrypt con reintentos: el fallo de OpenSSL por falta de memoria
 * («Deriving bits failed») suele ser pasajero. Otros errores no se reintentan.
 */
async function scryptWithRetry(plain, parsed, deps = {}) {
  const derive = deps.scrypt || scryptAsync;
  const delays = deps.retryDelaysMs || SCRYPT_RETRY_DELAYS_MS;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await derive(plain, parsed.salt, parsed.hash.length, {
        N: parsed.N,
        r: parsed.r,
        p: parsed.p,
        maxmem: MAX_MEM,
      });
    } catch (err) {
      const memoryLike = /deriving bits failed|memory/i.test(String(err && err.message));
      if (!memoryLike || attempt >= delays.length) throw err;
      await wait(delays[attempt]);
    }
  }
}

/** Hash nuevo. Devuelve { hash, salt } listo para users (salt va NULL). */
async function hashPassword(password) {
  const salt = crypto.randomBytes(CURRENT.saltBytes);
  const derived = await pbkdf2Async(String(password), salt, CURRENT.iterations, CURRENT.keylen, CURRENT.digest);
  return { hash: encodePbkdf2(CURRENT.iterations, salt, derived), salt: null };
}

function equalBuffers(a, b) {
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * ¿`password` corresponde a lo guardado? Acepta el formato actual, scrypt y
 * el PBKDF2 hex antiguo. { ok, needsRehash }.
 */
async function verifyPassword(password, { password_hash: stored, password_salt: legacySalt } = {}, deps = {}) {
  if (typeof stored !== "string" || !stored) return { ok: false, needsRehash: false };
  const plain = String(password ?? "");

  if (stored.startsWith(`${PBKDF2_PREFIX}$`)) {
    const parsed = parsePbkdf2(stored);
    if (!parsed) return { ok: false, needsRehash: false };
    const derived = await pbkdf2Async(plain, parsed.salt, parsed.iterations, parsed.hash.length, CURRENT.digest);
    const ok = equalBuffers(derived, parsed.hash);
    return { ok, needsRehash: ok && parsed.iterations !== CURRENT.iterations };
  }

  if (stored.startsWith(`${SCRYPT_PREFIX}$`)) {
    const parsed = parseScrypt(stored);
    if (!parsed) return { ok: false, needsRehash: false };
    const derived = await scryptWithRetry(plain, parsed, deps);
    const ok = equalBuffers(derived, parsed.hash);
    return { ok, needsRehash: ok };
  }

  // Formato antiguo: hash hex con su sal hex en otra columna.
  if (!legacySalt || !/^[0-9a-f]+$/i.test(stored)) return { ok: false, needsRehash: false };
  const derived = await pbkdf2Async(
    plain,
    Buffer.from(String(legacySalt), "hex"),
    LEGACY_PBKDF2.iterations,
    LEGACY_PBKDF2.keylen,
    LEGACY_PBKDF2.digest,
  );
  const ok = equalBuffers(derived, Buffer.from(stored, "hex"));
  return { ok, needsRehash: ok };
}

/** ¿Es el PBKDF2 hex antiguo (sal en otra columna)? */
function isLegacyHash(stored) {
  return (
    typeof stored === "string" &&
    stored !== "" &&
    !stored.startsWith(`${SCRYPT_PREFIX}$`) &&
    !stored.startsWith(`${PBKDF2_PREFIX}$`)
  );
}

module.exports = { hashPassword, verifyPassword, isLegacyHash, CURRENT };
