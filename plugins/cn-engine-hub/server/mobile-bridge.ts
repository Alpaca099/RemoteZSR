import { serverText } from "./i18n.js";
import { timingSafeEqual } from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import type { PaseoApi } from "@getpaseo/plugin/server";
import {
  COMPOSER_ROUTE_META_KEY,
  ENGINE_CATALOG,
  MODEL_PRESETS,
  ROUTE_TARGET_DIRECT,
  type EngineId,
  type MobileBridgeStatus,
} from "../shared/contracts.js";
import type { RuntimeHubSettings } from "./config-sync.js";
import { syncNativeConfigs } from "./config-sync.js";
import type { EngineManager } from "./engine-manager.js";
import {
  classifyFriendlyError,
  isSystemErrorText,
  type ErrorAdvisorContext,
} from "./error-advisor.js";
import type { LocalModelGateway } from "./gateway.js";
import { CompositeMobileRelayAdapter, type MobileRelayAdapter } from "./mobile-relay-adapter.js";
import {
  PairCodeManager,
  readNativeDaemonOfferSnapshot,
  type ActivePairCodeSession,
  type PairCodePayload,
} from "./pair-code-service.js";
import { maskSecret, resolvePaseoHomeDir, toModelRouteView, type HubStore } from "./store.js";

interface QrCodeModule {
  create(
    text: string,
    options?: { errorCorrectionLevel?: "L" | "M" | "Q" | "H" },
  ): {
    modules: {
      size: number;
      get(row: number, col: number): number;
    };
  };
}

interface WsClientLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: "message", listener: (data: Buffer | string) => void): void;
  on(event: "close", listener: () => void): void;
  on(event: "error", listener: () => void): void;
}

interface WsServerLike {
  handleUpgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    callback: (ws: WsClientLike) => void,
  ): void;
  close(): void;
}

interface WsModule {
  WebSocketServer: new (options: { noServer: true }) => WsServerLike;
}

const WS_OPEN = 1;

function loadExternalModule<T>(specifier: string): T | null {
  const candidates: string[] = [];
  try {
    if (typeof import.meta?.url === "string" && import.meta.url.length > 0) {
      candidates.push(import.meta.url);
    }
  } catch {
    // import.meta.url is unavailable inside Paseo's eval plugin bundle
  }
  if (typeof process.argv[1] === "string" && path.isAbsolute(process.argv[1])) {
    candidates.push(process.argv[1]);
  }
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (typeof resourcesPath === "string" && resourcesPath.length > 0) {
    candidates.push(path.join(resourcesPath, "app.asar", "package.json"));
    candidates.push(path.join(resourcesPath, "app", "package.json"));
  }
  candidates.push(path.join(process.cwd(), "package.json"));

  for (const anchor of candidates) {
    try {
      return createRequire(anchor)(specifier) as T;
    } catch {
      // Try next resolution anchor
    }
  }
  return null;
}

function loadQrModule(): QrCodeModule | null {
  return loadExternalModule<QrCodeModule>("qrcode");
}

function loadWsModule(): WsModule | null {
  return loadExternalModule<WsModule>("ws");
}

function isVirtualAdapter(name: string): boolean {
  return /vmware|virtualbox|vbox|vethernet|docker|wsl|hyper-v|loopback|nordlynx|clash|mihomo|meta|tun|tap|zerotier/i.test(
    name,
  );
}

function scoreLanAddress(name: string, address: string): number {
  let score = 0;
  if (address.startsWith("192.168.")) score += 50;
  else if (address.startsWith("10.")) score += 40;
  else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(address)) score += 35;
  else if (address.startsWith("100.")) score += 20; // Tailscale CGNAT
  if (/wi-?fi|wlan|en0|ethernet|以太网/i.test(name)) score += 25;
  if (isVirtualAdapter(name)) score -= 60;
  return score;
}

export function discoverLanIpv4s(): string[] {
  const nets = os.networkInterfaces();
  const candidates: Array<{ address: string; score: number }> = [];
  const seen = new Set<string>();

  for (const [name, entries] of Object.entries(nets)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family !== "IPv4" || info.internal) continue;
      if (info.address.startsWith("169.254.")) continue; // Link-local APIPA
      if (seen.has(info.address)) continue;
      seen.add(info.address);
      candidates.push({ address: info.address, score: scoreLanAddress(name, info.address) });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.map((c) => c.address);
}

export function buildQrMatrix(payload: string): { qrSize: number; qrRows: string[] } {
  const qrMod = loadQrModule();
  if (!qrMod) return { qrSize: 0, qrRows: [] };
  try {
    const qr = qrMod.create(payload, { errorCorrectionLevel: "M" });
    const size = qr.modules.size;
    const rows: string[] = [];
    for (let r = 0; r < size; r += 1) {
      let rowStr = "";
      for (let c = 0; c < size; c += 1) {
        rowStr += qr.modules.get(r, c) ? "1" : "0";
      }
      rows.push(rowStr);
    }
    return { qrSize: size, qrRows: rows };
  } catch {
    return { qrSize: 0, qrRows: [] };
  }
}

function safeTokenEquals(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
    total += buf.length;
    if (total > 2 * 1024 * 1024) {
      throw new Error("Request body too large");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw) as unknown;
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "authorization, content-type, x-lmp-token, x-lmp-revoke-secret",
    "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  });
  res.end(JSON.stringify(body));
}

