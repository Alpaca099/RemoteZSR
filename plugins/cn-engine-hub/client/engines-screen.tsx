import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  openExternalUrl,
  useRpc,
  useSubscription,
  useTranslation,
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
import { hubMessages } from "./messages.js";
import { useHubLocale } from "./use-hub-locale.js";
import { ENGINE_TEXT_KEYS } from "./catalog-i18n.js";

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
  const { t, locale } = useTranslation(hubMessages);
  useHubLocale(locale);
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
        t("engines.loginCompletedToast", { name: getEngineDisplayName(event.engineId) }),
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
            stageLabel: op === "update" ? t("engines.startingUpdate") : t("engines.startingInstall"),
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
          stageLabel: t("engines.installRequestFailed"),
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
          logs: [...prev.logs, t("engines.loginStartFailedLog", { message: msg })],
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
          title: t("engines.tuiTitle"),
          message: t("engines.tuiNeedWorkspace"),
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
        logs: [t("engines.preparingLoginLog", { name: engineName })],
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
      toast.show(t("engines.openedExternalBrowser"), {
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
        ? t("engines.openedBuiltinDsh")
        : t("engines.openedBuiltinOther"),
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
      toast.show(t("engines.copiedLoginLink"), { variant: "success" });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }, [loginState.authUrl, toast]);

  const handleSubmitCode = useCallback(() => {
    if (!loginState.sessionId) {
      toast.show(t("engines.loginNotReady"), { variant: "warning" });
      return;
    }
    const trimmed = loginState.codeInput.trim();
    if (!trimmed) {
      toast.show(t("engines.pasteCodeFirst"), { variant: "warning" });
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
          <Text style={styles.title}>{t("engines.headerTitle")}</Text>
          <Text style={styles.subtitle}>{t("engines.headerSubtitle")}</Text>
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
                {updateAllMutation.isPending
                  ? t("engines.updatingAll")
                  : t("engines.updateAll", { count: updatableCount })}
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
              {checkUpdatesMutation.isPending ? t("engines.checking") : t("engines.checkUpdates")}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            style={styles.secondaryBtn}
            onPress={() => openScreen({ screenId: "routes" })}
          >
            <Icon name="Route" size={14} color={theme.colors.foreground} />
            <Text style={styles.secondaryBtnText}>{t("engines.manageRoutes")}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            style={styles.secondaryBtn}
            onPress={() => void refreshSnapshot(true)}
          >
            <Icon name="RefreshCw" size={14} color={theme.colors.foreground} />
            <Text style={styles.secondaryBtnText}>{t("engines.refreshCheck")}</Text>
          </Pressable>
        </View>
      </View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        {snapshotQuery.isLoading ? (
          <Text style={styles.mutedText}>{t("engines.detecting")}</Text>
        ) : snapshotQuery.isError ? (
          <Text style={styles.dangerText}>
            {t("engines.loadFailed", {
              error:
                snapshotQuery.error instanceof Error
                  ? snapshotQuery.error.message
                  : t("engines.unknownError"),
            })}
          </Text>
        ) : data ? (
          <View style={styles.sectionStack}>
            <View style={styles.infoBanner}>
              <Icon name="ShieldCheck" size={16} color={theme.colors.statusSuccess} />
              <Text style={styles.infoBannerText}>{t("engines.dshBanner")}</Text>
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
                  <Text style={styles.cardTitle}>{t("engines.installLogsTitle")}</Text>
                  <Pressable onPress={() => setInstallLogs([])}>
                    <Text style={styles.linkText}>{t("engines.clear")}</Text>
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
        title={t("engines.loginModalTitle", { name: loginState.engineName || "CLI" })}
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
                  ? t("engines.loginCompletedBody", { name: loginState.engineName })
                  : loginState.phase === "failed"
                    ? t("engines.loginFailedBody")
                    : loginState.authUrl
                      ? loginState.engineId === "dsh"
                        ? t("engines.loginDshBody")
                        : loginState.engineId === "codex"
                          ? t("engines.loginOpenAiBody")
                          : t("engines.loginGenericBody")
                      : t("engines.loginStartingBody", { name: loginState.engineName })}
              </Text>
            </View>

            {/* Captured OAuth URL & Browser Action Buttons */}
            {loginState.authUrl ? (
              <View style={styles.urlBox}>
                <Text style={styles.fieldLabel}>{t("engines.authLinkLabel")}</Text>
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
                    <Text style={styles.primaryBtnText}>{t("engines.openInSystemBrowser")}</Text>
                  </Pressable>

                  {canUseBuiltinBrowser ? (
                    <Pressable
                      accessibilityRole="button"
                      style={styles.secondaryBtn}
                      onPress={handleOpenInBuiltinBrowser}
                    >
                      <Icon name="Globe" size={14} color={theme.colors.accent} />
                      <Text style={styles.secondaryBtnText}>{t("engines.openInBuiltinBrowser")}</Text>
                    </Pressable>
                  ) : null}

                  <Pressable
                    accessibilityRole="button"
                    style={styles.secondaryBtn}
                    onPress={() => void handleCopyAuthUrl()}
                  >
                    <Icon name="Copy" size={14} color={theme.colors.foreground} />
                    <Text style={styles.secondaryBtnText}>{t("engines.copyLink")}</Text>
                  </Pressable>
                </View>
                <Text style={styles.mutedSmall}>
                  {loginState.engineId === "dsh"
                    ? t("engines.hintDsh")
                    : t("engines.hintOther")}
                </Text>
              </View>
            ) : null}

            {/* Optional Authorization Code / Stdin Input */}
            {loginState.phase !== "completed" && loginState.engineId !== "dsh" ? (
              <View style={styles.formStack}>
                <Text style={styles.fieldLabel}>{t("engines.codeSubmitLabel")}</Text>
                <View style={styles.codeInputRow}>
                  <View style={styles.codeInputFlex}>
                    <TextInput
                      style={styles.input}
                      value={loginState.codeInput}
                      onChangeText={(codeInput) =>
                        setLoginState((prev) => ({ ...prev, codeInput }))
                      }
                      placeholder={t("engines.codePlaceholder")}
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
                      {loginInputMutation.isPending ? t("engines.submitting") : t("engines.submitCode")}
                    </Text>
                  </Pressable>
                </View>
              </View>
            ) : null}

            {/* Live Process Output */}
            <View style={styles.formStack}>
              <Text style={styles.fieldLabel}>{t("engines.liveProgressLabel")}</Text>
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
                  <Text style={styles.secondaryBtnText}>{t("engines.refreshLink")}</Text>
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
                  {loginState.phase === "completed" ? t("engines.doneClose") : t("engines.cancelClose")}
                </Text>
              </Pressable>
            </View>
          </View>
        </Modal.Content>
      </Modal>
    </View>
  );
}

const PROGRESS_STEPS = [
  { id: "preparing", labelKey: "engines.stagePreparing" },
  { id: "resolving", labelKey: "engines.stageResolving" },
  { id: "downloading", labelKey: "engines.stageDownloading" },
  { id: "extracting", labelKey: "engines.stageExtracting" },
  { id: "verifying", labelKey: "engines.stageVerifying" },
  { id: "binding", labelKey: "engines.stageBinding" },
  { id: "completed", labelKey: "engines.stageCompleted" },
] as const satisfies readonly { id: EngineInstallStage; labelKey: string }[];

function formatElapsedSec(elapsedMs: number): string {
  const sec = Math.max(0, Math.floor(elapsedMs / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s}s`;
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
  const { t } = useTranslation(hubMessages);
  const isCompleted = progress.stage === "completed";
  const isFailed = progress.stage === "failed";
  const operationLabel =
    progress.operation === "update"
      ? t("engines.updating")
      : progress.operation === "preinstall"
        ? t("engines.defaultPreinstall")
        : t("engines.installing");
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
            [{operationLabel}] {progress.stageLabel}
          </Text>
        </View>
        <View style={styles.rowInline}>
          <Text style={[styles.progressStatsText, { color: fillColor }]}>
            {progress.percent}% · {formatElapsedSec(progress.elapsedMs)}
          </Text>
          {isCompleted || isFailed ? (
            <Pressable onPress={onDismiss}>
              <Text style={styles.linkText}>{t("engines.collapse")}</Text>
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
                {t(step.labelKey)}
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
  const { t } = useTranslation(hubMessages);
  const catalogMeta = ENGINE_TEXT_KEYS[engine.id];
  const isActivelyRunning =
    engine.installing ||
    Boolean(progress && progress.stage !== "completed" && progress.stage !== "failed");
  const statusColor = isActivelyRunning
    ? theme.colors.accent
    : engine.installed
      ? theme.colors.statusSuccess
      : theme.colors.foregroundMuted;
  const primaryActionLabel = (() => {
    if (
      engine.installing ||
      (progress && progress.stage !== "completed" && progress.stage !== "failed")
    ) {
      const pct = progress ? ` ${progress.percent}%` : "";
      const label =
        progress?.operation === "update"
          ? t("engines.updating")
          : progress?.operation === "preinstall"
            ? t("engines.preinstalling")
            : t("engines.installing");
      return `${label}${pct}…`;
    }
    if (engine.installMethod === "manual") {
      return engine.installed ? t("engines.detectingAction") : t("engines.detectLocalInstall");
    }
    if (!engine.installed) return t("engines.installFromMirror");
    if (engine.updateAvailable && engine.latestVersion) {
      return t("engines.updateTo", { version: engine.latestVersion });
    }
    return t("engines.updateRebind");
  })();
  const statusLabel = isActivelyRunning
    ? `${progress?.operation === "update" ? t("engines.updating") : progress?.operation === "preinstall" ? t("engines.preinstalling") : t("engines.installing")} ${progress?.percent ?? 0}%`
    : engine.installed
      ? `${engine.installSource === "managed" ? t("engines.managedInstalled") : t("engines.systemInstalled")}${engine.version ? ` v${engine.version}` : ""}`
      : t("engines.notInstalled");

  return (
    <View style={styles.card}>
      <View style={styles.rowBetween}>
        <View style={styles.headerTextWrap}>
          <View style={styles.rowInline}>
            <Text style={styles.cardTitle}>{engine.name}</Text>
            {engine.defaultPreinstall ? (
              <View style={styles.primaryBadge}>
                <Text style={styles.primaryBadgeText}>{t("engines.defaultPreinstall")}</Text>
              </View>
            ) : null}
            <View style={[styles.statusBadge, { borderColor: statusColor }]}>
              <Text style={[styles.statusBadgeText, { color: statusColor }]}>{statusLabel}</Text>
            </View>
            <View style={styles.protoBadge}>
              <Text style={styles.protoBadgeText}>
                {engine.supportsGatewayEnv ? t("engines.protoAnyModel") : t("engines.protoOfficial")}
              </Text>
            </View>
            {engine.updateAvailable && engine.latestVersion ? (
              <View style={styles.warningBadge}>
                <Text style={styles.warningBadgeText}>
                  {t("engines.updateAvailable", { version: engine.latestVersion })}
                </Text>
              </View>
            ) : null}
            {engine.paseoStatus === "available" ? (
              <View style={styles.primaryBadge}>
                <Text style={styles.primaryBadgeText}>{t("engines.lmpReady")}</Text>
              </View>
            ) : null}
            {engine.installed && engine.authStatus === "logged_in" ? (
              <View style={[styles.statusBadge, { borderColor: theme.colors.statusSuccess }]}>
                <Text style={[styles.statusBadgeText, { color: theme.colors.statusSuccess }]}>
                  {t("engines.officialLoggedIn")}
                </Text>
              </View>
            ) : null}
            {engine.installed && engine.authStatus === "logged_out" ? (
              <View style={styles.warningBadge}>
                <Text style={styles.warningBadgeText}>{t("engines.officialLoggedOut")}</Text>
              </View>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("engines.docsAria", { name: engine.name })}
              style={styles.docLink}
              onPress={onOpenDocs}
            >
              <Icon name="BookOpen" size={13} color={theme.colors.foregroundMuted} />
              <Text style={styles.docLinkText}>{t("engines.docs")}</Text>
            </Pressable>
          </View>
          <Text style={styles.mutedSmall}>
            {catalogMeta ? t(catalogMeta.tagline as never) : engine.tagline}
          </Text>
          {engine.authSummary ? (
            <Text style={styles.mutedSmall}>
              {t("engines.authStatus", { summary: engine.authSummary })}
            </Text>
          ) : (
            <Text style={styles.mutedSmall}>
              {catalogMeta ? t(catalogMeta.authHint as never) : engine.authHint}
            </Text>
          )}
          {engine.binaryPath ? (
            <Text style={styles.codeText} numberOfLines={1}>
              {t("engines.pathLabel", { path: engine.binaryPath })}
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
          <Text style={styles.primaryBtnText}>{primaryActionLabel}</Text>
        </Pressable>

        {engine.installed ? (
          <Pressable
            accessibilityRole="button"
            style={styles.secondaryBtn}
            disabled={busy}
            onPress={onLogin}
          >
            <Icon name="LogIn" size={14} color={theme.colors.accent} />
            <Text style={styles.secondaryBtnText}>{t("engines.loginOfficial")}</Text>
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
            <Text style={styles.secondaryBtnText}>{t("engines.tuiButton")}</Text>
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
              {engine.paseoEnabled ? t("engines.disable") : t("engines.enableInLmp")}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
