import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_ROOT = path.resolve(here, "..");
export const DEFAULT_CONFIG_PATH = path.join(SERVER_ROOT, "config.json");

export const DEFAULTS = Object.freeze({
  host: "127.0.0.1",
  port: 8787,
  token: "",
  provider: "opencode",
  model: "opencode/deepseek-v4.1-flash-free",
  opencodeUrl: "http://127.0.0.1:4096",
  opencodeUsername: "opencode",
  opencodePassword: "",
  openaiBaseUrl: "https://api.openai.com/v1",
  openaiApiKey: "",
  openaiModel: "gpt-4o-mini",
  timeoutMs: 90_000,
  maxQuestions: 10,
  requestsPerMinute: 30,
});

function trimUrl(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

function toInt(value, fallback) {
  const n = Number.parseInt(String(value), 10);
  return Number.isFinite(n) ? n : fallback;
}

function readJsonFile(file) {
  const raw = fs.readFileSync(file, "utf8");
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Nie mogę sparsować ${file}: ${err.message}`);
  }
}

function envOverrides(env) {
  const out = {};
  const map = [
    ["WGA_HOST", "host", String],
    ["WGA_PORT", "port", Number],
    ["WGA_TOKEN", "token", String],
    ["WGA_PROVIDER", "provider", String],
    ["WGA_MODEL", "model", String],
    ["OPENCODE_URL", "opencodeUrl", String],
    ["OPENCODE_USERNAME", "opencodeUsername", String],
    ["OPENCODE_PASSWORD", "opencodePassword", String],
    ["OPENAI_BASE_URL", "openaiBaseUrl", String],
    ["OPENAI_API_KEY", "openaiApiKey", String],
    ["WGA_OPENAI_MODEL", "openaiModel", String],
    ["WGA_TIMEOUT_MS", "timeoutMs", Number],
    ["WGA_MAX_QUESTIONS", "maxQuestions", Number],
    ["WGA_REQUESTS_PER_MINUTE", "requestsPerMinute", Number],
  ];
  for (const [envName, key, cast] of map) {
    if (env[envName] === undefined || env[envName] === "") continue;
    const raw = env[envName];
    out[key] = cast === Number ? toInt(raw, DEFAULTS[key]) : raw;
  }
  return out;
}

export function loadConfig(options = {}) {
  const env = options.env || process.env;
  const configPath = options.configPath || env.WGA_CONFIG || DEFAULT_CONFIG_PATH;
  const allowMissing = Boolean(options.allowMissing);
  const allowMissingToken = Boolean(options.allowMissingToken);

  let fileConfig = {};
  let fileExists = false;
  if (fs.existsSync(configPath)) {
    fileConfig = readJsonFile(configPath);
    fileExists = true;
  } else if (!allowMissing && !env.WGA_TOKEN) {
    throw new Error(
      `Brak pliku konfiguracji: ${configPath}\n` +
        "Uruchom `npm run init`, aby utworzyć config.json i wygenerować token."
    );
  }

  const config = {
    ...DEFAULTS,
    ...fileConfig,
    ...envOverrides(env),
  };

  config.host = String(config.host || DEFAULTS.host).trim();
  config.port = toInt(config.port, DEFAULTS.port);
  config.token = String(config.token || "").trim();
  config.provider = String(config.provider || DEFAULTS.provider).trim().toLowerCase();
  config.model = String(config.model || "").trim();
  config.opencodeUrl = trimUrl(config.opencodeUrl || DEFAULTS.opencodeUrl);
  config.opencodeUsername = String(config.opencodeUsername || DEFAULTS.opencodeUsername).trim();
  config.opencodePassword = String(config.opencodePassword || "");
  config.openaiBaseUrl = trimUrl(config.openaiBaseUrl || DEFAULTS.openaiBaseUrl);
  config.openaiApiKey = String(config.openaiApiKey || "");
  config.openaiModel = String(config.openaiModel || DEFAULTS.openaiModel).trim();
  config.timeoutMs = Math.max(5_000, Math.min(180_000, toInt(config.timeoutMs, DEFAULTS.timeoutMs)));
  config.maxQuestions = Math.max(1, Math.min(25, toInt(config.maxQuestions, DEFAULTS.maxQuestions)));
  config.requestsPerMinute = Math.max(0, Math.min(600, toInt(config.requestsPerMinute, DEFAULTS.requestsPerMinute)));

  if (!["opencode", "openai", "mock"].includes(config.provider)) {
    throw new Error(`Nieznany provider "${config.provider}". Dozwolone: opencode, openai, mock.`);
  }
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new Error(`Nieprawidłowy port: ${config.port}`);
  }
  if (!config.token && !allowMissingToken) {
    throw new Error(
      "Brak tokenu mostka. Ustaw WGA_TOKEN albo uruchom `npm run init` i skopiuj token z config.json."
    );
  }
  if (config.provider === "opencode" && !config.opencodePassword) {
    throw new Error(
      "Brak hasła OpenCode. Ustaw opencodePassword w config.json lub OPENCODE_PASSWORD. " +
        "Hasło jest wypisywane przez `opencode serve`."
    );
  }
  if (config.provider === "openai" && !config.openaiApiKey) {
    throw new Error("Brak openaiApiKey dla providera openai (np. klucz Gemini lub Groq).");
  }

  return {
    ...config,
    configPath,
    configFileExists: fileExists,
  };
}

function effectiveModel(config) {
  if (config.provider === "openai") return config.openaiModel;
  if (config.provider === "mock") return "mock";
  return config.model;
}

export function publicConfig(config) {
  return {
    provider: config.provider,
    model: effectiveModel(config),
    host: config.host,
    port: config.port,
    maxQuestions: config.maxQuestions,
    requestsPerMinute: config.requestsPerMinute,
    configFileExists: config.configFileExists,
  };
}