function normalizeTimelineRow(
  row: unknown,
  fallbackIdx: number,
  advisorCtx?: ErrorAdvisorContext,
): Record<string, unknown> {
  const rec = (row && typeof row === "object" ? row : {}) as Record<string, unknown>;
  const item = (rec.item && typeof rec.item === "object" ? rec.item : rec) as Record<
    string,
    unknown
  >;
  const seq = typeof rec.seq === "number" ? rec.seq : fallbackIdx;
  const timestamp = typeof rec.timestamp === "string" ? rec.timestamp : null;
  const type = typeof item.type === "string" ? item.type : "unknown";

  if (type === "user_message" || type === "assistant_message" || type === "reasoning") {
    const text = typeof item.text === "string" ? item.text : "";
    if (type === "assistant_message" && isSystemErrorText(text)) {
      return {
        seq,
        id: typeof item.messageId === "string" ? item.messageId : `seq_${seq}`,
        type: "error",
        text,
        errorAdvice: classifyFriendlyError(text, advisorCtx),
        timestamp,
      };
    }
    return {
      seq,
      id: typeof item.messageId === "string" ? item.messageId : `seq_${seq}`,
      type,
      text,
      timestamp,
    };
  }

  if (type === "tool_call") {
    const detail = (item.detail && typeof item.detail === "object" ? item.detail : null) as Record<
      string,
      unknown
    > | null;
    return {
      seq,
      id: typeof item.callId === "string" ? item.callId : `tool_${seq}`,
      type: "tool_call",
      toolName: typeof item.name === "string" ? item.name : "tool",
      toolStatus: typeof item.status === "string" ? item.status : "running",
      title: typeof item.title === "string" ? item.title : null,
      detail,
      error: item.error ?? null,
      timestamp,
    };
  }

  if (type === "error" || type === "notification") {
    const text = typeof item.message === "string" ? item.message : "";
    return {
      seq,
      id: `msg_${seq}`,
      type,
      level: typeof item.level === "string" ? item.level : "error",
      text,
      ...(type === "error" ? { errorAdvice: classifyFriendlyError(text, advisorCtx) } : {}),
      timestamp,
    };
  }

  if (type === "todo" && Array.isArray(item.items)) {
    return {
      seq,
      id: `todo_${seq}`,
      type: "todo",
      items: item.items,
      timestamp,
    };
  }

  return {
    seq,
    id: `item_${seq}`,
    type,
    raw: item,
    timestamp,
  };
}

export interface MobileBridgeDeps {
  store: HubStore;
  gateway: LocalModelGateway;
  engineManager: EngineManager;
  getPaseo: () => PaseoApi | null;
  getSettings: () => RuntimeHubSettings;
  syncAgentRoute: (
    paseo: PaseoApi,
    agentId: string,
    provider: string,
    target: string,
  ) => Promise<{ ok: boolean; action: string; message: string }>;
  recoverAgent?: (
    paseo: PaseoApi,
    agentId: string,
    requestedTarget?: string | null,
    resendLastPrompt?: boolean,
  ) => Promise<{
    ok: boolean;
    action: string;
    routeTarget: string | null;
    resentText: string | null;
    message: string;
  }>;
}

interface ActiveWsClient {
  ws: WsClientLike;
  subscribedAgentId: string | null;
  cleanupAgentSub: (() => void) | null;
}

/**
 * Authenticated LAN / Relay Mobile Bridge for Let Me Play (LMP) WeChat Mini Program.
 * Speaks clean JSON REST + standard RFC-6455 WebSocket on `0.0.0.0:<port>` (default 18766),
 * exposing full workspace, chat, two-step CLI×Model selection, permissions, Engine Center,
 * and cc-switch API routing to WeChat Mini Program without opening Paseo's loopback daemon.
 */
export class MobileBridgeServer {
  private server: http.Server | null = null;
  private wss: WsServerLike | null = null;
  private running = false;
  private port = 18766;
  private lastError: string | null = null;
  private readonly clients = new Set<ActiveWsClient>();
  private stopLoginForward: (() => void) | null = null;
  private stopInstallForward: (() => void) | null = null;
  private readonly relayAdapter: MobileRelayAdapter;
  private readonly pairCodeManager: PairCodeManager;

  constructor(
    private readonly deps: MobileBridgeDeps,
    relayAdapter?: MobileRelayAdapter,
  ) {
    this.relayAdapter = relayAdapter ?? new CompositeMobileRelayAdapter();
    this.pairCodeManager = new PairCodeManager(
      () => this.deps.getSettings().pairCodeServiceUrl ?? "",
    );
  }

  async start(port: number): Promise<void> {
    if (this.running && this.port === port && this.server) {
      await this.syncRelayAdapter();
      return;
    }
    await this.stop();
    this.port = port;
    this.lastError = null;

    const wsMod = loadWsModule();
    this.wss = wsMod ? new wsMod.WebSocketServer({ noServer: true }) : null;

    this.stopLoginForward = this.deps.engineManager.subscribeLoginEvents((event) => {
      this.broadcast({ type: "login_event", event });
    });
    this.stopInstallForward = this.deps.engineManager.subscribeLogs((event) => {
      this.broadcast({ type: "install_log", event });
    });

    const srv = http.createServer((req, res) => {
      void this.handleHttp(req, res);
    });

    srv.on("upgrade", (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });

    await new Promise<void>((resolve, reject) => {
      srv.once("error", (err) => {
        this.lastError = err.message;
        reject(err);
      });
      srv.listen(port, "0.0.0.0", () => {
        const addr = srv.address();
        if (addr && typeof addr === "object") {
          this.port = addr.port;
        }
        this.server = srv;
        this.running = true;
        resolve();
      });
    });

    await this.syncRelayAdapter();
  }

