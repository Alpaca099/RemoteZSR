import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  COMPOSER_ROUTE_META_KEY,
  ENGINE_CATALOG,
  ROUTE_TARGET_AUTO,
  ROUTE_TARGET_DIRECT,
  activateRouteRpc,
  bindEngineRpc,
  clearGatewayLogsRpc,
  closeTuiRpc,
  deleteMcpRpc,
  deleteRouteRpc,
  engineInstallLogsSub,
  engineLoginEventsSub,
  getComposerOptionsRpc,
  getHubSnapshotRpc,
  hubSettings,
  installEngineRpc,
  loginCancelRpc,
  loginEngineRpc,
  loginInputRpc,
  openTuiRpc,
  reorderRouteRpc,
  resetCircuitRpc,
  savePromptRpc,
  setRoutedEnginesRpc,
  syncConfigsRpc,
  syncSessionRouteRpc,
  testRouteRpc,
  upsertMcpRpc,
  upsertRouteRpc,
  type ComposerEngineOption,
  type ComposerRouteOption,
  type EngineId,
} from "./shared/contracts.js";
import {
  applyAgentOpenHook,
  ensureIsolatedCodexHome,
  parseRouteTarget,
  syncNativeConfigs,
  type RuntimeHubSettings,
} from "./server/config-sync.js";
import { EngineManager } from "./server/engine-manager.js";
import { LocalModelGateway, type SessionRouteTarget } from "./server/gateway.js";
import { HubStore, toModelRouteView } from "./server/store.js";

const DEFAULT_SETTINGS: RuntimeHubSettings = {
  npmRegistry: "https://registry.npmmirror.com",
  gatewayEnabled: true,
  gatewayPort: 18765,
  autoInjectGatewayEnv: true,
  autoInjectGlobalMcp: true,
  autoInjectSystemPrompt: true,
  proxyUrl: "",
  noProxy: "127.0.0.1,localhost,::1",
  circuitBreakerThreshold: 3,
  circuitBreakerCooldownSec: 60,
};

