import { useCallback, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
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
export function RoutesScreen({ theme, layout, host, openScreen }: PluginScreenProps) {
  const toast = useToast();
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
      toast.show("模型线路已保存（新对话下拉列表已同步更新）", { variant: "success" });
      void refreshAll();
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const deleteRouteMutation = useMutation({
    mutationFn: (id: string) => deleteRoute({ id }),
    onSuccess: () => {
      toast.show("线路已删除", { variant: "info" });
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
      toast.show("已重置熔断状态，线路恢复可用", { variant: "success" });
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
      toast.show("转发日志已清空", { variant: "info" });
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
      toast.show("全局 MCP 已保存", { variant: "success" });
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
      toast.show("MCP 已移除", { variant: "info" });
      void refreshAll();
    },
  });

  const savePromptMutation = useMutation({
    mutationFn: (globalSystemPrompt: string) => savePrompt({ globalSystemPrompt }),
    onSuccess: () => {
      toast.show("全局提示词已保存（新会话自动生效）", { variant: "success" });
      void refreshAll();
    },
  });

  const openPresetModal = useCallback((preset: ModelPreset) => {
    setAdvancedExpanded(false);
    setRouteDraft({
      name: preset.name,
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
  }, []);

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
        () => toast.show(`已复制 ${label}`, { variant: "success" }),
        () => toast.error("复制失败"),
      );
    },
    [toast],
  );

  const data = snapshotQuery.data;
  const effectivePrompt = promptDraft ?? data?.globalSystemPrompt ?? "";
  const styles = useHubStyles(theme, layout.compact);

  return (
    <View style={styles.root}>
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.headerTextWrap}>
          <Text style={styles.title}>API 与模型路由 (cc-switch)</Text>
          <Text style={styles.subtitle}>
            一次配置官方/国产/中转 API，支持跨协议转换与模型映射，新对话可自由搭配任意 CLI
          </Text>
        </View>
        <View style={styles.rowInline}>
          <Pressable
            accessibilityRole="button"
            style={styles.secondaryBtn}
            onPress={() => openScreen({ screenId: "engines" })}
          >
            <Icon name="Cpu" size={14} color={theme.colors.foreground} />
            <Text style={styles.secondaryBtnText}>CLI 引擎中心</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            style={styles.secondaryBtn}
            onPress={() => void refreshAll()}
          >
            <Icon name="RefreshCw" size={14} color={theme.colors.foreground} />
            <Text style={styles.secondaryBtnText}>刷新</Text>
          </Pressable>
        </View>
      </View>

      {/* Sub-tabs */}
      <View style={styles.tabBar}>
        <SubTabChip
          active={subTab === "routes"}
          icon="Route"
          label={`API 渠道与模型 (${data?.routes.length ?? 0})`}
          theme={theme}
          styles={styles}
          onPress={() => setSubTab("routes")}
        />
        <SubTabChip
          active={subTab === "mcp"}
          icon="Plug"
          label={`全局 MCP 与提示词 (${data?.mcpServers.length ?? 0})`}
          theme={theme}
          styles={styles}
          onPress={() => setSubTab("mcp")}
        />
        <SubTabChip
          active={subTab === "logs"}
          icon="Activity"
          label={`转发日志 (${data?.recentLogs.length ?? 0})`}
          theme={theme}
          styles={styles}
          onPress={() => setSubTab("logs")}
        />
      </View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        {snapshotQuery.isLoading ? (
          <Text style={styles.mutedText}>正在加载网关与路由配置…</Text>
        ) : snapshotQuery.isError ? (
          <Text style={styles.dangerText}>
            加载失败：
            {snapshotQuery.error instanceof Error ? snapshotQuery.error.message : "未知错误"}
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
                        跨协议聚合与故障转移网关 ·{" "}
                        {data.gateway.running ? `运行中 (:${data.gateway.port})` : "未启动"}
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
                        {syncMutation.isPending ? "同步中…" : "一键同步到原生 CLI"}
                      </Text>
                    </Pressable>
                  </View>

                  <Text style={styles.mutedSmall}>
                    累计请求：{data.gateway.totalRequests} · 跨协议转换（Anthropic↔OpenAI）：
                    {data.gateway.translatedRequests} · 故障切换：{data.gateway.failoverCount} ·
                    错误：{data.gateway.errorCount}
                  </Text>

                  <View style={styles.endpointRow}>
                    <Text style={styles.codeText} numberOfLines={1}>
                      OpenAI: {data.gateway.openaiBaseUrl}
                    </Text>
                    <Pressable
                      onPress={() => handleCopy(data.gateway.openaiBaseUrl, "OpenAI 网关地址")}
                    >
                      <Text style={styles.linkText}>复制</Text>
                    </Pressable>
                  </View>
                  <View style={styles.endpointRow}>
                    <Text style={styles.codeText} numberOfLines={1}>
                      Claude: {data.gateway.anthropicBaseUrl}
                    </Text>
                    <Pressable
                      onPress={() => handleCopy(data.gateway.anthropicBaseUrl, "Claude 网关地址")}
                    >
                      <Text style={styles.linkText}>复制</Text>
                    </Pressable>
                  </View>

                  {data.lastSyncSummary ? (
                    <Text style={styles.successSmall}>{data.lastSyncSummary}</Text>
                  ) : null}
                  {data.gateway.lastError ? (
                    <Text style={styles.dangerSmall}>最近告警：{data.gateway.lastError}</Text>
                  ) : null}
                </View>

                {/* Native main-selector integration hint (no global CLI hijack!) */}
                <View style={styles.card}>
                  <Text style={styles.cardTitle}>已自动集成至主界面对话模型列表</Text>
                  <Text style={styles.mutedSmall}>
                    这里配置的每一条渠道与模型，都会按「官方订阅 / 其他厂商 API /
                    第三方中转站」直接显示在主界面新建对话与对话中的模型选择器里；新建对话时先选 CLI
                    再选模型（不会覆盖任何官方订阅账号），对话创建后 CLI
                    锁定，仍可在模型列表中随时热切。
                  </Text>
                </View>

                {/* Presets */}
                <View style={styles.card}>
                  <Text style={styles.cardTitle}>快速添加官方 / 国产 / 第三方中转渠道</Text>
                  <Text style={styles.mutedSmall}>
                    点选预设即可自动填好端点、多模型列表与三档模型映射，粘贴 Key 即用；Claude Code
                    也可通过内置协议转换直接调用任意 OpenAI 渠道。
                  </Text>
                  <View style={styles.chipWrap}>
                    {MODEL_PRESETS.map((preset) => (
                      <Pressable
                        key={preset.id}
                        accessibilityRole="button"
                        style={styles.presetChip}
                        onPress={() => openPresetModal(preset)}
                      >
                        <Icon name="Plus" size={13} color={theme.colors.accent} />
                        <Text style={styles.presetChipText}>{preset.name}</Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                {/* Configured Routes List */}
                <View style={styles.sectionStack}>
                  <Text style={styles.sectionHeading}>
                    已配置 API 渠道与故障转移链（{data.routes.length}）
                  </Text>
                  {data.routes.length === 0 ? (
                    <View style={styles.card}>
                      <Text style={styles.mutedText}>
                        暂未配置 API 渠道。请点上方任意预设（如 DeepSeek、智谱
                        GLM、Kimi、百炼千问、自定义中转）添加。
                      </Text>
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
                                    {route.sourceCategory === "relay" ? "第三方中转站" : "其他厂商"}
                                  </Text>
                                </View>
                                <View style={styles.protoBadge}>
                                  <Text style={styles.protoBadgeText}>
                                    {route.protocol.toUpperCase()}
                                  </Text>
                                </View>
                                {isPrimary ? (
                                  <View style={styles.primaryBadge}>
                                    <Text style={styles.primaryBadgeText}>当前主线路</Text>
                                  </View>
                                ) : null}
                                {isCircuitOpen ? (
                                  <View style={styles.warningBadge}>
                                    <Text style={styles.warningBadgeText}>已熔断（自动跳过）</Text>
                                  </View>
                                ) : null}
                              </View>
                              <Text style={styles.codeText} numberOfLines={1}>
                                {route.baseUrl}
                              </Text>
                              <Text style={styles.mutedSmall}>
                                可选模型（{route.models.length}）：{route.models.join(" / ")}
                              </Text>
                              {tierSummary ? (
                                <Text style={styles.mutedSmall}>档位映射：{tierSummary}</Text>
                              ) : null}
                              {route.modelMappings.length > 0 ? (
                                <Text style={styles.mutedSmall}>
                                  自定义映射规则：{route.modelMappings.length} 条
                                </Text>
                              ) : null}
                              <Text style={styles.mutedSmall}>
                                Key: {route.hasApiKey ? route.apiKeyMasked : "未填写"}
                                {route.lastLatencyMs !== null
                                  ? ` · 延迟 ${route.lastLatencyMs}ms`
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
                                <Text style={styles.primaryBtnText}>设为主线路</Text>
                              </Pressable>
                            ) : null}
                            {isCircuitOpen ? (
                              <Pressable
                                accessibilityRole="button"
                                style={styles.secondaryBtn}
                                onPress={() => resetCircuitMutation.mutate(route.id)}
                              >
                                <Text style={styles.secondaryBtnText}>重置熔断</Text>
                              </Pressable>
                            ) : null}
                            <Pressable
                              accessibilityRole="button"
                              style={styles.secondaryBtn}
                              disabled={testRouteMutation.isPending}
                              onPress={() => testRouteMutation.mutate(route.id)}
                            >
                              <Text style={styles.secondaryBtnText}>测速连通</Text>
                            </Pressable>
                            <Pressable
                              accessibilityRole="button"
                              style={styles.secondaryBtn}
                              onPress={() => openEditRouteModal(route)}
                            >
                              <Text style={styles.secondaryBtnText}>编辑 / 高级映射</Text>
                            </Pressable>
                            <Pressable
                              accessibilityRole="button"
                              style={styles.secondaryBtn}
                              onPress={() =>
                                reorderRouteMutation.mutate({ id: route.id, direction: "up" })
                              }
                            >
                              <Text style={styles.secondaryBtnText}>上移</Text>
                            </Pressable>
                            <Pressable
                              accessibilityRole="button"
                              style={styles.secondaryBtn}
                              onPress={() =>
                                reorderRouteMutation.mutate({ id: route.id, direction: "down" })
                              }
                            >
                              <Text style={styles.secondaryBtnText}>下移</Text>
                            </Pressable>
                            <Pressable
                              accessibilityRole="button"
                              style={styles.dangerBtn}
                              onPress={() => deleteRouteMutation.mutate(route.id)}
                            >
                              <Text style={styles.dangerBtnText}>删除</Text>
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
                      <Text style={styles.cardTitle}>全局 MCP 工具服务器</Text>
                      <Text style={styles.mutedSmall}>
                        配置一次，自动注入所有支持 MCP
                        的引擎会话（OpenCode、Antigravity、Claude、Codex 等）。
                      </Text>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      style={styles.primaryBtn}
                      onPress={openNewMcpModal}
                    >
                      <Icon name="Plus" size={14} color={theme.colors.accentForeground} />
                      <Text style={styles.primaryBtnText}>添加 MCP</Text>
                    </Pressable>
                  </View>

                  {data.mcpServers.length === 0 ? (
                    <Text style={styles.mutedText}>尚未添加全局 MCP 服务器。</Text>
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
                                {srv.enabled ? "已启用" : "已停用"}
                              </Text>
                            </Pressable>
                            <Pressable
                              accessibilityRole="button"
                              style={styles.dangerBtn}
                              onPress={() => deleteMcpMutation.mutate(srv.id)}
                            >
                              <Text style={styles.dangerBtnText}>删除</Text>
                            </Pressable>
                          </View>
                        </View>
                      </View>
                    ))
                  )}
                </View>

                <View style={styles.card}>
                  <Text style={styles.cardTitle}>全局默认系统提示词</Text>
                  <Text style={styles.mutedSmall}>
                    自动附加到所有支持系统提示词的引擎新会话中（例如约定回复语言、代码风格或审批习惯）。
                  </Text>
                  <TextInput
                    style={styles.textArea}
                    multiline
                    value={effectivePrompt}
                    onChangeText={setPromptDraft}
                    placeholder="输入希望所有 CLI 共同遵守的全局提示词…"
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
                        {savePromptMutation.isPending ? "保存中…" : "保存全局提示词"}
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
                      <Text style={styles.cardTitle}>网关实时转发与协议转换日志</Text>
                      <Text style={styles.mutedSmall}>
                        展示最近 60 条经本地网关转发的请求，方便直观核对「原始模型 →
                        映射目标模型」、协议转换和故障转移命中情况。
                      </Text>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      style={styles.secondaryBtn}
                      onPress={() => clearLogsMutation.mutate()}
                    >
                      <Text style={styles.secondaryBtnText}>清空日志</Text>
                    </Pressable>
                  </View>

                  {data.recentLogs.length === 0 ? (
                    <Text style={styles.mutedText}>
                      暂无转发记录。在任意新对话中选定路由模型并发起对话后，这里会实时记录每次调用详情。
                    </Text>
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
                                : `${entry.upstreamProtocol.toUpperCase()} 直通`}
                            </Text>
                          </View>
                          {entry.failover ? (
                            <View style={styles.warningBadge}>
                              <Text style={styles.warningBadgeText}>故障转移</Text>
                            </View>
                          ) : null}
                          <Text style={entry.error ? styles.dangerSmall : styles.successSmall}>
                            {entry.statusCode ? `HTTP ${entry.statusCode}` : "网络异常"} ·{" "}
                            {entry.latencyMs}ms
                          </Text>
                        </View>
                        <Text style={styles.codeText}>
                          模型映射：{entry.requestedModel} → {entry.resolvedModel}
                        </Text>
                        {entry.error ? (
                          <Text style={styles.dangerSmall}>错误：{entry.error}</Text>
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
        title={routeDraft.id ? "编辑 API 渠道" : "添加 API 渠道"}
        open={routeModalOpen}
        onOpenChange={setRouteModalOpen}
      >
        <Modal.Content>
          <View style={styles.formStack}>
            <Text style={styles.fieldLabel}>渠道名称</Text>
            <TextInput
              style={styles.input}
              value={routeDraft.name}
              onChangeText={(name) => setRouteDraft((d) => ({ ...d, name }))}
              placeholder="例如：DeepSeek 官方"
              placeholderTextColor={theme.colors.foregroundMuted}
            />

            <Text style={styles.fieldLabel}>渠道来源分类（决定主界面模型列表中的分组）</Text>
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
                      ? "其他厂商官方 API（DeepSeek / 智谱 / Kimi 等）"
                      : "第三方中转站 / 聚合平台"}
                  </Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.fieldLabel}>上游接口协议</Text>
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
                      ? "OpenAI 兼容（可自动转给 Claude）"
                      : "Anthropic (Claude) 兼容"}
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

            <Text style={styles.fieldLabel}>默认模型 ID</Text>
            <TextInput
              style={styles.input}
              value={routeDraft.model}
              onChangeText={(model) => setRouteDraft((d) => ({ ...d, model }))}
              placeholder="deepseek-chat"
              placeholderTextColor={theme.colors.foregroundMuted}
              autoCapitalize="none"
            />

            <Text style={styles.fieldLabel}>
              API Key {routeDraft.id ? "（留空则保持原 Key 不变）" : ""}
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
                <Text style={styles.cardTitle}>
                  高级配置（多模型清单 / 模型映射 / 自定义请求头 / 超时）
                </Text>
              </View>
              <Text style={styles.linkText}>{advancedExpanded ? "收起 ▴" : "展开 ▾"}</Text>
            </Pressable>

            {advancedExpanded ? (
              <View style={styles.advancedBox}>
                <Text style={styles.fieldLabel}>
                  该渠道可选模型清单（逗号或换行分隔，全部会出现在新对话选择器中）
                </Text>
                <TextInput
                  style={styles.input}
                  value={routeDraft.modelsText}
                  onChangeText={(modelsText) => setRouteDraft((d) => ({ ...d, modelsText }))}
                  placeholder="deepseek-chat, deepseek-reasoner"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  autoCapitalize="none"
                />

                <Text style={styles.fieldLabel}>
                  三档模型映射（Claude Code 等会自动分档请求 Opus / Sonnet / Haiku）
                </Text>
                <Text style={styles.mutedSmall}>Opus 档（强推理/复杂规划）：</Text>
                <TextInput
                  style={styles.input}
                  value={routeDraft.opusModel}
                  onChangeText={(opusModel) => setRouteDraft((d) => ({ ...d, opusModel }))}
                  placeholder="留空则回退到默认模型，例如 deepseek-reasoner"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  autoCapitalize="none"
                />
                <Text style={styles.mutedSmall}>Sonnet 档（主力编程）：</Text>
                <TextInput
                  style={styles.input}
                  value={routeDraft.sonnetModel}
                  onChangeText={(sonnetModel) => setRouteDraft((d) => ({ ...d, sonnetModel }))}
                  placeholder="例如 deepseek-chat / qwen3-coder-plus"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  autoCapitalize="none"
                />
                <Text style={styles.mutedSmall}>Haiku 档（后台标题/快速轻量任务）：</Text>
                <TextInput
                  style={styles.input}
                  value={routeDraft.haikuModel}
                  onChangeText={(haikuModel) => setRouteDraft((d) => ({ ...d, haikuModel }))}
                  placeholder="例如 glm-4.5-air / qwen-turbo"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  autoCapitalize="none"
                />

                <Text style={styles.fieldLabel}>
                  自定义通配映射规则（每行一条：`源模型通配 =&gt; 目标模型`，优先级高于三档）
                </Text>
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

                <Text style={styles.fieldLabel}>兜底模型改写策略</Text>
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
                      ? "✓ 未命中映射规则时，自动用默认模型兜底（推荐，防 Invalid Model）"
                      : "透传原始请求模型名（仅全模型聚合中转站建议关闭）"}
                  </Text>
                </Pressable>

                <Text style={styles.fieldLabel}>单线路请求超时（秒）</Text>
                <TextInput
                  style={styles.input}
                  value={routeDraft.timeoutSec}
                  onChangeText={(timeoutSec) => setRouteDraft((d) => ({ ...d, timeoutSec }))}
                  placeholder="120"
                  placeholderTextColor={theme.colors.foregroundMuted}
                />

                <Text style={styles.fieldLabel}>自定义请求头（每行 `Header-Name: Value`）</Text>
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
                    toast.error("请完整填写名称、Base URL 和默认模型 ID");
                    return;
                  }
                  saveRouteMutation.mutate();
                }}
              >
                <Text style={styles.primaryBtnText}>
                  {saveRouteMutation.isPending ? "保存中…" : "保存渠道"}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                style={styles.secondaryBtn}
                onPress={() => setRouteModalOpen(false)}
              >
                <Text style={styles.secondaryBtnText}>取消</Text>
              </Pressable>
            </View>
          </View>
        </Modal.Content>
      </Modal>

      {/* Modal: Add Global MCP */}
      <Modal title="添加全局 MCP 服务器" open={mcpModalOpen} onOpenChange={setMcpModalOpen}>
        <Modal.Content>
          <View style={styles.formStack}>
            <Text style={styles.fieldLabel}>显示名称</Text>
            <TextInput
              style={styles.input}
              value={mcpDraft.name}
              onChangeText={(name) => setMcpDraft((d) => ({ ...d, name }))}
              placeholder="例如：Context7 文档检索"
              placeholderTextColor={theme.colors.foregroundMuted}
            />
            <Text style={styles.fieldLabel}>唯一 ID（英文字母/数字）</Text>
            <TextInput
              style={styles.input}
              value={mcpDraft.id}
              onChangeText={(id) => setMcpDraft((d) => ({ ...d, id }))}
              placeholder="context7"
              placeholderTextColor={theme.colors.foregroundMuted}
              autoCapitalize="none"
            />
            <Text style={styles.fieldLabel}>传输协议</Text>
            <View style={styles.rowInline}>
              {(["http", "stdio"] as const).map((t) => (
                <Pressable
                  key={t}
                  style={[styles.toggleChip, mcpDraft.transport === t && styles.toggleChipActive]}
                  onPress={() => setMcpDraft((d) => ({ ...d, transport: t }))}
                >
                  <Text
                    style={[
                      styles.toggleChipText,
                      mcpDraft.transport === t && styles.toggleChipTextActive,
                    ]}
                  >
                    {t === "http" ? "远程 HTTP MCP" : "本地 Stdio 命令"}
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
                <Text style={styles.fieldLabel}>可执行命令</Text>
                <TextInput
                  style={styles.input}
                  value={mcpDraft.command}
                  onChangeText={(command) => setMcpDraft((d) => ({ ...d, command }))}
                  placeholder="npx"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  autoCapitalize="none"
                />
                <Text style={styles.fieldLabel}>参数（空格分隔）</Text>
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
                  {saveMcpMutation.isPending ? "保存中…" : "保存 MCP"}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                style={styles.secondaryBtn}
                onPress={() => setMcpModalOpen(false)}
              >
                <Text style={styles.secondaryBtnText}>取消</Text>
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
