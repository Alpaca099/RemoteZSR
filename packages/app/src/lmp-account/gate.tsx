import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Button,
  View,
  type ViewStyle,
  AppState,
  DeviceEventEmitter,
  Linking,
  NativeModules,
  PermissionsAndroid,
  Platform,
} from "react-native";
import { isElectronRuntime } from "@/desktop/host";
import { useNativeSplashLaunchCommit } from "@/native-splash";
import {
  getHostRuntimeStore,
  hasConfiguredLocalDaemonOverride,
  readInitialDaemonConnectionHint,
} from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { planTimelineTailFetch } from "@/timeline/timeline-sync-plan";
import { confirmDialog } from "@/utils/confirm-dialog";
import {
  AccountError,
  createAccountApi,
  resolveAccountRelayEndpoint,
  type Binding,
  type Computer,
  type Device,
  type Session,
} from "./api";
import { SciFiLoadingScreen, SciFiLoginScreen, SciFiSlotReplaceScreen } from "./auth-screens";
import { LmpAccountContext, type LmpAccountContextValue } from "./context";
import { getDesktopLmpAuthBridge, type DesktopAccountState } from "./desktop-bridge";
import {
  createRandomProofHex,
  deleteAccountStorageItem,
  getAccountStorageItem,
  setAccountStorageItem,
  sha256Hex,
} from "./storage";

const api = createAccountApi();
const SYNC_ERROR = "设备状态更新失败，请刷新重试。";
const SESSION_KEY = Platform.OS === "android" ? "lmp.android.session" : "lmp.web.session";
const isAndroid = Platform.OS === "android";
const isWeb = Platform.OS === "web";
const errorContainerStyle: ViewStyle = { flex: 1, justifyContent: "center", alignItems: "center" };
function reloadWindow() {
  window.location.reload();
}

function shouldActivateWebAccountGate(): boolean {
  if (!isWeb) return false;
  if (isElectronRuntime()) return false;
  if (readInitialDaemonConnectionHint({ isWebRuntime: true }) !== null) return false;
  if (hasConfiguredLocalDaemonOverride()) return false;
  return true;
}

function formatDiagnosisSummary(hosts: Computer[]): string {
  if (!hosts.length) return "未收到电脑共享，请在电脑端「设备连接」开启远程控制";
  if (hosts.some((h) => h.online)) return "电脑在线，点击即可建立加密中继连接";
  return "电脑当前离线，请检查电脑端网络";
}

async function checkAndroidUpdate(manual = false, email = "") {
  if (!isAndroid) return;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const audience = email ? await sha256Hex("lmp-release:" + email.trim().toLowerCase()) : "";
    const response = await fetch("https://api.letmeplay.cn:8446/updates/android/latest.json", {
      signal: controller.signal,
      headers: { "X-Lmp-Audience": audience },
    });
    if (!response.ok) throw Error();
    const release = (await response.json()) as {
      version: string;
      prerelease?: boolean;
      draft?: boolean;
      sha256: string;
      required?: boolean;
      releaseNotes?: string;
      files?: { url?: string }[];
    };
    const version = String(release.version).replace(/^v/, "");
    if (!/^\d+\.\d+\.\d+$/.test(version) || release.prerelease || release.draft) throw Error();
    const current = String(
      (require("../../package.json") as { version?: string }).version ?? "0.23.0",
    )
      .split(".")
      .map(Number);
    const parts = version.split(".").map(Number);
    const diff = parts.findIndex((n, i) => n !== current[i]);
    if (diff < 0 || parts[diff] <= current[diff]) {
      if (manual) Alert.alert("已是最新版本");
      return;
    }
    if (!/^[a-f0-9]{64}$/.test(release.sha256)) throw Error();
    if (AppState.currentState === "active") {
      Alert.alert(
        "发现 LMP " + version,
        (release.required ? "远程控制需升级。" : "") +
          (release.releaseNotes ?? "") +
          "\n下载校验后请在系统安装器中确认。",
        [
          { text: "稍后" },
          {
            text: "下载更新",
            onPress: async () => {
              try {
                const fileUrl = release.files?.[0]?.url;
                const downloadUrl =
                  typeof fileUrl === "string" && fileUrl.startsWith("https://")
                    ? fileUrl
                    : "https://api.letmeplay.cn:8446/updates/android/LMP-Beta-" +
                      version +
                      "-arm64.apk";
                await NativeModules.LmpUpdater.install(version, release.sha256, downloadUrl);
              } catch {
                Alert.alert("更新未完成", "请检查网络、存储空间及安装包签名。开发版请联系邀请人。");
              } finally {
                DeviceEventEmitter.emit("LmpUpdateProgress", null);
              }
            },
          },
        ],
      );
    }
  } catch {
    if (manual) Alert.alert("暂时无法获取更新信息，请稍后重试");
  } finally {
    clearTimeout(timeout);
  }
}

