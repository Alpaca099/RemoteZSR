import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Settings from "lucide-react-native/icons/settings";
import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import type { DismissToast, ToastApi, ToastVariant } from "@/components/toast-host";
import type { VoiceIssueGuidance } from "./voice-guidance";

let nextToastToken = 1;
const activeToastDismissers = new Map<number, DismissToast>();

function dismissToastByToken(token: number): void {
  const dismiss = activeToastDismissers.get(token);
  activeToastDismissers.delete(token);
  dismiss?.();
}

function severityToToastVariant(severity: VoiceIssueGuidance["severity"]): ToastVariant {
  if (severity === "info") return "info";
  if (severity === "warning") return "warning";
  return "error";
}

function VoiceIssueToastContent({
  guidance,
  onOpenVoiceSettings,
  onRetryDownload,
  toastToken,
}: {
  guidance: VoiceIssueGuidance;
  onOpenVoiceSettings?: () => void;
  onRetryDownload?: (modelId: string) => void;
  toastToken: number;
}) {
  const handleOpenSettings = useCallback(() => {
    dismissToastByToken(toastToken);
    onOpenVoiceSettings?.();
  }, [onOpenVoiceSettings, toastToken]);

  const handleRetry = useCallback(() => {
    if (!guidance.retryModelId) return;
    dismissToastByToken(toastToken);
    onRetryDownload?.(guidance.retryModelId);
  }, [guidance.retryModelId, onRetryDownload, toastToken]);

  const progressStyle = useMemo(
    () =>
      guidance.progressPercent !== null
        ? [
            styles.progressFill,
            { width: `${Math.max(4, Math.min(100, guidance.progressPercent))}%` as const },
          ]
        : null,
    [guidance.progressPercent],
  );

  return (
    <View style={styles.container}>
      <Text style={styles.title}>{guidance.title}</Text>
      <Text style={styles.detail}>{guidance.detail}</Text>
      {progressStyle ? (
        <View style={styles.progressTrack}>
          <View style={progressStyle} />
        </View>
      ) : null}
      <Text style={styles.suggestion}>{guidance.suggestion}</Text>
      {guidance.retryModelId || guidance.canOpenVoiceSettings ? (
        <View style={styles.actions}>
          {guidance.retryModelId && onRetryDownload ? (
            <Button size="sm" variant="default" leftIcon={RefreshCw} onPress={handleRetry}>
              重试下载
            </Button>
          ) : null}
          {guidance.canOpenVoiceSettings && onOpenVoiceSettings ? (
            <Button size="sm" variant="outline" leftIcon={Settings} onPress={handleOpenSettings}>
              语音引擎管理
            </Button>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function showVoiceIssueToast(params: {
  toast: ToastApi;
  guidance: VoiceIssueGuidance;
  onOpenVoiceSettings?: () => void;
  onRetryDownload?: (modelId: string) => void;
}): DismissToast {
  const token = nextToastToken;
  nextToastToken += 1;
  const variant = severityToToastVariant(params.guidance.severity);

  const dismiss = params.toast.show(
    <VoiceIssueToastContent
      guidance={params.guidance}
      onOpenVoiceSettings={params.onOpenVoiceSettings}
      onRetryDownload={params.onRetryDownload}
      toastToken={token}
    />,
    {
      variant,
      layout: "action",
      durationMs: params.guidance.kind === "downloading" ? 6500 : 8000,
      testID: "voice-issue-toast",
      onDismiss: () => {
        activeToastDismissers.delete(token);
      },
    },
  );
  activeToastDismissers.set(token, dismiss);
  return dismiss;
}

const styles = StyleSheet.create((theme) => ({
  container: {
    gap: theme.spacing[1],
    paddingVertical: theme.spacing[0.5],
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  detail: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 17,
  },
  suggestion: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    lineHeight: 17,
  },
  progressTrack: {
    height: 5,
    width: "100%",
    borderRadius: 999,
    backgroundColor: theme.colors.surface3,
    overflow: "hidden",
    marginVertical: theme.spacing[0.5],
  },
  progressFill: {
    height: "100%",
    borderRadius: 999,
    backgroundColor: theme.colors.accent,
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[1.5],
    marginTop: theme.spacing[1],
  },
}));
