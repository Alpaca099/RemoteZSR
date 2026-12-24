import { serverText } from "./i18n.js";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  EngineId,
  GlobalMcpServer,
  ModelMappingRule,
  ModelRouteView,
  RouteProtocol,
  RouteSourceCategory,
  TierModelMapping,
} from "../shared/contracts.js";

export interface StoredModelRoute {
  id: string;
  name: string;
  protocol: RouteProtocol;
  sourceCategory: RouteSourceCategory;
  baseUrl: string;
  model: string;
  models: string[];
  tierMapping: TierModelMapping;
  modelMappings: ModelMappingRule[];
  customHeaders: Record<string, string>;
  timeoutMs: number;
  forceModelRewrite: boolean;
  apiKey: string;
  enabled: boolean;
  priority: number;
  consecutiveFailures: number;
  circuitOpenUntil: number | null;
  lastLatencyMs: number | null;
  lastCheckStatus: "idle" | "ok" | "error";
  lastCheckMessage: string | null;
}

export interface HubState {
  version: 1;
  gatewayToken: string;
  mobileBridgeToken: string;
  routes: StoredModelRoute[];
  activeOpenaiRouteId: string | null;
  activeAnthropicRouteId: string | null;
  mcpServers: GlobalMcpServer[];
  globalSystemPrompt: string;
  routedEngines: EngineId[];
  lastSyncSummary: string | null;
}

export function resolvePaseoHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.PASEO_HOME?.trim() || "~/.paseo";
  if (raw === "~") return os.homedir();
  if (raw.startsWith("~/") || raw.startsWith("~\\")) {
    return path.join(os.homedir(), raw.slice(2));
  }
  return path.resolve(raw);
}

export function resolveHubDataDir(): string {
  return path.join(resolvePaseoHomeDir(), "cn-engine-hub");
}

export function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "****";
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}

function normalizeModels(defaultModel: string, models?: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (m: string) => {
    const trimmed = m.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  };
  add(defaultModel);
  if (Array.isArray(models)) {
    for (const m of models) {
      if (typeof m === "string") add(m);
    }
  }
  return out;
}

function inferSourceCategory(name: string, baseUrl: string): RouteSourceCategory {
  const hay = `${name} ${baseUrl}`.toLowerCase();
  if (
    hay.includes("openrouter") ||
    hay.includes("siliconflow") ||
    hay.includes("中转") ||
    hay.includes("relay") ||
    hay.includes("proxy") ||
    hay.includes("oneapi") ||
    hay.includes("newapi") ||
    hay.includes("聚合") ||
    hay.includes("自定义")
  ) {
    return "relay";
  }
  return "vendor";
}

function hydrateRoute(raw: Partial<StoredModelRoute>, index: number): StoredModelRoute {
  const model = typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : "default";
  const name =
    typeof raw.name === "string" && raw.name.trim()
      ? raw.name.trim()
      : serverText("st.unnamedRoute");
  const baseUrl = typeof raw.baseUrl === "string" ? raw.baseUrl.trim().replace(/\/+$/, "") : "";
  const tier = raw.tierMapping;
  return {
    id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : `route_${index + 1}`,
    name,
    protocol: raw.protocol === "anthropic" ? "anthropic" : "openai",
    sourceCategory:
      raw.sourceCategory === "relay" || raw.sourceCategory === "vendor"
        ? raw.sourceCategory
        : inferSourceCategory(name, baseUrl),
    baseUrl,
    model,
    models: normalizeModels(model, raw.models),
    tierMapping: {
      opus: typeof tier?.opus === "string" ? tier.opus.trim() : "",
      sonnet: typeof tier?.sonnet === "string" ? tier.sonnet.trim() : "",
      haiku: typeof tier?.haiku === "string" ? tier.haiku.trim() : "",
    },
    modelMappings: Array.isArray(raw.modelMappings)
      ? raw.modelMappings
          .filter(
            (r): r is ModelMappingRule =>
              typeof r?.sourcePattern === "string" &&
              r.sourcePattern.trim().length > 0 &&
              typeof r?.targetModel === "string" &&
              r.targetModel.trim().length > 0,
          )
          .map((r) => ({
            sourcePattern: r.sourcePattern.trim(),
            targetModel: r.targetModel.trim(),
          }))
      : [],
    customHeaders:
      raw.customHeaders &&
      typeof raw.customHeaders === "object" &&
      !Array.isArray(raw.customHeaders)
        ? Object.fromEntries(
            Object.entries(raw.customHeaders).filter(
              ([k, v]) => k.trim().length > 0 && typeof v === "string",
            ),
          )
        : {},
    timeoutMs:
      typeof raw.timeoutMs === "number" && raw.timeoutMs >= 5000 && raw.timeoutMs <= 600000
        ? Math.floor(raw.timeoutMs)
        : 120_000,
    forceModelRewrite: raw.forceModelRewrite !== false,
    apiKey: typeof raw.apiKey === "string" ? raw.apiKey : "",
    enabled: raw.enabled !== false,
    priority: typeof raw.priority === "number" ? raw.priority : index + 1,
    consecutiveFailures: typeof raw.consecutiveFailures === "number" ? raw.consecutiveFailures : 0,
    circuitOpenUntil: typeof raw.circuitOpenUntil === "number" ? raw.circuitOpenUntil : null,
    lastLatencyMs: typeof raw.lastLatencyMs === "number" ? raw.lastLatencyMs : null,
    lastCheckStatus:
      raw.lastCheckStatus === "ok" || raw.lastCheckStatus === "error"
        ? raw.lastCheckStatus
        : "idle",
    lastCheckMessage: typeof raw.lastCheckMessage === "string" ? raw.lastCheckMessage : null,
  };
}

