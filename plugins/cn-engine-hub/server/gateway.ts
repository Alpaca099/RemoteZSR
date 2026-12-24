import { serverText } from "./i18n.js";
import { randomUUID } from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { GatewayRequestLog, GatewayStatus, RouteProtocol } from "../shared/contracts.js";
import {
  anthropicToOpenAiRequest,
  anthropicToOpenAiResponse,
  anthropicToResponsesResponse,
  chatCompletionsToResponsesResponse,
  openAiToAnthropicRequest,
  openAiToAnthropicResponse,
  pipeAnthropicSseToOpenAiSse,
  pipeAnthropicSseToResponsesSse,
  pipeChatCompletionsSseToResponsesSse,
  pipeOpenAiSseToAnthropicSse,
  resolveMappedModel,
  responsesToChatCompletionsRequest,
} from "./protocol-translator.js";
import { maskSecret, type HubStore, type StoredModelRoute } from "./store.js";

const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const TEST_TIMEOUT_MS = 15_000;
const MAX_LOG_ENTRIES = 60;

export type SessionRouteTarget =
  | { kind: "auto" }
  | { kind: "direct" }
  | { kind: "pinned"; routeId: string; modelId: string | null };

interface ParsedGatewayPath {
  sessionId: string | null;
  pinnedRouteId: string | null;
  pinnedModel: string | null;
  incomingProtocol: RouteProtocol;
  suffixPath: string;
  isResponsesApi: boolean;
}

/**
 * Parses live per-agent, pinned, and global gateway paths:
 * - `/s/<agentId>/openai/v1/responses` (live mid-chat model hot-switching!)
 * - `/s/<agentId>/anthropic/v1/messages`
 * - `/r/<routeId>/openai/v1/chat/completions`
 * - `/r/<routeId>/m/<urlEncodedModel>/anthropic/v1/messages`
 * - `/openai/v1/chat/completions`
 * - `/anthropic/v1/messages`
 */
export function parseGatewayUrl(rawUrl: string): ParsedGatewayPath {
  let rest = rawUrl.split("?")[0] ?? "/";
  let sessionId: string | null = null;
  let pinnedRouteId: string | null = null;
  let pinnedModel: string | null = null;

  const sessionMatch = /^\/s\/([^/]+)(\/.*)$/.exec(rest);
  if (sessionMatch) {
    sessionId = decodeURIComponent(sessionMatch[1]!);
    rest = sessionMatch[2]!;
  } else {
    const pinnedMatch = /^\/r\/([^/]+)(\/.*)$/.exec(rest);
    if (pinnedMatch) {
      pinnedRouteId = decodeURIComponent(pinnedMatch[1]!);
      rest = pinnedMatch[2]!;
      const modelMatch = /^\/m\/([^/]+)(\/.*)$/.exec(rest);
      if (modelMatch) {
        pinnedModel = decodeURIComponent(modelMatch[1]!);
        rest = modelMatch[2]!;
      }
    }
  }

  let incomingProtocol: RouteProtocol;
  let suffixPath: string;
  if (rest.startsWith("/anthropic")) {
    incomingProtocol = "anthropic";
    suffixPath = rest.slice("/anthropic".length) || "/v1/messages";
  } else if (rest.startsWith("/openai")) {
    incomingProtocol = "openai";
    suffixPath = rest.slice("/openai".length) || "/v1/chat/completions";
  } else if (rest.startsWith("/v1/messages")) {
    incomingProtocol = "anthropic";
    suffixPath = rest;
  } else {
    incomingProtocol = "openai";
    suffixPath = rest;
  }

  const isResponsesApi =
    incomingProtocol === "openai" &&
    (suffixPath === "/v1/responses" || suffixPath === "/responses");

  return { sessionId, pinnedRouteId, pinnedModel, incomingProtocol, suffixPath, isResponsesApi };
}

function supportsNativeOpenAiResponsesApi(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    return parsed.hostname === "api.openai.com";
  } catch {
    return false;
  }
}

function readRequestBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function buildUpstreamUrl(baseUrl: string, suffixPath: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  let cleanSuffix = suffixPath.startsWith("/") ? suffixPath : `/${suffixPath}`;
  if (cleanBase.endsWith("/v1") && cleanSuffix.startsWith("/v1/")) {
    cleanSuffix = cleanSuffix.slice(3);
  }
  return `${cleanBase}${cleanSuffix}`;
}

export class LocalModelGateway {
  private server: http.Server | null = null;
  private running = false;
  private port: number;
  private totalRequests = 0;
  private translatedRequests = 0;
  private failoverCount = 0;
  private errorCount = 0;
  private lastError: string | null = null;
  private circuitThreshold = 3;
  private circuitCooldownSec = 60;
  private logs: GatewayRequestLog[] = [];
  private readonly sessionTargets = new Map<string, SessionRouteTarget>();

  constructor(
    private readonly store: HubStore,
    initialPort = 18765,
  ) {
    this.port = initialPort;
  }

  setSessionTarget(sessionId: string, target: SessionRouteTarget | null): void {
    if (!sessionId.trim()) return;
    if (!target) {
      this.sessionTargets.delete(sessionId);
    } else {
      this.sessionTargets.set(sessionId, target);
    }
  }

  getSessionTarget(sessionId: string): SessionRouteTarget | undefined {
    return this.sessionTargets.get(sessionId);
  }

  buildAgentSessionUrls(agentId: string): {
    openaiBaseUrl: string;
    anthropicBaseUrl: string;
  } {
    const seg = `/s/${encodeURIComponent(agentId)}`;
    return {
      openaiBaseUrl: `http://127.0.0.1:${this.port}${seg}/openai/v1`,
      anthropicBaseUrl: `http://127.0.0.1:${this.port}${seg}/anthropic`,
    };
  }

  configureCircuitBreaker(threshold: number, cooldownSec: number): void {
    this.circuitThreshold = threshold;
    this.circuitCooldownSec = cooldownSec;
  }

  getStatus(): GatewayStatus {
    const state = this.store.getState();
    return {
      running: this.running,
      port: this.port,
      openaiBaseUrl: `http://127.0.0.1:${this.port}/openai/v1`,
      anthropicBaseUrl: `http://127.0.0.1:${this.port}/anthropic`,
      localTokenMasked: maskSecret(state.gatewayToken),
      activeOpenaiRouteId: state.activeOpenaiRouteId,
      activeAnthropicRouteId: state.activeAnthropicRouteId,
      totalRequests: this.totalRequests,
      translatedRequests: this.translatedRequests,
      failoverCount: this.failoverCount,
      errorCount: this.errorCount,
      lastError: this.lastError,
    };
  }

  buildSessionUrls(
    routeId?: string | null,
    modelId?: string | null,
  ): {
    openaiBaseUrl: string;
    anthropicBaseUrl: string;
  } {
    if (!routeId) {
      return {
        openaiBaseUrl: `http://127.0.0.1:${this.port}/openai/v1`,
        anthropicBaseUrl: `http://127.0.0.1:${this.port}/anthropic`,
      };
    }
    const routeSeg = `/r/${encodeURIComponent(routeId)}`;
    const modelSeg = modelId ? `/m/${encodeURIComponent(modelId)}` : "";
    return {
      openaiBaseUrl: `http://127.0.0.1:${this.port}${routeSeg}${modelSeg}/openai/v1`,
      anthropicBaseUrl: `http://127.0.0.1:${this.port}${routeSeg}${modelSeg}/anthropic`,
    };
  }

  getRecentLogs(): GatewayRequestLog[] {
    return [...this.logs];
  }

  clearLogs(): void {
    this.logs = [];
  }

  private pushLog(entry: GatewayRequestLog): void {
    this.logs.unshift(entry);
    if (this.logs.length > MAX_LOG_ENTRIES) {
      this.logs.length = MAX_LOG_ENTRIES;
    }
  }

  getLocalToken(): string {
    return this.store.getState().gatewayToken;
  }