async function tryAutoBindRemote(user: Session): Promise<{
  bound: boolean;
  binding: Binding | null;
  slotFull: boolean;
  error: string;
}> {
  const bindKey = "lmp.bind." + user.uid;
  const raw = await getAccountStorageItem(bindKey);
  const saved: Binding | null = raw ? (JSON.parse(raw) as Binding) : null;

  if (saved) {
    try {
      await api.pulse(user.token, saved);
      return { bound: true, binding: saved, slotFull: false, error: "" };
    } catch (e) {
      if (e instanceof AccountError && e.status === 409) {
        try {
          await api.connect(user.token, saved);
          return { bound: true, binding: saved, slotFull: false, error: "" };
        } catch {
          // Fall through to fresh bind check
        }
      } else if (e instanceof AccountError && e.status === 404) {
        await deleteAccountStorageItem(bindKey);
      } else if (e instanceof AccountError && e.status === 0) {
        return { bound: true, binding: saved, slotFull: false, error: "" };
      } else {
        throw e;
      }
    }
  }

  const proof = await createRandomProofHex();
  try {
    const { id } = await api.bind(user.token, proof);
    const created: Binding = { id, proof };
    await setAccountStorageItem(bindKey, JSON.stringify(created));
    return { bound: true, binding: created, slotFull: false, error: "" };
  } catch (e) {
    if (e instanceof AccountError && e.status === 409) {
      return { bound: false, binding: null, slotFull: true, error: e.message };
    }
    throw e;
  }
}

const EMPTY_DESKTOP_STATE: DesktopAccountState = {
  enabled: false,
  signedIn: false,
  email: "",
  uid: "",
  bound: false,
  sharing: false,
  deviceLabel: "",
  serverId: "",
  relayEndpoint: resolveAccountRelayEndpoint(),
  devices: [],
  lastPublishedAt: null,
  lastError: "",
};

function buildDesktopAccountContext(
  state: DesktopAccountState | null,
  extras: {
    pending: boolean;
    error: string;
    removing: Device | null;
    pin: string;
    setSharing: (enabled: boolean) => void;
    setUnbindPin: (value: string) => void;
    startRemoveDevice: (device: Device) => void;
    confirmRemoveDevice: () => void;
    cancelRemoveDevice: () => void;
    bindCurrentDevice: () => void;
    refreshAll: () => void;
    logout: () => void;
  },
): LmpAccountContextValue {
  const s = state ?? EMPTY_DESKTOP_STATE;
  return {
    mode: s.enabled ? "desktop" : "local-dev",
    enabled: s.enabled,
    signedIn: s.signedIn,
    email: s.email,
    bound: s.bound,
    pending: extras.pending,
    error: extras.error,
    statusText: s.sharing ? "远程共享已开启 · 等待同账号设备连接" : "同账号远程控制已暂停",
    healthText: s.lastPublishedAt
      ? `中继心跳正常 · ${new Date(s.lastPublishedAt).toLocaleTimeString()}`
      : "",
    diagnosisText: "",
    sharing: s.sharing,
    deviceLabel: s.deviceLabel,
    serverId: s.serverId,
    relayEndpoint: s.relayEndpoint,
    lastPublishedAt: s.lastPublishedAt,
    computers: [],
    selectedComputerId: "",
    isConnected: s.sharing && s.bound,
    devices: s.devices,
    removingDevice: extras.removing,
    unbindPin: extras.pin,
    updateProgress: null,
    setSharing: extras.setSharing,
    setUnbindPin: extras.setUnbindPin,
    startRemoveDevice: extras.startRemoveDevice,
    confirmRemoveDevice: extras.confirmRemoveDevice,
    cancelRemoveDevice: extras.cancelRemoveDevice,
    bindCurrentDevice: extras.bindCurrentDevice,
    refreshAll: extras.refreshAll,
    logout: extras.logout,
  };
}

