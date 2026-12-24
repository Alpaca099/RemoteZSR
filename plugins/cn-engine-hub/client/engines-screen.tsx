import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  openExternalUrl,
  useRpc,
  useSubscription,
  useWorkspaces,
  type PluginScreenProps,
} from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ENGINE_CATALOG,
  bindEngineRpc,
  checkEngineUpdatesRpc,
  engineInstallLogsSub,
  engineLoginEventsSub,
  getHubSnapshotRpc,
  installEngineRpc,
  loginCancelRpc,
  loginEngineRpc,
  loginInputRpc,
  openTuiRpc,
  updateEnginesRpc,
  type EngineId,
  type EngineInstallProgress,
  type EngineInstallStage,
  type EngineStatusView,
} from "../shared/contracts.js";
import { useHubStyles } from "./styles.js";

const EMPTY_SUB_INPUT = {};

type LoginModalPhase = "idle" | "starting" | "url" | "completed" | "failed" | "canceled";

interface LoginModalState {
  open: boolean;
  engineId: EngineId | null;
  engineName: string;
  sessionId: string | null;
  phase: LoginModalPhase;
  authUrl: string | null;
  logs: string[];
  codeInput: string;
}

const INITIAL_LOGIN_STATE: LoginModalState = {
  open: false,
  engineId: null,
  engineName: "",
  sessionId: null,
  phase: "idle",
  authUrl: null,
  logs: [],
  codeInput: "",
};

function isEngineId(value: string | undefined): value is EngineId {
  return Boolean(value && ENGINE_CATALOG.some((item) => item.id === value));
}

function getEngineDisplayName(engineId: EngineId): string {
  return ENGINE_CATALOG.find((item) => item.id === engineId)?.name ?? engineId;
}

export interface EnginesScreenProps extends PluginScreenProps {
  onOpenWorkspaceTerminal?: (workspaceId: string, terminalId: string) => void;
}

/**
 * Screen 1: CLI Engine Center — manages installing, updating, enabling, and signing in to
 * official vendor CLIs right inside Paseo without touching external terminals.
 */
