import { serverText } from "./i18n.js";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import {
  COMPOSER_ROUTE_META_KEY,
  ENGINE_CATALOG,
  ROUTE_TARGET_AUTO,
  ROUTE_TARGET_DIRECT,
  type EngineId,
  type GlobalMcpServer,
} from "../shared/contracts.js";
import type { LocalModelGateway, SessionRouteTarget } from "./gateway.js";
import { resolveHubDataDir, resolvePaseoHomeDir, type HubStore } from "./store.js";

export interface RuntimeHubSettings {
  npmRegistry: string;
  gatewayEnabled: boolean;
  gatewayPort: number;
  autoInjectGatewayEnv: boolean;
  autoInjectGlobalMcp: boolean;
  autoInjectSystemPrompt: boolean;
  autoPreinstallDefaults?: boolean;
  autoUpdateManagedEngines?: boolean;
  autoUpdateIntervalHours?: number;
  proxyUrl: string;
  noProxy: string;
  circuitBreakerThreshold: number;
  circuitBreakerCooldownSec: number;
  mobileBridgeEnabled?: boolean;
  mobileBridgePort?: number;
  mobileRelayMode?: "lan_direct" | "public_reverse_proxy" | "outbound_wss_tunnel";
  mobilePublicUrl?: string;
  mobileRelayServerUrl?: string;
  // [COWORKER-PAIR-CODE-HANDOFF] Cloud 6-digit pair-code backend base URL (e.g. https://api.your-domain.cn)
  pairCodeServiceUrl?: string;
}

export interface SyncTargetResult {
  target: string;
  path: string;
  ok: boolean;
  message: string;
}

export function parseRouteTarget(raw: unknown): SessionRouteTarget | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const trimmed = raw.trim();
  if (trimmed === ROUTE_TARGET_DIRECT) return { kind: "direct" };
  if (trimmed === ROUTE_TARGET_AUTO) return { kind: "auto" };
  if (trimmed.startsWith("route:")) {
    const payload = trimmed.slice("route:".length);
    const sep = payload.indexOf("::");
    if (sep > 0) {
      return {
        kind: "pinned",
        routeId: payload.slice(0, sep),
        modelId: payload.slice(sep + 2) || null,
      };
    }
    if (payload.length > 0) {
      return { kind: "pinned", routeId: payload, modelId: null };
    }
  }
  return null;
}

const INHERITED_CODEX_DIRS = [
  "skills",
  "plugins",
  "rules",
  "prompts",
  "agents",
  "sessions",
  "mcp",
  "vendor_imports",
] as const;
const INHERITED_CODEX_FILES = ["AGENTS.md", "AGENTS.override.md", "instructions.md"] as const;

const INHERITED_CODEX_TOML_ROOTS = new Set([
  "marketplaces",
  "plugins",
  "mcp_servers",
  "features",
  "skills",
  "apps",
  "projects",
  "memories",
]);

function parseTomlHeaderRoot(trimmedLine: string): string | null {
  const match = /^\[\[?\s*([A-Za-z0-9_-]+)\s*(?:\.[^\]\r\n]+)?\]\]?\s*(?:#.*)?$/.exec(trimmedLine);
  return match ? match[1]!.toLowerCase() : null;
}

/**
 * Extracts safe capability sections (`[plugins.*]`, `[marketplaces.*]`, `[mcp_servers.*]`,
 * `[features]`, `[[skills.config]]`, `[apps.*]`, `[projects.*]`, `[memories]`) from a user's
 * `~/.codex/config.toml` so isolated third-party gateway sessions retain every installed Codex
 * plugin and MCP server without ever leaking official `model_provider` / `profiles` / auth config.
 */
