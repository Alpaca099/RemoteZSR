import CircleCheck from "lucide-react-native/icons/circle-check";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import X from "lucide-react-native/icons/x";
import { router } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PressHighlight } from "@/components/ui/press-highlight";
import { usePluginInstallations } from "@/plugins/registry";
import { buildPluginSurfaceRoute } from "@/plugins/routes";

const ENGINE_DISPLAY_NAMES: Record<string, string> = {
  dsh: "DeepSeek Harness (DSH)",
  opencode: "OpenCode",
  claude: "Claude Code",
  antigravity: "Antigravity (agy)",
  codex: "OpenAI Codex",
  "qwen-code": "Qwen Code",
  gemini: "Gemini CLI",
};

interface LoginBannerNotice {
  id: string;
  serverId: string;
  engineName: string;
  kind: "completed" | "failed";
  title: string;
  detail: string;
}

const AUTO_DISMISS_MS = 14_000;

function formatEngineName(engineId: string): string {
  return ENGINE_DISPLAY_NAMES[engineId] ?? engineId;
}

/**
 * Global listener for CLI OAuth login completion / failure events from `cn-engine-hub`.
 * Renders an unmistakable top banner over ANY active tab (including the built-in browser tab)
 * so the user immediately knows they can close the browser login page and start chatting.
 */
export function LmpLoginStatusBanner() {
  const insets = useSafeAreaInsets();
  const installations = usePluginInstallations("cn-engine-hub");
  const [notice, setNotice] = useState<LoginBannerNotice | null>(null);

  useEffect(() => {
    if (installations.length === 0) return;

    const cleanups: (() => void)[] = [];
    for (const plugin of installations) {
      const unsubscribe = plugin.subscribe(
        "engine.login.events",
        {},
        {
          event: (raw) => {
            if (!raw || typeof raw !== "object") return;
            const ev = raw as {
              sessionId?: unknown;
              engineId?: unknown;
              phase?: unknown;
              line?: unknown;
            };
            const phase = typeof ev.phase === "string" ? ev.phase : "";
            const engineId = typeof ev.engineId === "string" ? ev.engineId : "";
            const sessionId = typeof ev.sessionId === "string" ? ev.sessionId : String(Date.now());
            if (!engineId) return;

            const engineName = formatEngineName(engineId);
            if (phase === "completed") {
              void plugin.queryClient.invalidateQueries({
                queryKey: ["cn-engine-hub", "snapshot", plugin.serverId],
              });
              setNotice({
                id: `${sessionId}:completed`,
                serverId: plugin.serverId,
                engineName,
                kind: "completed",
                title: `${engineName} 官方账号已完成登录！`,
                detail:
                  "登录凭证已自动同步并刷新可用模型，您现在可以关闭浏览器授权页，直接开始对话。",
              });
            } else if (phase === "failed") {
              setNotice({
                id: `${sessionId}:failed`,
                serverId: plugin.serverId,
                engineName,
                kind: "failed",
                title: `${engineName} 官方账号登录未完成`,
                detail:
                  typeof ev.line === "string" && ev.line.trim()
                    ? ev.line.trim()
                    : "登录进程异常结束，请返回「CLI 引擎」重新获取授权链接。",
              });
            }
          },
          closed: () => undefined,
        },
      );
      cleanups.push(unsubscribe);
    }

    return () => {
      for (const stop of cleanups) {
        stop();
      }
    };
  }, [installations]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => {
      setNotice((current) => (current?.id === notice.id ? null : current));
    }, AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const handleDismiss = useCallback(() => {
    setNotice(null);
  }, []);

  const handleBackToEngines = useCallback(() => {
    if (!notice) return;
    const serverId = notice.serverId;
    setNotice(null);
    router.push(
      buildPluginSurfaceRoute(serverId, "cn-engine-hub", {
        kind: "surface",
        id: "engines",
      }),
    );
  }, [notice]);

  if (!notice) return null;

  const isSuccess = notice.kind === "completed";

  return (
    <View style={[styles.host, { top: insets.top + 10 }]} pointerEvents="box-none">
      <View style={isSuccess ? styles.cardSuccess : styles.cardFailed}>
        <View style={styles.iconWrap}>
          {isSuccess ? (
            <CircleCheck size={20} color="#5BB98C" />
          ) : (
            <TriangleAlert size={20} color="#E5A44D" />
          )}
        </View>

        <View style={styles.textCol}>
          <Text style={styles.title}>{notice.title}</Text>
          <Text style={styles.detail}>{notice.detail}</Text>
        </View>

        <View style={styles.actions}>
          <PressHighlight onPress={handleBackToEngines} style={styles.actionBtn}>
            <Text style={styles.actionBtnText}>返回 CLI 引擎</Text>
          </PressHighlight>
          <PressHighlight
            onPress={handleDismiss}
            style={styles.closeBtn}
            accessibilityLabel="关闭登录状态提示"
          >
            <X size={15} color="#BEB4AC" />
          </PressHighlight>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  host: {
    position: "absolute",
    left: 16,
    right: 16,
    zIndex: 9400,
    alignItems: "center",
  },
  cardSuccess: {
    width: "100%",
    maxWidth: 660,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 14,
    backgroundColor: "#141A16",
    borderWidth: 1.5,
    borderColor: "#5BB98C",
    shadowColor: "#000000",
    shadowOpacity: 0.52,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 22,
  },
  cardFailed: {
    width: "100%",
    maxWidth: 660,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 14,
    backgroundColor: "#1D1712",
    borderWidth: 1.5,
    borderColor: "#E5A44D",
    shadowColor: "#000000",
    shadowOpacity: 0.52,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 22,
  },
  iconWrap: {
    alignItems: "center",
    justifyContent: "center",
  },
  textCol: {
    flex: 1,
    gap: 3,
  },
  title: {
    color: "#F5F2EE",
    fontSize: 13,
    fontWeight: "700",
  },
  detail: {
    color: "#C6BEB7",
    fontSize: 12,
    lineHeight: 17,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  actionBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: "rgba(217, 119, 87, 0.18)",
    borderWidth: 1,
    borderColor: "rgba(217, 119, 87, 0.5)",
  },
  actionBtnText: {
    color: "#F09B7A",
    fontSize: 11,
    fontWeight: "700",
  },
  closeBtn: {
    width: 28,
    height: 28,
    borderRadius: 8,
    backgroundColor: "rgba(255, 255, 255, 0.06)",
    alignItems: "center",
    justifyContent: "center",
  },
});