export function toModelRouteView(route: StoredModelRoute): ModelRouteView {
  const now = Date.now();
  const activeCircuitUntil =
    route.circuitOpenUntil !== null && route.circuitOpenUntil > now ? route.circuitOpenUntil : null;
  return {
    id: route.id,
    name: route.name,
    protocol: route.protocol,
    sourceCategory: route.sourceCategory,
    baseUrl: route.baseUrl,
    model: route.model,
    models: route.models,
    tierMapping: route.tierMapping,
    modelMappings: route.modelMappings,
    customHeaders: route.customHeaders,
    timeoutMs: route.timeoutMs,
    forceModelRewrite: route.forceModelRewrite,
    apiKeyMasked: maskSecret(route.apiKey),
    hasApiKey: route.apiKey.trim().length > 0,
    enabled: route.enabled,
    priority: route.priority,
    circuitOpenUntil: activeCircuitUntil,
    consecutiveFailures: route.consecutiveFailures,
    lastLatencyMs: route.lastLatencyMs,
    lastCheckStatus: route.lastCheckStatus,
    lastCheckMessage: route.lastCheckMessage,
  };
}

function defaultState(): HubState {
  return {
    version: 1,
    gatewayToken: `cnhub-${randomBytes(18).toString("hex")}`,
    mobileBridgeToken: `lmp_${randomBytes(18).toString("hex")}`,
    routes: [],
    activeOpenaiRouteId: null,
    activeAnthropicRouteId: null,
    mcpServers: [],
    globalSystemPrompt: "",
    // Safe default: empty so adding third-party APIs NEVER silently overwrites official CLI logins!
    // Users either pick a route per-conversation in Composer, or explicitly opt specific CLIs in.
    routedEngines: [],
    lastSyncSummary: null,
  };
}

export class HubStore {
  private readonly statePath: string;
  private state: HubState;

  constructor(dataDir: string = resolveHubDataDir()) {
    mkdirSync(dataDir, { recursive: true });
    this.statePath = path.join(dataDir, "state.json");
    this.state = this.load();
  }

