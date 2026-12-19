import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { openExternalUrl } from "@/utils/open-external-url";

const MOBILE_DOWNLOAD_URL = "https://letmeplay.cn:8446/#downloads";

/** Open the official site's download chooser to get the mobile app. */
export function PhoneStep() {
  const { t } = useTranslation();
  const openDownloads = useCallback(() => {
    void openExternalUrl(MOBILE_DOWNLOAD_URL).catch(console.error);
  }, []);

  return (
    <View style={styles.container}>
      <Button variant="default" onPress={openDownloads}>
        {t("onboarding.setup.steps.phone.downloadMobile")}
      </Button>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    gap: theme.spacing[6],
  },
}));
