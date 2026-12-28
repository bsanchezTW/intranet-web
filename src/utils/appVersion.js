const fs = require("node:fs");
const path = require("node:path");

/**
 * Commit con que se armó el zip de cPanel. `git archive` lo escribe en
 * src/version.txt (export-subst en .gitattributes); en una copia de trabajo
 * el archivo conserva su marcador y la versión es "local".
 */
function parseVersion(text) {
  const value = String(text || "").trim();
  return /^[0-9a-f]{7,40}$/.test(value) ? value : "local";
}

function appVersion() {
  try {
    return parseVersion(fs.readFileSync(path.join(__dirname, "..", "version.txt"), "utf8"));
  } catch {
    return "local";
  }
}

module.exports = { appVersion, parseVersion };
