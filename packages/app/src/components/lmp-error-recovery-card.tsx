import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { router } from "expo-router";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { Button } from "@/components/ui/button";
import { buildPluginSurfaceRoute } from "@/plugins/routes";
import { CN_HUB_PLUGIN_ID, useCnHubRouteModels } from "@/provider-selection/cn-hub-routes";
import { useToast } from "@/contexts/toast-context";

const SYSTEM_ERROR_PREFIX = /^\s*\[System Error\]\s*/i;
const AUTH_ERROR_RE =
  /401|unauthorized|missing bearer|not logged in|authentication_error|invalid_api_key|please run \/login/i;
const OFFICIAL_HOST_RE =
  /api\.openai\.com|chatgpt\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|missing bearer/i;
const RATE_LIMIT_RE = /429|rate[_ ]limit|insufficient_quota|too many requests/i;
const NETWORK_RE = /econnrefused|etimedout|enotfound|fetch failed|socket hang up|timed out/i;

export function isLmpSystemErrorMessage(text: string): boolean {
  return SYSTEM_ERROR_PREFIX.test(text);
}

interface ParsedDiagnosis {
  title: string;
  message: string;
  hint: string;
  showRouteFallback: boolean;
  showLoginAction: boolean;
  rawDetail: string;
}

function diagnoseSystemError(
  rawText: string,
  fallbackRouteName: string | null,
  providerId?: string | null,
): ParsedDiagnosis {
  const rawDetail = rawText.replace(SYSTEM_ERROR_PREFIX, "").trim();
  const engineLabel = providerId?.trim() || "当前引擎";

  if (AUTH_ERROR_RE.test(rawDetail)) {
    if (OFFICIAL_HOST_RE.test(rawDetail)) {
      return {
        title: `${engineLabel} 官方账号未登录或认证已失效`,
        message: fallbackRouteName
          ? `当前对话正在直连官方接口，但本机尚未完成 ${engineLabel} 官方登录。你可以一键改用已配置的「${fallbackRouteName}」继续对话并自动重试，或前往登录官方账号。`
          : `当前对话正在直连官方接口，但本机尚未完成 ${engineLabel} 官方登录。请前往登录官方账号，或在「API 路由」添加国内模型线路。`,
        hint: "提示：无需购买海外订阅也能直接点击下方一键改用国内 API 线路。",
        showRouteFallback: Boolean(fallbackRouteName),
        showLoginAction: true,
        rawDetail,
      };
    }
    return {
      title: "API 密钥无效或余额不足 (401)",
      message: "上游模型接口拒绝了当前认证信息，请检查 API 路由中的密钥与额度。",
      hint: "可在「API 路由」点击「测速」快速验证接口与 Key 是否有效。",
      showRouteFallback: false,
      showLoginAction: false,
      rawDetail,
    };
  }

  if (RATE_LIMIT_RE.test(rawDetail)) {
    return {
      title: "当前接口限流或额度不足 (429)",
      message: "上游模型服务暂时限流或额度耗尽，建议切换至其他模型线路继续当前对话。",
      hint: "在「API 路由」配置多条线路后，本地网关可在 429 时自动容灾切换。",
      showRouteFallback: Boolean(fallbackRouteName),
      showLoginAction: false,
      rawDetail,
    };
  }

  if (NETWORK_RE.test(rawDetail)) {
    return {
      title: "无法连接到上游模型服务器",
      message: "可能是海外厂商官网受网络环境影响无法直连，或本地代理未开启。",
      hint: "建议改用国内厂商 API（DeepSeek / 智谱 / Kimi），或在设置中配置海外引擎 HTTP 代理。",
      showRouteFallback: Boolean(fallbackRouteName),
      showLoginAction: false,
      rawDetail,
    };
  }

  return {
    title: `${engineLabel} 执行遇到异常`,
    message: "上游模型服务返回了异常状态，你可以切换可用模型重试，或展开下方技术详情排查原因。",
    hint: "如果持续报错，建议在「API 路由」测速检查线路状态。",
    showRouteFallback: Boolean(fallbackRouteName),
    showLoginAction: false,
    rawDetail,
  };
}

export interface LmpErrorRecoveryCardProps {
  message: string;
  agentId: string;
  providerId?: string | null;
  serverId: string | null;
  client: DaemonClient | null;
}

