import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { app, crashReporter } from "electron";
import log from "electron-log/main";

export interface CrashRecord {
  at: string;
  kind: string;
  process: string;
  message?: string;
  stack?: string;
  detail?: string;
}

export interface CrashDiagnostics {
  crashDumpsPath: string;
  records: CrashRecord[];
}

interface StartupCrashNotice {
  abnormalExit: boolean;
  previousStartedAt: string | null;
  crashCount: number;
}

const MAX_RECORDS = 100;
let startupCrashNotice: StartupCrashNotice | null = null;

function reportsPath(): string {
  return path.join(app.getPath("userData"), "crash-reports.jsonl");
}

function runLockPath(): string {
  return path.join(app.getPath("userData"), "running.lock");
}

function readRecords(): CrashRecord[] {
  try {
    if (!existsSync(reportsPath())) return [];
    return readFileSync(reportsPath(), "utf8")
      .split("\n")
      .map((line) => {
        try {
          return JSON.parse(line) as CrashRecord;
        } catch {
          return null;
        }
      })
      .filter((record): record is CrashRecord => record !== null);
  } catch {
    return [];
  }
}

function writeRecords(records: CrashRecord[]): void {
  try {
    writeFileSync(
      reportsPath(),
      records.map((record) => JSON.stringify(record)).join("\n") + (records.length ? "\n" : ""),
      "utf8",
    );
  } catch (error) {
    log.warn("[crash] failed to write crash records", error);
  }
}

function isDuplicate(record: CrashRecord): boolean {
  const recent = readRecords().slice(-6);
  const cutoff = Date.now() - 60_000;
  return recent.some(
    (existing) =>
      existing.kind === record.kind &&
      existing.message === record.message &&
      Date.parse(existing.at) > cutoff,
  );
}

export function recordCrash(
  kind: string,
  details: { message?: string; stack?: string; detail?: string } = {},
): void {
  const record: CrashRecord = {
    at: new Date().toISOString(),
    kind,
    process: "desktop",
    ...(details.message ? { message: details.message.slice(0, 2000) } : {}),
    ...(details.stack ? { stack: details.stack.slice(0, 8000) } : {}),
    ...(details.detail ? { detail: details.detail.slice(0, 2000) } : {}),
  };
  try {
    if (isDuplicate(record)) return;
    const records = readRecords();
    records.push(record);
    writeRecords(records.slice(-MAX_RECORDS));
    log.error("[crash]", kind, details.message ?? details.detail ?? "");
  } catch (error) {
    log.warn("[crash] failed to record crash", error);
  }
}

export function initializeCrashCapture(): void {
  try {
    crashReporter.start({
      productName: "Let Me Play",
      companyName: "Let Me Play",
      uploadToServer: false,
      compress: true,
      ignoreSystemCrashHandler: false,
    });
  } catch (error) {
    log.warn("[crash] failed to start crash reporter", error);
  }

  // Detect a previous session that never reached a clean quit.
  try {
    const lockFile = runLockPath();
    if (existsSync(lockFile)) {
      let previousStartedAt: string | null = null;
      let previousPid: number | null = null;
      try {
        const previous = JSON.parse(readFileSync(lockFile, "utf8")) as {
          startedAt?: string;
          pid?: number;
        };
        previousStartedAt = typeof previous.startedAt === "string" ? previous.startedAt : null;
        previousPid = typeof previous.pid === "number" ? previous.pid : null;
      } catch {
        // A malformed lock still means the previous session did not exit cleanly.
      }
      recordCrash("previous-abnormal-exit", {
        detail: `previous pid=${previousPid ?? "unknown"} startedAt=${previousStartedAt ?? "unknown"}`,
      });
      startupCrashNotice = {
        abnormalExit: true,
        previousStartedAt,
        crashCount: readRecords().length,
      };
    }
    writeFileSync(
      lockFile,
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
      "utf8",
    );
  } catch (error) {
    log.warn("[crash] failed to manage the run lock", error);
  }

  process.on("uncaughtException", (error) => {
    recordCrash("main-uncaught-exception", { message: error.message, stack: error.stack });
    // Preserve Node's default exit-on-uncaughtException behaviour.
    process.removeAllListeners("uncaughtException");
    throw error;
  });
  process.on("unhandledRejection", (reason) => {
    recordCrash("main-unhandled-rejection", {
      message: reason instanceof Error ? reason.message : String(reason),
      stack: reason instanceof Error ? reason.stack : undefined,
    });
  });
}

export function markCleanQuit(): void {
  try {
    rmSync(runLockPath(), { force: true });
  } catch (error) {
    log.warn("[crash] failed to clear the run lock", error);
  }
}

export function getCrashDiagnostics(): CrashDiagnostics {
  return {
    crashDumpsPath: app.getPath("crashDumps"),
    records: readRecords().slice(-MAX_RECORDS),
  };
}

export function takeStartupCrashNotice(): StartupCrashNotice | null {
  const notice = startupCrashNotice;
  startupCrashNotice = null;
  return notice;
}

export function reportRendererCrash(args?: Record<string, unknown>): void {
  const message = typeof args?.message === "string" ? args.message : "";
  const stack = typeof args?.stack === "string" ? args.stack : undefined;
  const source = typeof args?.source === "string" ? args.source : undefined;
  const line = typeof args?.line === "number" ? args.line : undefined;
  const column = typeof args?.column === "number" ? args.column : undefined;
  recordCrash("renderer-error", {
    message: message || "Unknown renderer error",
    stack,
    detail: source ? `${source}:${line ?? 0}:${column ?? 0}` : undefined,
  });
}