export function extractInheritableCodexConfigSections(rawToml: string): string {
  const lines = rawToml.split(/\r?\n/);
  const keptBlocks: string[] = [];
  let currentBlock: string[] = [];
  let keeping = false;

  const flush = () => {
    if (!keeping || currentBlock.length === 0) return;
    const trimmed = currentBlock.join("\n").trim();
    if (trimmed) keptBlocks.push(trimmed);
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) {
      const root = parseTomlHeaderRoot(trimmed);
      if (root !== null) {
        flush();
        keeping = INHERITED_CODEX_TOML_ROOTS.has(root);
        currentBlock = keeping ? [line] : [];
        continue;
      }
    }
    if (keeping) {
      currentBlock.push(line);
    }
  }
  flush();
  return keptBlocks.join("\n\n");
}

function pathExistsRaw(targetPath: string): boolean {
  try {
    lstatSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Mirrors user-level Codex skills, plugins, rules, prompts, and AGENTS.md into an
 * isolated gateway `CODEX_HOME`, while strictly isolating `auth.json`, `config.toml`,
 * and session/sqlite state so official ChatGPT logins are never affected.
 */
function inheritUserCodexAssets(isolatedDir: string, userCodexHome: string): void {
  if (!existsSync(userCodexHome)) return;
  const resolvedIsolated = path.resolve(isolatedDir);
  const resolvedUser = path.resolve(userCodexHome);
  if (resolvedIsolated === resolvedUser) return;

  const dirLinkType = process.platform === "win32" ? "junction" : "dir";
  for (const dirName of INHERITED_CODEX_DIRS) {
    const src = path.join(resolvedUser, dirName);
    const dst = path.join(resolvedIsolated, dirName);
    try {
      if (!existsSync(src) || !statSync(src).isDirectory()) continue;
      if (pathExistsRaw(dst)) {
        const dstStat = lstatSync(dst);
        if (!dstStat.isSymbolicLink() && dstStat.isDirectory() && readdirSync(dst).length === 0) {
          rmdirSync(dst);
        } else {
          continue;
        }
      }
      symlinkSync(src, dst, dirLinkType);
    } catch {
      // Best-effort: never block session startup if a symlink/junction cannot be created
    }
  }

  for (const fileName of INHERITED_CODEX_FILES) {
    const src = path.join(resolvedUser, fileName);
    const dst = path.join(resolvedIsolated, fileName);
    try {
      if (existsSync(src) && statSync(src).isFile()) {
        copyFileSync(src, dst);
      } else if (pathExistsRaw(dst)) {
        unlinkSync(dst);
      }
    } catch {
      // Best-effort
    }
  }
}

const CODEX_SESSION_SUBDIRS = ["sessions", "archived_sessions"] as const;
const DEFAULT_ROLLOUT_SYNC_MAX_FILES = 60;
const DEFAULT_ROLLOUT_SYNC_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

interface RolloutFileEntry {
  relPath: string;
  absPath: string;
  mtimeMs: number;
  size: number;
}

function isCodexRolloutFilename(name: string): boolean {
  return name.endsWith(".jsonl") || name.endsWith(".jsonl.zst");
}

function collectRolloutFiles(
  baseDir: string,
  relPrefix: string,
  depth: number,
  out: RolloutFileEntry[],
): void {
  if (depth > 5 || !existsSync(baseDir)) return;
  let entries: string[];
  try {
    entries = readdirSync(baseDir);
  } catch {
    return;
  }
  for (const name of entries) {
    const absPath = path.join(baseDir, name);
    const relPath = relPrefix ? path.join(relPrefix, name) : name;
    try {
      const info = statSync(absPath);
      if (info.isDirectory()) {
        collectRolloutFiles(absPath, relPath, depth + 1, out);
      } else if (info.isFile() && isCodexRolloutFilename(name)) {
        out.push({ relPath, absPath, mtimeMs: info.mtimeMs, size: info.size });
      }
    } catch {
      // Best-effort traversal; skip transient or unreadable entries.
    }
  }
}

/**
 * Copies recent Codex session rollout files (`.jsonl` / `.jsonl.zst`) between two `CODEX_HOME`
 * directories while strictly isolating `auth.json`, `config.toml`, and SQLite index files.
 * This lets a Codex conversation resume natively when switching between Official and Third-Party routes.
 */
export function syncCodexSessionRollouts(
  fromCodexHome: string,
  toCodexHome: string,
  options?: { maxFiles?: number; maxAgeMs?: number },
): number {
  const resolvedFrom = path.resolve(fromCodexHome);
  const resolvedTo = path.resolve(toCodexHome);
  if (resolvedFrom === resolvedTo || !existsSync(resolvedFrom)) return 0;

  const maxFiles = options?.maxFiles ?? DEFAULT_ROLLOUT_SYNC_MAX_FILES;
  const cutoffMs = Date.now() - (options?.maxAgeMs ?? DEFAULT_ROLLOUT_SYNC_MAX_AGE_MS);
  const candidates: RolloutFileEntry[] = [];

  for (const subDir of CODEX_SESSION_SUBDIRS) {
    collectRolloutFiles(path.join(resolvedFrom, subDir), subDir, 0, candidates);
  }

  const recent = candidates
    .filter((entry) => entry.mtimeMs >= cutoffMs)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, maxFiles);

  let copied = 0;
  for (const entry of recent) {
    const destPath = path.join(resolvedTo, entry.relPath);
    try {
      if (existsSync(destPath)) {
        const destStat = statSync(destPath);
        if (destStat.mtimeMs >= entry.mtimeMs && destStat.size >= entry.size) continue;
      }
      mkdirSync(path.dirname(destPath), { recursive: true });
      copyFileSync(entry.absPath, destPath);
      try {
        const mtime = new Date(entry.mtimeMs);
        utimesSync(destPath, mtime, mtime);
      } catch {
        // Best-effort mtime preservation
      }
      copied += 1;
    } catch {
      // Best-effort copy; never block session launch.
    }
  }
  return copied;
}

export function resolveIsolatedCodexHomeDir(
  agentId: string,
  hubDataDir: string = resolveHubDataDir(),
): string {
  const safeId = agentId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "session";
  return path.join(hubDataDir, "codex-sessions", safeId);
}

/**
 * Creates an isolated per-agent `CODEX_HOME` directory with a `config.toml`
 * pointing Codex CLI (`wire_api = "responses"`) at our dynamic local session URL
 * `/s/<agentId>/openai/v1`, without ever touching the user's `~/.codex` official login.
 * Inherits user-level `skills/`, `plugins/`, `rules/`, `prompts/`, `agents/`, and `AGENTS.md`,
 * and copies recent rollout `.jsonl` files so existing Codex threads can resume natively.
 */
export function ensureIsolatedCodexHome(
  agentId: string,
  baseUrl: string,
  model: string,
  hubDataDir: string = resolveHubDataDir(),
  userCodexHome: string = path.join(os.homedir(), ".codex"),
): string {
  const dir = resolveIsolatedCodexHomeDir(agentId, hubDataDir);
  mkdirSync(dir, { recursive: true });
  inheritUserCodexAssets(dir, userCodexHome);
  syncCodexSessionRollouts(userCodexHome, dir);
  const safeModel = model.replace(/"/g, '\\"');
  const safeUrl = baseUrl.replace(/"/g, '\\"');
  const baseToml = [
    "# Managed by Let Me Play cn-engine-hub (isolated per-session Codex config; never modifies ~/.codex)",
    `model = "${safeModel}"`,
    'approval_policy = "on-request"',
    'sandbox_mode = "workspace-write"',
    'model_provider = "cn_hub"',
    "",
    "[model_providers.cn_hub]",
    'name = "CN Engine Hub"',
    `base_url = "${safeUrl}"`,
    'env_key = "OPENAI_API_KEY"',
    'wire_api = "responses"',
    "requires_openai_auth = false",
    "",
  ].join("\n");

  let inheritedSections = "";
  const userConfigPath = path.join(userCodexHome, "config.toml");
  if (existsSync(userConfigPath)) {
    try {
      inheritedSections = extractInheritableCodexConfigSections(
        readFileSync(userConfigPath, "utf8"),
      );
    } catch {
      // Best-effort: never block isolated session launch if user config cannot be read
    }
  }

  const finalToml = inheritedSections
    ? `${baseToml}# Inherited user plugins, marketplaces, MCP servers, features, and skills from ~/.codex/config.toml\n${inheritedSections}\n`
    : baseToml;
  writeFileSync(path.join(dir, "config.toml"), finalToml, "utf8");
  return dir;
}

function backupOnce(filePath: string): void {
  const backupPath = `${filePath}.cnhub.bak`;
  if (existsSync(filePath) && !existsSync(backupPath)) {
    copyFileSync(filePath, backupPath);
  }
}

function readJsonObject(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function writeJsonObject(filePath: string, data: Record<string, unknown>): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  backupOnce(filePath);
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function buildPaseoMcpMap(
  servers: readonly GlobalMcpServer[],
): PluginSessionOpenRequest["mcpServers"] {
  const out: PluginSessionOpenRequest["mcpServers"] = {};
  for (const srv of servers) {
    if (!srv.enabled) continue;
    if (srv.transport === "http" && srv.url?.trim()) {
      out[srv.id] = {
        type: "http",
        url: srv.url.trim(),
        ...(Object.keys(srv.headers).length > 0 ? { headers: srv.headers } : {}),
      };
    } else if (srv.transport === "stdio" && srv.command?.trim()) {
      out[srv.id] = {
        type: "stdio",
        command: srv.command.trim(),
        ...(srv.args.length > 0 ? { args: srv.args } : {}),
        ...(Object.keys(srv.env).length > 0 ? { env: srv.env } : {}),
      };
    }
  }
  return out;
}

/**
 * Dynamic per-conversation cc-switch injection on `agent.open.before`.
 * Reads `request.metadata["cn-engine-hub.routeTarget"]` set by the Composer picker.
 *
 * - Official logins stay 100% untouched unless the user explicitly selected an API route/model
 *   (or explicitly opted this CLI engine into `routedEngines`).
 * - Gateway-routed sessions get a LIVE per-agent URL `/s/<agentId>/...`, so switching models
 *   mid-conversation updates the gateway target with 0ms delay and zero process restarts!
 * - Codex sessions routed through the gateway also receive an isolated `CODEX_HOME` so
 *   official `~/.codex` ChatGPT accounts are never overwritten.
 */
export function hasOfficialEngineAuth(
  provider: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const clean = provider.trim().toLowerCase();
  const home = os.homedir();

  if (clean === "codex") {
    if (typeof env.OPENAI_API_KEY === "string" && env.OPENAI_API_KEY.trim().length > 0) {
      return true;
    }
    const authFile = path.join(home, ".codex", "auth.json");
    if (!existsSync(authFile)) return false;
    try {
      const parsed = JSON.parse(readFileSync(authFile, "utf8")) as Record<string, unknown>;
      if (typeof parsed.OPENAI_API_KEY === "string" && parsed.OPENAI_API_KEY.trim().length > 0) {
        return true;
      }
      if (parsed.tokens && typeof parsed.tokens === "object") {
        const tokens = parsed.tokens as Record<string, unknown>;
        return Boolean(
          (typeof tokens.access_token === "string" && tokens.access_token.trim()) ||
          (typeof tokens.refresh_token === "string" && tokens.refresh_token.trim()) ||
          (typeof tokens.id_token === "string" && tokens.id_token.trim()),
        );
      }
      return false;
    } catch {
      return false;
    }
  }

  if (clean === "claude") {
    if (
      (typeof env.ANTHROPIC_API_KEY === "string" && env.ANTHROPIC_API_KEY.trim().length > 0) ||
      (typeof env.ANTHROPIC_AUTH_TOKEN === "string" && env.ANTHROPIC_AUTH_TOKEN.trim().length > 0)
    ) {
      return true;
    }
    return existsSync(path.join(home, ".claude", ".credentials.json"));
  }

  if (clean === "dsh") {
    if (typeof env.DEEPSEEK_API_KEY === "string" && env.DEEPSEEK_API_KEY.trim().length > 0) {
      return true;
    }
    return existsSync(path.join(home, ".dsh", ".credentials.yaml"));
  }

  return true;
}

export function applyAgentOpenHook(
  request: PluginSessionOpenRequest,
  store: HubStore,
  gateway: LocalModelGateway,
  settings: RuntimeHubSettings,
  sessionModes?: Map<string, "gateway" | "direct">,
  options?: {
    hasOfficialAuth?: (provider: string, env: Record<string, string | undefined>) => boolean;
    hubDataDir?: string;
    userCodexHome?: string;
    allowBackgroundSecretary?: boolean;
  },
): PluginSessionOpenRequest | undefined {
  const isSecretaryAgent = request.metadata?.["lmp.secretary"] === "true";
  if (request.background && !(isSecretaryAgent && options?.allowBackgroundSecretary !== false)) {
    return undefined;
  }

  const state = store.getState();
  const nextEnv: Record<string, string> = { ...request.env };
  let changed = false;

  // 1. Optional network proxy (useful for overseas official CLIs like agy / codex / claude / gemini)
  const proxyUrl = settings.proxyUrl.trim();
  if (proxyUrl) {
    if (!nextEnv.HTTP_PROXY) nextEnv.HTTP_PROXY = proxyUrl;
    if (!nextEnv.HTTPS_PROXY) nextEnv.HTTPS_PROXY = proxyUrl;
    if (settings.noProxy.trim() && !nextEnv.NO_PROXY) {
      nextEnv.NO_PROXY = settings.noProxy.trim();
    }
    changed = true;
  }

  // 2. Per-session gateway routing env (supports arbitrary CLI x Model combination!)
  const engineSpec = ENGINE_CATALOG.find((e) => e.id === request.provider);
  const engineSupportsGateway = engineSpec ? engineSpec.supportsGatewayEnv : true;
  const gwStatus = gateway.getStatus();
  const explicitTarget = parseRouteTarget(request.metadata?.[COMPOSER_ROUTE_META_KEY]);
  const isOptedInEngine = state.routedEngines.includes(request.provider as EngineId);
  const hasAnyEnabledRoute = store.getOrderedRoutes().some((r) => r.enabled && r.apiKey.trim());
  const checkAuth = options?.hasOfficialAuth ?? hasOfficialEngineAuth;
  const lacksOfficialAuth = !checkAuth(request.provider, nextEnv);

  // When a legacy/unspecified session (explicitTarget === null) runs on a gateway-capable CLI
  // that has NO local official login (e.g. Codex without ~/.codex/auth.json), automatically
  // fall back to the configured local cc-switch gateway instead of crashing with 401!
  const shouldInjectGateway =
    engineSupportsGateway &&
    gwStatus.running &&
    hasAnyEnabledRoute &&
    (explicitTarget?.kind === "pinned" ||
      (explicitTarget?.kind === "auto" && settings.autoInjectGatewayEnv) ||
      (explicitTarget === null &&
        settings.autoInjectGatewayEnv &&
        (isOptedInEngine || lacksOfficialAuth)));

  sessionModes?.set(request.agentId, shouldInjectGateway ? "gateway" : "direct");

  if (shouldInjectGateway) {
    const localToken = gateway.getLocalToken();
    const effectiveTarget: SessionRouteTarget =
      explicitTarget?.kind === "pinned" ? explicitTarget : { kind: "auto" };
    gateway.setSessionTarget(request.agentId, effectiveTarget);

    const pinnedRoute =
      explicitTarget?.kind === "pinned" ? store.getRouteById(explicitTarget.routeId) : undefined;
    const pinnedModel =
      explicitTarget?.kind === "pinned"
        ? (explicitTarget.modelId ?? pinnedRoute?.model ?? null)
        : null;

    // Use dynamic `/s/<agentId>/...` so mid-conversation model switching takes effect live!
    const urls = gateway.buildAgentSessionUrls(request.agentId);
    nextEnv.OPENAI_BASE_URL = urls.openaiBaseUrl;
    nextEnv.OPENAI_API_BASE = urls.openaiBaseUrl;
    nextEnv.OPENAI_API_KEY = localToken;
    nextEnv.ANTHROPIC_BASE_URL = urls.anthropicBaseUrl;
    nextEnv.ANTHROPIC_API_KEY = localToken;
    // Avoid Claude Code "Auth conflict" warning when both ANTHROPIC_API_KEY and ANTHROPIC_AUTH_TOKEN are set;
    // ANTHROPIC_API_KEY cleanly puts Claude Code into api_key mode without requiring Anthropic OAuth!
    delete nextEnv.ANTHROPIC_AUTH_TOKEN;

    const effectiveModel =
      pinnedModel ??
      store.getFailoverChain(engineSpec?.wireProtocol === "anthropic" ? "anthropic" : "openai")[0]
        ?.model;
    if (effectiveModel) {
      nextEnv.OPENAI_MODEL = effectiveModel;
      nextEnv.ANTHROPIC_MODEL = effectiveModel;
    }

    const tierRef =
      pinnedRoute ?? store.getFailoverChain("anthropic")[0] ?? store.getFailoverChain("openai")[0];
    if (tierRef) {
      if (tierRef.tierMapping.opus) nextEnv.ANTHROPIC_DEFAULT_OPUS_MODEL = tierRef.tierMapping.opus;
      if (tierRef.tierMapping.sonnet) {
        nextEnv.ANTHROPIC_DEFAULT_SONNET_MODEL = tierRef.tierMapping.sonnet;
      }
      if (tierRef.tierMapping.haiku) {
        nextEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL = tierRef.tierMapping.haiku;
      }
    }

    // Isolate CODEX_HOME for gateway-routed Codex sessions so official ~/.codex login stays untouched
    // AND Codex uses wire_api="responses" against our local Responses->Chat/Anthropic translator!
    if (request.provider === "codex") {
      const codexHome = ensureIsolatedCodexHome(
        request.agentId,
        urls.openaiBaseUrl,
        effectiveModel || "deepseek-chat",
        options?.hubDataDir,
        options?.userCodexHome,
      );
      nextEnv.CODEX_HOME = codexHome;
    }

    changed = true;
  } else {
    gateway.setSessionTarget(request.agentId, { kind: "direct" });
    if (request.provider === "codex") {
      const isolatedDir = resolveIsolatedCodexHomeDir(request.agentId, options?.hubDataDir);
      if (existsSync(isolatedDir)) {
        syncCodexSessionRollouts(
          isolatedDir,
          options?.userCodexHome ?? path.join(os.homedir(), ".codex"),
          { maxFiles: 100 },
        );
      }
    }
  }

  // 3. Global MCP servers injection
  let nextMcp = request.mcpServers;
  if (settings.autoInjectGlobalMcp && request.capabilities.mcpServers) {
    const globalMcp = buildPaseoMcpMap(state.mcpServers);
    if (Object.keys(globalMcp).length > 0) {
      nextMcp = { ...request.mcpServers, ...globalMcp };
      changed = true;
    }
  }

  // 4. Global system prompt injection
  let nextPrompt = request.appendSystemPrompt;
  const trimmedPrompt = state.globalSystemPrompt.trim();
  if (settings.autoInjectSystemPrompt && trimmedPrompt && request.capabilities.appendSystemPrompt) {
    nextPrompt = [...(request.appendSystemPrompt ?? []), trimmedPrompt];
    changed = true;
  }

  if (!changed) return undefined;

  return {
    ...request,
    env: nextEnv,
    mcpServers: nextMcp,
    ...(nextPrompt ? { appendSystemPrompt: nextPrompt } : {}),
  };
}

/**
 * Syncs active cc-switch gateway + multi-model catalog + MCP configs to native CLI config files
 * (OpenCode, Claude Code, Codex, DSH) so they also work seamlessly outside Paseo.
 */
export function syncNativeConfigs(
  store: HubStore,
  gateway: LocalModelGateway,
  targets: readonly ("opencode" | "claude" | "codex" | "dsh")[] = [
    "opencode",
    "claude",
    "codex",
    "dsh",
  ],
): { ok: boolean; summary: string; results: SyncTargetResult[] } {
  const state = store.getState();
  const gwStatus = gateway.getStatus();
  const token = gateway.getLocalToken();
  const allEnabledRoutes = store.getOrderedRoutes().filter((r) => r.enabled && r.apiKey.trim());
  const primaryOpenai = store.getFailoverChain("openai")[0];
  const primaryAnthropic = store.getFailoverChain("anthropic")[0];
  const enabledMcps = state.mcpServers.filter((m) => m.enabled);

  const results: SyncTargetResult[] = [];

  for (const target of targets) {
    if (target === "opencode") {
      const paths = [
        path.join(resolvePaseoHomeDir(), "opencode-home", "opencode.json"),
        path.join(os.homedir(), ".config", "opencode", "opencode.json"),
      ];
      for (const filePath of paths) {
        try {
          const doc = readJsonObject(filePath);
          const providerMap =
            typeof doc.provider === "object" && doc.provider !== null
              ? { ...(doc.provider as Record<string, unknown>) }
              : {};

          if (allEnabledRoutes.length > 0) {
            // Expose EVERY enabled route (including Anthropic ones via protocol translation!) as selectable models in OpenCode!
            const modelsObj: Record<string, { name: string }> = {};
            for (const route of allEnabledRoutes) {
              for (const modelId of route.models) {
                modelsObj[modelId] = { name: `${route.name} · ${modelId}` };
              }
            }
            providerMap["cn-hub"] = {
              npm: "@ai-sdk/openai-compatible",
              name: serverText("cs.gatewayName"),
              options: {
                baseURL: gwStatus.running
                  ? gwStatus.openaiBaseUrl
                  : (primaryOpenai?.baseUrl ?? allEnabledRoutes[0]!.baseUrl),
                apiKey: gwStatus.running
                  ? token
                  : (primaryOpenai?.apiKey ?? allEnabledRoutes[0]!.apiKey),
              },
              models: modelsObj,
            };
            const firstModel = primaryOpenai?.model ?? allEnabledRoutes[0]!.model;
            doc.model = `cn-hub/${firstModel}`;
          }

          if (enabledMcps.length > 0) {
            const mcpObj =
              typeof doc.mcp === "object" && doc.mcp !== null
                ? { ...(doc.mcp as Record<string, unknown>) }
                : {};
            for (const srv of enabledMcps) {
              if (srv.transport === "http" && srv.url) {
                mcpObj[srv.id] = {
                  type: "remote",
                  url: srv.url,
                  ...(Object.keys(srv.headers).length > 0 ? { headers: srv.headers } : {}),
                  enabled: true,
                };
              } else if (srv.transport === "stdio" && srv.command) {
                mcpObj[srv.id] = {
                  type: "local",
                  command: [srv.command, ...srv.args],
                  ...(Object.keys(srv.env).length > 0 ? { environment: srv.env } : {}),
                  enabled: true,
                };
              }
            }
            doc.mcp = mcpObj;
          }

          doc.provider = providerMap;
          writeJsonObject(filePath, doc);
          results.push({
            target: "opencode",
            path: filePath,
            ok: true,
            message: serverText("cs.syncedRoutes", {
              routes: allEnabledRoutes.length,
              mcps: enabledMcps.length,
            }),
          });
        } catch (err) {
          results.push({
            target: "opencode",
            path: filePath,
            ok: false,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
    } else if (target === "claude") {
      const filePath = path.join(os.homedir(), ".claude", "settings.json");
      try {
        const doc = readJsonObject(filePath);
        const envObj =
          typeof doc.env === "object" && doc.env !== null
            ? { ...(doc.env as Record<string, unknown>) }
            : {};
        const effective = primaryAnthropic ?? primaryOpenai;
        if (effective) {
          envObj.ANTHROPIC_BASE_URL = gwStatus.running
            ? gwStatus.anthropicBaseUrl
            : effective.baseUrl;
          envObj.ANTHROPIC_AUTH_TOKEN = gwStatus.running ? token : effective.apiKey;
          envObj.ANTHROPIC_MODEL = effective.model;
          if (effective.tierMapping.opus) {
            envObj.ANTHROPIC_DEFAULT_OPUS_MODEL = effective.tierMapping.opus;
          }
          if (effective.tierMapping.sonnet) {
            envObj.ANTHROPIC_DEFAULT_SONNET_MODEL = effective.tierMapping.sonnet;
          }
          if (effective.tierMapping.haiku) {
            envObj.ANTHROPIC_DEFAULT_HAIKU_MODEL = effective.tierMapping.haiku;
          }
        }
        doc.env = envObj;
        writeJsonObject(filePath, doc);
        results.push({
          target: "claude",
          path: filePath,
          ok: true,
          message: effective
            ? serverText("cs.syncedClaude", {
                name: effective.name,
                conversion:
                  effective.protocol === "openai"
                    ? serverText("cs.viaGatewayConversion")
                    : "",
              })
            : serverText("cs.noRoutes"),
        });
      } catch (err) {
        results.push({
          target: "claude",
          path: filePath,
          ok: false,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    } else if (target === "codex") {
      const filePath = path.join(os.homedir(), ".codex", "cn-hub-provider.toml");
      try {
        mkdirSync(path.dirname(filePath), { recursive: true });
        const effective = primaryOpenai ?? primaryAnthropic;
        if (effective) {
          const baseUrl = gwStatus.running ? gwStatus.openaiBaseUrl : effective.baseUrl;
          const toml = [
            "# Generated by Paseo cn-engine-hub (cc-switch V2)",
            `model = "${effective.model}"`,
            `model_provider = "cn_hub"`,
            "",
            "[model_providers.cn_hub]",
            `name = "CN Engine Hub (${effective.name})"`,
            `base_url = "${baseUrl}"`,
            `env_key = "OPENAI_API_KEY"`,
            `wire_api = "chat"`,
            "",
          ].join("\n");
          writeFileSync(filePath, toml, "utf8");
          results.push({
            target: "codex",
            path: filePath,
            ok: true,
            message: serverText("cs.syncedCodex", { model: effective.model }),
          });
        } else {
          results.push({
            target: "codex",
            path: filePath,
            ok: true,
            message: serverText("cs.noRoutesSkip"),
          });
        }
      } catch (err) {
        results.push({
          target: "codex",
          path: filePath,
          ok: false,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    } else if (target === "dsh") {
      const filePath = path.join(os.homedir(), ".dsh", "cn-hub-providers.json");
      try {
        const payload: Record<string, unknown> = {
          generatedBy: "cn-engine-hub",
          updatedAt: new Date().toISOString(),
          gateway: {
            running: gwStatus.running,
            openaiBaseUrl: gwStatus.openaiBaseUrl,
            anthropicBaseUrl: gwStatus.anthropicBaseUrl,
          },
          routes: allEnabledRoutes.map((r) => ({
            id: r.id,
            name: r.name,
            protocol: r.protocol,
            defaultModel: r.model,
            models: r.models,
            tierMapping: r.tierMapping,
            gatewayOpenaiUrl: gateway.buildSessionUrls(r.id).openaiBaseUrl,
          })),
          mcpServers: enabledMcps,
        };
        writeJsonObject(filePath, payload);
        results.push({
          target: "dsh",
          path: filePath,
          ok: true,
          message: serverText("cs.exported", {
            routes: allEnabledRoutes.length,
            mcps: enabledMcps.length,
          }),
        });
      } catch (err) {
        results.push({
          target: "dsh",
          path: filePath,
          ok: false,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  const okCount = results.filter((r) => r.ok).length;
  const summary = serverText("cs.syncDone", {
    ok: okCount,
    total: results.length,
    time: new Date().toLocaleTimeString(),
  });
  store.setLastSyncSummary(summary);
  return {
    ok: okCount === results.length,
    summary,
    results,
  };
}