  async syncRelayAdapter(): Promise<void> {
    const settings = this.deps.getSettings();
    await this.relayAdapter.start({
      mode: settings.mobileRelayMode ?? "lan_direct",
      localPort: this.port,
      hostName: os.hostname() || "LMP-PC",
      pairingToken: this.deps.store.getMobileBridgeToken(),
      publicUrl: settings.mobilePublicUrl ?? "",
      relayServerUrl: settings.mobileRelayServerUrl ?? "",
    });
  }

  async stop(): Promise<void> {
    await this.pairCodeManager.revokeActive();
    await this.relayAdapter.stop();
    this.stopLoginForward?.();
    this.stopLoginForward = null;
    this.stopInstallForward?.();
    this.stopInstallForward = null;

    for (const client of this.clients) {
      client.cleanupAgentSub?.();
      try {
        client.ws.close(1001, "Server stopping");
      } catch {
        // Ignore close errors
      }
    }
    this.clients.clear();

    if (this.wss) {
      try {
        this.wss.close();
      } catch {
        // Ignore
      }
      this.wss = null;
    }

    if (this.server) {
      const s = this.server;
      this.server = null;
      this.running = false;
      await new Promise<void>((resolve) => {
        s.close(() => resolve());
      });
    } else {
      this.running = false;
    }
  }

  getStatus(preferredIp?: string): MobileBridgeStatus {
    const lanIps = discoverLanIpv4s();
    const relayStatus = this.relayAdapter.getStatus();
    const chosenIp =
      preferredIp && lanIps.includes(preferredIp) ? preferredIp : (lanIps[0] ?? "127.0.0.1");
    // [COWORKER-RELAY-HANDOFF] When `relayStatus.publicUrl` is non-null (from reverse proxy or
    // OutboundWssRelayAdapter), Desktop QR code & Mini Program pairing automatically use it!
    const primaryUrl = relayStatus.publicUrl || `http://${chosenIp}:${this.port}`;
    const wsUrl =
      primaryUrl.replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://") + "/ws";
    const tokenFull = this.deps.store.getMobileBridgeToken();
    const hostName = os.hostname() || "LMP-PC";
    const pairingUrl = `lmp://connect?url=${encodeURIComponent(primaryUrl)}&token=${encodeURIComponent(tokenFull)}&name=${encodeURIComponent(hostName)}`;
    const { qrSize, qrRows } = buildQrMatrix(pairingUrl);

    return {
      running: this.running,
      port: this.port,
      hostName,
      lanIps,
      primaryUrl,
      wsUrl,
      pairingUrl,
      tokenMasked: maskSecret(tokenFull),
      tokenFull,
      connectedClients: this.clients.size,
      relayMode: relayStatus.mode,
      relayConnected: relayStatus.connected,
      relayPublicUrl: relayStatus.publicUrl,
      relayMessage: relayStatus.message,
      qrSize,
      qrRows,
      lastError: this.lastError,
    };
  }

  private buildPairCodePayload(preferredIp?: string): {
    payload: PairCodePayload;
    localFallbackUrl: string;
  } {
    const status = this.getStatus(preferredIp);
    const nativeSnapshot = readNativeDaemonOfferSnapshot(resolvePaseoHomeDir(), status.lanIps);
    return {
      payload: {
        version: 1,
        hostName: status.hostName,
        serverId: nativeSnapshot.serverId,
        nativeOfferUrl: nativeSnapshot.nativeOfferUrl,
        nativeDirectEndpoints: nativeSnapshot.nativeDirectEndpoints,
        miniProgram: {
          url: status.primaryUrl,
          token: status.tokenFull,
        },
      },
      localFallbackUrl: status.primaryUrl,
    };
  }

  async ensurePairCode(preferredIp?: string): Promise<ActivePairCodeSession> {
    const { payload, localFallbackUrl } = this.buildPairCodePayload(preferredIp);
    return this.pairCodeManager.ensureActive(payload, localFallbackUrl);
  }

  async refreshPairCode(preferredIp?: string): Promise<ActivePairCodeSession> {
    const { payload, localFallbackUrl } = this.buildPairCodePayload(preferredIp);
    return this.pairCodeManager.refresh(payload, localFallbackUrl);
  }

  async revokePairCode(): Promise<void> {
    await this.pairCodeManager.revokeActive();
  }

  disconnectAllClients(): void {
    for (const client of this.clients) {
      client.cleanupAgentSub?.();
      try {
        client.ws.close(4001, "Token rotated");
      } catch {
        // Ignore
      }
    }
    this.clients.clear();
  }

  private extractToken(req: IncomingMessage, parsedUrl: URL): string {
    const authHeader = req.headers.authorization?.trim() || "";
    if (authHeader.toLowerCase().startsWith("bearer ")) {
      return authHeader.slice(7).trim();
    }
    const headerToken = req.headers["x-lmp-token"];
    if (typeof headerToken === "string" && headerToken.trim()) {
      return headerToken.trim();
    }
    return parsedUrl.searchParams.get("token")?.trim() || "";
  }

  private isAuthorized(req: IncomingMessage, parsedUrl: URL): boolean {
    const provided = this.extractToken(req, parsedUrl);
    return safeTokenEquals(provided, this.deps.store.getMobileBridgeToken());
  }

  private broadcast(payload: Record<string, unknown>): void {
    const text = JSON.stringify(payload);
    for (const client of this.clients) {
      if (client.ws.readyState === WS_OPEN) {
        try {
          client.ws.send(text);
        } catch {
          // Ignore send failure
        }
      }
    }
  }

