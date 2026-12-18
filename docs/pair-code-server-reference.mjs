#!/usr/bin/env node
/**
 * Let Me Play (LMP) — 6-Digit Short Pairing Code Reference Backend (v1)
 *
 * Zero-dependency runnable Node.js reference server for backend handoff.
 * Run locally to test against Desktop + Android + WeChat Mini Program:
 *   node docs/pair-code-server-reference.mjs
 *
 * Production deployment checklist for backend coworker:
 *   1. Put behind HTTPS (Nginx / Caddy / Cloud LB) on your ICP-filed domain
 *      (e.g. `https://api.your-domain.cn`).
 *   2. Replace the in-memory `store` Map below with Redis (`SETEX pair:<code> <ttl> <json>`
 *      + atomic `GETDEL pair:<code>`) so multiple backend replicas share state.
 *   3. Keep strict IP rate limiting (5-8 attempts/minute/IP) on `GET /v1/pair-codes/:code`
 *      to prevent brute-forcing 6-digit codes.
 *   4. Optional: require an app-level API key or signed desktop attestation on `POST /v1/pair-codes`.
 */
import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import http from "node:http";

const PORT = Number.parseInt(process.env.PORT ?? "8787", 10);
const DEFAULT_TTL_SECONDS = 300;
const MIN_TTL_SECONDS = 30;
const MAX_TTL_SECONDS = 900;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_ATTEMPTS = 8;

/** @type {Map<string, { code: string; payload: any; expiresAt: number; revokeSecret: string; consumedAt: number | null }>} */
const store = new Map();
/** @type {Map<string, number[]>} */
const attemptsByIp = new Map();

function sendJson(res, status, body) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "authorization, content-type, x-lmp-revoke-secret",
    "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  });
  res.end(JSON.stringify(body));
}

function normalizeCode(raw) {
  const digits = String(raw || "").replace(/[\s-]+/g, "");
  return /^\d{6}$/.test(digits) ? digits : null;
}

