import { PressHighlight } from "@/components/ui/press-highlight";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import Mail from "lucide-react-native/icons/mail";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import type { Theme } from "@/styles/theme";

const ThemedMail = withUnistyles(Mail);
const accentIconMapping = (theme: Theme) => ({ color: theme.colors.accent });

const styles = StyleSheet.create((theme) => ({
  option: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[4],
    padding: theme.spacing[4],
    borderRadius: theme.borderRadius.xl,
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  optionText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
  },
  optionSubtext: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    marginTop: theme.spacing[1],
  },
  optionBody: {
    flex: 1,
  },
}));

export interface AddHostMethodModalProps {
  visible: boolean;
  onClose: () => void;
  onEmailBind: () => void;
}

/** LMP hosts are added by signing in with the same email on both devices. */
export function AddHostMethodModal({ visible, onClose, onEmailBind }: AddHostMethodModalProps) {
  const { t } = useTranslation();
  const header = useMemo<SheetHeader>(() => ({ title: t("settings.addHost") }), [t]);
  const handleEmailBind = useCallback(() => {
    onEmailBind();
  }, [onEmailBind]);

  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={onClose}
      testID="add-host-method-modal"
    >
      <PressHighlight
        style={styles.option}
        onPress={handleEmailBind}
        accessibilityRole="button"
        accessibilityLabel={t("pairing.connectionMethods.emailBind.title")}
        testID="add-host-method-email-bind"
      >
        <ThemedMail size={18} uniProps={accentIconMapping} />
        <View style={styles.optionBody}>
          <Text style={styles.optionText}>{t("pairing.connectionMethods.emailBind.title")}</Text>
          <Text style={styles.optionSubtext}>
            {t("pairing.connectionMethods.emailBind.description")}
          </Text>
        </View>
      </PressHighlight>
    </AdaptiveModalSheet>
  );
}
