/* global browser, chrome, WaygroundAIDetector, WaygroundGemini */
(() => {
  "use strict";

  const DETECTOR = globalThis.WaygroundAIDetector;
  if (!DETECTOR) {
    console.error("[Wayground AI] Brak modułu detekcji.");
    return;
  }
  const GEMINI = globalThis.WaygroundGemini || null;

  const hostname = location.hostname;
  const isWayground = /(^|\.)(wayground|quizizz)\.com$/i.test(hostname);
  const isLocal = /^(localhost|127\.0\.0\.1)$/i.test(hostname);
  if (!isWayground && !isLocal) return;
  if (globalThis.__wgaLoaded) return;
  globalThis.__wgaLoaded = true;

  const api = globalThis.browser || globalThis.chrome;
  const DEFAULTS = {
    provider: "gemini",
    geminiApiKey: GEMINI?.DEFAULT_SETTINGS?.geminiApiKey || "",
    model: GEMINI?.DEFAULT_SETTINGS?.model || "gpt-5.6-luna",
    customInstructions: "",
    autoScan: true,
  };

  const state = {
    settings: { ...DEFAULTS },
    detection: null,
    result: null,
    error: "",
    busy: false,
    panelOpen: false,
    view: "main",
    showAnswer: true,
    lastFingerprint: "",
    lastAutoFingerprint: "",
    lastAnsweredText: "",
    pendingOpenText: "",
    retryAfter: 0,
    autoTimer: null,
    pollTimer: null,
    toastTimer: null,
    bgHealthy: undefined,
    observer: null,
    shadowObserver: null,
    observedShadowHost: null,
    chatMessages: [],
    chatBusy: false,
    quizHistory: [],
  };

  let host;
  let shadow;
  let els = {};
  let panelCloseTimer = null;

  // ───────────────────────────── utils ─────────────────────────────

  function formatChatHtml(value) {
    const raw = String(value ?? "").replace(/\r\n?/g, "\n");
    const placeholders = [];
    const stash = (html) => {
      const token = `\x01WGA_${placeholders.length}\x01`;
      placeholders.push(html);
      return token;
    };

    let s = escapeHtml(raw);
    s = s.replace(/```(?:\w+)?\n?([\s\S]*?)```/g, (_, code) =>
      stash(`<pre><code>${code.replace(/\n$/, "")}</code></pre>`)
    );
    s = s.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code>${code}</code>`));

    const formattedLines = s.split("\n").map((line) => {
      let out = line;
      out = out.replace(/^\s{0,3}#{1,6}\s+(.+)$/, "<strong>$1</strong>");
      out = out.replace(/^\s*[*\-+]\s+(?=\S)/, "• ");
      out = out.replace(/\*\*\*([^*\n]+?)\*\*\*/g, "<strong><em>$1</em></strong>");
      out = out.replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>");
      out = out.replace(/__([^_\n]+?)__/g, "<strong>$1</strong>");
      out = out.replace(/(^|[\s(>„"'])\*([^\s*\n](?:[^*\n]*?[^\s*\n])?)\*(?=[\s).,!?:;"'”<]|$)/g, "$1<em>$2</em>");
      return out;
    });

    return formattedLines
      .join("\n")
      .replace(/\x01WGA_(\d+)\x01/g, (_, idx) => placeholders[Number(idx)] || "");
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function normalizeUrl(value) {
    const raw = String(value || "").trim().replace(/\/+$/, "");
    if (!raw) throw new Error("Podaj adres mostka.");
    let url;
    try {
      url = new URL(raw);
    } catch {
      throw new Error("Adres mostka jest nieprawidłowy. Przykład: https://moj-serwer:8787");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("Adres mostka musi zaczynać się od http:// lub https://.");
    }
    return url.href.replace(/\/+$/, "");
  }

  function apiCall(fn, ...args) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve(value);
      };
      const callback = (value) => {
        const lastError = api?.runtime?.lastError;
        if (lastError) finish(new Error(lastError.message || String(lastError)));
        else finish(null, value);
      };
      let maybe;
      try {
        maybe = fn(...args, callback);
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

  function withTimeout(promise, ms) {
    let timer;
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Przekroczono czas oczekiwania odpowiedzi.")), ms);
      }),
    ]).finally(() => clearTimeout(timer));
  }

  async function storageGet(keys) {
    try {
      if (api?.storage?.local?.get) {
        const result = await withTimeout(
          apiCall(api.storage.local.get.bind(api.storage.local), keys),
          1_200
        );
        return result || {};
      }
    } catch {
      // fallback poniżej
    }
    try {
      const raw = localStorage.getItem("wayground-ai-settings");
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  async function storageSet(values) {
    try {
      if (api?.storage?.local?.set) {
        await withTimeout(apiCall(api.storage.local.set.bind(api.storage.local), values), 1_200);
        return;
      }
    } catch {
      // fallback poniżej
    }
    try {
      const current = await storageGet();
      localStorage.setItem("wayground-ai-settings", JSON.stringify({ ...current, ...values }));
    } catch {
      // ignorujemy
    }
  }

  async function runtimeMessage(message, timeoutMs = 28_000) {
    if (!api?.runtime?.sendMessage) throw new Error("Brak runtime w tej przeglądarce.");
    return withTimeout(apiCall(api.runtime.sendMessage.bind(api.runtime), message), timeoutMs);
  }

  async function loadSettings() {
    const stored = await storageGet(["geminiApiKey", "model", "customInstructions"]);
    const activeKey = String(
      stored.geminiApiKey !== undefined ? stored.geminiApiKey : DEFAULTS.geminiApiKey
    ).trim();
    const rawModel = String(stored.model || DEFAULTS.model);
    const activeModel = GEMINI?.sanitizeModel ? GEMINI.sanitizeModel(rawModel, activeKey) : rawModel;
    state.settings = {
      ...DEFAULTS,
      ...stored,
      provider: "gemini",
      geminiApiKey: activeKey,
      model: activeModel,
      customInstructions: String(stored.customInstructions || ""),
      autoScan: true,
    };
    populateSettings();
  }

  async function saveSettings(patch) {
    const nextKey = String(
      patch.geminiApiKey !== undefined ? patch.geminiApiKey : state.settings.geminiApiKey
    ).trim();
    const nextModelRaw = String(patch.model !== undefined ? patch.model : state.settings.model).trim();
    const nextModel = GEMINI?.sanitizeModel ? GEMINI.sanitizeModel(nextModelRaw, nextKey) : nextModelRaw;
    state.settings = {
      ...state.settings,
      ...patch,
      geminiApiKey: nextKey,
      model: nextModel,
      provider: "gemini",
      autoScan: true,
    };
    if (els.model && els.model.value !== nextModel) {
      populateSettings();
    }
    await storageSet({
      geminiApiKey: state.settings.geminiApiKey,
      model: state.settings.model,
      customInstructions: state.settings.customInstructions,
    });
    if (patch.geminiApiKey !== undefined) {
      state.retryAfter = 0;
      state.lastAutoFingerprint = "";
      state.error = "";
    }
    setupAutoScan();
  }

  function directFetch(path, { method = "GET", body, timeoutMs = 90_000 } = {}) {
    return new Promise((resolve) => {
      let base;
      try {
        base = normalizeUrl(state.settings.bridgeUrl);
      } catch (err) {
        resolve({ ok: false, status: 0, error: err.message });
        return;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.max(1_000, Math.min(150_000, timeoutMs)));
      const headers = { Accept: "application/json" };
      if (state.settings.bridgeToken) headers.Authorization = `Bearer ${state.settings.bridgeToken}`;
      if (body !== undefined) headers["Content-Type"] = "application/json";
      fetch(`${base}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      })
        .then(async (res) => {
          const text = await res.text();
          let data = null;
          try {
            data = text ? JSON.parse(text) : null;
          } catch {
            data = null;
          }
          if (!res.ok) {
            resolve({
              ok: false,
              status: res.status,
              error:
                data?.error?.message ||
                (res.status === 401 ? "Mostek odrzucił token." : `Mostek odpowiedział HTTP ${res.status}.`),
            });
            return;
          }
          resolve({ ok: true, status: res.status, data });
        })
        .catch((err) => {
          let message;
          if (err?.name === "AbortError") message = "Mostek nie odpowiedział w wyznaczonym czasie.";
          else if (/NetworkError|Failed to fetch|Load failed/i.test(err?.message || "")) {
            message =
              "Nie mogę połączyć się z mostkiem. Sprawdź adres, sieć i HTTPS na iOS. " +
              "(CORS/mixed content: " +
              err.message +
              ")";
          } else message = `Błąd połączenia z mostkiem: ${err.message}`;
          resolve({ ok: false, status: 0, error: message });
        })
        .finally(() => clearTimeout(timer));
    });
  }

  async function request(path, options = {}) {
    const useGeminiDirect = state.settings.provider !== "bridge" && GEMINI?.requestGemini;
    const reqTimeout = Math.min(options.timeoutMs || 30_000, 32_000);

    if (api?.runtime?.sendMessage && state.bgHealthy !== false) {
      try {
        if (useGeminiDirect && state.bgHealthy === undefined && path !== "/api/health") {
          const ping = await runtimeMessage({ type: "wga:api", path: "/api/health", method: "GET" }, 500);
          state.bgHealthy = Boolean(ping?.ok);
        }
        if (state.bgHealthy !== false) {
          const response = await runtimeMessage(
            {
              type: "wga:api",
              path,
              method: options.method || "GET",
              body: options.body,
              timeoutMs: options.timeoutMs,
            },
            path === "/api/health" ? 600 : reqTimeout
          );
          if (response && typeof response === "object" && typeof response.ok === "boolean") {
            if (response.ok || !useGeminiDirect) {
              state.bgHealthy = true;
              return response;
            }
            if (response.status === 401 || response.status === 403 || response.status === 400) {
              state.bgHealthy = true;
              return response;
            }
          }
        }
      } catch {
        // Brak odpowiedzi tła (np. uśpione na iOS Orion) — przełączamy się na bezpośrednie API.
        state.bgHealthy = false;
      }
    }

    if (useGeminiDirect) {
      return GEMINI.requestGemini(
        { path, method: options.method || "GET", body: options.body, timeoutMs: reqTimeout },
        state.settings
      );
    }
    return directFetch(path, options);
  }

  // ───────────────────────────── UI ─────────────────────────────

  function createUI() {
    host = document.createElement("div");
    host.id = "wga-host";
    host.setAttribute("aria-live", "polite");
    shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `
      <style>${styles()}</style>
      <div class="wga-backdrop" data-el="backdrop" hidden></div>
      <button class="wga-fab-retry" data-el="retryFab" type="button" aria-label="Wygeneruj odpowiedź jeszcze raz" title="Wygeneruj odpowiedź jeszcze raz">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>
      </button>
      <button class="wga-fab" data-el="fab" type="button" aria-label="Wayground AI — otwórz panel" title="Wayground AI">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.6l1.65 5.12a5.2 5.2 0 0 0 3.3 3.3L22.1 12l-5.15 1.65a5.2 5.2 0 0 0-3.3 3.3L12 22.1l-1.65-5.15a5.2 5.2 0 0 0-3.3-3.3L2 12l5.05-1.65a5.2 5.2 0 0 0 3.3-3.3L12 2.6z"/></svg>
        <span class="wga-dot" data-el="dot" hidden></span>
      </button>

      <section class="wga-panel" data-el="panel" role="dialog" aria-modal="true" aria-label="Wayground AI" hidden>
        <header class="wga-header">
          <div class="wga-brand">
            <span class="wga-spark">✦</span>
            <div>
              <div class="wga-title">Wayground AI</div>
              <div class="wga-subtitle" data-el="status">Gotowy</div>
            </div>
          </div>
          <button class="wga-icon-btn" data-el="close" type="button" aria-label="Zamknij">×</button>
        </header>

        <div class="wga-body" data-view="main">
          <div class="wga-chat wga-chat-full">
            <div class="wga-chat-head">
              <span>Czat z modelem</span>
              <button class="wga-chat-clear" data-action="chat-clear" type="button" hidden>Wyczyść</button>
            </div>
            <div class="wga-chat-log" data-el="chatLog"></div>
            <div class="wga-chat-compose">
              <textarea data-field="chatInput" rows="2" autocomplete="off" spellcheck="false" placeholder="Napisz wiadomość…"></textarea>
              <button class="wga-btn wga-btn-primary wga-chat-send" data-action="chat-send" type="button">Wyślij</button>
            </div>
          </div>

          <label class="wga-field">
            <span>Klucz API (OpenAI / Gemini / DeepSeek / Claude)</span>
            <input data-field="geminiApiKey" type="password" autocomplete="off" spellcheck="false" placeholder="sk-... / sk-ant-... / AQ... / AIza..." />
          </label>
          <label class="wga-field">
            <span>Model</span>
            <select data-field="model">
              <option value="gpt-5.6-luna">gpt-5.6-luna</option>
              <option value="gpt-6-luna">gpt-6-luna</option>
              <option value="gpt-5.4-nano">gpt-5.4-nano</option>
              <option value="gpt-5.4-mini">gpt-5.4-mini</option>
              <option value="gpt-4.1-mini">gpt-4.1-mini</option>
              <option value="gpt-4o-mini">gpt-4o-mini</option>
              <option value="gpt-5.4">gpt-5.4</option>
              <option value="gpt-4.1">gpt-4.1</option>
              <option value="claude-haiku-5-5">claude-haiku-5-5 (Claude)</option>
              <option value="claude-sonnet-5-5">claude-sonnet-5-5 (Claude)</option>
              <option value="deepseek-flash">deepseek-flash (DeepSeek)</option>
              <option value="deepseek-v4-pro">deepseek-v4-pro (DeepSeek)</option>
              <option value="gemini-3.1-flash-lite-preview">gemini-3.1-flash-lite-preview</option>
              <option value="gemini-2.5-flash">gemini-2.5-flash</option>
              <option value="gemini-3.1-flash-lite">gemini-3.1-flash-lite</option>
              <option value="gemini-3-flash-preview">gemini-3-flash-preview</option>
              <option value="gemini-flash-latest">gemini-flash-latest</option>
            </select>
          </label>
          <label class="wga-field">
            <span>Dodatkowe instrukcje (na stałe do każdego zadania)</span>
            <textarea data-field="customInstructions" rows="2" autocomplete="off" spellcheck="false" placeholder="Np. wpisz tylko przyimki, używaj czasu przeszłego…"></textarea>
          </label>
        </div>
      </section>

      <div class="wga-toast" data-el="toast" hidden></div>
    `;

    document.documentElement.appendChild(host);

    els = {
      backdrop: shadow.querySelector('[data-el="backdrop"]'),
      retryFab: shadow.querySelector('[data-el="retryFab"]'),
      fab: shadow.querySelector('[data-el="fab"]'),
      dot: shadow.querySelector('[data-el="dot"]'),
      panel: shadow.querySelector('[data-el="panel"]'),
      close: shadow.querySelector('[data-el="close"]'),
      status: shadow.querySelector('[data-el="status"]'),
      question: shadow.querySelector('[data-el="question"]'),
      typeBadge: shadow.querySelector('[data-el="typeBadge"]'),
      metaBadge: shadow.querySelector('[data-el="metaBadge"]'),
      answer: shadow.querySelector('[data-el="answer"]'),
      settingsStatus: shadow.querySelector('[data-el="settingsStatus"]'),
      toast: shadow.querySelector('[data-el="toast"]'),
      chatLog: shadow.querySelector('[data-el="chatLog"]'),
      chatClear: shadow.querySelector('[data-action="chat-clear"]'),
      chatInput: shadow.querySelector('[data-field="chatInput"]'),
      chatSend: shadow.querySelector('[data-action="chat-send"]'),
      geminiApiKey: shadow.querySelector('[data-field="geminiApiKey"]'),
      model: shadow.querySelector('[data-field="model"]'),
      customInstructions: shadow.querySelector('[data-field="customInstructions"]'),
    };

    // Izolacja zdarzeń klawiatury/fokusu przed listenerami antycheata na stronie.
    const blockLeak = (event) => {
      event.stopPropagation();
    };
    for (const evt of ["keydown", "keyup", "keypress", "input", "beforeinput", "paste", "focus", "blur", "focusin", "focusout"]) {
      els.chatInput.addEventListener(evt, blockLeak);
      if (els.geminiApiKey) els.geminiApiKey.addEventListener(evt, blockLeak);
      if (els.customInstructions) els.customInstructions.addEventListener(evt, blockLeak);
    }
    if (els.geminiApiKey) {
      els.geminiApiKey.addEventListener("change", () => {
        saveSettings({ geminiApiKey: els.geminiApiKey.value.trim() });
      });
    }
    if (els.model) {
      els.model.addEventListener("change", () => {
        saveSettings({ model: els.model.value || DEFAULTS.model });
      });
    }
    if (els.customInstructions) {
      let instrTimer = null;
      const saveInstr = () => {
        clearTimeout(instrTimer);
        saveSettings({ customInstructions: els.customInstructions.value });
      };
      els.customInstructions.addEventListener("input", () => {
        clearTimeout(instrTimer);
        instrTimer = setTimeout(saveInstr, 300);
      });
      els.customInstructions.addEventListener("change", saveInstr);
    }
    els.chatInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        sendChatMessage();
      }
    });

    els.fab.addEventListener("click", () => {
      if (state.panelOpen) closePanel();
      else openPanel("main");
    });
    if (els.retryFab) {
      for (const evt of ["mousedown", "pointerdown", "touchstart"]) {
        els.retryFab.addEventListener(evt, (event) => event.stopPropagation());
      }
      els.retryFab.addEventListener("click", (event) => {
        event.stopPropagation();
        state.retryAfter = 0;
        state.lastAutoFingerprint = "";
        scan({ silent: true, retry: true });
      });
    }
    els.backdrop.addEventListener("click", closePanel);
    els.close.addEventListener("click", closePanel);
    shadow.addEventListener("click", onShadowClick);
    shadow.addEventListener("change", onShadowChange);
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && state.panelOpen) closePanel();
    });
  }

  function styles() {
    return `
      :host {
        --wga-bg: #ffffff;
        --wga-fg: #0f172a;
        --wga-muted: #64748b;
        --wga-line: #e2e8f0;
        --wga-soft: #f8fafc;
        --wga-brand: #4f46e5;
        --wga-brand2: #7c3aed;
        --wga-good: #16a34a;
        --wga-good-soft: #dcfce7;
        --wga-bad: #dc2626;
        --wga-bad-soft: #fee2e2;
        --wga-radius: 18px;
        position: fixed;
        top: 0;
        left: 0;
        width: 0;
        height: 0;
        overflow: visible;
        z-index: 2147483647;
        pointer-events: none;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 15px;
        line-height: 1.4;
        color: var(--wga-fg);
        -webkit-text-size-adjust: 100%;
      }
      @media (prefers-color-scheme: dark) {
        :host {
          --wga-bg: #0f172a;
          --wga-fg: #e2e8f0;
          --wga-muted: #94a3b8;
          --wga-line: #1e293b;
          --wga-soft: #111c31;
          --wga-good-soft: #052e16;
          --wga-bad-soft: #3f0d0d;
        }
      }
      * { box-sizing: border-box; }
      button, input, select, textarea { font: inherit; }
      button { -webkit-tap-highlight-color: transparent; }
      .wga-backdrop[hidden], .wga-panel[hidden] {
        display: none !important;
        pointer-events: none !important;
      }
      .wga-backdrop {
        pointer-events: auto;
        position: fixed;
        inset: 0;
        background: rgba(15, 23, 42, 0.18);
        opacity: 0;
        transition: opacity 160ms ease;
        z-index: 2147483645;
      }
      .wga-backdrop.open { opacity: 1; }
      .wga-fab {
        pointer-events: auto;
        position: fixed;
        left: 16px;
        bottom: calc(18px + env(safe-area-inset-bottom, 0px));
        width: 54px;
        height: 54px;
        border: 0;
        border-radius: 50%;
        background: linear-gradient(135deg, var(--wga-brand), var(--wga-brand2));
        color: #fff;
        display: grid;
        place-items: center;
        box-shadow: 0 10px 24px rgba(79, 70, 229, 0.38), 0 2px 6px rgba(15, 23, 42, 0.18);
        z-index: 2147483647;
        cursor: pointer;
        transition: transform 120ms ease, box-shadow 120ms ease;
      }
      .wga-fab:active { transform: scale(0.95); }
      .wga-fab-retry {
        pointer-events: auto;
        position: fixed;
        left: 20px;
        bottom: calc(80px + env(safe-area-inset-bottom, 0px));
        width: 46px;
        height: 46px;
        border: 1px solid rgba(255, 255, 255, 0.25);
        border-radius: 50%;
        background: rgba(15, 23, 42, 0.84);
        color: #fff;
        display: grid;
        place-items: center;
        box-shadow: 0 8px 20px rgba(15, 23, 42, 0.28);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        z-index: 2147483645;
        cursor: pointer;
        transition: transform 120ms ease, opacity 120ms ease;
      }
      .wga-fab-retry:active { transform: scale(0.92); }
      .wga-fab-retry:disabled { opacity: 0.7; cursor: wait; }
      .wga-fab-retry svg {
        width: 22px;
        height: 22px;
        fill: none;
        stroke: currentColor;
        stroke-width: 2.3;
        stroke-linecap: round;
        stroke-linejoin: round;
      }
      .wga-fab-retry.spinning svg { animation: wga-spin 0.9s linear infinite; }
      @keyframes wga-spin {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
      }
      .wga-fab.thinking {
        background: linear-gradient(120deg, #ff3b30, #ff9500, #ffcc00, #34c759, #00c7be, #007aff, #af52de, #ff3b30);
        background-size: 300% 300%;
        animation: wga-rainbow 1.4s linear infinite;
        box-shadow: 0 0 22px rgba(175, 82, 222, 0.72), 0 0 10px rgba(0, 199, 190, 0.55);
      }
      .wga-fab.error {
        background: linear-gradient(135deg, #dc2626, #991b1b);
        box-shadow: 0 0 20px rgba(220, 38, 38, 0.75);
      }
      @keyframes wga-rainbow {
        0% { background-position: 0% 50%; }
        50% { background-position: 100% 50%; }
        100% { background-position: 0% 50%; }
      }
      .wga-fab svg { width: 26px; height: 26px; fill: currentColor; }
      .wga-dot {
        position: absolute;
        top: 1px;
        right: 0;
        width: 14px;
        height: 14px;
        border-radius: 50%;
        background: var(--wga-good);
        border: 2px solid #fff;
      }
      .wga-panel {
        pointer-events: none;
        position: fixed;
        left: 12px;
        bottom: calc(84px + env(safe-area-inset-bottom, 0px));
        width: min(402px, calc(100vw - 24px));
        max-height: min(74vh, 680px);
        background: var(--wga-bg);
        color: var(--wga-fg);
        border: 1px solid var(--wga-line);
        border-radius: var(--wga-radius);
        box-shadow: 0 24px 60px rgba(15, 23, 42, 0.28);
        display: flex;
        flex-direction: column;
        overflow: hidden;
        z-index: 2147483646;
        opacity: 0;
        transform: translateY(14px) scale(0.98);
        transition: opacity 160ms ease, transform 160ms ease;
      }
      .wga-panel.open { pointer-events: auto; opacity: 1; transform: translateY(0) scale(1); }
      .wga-header {
        background: linear-gradient(135deg, #4f46e5, #7c3aed);
        color: #fff;
        padding: 13px 14px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-shrink: 0;
      }
      .wga-brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
      .wga-spark { font-size: 22px; line-height: 1; }
      .wga-title { font-weight: 750; font-size: 16px; letter-spacing: -0.2px; }
      .wga-subtitle { font-size: 11px; opacity: 0.85; margin-top: 1px; }
      .wga-icon-btn {
        border: 0;
        background: rgba(255, 255, 255, 0.16);
        color: #fff;
        width: 34px;
        height: 34px;
        border-radius: 10px;
        font-size: 22px;
        line-height: 1;
        cursor: pointer;
        flex-shrink: 0;
      }
      .wga-body {
        padding: 14px;
        overflow-y: auto;
        overscroll-behavior: contain;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .wga-question-wrap {
        background: var(--wga-soft);
        border: 1px solid var(--wga-line);
        border-radius: 14px;
        padding: 11px 12px;
      }
      .wga-kicker {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        color: var(--wga-muted);
        font-size: 11px;
        font-weight: 650;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        margin-bottom: 5px;
      }
      .wga-question {
        font-size: 15px;
        font-weight: 600;
        line-height: 1.38;
        overflow-wrap: anywhere;
        max-height: 11.2em;
        overflow: auto;
        white-space: pre-wrap;
      }
      .wga-answer { display: flex; flex-direction: column; gap: 10px; }
      .wga-hint, .wga-error, .wga-loading, .wga-teaser {
        border-radius: 12px;
        padding: 12px;
        font-size: 13px;
        color: var(--wga-muted);
        background: var(--wga-soft);
        border: 1px solid var(--wga-line);
      }
      .wga-error {
        color: var(--wga-bad);
        background: var(--wga-bad-soft);
        border-color: color-mix(in srgb, var(--wga-bad) 25%, transparent);
      }
      .wga-teaser { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
      .wga-teaser strong { color: var(--wga-fg); }
      .wga-loading { display: flex; align-items: center; gap: 10px; }
      .wga-spinner {
        width: 18px;
        height: 18px;
        border: 2px solid var(--wga-line);
        border-top-color: var(--wga-brand);
        border-radius: 50%;
        animation: wga-spin 800ms linear infinite;
        flex-shrink: 0;
      }
      @keyframes wga-spin { to { transform: rotate(360deg); } }
      .wga-answer-card {
        border: 1px solid var(--wga-line);
        border-radius: 14px;
        overflow: hidden;
        background: var(--wga-bg);
      }
      .wga-answer-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 10px 12px;
        background: linear-gradient(180deg, color-mix(in srgb, var(--wga-brand) 9%, transparent), transparent);
        border-bottom: 1px solid var(--wga-line);
      }
      .wga-answer-label { font-size: 11px; font-weight: 750; letter-spacing: 0.05em; text-transform: uppercase; color: var(--wga-muted); }
      .wga-answer-main { font-size: 18px; font-weight: 750; color: var(--wga-good); line-height: 1.25; overflow-wrap: anywhere; }
      .wga-answer-main.text { font-size: 16px; color: var(--wga-fg); }
      .wga-confidence {
        font-size: 11px;
        font-weight: 700;
        color: var(--wga-good);
        background: var(--wga-good-soft);
        border-radius: 999px;
        padding: 4px 8px;
        white-space: nowrap;
      }
      .wga-option-row {
        display: flex;
        align-items: flex-start;
        gap: 9px;
        padding: 9px 12px;
        border-top: 1px solid var(--wga-line);
        font-size: 13px;
      }
      .wga-option-row:first-of-type { border-top: 0; }
      .wga-option-row.correct { background: var(--wga-good-soft); }
      .wga-option-letter {
        width: 24px;
        height: 24px;
        border-radius: 8px;
        display: grid;
        place-items: center;
        background: var(--wga-soft);
        border: 1px solid var(--wga-line);
        font-size: 12px;
        font-weight: 750;
        flex-shrink: 0;
      }
      .wga-option-row.correct .wga-option-letter {
        background: var(--wga-good);
        border-color: var(--wga-good);
        color: #fff;
      }
      .wga-option-text { overflow-wrap: anywhere; padding-top: 2px; }
      .wga-option-check { margin-left: auto; color: var(--wga-good); font-weight: 800; }
      .wga-reason {
        margin-top: 2px;
        font-size: 12px;
        color: var(--wga-muted);
      }
      .wga-reason summary { cursor: pointer; font-weight: 600; }
      .wga-actions { display: flex; gap: 8px; }
      .wga-actions-secondary { margin-top: -4px; }
      .wga-btn {
        flex: 1;
        min-height: 44px;
        border-radius: 11px;
        border: 1px solid transparent;
        padding: 10px 12px;
        font-size: 14px;
        font-weight: 700;
        cursor: pointer;
        transition: opacity 120ms ease, transform 80ms ease;
      }
      .wga-btn:active { transform: scale(0.985); }
      .wga-btn:disabled { opacity: 0.45; cursor: not-allowed; }
      .wga-btn-primary { background: linear-gradient(135deg, var(--wga-brand), var(--wga-brand2)); color: #fff; }
      .wga-btn-ghost { background: var(--wga-bg); color: var(--wga-brand); border-color: var(--wga-brand); }
      .wga-btn-soft { background: var(--wga-soft); color: var(--wga-fg); border-color: var(--wga-line); }
      .wga-note { font-size: 11px; color: var(--wga-muted); text-align: center; line-height: 1.35; }
      .wga-field { display: flex; flex-direction: column; gap: 5px; font-size: 12px; font-weight: 650; color: var(--wga-muted); }
      .wga-field input, .wga-field select, .wga-field textarea {
        width: 100%;
        min-height: 44px;
        border: 1px solid var(--wga-line);
        border-radius: 10px;
        background: var(--wga-bg);
        color: var(--wga-fg);
        padding: 10px 11px;
        font-size: 14px;
        font-weight: 500;
      }
      .wga-field textarea { min-height: 54px; resize: vertical; line-height: 1.35; }
      .wga-field input:focus, .wga-field select:focus, .wga-field textarea:focus { outline: 2px solid color-mix(in srgb, var(--wga-brand) 55%, transparent); outline-offset: 1px; }
      .wga-check label { display: flex; align-items: flex-start; gap: 9px; color: var(--wga-fg); font-size: 13px; font-weight: 550; }
      .wga-check input { width: 20px; height: 20px; margin: 1px 0 0; flex-shrink: 0; }
      .wga-settings-intro { font-size: 12px; color: var(--wga-muted); }
      .wga-settings-status {
        border-radius: 10px;
        padding: 9px 10px;
        font-size: 12px;
        background: var(--wga-soft);
        border: 1px solid var(--wga-line);
        color: var(--wga-muted);
        overflow-wrap: anywhere;
        white-space: pre-line;
      }
      .wga-settings-status.ok { color: var(--wga-good); background: var(--wga-good-soft); }
      .wga-settings-status.bad { color: var(--wga-bad); background: var(--wga-bad-soft); }
      .wga-toast {
        pointer-events: none;
        position: fixed;
        left: 50%;
        bottom: calc(88px + env(safe-area-inset-bottom, 0px));
        transform: translateX(-50%) translateY(8px);
        max-width: calc(100vw - 32px);
        background: #0f172a;
        color: #fff;
        font-size: 12px;
        font-weight: 600;
        padding: 9px 13px;
        border-radius: 999px;
        box-shadow: 0 8px 24px rgba(15, 23, 42, 0.28);
        opacity: 0;
        transition: opacity 160ms ease, transform 160ms ease;
        z-index: 2147483647;
      }
      .wga-toast.open { opacity: 1; transform: translateX(-50%) translateY(0); }
      .wga-chat {
        border: 1px solid var(--wga-line);
        border-radius: 14px;
        background: var(--wga-soft);
        padding: 10px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .wga-chat-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 11px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--wga-muted);
      }
      .wga-chat-clear {
        border: 0;
        background: transparent;
        color: var(--wga-brand);
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        padding: 0;
      }
      .wga-chat-log {
        max-height: 320px;
        min-height: 180px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding-right: 2px;
      }
      .wga-chat-empty {
        font-size: 12px;
        color: var(--wga-muted);
        line-height: 1.35;
      }
      .wga-chat-msg {
        padding: 7px 10px;
        border-radius: 11px;
        font-size: 13px;
        line-height: 1.38;
        white-space: pre-wrap;
        word-break: break-word;
        max-width: 92%;
      }
      .wga-chat-msg strong { font-weight: 700; }
      .wga-chat-msg em { font-style: italic; }
      .wga-chat-msg code {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 0.9em;
        background: rgba(15, 23, 42, 0.08);
        padding: 1px 4px;
        border-radius: 4px;
      }
      .wga-chat-msg.user code { background: rgba(255, 255, 255, 0.2); }
      .wga-chat-msg pre {
        margin: 4px 0;
        padding: 6px 8px;
        border-radius: 8px;
        background: rgba(15, 23, 42, 0.08);
        overflow-x: auto;
        font-size: 12px;
      }
      .wga-chat-msg.user {
        align-self: flex-end;
        background: var(--wga-brand);
        color: #fff;
      }
      .wga-chat-msg.assistant {
        align-self: flex-start;
        background: var(--wga-bg);
        border: 1px solid var(--wga-line);
        color: var(--wga-fg);
      }
      .wga-chat-compose {
        display: flex;
        gap: 6px;
        align-items: flex-end;
      }
      .wga-chat-compose textarea {
        flex: 1;
        resize: none;
        border: 1px solid var(--wga-line);
        border-radius: 10px;
        background: var(--wga-bg);
        color: var(--wga-fg);
        padding: 7px 9px;
        font-size: 13px;
        line-height: 1.35;
        outline: none;
      }
      .wga-chat-compose textarea:focus { border-color: var(--wga-brand); }
      .wga-chat-send {
        flex: 0 0 auto !important;
        padding: 8px 12px !important;
        min-height: 38px !important;
        font-size: 13px !important;
      }
      @media (max-width: 520px) {
        .wga-panel {
          left: 8px;
          right: 8px;
          width: auto;
          bottom: calc(80px + env(safe-area-inset-bottom, 0px));
          max-height: 76vh;
          border-radius: 16px;
        }
        .wga-fab { left: 14px; bottom: calc(14px + env(safe-area-inset-bottom, 0px)); }
        .wga-fab-retry { left: 18px; bottom: calc(76px + env(safe-area-inset-bottom, 0px)); }
      }
    `;
  }

  function populateSettings() {
    if (!els.model) return;
    if (els.geminiApiKey) els.geminiApiKey.value = state.settings.geminiApiKey || "";
    if (els.customInstructions) els.customInstructions.value = state.settings.customInstructions || "";
    const current = state.settings.model || "";
    const hasOption = Array.from(els.model.options).some((option) => option.value === current);
    if (!hasOption && current) {
      const option = document.createElement("option");
      option.value = current;
      option.textContent = current;
      els.model.appendChild(option);
    }
    els.model.value = current;
  }

  function setStatus(text, kind = "") {
    els.status.textContent = text;
  }

  function showToast(message, kind = "") {
    clearTimeout(state.toastTimer);
    els.toast.textContent = message;
    els.toast.className = `wga-toast open${kind ? ` ${kind}` : ""}`;
    els.toast.hidden = false;
    state.toastTimer = setTimeout(() => {
      els.toast.classList.remove("open");
      setTimeout(() => {
        if (!els.toast.classList.contains("open")) els.toast.hidden = true;
      }, 180);
    }, 3_400);
  }

  function setDot(visible) {
    els.dot.hidden = !visible;
  }

  function openPanel(view = "main") {
    clearTimeout(panelCloseTimer);
    els.panel.hidden = false;
    els.backdrop.hidden = false;
    requestAnimationFrame(() => {
      els.panel.classList.add("open");
      els.backdrop.classList.add("open");
    });
    state.panelOpen = true;
    setView(view);
    setDot(false);
    if (view === "settings") {
      populateSettings();
      setSettingsStatus("");
    }
  }

  function closePanel() {
    state.panelOpen = false;
    els.panel.classList.remove("open");
    els.backdrop.classList.remove("open");
    panelCloseTimer = setTimeout(() => {
      if (!state.panelOpen) {
        els.panel.hidden = true;
        els.backdrop.hidden = true;
      }
    }, 180);
  }

  function setView(view) {
    state.view = view;
    els.panel.querySelectorAll("[data-view]").forEach((section) => {
      section.hidden = section.dataset.view !== view;
    });
    if (view === "settings") {
      populateSettings();
      setSettingsStatus("");
    }
  }

  function setSettingsStatus(text, kind = "") {
    if (!els.settingsStatus) return;
    if (!text) {
      els.settingsStatus.hidden = true;
      els.settingsStatus.textContent = "";
      els.settingsStatus.className = "wga-settings-status";
      return;
    }
    els.settingsStatus.hidden = false;
    els.settingsStatus.textContent = text;
    els.settingsStatus.className = `wga-settings-status${kind ? ` ${kind}` : ""}`;
  }

  // ───────────────────────────── page marks ─────────────────────────────

  function clearPageMarks() {
    document.querySelectorAll(".wga-correct, .wga-question-outline, .wga-input-suggested").forEach((el) => {
      el.classList.remove("wga-correct", "wga-question-outline", "wga-input-suggested");
      el.removeAttribute("data-wga-badge");
    });
  }

  function markQuestion() {
    if (!state.detection?.container) return;
    const container = state.detection.container;
    if (container === document.body || container === document.documentElement) return;
    container.classList.add("wga-question-outline");
  }

  function applyHighlights() {
    clearPageMarks();
    if (!state.detection?.ok || !state.showAnswer || !state.result?.answers?.length) {
      if (state.detection?.ok) markQuestion();
      return;
    }

    const answer = state.result.answers[0];
    const indexes = Array.isArray(answer.optionIndexes) ? answer.optionIndexes : [];
    const elements = state.detection.optionElements || [];
    for (const index of indexes) {
      const el = elements[index];
      if (!el) continue;
      el.classList.add("wga-correct");
      el.setAttribute("data-wga-badge", "AI");
    }

    if (!indexes.length && answer.text && state.detection.type === "choice") {
      const normalized = String(answer.text).toLowerCase().replace(/\s+/g, " ").trim();
      for (const option of state.detection.options || []) {
        if (String(option.text).toLowerCase().replace(/\s+/g, " ").trim() === normalized) {
          const el = elements[option.index];
          if (el) {
            el.classList.add("wga-correct");
            el.setAttribute("data-wga-badge", "AI");
          }
        }
      }
    }

    if (state.detection.input) {
      state.detection.input.classList.add("wga-input-suggested");
    }
    markQuestion();
  }

  // ───────────────────────────── rendering ─────────────────────────────

  function answerCopyText() {
    const answer = state.result?.answers?.[0];
    if (!answer) return "";
    if (answer.optionIndexes?.length) {
      const parts = answer.optionIndexes.map((index) => {
        const option = state.detection?.options?.[index];
        return option ? `${option.letter}. ${option.text}` : `#${index}`;
      });
      return parts.join("\n");
    }
    return answer.text || answer.answer || "";
  }

  function updateFabState() {
    if (!els.fab) return;
    const isThinking = Boolean(state.busy || state.chatBusy);
    const hasErr = Boolean(state.error && !isThinking);
    els.fab.classList.toggle("thinking", isThinking);
    els.fab.classList.toggle("error", hasErr);
    if (els.retryFab) {
      els.retryFab.classList.toggle("spinning", Boolean(state.busy));
      els.retryFab.disabled = Boolean(state.busy);
    }
  }

  function render() {
    if (!shadow) return;
    const detection = state.detection;
    const hasDetection = Boolean(detection?.ok);
    if (state.busy) setStatus("Pytam model…");
    else if (state.error) setStatus("Błąd");
    else if (state.result?.answers?.length) setStatus("Odpowiedź gotowa");
    else setStatus(hasDetection ? "Pytanie wykryte" : "Gotowy");
    updateFabState();
    renderChat();
  }

  function renderChat() {
    updateFabState();
    if (!els.chatLog) return;
    if (els.chatClear) els.chatClear.hidden = state.chatMessages.length === 0;
    if (els.chatSend) els.chatSend.disabled = state.chatBusy;
    if (!state.chatMessages.length) {
      els.chatLog.innerHTML = "";
      return;
    }
    els.chatLog.innerHTML = state.chatMessages
      .map((m) => {
        let bodyHtml = escapeHtml(m.content);
        if (m.role !== "user") {
          try {
            bodyHtml = formatChatHtml(m.content);
          } catch {
            bodyHtml = escapeHtml(m.content);
          }
        }
        return `<div class="wga-chat-msg ${m.role === "user" ? "user" : "assistant"}">${bodyHtml}</div>`;
      })
      .join("");
    if (state.chatBusy) {
      els.chatLog.innerHTML += '<div class="wga-chat-msg assistant">Piszę…</div>';
    }
    els.chatLog.scrollTop = els.chatLog.scrollHeight;
  }

  async function sendChatMessage() {
    if (state.chatBusy || !els.chatInput) return;
    const text = els.chatInput.value.trim();
    if (!text) return;
    els.chatInput.value = "";
    state.chatMessages.push({ role: "user", content: text });
    state.chatBusy = true;
    renderChat();

    try {
      const context = state.detection?.ok
        ? `${state.detection.text}${
            state.detection.options?.length
              ? `\nOpcje: ${state.detection.options.map((o) => `${o.letter}. ${o.text}`).join(" | ")}`
              : ""
          }`
        : "";

      const response = await request("/api/chat", {
        method: "POST",
        body: {
          messages: state.chatMessages,
          context,
          history: state.quizHistory.slice(-8),
          customInstructions: state.settings.customInstructions || "",
          model: state.settings.model || undefined,
        },
        timeoutMs: 30_000,
      });

      if (!response?.ok) {
        state.chatMessages.push({
          role: "assistant",
          content: `Błąd: ${response?.error || "brak odpowiedzi modelu."}`,
        });
      } else {
        state.chatMessages.push({
          role: "assistant",
          content: response.data?.reply || "Brak odpowiedzi.",
        });
      }
    } catch (err) {
      state.chatMessages.push({
        role: "assistant",
        content: `Błąd: ${err?.message || "nieoczekiwany problem podczas odpowiedzi."}`,
      });
    } finally {
      state.chatBusy = false;
      renderChat();
    }
  }

  // ───────────────────────────── detection / scan ─────────────────────────────

  function detectNow() {
    const detection = DETECTOR.detect();
    state.detection = detection;
    if (detection?.ok) state.lastFingerprint = detection.fingerprint;
    clearPageMarks();
    if (detection?.ok) markQuestion();
    render();
    return detection;
  }

  async function scan(options = {}) {
    if (state.busy) return;
    const silent = Boolean(options.silent);
    state.error = "";
    state.showAnswer = false;
    state.result = null;

    const detection = options.detection?.ok ? options.detection : DETECTOR.detect();
    state.detection = detection;

    if (!detection?.ok) {
      state.error = detection?.message || "Nie znalazłem pytania na tej stronie.";
      state.busy = false;
      render();
      openPanel("main");
      return;
    }

    state.lastFingerprint = detection.fingerprint;
    state.lastAutoFingerprint = detection.fingerprint;
    state.busy = true;
    clearPageMarks();
    markQuestion();
    render();
    if (!silent) openPanel("main");

    try {
      const payload = DETECTOR.toPayload(detection);
      if (!payload || !payload.text) {
        state.error = "Pytanie jest puste — nie mogę go wysłać.";
        return;
      }
      if (payload.options.length > 10) payload.options = payload.options.slice(0, 10);
      if (payload.options.length && (payload.options.length < 2 || payload.type !== "choice")) {
        state.error = "Wykryte opcje wyglądają nieprawidłowo. Odśwież stronę i spróbuj ponownie.";
        return;
      }

      const quizTitle = captureQuizTitle();
      if (quizTitle && payload.type !== "choice") {
        payload.text = `[Temat quizu: ${quizTitle}]\n${payload.text}`;
      }
      const body = {
        questions: [payload],
        history: state.quizHistory.slice(-8),
        customInstructions: state.settings.customInstructions || "",
      };
      if (options.retry) body.retry = true;
      if (state.settings.model) body.model = state.settings.model;

      const response = await request("/api/answer", {
        method: "POST",
        body,
        timeoutMs: 30_000,
      });

      if (!response?.ok) {
        state.error = response?.error || "Nie udało się uzyskać odpowiedzi.";
        if (response?.status === 401 || response?.status === 403) {
          state.retryAfter = 0;
          state.chatMessages = [
            { role: "assistant", content: state.error },
          ];
          openPanel("main");
          return;
        }
        state.retryAfter = Date.now() + 1_500;
        state.lastAutoFingerprint = "";
        if (silent) {
          showToast("Ponawiam zapytanie…");
        } else {
          openPanel("main");
        }
        return;
      }

      const answers = response.data?.answers;
      if (!Array.isArray(answers) || answers.length === 0) {
        state.error = "Model nie zwrócił żadnej odpowiedzi.";
        state.retryAfter = Date.now() + 1_500;
        state.lastAutoFingerprint = "";
        return;
      }

      state.result = response.data;
      state.error = "";
      state.showAnswer = true;
      applyHighlights();
      state.lastAnsweredText = state.detection.text;
      const ans = answers[0];
      const firstChoiceTexts = (ans.optionIndexes || [])
        .map((idx) => {
          const opt = state.detection.options?.[idx];
          return opt ? `${opt.letter}. ${opt.text}` : "";
        })
        .filter(Boolean);
      const firstReply =
        state.detection.type === "choice" && firstChoiceTexts.length
          ? firstChoiceTexts.join(" · ")
          : ans.text || ans.answer || "Brak odpowiedzi";
      state.chatMessages = [
        {
          role: "assistant",
          content: `${state.detection.text}\n→ ${firstReply}`,
        },
      ];
      if (!ans?.error && firstReply && firstReply !== "Brak odpowiedzi") {
        state.quizHistory.push({ q: state.detection.text, a: firstReply });
        if (state.quizHistory.length > 12) state.quizHistory.shift();
      }
      if (state.detection.input && ans?.text) {
        fillTextAnswer(ans.text);
      }
      if (silent) {
        setDot(true);
      } else {
        openPanel("main");
      }
    } catch (err) {
      state.error = err?.message || "Błąd podczas analizy pytania.";
      state.retryAfter = Date.now() + 1_500;
      state.lastAutoFingerprint = "";
    } finally {
      state.busy = false;
      render();
    }
  }

  function fillTextAnswer(answerText) {
    if (!state.detection?.ok || !state.detection.input || !answerText) return;
    const el = state.detection.input;
    let boxes = [];
    let p = el.parentElement;
    for (let d = 0; p && p !== document.body && d < 5; d++) {
      const found = Array.from(p.querySelectorAll('input:not([disabled]):not([readonly])')).filter(
        (b) => b.offsetParent !== null
      );
      if (found.length > 1) {
        boxes = found;
        break;
      }
      p = p.parentElement;
    }
    if (boxes.length > 1) {
      const chars = answerText.replace(/[^a-zA-Z0-9ąćęłńóśźżĄĆĘŁŃÓŚŹŻäöüßÄÖÜ]/g, "").split("");
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      boxes.forEach((box, i) => {
        const ch = chars[i] || "";
        box.focus();
        if (setter) setter.call(box, ch);
        else box.value = ch;
        box.dispatchEvent(new Event("input", { bubbles: true }));
        box.dispatchEvent(new Event("change", { bubbles: true }));
      });
    } else {
      el.focus();
      if (el.isContentEditable) {
        el.textContent = answerText;
      } else {
        const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
        if (setter) setter.call(el, answerText);
        else el.value = answerText;
      }
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  function captureQuizTitle() {
    try {
      const candidates = Array.from(document.querySelectorAll("h1, h2, [data-cy*='quiz-name'], [class*='quiz-name'], [class*='title']"));
      for (const el of candidates) {
        const t = (el.innerText || "").trim();
        if (
          t &&
          t.length >= 4 &&
          t.length <= 120 &&
          !/^(wayground|start|koniec|ustawienia|\d+)/i.test(t) &&
          !/(pełnoekran|fullscreen|błąd|dobrze|czekam)/i.test(t)
        ) {
          sessionStorage.setItem("wga_quiz_title", t);
          return t;
        }
      }
      return sessionStorage.getItem("wga_quiz_title") || "";
    } catch {
      return "";
    }
  }

  function observeQuestionShadowRoot() {
    const qHost = document.querySelector(".question-container");
    if (!qHost?.shadowRoot || qHost === state.observedShadowHost) return;
    if (state.shadowObserver) {
      state.shadowObserver.disconnect();
      state.shadowObserver = null;
    }
    state.observedShadowHost = qHost;
    if (typeof MutationObserver === "undefined") return;
    state.shadowObserver = new MutationObserver(() => {
      if (!state.busy && !state.autoTimer) scheduleAutoScan(200);
    });
    state.shadowObserver.observe(qHost.shadowRoot, { childList: true, subtree: true, characterData: true });
  }

  function autoScanOnce() {
    if (!state.settings.autoScan || state.busy || document.hidden) return;
    if (state.panelOpen && state.view === "settings") return;
    if (state.retryAfter && Date.now() < state.retryAfter) return;
    state.retryAfter = 0;
    observeQuestionShadowRoot();
    captureQuizTitle();
    const detection = DETECTOR.detect();
    if (!detection?.ok) {
      state.lastAnsweredText = "";
      return;
    }
    if (state.lastAnsweredText && detection.text === state.lastAnsweredText) {
      return;
    }
    state.lastAnsweredText = "";
    // Jeśli pytanie pojawiło się zanim wyrenderowały się opcje/pole tekstowe, poczekaj chwilę.
    if (detection.type === "open" && state.pendingOpenText !== detection.text) {
      state.pendingOpenText = detection.text;
      scheduleAutoScan(350);
      return;
    }
    state.pendingOpenText = "";
    if (detection.fingerprint === state.lastAutoFingerprint) return;
    state.lastAutoFingerprint = detection.fingerprint;
    scan({ silent: true, detection });
  }

  function scheduleAutoScan(delay = 250) {
    if (state.autoTimer) return;
    state.autoTimer = setTimeout(() => {
      state.autoTimer = null;
      autoScanOnce();
    }, delay);
  }

  function setupAutoScan() {
    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
    if (state.shadowObserver) {
      state.shadowObserver.disconnect();
      state.shadowObserver = null;
      state.observedShadowHost = null;
    }
    if (state.autoTimer) {
      clearTimeout(state.autoTimer);
      state.autoTimer = null;
    }
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
    if (!state.settings.autoScan) return;
    if (typeof MutationObserver === "undefined" || !document.body) return;
    state.observer = new MutationObserver((mutations) => {
      if (state.busy || state.autoTimer) return;
      let relevant = false;
      for (const mutation of mutations) {
        if (host && (mutation.target === host || host.contains(mutation.target))) continue;
        relevant = true;
        break;
      }
      if (!relevant) return;
      scheduleAutoScan(250);
    });
    state.observer.observe(document.body, { childList: true, subtree: true });
    // Zapasowe odpytywanie (łapie zmiany w Shadow DOM oraz po zakończeniu state.busy).
    state.pollTimer = setInterval(autoScanOnce, 900);
    scheduleAutoScan(250);
  }

  // ───────────────────────────── interactions ─────────────────────────────

  async function saveSettingsFromForm() {
    const patch = {
      geminiApiKey: (els.geminiApiKey?.value || "").trim(),
      model: els.model.value || DEFAULTS.model,
    };
    await saveSettings(patch);
    setSettingsStatus("Zapisano. Sprawdzam połączenie…");
    await checkBridge(true);
  }

  async function checkBridge(verbose = false) {
    if (verbose) setSettingsStatus("Sprawdzam mostek…");
    const response = await request("/api/health", { timeoutMs: 8_000 });
    if (!response?.ok) {
      const message = response?.error || "Mostek jest nieosiągalny.";
      if (verbose) setSettingsStatus(message, "bad");
      showToast("Mostek nieosiągalny.");
      return false;
    }
    const data = response.data || {};
    const upstream = data.upstream || {};
    const parts = [
      `Mostek OK (${data.provider || "?"}${data.model ? ` · ${data.model}` : ""})`,
      upstream.reachable === true
        ? `OpenCode: połączony${upstream.version ? ` v${upstream.version}` : ""}`
        : upstream.reachable === false
          ? `OpenCode: błąd — ${upstream.error || "brak połączenia"}`
          : "OpenCode: nie sprawdzono",
    ];
    if (verbose) setSettingsStatus(parts.join("\n"), upstream.reachable === false ? "bad" : "ok");
    if (upstream.reachable === false) {
      showToast("Mostek działa, ale OpenCode nie odpowiada.");
    } else {
      showToast("Mostek działa.");
    }
    return true;
  }

  async function refreshModels(verbose = false) {
    if (verbose) setSettingsStatus("Pobieram listę modeli…");
    const response = await request("/api/models", { timeoutMs: 15_000 });
    if (!response?.ok) {
      if (verbose) setSettingsStatus(response?.error || "Nie mogę pobrać modeli.", "bad");
      return;
    }
    const models = response.data?.models || [];
    const current = els.model.value || state.settings.model || "";
    els.model.innerHTML = '<option value="">Domyślny model z mostka</option>';
    for (const model of models) {
      const option = document.createElement("option");
      option.value = model.ref;
      option.textContent = `${model.free ? "★ " : ""}${model.name || model.ref}${model.free ? " (free)" : ""}`;
      els.model.appendChild(option);
    }
    if (current && !Array.from(els.model.options).some((option) => option.value === current)) {
      const option = document.createElement("option");
      option.value = current;
      option.textContent = current;
      els.model.appendChild(option);
    }
    els.model.value = current;
    if (verbose) {
      setSettingsStatus(
        `Znaleziono ${models.length} modeli${models.some((model) => model.free) ? " (★ = darmowy)" : ""}.`,
        "ok"
      );
    }
    if (!current && models[0]?.ref) {
      // Nie wybieramy automatycznie — domyślny model mostka jest bezpieczniejszy.
    }
  }

  async function onShadowClick(event) {
    const target = event.target.closest("[data-action]");
    if (!target) return;
    const action = target.dataset.action;
    if (action === "chat-send") {
      await sendChatMessage();
    } else if (action === "chat-clear") {
      state.chatMessages = [];
      renderChat();
    } else if (action === "settings") {
      setView("settings");
      openPanel("settings");
      checkBridge(false);
    } else if (action === "save-settings") {
      await saveSettingsFromForm();
    } else if (action === "load-models") {
      await refreshModels(true);
    } else if (action === "main") {
      setView("main");
    }
  }

  function onShadowChange(event) {
    if (event.target === els.autoScan) {
      state.settings.autoScan = els.autoScan.checked;
      setupAutoScan();
    }
  }

  function handleExternalCommand(command) {
    switch (command) {
      case "open":
        openPanel("main");
        break;
      case "settings":
        openPanel("settings");
        checkBridge(false);
        break;
      case "scan":
        openPanel("main");
        scan();
        break;
      case "toggle":
        if (state.panelOpen) closePanel();
        else openPanel("main");
        break;
      default:
        break;
    }
  }

  function listenForCommands() {
    if (!api?.runtime?.onMessage) return;
    api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg?.type === "wga:command") {
        handleExternalCommand(String(msg.command || "open"));
        sendResponse({ ok: true });
      } else if (msg?.type === "wga:status") {
        const detection = state.detection?.ok
          ? {
              text: String(state.detection.text || "").slice(0, 400),
              type: state.detection.type,
              optionCount: state.detection.options?.length || 0,
            }
          : null;
        sendResponse({
          ok: true,
          detection,
          busy: state.busy,
          hasResult: Boolean(state.result?.answers?.length),
          panelOpen: state.panelOpen,
          error: state.error || "",
        });
      }
      return false;
    });
  }

  // ───────────────────────────── init ─────────────────────────────

  async function init() {
    createUI();
    await loadSettings();
    setupAutoScan();
    listenForCommands();
    render();

    // Delikatna informacja, że panel jest dostępny.
    try {
      const detection = DETECTOR.detect();
      if (detection?.ok) {
        state.detection = detection;
        markQuestion();
        render();
      }
    } catch {
      // strona może jeszcze się renderować
    }
  }

  init().catch((err) => {
    console.error("[Wayground AI] Błąd inicjalizacji:", err);
  });
})();
