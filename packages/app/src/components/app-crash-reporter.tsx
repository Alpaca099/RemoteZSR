import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/contexts/toast-context";
import { invokeDesktopCommand } from "@/desktop/electron/invoke";
import { isElectronRuntime } from "@/desktop/host";

interface StartupCrashNotice {
  abnormalExit: boolean;
  previousStartedAt: string | null;
  crashCount: number;
}

/**
 * Captures renderer errors/rejections into the desktop crash log and shows a one-time
 * notice after a previous abnormal exit. Rendering nothing.
 */
export function AppCrashReporter() {
  const { t } = useTranslation();
  const toast = useToast();

  useEffect(() => {
    if (!isElectronRuntime()) return;
    let reported = 0;
    const windowStart = Date.now();
    const report = (payload: Record<string, unknown>) => {
      if (Date.now() - windowStart > 60_000) {
        reported = 0;
      }
      if (reported >= 10) return;
      reported += 1;
      void invokeDesktopCommand("report_renderer_crash", payload).catch(() => {});
    };
    const onError = (event: ErrorEvent) => {
      const error = event.error instanceof Error ? event.error : null;
      report({
        message: event.message || error?.message || "Unknown renderer error",
        stack: error?.stack,
        source: event.filename,
        line: event.lineno,
        column: event.colno,
      });
    };
    const onRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      report({
        message: reason instanceof Error ? reason.message : String(reason ?? "Unhandled rejection"),
        stack: reason instanceof Error ? reason.stack : undefined,
      });
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);

    let active = true;
    void invokeDesktopCommand<StartupCrashNotice | null>("desktop_take_crash_notice")
      .then((notice) => {
        if (!active || !notice?.abnormalExit) return;
        toast.show(t("settings.diagnostics.app.crashNotice"));
      })
      .catch(() => {});

    return () => {
      active = false;
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, [t, toast]);

  return null;
}