export function EnginesScreen({
  theme,
  layout,
  host,
  params,
  openScreen,
  navigation,
  onOpenWorkspaceTerminal,
}: EnginesScreenProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const workspaces = useWorkspaces();
  const [installLogs, setInstallLogs] = useState<string[]>([]);
  const [liveProgress, setLiveProgress] = useState<
    Partial<Record<EngineId, EngineInstallProgress>>
  >({});
  const [loginState, setLoginState] = useState<LoginModalState>(INITIAL_LOGIN_STATE);
  const autoLoginHandledRef = useRef<string | null>(null);
  const detachedBrowserSessionRef = useRef<string | null>(null);

  const getSnapshot = useRpc(getHubSnapshotRpc);
  const installEngine = useRpc(installEngineRpc);
  const checkEngineUpdates = useRpc(checkEngineUpdatesRpc);
  const updateEngines = useRpc(updateEnginesRpc);
  const bindEngine = useRpc(bindEngineRpc);
  const loginEngine = useRpc(loginEngineRpc);
  const loginInput = useRpc(loginInputRpc);
  const loginCancel = useRpc(loginCancelRpc);
  const openTui = useRpc(openTuiRpc);

  const activeWorkspace = useMemo(
    () => workspaces.find((ws) => ws.hostId === host.id) ?? workspaces[0] ?? null,
    [workspaces, host.id],
  );

  const queryKey = useMemo(() => ["cn-engine-hub", "snapshot", host.id], [host.id]);
  const snapshotQuery = useQuery({
    queryKey,
    queryFn: () => getSnapshot({ refreshVersions: false }),
  });

  const refreshSnapshot = useCallback(
    async (refreshVersions = false) => {
      const fresh = await getSnapshot({ refreshVersions });
      queryClient.setQueryData(queryKey, fresh);
      void queryClient.invalidateQueries({ queryKey: ["cn-engine-hub", "composer-options"] });
    },
    [getSnapshot, queryClient, queryKey],
  );

  useSubscription(engineInstallLogsSub, EMPTY_SUB_INPUT, (event) => {
    if (event.progress) {
      setLiveProgress((prev) => ({ ...prev, [event.engineId]: event.progress }));
    }
    if (event.line.trim()) {
      const tag = `[${event.engineId}] ${event.line}`;
      setInstallLogs((prev) => [...prev.slice(-39), tag]);
    }
    if (event.phase === "completed" || event.phase === "failed") {
      void refreshSnapshot(true);
    }
  });

  useSubscription(engineLoginEventsSub, EMPTY_SUB_INPUT, (event) => {
    let completedNow = false;
    setLoginState((prev) => {
      if (!prev.open || prev.engineId !== event.engineId) {
        return prev;
      }
      if (prev.sessionId && prev.sessionId !== event.sessionId) {
        return prev;
      }
      if (!prev.sessionId && event.phase === "canceled") {
        return prev;
      }

      const nextSessionId = prev.sessionId ?? event.sessionId;
      const nextLogs = event.line ? [...prev.logs.slice(-39), event.line] : prev.logs;
      const nextUrl = event.url ? event.url : prev.authUrl;

      let nextPhase = prev.phase;
      if (event.phase === "url") {
        nextPhase = "url";
      } else if (event.phase === "completed") {
        nextPhase = "completed";
        completedNow = true;
      } else if (event.phase === "failed") {
        nextPhase = "failed";
      } else if (event.phase === "canceled") {
        nextPhase = "canceled";
      } else if (event.phase === "started" && prev.phase === "idle") {
        nextPhase = "starting";
      }

      return {
        ...prev,
        sessionId: nextSessionId,
        phase: nextPhase,
        authUrl: nextUrl,
        logs: nextLogs,
      };
    });

    if (event.phase === "completed") {
      void refreshSnapshot(true);
    }
    if (completedNow) {
      toast.show(
        `${getEngineDisplayName(event.engineId)} 官方账号已完成登录！您现在可以关闭浏览器授权页并直接开始对话。`,
        {
          variant: "success",
        },
      );
    }
  });

  const installMutation = useMutation({
    mutationFn: (engineId: EngineId) => installEngine({ engineId }),
    onMutate: (engineId) => {
      const target = snapshotQuery.data?.engines.find((e) => e.id === engineId);
      if (target?.installMethod === "npm") {
        const op = target.installed ? "update" : "install";
        setLiveProgress((prev) => ({
          ...prev,
          [engineId]: {
            operation: op,
            stage: "preparing",
            stageLabel: op === "update" ? "正在启动更新任务…" : "正在启动国内镜像安装…",
            percent: 4,
            packagesFetched: 0,
            elapsedMs: 0,
            detail: `${target.npmPackage ?? engineId}@latest`,
            updatedAt: Date.now(),
          },
        }));
      }
    },
    onSuccess: (res) => {
      toast.show(res.message, { variant: res.ok ? "success" : "warning" });
      void refreshSnapshot(true);
    },
    onError: (err, engineId) => {
      const msg = err instanceof Error ? err.message : String(err);
      setLiveProgress((prev) => ({
        ...prev,
        [engineId]: {
          operation: "install",
          stage: "failed",
          stageLabel: "安装请求失败",
          percent: prev[engineId]?.percent ?? 0,
          packagesFetched: prev[engineId]?.packagesFetched ?? 0,
          elapsedMs: prev[engineId]?.elapsedMs ?? 0,
          detail: msg,
          updatedAt: Date.now(),
        },
      }));
      toast.error(msg);
    },
  });

  const checkUpdatesMutation = useMutation({
    mutationFn: () => checkEngineUpdates({}),
    onSuccess: (res) => {
      toast.show(res.message, {
        variant: res.updatesAvailable > 0 ? "info" : "success",
      });
      void refreshSnapshot(false);
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const updateAllMutation = useMutation({
    mutationFn: () => updateEngines({}),
    onSuccess: (res) => {
      toast.show(res.message, { variant: res.ok ? "success" : "warning" });
      void refreshSnapshot(true);
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const bindMutation = useMutation({
    mutationFn: (vars: { engineId: EngineId; enabled: boolean }) => bindEngine(vars),
    onSuccess: (res) => {
      toast.show(res.message, { variant: res.ok ? "success" : "warning" });
      void refreshSnapshot(true);
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const loginStartMutation = useMutation({
    mutationFn: (engineId: EngineId) => loginEngine({ engineId }),
    onSuccess: (res, engineId) => {
      setLoginState((prev) => {
        if (!prev.open || prev.engineId !== engineId) return prev;
        if (!res.ok) {
          return {
            ...prev,
            phase: "failed",
            logs: [...prev.logs, res.message],
          };
        }
        return {
          ...prev,
          sessionId: prev.sessionId ?? res.sessionId,
        };
      });
      if (!res.ok) {
        toast.show(res.message, { variant: "warning" });
      }
    },
    onError: (err, engineId) => {
      const msg = err instanceof Error ? err.message : String(err);
      setLoginState((prev) => {
        if (!prev.open || prev.engineId !== engineId) return prev;
        return {
          ...prev,
          phase: "failed",
          logs: [...prev.logs, `请求启动登录失败：${msg}`],
        };
      });
      toast.error(msg);
    },
  });

  const loginInputMutation = useMutation({
    mutationFn: (vars: { sessionId: string; text: string }) => loginInput(vars),
    onSuccess: (res) => {
      toast.show(res.message, { variant: res.ok ? "info" : "warning" });
      if (res.ok) {
        setLoginState((prev) => ({ ...prev, codeInput: "" }));
      }
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const openTuiMutation = useMutation({
    mutationFn: (engineId: EngineId) => {
      if (!activeWorkspace) {
        return Promise.resolve({
          ok: false,
          terminalId: null,
          reused: false,
          title: "高级交互",
          message: "请先打开或新建一个工作区，再启动应用内高级交互面板",
        });
      }
      return openTui({
        workspaceId: activeWorkspace.id,
        engineId,
      });
    },
    onSuccess: (res) => {
      toast.show(res.message, { variant: res.ok ? "info" : "warning" });
      if (res.ok && res.terminalId && activeWorkspace) {
        onOpenWorkspaceTerminal?.(activeWorkspace.id, res.terminalId);
        navigation?.openWorkspace({
          workspaceId: activeWorkspace.id,
          serverId: activeWorkspace.hostId,
        });
      }
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const triggerStartLogin = loginStartMutation.mutate;

  const startInAppLogin = useCallback(
    (engineId: EngineId) => {
      detachedBrowserSessionRef.current = null;
      const engineName = getEngineDisplayName(engineId);
      setLoginState({
        open: true,
        engineId,
        engineName,
        sessionId: null,
        phase: "starting",
        authUrl: null,
        logs: [`正在准备 ${engineName} 官方登录流程，请稍候…`],
        codeInput: "",
      });
      triggerStartLogin(engineId);
    },
    [triggerStartLogin],
  );

  // Auto-open the In-App OAuth Login Modal when redirected from chat `/login` command
  useEffect(() => {
    const requested = params.loginEngine;
    if (!isEngineId(requested)) return;
    const key = `${requested}:${params.loginNonce ?? ""}`;
    if (autoLoginHandledRef.current === key) return;
    autoLoginHandledRef.current = key;
    startInAppLogin(requested);
  }, [params.loginEngine, params.loginNonce, startInAppLogin]);

  const handleLoginModalOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen) return;
      const current = loginState;
      const isActiveSession =
        current.sessionId !== null && (current.phase === "starting" || current.phase === "url");
      const keepAliveForBrowser =
        current.sessionId !== null && detachedBrowserSessionRef.current === current.sessionId;
      if (isActiveSession && current.sessionId && !keepAliveForBrowser) {
        void loginCancel({ sessionId: current.sessionId }).catch(() => undefined);
      }
      setLoginState(INITIAL_LOGIN_STATE);
      if (current.phase === "completed") {
        void refreshSnapshot(true);
      }
    },
    [loginCancel, loginState, refreshSnapshot],
  );

  const handleOpenInSystemBrowser = useCallback(async () => {
    if (!loginState.authUrl) return;
    if (loginState.sessionId) {
      detachedBrowserSessionRef.current = loginState.sessionId;
    }
    try {
      await openExternalUrl(loginState.authUrl);
      toast.show("已调用系统浏览器打开官方授权页（后台授权服务将保持运行直至登录完成）", {
        variant: "info",
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }, [loginState.authUrl, loginState.sessionId, toast]);

  const handleOpenInBuiltinBrowser = useCallback(() => {
    if (!loginState.authUrl || !navigation?.openBrowser || !activeWorkspace) return;
    if (loginState.sessionId) {
      detachedBrowserSessionRef.current = loginState.sessionId;
    }
    setLoginState(INITIAL_LOGIN_STATE);
    navigation.openBrowser({
      url: loginState.authUrl,
      workspaceId: activeWorkspace.id,
      serverId: activeWorkspace.hostId,
    });
    toast.show(
      loginState.engineId === "dsh"
        ? "已在内置浏览器打开 DeepSeek Harness 授权页，登录后将自动同步凭证"
        : "已在内置浏览器打开授权页（如国外厂商网站无法直连，请开启全局代理或改用默认浏览器打开）",
      {
        variant: "info",
      },
    );
  }, [
    activeWorkspace,
    loginState.authUrl,
    loginState.engineId,
    loginState.sessionId,
    navigation,
    toast,
  ]);

  const handleCopyAuthUrl = useCallback(async () => {
    if (!loginState.authUrl) return;
    try {
      await copyText(loginState.authUrl);
      toast.show("已复制官方登录链接，可粘贴到任意浏览器打开", { variant: "success" });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }, [loginState.authUrl, toast]);

  const handleSubmitCode = useCallback(() => {
    if (!loginState.sessionId) {
      toast.show("登录进程尚未就绪或已结束，请先点击「重新获取链接」", { variant: "warning" });
      return;
    }
    const trimmed = loginState.codeInput.trim();
    if (!trimmed) {
      toast.show("请先粘贴网页上生成的授权码（Code）", { variant: "warning" });
      return;
    }
    loginInputMutation.mutate({ sessionId: loginState.sessionId, text: trimmed });
  }, [loginInputMutation, loginState.codeInput, loginState.sessionId, toast]);

  const styles = useHubStyles(theme, layout.compact);
  const data = snapshotQuery.data;
  const updatableCount = useMemo(
    () => (data?.engines ?? []).filter((engine) => engine.updateAvailable).length,
    [data?.engines],
  );
  const canUseBuiltinBrowser = Boolean(navigation?.openBrowser && activeWorkspace);
  const canSubmitCode = Boolean(
    loginState.sessionId &&
    (loginState.phase === "starting" || loginState.phase === "url") &&
    !loginInputMutation.isPending,
  );

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <View style={styles.headerTextWrap}>
          <Text style={styles.title}>CLI 引擎中心</Text>
          <Text style={styles.subtitle}>
            保留各厂商官方原版 CLI，隔离一键安装并绑定到 LMP，零命令行操作
          </Text>
        </View>
        <View style={styles.rowInline}>
          {updatableCount > 0 ? (
            <Pressable
              accessibilityRole="button"
              style={styles.primaryBtn}
              disabled={updateAllMutation.isPending || installMutation.isPending}
              onPress={() => updateAllMutation.mutate()}
            >
              <Icon name="ArrowUpCircle" size={14} color={theme.colors.accentForeground} />
              <Text style={styles.primaryBtnText}>
                {updateAllMutation.isPending ? "批量更新中…" : `一键更新 (${updatableCount})`}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            style={styles.secondaryBtn}
            disabled={checkUpdatesMutation.isPending}
            onPress={() => checkUpdatesMutation.mutate()}
          >
            <Icon name="Sparkles" size={14} color={theme.colors.accent} />
            <Text style={styles.secondaryBtnText}>
              {checkUpdatesMutation.isPending ? "检查中…" : "检查更新"}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            style={styles.secondaryBtn}
            onPress={() => openScreen({ screenId: "routes" })}
          >
            <Icon name="Route" size={14} color={theme.colors.foreground} />
            <Text style={styles.secondaryBtnText}>管理 API 与模型路由</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            style={styles.secondaryBtn}
            onPress={() => void refreshSnapshot(true)}
          >
            <Icon name="RefreshCw" size={14} color={theme.colors.foreground} />
            <Text style={styles.secondaryBtnText}>刷新检测</Text>
          </Pressable>
        </View>
      </View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        {snapshotQuery.isLoading ? (
          <Text style={styles.mutedText}>正在检测本机已安装的 CLI 引擎…</Text>
        ) : snapshotQuery.isError ? (
          <Text style={styles.dangerText}>
            加载失败：
            {snapshotQuery.error instanceof Error ? snapshotQuery.error.message : "未知错误"}
          </Text>
        ) : data ? (
          <View style={styles.sectionStack}>
            <View style={styles.infoBanner}>
              <Icon name="ShieldCheck" size={16} color={theme.colors.statusSuccess} />
              <Text style={styles.infoBannerText}>
                DeepSeek Harness (DSH) 已设为默认预装引擎，首次启动自动通过国内镜像预装并注册原生
                ACP；所有托管 CLI
                的安装与更新均支持实时进度条，并在空闲时自动静默升级。各引擎原生插件、Skills 与 MCP
                均自动兼容继承。
              </Text>
            </View>

            {data.engines.map((engine) => {
              const effectiveProgress = liveProgress[engine.id] ?? engine.progress;
              return (
                <EngineCard
                  key={engine.id}
                  engine={engine}
                  progress={effectiveProgress}
                  theme={theme}
                  styles={styles}
                  busy={
                    installMutation.isPending ||
                    updateAllMutation.isPending ||
                    bindMutation.isPending ||
                    openTuiMutation.isPending
                  }
                  canOpenTui={Boolean(activeWorkspace)}
                  onInstall={() => installMutation.mutate(engine.id)}
                  onDismissProgress={() =>
                    setLiveProgress((prev) => {
                      const next = { ...prev };
                      delete next[engine.id];
                      return next;
                    })
                  }
                  onToggleEnable={() =>
                    bindMutation.mutate({
                      engineId: engine.id,
                      enabled: !engine.paseoEnabled,
                    })
                  }
                  onLogin={() => startInAppLogin(engine.id)}
                  onOpenTui={() => openTuiMutation.mutate(engine.id)}
                  onOpenDocs={() => void openExternalUrl(engine.docsUrl)}
                />
              );
            })}

            {installLogs.length > 0 ? (
              <View style={styles.card}>
                <View style={styles.rowBetween}>
                  <Text style={styles.cardTitle}>安装与绑定实时日志</Text>
                  <Pressable onPress={() => setInstallLogs([])}>
                    <Text style={styles.linkText}>清空</Text>
                  </Pressable>
                </View>
                <View style={styles.logBox}>
                  {installLogs.map((line, idx) => (
                    <Text key={`${idx}-${line.slice(0, 12)}`} style={styles.logLine}>
                      {line}
                    </Text>
                  ))}
                </View>
              </View>
            ) : null}
          </View>
        ) : null}
      </ScrollView>

      {/* In-App Official OAuth Login Modal (Zero external terminal popups) */}
      <Modal
        title={`${loginState.engineName || "CLI"} 官方账号登录`}
        open={loginState.open}
        onOpenChange={handleLoginModalOpenChange}
      >
        <Modal.Content>
          <View style={styles.sectionStack}>
            {/* Live status banner */}
            <View style={styles.infoBanner}>
              <Icon
                name={
                  loginState.phase === "completed"
                    ? "CheckCircle2"
                    : loginState.phase === "failed"
                      ? "AlertTriangle"
                      : loginState.authUrl
                        ? "Globe"
                        : "Loader"
                }
                size={18}
                color={
                  loginState.phase === "completed"
                    ? theme.colors.statusSuccess
                    : loginState.phase === "failed"
                      ? theme.colors.statusDanger
                      : theme.colors.accent
                }
              />
              <Text style={styles.infoBannerText}>
                {loginState.phase === "completed"
                  ? `✅ ${loginState.engineName} 官方账号已完成登录！登录凭证已自动同步并刷新模型列表，您现在可以关闭浏览器授权页，点下方「完成并关闭」即可直接开聊。`
                  : loginState.phase === "failed"
                    ? "登录流程未完成或异常退出。请检查网络代理后点击「重新获取链接」重试。"
                    : loginState.authUrl
                      ? loginState.engineId === "dsh"
                        ? "已启动 DeepSeek Harness 本地官方授权页！点击下方按钮在内置或系统浏览器中登录 DeepSeek 官方账号，完成后将自动同步凭证。"
                        : loginState.engineId === "codex"
                          ? "已捕获 OpenAI 官方授权链接（系统浏览器可能已自动打开；如未打开，请点击下方按钮登录）。"
                          : "已捕获官方 OAuth 授权链接！请点击下方按钮在浏览器中完成登录。"
                      : `正在向 ${loginState.engineName} 请求官方授权链接，通常需要 1~3 秒…`}
              </Text>
            </View>

            {/* Captured OAuth URL & Browser Action Buttons */}
            {loginState.authUrl ? (
              <View style={styles.urlBox}>
                <Text style={styles.fieldLabel}>官方授权链接</Text>
                <Text style={styles.urlText} selectable numberOfLines={3}>
                  {loginState.authUrl}
                </Text>
                <View style={styles.actionRow}>
                  <Pressable
                    accessibilityRole="button"
                    style={styles.primaryBtn}
                    onPress={() => void handleOpenInSystemBrowser()}
                  >
                    <Icon name="ExternalLink" size={14} color={theme.colors.accentForeground} />
                    <Text style={styles.primaryBtnText}>在系统浏览器打开登录</Text>
                  </Pressable>

                  {canUseBuiltinBrowser ? (
                    <Pressable
                      accessibilityRole="button"
                      style={styles.secondaryBtn}
                      onPress={handleOpenInBuiltinBrowser}
                    >
                      <Icon name="Globe" size={14} color={theme.colors.accent} />
                      <Text style={styles.secondaryBtnText}>在内置浏览器打开</Text>
                    </Pressable>
                  ) : null}

                  <Pressable
                    accessibilityRole="button"
                    style={styles.secondaryBtn}
                    onPress={() => void handleCopyAuthUrl()}
                  >
                    <Icon name="Copy" size={14} color={theme.colors.foreground} />
                    <Text style={styles.secondaryBtnText}>复制链接</Text>
                  </Pressable>
                </View>
                <Text style={styles.mutedSmall}>
                  {loginState.engineId === "dsh"
                    ? "提示：DeepSeek Harness 授权页运行在本机 127.0.0.1，国内直连无需代理；登录完成后关闭本弹窗或等待自动检测即可。"
                    : "提示：国外厂商网站取决于当前网络环境，可能无法直连；如内置浏览器无法打开，请开启全局代理或改用「在系统浏览器打开登录」。"}
                </Text>
              </View>
            ) : null}

            {/* Optional Authorization Code / Stdin Input */}
            {loginState.phase !== "completed" && loginState.engineId !== "dsh" ? (
              <View style={styles.formStack}>
                <Text style={styles.fieldLabel}>
                  授权码提交（可选：仅当网页授权后提示复制授权码或回调链接时使用）
                </Text>
                <View style={styles.codeInputRow}>
                  <View style={styles.codeInputFlex}>
                    <TextInput
                      style={styles.input}
                      value={loginState.codeInput}
                      onChangeText={(codeInput) =>
                        setLoginState((prev) => ({ ...prev, codeInput }))
                      }
                      placeholder="粘贴网页返回的授权码或完整回调链接…"
                      placeholderTextColor={theme.colors.foregroundMuted}
                      autoCapitalize="none"
                      autoCorrect={false}
                      editable={canSubmitCode}
                    />
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    style={styles.primaryBtn}
                    disabled={!canSubmitCode || !loginState.codeInput.trim()}
                    onPress={handleSubmitCode}
                  >
                    <Icon name="Send" size={14} color={theme.colors.accentForeground} />
                    <Text style={styles.primaryBtnText}>
                      {loginInputMutation.isPending ? "提交中…" : "提交授权码"}
                    </Text>
                  </Pressable>
                </View>
              </View>
            ) : null}

            {/* Live Process Output */}
            <View style={styles.formStack}>
              <Text style={styles.fieldLabel}>登录实时进度</Text>
              <View style={styles.logBox}>
                {loginState.logs.map((line, idx) => (
                  <Text key={`${idx}-${line.slice(0, 12)}`} style={styles.logLine} selectable>
                    {line}
                  </Text>
                ))}
              </View>
            </View>

            {/* Footer Controls */}
            <View style={styles.actionRow}>
              {loginState.engineId && loginState.phase !== "completed" ? (
                <Pressable
                  accessibilityRole="button"
                  style={styles.secondaryBtn}
                  disabled={loginStartMutation.isPending}
                  onPress={() => {
                    if (loginState.engineId) {
                      startInAppLogin(loginState.engineId);
                    }
                  }}
                >
                  <Icon name="RefreshCw" size={14} color={theme.colors.foreground} />
                  <Text style={styles.secondaryBtnText}>重新获取链接</Text>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="button"
                style={loginState.phase === "completed" ? styles.primaryBtn : styles.secondaryBtn}
                onPress={() => handleLoginModalOpenChange(false)}
              >
                <Text
                  style={
                    loginState.phase === "completed"
                      ? styles.primaryBtnText
                      : styles.secondaryBtnText
                  }
                >
                  {loginState.phase === "completed" ? "完成并关闭" : "取消 / 关闭"}
                </Text>
              </Pressable>
            </View>
          </View>
        </Modal.Content>
      </Modal>
    </View>
  );
}

const PROGRESS_STEPS: readonly { id: EngineInstallStage; label: string }[] = [
  { id: "preparing", label: "准备" },
  { id: "resolving", label: "解析" },
  { id: "downloading", label: "下载" },
  { id: "extracting", label: "解压" },
  { id: "verifying", label: "校验" },
  { id: "binding", label: "绑定" },
  { id: "completed", label: "完成" },
];

function formatElapsedSec(elapsedMs: number): string {
  const sec = Math.max(0, Math.floor(elapsedMs / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s}s`;
}

function getOperationBadgeLabel(operation: EngineInstallProgress["operation"]): string {
  if (operation === "update") return "更新中";
  if (operation === "preinstall") return "默认预装";
  return "安装中";
}

function InstallProgressPanel({
  progress,
  theme,
  styles,
  onDismiss,
}: {
  progress: EngineInstallProgress;
  theme: PluginScreenProps["theme"];
  styles: ReturnType<typeof useHubStyles>;
  onDismiss: () => void;
}) {
  const isCompleted = progress.stage === "completed";
  const isFailed = progress.stage === "failed";
  const fillColor = isCompleted
    ? theme.colors.statusSuccess
    : isFailed
      ? theme.colors.statusDanger
      : theme.colors.accent;
  const currentStepIdx = PROGRESS_STEPS.findIndex((s) => s.id === progress.stage);
  const widthPct = `${Math.max(4, Math.min(100, progress.percent))}%` as `${number}%`;

  return (
    <View style={[styles.progressBox, { borderColor: fillColor }]}>
      <View style={styles.progressHeaderRow}>
        <View style={styles.progressTitleWrap}>
          <Icon
            name={isCompleted ? "CheckCircle2" : isFailed ? "AlertTriangle" : "Loader"}
            size={14}
            color={fillColor}
          />
          <Text style={styles.progressStageText} numberOfLines={1}>
            [{getOperationBadgeLabel(progress.operation)}] {progress.stageLabel}
          </Text>
        </View>
        <View style={styles.rowInline}>
          <Text style={[styles.progressStatsText, { color: fillColor }]}>
            {progress.percent}% · {formatElapsedSec(progress.elapsedMs)}
          </Text>
          {isCompleted || isFailed ? (
            <Pressable onPress={onDismiss}>
              <Text style={styles.linkText}>收起</Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      <View style={styles.progressTrack}>
        <View style={[styles.progressFill, { width: widthPct, backgroundColor: fillColor }]} />
      </View>

      <View style={styles.progressStepRow}>
        {PROGRESS_STEPS.map((step, idx) => {
          const isCurrent = step.id === progress.stage;
          const isReached = currentStepIdx >= 0 && idx <= currentStepIdx;
          return (
            <View
              key={step.id}
              style={[
                styles.progressStepPill,
                isCurrent || isCompleted ? styles.progressStepPillActive : null,
                isReached && !isCurrent && !isCompleted ? { opacity: 0.9 } : null,
              ]}
            >
              <Text
                style={
                  isCurrent || isCompleted ? styles.progressStepTextActive : styles.progressStepText
                }
              >
                {step.label}
              </Text>
            </View>
          );
        })}
      </View>

      {progress.detail ? (
        <Text style={styles.progressDetailText} numberOfLines={2}>
          {progress.detail}
        </Text>
      ) : null}
    </View>
  );
}

function getPrimaryActionLabel(
  engine: EngineStatusView,
  progress: EngineInstallProgress | null,
): string {
  if (
    engine.installing ||
    (progress && progress.stage !== "completed" && progress.stage !== "failed")
  ) {
    const pct = progress ? ` ${progress.percent}%` : "";
    return `${progress?.operation === "update" ? "更新中" : progress?.operation === "preinstall" ? "预装中" : "安装中"}${pct}…`;
  }
  if (engine.installMethod === "manual") {
    return engine.installed ? "重新检测并绑定" : "检测本机安装";
  }
  if (!engine.installed) return "一键国内镜像安装";
  if (engine.updateAvailable && engine.latestVersion) {
    return `立即更新至 v${engine.latestVersion}`;
  }
  return "更新 / 重新绑定";
}

function EngineCard({
  engine,
  progress,
  theme,
  styles,
  busy,
  canOpenTui,
  onInstall,
  onDismissProgress,
  onToggleEnable,
  onLogin,
  onOpenTui,
  onOpenDocs,
}: {
  engine: EngineStatusView;
  progress: EngineInstallProgress | null;
  theme: PluginScreenProps["theme"];
  styles: ReturnType<typeof useHubStyles>;
  busy: boolean;
  canOpenTui: boolean;
  onInstall: () => void;
  onDismissProgress: () => void;
  onToggleEnable: () => void;
  onLogin: () => void;
  onOpenTui: () => void;
  onOpenDocs: () => void;
}) {
  const isActivelyRunning =
    engine.installing ||
    Boolean(progress && progress.stage !== "completed" && progress.stage !== "failed");
  const statusColor = isActivelyRunning
    ? theme.colors.accent
    : engine.installed
      ? theme.colors.statusSuccess
      : theme.colors.foregroundMuted;
  const statusLabel = isActivelyRunning
    ? `${progress?.operation === "update" ? "更新中" : progress?.operation === "preinstall" ? "预装中" : "安装中"} ${progress?.percent ?? 0}%`
    : engine.installed
      ? `${engine.installSource === "managed" ? "已托管安装" : "系统已安装"}${engine.version ? ` v${engine.version}` : ""}`
      : "未安装";

  return (
    <View style={styles.card}>
      <View style={styles.rowBetween}>
        <View style={styles.headerTextWrap}>
          <View style={styles.rowInline}>
            <Text style={styles.cardTitle}>{engine.name}</Text>
            {engine.defaultPreinstall ? (
              <View style={styles.primaryBadge}>
                <Text style={styles.primaryBadgeText}>默认预装</Text>
              </View>
            ) : null}
            <View style={[styles.statusBadge, { borderColor: statusColor }]}>
              <Text style={[styles.statusBadgeText, { color: statusColor }]}>{statusLabel}</Text>
            </View>
            <View style={styles.protoBadge}>
              <Text style={styles.protoBadgeText}>
                {engine.supportsGatewayEnv ? "支持任意 cc-switch 模型" : "官方订阅直连"}
              </Text>
            </View>
            {engine.updateAvailable && engine.latestVersion ? (
              <View style={styles.warningBadge}>
                <Text style={styles.warningBadgeText}>可更新至 v{engine.latestVersion}</Text>
              </View>
            ) : null}
            {engine.paseoStatus === "available" ? (
              <View style={styles.primaryBadge}>
                <Text style={styles.primaryBadgeText}>LMP 就绪</Text>
              </View>
            ) : null}
            {engine.installed && engine.authStatus === "logged_in" ? (
              <View style={[styles.statusBadge, { borderColor: theme.colors.statusSuccess }]}>
                <Text style={[styles.statusBadgeText, { color: theme.colors.statusSuccess }]}>
                  官方已登录
                </Text>
              </View>
            ) : null}
            {engine.installed && engine.authStatus === "logged_out" ? (
              <View style={styles.warningBadge}>
                <Text style={styles.warningBadgeText}>未登录官方账号</Text>
              </View>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${engine.name} 官方说明`}
              style={styles.docLink}
              onPress={onOpenDocs}
            >
              <Icon name="BookOpen" size={13} color={theme.colors.foregroundMuted} />
              <Text style={styles.docLinkText}>官方说明</Text>
            </Pressable>
          </View>
          <Text style={styles.mutedSmall}>{engine.tagline}</Text>
          {engine.authSummary ? (
            <Text style={styles.mutedSmall}>官方登录状态：{engine.authSummary}</Text>
          ) : (
            <Text style={styles.mutedSmall}>{engine.authHint}</Text>
          )}
          {engine.binaryPath ? (
            <Text style={styles.codeText} numberOfLines={1}>
              路径: {engine.binaryPath}
            </Text>
          ) : null}
        </View>
      </View>

      {progress ? (
        <InstallProgressPanel
          progress={progress}
          theme={theme}
          styles={styles}
          onDismiss={onDismissProgress}
        />
      ) : null}

      <View style={styles.actionRow}>
        <Pressable
          accessibilityRole="button"
          style={styles.primaryBtn}
          disabled={busy || isActivelyRunning}
          onPress={onInstall}
        >
          <Icon name="Download" size={14} color={theme.colors.accentForeground} />
          <Text style={styles.primaryBtnText}>{getPrimaryActionLabel(engine, progress)}</Text>
        </Pressable>

        {engine.installed ? (
          <Pressable
            accessibilityRole="button"
            style={styles.secondaryBtn}
            disabled={busy}
            onPress={onLogin}
          >
            <Icon name="LogIn" size={14} color={theme.colors.accent} />
            <Text style={styles.secondaryBtnText}>登录官方账号</Text>
          </Pressable>
        ) : null}

        {engine.installed && canOpenTui ? (
          <Pressable
            accessibilityRole="button"
            style={styles.secondaryBtn}
            disabled={busy}
            onPress={onOpenTui}
          >
            <Icon name="PanelRight" size={14} color={theme.colors.foreground} />
            <Text style={styles.secondaryBtnText}>高级交互 (TUI)</Text>
          </Pressable>
        ) : null}

        {engine.installed ? (
          <Pressable
            accessibilityRole="button"
            style={styles.secondaryBtn}
            disabled={busy}
            onPress={onToggleEnable}
          >
            <Text style={styles.secondaryBtnText}>
              {engine.paseoEnabled ? "停用" : "在 LMP 中启用"}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
