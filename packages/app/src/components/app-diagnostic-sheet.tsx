import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Text, View } from "react-native";
import Copy from "lucide-react-native/icons/copy";
import Download from "lucide-react-native/icons/download";
import RotateCw from "lucide-react-native/icons/rotate-cw";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";

import {
  AdaptiveModalSheet,
  SheetHeaderIconButton,
  type SheetHeader,
} from "@/components/adaptive-modal-sheet";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { ScrollableCodeSurface, SurfaceCard } from "@/components/ui/scrollable-code-surface";
import { useToast } from "@/contexts/toast-context";
import { useHosts } from "@/runtime/host-runtime";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { collectAppDiagnosticReport, saveDiagnosticReport } from "@/diagnostics/collect-app-diagnostics";

interface AppDiagnosticSheetProps {
  visible: boolean;
  onClose: () => void;
  appVersion: string | null;
  isDesktopApp: boolean;
}

type ProgressStatus = "pending" | "running" | "done" | "failed";

interface ProgressRow {
  id: string;
  label: string;
  status: ProgressStatus;
}


const SNAP_POINTS = ["55%", "88%"];
const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const foregroundMutedColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});

export function AppDiagnosticSheet({
  visible,
  onClose,
  appVersion,
  isDesktopApp,
}: AppDiagnosticSheetProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const hosts = useHosts();
  const [diagnostic, setDiagnostic] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState<ProgressRow[]>([]);
  const runIdRef = useRef(0);

  const updateProgress = useCallback((id: string, label: string, status: ProgressStatus) => {
    setProgress((current) => {
      const existing = current.find((row) => row.id === id);
      if (existing) {
        return current.map((row) => (row.id === id ? { ...row, label, status } : row));
      }
      return [...current, { id, label, status }];
    });
  }, []);

  const runDiagnostics = useCallback(async () => {
    const runId = runIdRef.current + 1;
    runIdRef.current = runId;
    const isCurrentRun = () => runIdRef.current === runId;
    const updateRunProgress = (id: string, label: string, status: ProgressStatus) => {
      if (isCurrentRun()) updateProgress(id, label, status);
    };

    setLoading(true);
    setDiagnostic(null);
    setProgress([]);

    try {
      const report = await collectAppDiagnosticReport({
        appVersion,
        isDesktopApp,
        hosts,
        labels: {
          client: t("settings.diagnostics.app.progress.client"),
          desktop: t("settings.diagnostics.app.progress.desktop"),
        },
        onProgress: updateRunProgress,
        isCurrent: isCurrentRun,
      });
      if (isCurrentRun()) setDiagnostic(report);
    } finally {
      if (isCurrentRun()) setLoading(false);
    }
  }, [appVersion, hosts, isDesktopApp, t, updateProgress]);

  useEffect(() => {
    if (visible) {
      void runDiagnostics();
    } else {
      runIdRef.current += 1;
      setLoading(false);
      setDiagnostic(null);
      setProgress([]);
    }
  }, [visible, runDiagnostics]);

  const handleRefreshPress = useCallback(() => {
    void runDiagnostics();
  }, [runDiagnostics]);

  const handleCopyPress = useCallback(() => {
    if (!diagnostic) return;
    void Clipboard.setStringAsync(diagnostic)
      .then(() => toast.copied(t("settings.diagnostics.app.copyLabel")))
      .catch(() => toast.error(t("settings.diagnostics.app.copyFailed")));
  }, [diagnostic, t, toast]);

  const handleSavePress = useCallback(async () => {
    if (!diagnostic) return;
    setSaving(true);
    try {
      const result = await saveDiagnosticReport(diagnostic, appVersion);
      if (result.path) {
        toast.show(t("settings.diagnostics.app.exportSuccess", { path: result.path }));
      } else {
        toast.show(t("settings.diagnostics.app.exportSuccessDownload", { fileName: result.fileName ?? "" }));
      }
    } catch {
      toast.error(t("settings.diagnostics.app.exportFailed"));
    } finally {
      setSaving(false);
    }
  }, [appVersion, diagnostic, t, toast]);

  const header = useMemo<SheetHeader>(
    () => ({
      title: t("settings.diagnostics.app.title"),
      actions: (
        <>
          <SheetHeaderIconButton
            icon={Copy}
            label={t("settings.diagnostics.app.copyAccessibility")}
            onPress={handleCopyPress}
            disabled={!diagnostic}
          />
          <SheetHeaderIconButton
            icon={Download}
            label={t("settings.diagnostics.app.exportAccessibility")}
            onPress={handleSavePress}
            disabled={!diagnostic || saving}
            busy={saving}
          />
          <SheetHeaderIconButton
            icon={RotateCw}
            label={
              loading
                ? t("settings.diagnostics.app.refreshingAccessibility")
                : t("settings.diagnostics.app.refreshAccessibility")
            }
            onPress={handleRefreshPress}
            busy={loading}
          />
        </>
      ),
    }),
    [diagnostic, handleCopyPress, handleRefreshPress, handleSavePress, loading, saving, t],
  );

  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={onClose}
      snapPoints={SNAP_POINTS}
      desktopHeight="auto"
      scrollable={false}
      testID="app-diagnostic-sheet"
    >
      {diagnostic ? (
        <ScrollableCodeSurface key={visible ? "visible" : "hidden"} maxHeight={520}>
          {diagnostic}
        </ScrollableCodeSurface>
      ) : (
        <SurfaceCard key={visible ? "visible" : "hidden"}>
          <View style={styles.progressContent}>
            {progress.length === 0 ? (
              <View style={styles.progressRow}>
                <ThemedLoadingSpinner size={ICON_SIZE.sm} uniProps={foregroundMutedColorMapping} />
                <Text style={styles.mutedText}>{t("settings.diagnostics.app.running")}</Text>
              </View>
            ) : (
              progress.map((row) => (
                <View key={row.id} style={styles.progressRow}>
                  {row.status === "running" || row.status === "pending" ? (
                    <ThemedLoadingSpinner
                      size={ICON_SIZE.sm}
                      uniProps={foregroundMutedColorMapping}
                    />
                  ) : (
                    <View
                      style={row.status === "failed" ? styles.statusDotFailed : styles.statusDot}
                    />
                  )}
                  <Text
                    style={styles.mutedText}
                  >{`${row.label}: ${formatProgressStatus(row.status)}`}</Text>
                </View>
              ))
            )}
          </View>
        </SurfaceCard>
      )}
    </AdaptiveModalSheet>
  );
}


function formatProgressStatus(status: ProgressStatus): string {
  switch (status) {
    case "done":
      return "done";
    case "failed":
      return "failed";
    case "running":
    case "pending":
      return "running";
  }
}

const styles = StyleSheet.create((theme) => ({
  progressContent: {
    paddingVertical: theme.spacing[4],
    paddingHorizontal: theme.spacing[4],
    gap: theme.spacing[3],
  },
  progressRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: 24,
  },
  mutedText: {
    flex: 1,
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.success,
  },
  statusDotFailed: {
    width: 8,
    height: 8,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.destructive,
  },
}));
