/* global browser, chrome */
(() => {
  "use strict";

  const api = globalThis.browser || globalThis.chrome;
  if (!api) return;

  const els = {
    badge: document.getElementById("badge"),
    status: document.getElementById("status"),
    question: document.getElementById("question"),
    questionText: document.getElementById("questionText"),
    openPanel: document.getElementById("openPanel"),
    scan: document.getElementById("scan"),
    settings: document.getElementById("settings"),
  };

  function runtimeMessage(message) {
    return new Promise((resolve, reject) => {
      if (!api?.runtime?.sendMessage) {
        reject(new Error("Brak runtime przeglądarki."));
        return;
      }
      let settled = false;
      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve(value);
      };
      const callback = (value) => {
        const lastError = api.runtime.lastError;
        if (lastError) finish(new Error(lastError.message || String(lastError)));
        else finish(null, value);
      };
      let maybe;
      try {
        maybe = api.runtime.sendMessage(message, callback);
      } catch (err) {
        try {
          maybe = api.runtime.sendMessage(message);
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

  function setStatus(text, kind = "") {
    els.status.textContent = text;
    els.status.className = `status${kind ? ` ${kind}` : ""}`;
  }

  function setBadge(text, kind = "") {
    els.badge.textContent = text;
    els.badge.className = `badge${kind ? ` ${kind}` : ""}`;
  }

  function setBusy(busy) {
    for (const button of [els.openPanel, els.scan, els.settings]) {
      button.disabled = busy;
    }
  }

  async function loadHealth() {
    setBusy(true);
    setBadge("…");
    setStatus("Sprawdzam połączenie z Gemini…");
    try {
      const response = await runtimeMessage({ type: "wga:api", path: "/api/health", timeoutMs: 8_000 });
      if (!response?.ok) {
        setBadge("błąd");
        setStatus(response?.error || "Brak połączenia z AI.", "bad");
        return;
      }
      const data = response.data || {};
      const upstream = data.upstream || {};
      const provider = data.provider || "gemini";
      const model = data.model ? ` · ${data.model}` : "";
      if (provider === "openai" || provider === "gemini" || provider === "anthropic" || provider === "deepseek") {
        setBadge("gotowe", "ok");
        const labels = { openai: "OpenAI", gemini: "Gemini", anthropic: "Claude", deepseek: "DeepSeek" };
        setStatus(`Połączono bezpośrednio z ${labels[provider]} (${data.model || "gpt-5.6-luna"}).`, "ok");
      } else if (upstream.reachable === false) {
        setBadge("OpenCode");
        setStatus(
          `Mostek działa (${provider}${model}), ale OpenCode nie odpowiada:\n${upstream.error || "brak połączenia"}`,
          "bad"
        );
      } else {
        setBadge("gotowe", "ok");
        const upstreamText =
          upstream.reachable === true
            ? `\nOpenCode${upstream.version ? ` v${upstream.version}` : ""}: połączony`
            : "";
        setStatus(`Mostek działa (${provider}${model}).${upstreamText}`, "ok");
      }
    } catch (err) {
      setBadge("błąd");
      setStatus(`Nie mogę sprawdzić mostka: ${err.message}`, "bad");
    } finally {
      setBusy(false);
    }
  }

  async function loadTabStatus() {
    try {
      const response = await runtimeMessage({ type: "wga:tabStatus" });
      if (!response?.ok) return;
      const data = response.data || {};
      if (data.detection?.text) {
        els.question.hidden = false;
        els.questionText.textContent = data.detection.text;
      } else {
        els.question.hidden = true;
      }
    } catch {
      // strona może nie mieć jeszcze content scriptu
    }
  }

  async function runCommand(command) {
    setBusy(true);
    try {
      const response = await runtimeMessage({ type: "wga:command", command });
      if (!response?.ok) {
        setBadge("błąd");
        setStatus(response?.error || "Nie mogę wykonać akcji na tej karcie.", "bad");
        return;
      }
      window.close();
    } catch (err) {
      setStatus(`Nie mogę wykonać akcji: ${err.message}`, "bad");
    } finally {
      setBusy(false);
    }
  }

  els.openPanel.addEventListener("click", () => runCommand("open"));
  els.scan.addEventListener("click", () => runCommand("scan"));
  els.settings.addEventListener("click", () => runCommand("settings"));

  loadHealth();
  loadTabStatus();
})();
