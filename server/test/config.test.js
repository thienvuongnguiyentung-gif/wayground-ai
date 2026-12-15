import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig, publicConfig } from "../src/config.js";

function tempConfig(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wga-config-"));
  const file = path.join(dir, "config.json");
  fs.writeFileSync(file, JSON.stringify(content, null, 2));
  return file;
}

test("wczytuje plik konfiguracji i nadpisuje go zmiennymi środowiska", () => {
  const configPath = tempConfig({
    host: "127.0.0.1",
    port: 8787,
    token: "z-pliku",
    provider: "mock",
    model: "mock/mock",
  });
  const config = loadConfig({
    configPath,
    env: { WGA_PORT: "9999", WGA_HOST: "0.0.0.0" },
  });
  assert.equal(config.port, 9999);
  assert.equal(config.host, "0.0.0.0");
  assert.equal(config.token, "z-pliku");
  assert.equal(config.provider, "mock");
  assert.equal(config.configFileExists, true);

  const pub = publicConfig(config);
  assert.equal(pub.port, 9999);
  assert.equal(pub.token, undefined);
  assert.equal(pub.opencodePassword, undefined);
  assert.equal(pub.openaiApiKey, undefined);
});

test("bez pliku i bez WGA_TOKEN zgłasza czytelny błąd", () => {
  const missing = path.join(os.tmpdir(), `wga-missing-${Date.now()}.json`);
  assert.throws(
    () => loadConfig({ configPath: missing, env: {} }),
    /Brak pliku konfiguracji|Brak tokenu/
  );
});

test("provider opencode wymaga hasła", () => {
  const configPath = tempConfig({
    token: "token",
    provider: "opencode",
    opencodePassword: "",
  });
  assert.throws(() => loadConfig({ configPath, env: {} }), /Brak hasła OpenCode/);
});

test("publicConfig pokazuje model dostawcy OpenAI-compatible", () => {
  const configPath = tempConfig({
    token: "token",
    provider: "openai",
    model: "opencode/stary-model",
    openaiBaseUrl: "https://api.groq.com/openai/v1",
    openaiApiKey: "gsk_test",
    openaiModel: "openai/gpt-oss-120b",
  });
  const config = loadConfig({ configPath, env: {} });
  assert.equal(publicConfig(config).model, "openai/gpt-oss-120b");
});

test("nieznany provider jest odrzucany", () => {
  const configPath = tempConfig({ token: "token", provider: "magic" });
  assert.throws(() => loadConfig({ configPath, env: {} }), /Nieznany provider/);
});

test("adres URL jest normalizowany, a limity przycinane", () => {
  const configPath = tempConfig({
    token: "token",
    provider: "mock",
    opencodeUrl: "http://127.0.0.1:4096///",
    timeoutMs: 1,
    maxQuestions: 999,
    requestsPerMinute: -5,
  });
  const config = loadConfig({ configPath, env: {} });
  assert.equal(config.opencodeUrl, "http://127.0.0.1:4096");
  assert.equal(config.timeoutMs, 5000);
  assert.equal(config.maxQuestions, 25);
  assert.equal(config.requestsPerMinute, 0);
});
