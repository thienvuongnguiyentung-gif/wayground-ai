/* global browser, chrome, WaygroundGemini */
(() => {
  "use strict";

  const api = globalThis.browser || globalThis.chrome;
  if (!api) return;

  const GEMINI = globalThis.WaygroundGemini;
  const DEFAULT_SETTINGS = GEMINI?.DEFAULT_SETTINGS || {
    provider: "gemini",
    geminiApiKey: "",
    bridgeUrl: "",
    bridgeToken: "",
    model: "gemini-3.1-flash-lite-preview",
    customInstructions: "",
    autoScan: true,
  };

  const ALLOWED_PATHS = new Set(["/api/health", "/api/models", "/api/answer", "/api/chat"]);
  const ALLOWED_PAGE =
    /^https?:\/\/([a-z0-9-]+\.)*(wayground\.com|quizizz\.com)\//i;
  const LOCAL_PAGE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i;

  function callApi(fn, ...args) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve(value);
      };
      let maybe;
      try {
        maybe = fn(...args, (value) => {
          const lastError = api?.runtime?.lastError;
          if (lastError) finish(new Error(lastError.message || String(lastError)));
          else finish(null, value);
        });
      } catch (err) {
        try {
          maybe = fn(...args);
        } catch (err2) {
          finish(err2);
          return;
        }
      }
      if (maybe && typeof maybe.then === "function") {
        maybe.then((value) => finish(null, value), (err) => finish(err));
      }
    });
  }

  async function storageGet(keys) {
    try {
      const result = await callApi(api.storage.local.get.bind(api.storage.local), keys);
      return result || {};
    } catch {
      return {};
    }
  }

  async function getSettings() {
    const stored = await storageGet([
      "provider",
      "geminiApiKey",
      "bridgeUrl",
      "bridgeToken",
      "model",
      "customInstructions",
      "autoScan",
    ]);
    const activeKey = String(
      stored.geminiApiKey !== undefined ? stored.geminiApiKey : DEFAULT_SETTINGS.geminiApiKey
    ).trim();
    const rawModel = String(stored.model || DEFAULT_SETTINGS.model).trim();
    const safeModel = GEMINI?.sanitizeModel ? GEMINI.sanitizeModel(rawModel, activeKey) : rawModel;
    return {
      ...DEFAULT_SETTINGS,
      ...stored,
      provider: stored.provider || DEFAULT_SETTINGS.provider,
      geminiApiKey: activeKey,
      bridgeUrl: String(stored.bridgeUrl || DEFAULT_SETTINGS.bridgeUrl).replace(/\/+$/, ""),
      model: safeModel,
      customInstructions: String(stored.customInstructions || "").trim(),
      autoScan: stored.autoScan === undefined ? DEFAULT_SETTINGS.autoScan : Boolean(stored.autoScan),
    };
  }

  function normalizeBase(value) {
    const raw = String(value || "").trim().replace(/\/+$/, "");
    if (!raw) throw new Error("Adres mostka jest pusty. Ustaw go w panelu ustawień.");
    let url;
    try {
      url = new URL(raw);
    } catch {
      throw new Error("Adres mostka jest nieprawidłowy. Podaj pełny adres, np. https://twoj-host:8787.");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("Adres mostka musi zaczynać się od http:// lub https://.");
    }
    return url.href.replace(/\/+$/, "");
  }

  async function requestBridge({ path, method = "GET", body, timeoutMs = 90_000 }) {
    if (!ALLOWED_PATHS.has(path)) {
      return { ok: false, status: 400, error: "Niedozwolona ścieżka API." };
    }

    const settings = await getSettings();
    if (settings.provider !== "bridge") {
      if (!GEMINI?.requestGemini) {
        return { ok: false, status: 500, error: "Brak modułu WaygroundGemini." };
      }
      return GEMINI.requestGemini({ path, method, body, timeoutMs }, settings);
    }

    let base;
    try {
      base = normalizeBase(settings.bridgeUrl);
    } catch (err) {
      return { ok: false, status: 0, error: err.message };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1_000, Math.min(150_000, timeoutMs)));
    const headers = { Accept: "application/json" };
    if (settings.bridgeToken) headers.Authorization = `Bearer ${settings.bridgeToken}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";

    try {
      const res = await fetch(`${base}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await res.text();
      let data = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = null;
        }
      }
      if (!res.ok) {
        const message =
          data?.error?.message ||
          data?.message ||
          (res.status === 401
            ? "Mostek odrzucił token. Sprawdź token w ustawieniach."
            : `Mostek odpowiedział HTTP ${res.status}.`);
        return { ok: false, status: res.status, error: message };
      }
      return { ok: true, status: res.status, data };
    } catch (err) {
      let message;
      if (err?.name === "AbortError") {
        message = "Mostek nie odpowiedział w wyznaczonym czasie.";
      } else if (/NetworkError|Failed to fetch|Load failed/i.test(err?.message || "")) {
        message =
          "Nie mogę połączyć się z mostkiem. Sprawdź adres, sieć i HTTPS na iOS. " +
          "Szczegóły: " +
          err.message;
      } else {
        message = `Błąd połączenia z mostkiem: ${err.message}`;
      }
      return { ok: false, status: 0, error: message };
    } finally {
      clearTimeout(timer);
    }
  }

  async function sendToTab(tabId, message) {
    try {
      const response = await callApi(api.tabs.sendMessage.bind(api.tabs), tabId, message);
      return { ok: true, response };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  async function getActiveTab() {
    try {
      const tabs = await callApi(api.tabs.query.bind(api.tabs), {
        active: true,
        currentWindow: true,
      });
      return tabs?.[0] || null;
    } catch {
      return null;
    }
  }

  function tabPageError(tab) {
    const url = String(tab?.url || "");
    if (url && !ALLOWED_PAGE.test(url) && !LOCAL_PAGE.test(url)) {
      return "Otwórz stronę Wayground (albo lokalny test) i spróbuj ponownie.";
    }
    return "";
  }

  async function handleActiveCommand(command) {
    const tab = await getActiveTab();
    if (!tab?.id) return { ok: false, error: "Brak aktywnej karty." };
    const pageError = tabPageError(tab);
    if (pageError) return { ok: false, error: pageError };
    const result = await sendToTab(tab.id, { type: "wga:command", command });
    if (!result.ok) {
      return {
        ok: false,
        error:
          "Nie mogę połączyć się z panelem na stronie. Odśwież stronę Wayground i spróbuj ponownie.",
      };
    }
    return { ok: true, data: result.response };
  }

  async function handleActiveStatus() {
    const tab = await getActiveTab();
    if (!tab?.id) return { ok: false, error: "Brak aktywnej karty." };
    const pageError = tabPageError(tab);
    if (pageError) return { ok: false, error: pageError };
    const result = await sendToTab(tab.id, { type: "wga:status" });
    if (!result.ok) {
      return { ok: false, error: "Panel nie jest jeszcze gotowy na tej stronie." };
    }
    return { ok: true, data: result.response || {} };
  }

  api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return undefined;

    if (msg.type === "wga:api") {
      requestBridge({
        path: msg.path,
        method: msg.method || "GET",
        body: msg.body,
        timeoutMs: msg.timeoutMs,
      })
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, status: 0, error: err.message }));
      return true;
    }

    if (msg.type === "wga:command") {
      handleActiveCommand(String(msg.command || "open"))
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (msg.type === "wga:tabStatus") {
      handleActiveStatus()
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (msg.type === "wga:settings") {
      getSettings()
        .then((settings) => sendResponse({ ok: true, data: settings }))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    return undefined;
  });
})();