  async start(port?: number): Promise<void> {
    const targetPort = port ?? this.port;
    if (this.running && this.port === targetPort) return;
    await this.stop();
    this.port = targetPort;

    const srv = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        srv.off("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        srv.off("error", onError);
        const addr = srv.address();
        if (addr && typeof addr === "object") {
          this.port = addr.port;
        }
        resolve();
      };
      srv.once("error", onError);
      srv.once("listening", onListening);
      srv.listen(this.port, "127.0.0.1");
    });

    this.server = srv;
    this.running = true;
    this.lastError = null;
  }

  async stop(): Promise<void> {
    if (!this.server) {
      this.running = false;
      return;
    }
    const srv = this.server;
    this.server = null;
    this.running = false;
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });
  }

  private verifyAuth(req: IncomingMessage): boolean {
    const expected = this.store.getState().gatewayToken;
    const authHeader = req.headers.authorization;
    if (typeof authHeader === "string" && authHeader === `Bearer ${expected}`) {
      return true;
    }
    const xApiKey = req.headers["x-api-key"];
    if (typeof xApiKey === "string" && xApiKey === expected) {
      return true;
    }
    return false;
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reqUrl = req.url ?? "/";
    if (reqUrl === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, status: this.getStatus() }));
      return;
    }

    if (!this.verifyAuth(req)) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid local gateway token" } }));
      return;
    }

    const parsedUrl = parseGatewayUrl(reqUrl);
    const { incomingProtocol, suffixPath, isResponsesApi } = parsedUrl;
    let pinnedRouteId = parsedUrl.pinnedRouteId;
    let pinnedModel = parsedUrl.pinnedModel;

    // Resolve live dynamic target for `/s/<agentId>/...` so mid-conversation switches work with 0ms restart!
    if (parsedUrl.sessionId) {
      const liveTarget = this.sessionTargets.get(parsedUrl.sessionId);
      if (liveTarget?.kind === "pinned") {
        pinnedRouteId = liveTarget.routeId;
        pinnedModel = liveTarget.modelId;
      } else {
        pinnedRouteId = null;
        pinnedModel = null;
      }
    }

    const chain = this.store.getFailoverChain(incomingProtocol, pinnedRouteId);

    if (chain.length === 0) {
      this.errorCount += 1;
      this.lastError = serverText("gw.noRoutes");
      res.writeHead(503, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: { message: "No enabled model route configured in cn-engine-hub." },
        }),
      );
      return;
    }

    // Synthetic /v1/models endpoint listing all configured models
    if (req.method === "GET" && (suffixPath === "/v1/models" || suffixPath === "/models")) {
      const seen = new Set<string>();
      const models: { id: string; object: string; owned_by: string }[] = [];
      for (const route of chain) {
        for (const m of route.models) {
          if (!seen.has(m)) {
            seen.add(m);
            models.push({ id: m, object: "model", owned_by: route.name });
          }
        }
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: models }));
      return;
    }

    const rawBody = await readRequestBody(req);
    const contentType = req.headers["content-type"];
    const isJsonBody =
      rawBody.length > 0 && Boolean(contentType?.toLowerCase().includes("application/json"));

    let parsedJson: Record<string, unknown> | null = null;
    if (isJsonBody) {
      try {
        const parsed = JSON.parse(rawBody.toString("utf8")) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          parsedJson = parsed as Record<string, unknown>;
        }
      } catch {
        parsedJson = null;
      }
    }

    const requestedModel =
      parsedJson && typeof parsedJson.model === "string" ? parsedJson.model : "";
    const isStreaming = Boolean(parsedJson?.stream);
    this.totalRequests += 1;

    let lastFailureStatus = 502;
    let lastFailureBody = JSON.stringify({ error: { message: "All upstream routes failed" } });

    for (let i = 0; i < chain.length; i++) {
      const route = chain[i]!;
      const isFailoverAttempt = i > 0;
      const translateResponsesToChat =
        parsedJson !== null &&
        isResponsesApi &&
        route.protocol === "openai" &&
        !supportsNativeOpenAiResponsesApi(route.baseUrl);
      const translateResponsesToAnthropic =
        parsedJson !== null && isResponsesApi && route.protocol === "anthropic";
      const needsProtocolTranslation =
        parsedJson !== null && !isResponsesApi && incomingProtocol !== route.protocol;
      const needsTranslation =
        translateResponsesToChat || translateResponsesToAnthropic || needsProtocolTranslation;

      const resolvedModel = resolveMappedModel({
        requestedModel,
        route,
        pinnedModel: i === 0 ? pinnedModel : null,
        isFailover: isFailoverAttempt,
        isProtocolTranslated: needsTranslation,
      });

      let upstreamSuffix = suffixPath;
      let forwardBody: Buffer;

      if (translateResponsesToChat && parsedJson) {
        upstreamSuffix = "/v1/chat/completions";
        const converted = responsesToChatCompletionsRequest(parsedJson, resolvedModel);
        forwardBody = Buffer.from(JSON.stringify(converted), "utf8");
      } else if (translateResponsesToAnthropic && parsedJson) {
        upstreamSuffix = "/v1/messages";
        const asChat = responsesToChatCompletionsRequest(parsedJson, resolvedModel);
        const converted = openAiToAnthropicRequest(asChat, resolvedModel);
        forwardBody = Buffer.from(JSON.stringify(converted), "utf8");
      } else if (needsProtocolTranslation && parsedJson) {
        if (incomingProtocol === "anthropic" && route.protocol === "openai") {
          upstreamSuffix = "/v1/chat/completions";
          const converted = anthropicToOpenAiRequest(parsedJson, resolvedModel);
          forwardBody = Buffer.from(JSON.stringify(converted), "utf8");
        } else {
          upstreamSuffix = "/v1/messages";
          const converted = openAiToAnthropicRequest(parsedJson, resolvedModel);
          forwardBody = Buffer.from(JSON.stringify(converted), "utf8");
        }
      } else if (parsedJson) {
        const cloned = { ...parsedJson, model: resolvedModel };
        forwardBody = Buffer.from(JSON.stringify(cloned), "utf8");
      } else {
        forwardBody = rawBody;
      }

      const upstreamUrl = buildUpstreamUrl(route.baseUrl, upstreamSuffix);
      const headers: Record<string, string> = {
        ...route.customHeaders,
      };
      if (contentType) headers["content-type"] = contentType;
      if (typeof req.headers.accept === "string") headers.accept = req.headers.accept;
      if (route.protocol === "anthropic") {
        headers["x-api-key"] = route.apiKey;
        headers.authorization = `Bearer ${route.apiKey}`;
        headers["anthropic-version"] =
          typeof req.headers["anthropic-version"] === "string"
            ? req.headers["anthropic-version"]
            : "2023-06-01";
        if (typeof req.headers["anthropic-beta"] === "string") {
          headers["anthropic-beta"] = req.headers["anthropic-beta"];
        }
      } else {
        headers.authorization = `Bearer ${route.apiKey}`;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), route.timeoutMs);
      const startedAt = Date.now();

      try {
        const upstreamRes = await fetch(upstreamUrl, {
          method: req.method ?? "POST",
          headers,
          body:
            req.method === "GET" || req.method === "HEAD" ? undefined : new Uint8Array(forwardBody),
          signal: controller.signal,
        });
        clearTimeout(timer);

        const latencyMs = Date.now() - startedAt;

        if (RETRYABLE_STATUSES.has(upstreamRes.status) && i + 1 < chain.length) {
          this.failoverCount += 1;
          lastFailureStatus = upstreamRes.status;
          lastFailureBody = await upstreamRes.text().catch(() => lastFailureBody);
          const errMsg = `HTTP ${upstreamRes.status}`;
          this.lastError = serverText("gw.routeFailedFailover", {
            name: route.name,
            error: errMsg,
          });
          this.store.recordRouteFailure(
            route.id,
            latencyMs,
            errMsg,
            this.circuitThreshold,
            this.circuitCooldownSec,
          );
          this.pushLog({
            id: randomUUID().slice(0, 8),
            timestamp: Date.now(),
            routeId: route.id,
            routeName: route.name,
            incomingProtocol,
            upstreamProtocol: route.protocol,
            translated: needsTranslation,
            requestedModel: requestedModel || "(default)",
            resolvedModel,
            statusCode: upstreamRes.status,
            latencyMs,
            failover: isFailoverAttempt,
            error: serverText("gw.failoverSuffix", { error: errMsg }),
          });
          continue;
        }

        if (needsTranslation) {
          this.translatedRequests += 1;
        }

        if (upstreamRes.ok) {
          this.store.recordRouteSuccess(
            route.id,
            latencyMs,
            serverText("gw.forwardSuccess", { status: upstreamRes.status }),
          );
        } else {
          this.store.recordRouteFailure(
            route.id,
            latencyMs,
            `HTTP ${upstreamRes.status}`,
            this.circuitThreshold,
            this.circuitCooldownSec,
          );
        }

        this.pushLog({
          id: randomUUID().slice(0, 8),
          timestamp: Date.now(),
          routeId: route.id,
          routeName: route.name,
          incomingProtocol,
          upstreamProtocol: route.protocol,
          translated: needsTranslation,
          requestedModel: requestedModel || "(default)",
          resolvedModel,
          statusCode: upstreamRes.status,
          latencyMs,
          failover: isFailoverAttempt,
          error: upstreamRes.ok ? null : `HTTP ${upstreamRes.status}`,
        });

        const baseMetaHeaders: Record<string, string> = {
          "x-cn-hub-route": route.id,
          "x-cn-hub-model": resolvedModel,
          "x-cn-hub-translated": needsTranslation ? "1" : "0",
          "x-cn-hub-failover": isFailoverAttempt ? "1" : "0",
        };

        // Translated response path (Responses <-> Chat/Anthropic, and Anthropic <-> OpenAI)
        if (needsTranslation && upstreamRes.ok) {
          if (isStreaming && upstreamRes.body) {
            res.writeHead(200, {
              ...baseMetaHeaders,
              "content-type": "text/event-stream; charset=utf-8",
              "cache-control": "no-cache",
              connection: "keep-alive",
            });
            if (translateResponsesToChat) {
              await pipeChatCompletionsSseToResponsesSse(
                upstreamRes.body,
                res,
                requestedModel || resolvedModel,
              );
            } else if (translateResponsesToAnthropic) {
              await pipeAnthropicSseToResponsesSse(
                upstreamRes.body,
                res,
                requestedModel || resolvedModel,
              );
            } else if (incomingProtocol === "anthropic" && route.protocol === "openai") {
              await pipeOpenAiSseToAnthropicSse(
                upstreamRes.body,
                res,
                requestedModel || resolvedModel,
              );
            } else {
              await pipeAnthropicSseToOpenAiSse(
                upstreamRes.body,
                res,
                requestedModel || resolvedModel,
              );
            }
            res.end();
            return;
          }

          const upstreamJson = (await upstreamRes.json()) as Record<string, unknown>;
          const translatedBody = translateResponsesToChat
            ? chatCompletionsToResponsesResponse(upstreamJson, requestedModel || resolvedModel)
            : translateResponsesToAnthropic
              ? anthropicToResponsesResponse(upstreamJson, requestedModel || resolvedModel)
              : incomingProtocol === "anthropic" && route.protocol === "openai"
                ? openAiToAnthropicResponse(upstreamJson, requestedModel || resolvedModel)
                : anthropicToOpenAiResponse(upstreamJson, requestedModel || resolvedModel);
          res.writeHead(200, {
            ...baseMetaHeaders,
            "content-type": "application/json",
          });
          res.end(JSON.stringify(translatedBody));
          return;
        }

        // Direct passthrough path (same protocol or non-OK error body)
        const outHeaders: Record<string, string> = { ...baseMetaHeaders };
        upstreamRes.headers.forEach((value, key) => {
          const lower = key.toLowerCase();
          if (
            lower === "transfer-encoding" ||
            lower === "content-encoding" ||
            lower === "content-length"
          ) {
            return;
          }
          outHeaders[key] = value;
        });

        res.writeHead(upstreamRes.status, outHeaders);
        if (!upstreamRes.body) {
          res.end();
          return;
        }

        const reader = upstreamRes.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) res.write(Buffer.from(value));
          }
        } finally {
          reader.releaseLock();
        }
        res.end();
        return;
      } catch (err) {
        clearTimeout(timer);
        const latencyMs = Date.now() - startedAt;
        const msg = err instanceof Error ? err.message : String(err);
        lastFailureBody = JSON.stringify({ error: { message: msg } });
        this.lastError = serverText("gw.routeFailed", { name: route.name, error: msg });
        this.store.recordRouteFailure(
          route.id,
          latencyMs,
          msg,
          this.circuitThreshold,
          this.circuitCooldownSec,
        );
        this.pushLog({
          id: randomUUID().slice(0, 8),
          timestamp: Date.now(),
          routeId: route.id,
          routeName: route.name,
          incomingProtocol,
          upstreamProtocol: route.protocol,
          translated: needsTranslation,
          requestedModel: requestedModel || "(default)",
          resolvedModel,
          statusCode: null,
          latencyMs,
          failover: isFailoverAttempt,
          error: msg,
        });
        if (i + 1 < chain.length) {
          this.failoverCount += 1;
          continue;
        }
      }
    }

    this.errorCount += 1;
    res.writeHead(lastFailureStatus, { "content-type": "application/json" });
    res.end(lastFailureBody);
  }

  async testRoute(route: StoredModelRoute): Promise<{
    ok: boolean;
    latencyMs: number;
    statusCode: number | null;
    message: string;
  }> {
    if (!route.apiKey.trim()) {
      const res = {
        ok: false,
        latencyMs: 0,
        statusCode: null,
        message: serverText("gw.apiKeyMissing"),
      };
      this.store.recordRouteFailure(route.id, 0, res.message, 999, 1);
      return res;
    }

    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TEST_TIMEOUT_MS);

    try {
      let response: Response;
      if (route.protocol === "openai") {
        const url = buildUpstreamUrl(route.baseUrl, "/v1/models");
        response = await fetch(url, {
          method: "GET",
          headers: { ...route.customHeaders, authorization: `Bearer ${route.apiKey}` },
          signal: controller.signal,
        });
        if (response.status === 404 || response.status === 405) {
          const chatUrl = buildUpstreamUrl(route.baseUrl, "/v1/chat/completions");
          response = await fetch(chatUrl, {
            method: "POST",
            headers: {
              ...route.customHeaders,
              "content-type": "application/json",
              authorization: `Bearer ${route.apiKey}`,
            },
            body: JSON.stringify({
              model: route.model,
              messages: [{ role: "user", content: "hi" }],
              max_tokens: 1,
            }),
            signal: controller.signal,
          });
        }
      } else {
        const msgUrl = buildUpstreamUrl(route.baseUrl, "/v1/messages");
        response = await fetch(msgUrl, {
          method: "POST",
          headers: {
            ...route.customHeaders,
            "content-type": "application/json",
            "x-api-key": route.apiKey,
            authorization: `Bearer ${route.apiKey}`,
            "anthropic-version": "2023-06-01",
          },
          body: JSON.stringify({
            model: route.model,
            max_tokens: 1,
            messages: [{ role: "user", content: "hi" }],
          }),
          signal: controller.signal,
        });
      }
      clearTimeout(timer);
      const latencyMs = Date.now() - startedAt;
      const ok = response.ok;
      let detail = ok
        ? serverText("gw.okDetail", { ms: latencyMs })
        : `HTTP ${response.status}`;
      if (!ok) {
        const errText = await response.text().catch(() => "");
        if (errText) detail = `HTTP ${response.status}: ${errText.slice(0, 140)}`;
      }
      if (ok) {
        this.store.recordRouteSuccess(route.id, latencyMs, detail);
      } else {
        this.store.recordRouteFailure(route.id, latencyMs, detail, 999, 1);
      }
      return { ok, latencyMs, statusCode: response.status, message: detail };
    } catch (err) {
      clearTimeout(timer);
      const latencyMs = Date.now() - startedAt;
      const message = err instanceof Error ? err.message : String(err);
      this.store.recordRouteFailure(route.id, latencyMs, message, 999, 1);
      return { ok: false, latencyMs, statusCode: null, message };
    }
  }
}
