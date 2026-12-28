const dns = require("dns");
const net = require("net");
const { Pool } = require("pg");

if (typeof dns.setDefaultResultOrder === "function") {
  dns.setDefaultResultOrder("ipv4first");
}
if (typeof net.setDefaultAutoSelectFamily === "function") {
  net.setDefaultAutoSelectFamily(false);
}

const {
  postgresStartupOptions,
  searchPathStatement,
} = require("./config/supabaseProjects");
const { isIdPrimaryKeyCollision } = require("./utils/idCollision");
const logger = require("./utils/logger");
const { resolveDbSsl, isUnverifiedTls, connectionStringForSsl } = require("./config/dbSsl");

const DEFAULT_POOL_MAX = 8;
const DEFAULT_CONNECT_TIMEOUT_MS = 10000;
const DEFAULT_IDLE_TIMEOUT_MS = 30000;

function looksLikeSupabaseHost() {
  const host = process.env.DB_HOST || "";
  const databaseUrl = process.env.DATABASE_URL || "";
  return (
    host.includes("supabase.co") ||
    host.includes("supabase.com") ||
    databaseUrl.includes("supabase.co") ||
    databaseUrl.includes("supabase.com")
  );
}

let unverifiedTlsWarned = false;

/** TLS de la conexión (config/dbSsl). Avisa una vez si no se verifica. */
function resolveSsl() {
  const ssl = resolveDbSsl(process.env);
  if (isUnverifiedTls(ssl) && !unverifiedTlsWarned) {
    unverifiedTlsWarned = true;
    logger.warn(
      "db",
      "TLS sin verificar el certificado del servidor: define DB_SSL_CA con la CA de Supabase",
    );
  }
  return ssl;
}

function postgresOptionsForCountry(country = process.env.COUNTRY) {
  const raw = String(country || "").trim();
  if (!raw) return undefined;
  return postgresStartupOptions(raw);
}

function lookupIpv4(hostname, _options, callback) {
  dns.lookup(hostname, { family: 4 }, callback);
}

function poolLimits() {
  const max = Number(process.env.DB_POOL_MAX);
  const connectionTimeoutMillis = Number(process.env.DB_CONNECT_TIMEOUT_MS);
  const idleTimeoutMillis = Number(process.env.DB_IDLE_TIMEOUT_MS);
  return {
    max: Number.isFinite(max) && max > 0 ? max : DEFAULT_POOL_MAX,
    connectionTimeoutMillis: Number.isFinite(connectionTimeoutMillis) && connectionTimeoutMillis > 0
      ? connectionTimeoutMillis
      : DEFAULT_CONNECT_TIMEOUT_MS,
    idleTimeoutMillis: Number.isFinite(idleTimeoutMillis) && idleTimeoutMillis > 0
      ? idleTimeoutMillis
      : DEFAULT_IDLE_TIMEOUT_MS,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000,
  };
}

function currentPoolPort() {
  if (process.env.DATABASE_URL?.trim()) {
    try {
      return Number(new URL(process.env.DATABASE_URL.trim()).port || 5432);
    } catch {
      return 5432;
    }
  }
  return process.env.DB_PORT ? Number(process.env.DB_PORT) : 5432;
}

function createPool() {
  const ssl = resolveSsl();
  const options = postgresOptionsForCountry();
  const extra = options ? { options } : {};
  const limits = poolLimits();
  const lookup = looksLikeSupabaseHost() ? { lookup: lookupIpv4 } : {};

  if (process.env.DATABASE_URL?.trim()) {
    return new Pool({
      connectionString: connectionStringForSsl(process.env.DATABASE_URL.trim(), ssl),
      ssl,
      ...extra,
      ...limits,
      ...lookup,
    });
  }

  return new Pool({
    host: process.env.DB_HOST,
    port: currentPoolPort(),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD || process.env.DB_PASS,
    database: process.env.DB_NAME,
    ssl,
    ...extra,
    ...limits,
    ...lookup,
  });
}

function isNetworkUnreachable(err) {
  if (!err) return false;
  const code = err.code;
  if (
    code === "ECONNREFUSED" ||
    code === "ETIMEDOUT" ||
    code === "ENETUNREACH" ||
    code === "EHOSTUNREACH" ||
    code === "EAI_AGAIN"
  ) {
    return true;
  }
  if (Array.isArray(err.errors) && err.errors.some(isNetworkUnreachable)) {
    return true;
  }
  // "timeout exceeded when trying to connect" es la cola del pool (no hay
  // cliente libre). No es un fallo de red: cambiar de puerto no lo arregla.
  return /ECONNREFUSED|Connection terminated due to connection timeout|AggregateError/i.test(
    String(err.message || err),
  );
}

function alternatePoolerPort(port) {
  if (port === 5432) return 6543;
  if (port === 6543) return 5432;
  return null;
}

/**
 * Cambia 5432↔6543 sólo si esta instancia todavía no logró una consulta y no
 * quedan clientes vivos. Un timeout con otras conexiones a medio abrir no
 * debe tirar el pool: cada login nuevo al pooler es caro y el cambio las corta.
 */
function shouldSwitchPoolerPort(err, state) {
  if (!state || state.connectedOnce || state.alternatePortTried) return false;
  if ((state.totalCount || 0) > 0) return false;
  if (!state.supabaseHost || !isNetworkUnreachable(err)) return false;
  return alternatePoolerPort(state.port) != null;
}

function setPoolPort(port) {
  if (process.env.DATABASE_URL?.trim()) {
    try {
      const parsed = new URL(process.env.DATABASE_URL.trim());
      parsed.port = String(port);
      process.env.DATABASE_URL = parsed.toString();
    } catch {
      // DB_PORT cubre el caso de URL ilegible.
    }
  }
  process.env.DB_PORT = String(port);
}

