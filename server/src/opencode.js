export class UpstreamError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = "UpstreamError";
    this.status = options.status || 502;
    this.code = options.code || "UPSTREAM_ERROR";
    this.details = options.details;
    this.retryAfterMs = options.retryAfterMs;
  }
}

export function parseModelRef(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const slash = raw.indexOf("/");
  if (slash <= 0 || slash === raw.length - 1) {
    throw new UpstreamError(
      `Nieprawidłowy model "${raw}". Użyj formatu provider/model, np. opencode/deepseek-v4.1-flash-free.`,
      { status: 400, code: "INVALID_MODEL" }
    );
  }
  return { providerID: raw.slice(0, slash), id: raw.slice(slash + 1) };
}

function friendlyNetworkError(err, url) {
  const causeCode = err?.cause?.code || err?.code || "";
  if (causeCode === "ECONNREFUSED" || causeCode === "ENOTFOUND" || err?.name === "TypeError") {
    return new UpstreamError(
      `Nie mogę połączyć się z OpenCode pod ${url}. Uruchom \`opencode serve --port 4096\` i sprawdź opencodeUrl.`,
      { status: 502, code: "OPENCODE_UNREACHABLE", details: causeCode || undefined }
    );
  }
  return new UpstreamError(`Błąd połączenia z OpenCode: ${err.message}`, {
    status: 502,
    code: "OPENCODE_NETWORK_ERROR",
    details: causeCode || undefined,
  });
}

export class OpenCodeClient {
  constructor(options = {}) {
    this.url = String(options.url || "http://127.0.0.1:4096").replace(/\/+$/, "");
    this.username = options.username || "opencode";
    this.password = options.password || "";
    this.timeoutMs = options.timeoutMs || 90_000;
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    if (!this.fetchImpl) throw new Error("Brak implementacji fetch (wymagany Node 20+).");
  }

  authHeader() {
    if (!this.password) return null;
    const raw = `${this.username}:${this.password}`;
    return `Basic ${Buffer.from(raw, "utf8").toString("base64")}`;
  }

  async request(pathname, options = {}) {
    const url = `${this.url}${pathname}`;
    const timeoutMs = options.timeoutMs || this.timeoutMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const headers = { Accept: "application/json", ...(options.headers || {}) };
    const auth = this.authHeader();
    if (auth) headers.Authorization = auth;
    if (options.body !== undefined) headers["Content-Type"] = "application/json";

    try {
      const res = await this.fetchImpl(url, {
        method: options.method || "GET",
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: controller.signal,
      });
      const text = await res.text();
      let data = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = { raw: text };
        }
      }
      if (!res.ok) {
        const upstreamMessage =
          data?.message || data?.error?.message || data?.error || (text ? text.slice(0, 300) : "");
        throw new UpstreamError(
          `OpenCode odpowiedział HTTP ${res.status}${upstreamMessage ? `: ${upstreamMessage}` : ""}`,
          {
            status: res.status === 401 ? 502 : res.status >= 500 ? 502 : 400,
            code: res.status === 401 ? "OPENCODE_AUTH" : `OPENCODE_HTTP_${res.status}`,
            details: upstreamMessage || undefined,
            retryAfterMs: Number(res.headers.get("retry-after") || 0) * 1000 || undefined,
          }
        );
      }
      return data;
    } catch (err) {
      if (err instanceof UpstreamError) throw err;
      if (err?.name === "AbortError") {
        throw new UpstreamError(
          `OpenCode nie odpowiedział w ${Math.round(timeoutMs / 1000)} s. Spróbuj ponownie lub wybierz szybszy model.`,
          { status: 504, code: "OPENCODE_TIMEOUT" }
        );
      }
      throw friendlyNetworkError(err, this.url);
    } finally {
      clearTimeout(timer);
    }
  }

  async info() {
    return this.request("/api/info", { timeoutMs: Math.min(this.timeoutMs, 4_000) });
  }

  async listModels() {
    const data = await this.request("/api/model");
    const models = Array.isArray(data?.data) ? data.data : [];
    const mapped = models
      .filter((model) => (model.type || "chat") === "chat" && model.enabled !== false)
      .map((model) => {
        const modelId = model.modelID || model.id;
        const free =
          Array.isArray(model.cost) &&
          model.cost.length > 0 &&
          model.cost.every((tier) => Number(tier.input) === 0 && Number(tier.output) === 0);
        return {
          ref: `${model.providerID}/${modelId}`,
          id: modelId,
          providerID: model.providerID,
          name: model.name || modelId,
          free,
          context: model.limit?.context ?? null,
        };
      });

    // Kilka aliasów może wskazywać ten sam model — w liście wystarczy jeden wpis.
    const unique = new Map();
    for (const model of mapped) {
      if (!unique.has(model.ref)) unique.set(model.ref, model);
    }

    return [...unique.values()].sort((a, b) => {
      if (a.free !== b.free) return a.free ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }

  async generateText({ prompt, model }) {
    const body = { prompt };
    const ref = parseModelRef(model);
    if (ref) body.model = ref;
    const data = await this.request("/api/experimental/generate/text", {
      method: "POST",
      body,
    });
    const text = data?.data?.text;
    if (typeof text !== "string" || !text.trim()) {
      throw new UpstreamError("OpenCode zwrócił pustą odpowiedź.", {
        status: 502,
        code: "OPENCODE_EMPTY",
      });
    }
    return text;
  }
}
