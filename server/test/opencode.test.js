import assert from "node:assert/strict";
import test from "node:test";
import { OpenCodeClient, UpstreamError, parseModelRef } from "../src/opencode.js";

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test("parseModelRef dzieli provider/model i zachowuje slash w modelu", () => {
  assert.deepEqual(parseModelRef("openai/gpt-4o-mini"), { providerID: "openai", id: "gpt-4o-mini" });
  assert.deepEqual(parseModelRef("openrouter/meta-llama/llama-3"), {
    providerID: "openrouter",
    id: "meta-llama/llama-3",
  });
  assert.equal(parseModelRef(""), null);
  assert.throws(() => parseModelRef("bez-slasha"), /provider\/model/);
});

test("klient OpenCode używa Basic Auth, listuje modele i generuje tekst", async (t) => {
  const http = await import("node:http");
  const requests = [];
  const server = http.createServer(async (req, res) => {
    requests.push({ url: req.url, auth: req.headers.authorization });
    if (req.headers.authorization !== `Basic ${Buffer.from("opencode:secret").toString("base64")}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "unauthorized" }));
      return;
    }
    if (req.url === "/api/info") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ version: "test-1" }));
      return;
    }
    if (req.url === "/api/model") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          data: [
            {
              id: "alias-fast",
              modelID: "real-model",
              providerID: "mock",
              name: "Alias Fast",
              type: "chat",
              enabled: true,
              cost: [{ input: 0, output: 0 }],
              limit: { context: 8192 },
            },
            {
              id: "real-model",
              modelID: "real-model",
              providerID: "mock",
              name: "Real Model",
              type: "chat",
              enabled: true,
              cost: [{ input: 1, output: 2 }],
              limit: { context: 4096 },
            },
            {
              id: "paid-model",
              modelID: "paid-model",
              providerID: "mock",
              name: "Paid Model",
              type: "chat",
              enabled: true,
              cost: [{ input: 1, output: 2 }],
              limit: { context: 4096 },
            },
            {
              id: "disabled",
              modelID: "disabled",
              providerID: "mock",
              name: "Disabled",
              type: "chat",
              enabled: false,
              cost: [{ input: 0, output: 0 }],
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
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: { text: `echo:${body.model?.providerID}/${body.model?.id}` } }));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ message: "not found" }));
  });

  const port = await listen(server);
  t.after(() => close(server));

  const client = new OpenCodeClient({
    url: `http://127.0.0.1:${port}`,
    username: "opencode",
    password: "secret",
    timeoutMs: 2_000,
  });

  const info = await client.info();
  assert.equal(info.version, "test-1");

  const models = await client.listModels();
  assert.equal(models.length, 2);
  assert.equal(models[0].ref, "mock/real-model");
  assert.equal(models[0].free, true);
  assert.equal(models[1].free, false);
  assert.ok(requests.every((request) => request.auth?.startsWith("Basic ")));

  const text = await client.generateText({ prompt: "test", model: "mock/real-model" });
  assert.equal(text, "echo:mock/real-model");
});

test("klient mapuje 401 na OPENCODE_AUTH", async (t) => {
  const http = await import("node:http");
  const server = http.createServer((_req, res) => {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ message: "bad password" }));
  });
  const port = await listen(server);
  t.after(() => close(server));

  const client = new OpenCodeClient({
    url: `http://127.0.0.1:${port}`,
    password: "zle",
    timeoutMs: 1_000,
  });

  await assert.rejects(
    () => client.info(),
    (err) => err instanceof UpstreamError && err.code === "OPENCODE_AUTH"
  );
});

test("klient zgłasza timeout", async (t) => {
  const http = await import("node:http");
  const server = http.createServer((_req, res) => {
    setTimeout(() => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    }, 1_000);
  });
  const port = await listen(server);
  t.after(() => close(server));

  const client = new OpenCodeClient({
    url: `http://127.0.0.1:${port}`,
    password: "secret",
    timeoutMs: 60,
  });

  await assert.rejects(
    () => client.info(),
    (err) => err instanceof UpstreamError && err.code === "OPENCODE_TIMEOUT"
  );
});