/**
 * pg-pool sólo escucha los errores de una conexión mientras está ociosa: al
 * prestarla (getClient, pool.connect) quita su oyente. Si la base la corta en
 * una pausa entre dos consultas de una transacción, ese "error" sin oyente
 * tumba el proceso y con él todas las respuestas en curso. Por eso cada
 * conexión lleva un oyente propio toda su vida. La consulta siguiente falla
 * con un error normal, que la ruta sí maneja, y el pool descarta la conexión.
 */
function attachPoolHandlers(target) {
  const lent = new WeakSet();
  target.on("acquire", (client) => lent.add(client));
  target.on("release", (_err, client) => lent.delete(client));
  target.on("connect", (client) => {
    client.on("error", (error) => {
      // Ociosa: ya la informa el "error" del pool.
      if (lent.has(client)) logger.error("db", error);
    });
  });
  target.on("error", (error) => {
    logger.error("db", error);
  });
}

function logFirstConnection(result) {
  if (firstConnectLogged) return;
  firstConnectLogged = true;
  const row = (result && result.rows && result.rows[0]) || {};
  logger.info(
    "db",
    `conectado ${row.db_user || "?"} schema=${row.schema || "?"} puerto=${row.port || "?"} en ${Date.now() - poolCreatedAt}ms`,
  );
}

function replacePool(next) {
  const previous = pool;
  pool = next;
  attachPoolHandlers(pool);
  // Conserva sus oyentes: un corte mientras se cierra emitiría "error" sin nadie.
  previous.end().catch(() => {});
}

async function withPoolerPortFallback(operation) {
  try {
    const result = await operation();
    connectedOnce = true;
    return result;
  } catch (err) {
    const from = currentPoolPort();
    const to = alternatePoolerPort(from);
    if (
      !shouldSwitchPoolerPort(err, {
        connectedOnce,
        alternatePortTried,
        totalCount: pool.totalCount,
        supabaseHost: looksLikeSupabaseHost(),
        port: from,
      })
    ) {
      throw err;
    }
    alternatePortTried = true;
    firstConnectLogged = false;
    logger.warn(
      "db",
      `puerto ${from} inalcanzable (${err.code || "sin code"}); reintentando pooler en ${to}`,
    );
    setPoolPort(to);
    replacePool(createPool());
    const result = await operation();
    connectedOnce = true;
    return result;
  }
}

async function applySearchPath(client, country = process.env.COUNTRY) {
  await client.query(searchPathStatement(country));
}

const IDENTITY_SQL =
  "SELECT current_user AS db_user, current_schema() AS schema, inet_server_port() AS port";

let pool = createPool();
const poolCreatedAt = Date.now();
let firstConnectLogged = false;
let alternatePortTried = false;
let connectedOnce = false;
let warmPromise = null;
// El pooler en modo transacción (cPanel → :6543) ignora `options=-c search_path`.
// Si una consulta choca con "relation does not exist", pasamos a SET explícito.
let forceSearchPath = false;

attachPoolHandlers(pool);

function warmPool() {
  if (!warmPromise) {
    const attempt = withPoolerPortFallback(() => pool.query(IDENTITY_SQL))
      .then((result) => {
        logFirstConnection(result);
      })
      .catch((error) => {
        logger.error("db", error);
        if (warmPromise === attempt) warmPromise = null;
      });
    warmPromise = attempt;
  }
  return warmPromise;
}

async function getClient() {
  return withPoolerPortFallback(async () => {
    const client = await pool.connect();
    try {
      await applySearchPath(client);
    } catch (error) {
      client.release();
      throw error;
    }
    return client;
  });
}

function isMissingRelationError(err) {
  return Boolean(err && (err.code === "42P01" || err.code === "3F000"));
}

async function queryWithSearchPath(text, params) {
  const client = await pool.connect();
  try {
    await applySearchPath(client);
    return await client.query(text, params);
  } finally {
    client.release();
  }
}

async function query(text, params) {
  return withPoolerPortFallback(async () => {
    if (forceSearchPath) {
      return queryWithSearchPath(text, params);
    }
    try {
      return await pool.query(text, params);
    } catch (err) {
      if (!isMissingRelationError(err)) throw err;
      forceSearchPath = true;
      logger.warn(
        "db",
        "el pooler no aplicó search_path; se fija el schema del país en cada consulta",
      );
      return queryWithSearchPath(text, params);
    }
  });
}

async function queryRetryIdCollision(text, params, maxAttempts = 8) {
  let lastErr;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      return await query(text, params);
    } catch (err) {
      lastErr = err;
      if (!isIdPrimaryKeyCollision(err) || attempt === maxAttempts - 1) {
        throw err;
      }
    }
  }
  throw lastErr;
}

function getPoolDiagnostics() {
  let searchPathSql = null;
  try {
    searchPathSql = searchPathStatement(process.env.COUNTRY);
  } catch {
    searchPathSql = null;
  }
  return {
    forceSearchPath,
    firstConnectLogged,
    totalCount: pool.totalCount,
    idleCount: pool.idleCount,
    waitingCount: pool.waitingCount,
    startupOptions: postgresOptionsForCountry() || null,
    searchPathSql,
    actualPort: currentPoolPort(),
    alternatePortTried,
  };
}

module.exports = {
  query,
  queryRetryIdCollision,
  isIdPrimaryKeyCollision,
  isMissingRelationError,
  isNetworkUnreachable,
  shouldSwitchPoolerPort,
  getClient,
  get pool() {
    return pool;
  },
  applySearchPath,
  searchPathStatement,
  postgresOptionsForCountry,
  currentPoolPort,
  getPoolDiagnostics,
  attachPoolHandlers,
  warmPool,
};
