// src/env.mjs — Safe, hot-reloading ~/.config/kilo/.env loader (zero secret logging)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_CONFIG_DIR =
  process.env.GC_FREEROUTER_CONFIG_DIR ||
  path.join(os.homedir(), ".config", "kilo");

export const DEFAULT_ENV_FILE =
  process.env.GC_FREEROUTER_ENV_FILE ||
  path.join(DEFAULT_CONFIG_DIR, ".env");

export const DEFAULT_LEDGER_FILE =
  process.env.GC_FREEROUTER_LEDGER_FILE ||
  path.join(DEFAULT_CONFIG_DIR, "freerouter-ledger.json");

let cachedMtimeMs = -1;
let cachedFileVars = {};

export function parseDotEnv(content) {
  const result = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const cleaned = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eqIdx = cleaned.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = cleaned.slice(0, eqIdx).trim();
    let val = cleaned.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    result[key] = val;
  }
  return result;
}

export function loadEnv(envFilePath = DEFAULT_ENV_FILE, extraOverrides = {}) {
  try {
    const stat = fs.statSync(envFilePath);
    if (stat.mtimeMs !== cachedMtimeMs) {
      const text = fs.readFileSync(envFilePath, "utf8");
      cachedFileVars = parseDotEnv(text);
      cachedMtimeMs = stat.mtimeMs;
    }
  } catch {
    cachedFileVars = {};
    cachedMtimeMs = -1;
  }

  return {
    ...cachedFileVars,
    ...process.env,
    ...extraOverrides,
  };
}

export function inspectEnvSecurity(envFilePath = DEFAULT_ENV_FILE) {
  try {
    const stat = fs.statSync(envFilePath);
    const modeOctal = (stat.mode & 0o777).toString(8).padStart(3, "0");
    const isSecure = (stat.mode & 0o077) === 0;
    return {
      exists: true,
      path: envFilePath,
      modeOctal,
      isSecure,
    };
  } catch {
    return {
      exists: false,
      path: envFilePath,
      modeOctal: null,
      isSecure: true,
    };
  }
}
