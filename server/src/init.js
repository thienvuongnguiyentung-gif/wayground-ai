import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_CONFIG_PATH, DEFAULTS, SERVER_ROOT } from "./config.js";

const force = process.argv.includes("--force");
const preset = process.argv.includes("--groq")
  ? "groq"
  : process.argv.includes("--gemini")
    ? "gemini"
    : null;
const configPath = process.env.WGA_CONFIG || DEFAULT_CONFIG_PATH;
const initCommand = preset ? `init:${preset}` : "init";

if (fs.existsSync(configPath) && !force) {
  console.log(`Plik konfiguracji już istnieje: ${configPath}`);
  console.log(`Użyj \`npm run ${initCommand} -- --force\`, aby go nadpisać.`);
  process.exit(0);
}

const PRESETS = {
  groq: {
    provider: "openai",
    model: "",
    openaiBaseUrl: "https://api.groq.com/openai/v1",
    openaiApiKey: String(process.env.GROQ_API_KEY || ""),
    openaiModel: "openai/gpt-oss-120b",
    label: "Groq",
    envName: "GROQ_API_KEY",
    keyUrl: "https://console.groq.com/keys",
  },
  gemini: {
    provider: "openai",
    model: "",
    openaiBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
    openaiApiKey: String(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || ""),
    openaiModel: "gemini-3.5-flash-lite",
    label: "Gemini",
    envName: "GEMINI_API_KEY",
    keyUrl: "https://aistudio.google.com/apikey",
  },
};

const chosen = preset ? PRESETS[preset] : null;

const token = crypto.randomBytes(24).toString("base64url");
const config = {
  host: "0.0.0.0",
  port: DEFAULTS.port,
  token,
  provider: chosen?.provider ?? "opencode",
  model: chosen?.model ?? DEFAULTS.model,
  opencodeUrl: DEFAULTS.opencodeUrl,
  opencodeUsername: DEFAULTS.opencodeUsername,
  opencodePassword: "",
  openaiBaseUrl: chosen?.openaiBaseUrl ?? DEFAULTS.openaiBaseUrl,
  openaiApiKey: chosen?.openaiApiKey ?? "",
  openaiModel: chosen?.openaiModel ?? DEFAULTS.openaiModel,
  timeoutMs: DEFAULTS.timeoutMs,
  maxQuestions: DEFAULTS.maxQuestions,
  requestsPerMinute: DEFAULTS.requestsPerMinute,
};

fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
try {
  fs.chmodSync(configPath, 0o600);
} catch {
  // Windows może nie wspierać chmod; to nie jest błąd krytyczny.
}

console.log("Utworzono konfigurację mostka.\n");
console.log(`Plik:   ${configPath}`);
console.log(`Token:  ${token}\n`);
if (chosen) {
  console.log(`Następne kroki (${chosen.label}):`);
  if (!config.openaiApiKey) {
    console.log(`1. Wygeneruj klucz API: ${chosen.keyUrl}`);
    console.log("2. Wpisz go jako openaiApiKey w config.json.");
    console.log("3. Uruchom mostek: npm start");
    console.log("4. W rozszerzeniu ustaw adres mostka i token powyżej.\n");
  } else {
    console.log(`1. Klucz ${chosen.label} z ${chosen.envName} zapisano w config.json.`);
    console.log("2. Uruchom mostek: npm start");
    console.log("3. W rozszerzeniu ustaw adres mostka i token powyżej.\n");
  }
} else {
  console.log("Następne kroki:");
  console.log("1. Uruchom OpenCode w osobnym terminalu:");
  console.log('   OPENCODE_PASSWORD="twoje-haslo" opencode serve --port 4096');
  console.log("2. Wpisz to samo hasło jako opencodePassword w config.json.");
  console.log("3. Uruchom mostek: npm start");
  console.log("4. W rozszerzeniu ustaw adres mostka i token powyżej.\n");
}
console.log(`Podgląd: ${path.relative(SERVER_ROOT, configPath)} (uprawnienia 600)`);
