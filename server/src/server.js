import crypto from "node:crypto";
import http from "node:http";
import { publicConfig } from "./config.js";
import { listModels, answerQuestions } from "./providers.js";
import { OpenCodeClient, UpstreamError } from "./opencode.js";

export const SERVICE_NAME = "wayground-ai-bridge";
export const SERVICE_VERSION = "0.1.0";

class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Max-Age", "86400");
  res.setHeader("Vary", "Origin");
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ""), "utf8");
  const right = Buffer.from(String(b || ""), "utf8");
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function isAuthorized(req, token) {
  const header = req.headers.authorization || "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return Boolean(match && safeEqual(match[1].trim(), token));
}

async function readJson(req, limitBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) {
      throw new HttpError(413, "BODY_TOO_LARGE", `Treść żądania jest za duża (limit ${limitBytes} B).`);
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) {
    throw new HttpError(400, "EMPTY_BODY", "Brak treści żądania.");
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "INVALID_JSON", "Treść żądania nie jest poprawnym JSON-em.");
  }
}

function validateAnswerBody(body, config) {
  if (!body || typeof body !== "object") {
    throw new HttpError(400, "INVALID_BODY", "Oczekiwano obiektu JSON.");
  }
  if (!Array.isArray(body.questions) || body.questions.length === 0) {
    throw new HttpError(400, "NO_QUESTIONS", "Pole questions musi być niepustą tablicą.");
  }
  if (body.questions.length > config.maxQuestions) {
    throw new HttpError(400, "TOO_MANY_QUESTIONS", `Maksymalnie ${config.maxQuestions} pytań w jednym żądaniu.`);
  }

  const seen = new Set();
  const questions = body.questions.map((input, index) => {
    if (!input || typeof input !== "object") {
      throw new HttpError(400, "INVALID_QUESTION", `Pytanie #${index} nie jest obiektem.`);
    }
    const id = String(input.id ?? `q${index}`).trim().slice(0, 80);
    if (!id) throw new HttpError(400, "INVALID_QUESTION_ID", `Pytanie #${index} nie ma id.`);
    if (seen.has(id)) throw new HttpError(400, "DUPLICATE_QUESTION_ID", `Duplikat id pytania: ${id}`);
    seen.add(id);

    const text = String(input.text || "").replace(/\u0000/g, "").trim().slice(0, 4_000);
    if (text.length < 2) {
      throw new HttpError(400, "EMPTY_QUESTION", `Pytanie ${id} jest puste.`);
    }

    const options = Array.isArray(input.options)
      ? input.options
          .map((option) => String(option || "").replace(/\u0000/g, "").trim().slice(0, 500))
          .filter(Boolean)
          .slice(0, 12)
      : [];

    let type = input.type;
    if (!["choice", "text", "open"].includes(type)) {
      type = options.length >= 2 ? "choice" : "open";
    }
    if (type === "choice" && options.length < 2) {
      throw new HttpError(400, "NOT_ENOUGH_OPTIONS", `Pytanie ${id} typu choice wymaga co najmniej 2 opcji.`);
    }

    return {
      id,
      type,
      text,
      options,
      multi: Boolean(input.multi),
    };
  });

  const model = body.model === undefined || body.model === null ? "" : String(body.model).trim().slice(0, 200);
  return { questions, model };
}

function createRateLimiter(limit, windowMs = 60_000) {
  const buckets = new Map();
  return function allow(key) {
    if (!limit) return true;
    const now = Date.now();
    const bucket = buckets.get(key) || [];
    const recent = bucket.filter((timestamp) => now - timestamp < windowMs);
    if (recent.length >= limit) {
      buckets.set(key, recent);
      return false;
    }
    recent.push(now);
    buckets.set(key, recent);
    if (buckets.size > 2_000) {
      for (const [bucketKey, timestamps] of buckets) {
        if (!timestamps.some((timestamp) => now - timestamp < windowMs)) buckets.delete(bucketKey);
      }
    }
    return true;
  };
}

function friendlyError(err) {
  if (err instanceof HttpError) {
    return {
      status: err.status,
      code: err.code,
      message: err.message,
      details: err.details,
    };
  }
  if (err instanceof UpstreamError) {
    const status = err.status === 504 ? 504 : err.status === 400 ? 400 : 502;
    return {
      status,
      code: err.code,
      message: err.message,
      details: err.details,
    };
  }
  return {
    status: 500,
    code: "INTERNAL_ERROR",
    message: "Wewnętrzny błąd mostka.",
  };
}