export function LmpErrorRecoveryCard({
  message,
  agentId,
  providerId,
  serverId,
  client,
}: LmpErrorRecoveryCardProps) {
  const toast = useToast();
  const { routeModels } = useCnHubRouteModels(serverId);
  const [expanded, setExpanded] = useState(false);
  const [recovering, setRecovering] = useState(false);

  const primaryRoute = routeModels[0] ?? null;
  const diagnosis = diagnoseSystemError(message, primaryRoute?.routeName ?? null, providerId);

  const handleRecoverWithRoute = useCallback(() => {
    if (!client || !primaryRoute || recovering) return;
    setRecovering(true);
    void (async () => {
      try {
        const res = (await client.invokePluginRpc(CN_HUB_PLUGIN_ID, "session.recover", {
          agentId,
          routeTarget: primaryRoute.value,
          resendLastPrompt: true,
        })) as { ok?: boolean; message?: string };
        if (res?.ok !== false) {
          toast.show(res?.message || `已切换至「${primaryRoute.routeName}」并自动重试`);
        } else {
          toast.error(res?.message || "自动切换线路失败");
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "自动切换线路失败");
      } finally {
        setRecovering(false);
      }
    })();
  }, [agentId, client, primaryRoute, recovering, toast]);

  const handleOpenEngines = useCallback(() => {
    if (!serverId) return;
    const params = providerId
      ? { loginEngine: providerId, loginNonce: String(Date.now()) }
      : undefined;
    router.push(
      buildPluginSurfaceRoute(
        serverId,
        CN_HUB_PLUGIN_ID,
        { kind: "surface", id: "engines" },
        params,
      ),
    );
  }, [providerId, serverId]);

  const handleOpenRoutes = useCallback(() => {
    if (!serverId) return;
    router.push(
      buildPluginSurfaceRoute(serverId, CN_HUB_PLUGIN_ID, { kind: "surface", id: "routes" }),
    );
  }, [serverId]);

  const handleToggleExpanded = useCallback(() => {
    setExpanded((prev) => !prev);
  }, []);

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <Text style={styles.title}>{diagnosis.title}</Text>
        <View style={styles.badge}>
          <Text style={styles.badgeText}>智能诊断</Text>
        </View>
      </View>

      <Text style={styles.body}>{diagnosis.message}</Text>
      <Text style={styles.hint}>{diagnosis.hint}</Text>

      <View style={styles.actionsRow}>
        {diagnosis.showRouteFallback && primaryRoute ? (
          <Button
            size="sm"
            variant="default"
            loading={recovering}
            disabled={recovering}
            onPress={handleRecoverWithRoute}
          >
            {recovering ? "正在切换并重试…" : `一键改用「${primaryRoute.routeName}」并重试`}
          </Button>
        ) : null}

        {diagnosis.showLoginAction && serverId ? (
          <Button size="sm" variant="secondary" onPress={handleOpenEngines}>
            去登录官方账号
          </Button>
        ) : null}

        {serverId ? (
          <Button size="sm" variant="secondary" onPress={handleOpenRoutes}>
            管理 API 路由
          </Button>
        ) : null}
      </View>

      <View style={styles.techRow}>
        <Button size="sm" variant="ghost" onPress={handleToggleExpanded}>
          {expanded ? "收起原始技术详情 ▲" : "查看原始技术详情 ▾"}
        </Button>
      </View>

      {expanded ? (
        <Text selectable style={styles.rawDetail}>
          {diagnosis.rawDetail}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    marginVertical: 8,
    padding: 14,
    borderRadius: 12,
    backgroundColor: theme.colors.surface1,
    borderWidth: 1,
    borderColor: theme.colors.accent,
    gap: 8,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  title: {
    flex: 1,
    fontSize: 14,
    fontWeight: "700",
    color: theme.colors.accentBright,
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.accent,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: "600",
    color: theme.colors.accentBright,
  },
  body: {
    fontSize: 13,
    lineHeight: 20,
    color: theme.colors.foreground,
  },
  hint: {
    fontSize: 12,
    lineHeight: 18,
    color: theme.colors.foregroundMuted,
  },
  actionsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 4,
  },
  techRow: {
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    alignItems: "flex-start",
  },
  rawDetail: {
    fontSize: 11,
    lineHeight: 16,
    color: theme.colors.foregroundMuted,
    fontFamily: "monospace",
  },
}));
