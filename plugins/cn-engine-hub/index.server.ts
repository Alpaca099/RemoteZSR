import { serverText } from "./server/i18n.js";
import type { PaseoApi, PluginServerContext } from "@getpaseo/plugin/server";
import {
  COMPOSER_ROUTE_META_KEY,
  ENGINE_CATALOG,
  ROUTE_TARGET_AUTO,
  ROUTE_TARGET_DIRECT,
  activateRouteRpc,
  bindEngineRpc,
  checkEngineUpdatesRpc,
  clearGatewayLogsRpc,
  closeTuiRpc,
  deleteMcpRpc,
  deleteRouteRpc,
  deleteSecretaryMemoryRpc,
  engineInstallLogsSub,
  engineLoginEventsSub,
  getComposerOptionsRpc,
  getHubSnapshotRpc,
  setHubLocaleRpc,
  getMobileBridgeStatusRpc,
  getPairCodeRpc,
  getSecretaryStateRpc,
  hubSettings,
  installEngineRpc,
  loginCancelRpc,
  loginEngineRpc,
  loginInputRpc,
  openTuiRpc,
  recoverSessionRpc,
  refreshPairCodeRpc,
  reorderRouteRpc,
  resetCircuitRpc,
  resetSecretaryRpc,
  revokePairCodeRpc,
  rotateMobileTokenRpc,
  savePromptRpc,
  saveSecretaryConfigRpc,
  saveSecretaryProfileRpc,
  sendSecretaryPromptRpc,
  setRoutedEnginesRpc,
  stopSecretaryConversationRpc,
  stopSecretaryRpc,
  syncConfigsRpc,
  syncSessionRouteRpc,
  testRouteRpc,
  transcribeSecretaryAudioRpc,
  updateEnginesRpc,
  upsertMcpRpc,
  upsertRouteRpc,
  upsertSecretaryMemoryRpc,
  type ComposerEngineOption,
  type ComposerRouteOption,
  type EngineId,
} from "./shared/contracts.js";
import {
  applyAgentOpenHook,
  ensureIsolatedCodexHome,
  hasOfficialEngineAuth,
  parseRouteTarget,
  syncNativeConfigs,
  type RuntimeHubSettings,
} from "./server/config-sync.js";
import { EngineManager } from "./server/engine-manager.js";
import { LocalModelGateway, type SessionRouteTarget } from "./server/gateway.js";
import { MobileBridgeServer } from "./server/mobile-bridge.js";
import { SecretaryMemoryStore, toSecretaryConfigView } from "./server/secretary/memory-store.js";
import { SECRETARY_META_KEY, SecretaryOrchestrator } from "./server/secretary/orchestrator.js";
import { transcribeSecretaryAudio } from "./server/secretary/transcribe.js";
import { HubStore, toModelRouteView } from "./server/store.js";
import { setHubLocale } from "./server/i18n.js";

const DEFAULT_SETTINGS: RuntimeHubSettings = {
  npmRegistry: "https://registry.npmmirror.com",
  gatewayEnabled: true,
  gatewayPort: 18765,
  autoInjectGatewayEnv: true,
  autoInjectGlobalMcp: true,
  autoInjectSystemPrompt: true,
  autoPreinstallDefaults: true,
  autoUpdateManagedEngines: true,
  autoUpdateIntervalHours: 24,
  proxyUrl: "",
  noProxy: "127.0.0.1,localhost,::1",
  circuitBreakerThreshold: 3,
  circuitBreakerCooldownSec: 60,
  mobileBridgeEnabled: true,
  mobileBridgePort: 18766,
  mobileRelayMode: "lan_direct",
  mobilePublicUrl: "",
  mobileRelayServerUrl: "",
  pairCodeServiceUrl: "",
};