  private load(): HubState {
    if (!existsSync(this.statePath)) {
      const initial = defaultState();
      this.persist(initial);
      return initial;
    }
    try {
      const raw = JSON.parse(readFileSync(this.statePath, "utf8")) as Partial<HubState>;
      const base = defaultState();
      const hadMobileToken =
        typeof raw.mobileBridgeToken === "string" && raw.mobileBridgeToken.length >= 12;
      const loaded: HubState = {
        version: 1,
        gatewayToken:
          typeof raw.gatewayToken === "string" && raw.gatewayToken.length >= 12
            ? raw.gatewayToken
            : base.gatewayToken,
        mobileBridgeToken: hadMobileToken ? raw.mobileBridgeToken! : base.mobileBridgeToken,
        routes: Array.isArray(raw.routes) ? raw.routes.map((r, i) => hydrateRoute(r, i)) : [],
        activeOpenaiRouteId:
          typeof raw.activeOpenaiRouteId === "string" ? raw.activeOpenaiRouteId : null,
        activeAnthropicRouteId:
          typeof raw.activeAnthropicRouteId === "string" ? raw.activeAnthropicRouteId : null,
        mcpServers: Array.isArray(raw.mcpServers) ? raw.mcpServers : [],
        globalSystemPrompt:
          typeof raw.globalSystemPrompt === "string" ? raw.globalSystemPrompt : "",
        routedEngines: Array.isArray(raw.routedEngines) ? raw.routedEngines : base.routedEngines,
        lastSyncSummary: typeof raw.lastSyncSummary === "string" ? raw.lastSyncSummary : null,
      };
      this.reconcileActiveRoutes(loaded);
      if (!hadMobileToken) {
        this.persist(loaded);
      }
      return loaded;
    } catch {
      const fallback = defaultState();
      this.persist(fallback);
      return fallback;
    }
  }

  private persist(next: HubState): void {
    const tmpPath = `${this.statePath}.${process.pid}.${Date.now()}.tmp`;
    const serialized = `${JSON.stringify(next, null, 2)}\n`;
    writeFileSync(tmpPath, serialized, { encoding: "utf8", mode: 0o600 });
    renameSync(tmpPath, this.statePath);
  }

  private save(): void {
    this.reconcileActiveRoutes(this.state);
    this.persist(this.state);
  }

  private reconcileActiveRoutes(state: HubState): void {
    const hasOpenai = state.routes.some(
      (r) => r.id === state.activeOpenaiRouteId && r.protocol === "openai" && r.enabled,
    );
    if (!hasOpenai) {
      const first = this.orderedRoutesByProtocol(state.routes, "openai").find((r) => r.enabled);
      state.activeOpenaiRouteId = first?.id ?? null;
    }
    const hasAnthropic = state.routes.some(
      (r) => r.id === state.activeAnthropicRouteId && r.protocol === "anthropic" && r.enabled,
    );
    if (!hasAnthropic) {
      const first = this.orderedRoutesByProtocol(state.routes, "anthropic").find((r) => r.enabled);
      state.activeAnthropicRouteId = first?.id ?? null;
    }
  }

  private orderedRoutesByProtocol(
    routes: readonly StoredModelRoute[],
    protocol: RouteProtocol,
  ): StoredModelRoute[] {
    return routes.filter((r) => r.protocol === protocol).sort((a, b) => a.priority - b.priority);
  }

  getState(): Readonly<HubState> {
    return this.state;
  }

  getMobileBridgeToken(): string {
    return this.state.mobileBridgeToken;
  }

  rotateMobileBridgeToken(): string {
    this.state.mobileBridgeToken = `lmp_${randomBytes(18).toString("hex")}`;
    this.persist(this.state);
    return this.state.mobileBridgeToken;
  }

  getOrderedRoutes(): StoredModelRoute[] {
    return [...this.state.routes].sort((a, b) => a.priority - b.priority);
  }

  /**
   * Builds the candidate failover chain for a request:
   * - If `pinnedRouteId` is given: puts that route first (even if its upstream protocol differs -> gateway translates!),
   *   followed by other enabled healthy routes.
   * - Otherwise (`auto`): puts active same-protocol route first, then other same-protocol routes,
   *   then cross-protocol routes as last-resort fallback via protocol translation!
   * - Routes with an open circuit breaker are skipped unless ALL routes are tripped.
   */
  getFailoverChain(protocol: RouteProtocol, pinnedRouteId?: string | null): StoredModelRoute[] {
    const allEnabled = this.getOrderedRoutes().filter(
      (r) => r.enabled && r.apiKey.trim().length > 0,
    );
    if (allEnabled.length === 0) return [];

    let ordered: StoredModelRoute[];
    if (pinnedRouteId) {
      const pinned = allEnabled.find((r) => r.id === pinnedRouteId);
      if (pinned) {
        const restSame = allEnabled.filter((r) => r.id !== pinned.id && r.protocol === protocol);
        const restOther = allEnabled.filter((r) => r.id !== pinned.id && r.protocol !== protocol);
        ordered = [pinned, ...restSame, ...restOther];
      } else {
        ordered = allEnabled;
      }
    } else {
      const sameProto = allEnabled.filter((r) => r.protocol === protocol);
      const otherProto = allEnabled.filter((r) => r.protocol !== protocol);
      const activeId =
        protocol === "openai" ? this.state.activeOpenaiRouteId : this.state.activeAnthropicRouteId;
      const primary = activeId ? sameProto.find((r) => r.id === activeId) : undefined;
      ordered = primary
        ? [primary, ...sameProto.filter((r) => r.id !== primary.id), ...otherProto]
        : [...sameProto, ...otherProto];
    }

    const now = Date.now();
    const healthy = ordered.filter((r) => r.circuitOpenUntil === null || r.circuitOpenUntil <= now);
    // If the user explicitly pinned a route, always attempt it even if recently tripped unless healthy backups exist.
    return healthy.length > 0 ? healthy : ordered;
  }

