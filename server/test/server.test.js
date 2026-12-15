import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { createBridgeServer } from "../src/server.js";

function baseConfig(overrides = {}) {
  return {
    host: "127.0.0.1",
    port: 0,
    token: "test-token",
    provider: "mock",
    model: "mock/mock",
    opencodeUrl: "http://127.0.0.1:9",
    opencodeUsername: "opencode",
    opencodePassword: "secret",
    openaiBaseUrl: "http://127.0.0.1:9/v1",
    openaiApiKey: "test",
    openaiModel: "test-model",
    timeoutMs: 5_000,
    maxQuestions: 5,
    requestsPerMinute: 30,
    configFileExists: true,
    ...overrides,
  };
}

function startBridge(config) {
  const server = createBridgeServer(config, { log: () => {} });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        base: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

function authHeaders(token = "test-token") {
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

async function answer(base, questions, extra = {}) {
  const res = await fetch(`${base}/api/answer`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ questions, ...extra }),
  });
  return { status: res.status, body: await res.json() };
}

const parisQuestion = {
  id: "q0",
  type: "choice",
  text: "What is the capital of France?",
  options: ["London", "Paris", "Berlin", "Madrid"],
};

test("mostek: CORS, autoryzacja, health, modele i odpowiedzi mock", async (t) => {
  const bridge = await startBridge(baseConfig());
  t.after(() => bridge.close());

  const preflight = await fetch(`${bridge.base}/api/answer`, { method: "OPTIONS" });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
  assert.match(preflight.headers.get("access-control-allow-headers") || "", /Authorization/i);

  const unauthorized = await fetch(`${bridge.base}/api/health`);
  assert.equal(unauthorized.status, 401);
  const unauthorizedBody = await unauthorized.json();
  assert.equal(unauthorizedBody.error.code, "UNAUTHORIZED");

  const wrongToken = await fetch(`${bridge.base}/api/health`, {
    headers: { Authorization: "Bearer zly" },
  });
  assert.equal(wrongToken.status, 401);

  const health = await fetch(`${bridge.base}/api/health`, { headers: authHeaders() });
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.ok, true);
  assert.equal(healthBody.provider, "mock");
  assert.equal(healthBody.upstream.reachable, true);

  const models = await fetch(`${bridge.base}/api/models`, { headers: authHeaders() });
  assert.equal(models.status, 200);
  const modelsBody = await models.json();
  assert.equal(modelsBody.models[0].ref, "mock/mock");

  const choice = await answer(bridge.base, [parisQuestion]);
  assert.equal(choice.status, 200);
  assert.deepEqual(choice.body.answers[0].optionIndexes, [1]);
  assert.equal(choice.body.answers[0].text, "Paris");
  assert.equal(choice.body.meta.questionCount, 1);

  const text = await answer(bridge.base, [
    { id: "q1", type: "text", text: "Solve: 2 + 2" },
  ]);
  assert.equal(text.status, 200);
  assert.equal(text.body.answers[0].text, "4");

  const missing = await answer(bridge.base, []);
  assert.equal(missing.status, 400);
  assert.equal(missing.body.error.code, "NO_QUESTIONS");

  const tooMany = await answer(
    bridge.base,
    Array.from({ length: 6 }, (_, i) => ({ id: `q${i}`, type: "text", text: `Pytanie ${i}` }))
  );
  assert.equal(tooMany.status, 400);
  assert.equal(tooMany.body.error.code, "TOO_MANY_QUESTIONS");

  const oneOption = await answer(bridge.base, [
    { id: "q0", type: "choice", text: "Pytanie?", options: ["Jedna"] },
  ]);
  assert.equal(oneOption.status, 400);
  assert.equal(oneOption.body.error.code, "NOT_ENOUGH_OPTIONS");

  const unknown = await fetch(`${bridge.base}/api/unknown`, { headers: authHeaders() });
  assert.equal(unknown.status, 404);
});

test("mostek: limit zapytań na minutę", async (t) => {
  const bridge = await startBridge(baseConfig({ requestsPerMinute: 1 }));
  t.after(() => bridge.close());

  const first = await answer(bridge.base, [parisQuestion]);
  assert.equal(first.status, 200);
  const second = await answer(bridge.base, [parisQuestion]);
  assert.equal(second.status, 429);
  assert.equal(second.body.error.code, "RATE_LIMITED");
  assert.equal(second.body.error.message.includes("minutę"), true);
});