async function upstreamHealth(config, fetchImpl, log) {
  if (config.provider === "mock") {
    return { reachable: true, version: "mock", error: null };
  }
  if (config.provider === "openai") {
    return { reachable: null, version: null, error: null };
  }
  const client = new OpenCodeClient({
    url: config.opencodeUrl,
    username: config.opencodeUsername,
    password: config.opencodePassword,
    timeoutMs: Math.min(config.timeoutMs, 4_000),
    fetchImpl,
  });
  try {
    const info = await client.info();
    return { reachable: true, version: info?.version || null, error: null };
  } catch (err) {
    log(`health: OpenCode unreachable: ${err.message}`);
    return { reachable: false, version: null, error: err.message };
  }
}

export function createBridgeServer(config, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const log = deps.log || ((...args) => console.log(...args));
  const now = deps.now || (() => Date.now());
  const allowRequest = createRateLimiter(config.requestsPerMinute);
  const maxBodyBytes = 262_144;

  const server = http.createServer(async (req, res) => {
    const started = now();
    setCors(res);

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const remote = req.socket?.remoteAddress || "unknown";
    const requestUrl = new URL(req.url || "/", "http://bridge.local");
    const pathname = requestUrl.pathname;

    const finishLog = (status) => {
      log(`[bridge] ${req.method} ${pathname} ${status} ${now() - started}ms`);
    };

    try {
      if (pathname === "/" && req.method === "GET") {
        sendJson(res, 200, {
          service: SERVICE_NAME,
          version: SERVICE_VERSION,
          hint: "Użyj /api/health, /api/models i /api/answer z nagłówkiem Authorization: Bearer <token>.",
        });
        finishLog(200);
        return;
      }

      if (!pathname.startsWith("/api/")) {
        throw new HttpError(404, "NOT_FOUND", "Nie znaleziono trasy.");
      }

      if (!isAuthorized(req, config.token)) {
        res.setHeader("WWW-Authenticate", 'Bearer realm="wayground-ai-bridge"');
        throw new HttpError(401, "UNAUTHORIZED", "Brak lub nieprawidłowy token mostka.");
      }

      if (pathname === "/api/health" && req.method === "GET") {
        const upstream = await upstreamHealth(config, fetchImpl, log);
        const payload = {
          ok: true,
          service: SERVICE_NAME,
          version: SERVICE_VERSION,
          provider: config.provider,
          model: config.model || config.openaiModel,
          upstream,
          limits: {
            maxQuestions: config.maxQuestions,
            requestsPerMinute: config.requestsPerMinute,
          },
        };
        sendJson(res, 200, payload);
        finishLog(200);
        return;
      }

      if (pathname === "/api/models" && req.method === "GET") {
        const result = await listModels(config, fetchImpl);
        sendJson(res, 200, { ok: true, ...result });
        finishLog(200);
        return;
      }

      if (pathname === "/api/answer" && req.method === "POST") {
        if (!allowRequest(remote)) {
          res.setHeader("Retry-After", "60");
          throw new HttpError(429, "RATE_LIMITED", "Zbyt wiele pytań w krótkim czasie. Odczekaj minutę.");
        }
        const body = await readJson(req, maxBodyBytes);
        const { questions, model } = validateAnswerBody(body, config);
        const result = await answerQuestions({ questions, model, config, fetchImpl });
        sendJson(res, 200, {
          ok: true,
          ...result,
          meta: {
            ...result.meta,
            questionCount: questions.length,
          },
        });
        finishLog(200);
        return;
      }

      throw new HttpError(404, "NOT_FOUND", "Nie znaleziono trasy.");
    } catch (err) {
      const friendly = friendlyError(err);
      if (friendly.status >= 500) {
        log(`[bridge] error ${friendly.code}: ${friendly.message}`);
      }
      sendJson(res, friendly.status, {
        ok: false,
        error: {
          code: friendly.code,
          message: friendly.message,
          ...(friendly.details ? { details: friendly.details } : {}),
        },
      });
      finishLog(friendly.status);
    }
  });

  server.requestTimeout = 0;
  server.headersTimeout = 20_000;
  server.keepAliveTimeout = 65_000;
  server.bridgeConfig = publicConfig(config);
  return server;
}

export function startBridge(config, deps = {}) {
  const server = createBridgeServer(config, deps);
  return new Promise((resolve, reject) => {
    server.once("error", (err) => {
      if (err.code === "EADDRINUSE") {
        reject(
          new Error(
            `Port ${config.port} jest już zajęty. Zmień port w config.json lub zatrzymaj poprzednią instancję.`
          )
        );
      } else {
        reject(err);
      }
    });
    server.listen(config.port, config.host, () => {
      const address = server.address();
      const host = typeof address === "object" && address ? address.address : config.host;
      const port = typeof address === "object" && address ? address.port : config.port;
      resolve({
        server,
        host,
        port,
        url: `http://${host.includes(":") ? `[${host}]` : host}:${port}`,
        close: () =>
          new Promise((closeResolve, closeReject) => {
            server.close((err) => (err ? closeReject(err) : closeResolve()));
          }),
      });
    });
  });
}