  private sendTo(client: ActiveWsClient, payload: Record<string, unknown>): void {
    if (client.ws.readyState !== WS_OPEN) return;
    try {
      client.ws.send(JSON.stringify(payload));
    } catch {
      // Ignore send failure
    }
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const parsedUrl = new URL(req.url ?? "/", `http://127.0.0.1:${this.port}`);
    if (parsedUrl.pathname !== "/ws" || !this.wss) {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }
    if (!this.isAuthorized(req, parsedUrl)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      const client: ActiveWsClient = {
        ws,
        subscribedAgentId: null,
        cleanupAgentSub: null,
      };
      this.clients.add(client);
      this.sendTo(client, {
        type: "hello",
        app: "Let Me Play",
        shortName: "LMP",
        hostName: os.hostname() || "LMP-PC",
        ts: Date.now(),
      });

      ws.on("message", (raw) => {
        void this.handleWsMessage(client, typeof raw === "string" ? raw : raw.toString("utf8"));
      });
      const cleanup = () => {
        client.cleanupAgentSub?.();
        client.cleanupAgentSub = null;
        this.clients.delete(client);
      };
      ws.on("close", cleanup);
      ws.on("error", cleanup);
    });
  }

  private async handleWsMessage(client: ActiveWsClient, rawText: string): Promise<void> {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      return;
    }

    if (msg.type === "ping") {
      this.sendTo(client, { type: "pong", ts: Date.now() });
      return;
    }

    if (msg.type === "unsubscribe_agent") {
      client.cleanupAgentSub?.();
      client.cleanupAgentSub = null;
      client.subscribedAgentId = null;
      return;
    }

    if (msg.type === "subscribe_agent" && typeof msg.agentId === "string" && msg.agentId.trim()) {
      const agentId = msg.agentId.trim();
      client.cleanupAgentSub?.();
      client.cleanupAgentSub = null;
      client.subscribedAgentId = agentId;

      const paseo = this.deps.getPaseo();
      if (!paseo) {
        this.sendTo(client, { type: "error", message: serverText("mb.desktopNotReady") });
        return;
      }

      const handle = paseo.agents.ref(agentId);
      const stopUpdate = handle.subscribe((update) => {
        this.sendTo(client, { type: "agent_update", agentId, update });
      });
      const timelineSub = handle.timeline.subscribe((event) => {
        this.sendTo(client, { type: "timeline_event", agentId, event });
      });

      client.cleanupAgentSub = () => {
        stopUpdate();
        try {
          timelineSub();
        } catch {
          // Ignore unsubscribe error
        }
      };

      this.sendTo(client, { type: "subscribed_agent", agentId });
    }
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method === "OPTIONS") {
      sendJson(res, 204, {});
      return;
    }

    const parsedUrl = new URL(req.url ?? "/", `http://127.0.0.1:${this.port}`);
    const pathname = parsedUrl.pathname;

    // Minimal unauthenticated health probe (leaks ZERO secrets/data)
    if (req.method === "GET" && pathname === "/health") {
      sendJson(res, 200, { ok: true, app: "Let Me Play", shortName: "LMP" });
      return;
    }

    // [COWORKER-PAIR-CODE-HANDOFF] Standard v1 6-digit pair-code endpoints (local dev fallback)
    // Production server implements these exact 3 routes on your cloud domain with Redis TTL + rate limit.
    if (pathname === "/v1/pair-codes" || pathname.startsWith("/v1/pair-codes/")) {
      await this.handlePairCodeHttp(req, res, parsedUrl);
      return;
    }

    if (!this.isAuthorized(req, parsedUrl)) {
      sendJson(res, 401, { ok: false, error: "Invalid or missing pairing token" });
      return;
    }

    try {
      await this.routeAuthenticated(req, res, parsedUrl);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { ok: false, error: msg });
    }
  }

  private async handlePairCodeHttp(
    req: IncomingMessage,
    res: ServerResponse,
    parsedUrl: URL,
  ): Promise<void> {
    const method = req.method ?? "GET";
    const pathname = parsedUrl.pathname;
    const clientIp =
      (typeof req.headers["x-forwarded-for"] === "string"
        ? req.headers["x-forwarded-for"].split(",")[0]?.trim()
        : "") ||
      req.socket.remoteAddress ||
      "unknown";

    if (method === "POST" && pathname === "/v1/pair-codes") {
      if (!this.isAuthorized(req, parsedUrl)) {
        sendJson(res, 401, { ok: false, error: "UNAUTHORIZED", message: serverText("mb.missingAuthToken") });
        return;
      }
      const body = await readJsonBody(req);
      const mini = (body.miniProgram ?? {}) as Record<string, unknown>;
      const payload: PairCodePayload = {
        version: 1,
        hostName:
          typeof body.hostName === "string" && body.hostName.trim() ? body.hostName : "LMP-PC",
        serverId: typeof body.serverId === "string" && body.serverId.trim() ? body.serverId : null,
        nativeOfferUrl:
          typeof body.nativeOfferUrl === "string" && body.nativeOfferUrl.trim()
            ? body.nativeOfferUrl.trim()
            : null,
        nativeDirectEndpoints: Array.isArray(body.nativeDirectEndpoints)
          ? body.nativeDirectEndpoints.filter(
              (x): x is string => typeof x === "string" && x.trim().length > 0,
            )
          : [],
        miniProgram: {
          url: typeof mini.url === "string" ? mini.url.trim() : "",
          token: typeof mini.token === "string" ? mini.token.trim() : "",
        },
      };
      const ttlSeconds = typeof body.ttlSeconds === "number" ? body.ttlSeconds : undefined;
      const created = this.pairCodeManager.localStore.create(payload, ttlSeconds);
      sendJson(res, 201, {
        ok: true,
        code: created.code,
        expiresAt: created.expiresAt,
        ttlSeconds: created.ttlSeconds,
        revokeSecret: created.revokeSecret,
      });
      return;
    }

    const codeMatch = pathname.match(/^\/v1\/pair-codes\/([^/]+)$/);
    if (codeMatch) {
      const rawCode = decodeURIComponent(codeMatch[1] ?? "");
      if (method === "GET") {
        const outcome = this.pairCodeManager.localStore.redeem(rawCode, clientIp);
        sendJson(res, outcome.status, outcome.body);
        return;
      }
      if (method === "DELETE") {
        const revokeSecret =
          typeof req.headers["x-lmp-revoke-secret"] === "string"
            ? req.headers["x-lmp-revoke-secret"].trim()
            : "";
        const authorizedByToken = this.isAuthorized(req, parsedUrl);
        if (!authorizedByToken && !revokeSecret) {
          sendJson(res, 401, { ok: false, error: "UNAUTHORIZED", message: serverText("mb.missingRevokeProof") });
          return;
        }
        const ok = this.pairCodeManager.localStore.revoke(
          rawCode,
          authorizedByToken ? undefined : revokeSecret,
        );
        sendJson(res, 200, { ok });
        return;
      }
    }

    sendJson(res, 404, { ok: false, error: "NOT_FOUND", message: serverText("mb.unknownPairPath") });
  }

  private async routeAuthenticated(
    req: IncomingMessage,
    res: ServerResponse,
    parsedUrl: URL,
  ): Promise<void> {
    const method = req.method ?? "GET";
    const pathname = parsedUrl.pathname;
    const paseo = this.deps.getPaseo();

    if (method === "GET" && pathname === "/api/ping") {
      sendJson(res, 200, {
        ok: true,
        app: "Let Me Play",
        shortName: "LMP",
        hostName: os.hostname() || "LMP-PC",
        port: this.port,
        daemonConnected: Boolean(paseo),
        gatewayRunning: this.deps.gateway.getStatus().running,
        connectedClients: this.clients.size,
        timestamp: Date.now(),
      });
      return;
    }

    if (method === "GET" && pathname === "/api/hub/presets") {
      sendJson(res, 200, { ok: true, presets: MODEL_PRESETS });
      return;
    }

    // Routes CRUD (works even before paseo is attached)
    if (method === "POST" && pathname === "/api/hub/routes") {
      const body = await readJsonBody(req);
      const route = this.deps.store.upsertRoute({
        id: typeof body.id === "string" ? body.id : undefined,
        name: String(body.name ?? serverText("mb.newRoute")).trim() || serverText("mb.newRoute"),
        protocol: body.protocol === "anthropic" ? "anthropic" : "openai",
        sourceCategory: body.sourceCategory === "relay" ? "relay" : "vendor",
        baseUrl: String(body.baseUrl ?? "").trim(),
        model: String(body.model ?? "").trim() || "deepseek-chat",
        models: Array.isArray(body.models) ? body.models.map(String) : undefined,
        apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
        enabled: body.enabled !== false,
        setActive: body.setActive === true,
      });
      sendJson(res, 200, { ok: true, route: toModelRouteView(route) });
      return;
    }

    const routeActionMatch = /^\/api\/hub\/routes\/([^/]+)\/(activate|test)$/.exec(pathname);
    if (method === "POST" && routeActionMatch) {
      const routeId = decodeURIComponent(routeActionMatch[1]!);
      const action = routeActionMatch[2]!;
      if (action === "activate") {
        const route = this.deps.store.activateRoute(routeId);
        sendJson(res, route ? 200 : 404, {
          ok: Boolean(route),
          message: route
          ? serverText("mb.setDefaultRoute", { protocol: route.protocol.toUpperCase() })
          : serverText("mb.routeNotFound"),
        });
        return;
      }
      const route = this.deps.store.getRouteById(routeId);
      if (!route) {
        sendJson(res, 404, { ok: false, message: serverText("mb.routeNotFound") });
        return;
      }
      const result = await this.deps.gateway.testRoute(route);
      sendJson(res, 200, result);
      return;
    }

    const routeDeleteMatch = /^\/api\/hub\/routes\/([^/]+)$/.exec(pathname);
    if (method === "DELETE" && routeDeleteMatch) {
      const routeId = decodeURIComponent(routeDeleteMatch[1]!);
      sendJson(res, 200, { ok: this.deps.store.deleteRoute(routeId) });
      return;
    }

    if (method === "POST" && pathname === "/api/hub/sync") {
      const body = await readJsonBody(req);
      const targets = Array.isArray(body.targets)
        ? (body.targets as Array<"opencode" | "claude" | "codex" | "dsh">)
        : undefined;
      sendJson(res, 200, syncNativeConfigs(this.deps.store, this.deps.gateway, targets));
      return;
    }

    if (method === "POST" && pathname === "/api/hub/prompt") {
      const body = await readJsonBody(req);
      this.deps.store.setGlobalSystemPrompt(String(body.globalSystemPrompt ?? ""));
      sendJson(res, 200, { ok: true });
      return;
    }

    // All endpoints below require live PaseoApi
    if (!paseo) {
      sendJson(res, 503, {
        ok: false,
        error: serverText("mb.daemonNotReady"),
      });
      return;
    }

    if (method === "GET" && pathname === "/api/hub/snapshot") {
      const refresh = parsedUrl.searchParams.get("refresh") === "1";
      const engines = await this.deps.engineManager.listStatuses(paseo, {
        refreshVersions: refresh,
      });
      const state = this.deps.store.getState();
      sendJson(res, 200, {
        ok: true,
        engines,
        routes: this.deps.store.getOrderedRoutes().map(toModelRouteView),
        activeOpenaiRouteId: state.activeOpenaiRouteId,
        activeAnthropicRouteId: state.activeAnthropicRouteId,
        gateway: this.deps.gateway.getStatus(),
        recentLogs: this.deps.gateway.getRecentLogs(),
        mcpServers: state.mcpServers,
        globalSystemPrompt: state.globalSystemPrompt,
        routedEngines: state.routedEngines,
        lastSyncSummary: state.lastSyncSummary,
      });
      return;
    }

    // Full Two-Step CLI × Grouped Model Picker data (Official + Vendor API + Relay)
    if (method === "GET" && pathname === "/api/hub/composer-options") {
      const [engines, snap] = await Promise.all([
        this.deps.engineManager.listStatuses(paseo, { refreshVersions: false }),
        paseo.providers.snapshot().catch(() => null),
      ]);
      const enabledRoutes = this.deps.store
        .getOrderedRoutes()
        .filter((r) => r.enabled && r.apiKey.trim().length > 0);
      const snapMap = new Map<string, Array<{ id: string; label: string }>>();
      if (snap && Array.isArray(snap.entries)) {
        for (const entry of snap.entries) {
          const models = Array.isArray(entry.models)
            ? entry.models.map((m) => ({ id: m.id, label: m.label || m.id }))
            : [];
          snapMap.set(entry.provider, models);
        }
      }

      const cliList = engines
        .filter((e) => e.installed && e.id !== "dsh")
        .map((e) => {
          const officialModels = (snapMap.get(e.id) ?? []).map((m) => ({
            id: m.id,
            label: m.label,
            routeTarget: ROUTE_TARGET_DIRECT,
            sourceGroup: "official" as const,
            sourceTag: serverText("mb.officialSubscription"),
            description: serverText("mb.nativeDirect", { name: e.name }),
          }));
          const thirdPartyModels = e.supportsGatewayEnv
            ? enabledRoutes.flatMap((route) =>
                route.models.map((modelId) => ({
                  id: `__cnhub__:route:${route.id}::${modelId}`,
                  label: modelId,
                  routeTarget: `route:${route.id}::${modelId}`,
                  sourceGroup: route.sourceCategory,
                  sourceTag:
            route.sourceCategory === "relay"
              ? serverText("mb.thirdPartyRelay")
              : serverText("mb.otherVendor"),
                  description: route.name,
                })),
              )
            : [];
          return {
            id: e.id,
            name: e.name,
            tagline: e.tagline,
            supportsGatewayEnv: e.supportsGatewayEnv,
            authStatus: e.authStatus,
            paseoEnabled: e.paseoEnabled,
            officialModels,
            vendorModels: thirdPartyModels.filter((m) => m.sourceGroup === "vendor"),
            relayModels: thirdPartyModels.filter((m) => m.sourceGroup === "relay"),
          };
        });

      sendJson(res, 200, {
        ok: true,
        gatewayRunning: this.deps.gateway.getStatus().running,
        clis: cliList,
      });
      return;
    }

    // Engine actions: install / bind / login / login-input / login-cancel
    const engineActionMatch = /^\/api\/hub\/engines\/([^/]+)\/(install|bind|login)$/.exec(pathname);
    if (method === "POST" && engineActionMatch) {
      const engineId = decodeURIComponent(engineActionMatch[1]!) as EngineId;
      const action = engineActionMatch[2]!;
      const body = await readJsonBody(req);
      const settings = this.deps.getSettings();
      if (action === "install") {
        const result = await this.deps.engineManager.installEngine(paseo, engineId, {
          registry:
            typeof body.registry === "string" && body.registry.trim()
              ? body.registry.trim()
              : settings.npmRegistry,
          proxyUrl: settings.proxyUrl,
        });
        sendJson(res, 200, result);
        return;
      }
      if (action === "bind") {
        const result = await this.deps.engineManager.bindToPaseo(
          paseo,
          engineId,
          body.enabled !== false,
        );
        sendJson(res, 200, result);
        return;
      }
      const result = await this.deps.engineManager.startInAppLogin(paseo, engineId, {
        proxyUrl: settings.proxyUrl,
      });
      sendJson(res, 200, result);
      return;
    }

    if (method === "POST" && pathname === "/api/hub/login-input") {
      const body = await readJsonBody(req);
      sendJson(
        res,
        200,
        this.deps.engineManager.sendLoginInput(
          String(body.sessionId ?? ""),
          String(body.text ?? ""),
        ),
      );
      return;
    }

    if (method === "POST" && pathname === "/api/hub/login-cancel") {
      const body = await readJsonBody(req);
      sendJson(res, 200, {
        ok: this.deps.engineManager.cancelLogin(String(body.sessionId ?? "")),
      });
      return;
    }

    // Workspaces
    if (method === "GET" && pathname === "/api/workspaces") {
      const list = await paseo.workspaces.list();
      const workspaces = list.entries.map((w) => ({
        id: w.id,
        name: w.name,
        title: w.title ?? w.name,
        directory: w.workspaceDirectory,
        branch: w.branch ?? null,
        status: w.status,
      }));
      sendJson(res, 200, { ok: true, workspaces });
      return;
    }

    // Agents list & create
    if (method === "GET" && pathname === "/api/agents") {
      const workspaceIdFilter = parsedUrl.searchParams.get("workspaceId");
      const list = await paseo.agents.list();
      const agents = list.entries
        .map((e) => e.agent)
        .filter((a) => !a.archivedAt && !a.background)
        .filter((a) => !workspaceIdFilter || a.workspaceId === workspaceIdFilter)
        .map((a) => ({
          id: a.id,
          workspaceId: a.workspaceId,
          title: a.title || serverText("mb.newChat"),
          provider: a.provider,
          model: a.model ?? a.runtimeInfo?.model ?? null,
          routeTarget:
            typeof a.metadata?.[COMPOSER_ROUTE_META_KEY] === "string"
              ? (a.metadata[COMPOSER_ROUTE_META_KEY] as string)
              : null,
          status: a.status,
          cwd: a.cwd,
          pendingPermissions: a.pendingPermissions ?? [],
          createdAt: a.createdAt,
          updatedAt: a.updatedAt,
        }))
        .sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")));
      sendJson(res, 200, { ok: true, agents });
      return;
    }

    if (method === "POST" && pathname === "/api/agents") {
      const body = await readJsonBody(req);
      const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
      const provider = typeof body.provider === "string" ? body.provider.trim() : "";
      if (!provider) {
        sendJson(res, 400, { ok: false, error: serverText("mb.chooseEngine") });
        return;
      }

      let cwd = typeof body.cwd === "string" ? body.cwd.trim() : "";
      if (!cwd && workspaceId) {
        const ws = await paseo.workspaces
          .ref(workspaceId)
          .refresh()
          .catch(() => null);
        cwd = ws?.workspaceDirectory ?? "";
      }
      if (!cwd) {
        const wsList = await paseo.workspaces.list();
        cwd = wsList.entries[0]?.workspaceDirectory ?? os.homedir();
      }

      const routeTarget =
        typeof body.routeTarget === "string" && body.routeTarget.trim()
          ? body.routeTarget.trim()
          : null;
      const modelId =
        typeof body.modelId === "string" && body.modelId.trim() ? body.modelId.trim() : null;
      const isGatewayRoute = Boolean(routeTarget && routeTarget.startsWith("route:"));
      const providerSpec =
        !isGatewayRoute && modelId && !modelId.startsWith("__cnhub__:")
          ? `${provider}/${modelId}`
          : provider;

      const metadata = routeTarget ? { [COMPOSER_ROUTE_META_KEY]: routeTarget } : undefined;
      const promptText =
        typeof body.prompt === "string" && body.prompt.trim() ? body.prompt.trim() : undefined;
      const title =
        typeof body.title === "string" && body.title.trim() ? body.title.trim() : undefined;

      const handle = workspaceId
        ? await paseo.workspaces.ref(workspaceId).agents.create({
            config: { provider: providerSpec },
            title,
            prompt: promptText,
            metadata,
          })
        : await paseo.agents.create({
            config: { provider: providerSpec },
            cwd,
            title,
            prompt: promptText,
            metadata,
          });

      const refreshed = await handle.refresh().catch(() => null);
      const a = refreshed?.agent ?? handle.current();
      sendJson(res, 200, {
        ok: true,
        agent: {
          id: handle.id,
          workspaceId: a?.workspaceId ?? (workspaceId || null),
          title: a?.title ?? title ?? serverText("mb.newChat"),
          provider: a?.provider ?? provider,
          model: a?.model ?? a?.runtimeInfo?.model ?? modelId,
          routeTarget,
          status: a?.status ?? "idle",
          cwd: a?.cwd ?? cwd,
          pendingPermissions: a?.pendingPermissions ?? [],
        },
      });
      return;
    }

    // Single agent operations
    const agentMatch =
      /^\/api\/agents\/([^/]+)(?:\/(timeline|prompt|stop|model|recover|permissions)(?:\/([^/]+))?)?$/.exec(
        pathname,
      );
    if (agentMatch) {
      const agentId = decodeURIComponent(agentMatch[1]!);
      const sub = agentMatch[2];
      const subId = agentMatch[3] ? decodeURIComponent(agentMatch[3]) : null;
      const handle = paseo.agents.ref(agentId);
      const fallbackRoute =
        this.deps.store.getOrderedRoutes().find((r) => r.enabled && r.apiKey.trim().length > 0) ??
        null;

      if (!sub && method === "GET") {
        const refreshed = await handle.refresh();
        if (!refreshed) {
          sendJson(res, 404, { ok: false, error: serverText("mb.chatNotFound") });
          return;
        }
        const a = refreshed.agent;
        const routeTarget =
          typeof a.metadata?.[COMPOSER_ROUTE_META_KEY] === "string"
            ? (a.metadata[COMPOSER_ROUTE_META_KEY] as string)
            : null;
        const rawErr =
          typeof a.lastError === "string"
            ? a.lastError
            : a.lastError && typeof a.lastError === "object"
              ? String(
                  (a.lastError as { message?: unknown }).message ?? JSON.stringify(a.lastError),
                )
              : null;
        sendJson(res, 200, {
          ok: true,
          agent: {
            id: a.id,
            workspaceId: a.workspaceId,
            title: a.title || serverText("mb.newChat"),
            provider: a.provider,
            model: a.model ?? a.runtimeInfo?.model ?? null,
            routeTarget,
            status: a.status,
            cwd: a.cwd,
            pendingPermissions: a.pendingPermissions ?? [],
            lastError: a.lastError ?? null,
            errorAdvice: rawErr
              ? classifyFriendlyError(rawErr, {
                  provider: a.provider,
                  routeTarget,
                  fallbackRoute: fallbackRoute
                    ? { id: fallbackRoute.id, name: fallbackRoute.name, model: fallbackRoute.model }
                    : null,
                })
              : null,
          },
        });
        return;
      }

      if (!sub && method === "DELETE") {
        const out = await handle.archive();
        sendJson(res, 200, { ok: true, archivedAt: out.archivedAt });
        return;
      }

      if (sub === "timeline" && method === "GET") {
        const limitRaw = Number(parsedUrl.searchParams.get("limit") ?? 100);
        const limit = Number.isFinite(limitRaw) ? Math.max(10, Math.min(300, limitRaw)) : 100;
        const payload = await handle.timeline.refetch({ direction: "tail", limit });
        const rows = Array.isArray(payload.entries) ? payload.entries : [];
        const a = handle.current();
        const routeTarget =
          typeof a?.metadata?.[COMPOSER_ROUTE_META_KEY] === "string"
            ? (a.metadata[COMPOSER_ROUTE_META_KEY] as string)
            : null;
        const advisorCtx: ErrorAdvisorContext = {
          provider: a?.provider ?? null,
          routeTarget,
          fallbackRoute: fallbackRoute
            ? { id: fallbackRoute.id, name: fallbackRoute.name, model: fallbackRoute.model }
            : null,
        };
        const items = rows.map((row, idx) => normalizeTimelineRow(row, idx, advisorCtx));
        const rawErr =
          typeof a?.lastError === "string"
            ? a.lastError
            : a?.lastError && typeof a.lastError === "object"
              ? String(
                  (a.lastError as { message?: unknown }).message ?? JSON.stringify(a.lastError),
                )
              : null;
        sendJson(res, 200, {
          ok: true,
          items,
          agent: a
            ? {
                id: a.id,
                title: a.title || serverText("mb.newChat"),
                provider: a.provider,
                model: a.model ?? a.runtimeInfo?.model ?? null,
                routeTarget,
                status: a.status,
                pendingPermissions: a.pendingPermissions ?? [],
                lastError: a.lastError ?? null,
                errorAdvice: rawErr ? classifyFriendlyError(rawErr, advisorCtx) : null,
              }
            : null,
        });
        return;
      }

      if (sub === "prompt" && method === "POST") {
        const body = await readJsonBody(req);
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!text) {
          sendJson(res, 400, { ok: false, error: serverText("mb.emptyMessage") });
          return;
        }
        await handle.send(text);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (sub === "stop" && method === "POST") {
        await handle.reload();
        sendJson(res, 200, { ok: true });
        return;
      }

      if (sub === "recover" && method === "POST") {
        const body = await readJsonBody(req);
        const target =
          typeof body.routeTarget === "string" && body.routeTarget.trim()
            ? body.routeTarget.trim()
            : undefined;
        const resendLastPrompt = body.resendLastPrompt !== false;
        if (!this.deps.recoverAgent) {
          sendJson(res, 501, { ok: false, message: serverText("mb.recoveryDisabled") });
          return;
        }
        const out = await this.deps.recoverAgent(paseo, agentId, target, resendLastPrompt);
        sendJson(res, 200, out);
        return;
      }

      if (sub === "model" && method === "POST") {
        const body = await readJsonBody(req);
        const refreshed = await handle.refresh().catch(() => null);
        const prevAgent = refreshed?.agent ?? handle.current();
        const provider = prevAgent?.provider ?? "";
        const prevRouteTarget =
          typeof prevAgent?.metadata?.[COMPOSER_ROUTE_META_KEY] === "string"
            ? (prevAgent.metadata[COMPOSER_ROUTE_META_KEY] as string)
            : null;
        const routeTarget =
          typeof body.routeTarget === "string" && body.routeTarget.trim()
            ? body.routeTarget.trim()
            : ROUTE_TARGET_DIRECT;
        await handle.setMetadata({ [COMPOSER_ROUTE_META_KEY]: routeTarget });
        const syncRes = await this.deps.syncAgentRoute(paseo, agentId, provider, routeTarget);
        if (syncRes.action === "codex_boundary") {
          await handle
            .setMetadata({ [COMPOSER_ROUTE_META_KEY]: prevRouteTarget })
            .catch(() => undefined);
        } else if (
          routeTarget === ROUTE_TARGET_DIRECT &&
          typeof body.modelId === "string" &&
          body.modelId.trim()
        ) {
          await handle.setOptions({ model: body.modelId.trim() }).catch(() => undefined);
        }
        sendJson(res, 200, syncRes);
        return;
      }

      if (sub === "permissions" && subId && method === "POST") {
        const body = await readJsonBody(req);
        const behavior = body.behavior === "deny" ? "deny" : "allow";
        const selectedActionId =
          typeof body.selectedActionId === "string" ? body.selectedActionId : undefined;
        await handle.respondToPermission({
          requestId: subId,
          response:
            behavior === "allow"
              ? { behavior: "allow", ...(selectedActionId ? { selectedActionId } : {}) }
              : {
                  behavior: "deny",
                  ...(selectedActionId ? { selectedActionId } : {}),
                  ...(typeof body.message === "string" ? { message: body.message } : {}),
                },
        });
        sendJson(res, 200, { ok: true });
        return;
      }
    }

    // Catalog fallback
    if (method === "GET" && pathname === "/api/hub/catalog") {
      sendJson(res, 200, { ok: true, engines: ENGINE_CATALOG });
      return;
    }

    sendJson(res, 404, {
      ok: false,
      error: `Unknown mobile bridge endpoint: ${method} ${pathname}`,
    });
  }
}