  getRouteById(id: string): StoredModelRoute | undefined {
    return this.state.routes.find((r) => r.id === id);
  }

  upsertRoute(input: {
    id?: string;
    name: string;
    protocol: RouteProtocol;
    sourceCategory?: RouteSourceCategory;
    baseUrl: string;
    model: string;
    models?: string[];
    tierMapping?: TierModelMapping;
    modelMappings?: ModelMappingRule[];
    customHeaders?: Record<string, string>;
    timeoutMs?: number;
    forceModelRewrite?: boolean;
    apiKey?: string;
    enabled: boolean;
    setActive?: boolean;
  }): StoredModelRoute {
    const normalizedUrl = input.baseUrl.trim().replace(/\/+$/, "");
    const cleanModel = input.model.trim();
    const existing = input.id ? this.state.routes.find((r) => r.id === input.id) : undefined;
    let route: StoredModelRoute;
    if (existing) {
      existing.name = input.name.trim();
      existing.protocol = input.protocol;
      if (input.sourceCategory) {
        existing.sourceCategory = input.sourceCategory;
      }
      existing.baseUrl = normalizedUrl;
      existing.model = cleanModel;
      existing.models = normalizeModels(cleanModel, input.models ?? existing.models);
      if (input.tierMapping) {
        existing.tierMapping = {
          opus: input.tierMapping.opus.trim(),
          sonnet: input.tierMapping.sonnet.trim(),
          haiku: input.tierMapping.haiku.trim(),
        };
      }
      if (input.modelMappings) {
        existing.modelMappings = input.modelMappings
          .filter((r) => r.sourcePattern.trim() && r.targetModel.trim())
          .map((r) => ({
            sourcePattern: r.sourcePattern.trim(),
            targetModel: r.targetModel.trim(),
          }));
      }
      if (input.customHeaders) {
        existing.customHeaders = Object.fromEntries(
          Object.entries(input.customHeaders)
            .map(([k, v]) => [k.trim(), v.trim()] as const)
            .filter(([k]) => k.length > 0),
        );
      }
      if (typeof input.timeoutMs === "number") {
        existing.timeoutMs = input.timeoutMs;
      }
      if (typeof input.forceModelRewrite === "boolean") {
        existing.forceModelRewrite = input.forceModelRewrite;
      }
      if (input.apiKey !== undefined && input.apiKey.trim().length > 0) {
        existing.apiKey = input.apiKey.trim();
      }
      existing.enabled = input.enabled;
      route = existing;
    } else {
      const maxPriority = this.state.routes.reduce((m, r) => Math.max(m, r.priority), 0);
      route = {
        id: input.id?.trim() || `route_${randomUUID().slice(0, 8)}`,
        name: input.name.trim(),
        protocol: input.protocol,
        sourceCategory:
          input.sourceCategory ?? inferSourceCategory(input.name.trim(), normalizedUrl),
        baseUrl: normalizedUrl,
        model: cleanModel,
        models: normalizeModels(cleanModel, input.models),
        tierMapping: input.tierMapping
          ? {
              opus: input.tierMapping.opus.trim(),
              sonnet: input.tierMapping.sonnet.trim(),
              haiku: input.tierMapping.haiku.trim(),
            }
          : { opus: "", sonnet: "", haiku: "" },
        modelMappings: (input.modelMappings ?? [])
          .filter((r) => r.sourcePattern.trim() && r.targetModel.trim())
          .map((r) => ({
            sourcePattern: r.sourcePattern.trim(),
            targetModel: r.targetModel.trim(),
          })),
        customHeaders: input.customHeaders ?? {},
        timeoutMs: input.timeoutMs ?? 120_000,
        forceModelRewrite: input.forceModelRewrite ?? true,
        apiKey: (input.apiKey ?? "").trim(),
        enabled: input.enabled,
        priority: maxPriority + 1,
        consecutiveFailures: 0,
        circuitOpenUntil: null,
        lastLatencyMs: null,
        lastCheckStatus: "idle",
        lastCheckMessage: null,
      };
      this.state.routes.push(route);
    }

    if (input.setActive && route.enabled) {
      if (route.protocol === "openai") {
        this.state.activeOpenaiRouteId = route.id;
      } else {
        this.state.activeAnthropicRouteId = route.id;
      }
    }

    this.save();
    return route;
  }