function DesktopAccountGate({ children }: { children: React.ReactNode }) {
  useNativeSplashLaunchCommit();
  const bridge = getDesktopLmpAuthBridge();
  const [state, setState] = useState<DesktopAccountState | null>(null);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [codeReset, setCodeReset] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [enableSharing, setEnableSharing] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState<Device | null>(null);
  const [pin, setPin] = useState("");

  useEffect(() => {
    if (!bridge) {
      setState({
        enabled: false,
        signedIn: false,
        email: "",
        uid: "",
        bound: false,
        sharing: false,
        deviceLabel: "",
        serverId: "",
        relayEndpoint: resolveAccountRelayEndpoint(),
        devices: [],
        lastPublishedAt: null,
        lastError: "",
      });
      return;
    }
    let mounted = true;
    const timer = setTimeout(() => {
      if (mounted) setError("账号服务响应超时");
    }, 15000);
    void bridge
      .getState()
      .then((initial) => {
        if (mounted) setState((previous) => previous ?? initial);
        return initial;
      })
      .catch(() => {
        if (mounted) setError("账号服务暂时不可用");
      })
      .finally(() => clearTimeout(timer));
    const unsubscribe = bridge.onStateChange((next) => {
      if (!mounted) return;
      setState(next);
      if (next.lastError) setError(next.lastError);
    });
    return () => {
      mounted = false;
      clearTimeout(timer);
      unsubscribe();
    };
  }, [bridge]);

  useEffect(() => {
    if (!seconds) return;
    const id = setTimeout(() => setSeconds((n) => Math.max(n - 1, 0)), 1000);
    return () => clearTimeout(id);
  }, [seconds]);

  const editEmail = useCallback((v: string) => {
    setEmail(v);
    setCode("");
  }, []);

  const editCode = useCallback((v: string) => setCode(v.replace(/\D/g, "")), []);
  const toggleSharingOption = useCallback(() => setEnableSharing((prev) => !prev), []);

  const sendCode = useCallback(() => {
    if (!bridge || pending) return;
    setPending(true);
    setError("");
    void bridge
      .sendCode(email)
      .then((res) => {
        if (res.ok) {
          setCodeReset((n) => n + 1);
          setCode("");
          setSeconds(res.retryAfter || 60);
          setError("验证码已发送至邮箱，5 分钟内有效。");
        } else {
          setError(res.error || "验证码发送失败，请稍后重试。");
        }
        return;
      })
      .catch(() => setError("无法连接账号服务，请检查网络后重试。"))
      .finally(() => setPending(false));
  }, [bridge, email, pending]);

  const login = useCallback(() => {
    if (!bridge || pending) return;
    setPending(true);
    setError("");
    void bridge
      .verifyAndBind({ email, code, enableSharing })
      .then((res) => {
        setState(res.state);
        if (!res.ok && res.error) {
          setError(res.error);
        } else if (res.slotFull) {
          setError(res.error || "该账号已绑定另一台电脑，请先解绑原电脑。");
        } else {
          setCode("");
        }
        return;
      })
      .catch(() => setError("登录失败，请稍后重试。"))
      .finally(() => setPending(false));
  }, [bridge, code, email, enableSharing, pending]);

  const bindCurrentDevice = useCallback(() => {
    if (!bridge || pending) return;
    setPending(true);
    setError("");
    void bridge
      .bindCurrent()
      .then((res) => {
        setState(res.state);
        if (res.error) setError(res.error);
        return;
      })
      .finally(() => setPending(false));
  }, [bridge, pending]);

  const refreshAll = useCallback(() => {
    if (!bridge || pending) return;
    setPending(true);
    setError("");
    void bridge
      .refreshDevices()
      .then((res) => {
        setState(res.state);
        if (!res.ok && res.error) setError(res.error);
        return;
      })
      .finally(() => setPending(false));
  }, [bridge, pending]);

  const setSharing = useCallback(
    (enabled: boolean) => {
      if (!bridge || pending) return;
      setPending(true);
      setError("");
      void bridge
        .setSharing(enabled)
        .then((res) => {
          setState(res.state);
          return;
        })
        .finally(() => setPending(false));
    },
    [bridge, pending],
  );

  const startRemoveDevice = useCallback(
    (device: Device) => {
      if (!bridge || pending) return;
      void confirmDialog({
        title: "解绑设备",
        message: `解绑「${device.label}」并向邮箱发送 6 位解绑验证码？`,
        confirmLabel: "发送验证码",
        cancelLabel: "取消",
        destructive: true,
      }).then((confirmed) => {
        if (!confirmed) return;
        setPending(true);
        setError("");
        void bridge
          .sendUnbindCode(device.id)
          .then((res) => {
            if (res.ok) {
              setRemoving(device);
              setPin("");
            } else {
              setError(res.error || "发送解绑验证码失败。");
            }
            return;
          })
          .finally(() => setPending(false));
        return;
      });
    },
    [bridge, pending],
  );

  const confirmRemoveDevice = useCallback(() => {
    if (!bridge || !removing || pending) return;
    setPending(true);
    setError("");
    void bridge
      .confirmUnbind(removing.id, pin)
      .then(async (res) => {
        setState(res.state);
        if (!res.ok) {
          setError(res.error || "解绑失败，请核对验证码。");
          return;
        }
        setRemoving(null);
        setPin("");
        if (res.state.signedIn && !res.state.bound) {
          const boundRes = await bridge.bindCurrent();
          setState(boundRes.state);
          if (boundRes.error) setError(boundRes.error);
        }
        return;
      })
      .finally(() => setPending(false));
  }, [bridge, pending, pin, removing]);

  const cancelRemoveDevice = useCallback(() => {
    setRemoving(null);
    setPin("");
  }, []);

  const logout = useCallback(() => {
    if (!bridge || pending) return;
    void confirmDialog({
      title: "退出登录",
      message: "退出当前账号并暂停同账号远程控制？",
      confirmLabel: "退出登录",
      cancelLabel: "取消",
      destructive: true,
    }).then((confirmed) => {
      if (!confirmed) return;
      setPending(true);
      void bridge
        .logout()
        .then((res) => {
          setState(res.state);
          setRemoving(null);
          setPin("");
          setError("");
          return;
        })
        .finally(() => setPending(false));
      return;
    });
  }, [bridge, pending]);

  const contextValue = useMemo<LmpAccountContextValue>(
    () =>
      buildDesktopAccountContext(state, {
        pending,
        error,
        removing,
        pin,
        setSharing,
        setUnbindPin: setPin,
        startRemoveDevice,
        confirmRemoveDevice,
        cancelRemoveDevice,
        bindCurrentDevice,
        refreshAll,
        logout,
      }),
    [
      bindCurrentDevice,
      cancelRemoveDevice,
      confirmRemoveDevice,
      error,
      logout,
      pending,
      pin,
      refreshAll,
      removing,
      setSharing,
      startRemoveDevice,
      state,
    ],
  );

  if (!state) {
    if (error)
      return (
        <View style={errorContainerStyle}>
          <Button title={error + "，点击重新加载"} onPress={reloadWindow} />
        </View>
      );
    return <SciFiLoadingScreen label="正在初始化账号环境…" />;
  }

  if (!state.enabled) {
    return <LmpAccountContext.Provider value={contextValue}>{children}</LmpAccountContext.Provider>;
  }

  if (!state.signedIn) {
    return (
      <SciFiLoginScreen
        platformMode="desktop"
        email={email}
        code={code}
        codeReset={codeReset}
        seconds={seconds}
        pending={pending}
        error={error}
        enableSharing={enableSharing}
        onToggleSharing={toggleSharingOption}
        onEditEmail={editEmail}
        onEditCode={editCode}
        onSendCode={sendCode}
        onLogin={login}
      />
    );
  }

  if (!state.bound) {
    return (
      <SciFiSlotReplaceScreen
        email={state.email}
        targetKind="desktop"
        devices={state.devices}
        removing={removing}
        pin={pin}
        pending={pending}
        error={error}
        onChangePin={setPin}
        onStartRemove={startRemoveDevice}
        onConfirmRemove={confirmRemoveDevice}
        onCancelRemove={cancelRemoveDevice}
        onRetryBind={bindCurrentDevice}
        onLogout={logout}
      />
    );
  }

  return <LmpAccountContext.Provider value={contextValue}>{children}</LmpAccountContext.Provider>;
}

