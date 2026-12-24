import { useCallback, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useRpc, useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  MODEL_PRESETS,
  activateRouteRpc,
  clearGatewayLogsRpc,
  deleteMcpRpc,
  deleteRouteRpc,
  getHubSnapshotRpc,
  reorderRouteRpc,
  resetCircuitRpc,
  savePromptRpc,
  syncConfigsRpc,
  testRouteRpc,
  upsertMcpRpc,
  upsertRouteRpc,
  type GlobalMcpServer,
  type ModelMappingRule,
  type ModelPreset,
  type ModelRouteView,
  type RouteProtocol,
  type RouteSourceCategory,
} from "../shared/contracts.js";
import { useHubStyles } from "./styles.js";
import { hubMessages } from "./messages.js";
import { useHubLocale } from "./use-hub-locale.js";
import { PRESET_TEXT_KEYS } from "./catalog-i18n.js";

type RouteSubTab = "routes" | "mcp" | "logs";

interface RouteDraft {
  id?: string;
  name: string;
  protocol: RouteProtocol;
  sourceCategory: RouteSourceCategory;
  baseUrl: string;
  model: string;
  modelsText: string;
  opusModel: string;
  sonnetModel: string;
  haikuModel: string;
  mappingRulesText: string;
  customHeadersText: string;
  timeoutSec: string;
  forceModelRewrite: boolean;
  apiKey: string;
  enabled: boolean;
  setActive: boolean;
}

interface McpDraft {
  id: string;
  name: string;
  transport: "http" | "stdio";
  url: string;
  command: string;
  argsText: string;
  enabled: boolean;
}

function parseModelsText(defaultModel: string, raw: string): string[] {
  const parts = raw
    .split(/[,\n\r]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const set = new Set<string>([defaultModel.trim(), ...parts].filter(Boolean));
  return [...set];
}

function parseMappingRulesText(raw: string): ModelMappingRule[] {
  const rules: ModelMappingRule[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = /^(.+?)(?:=>|->|=)(.+)$/.exec(trimmed);
    if (!match) continue;
    const sourcePattern = match[1]!.trim();
    const targetModel = match[2]!.trim();
    if (sourcePattern && targetModel) {
      rules.push({ sourcePattern, targetModel });
    }
  }
  return rules;
}

function formatMappingRules(rules: readonly ModelMappingRule[]): string {
  return rules.map((r) => `${r.sourcePattern} => ${r.targetModel}`).join("\n");
}

function parseHeadersText(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key && val) out[key] = val;
  }
  return out;
}

