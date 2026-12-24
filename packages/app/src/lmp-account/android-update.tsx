import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AppState,
  DeviceEventEmitter,
  Modal,
  NativeModules,
  PermissionsAndroid,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from "react-native";
import { useTranslation } from "react-i18next";
import { PressHighlight } from "@/components/ui/press-highlight";
import { i18n } from "@/i18n/i18next";
import { sha256Hex } from "./storage";

const UPDATE_SETTINGS_KEY = "lmp.android.update.settings.v1";
const UPDATE_FEED_URL = "https://api.letmeplay.cn:8446/updates/android/latest.json";
const ANDROID_FALLBACK_BASE = "https://api.letmeplay.cn:8446/updates/android/";

export const CURRENT_APP_VERSION = String(
  (require("../../package.json") as { version?: string }).version ?? "0.23.0",
);

export type AndroidUpdatePhase = "idle" | "available" | "downloading" | "ready" | "error";

interface AndroidUpdateRelease {
  version: string;
  sha256: string;
  notes: string;
  required: boolean;
  url: string;
}

interface StoredUpdateSettings {
  autoCheck?: boolean;
  wifiOnly?: boolean;
}

interface UpdateFeedRelease {
  version?: string;
  prerelease?: boolean;
  draft?: boolean;
  sha256?: string;
  required?: boolean;
  releaseNotes?: string;
  files?: { url?: string }[];
}

export interface AndroidUpdateState {
  supported: boolean;
  currentVersion: string;
  phase: AndroidUpdatePhase;
  progress: number | null;
  release: AndroidUpdateRelease | null;
  visible: boolean;
  error: string;
  autoCheck: boolean;
  wifiOnly: boolean;
  check: (manual?: boolean) => Promise<void>;
  install: () => Promise<void>;
  dismiss: () => void;
  setAutoCheck: (value: boolean) => void;
  setWifiOnly: (value: boolean) => void;
}

function isNewerVersion(latest: string): boolean {
  const current = CURRENT_APP_VERSION.split(".").map(Number);
  const parts = latest.split(".").map(Number);
  const diff = parts.findIndex((value, index) => value !== current[index]);
  return diff >= 0 && parts[diff] > current[diff];
}

function resolveUpdateDownloadUrl(release: UpdateFeedRelease, version: string): string {
  const fileUrl = release.files?.[0]?.url;
  if (typeof fileUrl === "string" && fileUrl.startsWith("https://")) return fileUrl;
  return ANDROID_FALLBACK_BASE + "LMP-Beta-" + version + "-arm64.apk";
}

function parseUpdateRelease(raw: UpdateFeedRelease): { version: string; sha256: string } | null {
  const version = String(raw.version ?? "").replace(/^v/, "");
  if (!/^\d+\.\d+\.\d+$/.test(version) || raw.prerelease || raw.draft) return null;
  if (!raw.sha256 || !/^[a-f0-9]{64}$/.test(raw.sha256)) return null;
  return { version, sha256: raw.sha256 };
}

async function fetchUpdateFeed(email: string, signal: AbortSignal): Promise<UpdateFeedRelease> {
  const audience = email ? await sha256Hex("lmp-release:" + email.trim().toLowerCase()) : "";
  const response = await fetch(UPDATE_FEED_URL, {
    signal,
    headers: { "X-Lmp-Audience": audience },
  });
  if (!response.ok) throw new Error();
  return (await response.json()) as UpdateFeedRelease;
}