export default function contribute(server: PluginServerContext) {
  const store = new HubStore();
  const gateway = new LocalModelGateway(store, DEFAULT_SETTINGS.gatewayPort);
  const engineManager = new EngineManager();
  const settingsApi = server.registerSettings(hubSettings);

  let currentSettings: RuntimeHubSettings = { ...DEFAULT_SETTINGS };
  const sessionModes = new Map<string, "gateway" | "direct">();

  function describeTarget(target: SessionRouteTarget | null): string {
    if (!target || target.kind === "direct") return "官方订阅直连";
    if (target.kind === "auto") return "自动主线路（含故障转移）";
    const route = store.getRouteById(target.routeId);
    if (!route) return target.modelId || target.routeId;
    return `${route.name} · ${target.modelId || route.model}`;
  }

  function sameTarget(a: SessionRouteTarget | undefined, b: SessionRouteTarget): boolean {
    if (!a) return false;
    if (a.kind !== b.kind) return false;
    if (a.kind === "pinned" && b.kind === "pinned") {
      return a.routeId === b.routeId && a.modelId === b.modelId;
    }
    return true;
  }

  function computeNeedsGateway(provider: string, target: SessionRouteTarget | null): boolean {
    const engineSpec = ENGINE_CATALOG.find((e) => e.id === provider);
    const supportsGateway = engineSpec ? engineSpec.supportsGatewayEnv : true;
    const isOptedIn = store.getState().routedEngines.includes(provider as EngineId);
    const hasEnabled = store.getOrderedRoutes().some((r) => r.enabled && r.apiKey.trim());
    return (
      supportsGateway &&
      gateway.getStatus().running &&
      hasEnabled &&
      (target?.kind === "pinned" ||
        (target?.kind === "auto" && currentSettings.autoInjectGatewayEnv) ||
        (target === null && currentSettings.autoInjectGatewayEnv && isOptedIn))
    );
  }

  async function applyGatewaySettings(next: RuntimeHubSettings): Promise<void> {
    currentSettings = { ...next };
    gateway.configureCircuitBreaker(next.circuitBreakerThreshold, next.circuitBreakerCooldownSec);
    if (next.gatewayEnabled) {
      try {
        await gateway.start(next.gatewayPort);
      } catch (err) {
        console.error("[cn-engine-hub] Failed to start local gateway:", err);
      }
    } else {
      await gateway.stop();
    }
  }

  void settingsApi.read().then((state) => {
    if (state.status === "ready") {
      return applyGatewaySettings(state.values);
    }
    return applyGatewaySettings(DEFAULT_SETTINGS);
  });

  const stopSettingsSub = settingsApi.subscribe((state) => {
    if (state.status === "ready") {
      void applyGatewaySettings(state.values);
    }
  });

  // Dynamic per-conversation cc-switch injection on every agent session open
  server.addHook("agent.open.before", async ({ request }) => {
    return applyAgentOpenHook(request, store, gateway, currentSettings, sessionModes);
  });

  // Safety net: keep live session route synced from agent.metadata right before every turn
  server.addHook("agent.turn.before", async ({ agent }) => {
    const parsed = parseRouteTarget(agent.metadata?.[COMPOSER_ROUTE_META_KEY]);
    const needsGateway = computeNeedsGateway(agent.provider, parsed);
    gateway.setSessionTarget(
      agent.id,
      needsGateway ? (parsed?.kind === "pinned" ? parsed : { kind: "auto" }) : { kind: "direct" },
    );
  });

  server.addHook("agent.close.after", async ({ agent }) => {
    sessionModes.delete(agent.id);
  });

  // Inject isolated PATH, proxy, and local-gateway-token env ONLY into wrapped TUI terminals we spawn
  server.addHook("terminal.create.before", async ({ request }) => {
    return engineManager.consumePendingTerminalEnv(request);
  });

  // Full Hub snapshot (for both CLI Engine Center & API Router screens)
  server.handle(getHubSnapshotRpc, async ({ refreshVersions }, { paseo }) => {
    const engines = await engineManager.listStatuses(paseo, { refreshVersions });
    const state = store.getState();
    return {
      engines,
      routes: store.getOrderedRoutes().map(toModelRouteView),
      activeOpenaiRouteId: state.activeOpenaiRouteId,
      activeAnthropicRouteId: state.activeAnthropicRouteId,
      gateway: gateway.getStatus(),
      recentLogs: gateway.getRecentLogs(),
      mcpServers: state.mcpServers,
      globalSystemPrompt: state.globalSystemPrompt,
      routedEngines: state.routedEngines,
      lastSyncSummary: state.lastSyncSummary,
    };
  });

  // Lightweight options endpoint for the Composer CLI + per-chat model route pickers
  server.handle(getComposerOptionsRpc, async (_input, { paseo }) => {
    const state = store.getState();
    const engineStatuses = await engineManager.listStatuses(paseo, { refreshVersions: false });
    const engines: ComposerEngineOption[] = engineStatuses.map((e) => ({
      id: e.id,
      name: e.name,
      description: e.installed
        ? e.supportsGatewayEnv
          ? "已就绪 · 支持官方直连与任意 API 路由"
          : "已就绪 · 官方订阅直连独占"
        : "未安装 · 请先到左侧「CLI 引擎」一键安装",
      supportsGatewayEnv: e.supportsGatewayEnv,
      installed: e.installed,
      paseoEnabled: e.paseoEnabled,
    }));

    const enabledRoutes = store
      .getOrderedRoutes()
      .filter((r) => r.enabled && r.apiKey.trim().length > 0);
    const options: ComposerRouteOption[] = [
      {
        value: ROUTE_TARGET_DIRECT,
        label: "官方直连",
        description: "保持该 CLI 原生官方账号与左侧模型列表，绝不走第三方 API 网关",
      },
    ];
    for (const route of enabledRoutes) {
      for (const modelId of route.models) {
        options.push({
          value: `route:${route.id}::${modelId}`,
          label: `${route.name} · ${modelId}`,
          description: `${route.protocol.toUpperCase()} · ${route.baseUrl}`,
          protocol: route.protocol,
          routeId: route.id,
          routeName: route.name,
          modelId,
          sourceCategory: route.sourceCategory,
        });
      }
    }
    options.push({
      value: ROUTE_TARGET_AUTO,
      label: "自动主线路（含容灾）",
      description:
        enabledRoutes.length > 0
          ? `走「${enabledRoutes[0]!.name}」主线路，429/5xx 自动切备用线路`
          : "尚未配置第三方 API 线路，请在「API 路由」添加",
    });

    return {
      gatewayRunning: gateway.getStatus().running,
      routedEngines: state.routedEngines,
      engines,
      options,
    };
  });

  // Live mid-conversation model/route switcher:
  // - Gateway -> Gateway: 0ms in-memory hot switch on `/s/<agentId>/...` (zero restart!)
  // - Direct <-> Gateway: automatically reloads CLI session (keeping history) on Claude/OpenCode/DSH/Qwen
  server.handle(syncSessionRouteRpc, async ({ target }, { paseo }) => {
    const parsedRequested = parseRouteTarget(target);
    const targetLabel = describeTarget(parsedRequested);
    let action: "hot_switched" | "reloaded" | "saved_only" | "codex_boundary" = "saved_only";
    let message = `已保存目标：${targetLabel}`;

    try {
      const list = await paseo.agents.list();
      for (const entry of list.entries) {
        const agent = entry.agent;
        if (agent.archivedAt) continue;
        const metaParsed = parseRouteTarget(agent.metadata?.[COMPOSER_ROUTE_META_KEY]);
        const needsGateway = computeNeedsGateway(agent.provider, metaParsed);
        const nextGatewayTarget: SessionRouteTarget = needsGateway
          ? metaParsed?.kind === "pinned"
            ? metaParsed
            : { kind: "auto" }
          : { kind: "direct" };

        const prevMode = sessionModes.get(agent.id);
        const prevTarget = gateway.getSessionTarget(agent.id);

        if (prevMode === "gateway" && needsGateway) {
          if (!sameTarget(prevTarget, nextGatewayTarget)) {
            gateway.setSessionTarget(agent.id, nextGatewayTarget);
            action = "hot_switched";
            message = `已热切换模型至「${describeTarget(nextGatewayTarget)}」（下条消息直接生效，保留全部上下文）`;
          }
        } else if (prevMode !== undefined && prevMode !== (needsGateway ? "gateway" : "direct")) {
          if (agent.provider === "codex") {
            // Codex ties thread rollouts to CODEX_HOME (~/.codex vs isolated gateway dir);
            // avoid breaking the running official/gateway thread mid-flight.
            action = "codex_boundary";
            message =
              prevMode === "direct"
                ? "当前 Codex 对话运行在官方 ChatGPT 账号中；如需使用第三方 API 模型请新建一个 Codex 对话（第三方 API 模型之间支持对话内实时热切）"
                : "当前 Codex 对话运行在第三方 API 隔离模式；不同第三方模型间可随时热切，切回官方 ChatGPT 账号请新建 Codex 对话";
          } else {
            gateway.setSessionTarget(agent.id, nextGatewayTarget);
            try {
              await paseo.agents.ref(agent.id).reload();
              action = "reloaded";
              message = `已无缝重载对话引擎并切换至「${describeTarget(nextGatewayTarget)}」（上下文已保留）`;
            } catch (err) {
              const errMsg = err instanceof Error ? err.message : String(err);
              message = `已保存路由「${describeTarget(nextGatewayTarget)}」（重载提示：${errMsg}）`;
            }
          }
        } else {
          gateway.setSessionTarget(agent.id, nextGatewayTarget);
        }
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      message = `已保存模型目标「${targetLabel}」（${errMsg}）`;
    }

    return { ok: true, action, message };
  });

  // Engine Store RPCs & live install log stream
  server.handle(installEngineRpc, async ({ engineId, registry }, { paseo }) => {
    return engineManager.installEngine(paseo, engineId, {
      registry: registry?.trim() || currentSettings.npmRegistry,
      proxyUrl: currentSettings.proxyUrl,
    });
  });

  server.handle(bindEngineRpc, async ({ engineId, enabled }, { paseo }) => {
    return engineManager.bindToPaseo(paseo, engineId, enabled);
  });

  server.handle(loginEngineRpc, async ({ engineId }, { paseo }) => {
    return engineManager.startInAppLogin(paseo, engineId, {
      proxyUrl: currentSettings.proxyUrl,
    });
  });

  server.handle(loginInputRpc, async ({ sessionId, text }) => {
    return engineManager.sendLoginInput(sessionId, text);
  });

  server.handle(loginCancelRpc, async ({ sessionId }) => {
    return { ok: engineManager.cancelLogin(sessionId) };
  });

  server.handle(openTuiRpc, async (input, { paseo }) => {
    const engineSpec = ENGINE_CATALOG.find((e) => e.id === input.engineId);
    const gwStatus = gateway.getStatus();
    const enabledRoutes = store.getOrderedRoutes().filter((r) => r.enabled && r.apiKey.trim());
    const agentInGatewayMode = Boolean(
      input.agentId && sessionModes.get(input.agentId) === "gateway",
    );

    let useLocalGateway = false;
    if (engineSpec?.supportsGatewayEnv && gwStatus.running && enabledRoutes.length > 0) {
      if (agentInGatewayMode) {
        useLocalGateway = true;
      } else if (!input.agentId) {
        const statuses = await engineManager.listStatuses(paseo, { refreshVersions: false });
        const selfStatus = statuses.find((s) => s.id === input.engineId);
        if (selfStatus?.authStatus === "logged_out") {
          useLocalGateway = true;
        }
      }
    }

    const extraEnv: Record<string, string> = {};
    if (useLocalGateway) {
      // Security: ONLY pass the temporary local gateway token (never upstream API keys)
      const localToken = gateway.getLocalToken();
      const urls = input.agentId
        ? gateway.buildAgentSessionUrls(input.agentId)
        : {
            openaiBaseUrl: gwStatus.openaiBaseUrl,
            anthropicBaseUrl: gwStatus.anthropicBaseUrl,
          };
      extraEnv.OPENAI_BASE_URL = urls.openaiBaseUrl;
      extraEnv.OPENAI_API_BASE = urls.openaiBaseUrl;
      extraEnv.OPENAI_API_KEY = localToken;
      extraEnv.ANTHROPIC_BASE_URL = urls.anthropicBaseUrl;
      extraEnv.ANTHROPIC_API_KEY = localToken;

      const primaryModel =
        store.getFailoverChain(engineSpec?.wireProtocol === "anthropic" ? "anthropic" : "openai")[0]
          ?.model ?? enabledRoutes[0]?.model;
      if (primaryModel) {
        extraEnv.OPENAI_MODEL = primaryModel;
        extraEnv.ANTHROPIC_MODEL = primaryModel;
      }
      if (input.engineId === "codex") {
        extraEnv.CODEX_HOME = ensureIsolatedCodexHome(
          input.agentId ? `tui-${input.agentId}` : `tui-${input.workspaceId}`,
          urls.openaiBaseUrl,
          primaryModel || "deepseek-chat",
        );
      }
    }

    return engineManager.openWrappedTui(paseo, input, {
      proxyUrl: currentSettings.proxyUrl,
      noProxy: currentSettings.noProxy,
      extraEnv,
    });
  });

  server.handle(closeTuiRpc, async ({ terminalId }, { paseo }) => {
    return { ok: await engineManager.closeWrappedTui(paseo, terminalId) };
  });

  server.handle(engineLoginEventsSub, (_input, { push, signal }) => {
    const unsubscribe = engineManager.subscribeLoginEvents((event) => {
      if (!signal.aborted) {
        void push(event);
      }
    });
    return () => {
      unsubscribe();
    };
  });

  server.handle(engineInstallLogsSub, (_input, { push, signal }) => {
    const unsubscribe = engineManager.subscribeLogs((event) => {
      if (!signal.aborted) {
        void push(event);
      }
    });
    return () => {
      unsubscribe();
    };
  });

  // Model Router (cc-switch V2) RPCs
  server.handle(upsertRouteRpc, async (input) => {
    const route = store.upsertRoute(input);
    return { ok: true, route: toModelRouteView(route) };
  });

  server.handle(deleteRouteRpc, async ({ id }) => {
    return { ok: store.deleteRoute(id) };
  });

  server.handle(activateRouteRpc, async ({ id }) => {
    const route = store.activateRoute(id);
    if (!route) return { ok: false, message: "未找到该模型线路" };
    return {
      ok: true,
      message: `已将「${route.name}」设为 ${route.protocol.toUpperCase()} 主线路`,
    };
  });

  server.handle(reorderRouteRpc, async ({ id, direction }) => {
    return { ok: store.reorderRoute(id, direction) };
  });

  server.handle(resetCircuitRpc, async ({ id }) => {
    return { ok: store.resetCircuit(id) };
  });

  server.handle(testRouteRpc, async ({ id }) => {
    const route = store.getRouteById(id);
    if (!route) {
      return { ok: false, latencyMs: 0, statusCode: null, message: "未找到该模型线路" };
    }
    return gateway.testRoute(route);
  });

  server.handle(setRoutedEnginesRpc, async ({ routedEngines }) => {
    store.setRoutedEngines(routedEngines);
    return { ok: true };
  });

  server.handle(clearGatewayLogsRpc, async () => {
    gateway.clearLogs();
    return { ok: true };
  });

  // Global MCP & Prompt RPCs
  server.handle(upsertMcpRpc, async (input) => {
    store.upsertMcpServer(input);
    return { ok: true };
  });

  server.handle(deleteMcpRpc, async ({ id }) => {
    return { ok: store.deleteMcpServer(id) };
  });

  server.handle(savePromptRpc, async ({ globalSystemPrompt }) => {
    store.setGlobalSystemPrompt(globalSystemPrompt);
    return { ok: true };
  });

  // Native CLI config sync
  server.handle(syncConfigsRpc, async ({ targets }) => {
    return syncNativeConfigs(store, gateway, targets);
  });

  return async () => {
    stopSettingsSub();
    engineManager.dispose();
    await gateway.stop();
  };
}
