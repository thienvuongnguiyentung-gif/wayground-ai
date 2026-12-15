import { buildPrompt, parseModelResponse } from "./prompt.js";
import { OpenCodeClient, UpstreamError } from "./opencode.js";

function modelText(config, override) {
  const raw = String(override || "").trim();
  if (config.provider === "openai") {
    if (!raw) return config.openaiModel;
    // Lista modeli mostka używa formatu provider/model; API OpenAI chce samej nazwy.
    return raw.replace(/^openai\//i, "");
  }
  return raw || config.model;
}

function endpointFor(baseUrl) {
  const base = String(baseUrl || "").replace(/\/+$/, "");
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

function modelsEndpointFor(baseUrl) {
  const base = String(baseUrl || "")
    .replace(/\/+$/, "")
    .replace(/\/chat\/completions$/i, "");
  return `${base}/models`;
}

function mockAnswer(question) {
  const text = question.text.toLowerCase();
  const options = question.options || [];
  const norm = options.map((option) => option.toLowerCase());

  if (question.type === "choice") {
    let index = 0;
    const paris = norm.findIndex((option) => option.includes("paris"));
    if (paris >= 0) index = paris;
    else if (text.includes("2 + 2") || text.includes("2+2")) {
      const four = norm.findIndex((option) => /\b4\b/.test(option));
      if (four >= 0) index = four;
    } else if (text.includes("capital of france")) {
      const paris2 = norm.findIndex((option) => option.includes("paris"));
      if (paris2 >= 0) index = paris2;
    }
    const letter = String.fromCharCode(65 + index);
    return {
      id: question.id,
      optionIndexes: [index],
      answer: letter,
      text: options[index] || "",
      confidence: 0.99,
      reason: "Odpowiedź z providera mock (tryb testowy).",
    };
  }

  let answer = "Odpowiedź testowa";
  if (text.includes("capital of france")) answer = "Paris";
  else if (text.includes("2 + 2") || text.includes("2+2")) answer = "4";
  return {
    id: question.id,
    optionIndexes: [],
    answer,
    text: answer,
    confidence: 0.99,
    reason: "Odpowiedź z providera mock (tryb testowy).",
  };
}

export async function answerQuestions({ questions, model, config, fetchImpl = globalThis.fetch }) {
  const prompt = buildPrompt(questions);
  const selectedModel = modelText(config, model);
  let raw;

  if (config.provider === "mock") {
    const answers = questions.map(mockAnswer);
    return {
      answers,
      meta: {
        provider: "mock",
        model: "mock",
        promptChars: prompt.length,
      },
    };
  }

  if (config.provider === "opencode") {
    const client = new OpenCodeClient({
      url: config.opencodeUrl,
      username: config.opencodeUsername,
      password: config.opencodePassword,
      timeoutMs: config.timeoutMs,
      fetchImpl,
    });
    raw = await client.generateText({ prompt, model: selectedModel });
  } else if (config.provider === "openai") {
    const url = endpointFor(config.openaiBaseUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.openaiApiKey}`,
        },
        body: JSON.stringify({
          model: selectedModel,
          messages: [{ role: "user", content: prompt }],
          temperature: 0.1,
          max_tokens: 1600,
        }),
        signal: controller.signal,
      });
      const text = await res.text();
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
      if (!res.ok) {
        throw new UpstreamError(
          `Dostawca OpenAI-compatible odpowiedział HTTP ${res.status}: ${
            data?.error?.message || text.slice(0, 300)
          }`,
          { status: res.status === 401 ? 502 : 502, code: "OPENAI_HTTP_ERROR" }
        );
      }
      raw = data?.choices?.[0]?.message?.content;
      if (typeof raw !== "string" || !raw.trim()) {
        throw new UpstreamError("Dostawca OpenAI-compatible zwrócił pustą odpowiedź.", {
          status: 502,
          code: "OPENAI_EMPTY",
        });
      }
    } catch (err) {
      if (err instanceof UpstreamError) throw err;
      if (err?.name === "AbortError") {
        throw new UpstreamError("Model nie odpowiedział w wyznaczonym czasie.", {
          status: 504,
          code: "OPENAI_TIMEOUT",
        });
      }
      throw new UpstreamError(`Błąd połączenia z dostawcą AI: ${err.message}`, {
        status: 502,
        code: "OPENAI_NETWORK_ERROR",
      });
    } finally {
      clearTimeout(timer);
    }
  } else {
    throw new UpstreamError(`Nieznany provider: ${config.provider}`, {
      status: 500,
      code: "UNKNOWN_PROVIDER",
    });
  }

  const answers = parseModelResponse(raw, questions);
  return {
    answers,
    meta: {
      provider: config.provider,
      model: selectedModel,
      promptChars: prompt.length,
    },
  };
}

export async function listModels(config, fetchImpl = globalThis.fetch) {
  if (config.provider === "mock") {
    return {
      provider: "mock",
      models: [{ ref: "mock/mock", id: "mock", providerID: "mock", name: "Mock (testy)", free: true }],
    };
  }

  if (config.provider === "opencode") {
    const client = new OpenCodeClient({
      url: config.opencodeUrl,
      username: config.opencodeUsername,
      password: config.opencodePassword,
      timeoutMs: Math.min(config.timeoutMs, 10_000),
      fetchImpl,
    });
    const models = await client.listModels();
    return { provider: "opencode", models };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetchImpl(modelsEndpointFor(config.openaiBaseUrl), {
      headers: { Authorization: `Bearer ${config.openaiApiKey}` },
      signal: controller.signal,
    });
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    if (!res.ok) {
      throw new UpstreamError(`Nie mogę pobrać listy modeli: HTTP ${res.status}`, {
        status: 502,
        code: "OPENAI_MODELS_ERROR",
      });
    }
    const models = (data?.data || []).map((item) => ({
      ref: `${config.provider}/${item.id}`,
      id: item.id,
      providerID: config.provider,
      name: item.id,
      free: false,
    }));
    return { provider: "openai", models };
  } catch (err) {
    if (err instanceof UpstreamError) throw err;
    throw new UpstreamError(`Błąd pobierania modeli: ${err.message}`, {
      status: 502,
      code: "OPENAI_MODELS_NETWORK_ERROR",
    });
  } finally {
    clearTimeout(timer);
  }
}