export function useAndroidUpdate(email?: string): AndroidUpdateState {
  useTranslation();
  const supported =
    Platform.OS === "android" && typeof NativeModules.LmpUpdater?.install === "function";
  const enabled = supported;
  const [release, setRelease] = useState<AndroidUpdateRelease | null>(null);
  const [visible, setVisible] = useState(false);
  const [phase, setPhase] = useState<AndroidUpdatePhase>("idle");
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [autoCheck, setAutoCheckState] = useState(true);
  const [wifiOnly, setWifiOnlyState] = useState(false);
  const [settingsReady, setSettingsReady] = useState(false);
  const checkingRef = useRef(false);
  const phaseRef = useRef<AndroidUpdatePhase>("idle");
  const abortRef = useRef<AbortController | null>(null);
  const generationRef = useRef(0);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    generationRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    checkingRef.current = false;
    phaseRef.current = "idle";
    setRelease(null);
    setVisible(false);
    setPhase("idle");
    setProgress(null);
    setError("");
  }, [email]);

  useEffect(() => {
    if (!enabled) {
      setSettingsReady(true);
      return;
    }
    let cancelled = false;
    AsyncStorage.getItem(UPDATE_SETTINGS_KEY)
      .then((raw) => {
        if (cancelled || !raw) return null;
        const stored = JSON.parse(raw) as StoredUpdateSettings;
        if (typeof stored.autoCheck === "boolean") setAutoCheckState(stored.autoCheck);
        if (typeof stored.wifiOnly === "boolean") setWifiOnlyState(stored.wifiOnly);
        return null;
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setSettingsReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !settingsReady) return;
    void AsyncStorage.setItem(UPDATE_SETTINGS_KEY, JSON.stringify({ autoCheck, wifiOnly })).catch(
      () => {},
    );
  }, [enabled, settingsReady, autoCheck, wifiOnly]);

  useEffect(() => {
    if (!enabled) return;
    const subscription = DeviceEventEmitter.addListener(
      "LmpUpdateProgress",
      (value: number | null) => {
        if (typeof value === "number") {
          setProgress(Math.max(0, Math.min(100, Math.round(value))));
        }
      },
    );
    return () => subscription.remove();
  }, [enabled]);

  useEffect(() => {
    if (!enabled || phase !== "downloading") return;
    const updater = NativeModules.LmpUpdater;
    if (typeof updater?.getProgress !== "function") return;
    let cancelled = false;
    const read = () => {
      Promise.resolve(updater.getProgress())
        .then((value: number) => {
          if (!cancelled && typeof value === "number" && value >= 0) {
            setProgress(Math.max(0, Math.min(100, Math.round(value))));
          }
          return null;
        })
        .catch(() => {});
    };
    read();
    const timer = setInterval(read, 500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [enabled, phase]);

  const check = useCallback(
    async (manual = false) => {
      if (!enabled || checkingRef.current) return;
      if (phaseRef.current === "downloading" || phaseRef.current === "ready") {
        if (manual) setVisible(true);
        return;
      }
      checkingRef.current = true;
      const generation = generationRef.current;
      const controller = new AbortController();
      abortRef.current = controller;
      const timer = setTimeout(() => controller.abort(), 12000);
      try {
        const raw = await fetchUpdateFeed(email ?? "", controller.signal);
        if (generation !== generationRef.current) return;
        const parsed = parseUpdateRelease(raw);
        if (!parsed) throw new Error();
        if (!isNewerVersion(parsed.version)) {
          if (manual)
            Alert.alert(
              i18n.t("lmpAccount.update.latestTitle"),
              i18n.t("lmpAccount.update.latestBody", { version: CURRENT_APP_VERSION }),
            );
          return;
        }
        setRelease({
          version: parsed.version,
          sha256: parsed.sha256,
          notes: raw.releaseNotes ?? "",
          required: Boolean(raw.required),
          url: resolveUpdateDownloadUrl(raw, parsed.version),
        });
        setError("");
        setProgress(null);
        setPhase("available");
        setVisible(true);
      } catch {
        if (manual && generation === generationRef.current) {
          Alert.alert(
            i18n.t("lmpAccount.update.fetchFailedTitle"),
            i18n.t("lmpAccount.update.fetchFailedBody"),
          );
        }
      } finally {
        clearTimeout(timer);
        if (generation === generationRef.current) {
          checkingRef.current = false;
          if (abortRef.current === controller) abortRef.current = null;
        }
      }
    },
    [enabled, email],
  );

  useEffect(() => {
    if (!enabled || !email || !settingsReady) return;
    void check(false);
  }, [enabled, email, settingsReady, check]);

  const install = useCallback(async () => {
    if (!enabled || !release) return;
    setError("");
    setProgress(0);
    setPhase("downloading");
    try {
      if (Number(Platform.Version) >= 33) {
        try {
          await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
        } catch {
          // Notifications are optional; the installer still opens in the foreground.
        }
      }
      await NativeModules.LmpUpdater.install(
        release.version,
        release.sha256,
        release.url,
        wifiOnly,
      );
      setProgress(100);
      setPhase("ready");
    } catch (thrown) {
      const code =
        thrown && typeof thrown === "object" && "code" in thrown
          ? String((thrown as { code?: unknown }).code)
          : "";
      setProgress(null);
      setPhase("error");
      setError(
        code === "metered"
          ? i18n.t("lmpAccount.update.wifiOnlyBody")
          : i18n.t("lmpAccount.update.failedBody"),
      );
    }
  }, [enabled, release, wifiOnly]);

  const dismiss = useCallback(() => {
    if (phaseRef.current === "downloading") return;
    if (release?.required && phaseRef.current !== "ready") return;
    setError("");
    if (phaseRef.current !== "ready") setPhase("idle");
    setVisible(false);
  }, [release]);

  useEffect(() => {
    if (!enabled || !release?.required || phase !== "available") return;
    void install();
  }, [enabled, install, phase, release?.required]);

  const setAutoCheck = useCallback((value: boolean) => setAutoCheckState(value), []);
  const setWifiOnly = useCallback((value: boolean) => setWifiOnlyState(value), []);

  useEffect(() => {
    if (!enabled) return;
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active" && phaseRef.current === "ready") {
        setVisible(false);
        setPhase("idle");
        setProgress(null);
        setError("");
      }
    });
    return () => subscription.remove();
  }, [enabled]);

  return useMemo(
    () => ({
      supported,
      currentVersion: CURRENT_APP_VERSION,
      phase,
      progress,
      release,
      visible,
      error,
      autoCheck,
      wifiOnly,
      check,
      install,
      dismiss,
      setAutoCheck,
      setWifiOnly,
    }),
    [
      supported,
      phase,
      progress,
      release,
      visible,
      error,
      autoCheck,
      wifiOnly,
      check,
      install,
      dismiss,
      setAutoCheck,
      setWifiOnly,
    ],
  );
}