test("mostek: provider openai zachowuje model Groq z prefiksem openai/", async (t) => {
  const seenModels = [];
  const upstream = http.createServer(async (req, res) => {
    if (req.headers.authorization !== "Bearer gsk_test") {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "bad auth" } }));
      return;
    }
    if (req.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "openai/gpt-oss-120b" }] }));
      return;
    }
    if (req.url === "/v1/chat/completions" && req.method === "POST") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      seenModels.push(body.model);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  answers: [
                    {
                      id: "q0",
                      optionIndexes: [1],
                      answer: "B",
                      text: "Paris",
                      confidence: 0.9,
                      reason: "fake",
                    },
                  ],
                }),
              },
            },
          ],
        })
      );
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "not found" } }));
  });

  const upstreamPort = await new Promise((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", () => resolve(upstream.address().port));
  });
  t.after(() => new Promise((done) => upstream.close(() => done())));

  const bridge = await startBridge(
    baseConfig({
      provider: "openai",
      model: "",
      openaiBaseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
      openaiApiKey: "gsk_test",
      openaiModel: "openai/gpt-oss-120b",
    })
  );
  t.after(() => bridge.close());

  const health = await fetch(`${bridge.base}/api/health`, { headers: authHeaders() });
  const healthBody = await health.json();
  assert.equal(healthBody.provider, "openai");
  assert.equal(healthBody.model, "openai/gpt-oss-120b");

  const models = await fetch(`${bridge.base}/api/models`, { headers: authHeaders() });
  const modelsBody = await models.json();
  assert.equal(modelsBody.models[0].ref, "openai/openai/gpt-oss-120b");

  const direct = await answer(bridge.base, [parisQuestion]);
  assert.equal(direct.status, 200);
  assert.equal(direct.body.meta.model, "openai/gpt-oss-120b");
  assert.equal(seenModels[0], "openai/gpt-oss-120b");

  const viaList = await answer(bridge.base, [parisQuestion], {
    model: modelsBody.models[0].ref,
  });
  assert.equal(viaList.status, 200);
  assert.equal(seenModels[1], "openai/gpt-oss-120b");
});

test("mostek: provider openai obsługuje Gemini z końcowym ukośnikiem", async (t) => {
  const seen = [];
  const upstream = http.createServer(async (req, res) => {
    if (req.headers.authorization !== "Bearer gemini_test") {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "bad auth" } }));
      return;
    }
    if (req.url === "/v1beta/openai/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "gemini-3.5-flash-lite" }] }));
      return;
    }
    if (req.url === "/v1beta/openai/chat/completions" && req.method === "POST") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      seen.push({ url: req.url, model: body.model });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  answers: [
                    {
                      id: "q0",
                      optionIndexes: [1],
                      answer: "B",
                      text: "Paris",
                      confidence: 0.9,
                      reason: "fake",
                    },
                  ],
                }),
              },
            },
          ],
        })
      );
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "not found" } }));
  });

  const upstreamPort = await new Promise((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", () => resolve(upstream.address().port));
  });
  t.after(() => new Promise((done) => upstream.close(() => done())));

  const bridge = await startBridge(
    baseConfig({
      provider: "openai",
      model: "",
      openaiBaseUrl: `http://127.0.0.1:${upstreamPort}/v1beta/openai/`,
      openaiApiKey: "gemini_test",
      openaiModel: "gemini-3.5-flash-lite",
    })
  );
  t.after(() => bridge.close());

  const health = await fetch(`${bridge.base}/api/health`, { headers: authHeaders() });
  const healthBody = await health.json();
  assert.equal(healthBody.model, "gemini-3.5-flash-lite");

  const models = await fetch(`${bridge.base}/api/models`, { headers: authHeaders() });
  const modelsBody = await models.json();
  assert.equal(modelsBody.models[0].ref, "openai/gemini-3.5-flash-lite");

  const result = await answer(bridge.base, [parisQuestion]);
  assert.equal(result.status, 200);
  assert.equal(result.body.answers[0].text, "Paris");
  assert.deepEqual(seen, [
    { url: "/v1beta/openai/chat/completions", model: "gemini-3.5-flash-lite" },
  ]);
});

test("mostek: provider opencode przekazuje model i autoryzację", async (t) => {
  const upstream = http.createServer(async (req, res) => {
    if (req.headers.authorization !== `Basic ${Buffer.from("opencode:secret").toString("base64")}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "bad auth" }));
      return;
    }
    if (req.url === "/api/info") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ version: "fake" }));
      return;
    }
    if (req.url === "/api/model") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          data: [
            {
              id: "quiz-alias",
              modelID: "quiz-real",
              providerID: "mock",
              name: "Quiz",
              type: "chat",
              enabled: true,
              cost: [{ input: 0, output: 0 }],
              limit: { context: 8192 },
            },
          ],
        })
      );
      return;
    }
    if (req.url === "/api/experimental/generate/text" && req.method === "POST") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      assert.deepEqual(body.model, { providerID: "mock", id: "quiz-real" });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          data: {
            text: JSON.stringify({
              answers: [
                {
                  id: "q0",
                  optionIndexes: [1],
                  answer: "B",
                  text: "Paris",
                  confidence: 0.9,
                  reason: "fake",
                },
              ],
            }),
          },
        })
      );
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ message: "not found" }));
  });

  const upstreamPort = await new Promise((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", () => resolve(upstream.address().port));
  });
  t.after(() => new Promise((done) => upstream.close(() => done())));

  const bridge = await startBridge(
    baseConfig({
      provider: "opencode",
      model: "mock/quiz-real",
      opencodeUrl: `http://127.0.0.1:${upstreamPort}`,
    })
  );
  t.after(() => bridge.close());

  const models = await fetch(`${bridge.base}/api/models`, { headers: authHeaders() });
  const modelsBody = await models.json();
  assert.equal(modelsBody.models[0].ref, "mock/quiz-real");
  assert.equal(modelsBody.models[0].free, true);

  const result = await answer(bridge.base, [parisQuestion]);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.answers[0].optionIndexes, [1]);
  assert.equal(result.body.answers[0].text, "Paris");
  assert.equal(result.body.meta.provider, "opencode");
  assert.equal(result.body.meta.model, "mock/quiz-real");
});