function RemoteAccountGate({ children }: { children: React.ReactNode }) {
  useNativeSplashLaunchCommit();
  const [session, setSession] = useState<Session | null>(null);
  const current = useRef<Session | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [devices, setDevices] = useState<Device[]>([]);
  const [binding, setBinding] = useState<Binding | null>(null);
  const [bound, setBound] = useState(false);
  const [codeReset, setCodeReset] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [restoring, setRestoring] = useState(true);
  const [foreground, setForeground] = useState(true);
  const [computers, setComputers] = useState<Computer[]>([]);
  const [removing, setRemoving] = useState<Device | null>(null);
  const [pin, setPin] = useState("");
  const [health, setHealth] = useState("");
  const [diagnosis, setDiagnosis] = useState("");
  const [selected, setSelected] = useState("");
  const [connectedServerId, setConnectedServerId] = useState("");
  const [isConnected, setIsConnected] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [status, setStatus] = useState("");
  const serverRef = useRef("");
  const manualStop = useRef(false);
  const lostSince = useRef<number | null>(null);
  const nextProbe = useRef(0);
  const probeEpoch = useRef(0);
  const active = useRef(false);
  const revision = useRef(0);

  useEffect(() => {
    if (isAndroid && session?.email) {
      void checkAndroidUpdate(false, session.email);
    }
  }, [session?.email]);

  useEffect(() => {
    if (!isAndroid) return;
    const sub = DeviceEventEmitter.addListener("LmpUpdateProgress", setProgress);
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!isAndroid || !selected || !session) return;
    const enable = () => NativeModules.LmpSync?.enable(true);
    if (AppState.currentState === "active") enable();
    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") enable();
    });
    return () => {
      sub.remove();
      NativeModules.LmpSync?.enable(false);
    };
  }, [selected, session]);

  const resetSessionState = useCallback((next: Session | null, initialBound = false) => {
    revision.current++;
    current.current = next;
    setRemoving(null);
    setPin("");
    setHealth("");
    setDiagnosis("");
    serverRef.current = "";
    manualStop.current = false;
    lostSince.current = null;
    nextProbe.current = 0;
    probeEpoch.current++;
    setSession(next);
    setDevices([]);
    setBinding(null);
    setBound(initialBound);
    getHostRuntimeStore().switchEmailAccount(next?.uid ?? null);
    setSelected("");
    setConnectedServerId("");
    setIsConnected(false);
    setComputers([]);
    setStatus("");
    setCode("");
    setError("");
    setSeconds(0);
  }, []);

  const clear = useCallback(async () => {
    resetSessionState(null, false);
    setEmail("");
    await deleteAccountStorageItem(SESSION_KEY);
  }, [resetSessionState]);

  const perform = useCallback(
    async (fn: () => Promise<void>) => {
      if (active.current) return;
      active.current = true;
      setPending(true);
      setError("");
      const started = current.current;
      try {
        await fn();
      } catch (e) {
        if (
          started &&
          started === current.current &&
          e instanceof AccountError &&
          e.status === 401
        ) {
          await clear();
        }
        setError(e instanceof AccountError ? e.message : "操作未完成，请稍后重试。");
      } finally {
        active.current = false;
        setPending(false);
      }
    },
    [clear],
  );

  const refresh = useCallback(async (user: Session) => {
    const request = ++revision.current;
    const valid = () => current.current === user && request === revision.current;
    if (user.expiresAt <= Date.now()) throw new AccountError(401, "登录已过期");

    const bindResult = await tryAutoBindRemote(user);
    if (!valid()) return;

    setBinding(bindResult.binding);
    setBound(bindResult.bound);

    if (!bindResult.bound) {
      setComputers([]);
      setSelected("");
      setConnectedServerId("");
      setIsConnected(false);
      getHostRuntimeStore().endAccountControl();
      const data = await api.devices(user.token);
      if (!valid()) return;
      setDevices(data.devices);
      if (bindResult.error) setError(bindResult.error);
      return;
    }

    const [listing, data] = await Promise.all([
      api.computers(user.token).catch((e) => {
        if (e instanceof AccountError && e.status === 401) throw e;
        return null;
      }),
      api.devices(user.token),
    ]);
    if (!valid()) return;

    if (listing) {
      setComputers(listing.hosts);
      setStatus(listing.hosts.length ? "" : "请在电脑端「设备连接」中开启「允许同账号远程控制」。");
    } else {
      setComputers([]);
      setStatus("电脑列表暂不可用，请稍后重试。");
    }
    setDevices(data.devices);
  }, []);

  useEffect(() => {
    async function verifySavedSession(saved: Session) {
      try {
        const user = await api.me(saved.token);
        if (cancelled) return;
        if (user.id === saved.uid) {
          await refresh(saved);
        } else {
          await clear();
        }
      } catch (e) {
        if (!cancelled && e instanceof AccountError && e.status === 401) {
          await clear();
        }
      }
    }

    let cancelled = false;
    const watchdog = setTimeout(() => {
      cancelled = true;
      setRestoring(false);
      setError("登录恢复超时，请重新打开应用或登录。");
    }, 18000);
    async function restore() {
      try {
        const raw = await getAccountStorageItem(SESSION_KEY);
        if (cancelled) return;
        if (!raw) return;
        const saved = JSON.parse(raw) as Session;
        if (!(saved.expiresAt > Date.now() && saved.token && saved.uid)) {
          await clear();
          return;
        }
        const localBindRaw = await getAccountStorageItem("lmp.bind." + saved.uid);
        if (cancelled) return;
        clearTimeout(watchdog);
        resetSessionState(saved, Boolean(localBindRaw));
        await verifySavedSession(saved);
      } catch {
        if (!cancelled) setError("读取登录信息失败，请重试或重新登录。");
      } finally {
        clearTimeout(watchdog);
        if (!cancelled) setRestoring(false);
      }
    }
    void restore();
    const online = () => {
      nextProbe.current = 0;
    };
    if (isWeb && typeof window !== "undefined") window.addEventListener("online", online);

    const sub = AppState.addEventListener("change", (v) => {
      if (v === "active") nextProbe.current = 0;
      setForeground(v === "active");
    });

    const handleVisibility = () => {
      if (typeof document === "undefined") return;
      const visible = document.visibilityState === "visible";
      if (visible) nextProbe.current = 0;
      setForeground(visible);
    };
    if (isWeb && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibility);
    }

    return () => {
      cancelled = true;
      clearTimeout(watchdog);
      if (isWeb && typeof window !== "undefined") window.removeEventListener("online", online);
      sub.remove();
      if (isWeb && typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibility);
      }
    };
  }, [clear, refresh, resetSessionState]);

  useEffect(() => {
    if (!seconds) return;
    const id = setTimeout(() => setSeconds((n) => Math.max(n - 1, 0)), 1000);
    return () => clearTimeout(id);
  }, [seconds]);

  useEffect(() => {
    if (!session || (!foreground && !selected)) return;
    let live = true;
    let checking = false;
    let last = 0;
    async function check(user: Session) {
      if (!live || checking || active.current || current.current !== user) return;
      checking = true;
      last = Date.now();
      try {
        await refresh(user);
        if (live) setError((previous) => (previous === SYNC_ERROR ? "" : previous));
      } catch (e) {
        if (!live || active.current || current.current !== user) return;
        if (e instanceof AccountError && e.status === 401) {
          await clear();
          setError("登录已失效，请重新登录。");
        }
      } finally {
        checking = false;
      }
    }
    const heartbeat =
      isAndroid && selected && !foreground
        ? DeviceEventEmitter.addListener("LmpHeartbeat", () => {
            if (Date.now() - last >= 20000) void check(session);
          })
        : undefined;
    const timer = setInterval(() => void check(session), 25000);
    return () => {
      live = false;
      heartbeat?.remove();
      clearInterval(timer);
    };
  }, [session, foreground, selected, refresh, clear]);

  const selectComputer = useCallback(
    (computer: Computer) => {
      if (!session || !computer.online) return;
      void perform(async () => {
        manualStop.current = false;
        probeEpoch.current++;
        nextProbe.current = Date.now() + 30000;
        revision.current++;
        let live = true;
        const valid = () => live && current.current === session;
        let stage = "账号服务";
        let timer: ReturnType<typeof setTimeout> | undefined;
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            live = false;
            reject(new AccountError(0, stage + "超时，请刷新电脑列表后重试。"));
          }, 30000);
        });
        try {
          setStatus("正在请求连接 " + computer.label + "…");
          const access = await Promise.race([api.select(session.token, computer.id), deadline]);
          if (!valid()) return;
          getHostRuntimeStore().endAccountControl();
          stage = "电脑自动响应";
          setStatus("等待电脑端自动握手…");
          const waitForHost = async () => {
            for (let i = 0; i < 16; i++) {
              await new Promise((resolve) => setTimeout(resolve, 850));
              if (!valid()) return;
              if ((await api.ready(session.token, computer.id)).ok) return;
            }
            throw new AccountError(0, "电脑未响应，请检查电脑端是否在线并已开启同账号远控。");
          };
          await Promise.race([waitForHost(), deadline]);
          if (!valid()) return;
          stage = "中继连接";
          setStatus("正在建立端到端加密通道…");
          const connected = await Promise.race([
            getHostRuntimeStore().selectAccountComputer(
              {
                v: 2,
                serverId: access.serverId,
                daemonPublicKeyB64: access.daemonPublicKeyB64,
                relay: { endpoint: resolveAccountRelayEndpoint(), useTls: true },
                minimumSecurityMode: "protected",
              },
              access.ticket,
              computer.label,
              valid,
            ),
            deadline,
          ]);
          if (!connected && valid()) throw new AccountError(0, "中继尚未就绪，请检查电脑连接。");
          if (connected && valid()) {
            setHealth("加密中继已连接");
            serverRef.current = access.serverId;
            setConnectedServerId(access.serverId);
            setSelected(computer.id);
            setIsConnected(true);
          }
        } catch (e) {
          live = false;
          if (stage !== "账号服务") {
            await api.release(session.token).catch(() => undefined);
          }
          if (e instanceof AccountError) throw e;
          throw new AccountError(0, stage + "失败，请刷新电脑列表后重试。");
        } finally {
          live = false;
          clearTimeout(timer);
          setStatus("");
        }
      });
    },
    [session, perform],
  );

  useEffect(() => {
    if (!session || (!foreground && !selected) || !bound || removing) return;
    let syncing = false;
    let needsSync = !!selected;
    let retrySync = 0;
    let failures = 0;

    const sync = async () => {
      const id = serverRef.current;
      if (!id || syncing || Date.now() < retrySync) return;
      syncing = true;
      const runtime = getHostRuntimeStore();
      try {
        const agent = useSessionStore.getState().sessions[id]?.focusedAgentId;
        await Promise.all([
          runtime.refreshDirectories(id),
          runtime.refreshAgentDirectory({ serverId: id }),
          agent
            ? runtime.fetchAgentTimeline(id, agent, planTimelineTailFetch())
            : Promise.resolve(),
        ]);
        needsSync = false;
      } catch {
        retrySync = Date.now() + 15000;
      } finally {
        syncing = false;
      }
    };

    const tick = () => {
      if (active.current || manualStop.current || current.current !== session) return;
      const client = selected ? getHostRuntimeStore().getSnapshot(serverRef.current)?.client : null;
      if (client?.getConnectionState().status === "connected") {
        failures = 0;
        setIsConnected(true);
        if (needsSync || lostSince.current !== null) void sync();
        lostSince.current = null;
        if (nextProbe.current) probeEpoch.current++;
        nextProbe.current = 0;
        const ms = client.getLastLivenessRttMs();
        setHealth(
          ms == null ? "加密中继已连接 · 采样中" : "加密中继已连接 · " + Math.round(ms) + " ms",
        );
        return;
      }
      setIsConnected(false);
      if (selected) {
        if (lostSince.current === null) setHealth("连接中断，正在自动重连…");
        needsSync = true;
        lostSince.current ??= Date.now();
        if (Date.now() - lostSince.current < 4000) return;
      }
      if (Date.now() < nextProbe.current) return;
      nextProbe.current =
        Date.now() + Math.min(60000, (3000 + Math.random() * 750) * 2 ** Math.min(5, failures++));
      const epoch = ++probeEpoch.current;
      const stillDisconnected = () => {
        if (
          cancelled ||
          epoch !== probeEpoch.current ||
          current.current !== session ||
          manualStop.current ||
          active.current
        ) {
          return false;
        }
        const currentClient = getHostRuntimeStore().getSnapshot(serverRef.current)?.client;
        return !selected || currentClient?.getConnectionState().status !== "connected";
      };
      void api
        .computers(session.token)
        .then(({ hosts }) => {
          if (!stillDisconnected()) return;
          setComputers(hosts);
          const host = hosts.length === 1 ? hosts[0] : undefined;
          if (host?.online && (!selected || selected === host.id)) selectComputer(host);
          else if (host) setHealth("电脑当前离线，等待上线后自动重连");
          else setHealth("尚未发现在线电脑，请在电脑端开启同账号远控");
          return;
        })
        .catch(() => {
          if (stillDisconnected()) setHealth("账号服务暂时不可达，将自动重试");
        });
    };

    let cancelled = false;
    const pulse =
      isAndroid && selected
        ? DeviceEventEmitter.addListener("LmpHeartbeat", (network: boolean) => {
            if (cancelled || active.current || manualStop.current || current.current !== session) {
              return;
            }
            if (network) {
              failures = 0;
              nextProbe.current = 0;
              needsSync = true;
            }
            if (!foreground || network) {
              getHostRuntimeStore()
                .getSnapshot(serverRef.current)
                ?.client?.ensureConnected({ verify: true });
              tick();
            }
          })
        : undefined;
    const timer = setInterval(tick, foreground ? 2000 : 5000);
    tick();
    return () => {
      cancelled = true;
      pulse?.remove();
      clearInterval(timer);
    };
  }, [session, foreground, bound, selected, selectComputer, removing]);

  const disconnectComputer = useCallback(() => {
    if (!session) return;
    void perform(async () => {
      manualStop.current = true;
      probeEpoch.current++;
      setHealth("已断开连接，可随时重新选择电脑");
      getHostRuntimeStore().endAccountControl();
      setSelected("");
      setConnectedServerId("");
      setIsConnected(false);
      await api.release(session.token);
    });
  }, [session, perform]);

  const editEmail = useCallback((v: string) => {
    setEmail(v);
    setCode("");
  }, []);

  const editCode = useCallback((v: string) => setCode(v.replace(/\D/g, "")), []);

  const sendCode = useCallback(
    () =>
      void perform(async () => {
        const result = await api.send(email);
        setCodeReset((n) => n + 1);
        setSeconds(result.retryAfter || 60);
        setCode("");
        setError("验证码已发送至邮箱，5 分钟内有效。");
      }),
    [perform, email],
  );

  const login = useCallback(
    () =>
      void perform(async () => {
        const user = await api.verify(email, code);
        await setAccountStorageItem(SESSION_KEY, JSON.stringify(user));
        resetSessionState(user, false);
        await refresh(user);
      }),
    [perform, email, code, resetSessionState, refresh],
  );

  const bindCurrentDevice = useCallback(() => {
    if (session) void perform(() => refresh(session));
  }, [session, perform, refresh]);

  const reloadDevices = useCallback(() => {
    if (session) void perform(() => refresh(session));
  }, [session, perform, refresh]);

  const diagnose = useCallback(() => {
    if (!session) return;
    void perform(async () => {
      const start = Date.now();
      setDiagnosis("正在检测账号与电脑连接…");
      try {
        const { hosts } = await api.computers(session.token);
        setComputers(hosts);
        setDiagnosis(`账号延迟 ${Date.now() - start} ms · ${formatDiagnosisSummary(hosts)}`);
      } catch (e) {
        setDiagnosis("账号服务请求失败");
        throw e;
      }
    });
  }, [session, perform]);

  const handleCheckUpdate = useCallback(() => {
    void checkAndroidUpdate(true, session?.email ?? "");
  }, [session?.email]);

  const handleRequestNotifications = useCallback(() => {
    if (!isAndroid) return;
    void PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS).then(
      (result) => {
        if (result !== "granted") void Linking.openSettings();
        return;
      },
    );
  }, []);

  const confirmRemoveDevice = useCallback(() => {
    if (!session || !removing) return;
    void perform(async () => {
      await api.remove(session.token, removing.id, pin);
      setRemoving(null);
      setPin("");
      if (removing.current) {
        await deleteAccountStorageItem("lmp.bind." + session.uid);
        await clear();
      } else {
        manualStop.current = true;
        getHostRuntimeStore().endAccountControl();
        setSelected("");
        setIsConnected(false);
        setHealth("");
        await refresh(session);
      }
    });
  }, [session, removing, pin, perform, clear, refresh]);

  const cancelRemoveDevice = useCallback(() => {
    setRemoving(null);
    setPin("");
  }, []);

  const logout = useCallback(() => {
    if (!session) return;
    void confirmDialog({
      title: "退出登录",
      message: "确定退出当前账号？",
      confirmLabel: "退出登录",
      cancelLabel: "取消",
      destructive: true,
    }).then((confirmed) => {
      if (!confirmed) return;
      void perform(async () => {
        try {
          await api.logout(session.token);
        } finally {
          await clear();
        }
      });
      return;
    });
  }, [session, perform, clear]);

  const startRemoveDevice = useCallback(
    (device: Device) => {
      if (!session) return;
      void confirmDialog({
        title: "解绑设备",
        message: `解绑「${device.label}」并向邮箱发送 6 位解绑验证码？`,
        confirmLabel: "发送验证码",
        cancelLabel: "取消",
        destructive: true,
      }).then((confirmed) => {
        if (!confirmed) return;
        void perform(async () => {
          await api.sendRemoval(session.token, device.id, session.email);
          setRemoving(device);
          setPin("");
        });
        return;
      });
    },
    [session, perform],
  );

  const contextValue = useMemo<LmpAccountContextValue>(
    () => ({
      mode: "remote",
      enabled: true,
      signedIn: Boolean(session),
      email: session?.email ?? "",
      bound,
      pending,
      error,
      statusText: status,
      healthText: health,
      diagnosisText: diagnosis,
      sharing: false,
      deviceLabel: isAndroid ? "我的安卓手机" : "LMP 网页浏览器",
      serverId: connectedServerId,
      relayEndpoint: resolveAccountRelayEndpoint(),
      lastPublishedAt: null,
      computers,
      selectedComputerId: selected,
      isConnected,
      devices,
      removingDevice: removing,
      unbindPin: pin,
      updateProgress: progress,
      selectComputer,
      disconnectComputer,
      diagnose,
      checkUpdate: isAndroid ? handleCheckUpdate : undefined,
      requestNotifications:
        isAndroid && Number(Platform.Version) >= 33 ? handleRequestNotifications : undefined,
      setUnbindPin: setPin,
      startRemoveDevice,
      confirmRemoveDevice,
      cancelRemoveDevice,
      bindCurrentDevice,
      refreshAll: reloadDevices,
      logout,
    }),
    [
      bindCurrentDevice,
      bound,
      cancelRemoveDevice,
      computers,
      confirmRemoveDevice,
      connectedServerId,
      devices,
      diagnose,
      diagnosis,
      disconnectComputer,
      error,
      handleCheckUpdate,
      handleRequestNotifications,
      health,
      isConnected,
      logout,
      pending,
      pin,
      progress,
      reloadDevices,
      removing,
      selectComputer,
      selected,
      session,
      startRemoveDevice,
      status,
    ],
  );

  if (restoring) {
    return <SciFiLoadingScreen label="正在恢复本地登录状态…" />;
  }

  if (!session) {
    return (
      <SciFiLoginScreen
        platformMode={isAndroid ? "android" : "web"}
        email={email}
        code={code}
        codeReset={codeReset}
        seconds={seconds}
        pending={pending}
        error={error}
        onEditEmail={editEmail}
        onEditCode={editCode}
        onSendCode={sendCode}
        onLogin={login}
      />
    );
  }

  if (!bound && !binding) {
    return (
      <SciFiSlotReplaceScreen
        email={session.email}
        targetKind="mobile"
        devices={devices}
        removing={removing}
        pin={pin}
        pending={pending}
        error={error}
        onChangePin={setPin}
        onStartRemove={startRemoveDevice}
        onConfirmRemove={confirmRemoveDevice}
        onCancelRemove={cancelRemoveDevice}
        onRetryBind={bindCurrentDevice}
        onLogout={logout}
      />
    );
  }

  return <LmpAccountContext.Provider value={contextValue}>{children}</LmpAccountContext.Provider>;
}

export function AccountGate({ children }: { children: React.ReactNode }) {
  if (isElectronRuntime()) {
    return <DesktopAccountGate>{children}</DesktopAccountGate>;
  }
  if (isAndroid || shouldActivateWebAccountGate()) {
    return <RemoteAccountGate>{children}</RemoteAccountGate>;
  }
  return children;
}

export const AndroidAccountGate = AccountGate;

export function AccountSidebarRow() {
  return null;
}

export const AndroidAccountRow = AccountSidebarRow;