function UpdateSettingRow({
  label,
  value,
  onValueChange,
}: {
  label: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
}) {
  return (
    <View style={styles.settingRow}>
      <Text style={styles.settingLabel}>{label}</Text>
      <Switch value={value} onValueChange={onValueChange} />
    </View>
  );
}

export const AndroidUpdateSheet = React.memo(function AndroidUpdateSheet({
  update,
}: {
  update: AndroidUpdateState;
}) {
  useTranslation();
  const { release, visible, phase, progress, error, autoCheck, wifiOnly } = update;
  if (!release) return null;
  const downloading = phase === "downloading";
  const ready = phase === "ready";
  const failed = phase === "error";
  const percent = Math.max(2, Math.min(100, progress ?? 0));
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={update.dismiss}
    >
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <Text style={styles.kicker}>{i18n.t("lmpAccount.update.kicker")}</Text>
          <Text style={styles.title}>
            {i18n.t("lmpAccount.update.title", { version: release.version })}
          </Text>
          <Text style={styles.meta}>
            {i18n.t("lmpAccount.update.summary", {
              current: update.currentVersion,
              latest: release.version,
            })}
            {release.required ? i18n.t("lmpAccount.update.required") : ""}
          </Text>
          {release.notes ? (
            <ScrollView style={styles.notes} contentContainerStyle={styles.notesContent}>
              <Text style={styles.notesText}>{release.notes}</Text>
            </ScrollView>
          ) : null}
          {downloading ? (
            <View style={styles.progressBlock}>
              <Text style={styles.progressLabel}>
                {i18n.t("lmpAccount.update.downloading", { percent: progress ?? 0 })}
              </Text>
              <View style={styles.progressTrack}>
                <View style={[styles.progressFill, { width: `${percent}%` }]} />
              </View>
              <Text style={styles.hint}>{i18n.t("lmpAccount.update.downloadHint")}</Text>
            </View>
          ) : null}
          {ready ? (
            <Text style={styles.success}>{i18n.t("lmpAccount.update.installHint")}</Text>
          ) : null}
          {failed ? <Text style={styles.error}>{error}</Text> : null}
          {!downloading && !ready ? (
            <View style={styles.settings}>
              <UpdateSettingRow
                label={i18n.t("lmpAccount.update.autoCheck")}
                value={autoCheck}
                onValueChange={update.setAutoCheck}
              />
              <UpdateSettingRow
                label={i18n.t("lmpAccount.update.wifiOnly")}
                value={wifiOnly}
                onValueChange={update.setWifiOnly}
              />
            </View>
          ) : null}
          {!downloading ? (
            <View style={styles.actions}>
              {ready ? (
                <PressHighlight style={styles.buttonPrimary} onPress={update.dismiss}>
                  <Text style={styles.primaryText}>{i18n.t("lmpAccount.update.gotIt")}</Text>
                </PressHighlight>
              ) : (
                <>
                  {release.required ? null : (
                    <PressHighlight style={styles.buttonSecondary} onPress={update.dismiss}>
                      <Text style={styles.secondaryText}>{i18n.t("lmpAccount.update.later")}</Text>
                    </PressHighlight>
                  )}
                  <PressHighlight style={styles.buttonPrimary} onPress={update.install}>
                    <Text style={styles.primaryText}>
                      {failed
                        ? i18n.t("lmpAccount.update.retry")
                        : i18n.t("lmpAccount.update.updateNow")}
                    </Text>
                  </PressHighlight>
                </>
              )}
            </View>
          ) : null}
        </View>
      </View>
    </Modal>
  );
});

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.72)",
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  sheet: {
    width: "100%",
    maxWidth: 460,
    borderRadius: 18,
    backgroundColor: "#1B1715",
    borderWidth: 1,
    borderColor: "#3B322D",
    padding: 20,
    gap: 12,
  },
  kicker: {
    color: "#D97757",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 1.2,
  },
  title: {
    color: "#F7F2ED",
    fontSize: 20,
    fontWeight: "700",
  },
  meta: {
    color: "#A79A91",
    fontSize: 13,
  },
  notes: {
    maxHeight: 150,
  },
  notesContent: {
    paddingRight: 4,
  },
  notesText: {
    color: "#D8CFC7",
    fontSize: 13,
    lineHeight: 20,
  },
  progressBlock: {
    gap: 8,
    paddingTop: 4,
  },
  progressLabel: {
    color: "#F7F2ED",
    fontSize: 14,
    fontWeight: "600",
  },
  progressTrack: {
    height: 8,
    borderRadius: 999,
    backgroundColor: "#2D2622",
    overflow: "hidden",
  },
  progressFill: {
    height: 8,
    borderRadius: 999,
    backgroundColor: "#D97757",
  },
  hint: {
    color: "#9E9289",
    fontSize: 12.5,
    lineHeight: 18,
  },
  success: {
    color: "#7DD3A0",
    fontSize: 13,
    lineHeight: 20,
  },
  error: {
    color: "#F08A6A",
    fontSize: 13,
    lineHeight: 20,
  },
  settings: {
    borderTopWidth: 1,
    borderTopColor: "#2F2824",
    paddingTop: 8,
    gap: 8,
  },
  settingRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 3,
  },
  settingLabel: {
    color: "#E5DCD4",
    fontSize: 13.5,
  },
  actions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 10,
    paddingTop: 4,
  },
  buttonSecondary: {
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 10,
    backgroundColor: "#2A2421",
    borderWidth: 1,
    borderColor: "#443A34",
  },
  secondaryText: {
    color: "#E5DCD4",
    fontSize: 14,
    fontWeight: "600",
  },
  buttonPrimary: {
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 10,
    backgroundColor: "#D97757",
  },
  primaryText: {
    color: "#1B1411",
    fontSize: 14,
    fontWeight: "700",
  },
});