  deleteRoute(id: string): boolean {
    const before = this.state.routes.length;
    this.state.routes = this.state.routes.filter((r) => r.id !== id);
    if (this.state.routes.length === before) return false;
    this.save();
    return true;
  }

  activateRoute(id: string): StoredModelRoute | null {
    const route = this.state.routes.find((r) => r.id === id);
    if (!route) return null;
    route.enabled = true;
    route.consecutiveFailures = 0;
    route.circuitOpenUntil = null;
    if (route.protocol === "openai") {
      this.state.activeOpenaiRouteId = route.id;
    } else {
      this.state.activeAnthropicRouteId = route.id;
    }
    this.save();
    return route;
  }

  reorderRoute(id: string, direction: "up" | "down"): boolean {
    const ordered = this.getOrderedRoutes();
    const idx = ordered.findIndex((r) => r.id === id);
    const swapIdx = direction === "up" ? idx - 1 : idx + 1;
    if (idx < 0 || swapIdx < 0 || swapIdx >= ordered.length) return false;
    const target = ordered[idx]!;
    const other = ordered[swapIdx]!;
    const tmp = target.priority;
    target.priority = other.priority;
    other.priority = tmp;
    if (target.priority === other.priority) {
      target.priority = direction === "up" ? other.priority - 1 : other.priority + 1;
    }
    this.save();
    return true;
  }

  recordRouteSuccess(id: string, latencyMs: number, message: string): void {
    const route = this.state.routes.find((r) => r.id === id);
    if (!route) return;
    route.consecutiveFailures = 0;
    route.circuitOpenUntil = null;
    route.lastLatencyMs = latencyMs;
    route.lastCheckStatus = "ok";
    route.lastCheckMessage = message;
    this.save();
  }

  recordRouteFailure(
    id: string,
    latencyMs: number,
    message: string,
    circuitThreshold = 3,
    cooldownSec = 60,
  ): void {
    const route = this.state.routes.find((r) => r.id === id);
    if (!route) return;
    route.consecutiveFailures += 1;
    route.lastLatencyMs = latencyMs;
    route.lastCheckStatus = "error";
    route.lastCheckMessage = message;
    if (route.consecutiveFailures >= circuitThreshold) {
      route.circuitOpenUntil = Date.now() + cooldownSec * 1000;
    }
    this.save();
  }

  resetCircuit(id: string): boolean {
    const route = this.state.routes.find((r) => r.id === id);
    if (!route) return false;
    route.consecutiveFailures = 0;
    route.circuitOpenUntil = null;
    this.save();
    return true;
  }

  setRoutedEngines(engines: EngineId[]): void {
    this.state.routedEngines = [...new Set(engines)];
    this.save();
  }

  upsertMcpServer(server: GlobalMcpServer): void {
    const idx = this.state.mcpServers.findIndex((m) => m.id === server.id);
    if (idx >= 0) {
      this.state.mcpServers[idx] = server;
    } else {
      this.state.mcpServers.push(server);
    }
    this.save();
  }

  deleteMcpServer(id: string): boolean {
    const before = this.state.mcpServers.length;
    this.state.mcpServers = this.state.mcpServers.filter((m) => m.id !== id);
    if (this.state.mcpServers.length === before) return false;
    this.save();
    return true;
  }

  setGlobalSystemPrompt(prompt: string): void {
    this.state.globalSystemPrompt = prompt;
    this.save();
  }

  setLastSyncSummary(summary: string): void {
    this.state.lastSyncSummary = summary;
    this.save();
  }
}