function formatHeaders(headers: Record<string, string>): string {
  return Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

/**
 * Screen 2: API & Model Router (full cc-switch V2) — manages official/third-party API routes,
 * collapsible Advanced controls (multi-model list, Opus/Sonnet/Haiku & wildcard model mapping,
 * custom headers, timeout, circuit breaker), live request logs, and Global MCP & System Prompt.
 */
export function RoutesScreen({ theme, layout, host }: PluginScreenProps) {
  const toast = useToast();
  const { t, locale } = useTranslation(hubMessages);
  useHubLocale(locale);
  const queryClient = useQueryClient();
  const [subTab, setSubTab] = useState<RouteSubTab>("routes");
  const [routeModalOpen, setRouteModalOpen] = useState(false);
  const [advancedExpanded, setAdvancedExpanded] = useState(false);
  const [routeDraft, setRouteDraft] = useState<RouteDraft>({
    name: "",
    protocol: "openai",
    sourceCategory: "vendor",
    baseUrl: "",
    model: "",
    modelsText: "",
    opusModel: "",
    sonnetModel: "",
    haikuModel: "",
    mappingRulesText: "",
    customHeadersText: "",
    timeoutSec: "120",
    forceModelRewrite: true,
    apiKey: "",
    enabled: true,
    setActive: true,
  });

  const [mcpModalOpen, setMcpModalOpen] = useState(false);
  const [mcpDraft, setMcpDraft] = useState<McpDraft>({
    id: "",
    name: "",
    transport: "http",
    url: "",
    command: "",
    argsText: "",
    enabled: true,
  });
  const [promptDraft, setPromptDraft] = useState<string | null>(null);

  const getSnapshot = useRpc(getHubSnapshotRpc);
  const upsertRoute = useRpc(upsertRouteRpc);
  const deleteRoute = useRpc(deleteRouteRpc);
  const activateRoute = useRpc(activateRouteRpc);
  const reorderRoute = useRpc(reorderRouteRpc);
  const resetCircuit = useRpc(resetCircuitRpc);
  const testRoute = useRpc(testRouteRpc);
  const clearGatewayLogs = useRpc(clearGatewayLogsRpc);
  const upsertMcp = useRpc(upsertMcpRpc);
  const deleteMcp = useRpc(deleteMcpRpc);
  const savePrompt = useRpc(savePromptRpc);
  const syncConfigs = useRpc(syncConfigsRpc);

  const queryKey = useMemo(() => ["cn-engine-hub", "snapshot", host.id], [host.id]);
  const snapshotQuery = useQuery({
    queryKey,
    queryFn: () => getSnapshot({ refreshVersions: false }),
  });

  const refreshAll = useCallback(async () => {
    const fresh = await getSnapshot({ refreshVersions: false });
    queryClient.setQueryData(queryKey, fresh);
    void queryClient.invalidateQueries({ queryKey: ["cn-engine-hub", "composer-options"] });
  }, [getSnapshot, queryClient, queryKey]);

  const saveRouteMutation = useMutation({
    mutationFn: () => {
      const parsedTimeout = Number.parseInt(routeDraft.timeoutSec.trim(), 10);
      const timeoutMs =
        Number.isFinite(parsedTimeout) && parsedTimeout >= 5 && parsedTimeout <= 600
          ? parsedTimeout * 1000
          : 120_000;
      return upsertRoute({
        id: routeDraft.id,
        name: routeDraft.name,
        protocol: routeDraft.protocol,
        sourceCategory: routeDraft.sourceCategory,
        baseUrl: routeDraft.baseUrl,
        model: routeDraft.model,
        models: parseModelsText(routeDraft.model, routeDraft.modelsText),
        tierMapping: {
          opus: routeDraft.opusModel.trim(),
          sonnet: routeDraft.sonnetModel.trim(),
          haiku: routeDraft.haikuModel.trim(),
        },
        modelMappings: parseMappingRulesText(routeDraft.mappingRulesText),
        customHeaders: parseHeadersText(routeDraft.customHeadersText),
        timeoutMs,
        forceModelRewrite: routeDraft.forceModelRewrite,
        apiKey: routeDraft.apiKey,
        enabled: routeDraft.enabled,
        setActive: routeDraft.setActive,
      });
    },
    onSuccess: () => {
      setRouteModalOpen(false);
      toast.show(t("routes.savedRoute"), { variant: "success" });
      void refreshAll();
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const deleteRouteMutation = useMutation({
    mutationFn: (id: string) => deleteRoute({ id }),
    onSuccess: () => {
      toast.show(t("routes.routeDeleted"), { variant: "info" });
      void refreshAll();
    },
  });

  const activateRouteMutation = useMutation({
    mutationFn: (id: string) => activateRoute({ id }),
    onSuccess: (res) => {
      toast.show(res.message, { variant: res.ok ? "success" : "error" });
      void refreshAll();
    },
  });

  const reorderRouteMutation = useMutation({
    mutationFn: (vars: { id: string; direction: "up" | "down" }) => reorderRoute(vars),
    onSuccess: () => void refreshAll(),
  });

  const resetCircuitMutation = useMutation({
    mutationFn: (id: string) => resetCircuit({ id }),
    onSuccess: () => {
      toast.show(t("routes.circuitReset"), { variant: "success" });
      void refreshAll();
    },
  });

  const testRouteMutation = useMutation({
    mutationFn: (id: string) => testRoute({ id }),
    onSuccess: (res) => {
      toast.show(res.message, { variant: res.ok ? "success" : "error" });
      void refreshAll();
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const clearLogsMutation = useMutation({
    mutationFn: () => clearGatewayLogs({}),
    onSuccess: () => {
      toast.show(t("routes.logsCleared"), { variant: "info" });
      void refreshAll();
    },
  });

  const syncMutation = useMutation({
    mutationFn: () => syncConfigs({}),
    onSuccess: (res) => {
      toast.show(res.summary, { variant: res.ok ? "success" : "warning" });
      void refreshAll();
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const saveMcpMutation = useMutation({
    mutationFn: () => {
      const id = mcpDraft.id.trim() || `mcp_${Date.now().toString(36)}`;
      const args = mcpDraft.argsText
        .trim()
        .split(/\s+/)
        .filter((s) => s.length > 0);
      return upsertMcp({
        id,
        name: mcpDraft.name.trim() || id,
        transport: mcpDraft.transport,
        url: mcpDraft.transport === "http" ? mcpDraft.url.trim() : undefined,
        command: mcpDraft.transport === "stdio" ? mcpDraft.command.trim() : undefined,
        args: mcpDraft.transport === "stdio" ? args : [],
        headers: {},
        env: {},
        enabled: mcpDraft.enabled,
      });
    },
    onSuccess: () => {
      setMcpModalOpen(false);
      toast.show(t("routes.mcpSaved"), { variant: "success" });
      void refreshAll();
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const toggleMcpMutation = useMutation({
    mutationFn: (srv: GlobalMcpServer) => upsertMcp({ ...srv, enabled: !srv.enabled }),
    onSuccess: () => void refreshAll(),
  });

  const deleteMcpMutation = useMutation({
    mutationFn: (id: string) => deleteMcp({ id }),
    onSuccess: () => {
      toast.show(t("routes.mcpRemoved"), { variant: "info" });
      void refreshAll();
    },
  });

  const savePromptMutation = useMutation({
    mutationFn: (globalSystemPrompt: string) => savePrompt({ globalSystemPrompt }),
    onSuccess: () => {
      toast.show(t("routes.promptSaved"), { variant: "success" });
      void refreshAll();
    },
  });

  const openPresetModal = useCallback((preset: ModelPreset) => {
    setAdvancedExpanded(false);
    setRouteDraft({
      name: PRESET_TEXT_KEYS[preset.id]
        ? t(PRESET_TEXT_KEYS[preset.id].name as never)
        : preset.name,
      protocol: preset.protocol,
      sourceCategory: preset.sourceCategory,
      baseUrl: preset.baseUrl,
      model: preset.defaultModel,
      modelsText: preset.models.join(", "),
      opusModel: preset.tierMapping?.opus ?? "",
      sonnetModel: preset.tierMapping?.sonnet ?? "",
      haikuModel: preset.tierMapping?.haiku ?? "",
      mappingRulesText: "",
      customHeadersText: "",
      timeoutSec: "120",
      forceModelRewrite: true,
      apiKey: "",
      enabled: true,
      setActive: true,
    });
    setRouteModalOpen(true);
  }, [t]);

  const openEditRouteModal = useCallback((route: ModelRouteView) => {
    const hasAdvanced =
      route.models.length > 1 ||
      route.modelMappings.length > 0 ||
      Boolean(route.tierMapping.opus || route.tierMapping.sonnet || route.tierMapping.haiku) ||
      Object.keys(route.customHeaders).length > 0;
    setAdvancedExpanded(hasAdvanced);
    setRouteDraft({
      id: route.id,
      name: route.name,
      protocol: route.protocol,
      sourceCategory: route.sourceCategory,
      baseUrl: route.baseUrl,
      model: route.model,
      modelsText: route.models.join(", "),
      opusModel: route.tierMapping.opus,
      sonnetModel: route.tierMapping.sonnet,
      haikuModel: route.tierMapping.haiku,
      mappingRulesText: formatMappingRules(route.modelMappings),
      customHeadersText: formatHeaders(route.customHeaders),
      timeoutSec: String(Math.round(route.timeoutMs / 1000)),
      forceModelRewrite: route.forceModelRewrite,
      apiKey: "",
      enabled: route.enabled,
      setActive: false,
    });
    setRouteModalOpen(true);
  }, []);

  const openNewMcpModal = useCallback(() => {
    setMcpDraft({
      id: "",
      name: "",
      transport: "http",
      url: "https://",
      command: "",
      argsText: "",
      enabled: true,
    });
    setMcpModalOpen(true);
  }, []);

  const handleCopy = useCallback(
    (text: string, label: string) => {
      void copyText(text).then(
        () => toast.show(t("routes.copied", { label }), { variant: "success" }),
        () => toast.error(t("routes.copyFailed")),
      );
    },
    [t, toast],
  );

  const data = snapshotQuery.data;
  const effectivePrompt = promptDraft ?? data?.globalSystemPrompt ?? "";
  const styles = useHubStyles(theme, layout.compact);

  return (
    <View style={styles.root}>
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.headerTextWrap}>
          <Text style={styles.title}>{t("routes.title")}</Text>
          <Text style={styles.subtitle}>{t("routes.subtitle")}</Text>
        </View>
        <View style={styles.rowInline}>
          <Pressable
            accessibilityRole="button"
            style={styles.secondaryBtn}
            onPress={() => void refreshAll()}
          >
            <Icon name="RefreshCw" size={14} color={theme.colors.foreground} />
            <Text style={styles.secondaryBtnText}>{t("routes.refresh")}</Text>
          </Pressable>
        </View>
      </View>

      {/* Sub-tabs */}
      <View style={styles.tabBar}>
        <SubTabChip
          active={subTab === "routes"}
          icon="Route"
          label={t("routes.tabRoutes", { count: data?.routes.length ?? 0 })}
          theme={theme}
          styles={styles}
          onPress={() => setSubTab("routes")}
        />
        <SubTabChip
          active={subTab === "mcp"}
          icon="Plug"
          label={t("routes.tabMcp", { count: data?.mcpServers.length ?? 0 })}
          theme={theme}
          styles={styles}
          onPress={() => setSubTab("mcp")}
        />
        <SubTabChip
          active={subTab === "logs"}
          icon="Activity"
          label={t("routes.tabLogs", { count: data?.recentLogs.length ?? 0 })}
          theme={theme}
          styles={styles}
          onPress={() => setSubTab("logs")}
        />
      </View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        {snapshotQuery.isLoading ? (
          <Text style={styles.mutedText}>{t("routes.loading")}</Text>
        ) : snapshotQuery.isError ? (
          <Text style={styles.dangerText}>
            {t("routes.loadFailed", {
              error:
                snapshotQuery.error instanceof Error
                  ? snapshotQuery.error.message
                  : t("routes.unknownError"),
            })}
          </Text>
        ) : data ? (
          <>
            {/* ============================================================
                SUB-TAB 1: API Routes & Models
               ============================================================ */}
            {subTab === "routes" ? (
              <View style={styles.sectionStack}>
                {/* Gateway Overview */}
                <View style={styles.card}>
                  <View style={styles.rowBetween}>
                    <View style={styles.rowInline}>
                      <Icon
                        name="Server"
                        size={16}
                        color={
                          data.gateway.running
                            ? theme.colors.statusSuccess
                            : theme.colors.statusWarning
                        }
                      />
                      <Text style={styles.cardTitle}>
                        {t("routes.gatewayTitle")}{" "}
                        {data.gateway.running
                          ? t("routes.running", { port: data.gateway.port })
                          : t("routes.notRunning")}
                      </Text>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      style={styles.primaryBtn}
                      disabled={syncMutation.isPending}
                      onPress={() => syncMutation.mutate()}
                    >
                      <Icon name="Zap" size={14} color={theme.colors.accentForeground} />
                      <Text style={styles.primaryBtnText}>
                        {syncMutation.isPending ? t("routes.syncing") : t("routes.syncToNative")}
                      </Text>
                    </Pressable>
                  </View>

                  <Text style={styles.mutedSmall}>
                    {t("routes.gatewayStats", {
                      total: data.gateway.totalRequests,
                      translated: data.gateway.translatedRequests,
                      failover: data.gateway.failoverCount,
                      errors: data.gateway.errorCount,
                    })}
                  </Text>

                  <View style={styles.endpointRow}>
                    <Text style={styles.codeText} numberOfLines={1}>
                      OpenAI: {data.gateway.openaiBaseUrl}
                    </Text>
                    <Pressable
                      onPress={() => handleCopy(data.gateway.openaiBaseUrl, t("routes.openaiGateway"))}
                    >
                      <Text style={styles.linkText}>{t("routes.copy")}</Text>
                    </Pressable>
                  </View>
                  <View style={styles.endpointRow}>
                    <Text style={styles.codeText} numberOfLines={1}>
                      Claude: {data.gateway.anthropicBaseUrl}
                    </Text>
                    <Pressable
                      onPress={() => handleCopy(data.gateway.anthropicBaseUrl, t("routes.claudeGateway"))}
                    >
                      <Text style={styles.linkText}>{t("routes.copy")}</Text>
                    </Pressable>
                  </View>

                  {data.lastSyncSummary ? (
                    <Text style={styles.successSmall}>{data.lastSyncSummary}</Text>
                  ) : null}
                  {data.gateway.lastError ? (
                    <Text style={styles.dangerSmall}>
                      {t("routes.lastAlert", { error: data.gateway.lastError })}
                    </Text>
                  ) : null}
                </View>

                {/* Native main-selector integration hint (no global CLI hijack!) */}
                <View style={styles.card}>
                  <Text style={styles.cardTitle}>{t("routes.integrationTitle")}</Text>
                  <Text style={styles.mutedSmall}>{t("routes.integrationBody")}</Text>
                </View>

                {/* Presets */}
                <View style={styles.card}>
                  <Text style={styles.cardTitle}>{t("routes.presetsTitle")}</Text>
                  <Text style={styles.mutedSmall}>{t("routes.presetsBody")}</Text>
                  <View style={styles.chipWrap}>
                    {MODEL_PRESETS.map((preset) => (
                      <Pressable
                        key={preset.id}
                        accessibilityRole="button"
                        style={styles.presetChip}
                        onPress={() => openPresetModal(preset)}
                      >
                        <Icon name="Plus" size={13} color={theme.colors.accent} />
                        <Text style={styles.presetChipText}>
                          {PRESET_TEXT_KEYS[preset.id]
                            ? t(PRESET_TEXT_KEYS[preset.id].name as never)
                            : preset.name}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                {/* Configured Routes List */}
                <View style={styles.sectionStack}>
                  <Text style={styles.sectionHeading}>
                    {t("routes.routesHeading", { count: data.routes.length })}
                  </Text>
                  {data.routes.length === 0 ? (
                    <View style={styles.card}>
                      <Text style={styles.mutedText}>{t("routes.routesEmpty")}</Text>
                    </View>
                  ) : (
                    data.routes.map((route) => {
                      const isPrimary =
                        (route.protocol === "openai" && data.activeOpenaiRouteId === route.id) ||
                        (route.protocol === "anthropic" &&
                          data.activeAnthropicRouteId === route.id);
                      const isCircuitOpen = route.circuitOpenUntil !== null;
                      const tierSummary = [
                        route.tierMapping.opus ? `Opus→${route.tierMapping.opus}` : "",
                        route.tierMapping.sonnet ? `Sonnet→${route.tierMapping.sonnet}` : "",
                        route.tierMapping.haiku ? `Haiku→${route.tierMapping.haiku}` : "",
                      ]
                        .filter(Boolean)
                        .join(" · ");

                      return (
                        <View key={route.id} style={styles.card}>
                          <View style={styles.rowBetween}>
                            <View style={styles.headerTextWrap}>
                              <View style={styles.rowInline}>
                                <Text style={styles.cardTitle}>{route.name}</Text>
                                <View style={styles.protoBadge}>
                                  <Text style={styles.protoBadgeText}>
                                    {route.sourceCategory === "relay"
                                      ? t("routes.relayCategory")
                                      : t("routes.vendorCategory")}
                                  </Text>
                                </View>
                                <View style={styles.protoBadge}>
                                  <Text style={styles.protoBadgeText}>
                                    {route.protocol.toUpperCase()}
                                  </Text>
                                </View>
                                {isPrimary ? (
                                  <View style={styles.primaryBadge}>
                                    <Text style={styles.primaryBadgeText}>{t("routes.primaryRoute")}</Text>
                                  </View>
                                ) : null}
                                {isCircuitOpen ? (
                                  <View style={styles.warningBadge}>
                                    <Text style={styles.warningBadgeText}>{t("routes.circuitOpen")}</Text>
                                  </View>
                                ) : null}
                              </View>
                              <Text style={styles.codeText} numberOfLines={1}>
                                {route.baseUrl}
                              </Text>
                              <Text style={styles.mutedSmall}>
                                {t("routes.modelsAvailable", {
                                  count: route.models.length,
                                  models: route.models.join(" / "),
                                })}
                              </Text>
                              {tierSummary ? (
                                <Text style={styles.mutedSmall}>
                                  {t("routes.tierMapping", { summary: tierSummary })}
                                </Text>
                              ) : null}
                              {route.modelMappings.length > 0 ? (
                                <Text style={styles.mutedSmall}>
                                  {t("routes.customMappings", { count: route.modelMappings.length })}
                                </Text>
                              ) : null}
                              <Text style={styles.mutedSmall}>
                                Key: {route.hasApiKey ? route.apiKeyMasked : t("routes.keyMissing")}
                                {route.lastLatencyMs !== null
                                  ? ` · ${t("routes.latency", { ms: route.lastLatencyMs })}`
                                  : ""}
                                {route.lastCheckMessage ? ` · ${route.lastCheckMessage}` : ""}
                              </Text>
                            </View>
                          </View>

                          <View style={styles.actionRow}>
                            {!isPrimary ? (
                              <Pressable
                                accessibilityRole="button"
                                style={styles.primaryBtn}
                                onPress={() => activateRouteMutation.mutate(route.id)}
                              >
                                <Text style={styles.primaryBtnText}>{t("routes.setPrimary")}</Text>
                              </Pressable>
                            ) : null}
                            {isCircuitOpen ? (
                              <Pressable
                                accessibilityRole="button"
                                style={styles.secondaryBtn}
                                onPress={() => resetCircuitMutation.mutate(route.id)}
                              >
                                <Text style={styles.secondaryBtnText}>{t("routes.resetCircuit")}</Text>
                              </Pressable>
                            ) : null}
                            <Pressable
                              accessibilityRole="button"
                              style={styles.secondaryBtn}
                              disabled={testRouteMutation.isPending}
                              onPress={() => testRouteMutation.mutate(route.id)}
                            >
                              <Text style={styles.secondaryBtnText}>{t("routes.testLatency")}</Text>
                            </Pressable>
                            <Pressable
                              accessibilityRole="button"
                              style={styles.secondaryBtn}
                              onPress={() => openEditRouteModal(route)}
                            >
                              <Text style={styles.secondaryBtnText}>{t("routes.editRoute")}</Text>
                            </Pressable>
                            <Pressable
                              accessibilityRole="button"
                              style={styles.secondaryBtn}
                              onPress={() =>
                                reorderRouteMutation.mutate({ id: route.id, direction: "up" })
                              }
                            >
                              <Text style={styles.secondaryBtnText}>{t("routes.moveUp")}</Text>
                            </Pressable>
                            <Pressable
                              accessibilityRole="button"
                              style={styles.secondaryBtn}
                              onPress={() =>
                                reorderRouteMutation.mutate({ id: route.id, direction: "down" })
                              }
                            >
                              <Text style={styles.secondaryBtnText}>{t("routes.moveDown")}</Text>
                            </Pressable>
                            <Pressable
                              accessibilityRole="button"
                              style={styles.dangerBtn}
                              onPress={() => deleteRouteMutation.mutate(route.id)}
                            >
                              <Text style={styles.dangerBtnText}>{t("routes.delete")}</Text>
                            </Pressable>
                          </View>
                        </View>
                      );
                    })
                  )}
                </View>
              </View>
            ) : null}

            {/* ============================================================
                SUB-TAB 2: Global MCP & System Prompt
               ============================================================ */}
            {subTab === "mcp" ? (
              <View style={styles.sectionStack}>
                <View style={styles.card}>
                  <View style={styles.rowBetween}>
                    <View style={styles.headerTextWrap}>
                      <Text style={styles.cardTitle}>{t("routes.mcpTitle")}</Text>
                      <Text style={styles.mutedSmall}>{t("routes.mcpBody")}</Text>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      style={styles.primaryBtn}
                      onPress={openNewMcpModal}
                    >
                      <Icon name="Plus" size={14} color={theme.colors.accentForeground} />
                      <Text style={styles.primaryBtnText}>{t("routes.addMcp")}</Text>
                    </Pressable>
                  </View>

                  {data.mcpServers.length === 0 ? (
                    <Text style={styles.mutedText}>{t("routes.noMcp")}</Text>
                  ) : (
                    data.mcpServers.map((srv) => (
                      <View key={srv.id} style={styles.subItem}>
                        <View style={styles.rowBetween}>
                          <View style={styles.headerTextWrap}>
                            <Text style={styles.cardTitle}>
                              {srv.name} ({srv.transport.toUpperCase()})
                            </Text>
                            <Text style={styles.codeText} numberOfLines={1}>
                              {srv.transport === "http"
                                ? srv.url
                                : `${srv.command ?? ""} ${srv.args.join(" ")}`}
                            </Text>
                          </View>
                          <View style={styles.rowInline}>
                            <Pressable
                              accessibilityRole="button"
                              style={styles.secondaryBtn}
                              onPress={() => toggleMcpMutation.mutate(srv)}
                            >
                              <Text style={styles.secondaryBtnText}>
                                {srv.enabled ? t("routes.enabled") : t("routes.disabled")}
                              </Text>
                            </Pressable>
                            <Pressable
                              accessibilityRole="button"
                              style={styles.dangerBtn}
                              onPress={() => deleteMcpMutation.mutate(srv.id)}
                            >
                              <Text style={styles.dangerBtnText}>{t("routes.delete")}</Text>
                            </Pressable>
                          </View>
                        </View>
                      </View>
                    ))
                  )}
                </View>

                <View style={styles.card}>
                  <Text style={styles.cardTitle}>{t("routes.promptTitle")}</Text>
                  <Text style={styles.mutedSmall}>{t("routes.promptBody")}</Text>
                  <TextInput
                    style={styles.textArea}
                    multiline
                    value={effectivePrompt}
                    onChangeText={setPromptDraft}
                    placeholder={t("routes.promptPlaceholder")}
                    placeholderTextColor={theme.colors.foregroundMuted}
                  />
                  <View style={styles.actionRow}>
                    <Pressable
                      accessibilityRole="button"
                      style={styles.primaryBtn}
                      disabled={savePromptMutation.isPending}
                      onPress={() => savePromptMutation.mutate(effectivePrompt)}
                    >
                      <Text style={styles.primaryBtnText}>
                        {savePromptMutation.isPending ? t("routes.saving") : t("routes.savePrompt")}
                      </Text>
                    </Pressable>
                  </View>
                </View>
              </View>
            ) : null}

            {/* ============================================================
                SUB-TAB 3: Live Gateway Request Logs
               ============================================================ */}
            {subTab === "logs" ? (
              <View style={styles.sectionStack}>
                <View style={styles.card}>
                  <View style={styles.rowBetween}>
                    <View style={styles.headerTextWrap}>
                      <Text style={styles.cardTitle}>{t("routes.logsTitle")}</Text>
                      <Text style={styles.mutedSmall}>{t("routes.logsBody")}</Text>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      style={styles.secondaryBtn}
                      onPress={() => clearLogsMutation.mutate()}
                    >
                      <Text style={styles.secondaryBtnText}>{t("routes.clearLogs")}</Text>
                    </Pressable>
                  </View>

                  {data.recentLogs.length === 0 ? (
                    <Text style={styles.mutedText}>{t("routes.logsEmpty")}</Text>
                  ) : (
                    data.recentLogs.map((entry) => (
                      <View key={entry.id} style={styles.subItem}>
                        <View style={styles.rowInline}>
                          <Text style={styles.codeText}>{formatTime(entry.timestamp)}</Text>
                          <Text style={styles.cardTitle}>{entry.routeName}</Text>
                          <View style={styles.protoBadge}>
                            <Text style={styles.protoBadgeText}>
                              {entry.translated
                                ? `${entry.incomingProtocol.toUpperCase()}→${entry.upstreamProtocol.toUpperCase()}`
                                : t("routes.passthrough", { protocol: entry.upstreamProtocol.toUpperCase() })}
                            </Text>
                          </View>
                          {entry.failover ? (
                            <View style={styles.warningBadge}>
                              <Text style={styles.warningBadgeText}>{t("routes.failover")}</Text>
                            </View>
                          ) : null}
                          <Text style={entry.error ? styles.dangerSmall : styles.successSmall}>
                            {entry.statusCode ? `HTTP ${entry.statusCode}` : t("routes.networkError")} ·{" "}
                            {entry.latencyMs}ms
                          </Text>
                        </View>
                        <Text style={styles.codeText}>
                          {t("routes.modelMapping", {
                            from: entry.requestedModel,
                            to: entry.resolvedModel,
                          })}
                        </Text>
                        {entry.error ? (
                          <Text style={styles.dangerSmall}>
                            {t("routes.errorLabel", { error: entry.error })}
                          </Text>
                        ) : null}
                      </View>
                    ))
                  )}
                </View>
              </View>
            ) : null}
          </>
        ) : null}
      </ScrollView>

      {/* Modal: Add / Edit Route with Collapsible Advanced Panel */}
      <Modal
        title={routeDraft.id ? t("routes.editTitle") : t("routes.addTitle")}
        open={routeModalOpen}
        onOpenChange={setRouteModalOpen}
      >
        <Modal.Content>
          <View style={styles.formStack}>
            <Text style={styles.fieldLabel}>{t("routes.channelName")}</Text>
            <TextInput
              style={styles.input}
              value={routeDraft.name}
              onChangeText={(name) => setRouteDraft((d) => ({ ...d, name }))}
              placeholder={t("routes.channelNamePlaceholder")}
              placeholderTextColor={theme.colors.foregroundMuted}
            />

            <Text style={styles.fieldLabel}>{t("routes.sourceCategoryLabel")}</Text>
            <View style={styles.rowInline}>
              {(["vendor", "relay"] as const).map((cat) => (
                <Pressable
                  key={cat}
                  style={[
                    styles.toggleChip,
                    routeDraft.sourceCategory === cat && styles.toggleChipActive,
                  ]}
                  onPress={() => setRouteDraft((d) => ({ ...d, sourceCategory: cat }))}
                >
                  <Text
                    style={[
                      styles.toggleChipText,
                      routeDraft.sourceCategory === cat && styles.toggleChipTextActive,
                    ]}
                  >
                    {cat === "vendor"
                      ? t("routes.sourceVendorLabel")
                      : t("routes.sourceRelayLabel")}
                  </Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.fieldLabel}>{t("routes.protocolLabel")}</Text>
            <View style={styles.rowInline}>
              {(["openai", "anthropic"] as const).map((proto) => (
                <Pressable
                  key={proto}
                  style={[
                    styles.toggleChip,
                    routeDraft.protocol === proto && styles.toggleChipActive,
                  ]}
                  onPress={() => setRouteDraft((d) => ({ ...d, protocol: proto }))}
                >
                  <Text
                    style={[
                      styles.toggleChipText,
                      routeDraft.protocol === proto && styles.toggleChipTextActive,
                    ]}
                  >
                    {proto === "openai"
                      ? t("routes.protocolOpenAi")
                      : t("routes.protocolAnthropic")}
                  </Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.fieldLabel}>API Base URL</Text>
            <TextInput
              style={styles.input}
              value={routeDraft.baseUrl}
              onChangeText={(baseUrl) => setRouteDraft((d) => ({ ...d, baseUrl }))}
              placeholder="https://api.deepseek.com/v1"
              placeholderTextColor={theme.colors.foregroundMuted}
              autoCapitalize="none"
            />

            <Text style={styles.fieldLabel}>{t("routes.defaultModelLabel")}</Text>
            <TextInput
              style={styles.input}
              value={routeDraft.model}
              onChangeText={(model) => setRouteDraft((d) => ({ ...d, model }))}
              placeholder="deepseek-chat"
              placeholderTextColor={theme.colors.foregroundMuted}
              autoCapitalize="none"
            />

            <Text style={styles.fieldLabel}>
              API Key {routeDraft.id ? t("routes.apiKeyKeep") : ""}
            </Text>
            <TextInput
              style={styles.input}
              value={routeDraft.apiKey}
              onChangeText={(apiKey) => setRouteDraft((d) => ({ ...d, apiKey }))}
              placeholder="sk-..."
              placeholderTextColor={theme.colors.foregroundMuted}
              secureTextEntry
              autoCapitalize="none"
            />

            {/* Collapsible Advanced cc-switch Section */}
            <Pressable
              accessibilityRole="button"
              style={styles.advancedToggle}
              onPress={() => setAdvancedExpanded((v) => !v)}
            >
              <View style={styles.rowInline}>
                <Icon name="SlidersHorizontal" size={14} color={theme.colors.accent} />
                <Text style={styles.cardTitle}>{t("routes.advancedTitle")}</Text>
              </View>
              <Text style={styles.linkText}>
                {advancedExpanded ? t("routes.collapse") : t("routes.expand")}
              </Text>
            </Pressable>

            {advancedExpanded ? (
              <View style={styles.advancedBox}>
                <Text style={styles.fieldLabel}>{t("routes.modelsListLabel")}</Text>
                <TextInput
                  style={styles.input}
                  value={routeDraft.modelsText}
                  onChangeText={(modelsText) => setRouteDraft((d) => ({ ...d, modelsText }))}
                  placeholder="deepseek-chat, deepseek-reasoner"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  autoCapitalize="none"
                />

                <Text style={styles.fieldLabel}>{t("routes.tierMappingLabel")}</Text>
                <Text style={styles.mutedSmall}>{t("routes.opusLabel")}</Text>
                <TextInput
                  style={styles.input}
                  value={routeDraft.opusModel}
                  onChangeText={(opusModel) => setRouteDraft((d) => ({ ...d, opusModel }))}
                  placeholder={t("routes.opusPlaceholder")}
                  placeholderTextColor={theme.colors.foregroundMuted}
                  autoCapitalize="none"
                />
                <Text style={styles.mutedSmall}>{t("routes.sonnetLabel")}</Text>
                <TextInput
                  style={styles.input}
                  value={routeDraft.sonnetModel}
                  onChangeText={(sonnetModel) => setRouteDraft((d) => ({ ...d, sonnetModel }))}
                  placeholder={t("routes.sonnetPlaceholder")}
                  placeholderTextColor={theme.colors.foregroundMuted}
                  autoCapitalize="none"
                />
                <Text style={styles.mutedSmall}>{t("routes.haikuLabel")}</Text>
                <TextInput
                  style={styles.input}
                  value={routeDraft.haikuModel}
                  onChangeText={(haikuModel) => setRouteDraft((d) => ({ ...d, haikuModel }))}
                  placeholder={t("routes.haikuPlaceholder")}
                  placeholderTextColor={theme.colors.foregroundMuted}
                  autoCapitalize="none"
                />

                <Text style={styles.fieldLabel}>{t("routes.wildcardLabel")}</Text>
                <TextInput
                  style={styles.textArea}
                  multiline
                  value={routeDraft.mappingRulesText}
                  onChangeText={(mappingRulesText) =>
                    setRouteDraft((d) => ({ ...d, mappingRulesText }))
                  }
                  placeholder={"claude-opus-* => deepseek-reasoner\ngpt-5* => qwen3-coder-plus"}
                  placeholderTextColor={theme.colors.foregroundMuted}
                  autoCapitalize="none"
                />

                <Text style={styles.fieldLabel}>{t("routes.fallbackPolicyLabel")}</Text>
                <Pressable
                  accessibilityRole="button"
                  style={[
                    styles.toggleChip,
                    routeDraft.forceModelRewrite && styles.toggleChipActive,
                  ]}
                  onPress={() =>
                    setRouteDraft((d) => ({ ...d, forceModelRewrite: !d.forceModelRewrite }))
                  }
                >
                  <Text
                    style={[
                      styles.toggleChipText,
                      routeDraft.forceModelRewrite && styles.toggleChipTextActive,
                    ]}
                  >
                    {routeDraft.forceModelRewrite
                      ? t("routes.fallbackOn")
                      : t("routes.fallbackOff")}
                  </Text>
                </Pressable>

                <Text style={styles.fieldLabel}>{t("routes.timeoutLabel")}</Text>
                <TextInput
                  style={styles.input}
                  value={routeDraft.timeoutSec}
                  onChangeText={(timeoutSec) => setRouteDraft((d) => ({ ...d, timeoutSec }))}
                  placeholder="120"
                  placeholderTextColor={theme.colors.foregroundMuted}
                />

                <Text style={styles.fieldLabel}>{t("routes.customHeadersLabel")}</Text>
                <TextInput
                  style={styles.textArea}
                  multiline
                  value={routeDraft.customHeadersText}
                  onChangeText={(customHeadersText) =>
                    setRouteDraft((d) => ({ ...d, customHeadersText }))
                  }
                  placeholder={"HTTP-Referer: https://yourbrand.cn\nX-Title: MyAI"}
                  placeholderTextColor={theme.colors.foregroundMuted}
                  autoCapitalize="none"
                />
              </View>
            ) : null}

            <View style={styles.actionRow}>
              <Pressable
                accessibilityRole="button"
                style={styles.primaryBtn}
                disabled={saveRouteMutation.isPending}
                onPress={() => {
                  if (
                    !routeDraft.name.trim() ||
                    !routeDraft.baseUrl.trim() ||
                    !routeDraft.model.trim()
                  ) {
                    toast.error(t("routes.validationError"));
                    return;
                  }
                  saveRouteMutation.mutate();
                }}
              >
                <Text style={styles.primaryBtnText}>
                  {saveRouteMutation.isPending ? t("routes.saving") : t("routes.saveChannel")}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                style={styles.secondaryBtn}
                onPress={() => setRouteModalOpen(false)}
              >
                <Text style={styles.secondaryBtnText}>{t("routes.cancel")}</Text>
              </Pressable>
            </View>
          </View>
        </Modal.Content>
      </Modal>

      {/* Modal: Add Global MCP */}
      <Modal title={t("routes.addMcpTitle")} open={mcpModalOpen} onOpenChange={setMcpModalOpen}>
        <Modal.Content>
          <View style={styles.formStack}>
            <Text style={styles.fieldLabel}>{t("routes.displayName")}</Text>
            <TextInput
              style={styles.input}
              value={mcpDraft.name}
              onChangeText={(name) => setMcpDraft((d) => ({ ...d, name }))}
              placeholder={t("routes.displayNamePlaceholder")}
              placeholderTextColor={theme.colors.foregroundMuted}
            />
            <Text style={styles.fieldLabel}>{t("routes.uniqueId")}</Text>
            <TextInput
              style={styles.input}
              value={mcpDraft.id}
              onChangeText={(id) => setMcpDraft((d) => ({ ...d, id }))}
              placeholder="context7"
              placeholderTextColor={theme.colors.foregroundMuted}
              autoCapitalize="none"
            />
            <Text style={styles.fieldLabel}>{t("routes.transportLabel")}</Text>
            <View style={styles.rowInline}>
              {(["http", "stdio"] as const).map((transport) => (
                <Pressable
                  key={transport}
                  style={[
                    styles.toggleChip,
                    mcpDraft.transport === transport && styles.toggleChipActive,
                  ]}
                  onPress={() => setMcpDraft((d) => ({ ...d, transport }))}
                >
                  <Text
                    style={[
                      styles.toggleChipText,
                      mcpDraft.transport === transport && styles.toggleChipTextActive,
                    ]}
                  >
                    {transport === "http" ? t("routes.mcpHttp") : t("routes.mcpStdio")}
                  </Text>
                </Pressable>
              ))}
            </View>
            {mcpDraft.transport === "http" ? (
              <>
                <Text style={styles.fieldLabel}>MCP URL</Text>
                <TextInput
                  style={styles.input}
                  value={mcpDraft.url}
                  onChangeText={(url) => setMcpDraft((d) => ({ ...d, url }))}
                  placeholder="https://mcp.example.com/mcp"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  autoCapitalize="none"
                />
              </>
            ) : (
              <>
                <Text style={styles.fieldLabel}>{t("routes.commandLabel")}</Text>
                <TextInput
                  style={styles.input}
                  value={mcpDraft.command}
                  onChangeText={(command) => setMcpDraft((d) => ({ ...d, command }))}
                  placeholder="npx"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  autoCapitalize="none"
                />
                <Text style={styles.fieldLabel}>{t("routes.argsLabel")}</Text>
                <TextInput
                  style={styles.input}
                  value={mcpDraft.argsText}
                  onChangeText={(argsText) => setMcpDraft((d) => ({ ...d, argsText }))}
                  placeholder="-y @upstash/context7-mcp"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  autoCapitalize="none"
                />
              </>
            )}
            <View style={styles.actionRow}>
              <Pressable
                accessibilityRole="button"
                style={styles.primaryBtn}
                disabled={saveMcpMutation.isPending}
                onPress={() => saveMcpMutation.mutate()}
              >
                <Text style={styles.primaryBtnText}>
                  {saveMcpMutation.isPending ? t("routes.saving") : t("routes.saveMcp")}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                style={styles.secondaryBtn}
                onPress={() => setMcpModalOpen(false)}
              >
                <Text style={styles.secondaryBtnText}>{t("routes.cancel")}</Text>
              </Pressable>
            </View>
          </View>
        </Modal.Content>
      </Modal>
    </View>
  );
}

function SubTabChip({
  active,
  icon,
  label,
  theme,
  styles,
  onPress,
}: {
  active: boolean;
  icon: string;
  label: string;
  theme: PluginScreenProps["theme"];
  styles: ReturnType<typeof useHubStyles>;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      style={[styles.tabChip, active && styles.tabChipActive]}
      onPress={onPress}
    >
      <Icon
        name={icon}
        size={14}
        color={active ? theme.colors.accentForeground : theme.colors.foregroundMuted}
      />
      <Text style={[styles.tabChipText, active && styles.tabChipTextActive]}>{label}</Text>
    </Pressable>
  );
}
