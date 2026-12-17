#!/usr/bin/env node
/**
 * Local static host + same-origin API reverse proxy for Let Me Play Web Edition.
 *
 * Serves packages/app/dist on http://127.0.0.1:8088 (configurable via LMP_WEB_PORT)
 * and proxies /lmp-api/* -> https://api.letmeplay.cn:8446/* (configurable via
 * LMP_ACCOUNT_ORIGIN) so browser email login works immediately with zero CORS issues.
 */
import http from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(rootDir, "packages", "app", "dist");
const port = Number(process.env.LMP_WEB_PORT || 8088);
const host = process.env.LMP_WEB_HOST || "127.0.0.1";
const accountOrigin = (process.env.LMP_ACCOUNT_ORIGIN || "https://api.letmeplay.cn:8446").replace(
  /\/+$/,
  "",
);
const relayEndpoint = (process.env.LMP_RELAY_ENDPOINT || "relay.letmeplay.cn:8446").trim();

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
};

if (!existsSync(path.join(distDir, "index.html"))) {
  console.error(
    `[lmp-web] Missing ${path.join(distDir, "index.html")}.\n` +
      `Run: npm run build:web --workspace=@getpaseo/app`,
  );
  process.exit(1);
}

function injectRuntimeConfig(html) {
  const configScript =
    `<script>window.__LMP_ACCOUNT_API_BASE__="/lmp-api/v1/";` +
    `window.__LMP_RELAY_ENDPOINT__=${JSON.stringify(relayEndpoint)};</script>`;
  if (html.includes("</head>")) {
    return html.replace("</head>", `${configScript}</head>`);
  }
  return `${configScript}${html}`;
}

async function proxyAccountApi(req, res) {
  const upstreamPath = req.url.slice("/lmp-api".length) || "/";
  if (
    !upstreamPath.startsWith("/v1/") &&
    !upstreamPath.startsWith("/updates/") &&
    upstreamPath !== "/health"
  ) {
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
    return;
  }

  const upstreamUrl = `${accountOrigin}${upstreamPath}`;
  const headers = {};
  for (const name of [
    "content-type",
    "authorization",
    "x-lmp-version",
    "x-lmp-platform",
    "x-lmp-audience",
  ]) {
    const val = req.headers[name];
    if (typeof val === "string" && val.length > 0) {
      headers[name] = val;
    }
  }

  let body;
  if (req.method !== "GET" && req.method !== "HEAD") {
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
    }
    body = Buffer.concat(chunks);
  }

  try {
    const upstreamRes = await fetch(upstreamUrl, {
      method: req.method,
      headers,
      body,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    const payload = Buffer.from(await upstreamRes.arrayBuffer());
    res.writeHead(upstreamRes.status, {
      "Content-Type": upstreamRes.headers.get("content-type") || "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(payload);
  } catch (error) {
    res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({
        error: "upstream_unreachable",
        detail: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}

function serveStatic(req, res) {
  const rawPathname = (req.url || "/").split("?")[0];
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(rawPathname);
  } catch {
    res.writeHead(400);
    res.end("Bad Request");
    return;
  }

  const normalized = path.posix.normalize(decodedPath).replace(/^\/+/, "");
  const candidate = path.resolve(distDir, normalized);
  const insideDist = candidate === distDir || candidate.startsWith(distDir + path.sep);

  let targetFile = null;
  if (insideDist && existsSync(candidate) && statSync(candidate).isFile()) {
    targetFile = candidate;
  } else if (!path.extname(normalized)) {
    targetFile = path.join(distDir, "index.html");
  }

  if (!targetFile || !existsSync(targetFile)) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }

  const ext = path.extname(targetFile).toLowerCase();
  const mime = MIME_TYPES[ext] || "application/octet-stream";
  if (targetFile === path.join(distDir, "index.html")) {
    const html = injectRuntimeConfig(readFileSync(targetFile, "utf8"));
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(html);
    return;
  }

  const isHashedAsset = targetFile.includes(`${path.sep}_expo${path.sep}static${path.sep}`);
  res.writeHead(200, {
    "Content-Type": mime,
    "Cache-Control": isHashedAsset ? "public, max-age=31536000, immutable" : "no-cache",
  });
  res.end(readFileSync(targetFile));
}

const server = http.createServer(async (req, res) => {
  if ((req.url || "").startsWith("/lmp-api/")) {
    await proxyAccountApi(req, res);
    return;
  }
  serveStatic(req, res);
});

server.listen(port, host, () => {
  console.log(`[lmp-web] Let Me Play Web Edition ready: http://${host}:${port}`);
  console.log(`[lmp-web] Account API proxy: /lmp-api/* -> ${accountOrigin}`);
  console.log(`[lmp-web] Relay endpoint: wss://${relayEndpoint}`);
});
