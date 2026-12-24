import * as Clipboard from "expo-clipboard";
import { useCallback, useMemo, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import Check from "lucide-react-native/icons/check";
import { useTranslation } from "react-i18next";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { useToast } from "@/contexts/toast-context";
import { collectAppDiagnosticReport } from "@/diagnostics/collect-app-diagnostics";
import { useHosts } from "@/runtime/host-runtime";

interface AppFeedbackSheetProps {
  visible: boolean;
  onClose: () => void;
  appVersion: string | null;
  isDesktopApp: boolean;
}

const SNAP_POINTS = ["65%", "92%"];

export function AppFeedbackSheet({
  visible,
  onClose,
  appVersion,
  isDesktopApp,
}: AppFeedbackSheetProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const { theme } = useUnistyles();
  const hosts = useHosts();
  const [description, setDescription] = useState("");
  const [contact, setContact] = useState("");
  const [includeDiagnostics, setIncludeDiagnostics] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const handleClose = useCallback(() => {
    if (submitting) return;
    onClose();
  }, [onClose, submitting]);

  const handleSubmit = useCallback(async () => {
    const trimmed = description.trim();
    if (!trimmed) {
      toast.error(t("settings.diagnostics.app.feedbackEmptyDescription"));
      return;
    }
    setSubmitting(true);
    try {
      const report = includeDiagnostics
        ? await collectAppDiagnosticReport({ appVersion, isDesktopApp, hosts })
        : "";
      const lines = [
        `${t("settings.diagnostics.app.feedbackDescriptionLabel")}: ${trimmed}`,
        contact.trim()
          ? `${t("settings.diagnostics.app.feedbackContactLabel")}: ${contact.trim()}`
          : null,
        `${t("settings.about.appVersion")}: ${appVersion ?? "unknown"}`,
        report ? "" : null,
        report || null,
      ].filter((line): line is string => line !== null);
      await Clipboard.setStringAsync(lines.join("\n"));
      toast.show(t("settings.diagnostics.app.feedbackCopied"));
      setDescription("");
      setContact("");
      onClose();
    } catch {
      toast.error(t("settings.diagnostics.app.feedbackCopyFailed"));
    } finally {
      setSubmitting(false);
    }
  }, [appVersion, contact, description, hosts, includeDiagnostics, isDesktopApp, onClose, t, toast]);

  const header = useMemo<SheetHeader>(
    () => ({ title: t("settings.diagnostics.app.feedbackTitle") }),
    [t],
  );

  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={handleClose}
      snapPoints={SNAP_POINTS}
      desktopHeight="auto"
      testID="app-feedback-sheet"
    >
      <View style={styles.content}>
        <Text style={styles.hint}>{t("settings.diagnostics.app.feedbackHint")}</Text>
        <Text style={styles.label}>{t("settings.diagnostics.app.feedbackDescriptionLabel")}</Text>
        <TextInput
          style={styles.input}
          multiline
          value={description}
          onChangeText={setDescription}
          placeholder={t("settings.diagnostics.app.feedbackDescriptionPlaceholder")}
          placeholderTextColor={theme.colors.foregroundExtraMuted}
          editable={!submitting}
          testID="app-feedback-description"
        />
        <Text style={styles.label}>{t("settings.diagnostics.app.feedbackContactLabel")}</Text>
        <TextInput
          style={styles.inputSingle}
          value={contact}
          onChangeText={setContact}
          placeholder={t("settings.diagnostics.app.feedbackContactPlaceholder")}
          placeholderTextColor={theme.colors.foregroundExtraMuted}
          editable={!submitting}
          testID="app-feedback-contact"
        />
        <Pressable
          style={styles.toggleRow}
          onPress={() => setIncludeDiagnostics((current) => !current)}
          disabled={submitting}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: includeDiagnostics }}
          testID="app-feedback-include-diagnostics"
        >
          <View style={[styles.checkbox, includeDiagnostics && styles.checkboxChecked]}>
            {includeDiagnostics ? <Check size={12} color={theme.colors.surface0} /> : null}
          </View>
          <Text style={styles.toggleLabel}>
            {t("settings.diagnostics.app.feedbackIncludeDiagnostics")}
          </Text>
        </Pressable>
        <View style={styles.actions}>
          <Button
            variant="default"
            onPress={() => void handleSubmit()}
            disabled={!description.trim() || submitting}
            loading={submitting}
            testID="app-feedback-copy"
          >
            {t("settings.diagnostics.app.feedbackSubmit")}
          </Button>
        </View>
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: {
    paddingHorizontal: theme.spacing[4],
    paddingBottom: theme.spacing[4],
    gap: theme.spacing[2],
  },
  hint: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    lineHeight: Math.round(theme.fontSize.sm * 1.5),
  },
  label: {
    marginTop: theme.spacing[2],
    fontSize: theme.fontSize.sm,
    fontWeight: "600",
    color: theme.colors.foreground,
  },
  input: {
    minHeight: 120,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    textAlignVertical: "top",
  },
  inputSingle: {
    height: 40,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    paddingHorizontal: theme.spacing[3],
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  toggleRow: {
    marginTop: theme.spacing[2],
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  checkbox: {
    width: 18,
    height: 18,
    borderRadius: theme.borderRadius.sm,
    borderWidth: 1,
    borderColor: theme.colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  checkboxChecked: {
    backgroundColor: theme.colors.foreground,
    borderColor: theme.colors.foreground,
  },
  toggleLabel: {
    flex: 1,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  actions: {
    marginTop: theme.spacing[3],
    flexDirection: "row",
    justifyContent: "flex-end",
  },
}));