export default function contribute(server: PluginServerContext) {
  const store = new HubStore();
  const gateway = new LocalModelGateway(store, DEFAULT_SETTINGS.gatewayPort);
  const engineManager = new EngineManager();
  const secretaryMemoryStore = new SecretaryMemoryStore();
  const secretary = new SecretaryOrchestrator({
    memoryStore: secretaryMemoryStore,
    hubStore: store,
    engineManager,
  });
  const settingsApi = server.registerSettings(hubSettings);

  server.handle(setHubLocaleRpc, async ({ locale }) => {
    setHubLocale(locale);
    return { ok: true };
  });

  let currentSettings: RuntimeHubSettings = { ...DEFAULT_SETTINGS };
  let livePaseo: PaseoApi | null = server.paseo ?? null;
  const sessionModes = new Map<string, "gateway" | "direct">();
  let preinstallStartupTimer: ReturnType<typeof setTimeout> | null = null;
  let preinstallTriggered = false;
  let autoUpdateStartupTimer: ReturnType<typeof setTimeout> | null = null;
  let autoUpdateIntervalTimer: ReturnType<typeof setInterval> | null = null;

  function clearAutoUpdateTimers(): void {
    if (preinstallStartupTimer) {
      clearTimeout(preinstallStartupTimer);
      preinstallStartupTimer = null;
    }
    if (autoUpdateStartupTimer) {
      clearTimeout(autoUpdateStartupTimer);
      autoUpdateStartupTimer = null;
    }
    if (autoUpdateIntervalTimer) {
      clearInterval(autoUpdateIntervalTimer);
      autoUpdateIntervalTimer = null;
    }
  }

  function scheduleDefaultPreinstall(settings: RuntimeHubSettings): void {
    if (preinstallTriggered || settings.autoPreinstallDefaults === false || !livePaseo) return;
    if (preinstallStartupTimer) return;
    preinstallStartupTimer = setTimeout(() => {
      preinstallStartupTimer = null;
      if (!livePaseo || preinstallTriggered || currentSettings.autoPreinstallDefaults === false) {
        return;
      }
      preinstallTriggered = true;
      void engineManager
        .ensurePreinstalledEngines(livePaseo, {
          registry: currentSettings.npmRegistry,
          proxyUrl: currentSettings.proxyUrl,
          onEngineReady: (engineId) => {
            if (
              engineId === "dsh" &&
              store.getOrderedRoutes().some((r) => r.enabled && r.apiKey.trim())
            ) {
              syncNativeConfigs(store, gateway, ["dsh"]);
            }
          },
        })
        .catch(() => undefined);
    }, 2_500);
    preinstallStartupTimer.unref?.();
  }

  function scheduleAutoUpdates(settings: RuntimeHubSettings): void {
    clearAutoUpdateTimers();
    if (settings.autoUpdateManagedEngines === false) return;
    const hours = Math.max(1, Math.min(168, settings.autoUpdateIntervalHours ?? 24));
    const intervalMs = hours * 60 * 60_000;
    const trigger = () => {
      if (!livePaseo) return;
      void engineManager
        .runAutoUpdateCycle(livePaseo, {
          registry: currentSettings.npmRegistry,
          proxyUrl: currentSettings.proxyUrl,
          minIntervalMs: intervalMs,
        })
        .catch(() => undefined);
    };
    autoUpdateStartupTimer = setTimeout(trigger, 45_000);
    autoUpdateStartupTimer.unref?.();
    autoUpdateIntervalTimer = setInterval(trigger, intervalMs);
    autoUpdateIntervalTimer.unref?.();
  }

  function capturePaseo(paseo?: PaseoApi | null): void {
    if (paseo) {
      livePaseo = paseo;
      scheduleDefaultPreinstall(currentSettings);
    }
  }

  function describeTarget(target: SessionRouteTarget | null): string {
    if (!target || target.kind === "direct") return serverText("is.direct");
    if (target.kind === "auto") return serverText("is.autoRoute");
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
    const lacksOfficial = !hasOfficialEngineAuth(provider);
    return (
      supportsGateway &&
      gateway.getStatus().running &&
      hasEnabled &&
      (target?.kind === "pinned" ||
        (target?.kind === "auto" && currentSettings.autoInjectGatewayEnv) ||
        (target === null && currentSettings.autoInjectGatewayEnv && (isOptedIn || lacksOfficial)))
    );
  }

  async function syncSingleAgentRoute(
    paseo: PaseoApi,
    agentId: string,
    provider: string,
    target: string,
    options?: { forceReload?: boolean },
  ): Promise<{
    ok: boolean;
    action: "hot_switched" | "reloaded" | "saved_only" | "codex_boundary";
    message: string;
  }> {
    const metaParsed = parseRouteTarget(target);
    const needsGateway = computeNeedsGateway(provider, metaParsed);
    const nextGatewayTarget: SessionRouteTarget = needsGateway
      ? metaParsed?.kind === "pinned"
        ? metaParsed
        : { kind: "auto" }
      : { kind: "direct" };

    const prevMode = sessionModes.get(agentId);
    const prevTarget = gateway.getSessionTarget(agentId);

    if (prevMode === "gateway" && needsGateway && !options?.forceReload) {
      if (!sameTarget(prevTarget, nextGatewayTarget)) {
        gateway.setSessionTarget(agentId, nextGatewayTarget);
        return {
          ok: true,
          action: "hot_switched",
          message: serverText("is.hotSwitched", { target: describeTarget(nextGatewayTarget) }),
        };
      }
      return {
        ok: true,
        action: "saved_only",
        message: serverText("is.alreadyUsing", { target: describeTarget(nextGatewayTarget) }),
      };
    }

    const switchingAcrossCodexBoundary =
      provider === "codex" &&
      prevMode !== undefined &&
      prevMode !== (needsGateway ? "gateway" : "direct");

    if (switchingAcrossCodexBoundary && !options?.forceReload && hasOfficialEngineAuth("codex")) {
      return {
        ok: true,
        action: "codex_boundary",
        message:
          prevMode === "direct"
            ? serverText("is.codexBoundaryOfficial")
            : serverText("is.codexBoundaryThirdParty"),
      };
    }

    if (
      options?.forceReload ||
      (prevMode !== undefined && prevMode !== (needsGateway ? "gateway" : "direct"))
    ) {
      gateway.setSessionTarget(agentId, nextGatewayTarget);
      try {
        await paseo.agents.ref(agentId).reload();
        return {
          ok: true,
          action: "reloaded",
          message: serverText("is.reloaded", { target: describeTarget(nextGatewayTarget) }),
        };
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        return {
          ok: true,
          action: "saved_only",
          message: serverText("is.savedReloadHint", {
            target: describeTarget(nextGatewayTarget),
            error: errMsg,
          }),
        };
      }
    }

    gateway.setSessionTarget(agentId, nextGatewayTarget);
    return {
      ok: true,
      action: "saved_only",
      message: serverText("is.savedTarget", { target: describeTarget(nextGatewayTarget) }),
    };
  }

  async function recoverAgentSession(
    paseo: PaseoApi,
    agentId: string,
    requestedTarget?: string | null,
    resendLastPrompt = false,
  ): Promise<{
    ok: boolean;
    action: string;
    routeTarget: string | null;
    resentText: string | null;
    message: string;
  }> {
    const handle = paseo.agents.ref(agentId);
    const refreshed = await handle.refresh().catch(() => null);
    const provider = refreshed?.agent.provider ?? handle.current()?.provider ?? "";

    let target = requestedTarget?.trim() || "";
    if (!target) {
      const firstRoute = store
        .getOrderedRoutes()
        .find((r) => r.enabled && r.apiKey.trim().length > 0);
      if (firstRoute) {
        target = `route:${firstRoute.id}::${firstRoute.model}`;
      }
    }
    if (!target) {
      return {
        ok: false,
        action: "no_route",
        routeTarget: null,
        resentText: null,
        message: serverText("is.noApiRoutes"),
      };
    }

    await handle.setMetadata({ [COMPOSER_ROUTE_META_KEY]: target });
    const syncRes = await syncSingleAgentRoute(paseo, agentId, provider, target, {
      forceReload: true,
    });

    let resentText: string | null = null;
    if (resendLastPrompt) {
      try {
        const tl = await handle.timeline.refetch({ direction: "tail", limit: 30 });
        const entries = Array.isArray(tl.entries) ? tl.entries : [];
        for (let i = entries.length - 1; i >= 0; i -= 1) {
          const item = (entries[i] as { item?: { type?: string; text?: string } })?.item;
          if (item?.type === "user_message" && typeof item.text === "string" && item.text.trim()) {
            resentText = item.text.trim();
            break;
          }
        }
        if (resentText) {
          await handle.send(resentText);
        }
      } catch {
        // Non-fatal: route switch & reload already succeeded
      }
    }

    return {
      ok: syncRes.ok,
      action: syncRes.action,
      routeTarget: target,
      resentText,
      message: resentText
        ? serverText("is.resent", { message: syncRes.message })
        : syncRes.message,
    };
  }

  const mobileBridge = new MobileBridgeServer({
    store,
    gateway,
    engineManager,
    getPaseo: () => livePaseo,
    getSettings: () => currentSettings,
    syncAgentRoute: syncSingleAgentRoute,
    recoverAgent: recoverAgentSession,
  });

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

    if (next.mobileBridgeEnabled !== false) {
      try {
        await mobileBridge.start(next.mobileBridgePort ?? 18766);
      } catch (err) {
        console.error("[cn-engine-hub] Failed to start mobile bridge:", err);
      }
    } else {
      await mobileBridge.stop();
    }

    scheduleAutoUpdates(next);
    scheduleDefaultPreinstall(next);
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

  // Dynamic per-conversation cc-switch injection + Global Secretary tool/prompt injection
  server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    capturePaseo(paseo);
    const hooked = applyAgentOpenHook(request, store, gateway, currentSettings, sessionModes);
    if (request.metadata?.[SECRETARY_META_KEY] !== "true") {
      return hooked;
    }
    const base = hooked ?? { ...request };
    const nextTools = request.capabilities.tools
      ? [...base.tools, ...secretary.createAgentTools()]
      : base.tools;
    const nextPrompt = request.capabilities.appendSystemPrompt
      ? [...(base.appendSystemPrompt ?? []), secretary.buildSystemPrompt()]
      : base.appendSystemPrompt;
    return {
      ...base,
      tools: nextTools,
      appendSystemPrompt: nextPrompt,
    };
  });

  // Safety net: keep live session route synced from agent.metadata right before every turn
  server.addHook("agent.turn.before", async ({ agent }, { paseo }) => {
    capturePaseo(paseo);
    const parsed = parseRouteTarget(agent.metadata?.[COMPOSER_ROUTE_META_KEY]);
    const needsGateway = computeNeedsGateway(agent.provider, parsed);
    gateway.setSessionTarget(
      agent.id,
      needsGateway ? (parsed?.kind === "pinned" ? parsed : { kind: "auto" }) : { kind: "direct" },
    );
  });

  server.addHook("agent.close.after", async ({ agent }, { paseo }) => {
    capturePaseo(paseo);
    sessionModes.delete(agent.id);
  });

  // Inject isolated PATH, proxy, and local-gateway-token env ONLY into wrapped TUI terminals we spawn
  server.addHook("terminal.create.before", async ({ request }, { paseo }) => {
    capturePaseo(paseo);
    return engineManager.consumePendingTerminalEnv(request);
  });

  // Full Hub snapshot (for both CLI Engine Center & API Router screens)
  server.handle(getHubSnapshotRpc, async ({ refreshVersions }, { paseo }) => {
    capturePaseo(paseo);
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
    capturePaseo(paseo);
    const state = store.getState();
    const engineStatuses = await engineManager.listStatuses(paseo, { refreshVersions: false });
    const engines: ComposerEngineOption[] = engineStatuses.map((e) => ({
      id: e.id,
      name: e.name,
      description: e.installed
        ? e.supportsGatewayEnv
          ? serverText("is.readyBoth")
          : serverText("is.readyOfficialOnly")
        : serverText("is.notInstalled"),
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
        label: serverText("is.directLabel"),
        description: serverText("is.directDesc"),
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
      label: serverText("is.autoLabel"),
      description:
        enabledRoutes.length > 0
          ? serverText("is.autoDescWithRoute", { name: enabledRoutes[0]!.name })
          : serverText("is.autoDescNoRoute"),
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
    capturePaseo(paseo);
    const parsedRequested = parseRouteTarget(target);
    const targetLabel = describeTarget(parsedRequested);
    let action: "hot_switched" | "reloaded" | "saved_only" | "codex_boundary" = "saved_only";
    let message = serverText("is.savedTargetPlain", { target: targetLabel });

    try {
      const list = await paseo.agents.list();
      for (const entry of list.entries) {
        const agent = entry.agent;
        if (agent.archivedAt) continue;
        const metaTarget =
          typeof agent.metadata?.[COMPOSER_ROUTE_META_KEY] === "string"
            ? (agent.metadata[COMPOSER_ROUTE_META_KEY] as string)
            : "";
        const res = await syncSingleAgentRoute(paseo, agent.id, agent.provider, metaTarget);
        if (res.action !== "saved_only") {
          action = res.action;
          message = res.message;
        }
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      message = serverText("is.savedTargetError", { target: targetLabel, error: errMsg });
    }

    return { ok: true, action, message };
  });

  // Mobile Bridge / WeChat Mini Program Pairing RPCs
  server.handle(
    recoverSessionRpc,
    async ({ agentId, routeTarget, resendLastPrompt }, { paseo }) => {
      capturePaseo(paseo);
      return recoverAgentSession(paseo, agentId, routeTarget, resendLastPrompt ?? true);
    },
  );

  server.handle(getMobileBridgeStatusRpc, ({ preferredIp }, { paseo }) => {
    capturePaseo(paseo);
    return mobileBridge.getStatus(preferredIp);
  });

  server.handle(rotateMobileTokenRpc, async (_input, { paseo }) => {
    capturePaseo(paseo);
    store.rotateMobileBridgeToken();
    await mobileBridge.revokePairCode();
    mobileBridge.disconnectAllClients();
    return mobileBridge.getStatus();
  });

  server.handle(getPairCodeRpc, async ({ preferredIp }, { paseo }) => {
    capturePaseo(paseo);
    return mobileBridge.ensurePairCode(preferredIp);
  });

  server.handle(refreshPairCodeRpc, async ({ preferredIp }, { paseo }) => {
    capturePaseo(paseo);
    return mobileBridge.refreshPairCode(preferredIp);
  });

  server.handle(revokePairCodeRpc, async (_input, { paseo }) => {
    capturePaseo(paseo);
    await mobileBridge.revokePairCode();
    return { ok: true };
  });

  // Engine Store RPCs & live install log stream
  server.handle(installEngineRpc, async ({ engineId, registry }, { paseo }) => {
    capturePaseo(paseo);
    const res = await engineManager.installEngine(paseo, engineId, {
      registry: registry?.trim() || currentSettings.npmRegistry,
      proxyUrl: currentSettings.proxyUrl,
    });
    if (
      res.ok &&
      engineId === "dsh" &&
      store.getOrderedRoutes().some((r) => r.enabled && r.apiKey.trim())
    ) {
      syncNativeConfigs(store, gateway, ["dsh"]);
    }
    return res;
  });

  server.handle(checkEngineUpdatesRpc, async ({ engineId }, { paseo }) => {
    capturePaseo(paseo);
    return engineManager.checkForUpdates(paseo, {
      registry: currentSettings.npmRegistry,
      engineIds: engineId ? [engineId] : undefined,
      force: true,
    });
  });

  server.handle(updateEnginesRpc, async ({ engineIds, onlyManaged }, { paseo }) => {
    capturePaseo(paseo);
    return engineManager.updateEngines(paseo, {
      registry: currentSettings.npmRegistry,
      proxyUrl: currentSettings.proxyUrl,
      engineIds,
      onlyManaged,
      skipBusy: true,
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
    if (!route) return { ok: false, message: serverText("is.routeNotFound") };
    return {
      ok: true,
      message: serverText("is.setPrimary", {
        name: route.name,
        protocol: route.protocol.toUpperCase(),
      }),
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
      return {
      ok: false,
      latencyMs: 0,
      statusCode: null,
      message: serverText("is.routeNotFound"),
    };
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

  // Global AI Secretary ("大肥鱼") RPCs
  server.handle(getSecretaryStateRpc, async (_input, { paseo }) => {
    capturePaseo(paseo);
    return secretary.getState(paseo);
  });

  server.handle(sendSecretaryPromptRpc, async ({ text, source, interrupt }, { paseo }) => {
    capturePaseo(paseo);
    return secretary.sendPrompt(paseo, { text, source, interrupt });
  });

  server.handle(stopSecretaryRpc, async (_input, { paseo }) => {
    capturePaseo(paseo);
    return secretary.stopActiveTurn(paseo);
  });

  server.handle(stopSecretaryConversationRpc, async ({ agentId, reason }, { paseo }) => {
    capturePaseo(paseo);
    return secretary.stopConversation(paseo, agentId, reason);
  });

  server.handle(resetSecretaryRpc, async (_input, { paseo }) => {
    capturePaseo(paseo);
    return secretary.resetSession(paseo);
  });

  server.handle(saveSecretaryConfigRpc, async (input, { paseo }) => {
    capturePaseo(paseo);
    const prev = secretaryMemoryStore.getConfig();
    const nextProvider = input.provider !== undefined ? input.provider : prev.provider;
    const nextEngineSpec = ENGINE_CATALOG.find((item) => item.id === nextProvider);
    const normalizedPatch = { ...input };
    if (
      nextEngineSpec &&
      !nextEngineSpec.supportsGatewayEnv &&
      (normalizedPatch.routeTarget ?? prev.routeTarget).startsWith("route:")
    ) {
      normalizedPatch.routeTarget = ROUTE_TARGET_DIRECT;
    }

    secretaryMemoryStore.updateConfig(normalizedPatch);
    const next = secretaryMemoryStore.getConfig();
    const engineOrRouteChanged =
      next.provider !== prev.provider ||
      next.routeTarget !== prev.routeTarget ||
      next.model !== prev.model;

    let recreated = false;
    if (engineOrRouteChanged && prev.secretaryAgentId) {
      await secretary.resetSession(paseo);
      recreated = true;
    }
    return {
      ok: true,
      config: toSecretaryConfigView(secretaryMemoryStore.getConfig()),
      recreated,
      message: recreated
        ? serverText("is.secretarySwitched")
        : serverText("is.secretarySaved"),
    };
  });

  server.handle(saveSecretaryProfileRpc, async (input) => {
    const profile = secretaryMemoryStore.updateProfile(input);
    return { ok: true, profile };
  });

  server.handle(upsertSecretaryMemoryRpc, async (input) => {
    const memory = secretaryMemoryStore.upsertMemory(input);
    return { ok: true, memory };
  });

  server.handle(deleteSecretaryMemoryRpc, async ({ id }) => {
    return { ok: secretaryMemoryStore.deleteMemory(id) };
  });

  server.handle(transcribeSecretaryAudioRpc, async ({ pcm16Base64, sampleRate }, { paseo }) => {
    capturePaseo(paseo);
    const overview = await secretary.buildGlobalOverview(paseo).catch(() => []);
    const workspaceNames = [...new Set(overview.map((c) => c.workspaceName))];
    return transcribeSecretaryAudio(
      { pcm16Base64, sampleRate, workspaceNames },
      secretaryMemoryStore.getConfig(),
      secretaryMemoryStore.getProfile(),
      store,
    );
  });

  return async () => {
    clearAutoUpdateTimers();
    stopSettingsSub();
    engineManager.dispose();
    await mobileBridge.stop();
    await gateway.stop();
  };
}
