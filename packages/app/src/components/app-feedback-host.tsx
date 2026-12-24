import { AppFeedbackSheet } from "@/components/app-feedback-sheet";
import { isElectronRuntime } from "@/desktop/host";
import { useAppFeedbackStore } from "@/diagnostics/feedback-store";
import { resolveAppVersion } from "@/utils/app-version";

export function AppFeedbackHost() {
  const visible = useAppFeedbackStore((state) => state.visible);
  const close = useAppFeedbackStore((state) => state.close);

  return (
    <AppFeedbackSheet
      visible={visible}
      onClose={close}
      appVersion={resolveAppVersion()}
      isDesktopApp={isElectronRuntime()}
    />
  );
}
