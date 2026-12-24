import { Platform } from "react-native";
import { invokeDesktopCommand } from "@/desktop/electron/invoke";
import { isElectronRuntime } from "@/desktop/host";
import { getHostRuntimeStore, type HostRuntimeSnapshot } from "@/runtime/host-runtime";
import type { HostProfile } from "@/types/host-connection";
import {
  formatAppDiagnosticHeader,
  formatDiagnosticSection,
  formatHostRuntimeSection,
  formatServerInfoSection,
  redactAppDiagnosticReport,
} from "./app-diagnostic-report";
import { collectDesktopDiagnosticSections } from "./desktop-diagnostic-report";

export type DiagnosticProgressStatus = "pending" | "running" | "done" | "failed";

export interface CollectAppDiagnosticInput {
  appVersion: string | null;
  isDesktopApp: boolean;
  hosts: HostProfile[];
  onProgress?: (id: string, label: string, status: DiagnosticProgressStatus) => void;
  isCurrent?: () => boolean;
  labels?: {
    client: string;
    desktop: string;
  };
}

async function collectHostDiagnosticSections(
  host: HostProfile,
  snapshot: HostRuntimeSnapshot | null,
): Promise<{ sections: string[]; status: DiagnosticProgressStatus }> {
  const sections = [formatHostRuntimeSection({ host, snapshot })];
  const client = snapshot?.client ?? null;
  if (snapshot?.connectionStatus !== "online" || !client) {
    sections.push(
      formatDiagnosticSection(`Host diagnostics: ${host.label}`, [
        { label: "Status", value: "host is not connected" },
      ]),
    );
    return { sections, status: "done" };
  }

  try {
    const serverInfo = client.getLastServerInfoMessage();
    sections.push(formatServerInfoSection(serverInfo));

    const rttMs = await client.measureLatency({ timeoutMs: 5000 });
    sections.push(
      formatDiagnosticSection(`Host latency: ${host.label}`, [
        { label: "Active RTT", value: `${Math.round(rttMs)}ms` },
      ]),
    );

    if (serverInfo?.features?.daemonDiagnostics === true) {
      const result = await client.collectDiagnostics();
      sections.push(result.diagnostic);
    } else {
      sections.push(
        formatDiagnosticSection(`Daemon diagnostics: ${host.label}`, [
          { label: "Status", value: "unsupported by this daemon" },
        ]),
      );
    }

    return { sections, status: "done" };
  } catch (error) {
    sections.push(
      formatDiagnosticSection(`Host diagnostics: ${host.label}`, [
        { label: "Error", value: error instanceof Error ? error.message : String(error) },
      ]),
    );
    return { sections, status: "failed" };
  }
}

export async function collectAppDiagnosticReport(
  input: CollectAppDiagnosticInput,
): Promise<string> {
  const { appVersion, isDesktopApp, hosts, onProgress, isCurrent = () => true, labels } = input;
  const report = (id: string, label: string, status: DiagnosticProgressStatus) => {
    if (isCurrent()) onProgress?.(id, label, status);
  };
  const sections: string[] = [];

  report("client", labels?.client ?? "Client", "running");
  sections.push(
    formatAppDiagnosticHeader({
      appVersion,
      platform: Platform.OS,
      isDesktopApp,
      hostCount: hosts.length,
    }),
  );
  report("client", labels?.client ?? "Client", "done");

  if (isDesktopApp) {
    const desktopLabel = labels?.desktop ?? "Desktop";
    report("desktop", desktopLabel, "running");
    try {
      const desktopResult = await collectDesktopDiagnosticSections();
      sections.push(...desktopResult.sections);
      report("desktop", desktopLabel, desktopResult.status);
    } catch {
      report("desktop", desktopLabel, "failed");
    }
  }

  const store = getHostRuntimeStore();
  for (const host of hosts) {
    const hostProgressId = `host:${host.serverId}`;
    report(hostProgressId, host.label, "running");
    const snapshot = store.getSnapshot(host.serverId);
    const hostResult = await collectHostDiagnosticSections(host, snapshot);
    sections.push(...hostResult.sections);
    report(hostProgressId, host.label, hostResult.status);
  }

  return redactAppDiagnosticReport(sections.join("\n\n"), hosts);
}

export function buildDiagnosticFileName(appVersion: string | null): string {
  const stamp = new Date()
    .toISOString()
    .replace(/[:.]/g, "-")
    .replace("T", "_")
    .slice(0, 19);
  const version = (appVersion ?? "unknown").replace(/[^a-zA-Z0-9._-]/g, "_");
  return `LMP-diagnostics-${version}-${stamp}.txt`;
}

export interface SaveDiagnosticReportResult {
  path?: string;
  fileName?: string;
  downloaded?: boolean;
}

export async function saveDiagnosticReport(
  contents: string,
  appVersion: string | null,
): Promise<SaveDiagnosticReportResult> {
  const fileName = buildDiagnosticFileName(appVersion);
  if (isElectronRuntime()) {
    return invokeDesktopCommand<SaveDiagnosticReportResult>("save_diagnostics_report", {
      fileName,
      contents,
    });
  }
  if (typeof document !== "undefined") {
    const blob = new Blob([contents], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { fileName, downloaded: true };
  }
  throw new Error("Saving files is not supported in this environment.");
}