function safeEqual(a, b) {
  if (!a || !b) return false;
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

function prune(now = Date.now()) {
  for (const [code, entry] of store.entries()) {
    const deadline =
      entry.consumedAt !== null
        ? Math.min(entry.expiresAt, entry.consumedAt + 60_000)
        : entry.expiresAt;
    if (now >= deadline) store.delete(code);
  }
  for (const [ip, hits] of attemptsByIp.entries()) {
    const recent = hits.filter((t) => now - t < RATE_WINDOW_MS);
    if (recent.length === 0) attemptsByIp.delete(ip);
    else attemptsByIp.set(ip, recent);
  }
}

function checkRateLimit(ip, now = Date.now()) {
  const recent = (attemptsByIp.get(ip) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  if (recent.length >= RATE_MAX_ATTEMPTS) {
    const oldest = recent[0] ?? now;
    return Math.max(1, Math.ceil((RATE_WINDOW_MS - (now - oldest)) / 1000));
  }
  recent.push(now);
  attemptsByIp.set(ip, recent);
  return null;
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    size += buf.length;
    if (size > 64 * 1024) throw new Error("Payload too large");
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  return text ? JSON.parse(text) : {};
}

function getClientIp(req) {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) return xff.split(",")[0].trim();
  return req.socket.remoteAddress || "unknown";
}

// eslint-disable-next-line complexity
const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    sendJson(res, 204, {});
    return;
  }

  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  const pathname = url.pathname;
  const now = Date.now();
  prune(now);

  if (req.method === "GET" && pathname === "/health") {
    sendJson(res, 200, { ok: true, service: "lmp-pair-code-v1", activeCodes: store.size });
    return;
  }

  // 1) POST /v1/pair-codes — Desktop registers pairing payload and receives a 6-digit code
  if (req.method === "POST" && pathname === "/v1/pair-codes") {
    try {
      const body = await readJson(req);
      const ttlSeconds = Math.max(
        MIN_TTL_SECONDS,
        Math.min(MAX_TTL_SECONDS, Math.round(Number(body.ttlSeconds) || DEFAULT_TTL_SECONDS)),
      );
      const mini = body.miniProgram && typeof body.miniProgram === "object" ? body.miniProgram : {};
      const payload = {
        version: 1,
        hostName:
          typeof body.hostName === "string" && body.hostName.trim()
            ? body.hostName.trim()
            : "LMP-PC",
        serverId:
          typeof body.serverId === "string" && body.serverId.trim() ? body.serverId.trim() : null,
        nativeOfferUrl:
          typeof body.nativeOfferUrl === "string" && body.nativeOfferUrl.trim()
            ? body.nativeOfferUrl.trim()
            : null,
        nativeDirectEndpoints: Array.isArray(body.nativeDirectEndpoints)
          ? body.nativeDirectEndpoints.filter((x) => typeof x === "string" && x.trim().length > 0)
          : [],
        miniProgram: {
          url: typeof mini.url === "string" ? mini.url.trim() : "",
          token: typeof mini.token === "string" ? mini.token.trim() : "",
        },
      };

      let code = "";
      for (let i = 0; i < 20; i += 1) {
        const candidate = String(randomInt(0, 1_000_000)).padStart(6, "0");
        if (!store.has(candidate)) {
          code = candidate;
          break;
        }
      }
      if (!code) {
        sendJson(res, 503, {
          ok: false,
          error: "CODE_POOL_BUSY",
          message: "配对码生成繁忙，请重试",
        });
        return;
      }

      const revokeSecret = `rev_${randomBytes(16).toString("hex")}`;
      const expiresAt = now + ttlSeconds * 1000;
      store.set(code, { code, payload, expiresAt, revokeSecret, consumedAt: null });

      sendJson(res, 201, { ok: true, code, expiresAt, ttlSeconds, revokeSecret });
    } catch (err) {
      sendJson(res, 400, {
        ok: false,
        error: "BAD_REQUEST",
        message: err instanceof Error ? err.message : "Invalid JSON",
      });
    }
    return;
  }

  const match = pathname.match(/^\/v1\/pair-codes\/([^/]+)$/);
  if (match) {
    const rawCode = decodeURIComponent(match[1]);

    // 2) GET /v1/pair-codes/:code — Mobile (Android/iOS/Mini Program) redeems & consumes the code
    if (req.method === "GET") {
      const retryAfter = checkRateLimit(getClientIp(req), now);
      if (retryAfter !== null) {
        sendJson(res, 429, {
          ok: false,
          error: "RATE_LIMITED",
          message: `尝试次数过多，请 ${retryAfter} 秒后再试`,
          retryAfterSeconds: retryAfter,
        });
        return;
      }

      const code = normalizeCode(rawCode);
      if (!code) {
        sendJson(res, 400, { ok: false, error: "INVALID_CODE", message: "请输入 6 位数字配对码" });
        return;
      }

      const entry = store.get(code);
      if (!entry || now >= entry.expiresAt) {
        sendJson(res, 404, {
          ok: false,
          error: "CODE_NOT_FOUND",
          message: "配对码不存在或已过期，请在电脑端刷新",
        });
        return;
      }

      if (entry.consumedAt !== null) {
        sendJson(res, 410, {
          ok: false,
          error: "CODE_CONSUMED",
          message: "该配对码已被使用，请在电脑端点击「换一个新码」",
        });
        return;
      }

      entry.consumedAt = now;
      sendJson(res, 200, {
        ok: true,
        code: entry.code,
        expiresAt: entry.expiresAt,
        ...entry.payload,
      });
      return;
    }

    // 3) DELETE /v1/pair-codes/:code — Desktop revokes an active code
    if (req.method === "DELETE") {
      const code = normalizeCode(rawCode);
      const secret = String(req.headers["x-lmp-revoke-secret"] || "").trim();
      const entry = code ? store.get(code) : null;
      if (!entry) {
        sendJson(res, 200, { ok: false });
        return;
      }
      if (!safeEqual(secret, entry.revokeSecret)) {
        sendJson(res, 401, { ok: false, error: "UNAUTHORIZED", message: "无效的撤销凭证" });
        return;
      }
      store.delete(code);
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  sendJson(res, 404, { ok: false, error: "NOT_FOUND", message: "Not Found" });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[LMP Pair-Code Reference Server] listening on http://0.0.0.0:${PORT}`);
  console.log("  POST   /v1/pair-codes        -> create 6-digit code");
  console.log("  GET    /v1/pair-codes/:code  -> redeem 6-digit code (single-use)");
  console.log("  DELETE /v1/pair-codes/:code  -> revoke active code");
});
