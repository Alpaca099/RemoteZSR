import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { serverText } from "./i18n.js";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  execCommand,
  spawnProcess,
  type PaseoApi,
  type PluginTerminalCreateRequest,
} from "@getpaseo/plugin/server";
import {
  ENGINE_CATALOG,
  type EngineCatalogItem,
  type EngineId,
  type EngineInstallOperation,
  type EngineInstallProgress,
  type EngineInstallStage,
  type EngineStatusView,
} from "../shared/contracts.js";
import { resolveHubDataDir } from "./store.js";

export interface EngineInstallLogEvent {
  engineId: EngineId;
  phase: "started" | "progress" | "stdout" | "stderr" | "configuring" | "completed" | "failed";
  line: string;
  progress?: EngineInstallProgress;
  timestamp: number;
}

export interface EngineLoginEvent {
  sessionId: string;
  engineId: EngineId;
  phase: "started" | "url" | "output" | "completed" | "failed" | "canceled";
  url?: string | null;
  line: string;
  timestamp: number;
}

type LogListener = (event: EngineInstallLogEvent) => void;
type LoginListener = (event: EngineLoginEvent) => void;

interface ActiveLoginSession {
  sessionId: string;
  engineId: EngineId;
  child: ChildProcess;
  canceled: boolean;
  emittedUrls: Set<string>;
  timeoutTimer: ReturnType<typeof setTimeout>;
  pollTimer: ReturnType<typeof setInterval> | null;
}

interface PendingTuiLaunch {
  id: string;
  workspaceId: string;
  name: string;
  command: string;
  env: Record<string, string>;
  expiresAt: number;
}

interface ManagedTuiSession {
  terminalId: string;
  workspaceId: string;
  engineId: EngineId;
  agentId: string | null;
  name: string;
  createdAt: number;
  lastUsedAt: number;
  paseo: PaseoApi;
}

const IS_WIN = process.platform === "win32";
const VERSION_CACHE_TTL_MS = 60_000;
const LATEST_VERSION_CACHE_TTL_MS = 6 * 60 * 60_000;
const LOGIN_SESSION_TIMEOUT_MS = 10 * 60_000;
const TUI_IDLE_TIMEOUT_MS = 30 * 60_000;
const TUI_REAP_INTERVAL_MS = 60_000;
const DEFAULT_AUTO_UPDATE_INTERVAL_MS = 24 * 60 * 60_000;
const PROGRESS_HEARTBEAT_MS = 1_200;
const PROGRESS_RETENTION_MS = 30_000;

export interface ParsedNpmProgressLine {
  kind: "tarball" | "manifest" | "reify" | "summary" | "noise" | "other";
  resourceName?: string;
  packageCount?: number;
}

function extractNpmResourceName(urlOrPath: string): string {
  const clean = urlOrPath.split("?")[0] ?? urlOrPath;
  const tgzMatch = /\/([^/]+)\.tgz$/i.exec(clean);
  if (tgzMatch?.[1]) return tgzMatch[1];
  const scopedMatch = /\/(@[^/]+\/[^/]+?)(?:\/|$)/i.exec(clean);
  if (scopedMatch?.[1]) {
    try {
      return decodeURIComponent(scopedMatch[1]);
    } catch {
      return scopedMatch[1];
    }
  }
  const tail = clean.split("/").toReversed().find(Boolean);
  if (!tail) return "";
  try {
    return decodeURIComponent(tail);
  } catch {
    return tail;
  }
}

/**
 * Classifies a single `npm install --loglevel=http` output line into a structured
 * progress event so the UI can show honest download/extraction progress without noise.
 */
export function parseNpmProgressLine(rawLine: string): ParsedNpmProgressLine {
  const line = rawLine.trim();
  if (!line) return { kind: "noise" };

  const httpMatch = /^npm\s+http\s+fetch\s+(?:GET|POST)\s+\d+\s+(\S+)/i.exec(line);
  if (httpMatch?.[1]) {
    const url = httpMatch[1];
    const resourceName = extractNpmResourceName(url);
    if (/\.tgz(?:$|\?)/i.test(url)) {
      return { kind: "tarball", resourceName };
    }
    return { kind: "manifest", resourceName };
  }

  const summaryMatch = /^(?:added|changed|up to date|removed)\s+(\d+)\s+package/i.exec(line);
  if (summaryMatch?.[1]) {
    return { kind: "summary", packageCount: Number.parseInt(summaryMatch[1], 10) };
  }

  if (/\b(?:reify|postinstall|install scripts?|building fresh packages)\b/i.test(line)) {
    return { kind: "reify" };
  }

  if (/^npm\s+(?:http|timing|verb|silly)\b/i.test(line)) {
    return { kind: "noise" };
  }

  return { kind: "other" };
}

export function buildInstallProgressSnapshot(input: {
  operation: EngineInstallOperation;
  stage: EngineInstallStage;
  stageLabel: string;
  percent: number;
  prevPercent?: number;
  packagesFetched: number;
  startedAt: number;
  detail: string;
  now?: number;
}): EngineInstallProgress {
  const now = input.now ?? Date.now();
  const clampedTarget = Math.max(0, Math.min(100, Math.round(input.percent)));
  const percent =
    input.stage === "failed" ? clampedTarget : Math.max(input.prevPercent ?? 0, clampedTarget);
  return {
    operation: input.operation,
    stage: input.stage,
    stageLabel: input.stageLabel,
    percent,
    packagesFetched: Math.max(0, input.packagesFetched),
    elapsedMs: Math.max(0, now - input.startedAt),
    detail: input.detail,
    updatedAt: now,
  };
}

export function estimateDownloadPercent(input: {
  manifestsFetched: number;
  tarballsFetched: number;
  elapsedMs: number;
}): { stage: "resolving" | "downloading"; stageLabel: string; percent: number } {
  const totalFetched = input.manifestsFetched + input.tarballsFetched;
  if (input.tarballsFetched > 0) {
    const ratio = 1 - Math.exp(-input.tarballsFetched / 16);
    const pct = Math.min(76, Math.round(28 + 48 * ratio));
    return {
      stage: "downloading",
      stageLabel: serverText("em.stageDownloading", { count: totalFetched }),
      percent: pct,
    };
  }
  if (input.manifestsFetched > 0) {
    const ratio = 1 - Math.exp(-input.manifestsFetched / 12);
    const pct = Math.min(30, Math.round(12 + 18 * ratio));
    return {
      stage: "resolving",
      stageLabel: serverText("em.stageResolving", { count: input.manifestsFetched }),
      percent: pct,
    };
  }
  // Gentle ramp during initial registry handshake so progress bar visibly moves
  const handshakePct = Math.min(18, Math.round(6 + (input.elapsedMs / 1_000) * 1.4));
  return {
    stage: "resolving",
    stageLabel: serverText("em.stageConnecting"),
    percent: handshakePct,
  };
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
}

function parseSemver(raw: string | null | undefined): ParsedSemver | null {
  if (!raw) return null;
  const match = /v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(raw.trim());
  if (!match) return null;
  return {
    major: Number.parseInt(match[1]!, 10),
    minor: Number.parseInt(match[2]!, 10),
    patch: Number.parseInt(match[3]!, 10),
    prerelease: match[4] ?? null,
  };
}

/**
 * Compares two semver strings. Returns 1 if a > b, -1 if a < b, 0 if equal or unparseable.
 */
export function compareSemver(a: string | null | undefined, b: string | null | undefined): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  if (pa.prerelease === pb.prerelease) return 0;
  if (pa.prerelease === null) return 1;
  if (pb.prerelease === null) return -1;
  return pa.prerelease > pb.prerelease ? 1 : -1;
}

/**
 * Fetches the latest published version of an npm CLI package directly from the configured
 * domestic mirror registry (`<registry>/<pkg>/latest`), avoiding overseas GitHub API blocks.
 */
export async function fetchLatestNpmVersion(
  pkgName: string,
  registry: string,
  options?: { timeoutMs?: number; fetchFn?: typeof fetch },
): Promise<string | null> {
  const cleanRegistry = (registry.trim() || "https://registry.npmmirror.com").replace(/\/+$/, "");
  const url = `${cleanRegistry}/${pkgName}/latest`;
  const timeoutMs = options?.timeoutMs ?? 6_000;
  const fetchImpl = options?.fetchFn ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { version?: unknown };
    return typeof data.version === "string" && data.version.trim() ? data.version.trim() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface CachedDetection {
  checkedAt: number;
  installed: boolean;
  installSource: "managed" | "system" | "none";
  binaryPath: string | null;
  version: string | null;
  authStatus: "logged_in" | "logged_out" | "unknown";
  authSummary: string | null;
}

function getManagedEngineDir(engineId: EngineId): string {
  return path.join(resolveHubDataDir(), "engines", engineId);
}

function getBundledEnginesDir(): string | null {
  const fromEnv = process.env.LMP_BUNDLED_ENGINES_DIR?.trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const sibling = path.resolve(path.dirname(resolveHubDataDir()), "bundled-engines");
  if (existsSync(sibling)) return sibling;
  return null;
}

function findBinInEngineRoot(rootDir: string, binName: string): string | null {
  const binDir = path.join(rootDir, "node_modules", ".bin");
  const candidates = IS_WIN
    ? [
        path.join(binDir, `${binName}.cmd`),
        path.join(binDir, `${binName}.exe`),
        path.join(binDir, binName),
      ]
    : [path.join(binDir, binName)];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function resolveManagedBinPath(item: EngineCatalogItem): string | null {
  const managed = findBinInEngineRoot(getManagedEngineDir(item.id), item.binName);
  if (managed) return managed;
  const bundledRoot = getBundledEnginesDir();
  if (bundledRoot) {
    return findBinInEngineRoot(path.join(bundledRoot, item.id), item.binName);
  }
  return null;
}

function resolveKnownSystemBinPath(item: EngineCatalogItem): string | null {
  if (!IS_WIN) return null;
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  const extraCandidates: string[] = [
    path.join(appData, "npm", `${item.binName}.cmd`),
    path.join(appData, "npm", `${item.binName}.exe`),
    path.join(os.homedir(), ".local", "bin", `${item.binName}.exe`),
  ];
  if (item.id === "antigravity") {
    extraCandidates.unshift(path.join(localAppData, "agy", "bin", "agy.exe"));
  }
  if (item.id === "dsh") {
    extraCandidates.unshift(
      path.join(
        localAppData,
        "Programs",
        "DeepSeek Harness",
        "resources",
        "runtime",
        "cli",
        "bin",
        "dsh.cmd",
      ),
    );
  }
  for (const candidate of extraCandidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

async function resolveOnSystemPath(binName: string): Promise<string | null> {
  try {
    const cmd = IS_WIN ? "where.exe" : "which";
    const { stdout } = await execCommand(cmd, [binName], { timeout: 4_000 });
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && existsSync(l));
    if (lines.length === 0) return null;
    if (IS_WIN) {
      // Prefer .exe / .cmd / .bat over extensionless shims on Windows
      const preferred = lines.find((l) => /\.(exe|cmd|bat)$/iu.test(l));
      return preferred ?? lines[0] ?? null;
    }
    return lines[0] ?? null;
  } catch {
    return null;
  }
}

async function probeVersion(binPath: string): Promise<string | null> {
  try {
    const { stdout, stderr } = await execCommand(binPath, ["--version"], {
      timeout: 8_000,
    });
    const combined = `${stdout}\n${stderr}`.trim();
    const semver = /\b\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\b/.exec(combined);
    if (semver) return semver[0];
    const firstLine = combined.split(/\r?\n/)[0]?.trim();
    return firstLine ? firstLine.slice(0, 48) : null;
  } catch {
    return null;
  }
}

async function runProbeCommand(
  binPath: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  timeoutMs = 6_000,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  let resolveResult!: (result: { exitCode: number; stdout: string; stderr: string }) => void;
  const promise = new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve) => {
    resolveResult = resolve;
  });

  let stdout = "";
  let stderr = "";
  let settled = false;
  const child = spawn(binPath, [...args], {
    env,
    shell: IS_WIN && /\.(cmd|bat)$/iu.test(binPath),
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const finish = (result: { exitCode: number; stdout: string; stderr: string }) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolveResult(result);
  };
  const timer = setTimeout(() => {
    try {
      child.kill();
    } catch {
      // Ignore kill error
    }
    finish({ exitCode: -1, stdout, stderr });
  }, timeoutMs);

  child.stdout?.on("data", (d: Buffer) => {
    stdout += d.toString("utf8");
  });
  child.stderr?.on("data", (d: Buffer) => {
    stderr += d.toString("utf8");
  });
  child.once("error", (err) => {
    finish({ exitCode: -1, stdout, stderr: err.message });
  });
  child.once("close", (code) => {
    finish({ exitCode: code ?? 1, stdout, stderr });
  });
  return promise;
}

function buildCleanOfficialEnv(binaryPath: string, proxyUrl?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const nodeDir = resolveNodeBinDir();
  const binDir = path.dirname(binaryPath);
  const sep = IS_WIN ? ";" : ":";
  const currentPath = env.PATH || env.Path || "";
  const prefix = nodeDir ? `${nodeDir}${sep}${binDir}` : binDir;
  const nextPath = `${prefix}${sep}${currentPath}`;
  env.PATH = nextPath;
  if (IS_WIN) env.Path = nextPath;

  // Strip third-party gateway env vars so official login / auth probes reflect real official login
  delete env.ANTHROPIC_BASE_URL;
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.OPENAI_BASE_URL;
  delete env.OPENAI_API_BASE;
  delete env.OPENAI_API_KEY;
  delete env.CODEX_HOME;

  if (proxyUrl?.trim()) {
    env.HTTP_PROXY = proxyUrl.trim();
    env.HTTPS_PROXY = proxyUrl.trim();
  }
  return env;
}

function resolveDshCredentialsPath(): string {
  const dshHome = process.env.DSH_HOME?.trim() || path.join(os.homedir(), ".dsh");
  return path.join(dshHome, ".credentials.yaml");
}

function hasDshCredentialsFile(credPath = resolveDshCredentialsPath()): boolean {
  if (!existsSync(credPath)) return false;
  try {
    const content = readFileSync(credPath, "utf8");
    return /(?:^|\n)\s*(?:token|secret)\s*:\s*\S+/i.test(content);
  } catch {
    return false;
  }
}

function readDshCredentialHash(filePath: string): string | null {
  if (!existsSync(filePath)) return null;
  try {
    const content = readFileSync(filePath, "utf8");
    const credLines = content
      .split(/\r?\n/)
      .filter((line) => /^\s*(?:kind|token|secret|issuer)\s*:/i.test(line))
      .join("\n");
    return createHash("sha256").update(credLines).digest("hex");
  } catch {
    return null;
  }
}

async function probeOfficialAuth(
  item: EngineCatalogItem,
  binPath: string,
): Promise<{ authStatus: "logged_in" | "logged_out" | "unknown"; authSummary: string | null }> {
  const env = buildCleanOfficialEnv(binPath);

  if (item.id === "claude") {
    const res = await runProbeCommand(binPath, ["auth", "status"], env, 6_000);
    const combined = `${res.stdout}\n${res.stderr}`.trim();
    try {
      const parsed = JSON.parse(res.stdout.trim()) as { loggedIn?: boolean; authMethod?: string };
      if (parsed.loggedIn === true) {
        return {
          authStatus: "logged_in",
          authSummary: serverText("em.authLoggedInMethod", { method: parsed.authMethod || "Anthropic" }),
        };
      }
      if (parsed.loggedIn === false) {
        return {
          authStatus: "logged_out",
          authSummary: serverText("em.authNotLoggedIn"),
        };
      }
    } catch {
      if (/"loggedIn"\s*:\s*true/i.test(combined)) {
        return { authStatus: "logged_in", authSummary: serverText("em.authLoggedInAnthropic") };
      }
      if (/"loggedIn"\s*:\s*false/i.test(combined)) {
        return {
          authStatus: "logged_out",
          authSummary: serverText("em.authNotLoggedIn"),
        };
      }
    }
    return { authStatus: "unknown", authSummary: null };
  }

  if (item.id === "codex") {
    const res = await runProbeCommand(binPath, ["login", "status"], env, 6_000);
    const combined = `${res.stdout}\n${res.stderr}`.trim();
    if (res.exitCode === 0 && /logged in/i.test(combined)) {
      return {
        authStatus: "logged_in",
        authSummary: combined.split(/\r?\n/)[0]?.trim() || serverText("em.authLoggedInCodex"),
      };
    }
    if (combined.length > 0) {
      return {
        authStatus: "logged_out",
        authSummary: serverText("em.authNotLoggedInCodex"),
      };
    }
    return { authStatus: "unknown", authSummary: null };
  }

  if (item.id === "antigravity") {
    const res = await runProbeCommand(binPath, ["login", "--status"], env, 6_000);
    const combined = `${res.stdout}\n${res.stderr}`.trim();
    const firstLine = combined.split(/\r?\n/)[0]?.trim() || "";
    if (res.exitCode === 0 && firstLine) {
      return {
        authStatus: "logged_in",
        authSummary: firstLine,
      };
    }
    if (res.exitCode !== 0) {
      return {
        authStatus: "logged_out",
        authSummary: serverText("em.authNotLoggedInGoogle"),
      };
    }
    return { authStatus: "unknown", authSummary: null };
  }

  if (item.id === "dsh") {
    const credPath = resolveDshCredentialsPath();
    if (hasDshCredentialsFile(credPath)) {
      return {
        authStatus: "logged_in",
        authSummary: serverText("em.authDshCreds"),
      };
    }
    if (process.env.DEEPSEEK_API_KEY?.trim()) {
      return {
        authStatus: "logged_in",
        authSummary: serverText("em.authDshEnv"),
      };
    }
    return {
      authStatus: "logged_out",
      authSummary:
        serverText("em.authNotLoggedInDeepSeek"),
    };
  }

  return { authStatus: "unknown", authSummary: null };
}

function getOfficialLoginCommand(engineId: EngineId): {
  args: string[];
  description: string;
} {
  switch (engineId) {
    case "claude":
      return {
        args: ["auth", "login", "--claudeai"],
        description: serverText("em.loginDescClaude"),
      };
    case "codex":
      return {
        args: ["login"],
        description: serverText("em.loginDescCodex"),
      };
    case "opencode":
      return {
        args: ["auth", "login"],
        description: serverText("em.loginDescOpenCode"),
      };
    case "antigravity":
      return {
        args: ["login", "--no-browser"],
        description: serverText("em.loginDescAntigravity"),
      };
    case "qwen-code":
      return {
        args: [],
        description: serverText("em.loginDescQwen"),
      };
    case "gemini":
      return {
        args: [],
        description: serverText("em.loginDescGemini"),
      };
    case "dsh":
      return {
        args: ["--profile", "web", "--no-open", "--port", "0"],
        description: serverText("em.loginDescDsh"),
      };
  }
}

const ANSI_ESCAPE_RE = new RegExp(
  `${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]|${String.fromCharCode(27)}\\][^${String.fromCharCode(7)}]*(?:${String.fromCharCode(7)}|${String.fromCharCode(27)}\\\\)`,
  "g",
);

function stripAnsi(input: string): string {
  return input.replace(ANSI_ESCAPE_RE, "");
}

export function extractAuthUrls(text: string, options?: { allowLoopback?: boolean }): string[] {
  const matches = text.match(/https?:\/\/[^\s"'<>)\]]+/gi);
  if (!matches) return [];
  const allowLoopback = options?.allowLoopback === true;
  const out: string[] = [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;]+$/, "");
    try {
      const parsed = new URL(cleaned);
      const host = parsed.hostname.toLowerCase();
      if (!allowLoopback && (host === "localhost" || host === "127.0.0.1" || host === "::1")) {
        continue;
      }
      if (!out.includes(cleaned)) out.push(cleaned);
    } catch {
      // Ignore malformed URL fragment
    }
  }
  return out;
}

function killProcessTree(pid: number | undefined, sync = false): void {
  if (!pid) return;
  if (IS_WIN) {
    try {
      if (sync) {
        execFileSync("taskkill", ["/pid", String(pid), "/t", "/f"], {
          windowsHide: true,
          stdio: "ignore",
          timeout: 3_000,
        });
      } else {
        const killer = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
          windowsHide: true,
          stdio: "ignore",
        });
        killer.unref();
      }
    } catch {
      // Process may have already exited
    }
  } else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Ignore cleanup error
    }
  }
}

function resolveNodeBinDir(): string | null {
  const execBase = path.basename(process.execPath).toLowerCase();
  if (execBase === "node.exe" || execBase === "node") {
    return path.dirname(process.execPath);
  }
  const sep = IS_WIN ? ";" : ":";
  const pathEnv = process.env.PATH || process.env.Path || "";
  for (const dir of pathEnv.split(sep)) {
    const clean = dir.trim();
    if (!clean) continue;
    const candidate = path.join(clean, IS_WIN ? "node.exe" : "node");
    if (existsSync(candidate)) return clean;
  }
  if (IS_WIN) {
    const knownDirs = ["D:\\forfun\\tools\\node-v22.20.0-win-x64", "C:\\Program Files\\nodejs"];
    for (const dir of knownDirs) {
      if (existsSync(path.join(dir, "node.exe"))) return dir;
    }
  }
  return null;
}

function resolveNpmExecutable(): string {
  const nodeDir = resolveNodeBinDir();
  if (nodeDir) {
    const sibling = path.join(nodeDir, IS_WIN ? "npm.cmd" : "npm");
    if (existsSync(sibling)) return sibling;
  }
  return IS_WIN ? "npm.cmd" : "npm";
}

/**
 * Resolves a CLI binary (including Windows npm `.cmd` shims) into a direct,
 * shell-free `[command, ...prefixArgs]` pair for ConPTY/node-pty so wrapped
 * TUI sessions NEVER expose a `cmd.exe` or `powershell.exe` prompt.
 */
export function resolveDirectExecutable(
  binaryPath: string,
  nodeDirOverride?: string | null,
): { command: string; prefixArgs: string[] } {
  if (!/\.(cmd|bat)$/iu.test(binaryPath)) {
    return { command: binaryPath, prefixArgs: [] };
  }

  try {
    const content = readFileSync(binaryPath, "utf8");
    if (content.includes("ELECTRON_RUN_AS_NODE")) {
      return { command: binaryPath, prefixArgs: [] };
    }
    const binDir = path.dirname(binaryPath);
    const refs: string[] = [];
    const pattern = /"%~?dp0%?\\?([^"]+)"/giu;
    let match: RegExpExecArray | null = pattern.exec(content);
    while (match !== null) {
      const rel = match[1]?.trim();
      if (rel) refs.push(rel);
      match = pattern.exec(content);
    }

    // Prefer native `.exe` target (e.g. `@anthropic-ai/claude-code/bin/claude.exe`)
    for (const rel of refs) {
      if (!/\.exe$/iu.test(rel)) continue;
      if (/^node\.exe$/iu.test(path.basename(rel))) continue;
      const candidate = path.resolve(binDir, rel);
      if (existsSync(candidate)) {
        return { command: candidate, prefixArgs: [] };
      }
    }

    // Otherwise unwrap JS entry (e.g. `@openai/codex/bin/codex.js`) with direct `node.exe`
    for (const rel of refs) {
      if (!/\.(?:[cm]?js)$/iu.test(rel)) continue;
      const candidate = path.resolve(binDir, rel);
      if (!existsSync(candidate)) continue;
      const nodeDir = nodeDirOverride !== undefined ? nodeDirOverride : resolveNodeBinDir();
      if (nodeDir) {
        const nodeExe = path.join(nodeDir, IS_WIN ? "node.exe" : "node");
        if (existsSync(nodeExe)) {
          return { command: nodeExe, prefixArgs: [candidate] };
        }
      }
    }
  } catch {
    // Fall through to original path
  }

  return { command: binaryPath, prefixArgs: [] };
}

function buildWrappedTuiEnv(
  binaryPath: string,
  options?: {
    proxyUrl?: string;
    noProxy?: string;
    extraEnv?: Record<string, string>;
  },
): Record<string, string> {
  const sep = IS_WIN ? ";" : ":";
  const binDir = path.dirname(binaryPath);
  const nodeDir = resolveNodeBinDir();
  const currentPath = process.env.PATH || process.env.Path || "";
  const mergedPath = [nodeDir, binDir, currentPath]
    .filter((entry): entry is string => Boolean(entry && entry.trim()))
    .join(sep);

  const env: Record<string, string> = {
    PATH: mergedPath,
    ...options?.extraEnv,
  };

  const proxy = options?.proxyUrl?.trim();
  if (proxy) {
    env.HTTP_PROXY = proxy;
    env.HTTPS_PROXY = proxy;
    if (options?.noProxy?.trim()) {
      env.NO_PROXY = options.noProxy.trim();
    }
  }

  return env;
}

export class EngineManager {
  private readonly installing = new Set<EngineId>();
  private readonly listeners = new Set<LogListener>();
  private readonly loginListeners = new Set<LoginListener>();
  private readonly activeLogins = new Map<string, ActiveLoginSession>();
  private readonly pendingTuiLaunches: PendingTuiLaunch[] = [];
  private readonly managedTuis = new Map<string, ManagedTuiSession>();
  private tuiReapTimer: ReturnType<typeof setInterval> | null = null;
  private readonly cache = new Map<EngineId, CachedDetection>();
  private readonly latestVersionCache = new Map<
    EngineId,
    { version: string | null; checkedAt: number }
  >();
  private readonly progressMap = new Map<EngineId, EngineInstallProgress>();
  private readonly preinstallAttempted = new Set<EngineId>();
  private preinstallInFlight = false;
  private lastAutoUpdateRunAt = 0;
  private autoUpdateInFlight = false;

  getProgress(engineId: EngineId): EngineInstallProgress | null {
    const entry = this.progressMap.get(engineId);
    if (!entry) return null;
    if (
      (entry.stage === "completed" || entry.stage === "failed") &&
      Date.now() - entry.updatedAt > PROGRESS_RETENTION_MS
    ) {
      this.progressMap.delete(engineId);
      return null;
    }
    return entry;
  }

  subscribeLogs(listener: LogListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  subscribeLoginEvents(listener: LoginListener): () => void {
    this.loginListeners.add(listener);
    return () => {
      this.loginListeners.delete(listener);
    };
  }

  dispose(): void {
    if (this.tuiReapTimer) {
      clearInterval(this.tuiReapTimer);
      this.tuiReapTimer = null;
    }
    this.pendingTuiLaunches.length = 0;
    for (const tui of this.managedTuis.values()) {
      void tui.paseo.terminals
        .ref(tui.terminalId)
        .kill()
        .catch(() => undefined);
    }
    this.managedTuis.clear();
    for (const session of this.activeLogins.values()) {
      session.canceled = true;
      clearTimeout(session.timeoutTimer);
      if (session.pollTimer) clearInterval(session.pollTimer);
      killProcessTree(session.child.pid, true);
    }
    this.activeLogins.clear();
  }

  private ensureTuiReaper(): void {
    if (this.tuiReapTimer) return;
    this.tuiReapTimer = setInterval(() => {
      void this.reapIdleTuis();
    }, TUI_REAP_INTERVAL_MS);
    this.tuiReapTimer.unref?.();
  }

  private async reapIdleTuis(): Promise<void> {
    if (this.managedTuis.size === 0) return;
    const now = Date.now();
    const byWorkspace = new Map<string, ManagedTuiSession[]>();
    for (const session of this.managedTuis.values()) {
      const list = byWorkspace.get(session.workspaceId) ?? [];
      list.push(session);
      byWorkspace.set(session.workspaceId, list);
    }

    for (const [workspaceId, sessions] of byWorkspace.entries()) {
      let liveIds: Set<string> | null = null;
      try {
        const listed = await sessions[0]!.paseo.terminals.list({ workspaceId });
        liveIds = new Set(listed.entries.map((entry) => entry.id));
      } catch {
        // Ignore transient daemon error during background sweep
      }

      for (const session of sessions) {
        if (liveIds && !liveIds.has(session.terminalId)) {
          this.managedTuis.delete(session.terminalId);
          continue;
        }
        if (now - session.lastUsedAt > TUI_IDLE_TIMEOUT_MS) {
          this.managedTuis.delete(session.terminalId);
          await session.paseo.terminals
            .ref(session.terminalId)
            .kill()
            .catch(() => undefined);
        }
      }
    }
  }

  /**
   * Called from `terminal.create.before` hook to inject isolated PATH, proxy,
   * and optional local-gateway token env ONLY into wrapped TUI terminals we spawn.
   */
  consumePendingTerminalEnv(
    request: PluginTerminalCreateRequest,
  ): PluginTerminalCreateRequest | undefined {
    const now = Date.now();
    for (let i = this.pendingTuiLaunches.length - 1; i >= 0; i -= 1) {
      if (this.pendingTuiLaunches[i]!.expiresAt < now) {
        this.pendingTuiLaunches.splice(i, 1);
      }
    }
    const idx = this.pendingTuiLaunches.findIndex(
      (pending) =>
        pending.workspaceId === request.workspaceId &&
        pending.name === request.name &&
        pending.command === request.command,
    );
    if (idx < 0) return undefined;
    const [matched] = this.pendingTuiLaunches.splice(idx, 1);
    return {
      ...request,
      env: {
        ...request.env,
        ...matched!.env,
      },
    };
  }

  /**
   * Opens (or reuses) a branded, shell-free in-app TUI session inside Paseo's
   * embedded PTY for an installed official CLI. Never opens an external console
   * and never exposes raw `cmd.exe` / `powershell.exe`.
   */
  async openWrappedTui(
    paseo: PaseoApi,
    input: {
      workspaceId: string;
      cwd?: string;
      engineId: EngineId;
      agentId?: string | null;
      initialCommand?: string | null;
      title?: string | null;
    },
    options?: {
      proxyUrl?: string;
      noProxy?: string;
      extraEnv?: Record<string, string>;
    },
  ): Promise<{
    ok: boolean;
    terminalId: string | null;
    reused: boolean;
    title: string;
    message: string;
  }> {
    const item = ENGINE_CATALOG.find((e) => e.id === input.engineId);
    if (!item) {
      return {
        ok: false,
        terminalId: null,
        reused: false,
        title: serverText("em.tuiTitle"),
        message: serverText("em.unknownEngine", { id: input.engineId }),
      };
    }

    const detected = await this.detectEngine(item, false);
    if (!detected.installed || !detected.binaryPath) {
      return {
        ok: false,
        terminalId: null,
        reused: false,
        title: serverText("em.tuiTitleNamed", { name: item.name }),
        message: serverText("em.notInstalled", { name: item.name }),
      };
    }

    const cleanCmd = input.initialCommand?.trim() || null;
    const displayTitle =
      input.title?.trim() ||
      (cleanCmd
        ? serverText("em.tuiTitleCommand", { name: item.name, command: cleanCmd })
        : serverText("em.tuiTitleNamed", { name: item.name }));

    // Check if this (workspaceId, engineId) already has a live wrapped TUI to avoid duplicate memory usage
    try {
      const listed = await paseo.terminals.list({ workspaceId: input.workspaceId });
      const liveIds = new Set(listed.entries.map((entry) => entry.id));
      for (const [tid, session] of this.managedTuis.entries()) {
        if (session.workspaceId === input.workspaceId && !liveIds.has(tid)) {
          this.managedTuis.delete(tid);
        }
      }
      const existing = [...this.managedTuis.values()].find(
        (s) => s.workspaceId === input.workspaceId && s.engineId === input.engineId,
      );
      if (existing && liveIds.has(existing.terminalId)) {
        existing.lastUsedAt = Date.now();
        if (cleanCmd) {
          try {
            paseo.terminals.ref(existing.terminalId).sendKeys(["Escape", cleanCmd, "Enter"]);
          } catch {
            // Ignore transient input error
          }
        }
        return {
          ok: true,
          terminalId: existing.terminalId,
          reused: true,
          title: existing.name,
          message: cleanCmd
            ? serverText("em.tuiReused", { name: existing.name, command: cleanCmd })
            : serverText("em.tuiSwitched", { name: existing.name }),
        };
      }
    } catch {
      // Proceed to create fresh terminal
    }

    const direct = resolveDirectExecutable(detected.binaryPath);
    const launchArgs =
      input.engineId === "dsh"
        ? [...direct.prefixArgs, "--profile", "web", "--port", "0"]
        : [...direct.prefixArgs];
    const pendingId = `tui_${randomUUID().slice(0, 10)}`;
    const env = buildWrappedTuiEnv(detected.binaryPath, options);
    this.pendingTuiLaunches.push({
      id: pendingId,
      workspaceId: input.workspaceId,
      name: displayTitle,
      command: direct.command,
      env,
      expiresAt: Date.now() + 15_000,
    });

    try {
      const handle = await paseo.terminals.create({
        workspaceId: input.workspaceId,
        ...(input.cwd ? { cwd: input.cwd } : {}),
        name: displayTitle,
        command: direct.command,
        args: launchArgs,
      });

      const session: ManagedTuiSession = {
        terminalId: handle.id,
        workspaceId: input.workspaceId,
        engineId: input.engineId,
        agentId: input.agentId ?? null,
        name: displayTitle,
        createdAt: Date.now(),
        lastUsedAt: Date.now(),
        paseo,
      };
      this.managedTuis.set(handle.id, session);
      this.ensureTuiReaper();

      if (cleanCmd) {
        const targetId = handle.id;
        setTimeout(() => {
          const active = this.managedTuis.get(targetId);
          if (!active) return;
          active.lastUsedAt = Date.now();
          try {
            paseo.terminals.ref(targetId).sendKeys([cleanCmd, "Enter"]);
          } catch {
            // User may have closed the panel early
          }
        }, 1_800).unref?.();
      }

      return {
        ok: true,
        terminalId: handle.id,
        reused: false,
        title: displayTitle,
        message: cleanCmd
          ? serverText("em.tuiOpenedCommand", { title: displayTitle, command: cleanCmd })
          : serverText("em.tuiOpened", { title: displayTitle }),
      };
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        terminalId: null,
        reused: false,
        title: displayTitle,
        message: serverText("em.tuiFailed", { message: rawMsg }),
      };
    } finally {
      const idx = this.pendingTuiLaunches.findIndex((p) => p.id === pendingId);
      if (idx >= 0) this.pendingTuiLaunches.splice(idx, 1);
    }
  }

  async closeWrappedTui(paseo: PaseoApi, terminalId: string): Promise<boolean> {
    this.managedTuis.delete(terminalId);
    try {
      await paseo.terminals.ref(terminalId).kill();
      return true;
    } catch {
      return false;
    }
  }

  private emitLogin(event: Omit<EngineLoginEvent, "timestamp">): void {
    const full: EngineLoginEvent = { ...event, timestamp: Date.now() };
    for (const listener of this.loginListeners) {
      try {
        listener(full);
      } catch {
        // Ignore subscriber error
      }
    }
  }

  private emit(
    engineId: EngineId,
    phase: EngineInstallLogEvent["phase"],
    line: string,
    progress?: EngineInstallProgress,
  ): void {
    if (progress) {
      this.progressMap.set(engineId, progress);
    }
    const event: EngineInstallLogEvent = {
      engineId,
      phase,
      line,
      ...(progress ? { progress } : {}),
      timestamp: Date.now(),
    };
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Ignore subscriber error
      }
    }
  }

  private async detectEngine(
    item: EngineCatalogItem,
    forceRefresh: boolean,
  ): Promise<CachedDetection> {
    const existing = this.cache.get(item.id);
    if (!forceRefresh && existing && Date.now() - existing.checkedAt < VERSION_CACHE_TTL_MS) {
      return existing;
    }

    let installSource: "managed" | "system" | "none" = "none";
    let binaryPath = resolveManagedBinPath(item);
    if (binaryPath) {
      installSource = "managed";
    } else {
      binaryPath = (await resolveOnSystemPath(item.binName)) ?? resolveKnownSystemBinPath(item);
      if (binaryPath) {
        installSource = "system";
      }
    }

    const version = binaryPath ? await probeVersion(binaryPath) : null;
    const auth = binaryPath
      ? await probeOfficialAuth(item, binaryPath)
      : { authStatus: "unknown" as const, authSummary: null };
    const result: CachedDetection = {
      checkedAt: Date.now(),
      installed: binaryPath !== null,
      installSource,
      binaryPath,
      version,
      authStatus: auth.authStatus,
      authSummary: auth.authSummary,
    };
    this.cache.set(item.id, result);
    return result;
  }

  async listStatuses(
    paseo: PaseoApi,
    options?: { refreshVersions?: boolean },
  ): Promise<EngineStatusView[]> {
    const force = options?.refreshVersions === true;

    let providerStatuses = new Map<string, { status: string; enabled: boolean }>();
    try {
      const [availRes, cfgRes] = await Promise.all([
        paseo.providers.listAvailable(),
        paseo.config.get(),
      ]);
      const providersCfg = cfgRes.config.providers ?? {};
      for (const entry of availRes.providers) {
        const override = providersCfg[entry.provider];
        const enabled = typeof override?.enabled === "boolean" ? override.enabled : true;
        providerStatuses.set(entry.provider, {
          status: entry.available ? "available" : "unavailable",
          enabled,
        });
      }
      for (const [providerId, override] of Object.entries(providersCfg)) {
        if (!providerStatuses.has(providerId)) {
          providerStatuses.set(providerId, {
            status: "configured",
            enabled: override?.enabled !== false,
          });
        }
      }
    } catch {
      providerStatuses = new Map();
    }

    const detections = await Promise.all(
      ENGINE_CATALOG.map((item) => this.detectEngine(item, force)),
    );

    return ENGINE_CATALOG.map((item, idx) => {
      const detected = detections[idx]!;
      const pInfo = providerStatuses.get(item.id);
      const authStatus =
        detected.authStatus !== "unknown"
          ? detected.authStatus
          : item.id === "antigravity" && pInfo?.status === "available"
            ? "logged_in"
            : "unknown";
      const authSummary =
        detected.authSummary ??
        (item.id === "antigravity" && pInfo?.status === "available"
          ? serverText("em.antigravityDetected")
          : null);
      const latestEntry = this.latestVersionCache.get(item.id);
      const latestVersion = latestEntry?.version ?? null;
      const updateAvailable = Boolean(
        detected.installed &&
        item.installMethod === "npm" &&
        latestVersion &&
        detected.version &&
        compareSemver(latestVersion, detected.version) > 0,
      );
      return {
        id: item.id,
        name: item.name,
        tagline: item.tagline,
        category: item.category,
        installMethod: item.installMethod,
        npmPackage: item.npmPackage ?? null,
        authHint: item.authHint,
        docsUrl: item.docsUrl,
        defaultPreinstall: Boolean(item.defaultPreinstall),
        supportsGatewayEnv: item.supportsGatewayEnv,
        wireProtocol: item.wireProtocol,
        installed: detected.installed,
        installSource: detected.installSource,
        binaryPath: detected.binaryPath,
        version: detected.version,
        latestVersion,
        updateAvailable,
        lastCheckedAt: latestEntry?.checkedAt ?? null,
        paseoEnabled: pInfo?.enabled ?? false,
        paseoStatus: pInfo?.status ?? null,
        authStatus,
        authSummary,
        installing: this.installing.has(item.id),
        progress: this.getProgress(item.id),
      };
    });
  }

  private async isEngineBusy(paseo: PaseoApi, engineId: EngineId): Promise<boolean> {
    if (this.installing.has(engineId)) return true;
    for (const tui of this.managedTuis.values()) {
      if (tui.engineId === engineId) return true;
    }
    try {
      const list = await paseo.agents.list();
      return list.entries.some((entry) => {
        const agent = entry.agent;
        if (agent.archivedAt || agent.provider !== engineId) return false;
        return agent.status === "running" || agent.status === "initializing";
      });
    } catch {
      return false;
    }
  }

  async checkForUpdates(
    paseo: PaseoApi,
    options: {
      registry: string;
      engineIds?: readonly EngineId[];
      force?: boolean;
      fetchFn?: typeof fetch;
    },
  ): Promise<{
    ok: boolean;
    checkedCount: number;
    updatesAvailable: number;
    message: string;
  }> {
    const statuses = await this.listStatuses(paseo, { refreshVersions: options.force === true });
    const filterSet = options.engineIds ? new Set(options.engineIds) : null;
    const targets = statuses.filter(
      (s) =>
        s.installMethod === "npm" &&
        Boolean(s.npmPackage) &&
        s.installed &&
        (!filterSet || filterSet.has(s.id)),
    );

    const now = Date.now();
    let checkedCount = 0;
    let updatesAvailable = 0;

    await Promise.all(
      targets.map(async (status) => {
        const cached = this.latestVersionCache.get(status.id);
        let latest = cached?.version ?? null;
        if (options.force || !cached || now - cached.checkedAt >= LATEST_VERSION_CACHE_TTL_MS) {
          latest = await fetchLatestNpmVersion(status.npmPackage!, options.registry, {
            fetchFn: options.fetchFn,
          });
          this.latestVersionCache.set(status.id, { version: latest, checkedAt: Date.now() });
        }
        checkedCount += 1;
        if (latest && status.version && compareSemver(latest, status.version) > 0) {
          updatesAvailable += 1;
        }
      }),
    );

    let message = serverText("em.upToDate");
    if (checkedCount === 0) {
      message = serverText("em.noneToCheck");
    } else if (updatesAvailable > 0) {
      message = serverText("em.updatesAvailable", { count: updatesAvailable });
    }

    return { ok: true, checkedCount, updatesAvailable, message };
  }

  async updateEngines(
    paseo: PaseoApi,
    options: {
      registry: string;
      proxyUrl?: string;
      engineIds?: readonly EngineId[];
      onlyManaged?: boolean;
      skipBusy?: boolean;
      fetchFn?: typeof fetch;
    },
  ): Promise<{
    ok: boolean;
    updated: EngineId[];
    skipped: EngineId[];
    failed: EngineId[];
    message: string;
  }> {
    await this.checkForUpdates(paseo, {
      registry: options.registry,
      engineIds: options.engineIds,
      force: true,
      fetchFn: options.fetchFn,
    });
    const statuses = await this.listStatuses(paseo, { refreshVersions: false });
    const filterSet = options.engineIds ? new Set(options.engineIds) : null;

    const candidates = statuses.filter((s) => {
      if (filterSet && !filterSet.has(s.id)) return false;
      if (s.installMethod !== "npm" || !s.installed) return false;
      if (options.onlyManaged && s.installSource !== "managed") return false;
      return s.updateAvailable;
    });

    const updated: EngineId[] = [];
    const skipped: EngineId[] = [];
    const failed: EngineId[] = [];

    for (const candidate of candidates) {
      if (options.skipBusy && (await this.isEngineBusy(paseo, candidate.id))) {
        skipped.push(candidate.id);
        this.emit(
          candidate.id,
          "stdout",
          serverText("em.skipAutoUpdate", { name: candidate.name }),
        );
        continue;
      }
      const res = await this.installEngine(paseo, candidate.id, {
        registry: options.registry,
        proxyUrl: options.proxyUrl,
        operation: "update",
      });
      if (res.ok) {
        updated.push(candidate.id);
      } else {
        failed.push(candidate.id);
      }
    }

    const parts: string[] = [];
    if (updated.length > 0) parts.push(serverText("em.updatedCount", { count: updated.length }));
    if (skipped.length > 0) parts.push(serverText("em.skippedCount", { count: skipped.length }));
    if (failed.length > 0) parts.push(serverText("em.failedCount", { count: failed.length }));
    const message =
      parts.length > 0 ? parts.join(serverText("em.listSeparator")) : serverText("em.allTargetsUpToDate");

    return {
      ok: failed.length === 0,
      updated,
      skipped,
      failed,
      message,
    };
  }

  async runAutoUpdateCycle(
    paseo: PaseoApi,
    options: {
      registry: string;
      proxyUrl?: string;
      minIntervalMs?: number;
      fetchFn?: typeof fetch;
    },
  ): Promise<{
    ran: boolean;
    updated: EngineId[];
    skipped: EngineId[];
    failed: EngineId[];
  }> {
    const minIntervalMs = options.minIntervalMs ?? DEFAULT_AUTO_UPDATE_INTERVAL_MS;
    const now = Date.now();
    if (this.autoUpdateInFlight || now - this.lastAutoUpdateRunAt < minIntervalMs) {
      return { ran: false, updated: [], skipped: [], failed: [] };
    }
    this.autoUpdateInFlight = true;
    try {
      const res = await this.updateEngines(paseo, {
        registry: options.registry,
        proxyUrl: options.proxyUrl,
        onlyManaged: true,
        skipBusy: true,
        fetchFn: options.fetchFn,
      });
      this.lastAutoUpdateRunAt = Date.now();
      return {
        ran: true,
        updated: res.updated,
        skipped: res.skipped,
        failed: res.failed,
      };
    } finally {
      this.autoUpdateInFlight = false;
    }
  }

  /**
   * Ensures engines marked `defaultPreinstall` (currently DeepSeek Harness / DSH)
   * are installed and bound to LMP automatically on startup.
   */
  async ensurePreinstalledEngines(
    paseo: PaseoApi,
    options: {
      registry: string;
      proxyUrl?: string;
      onEngineReady?: (engineId: EngineId) => void;
    },
  ): Promise<{
    installed: EngineId[];
    bound: EngineId[];
    skipped: EngineId[];
    failed: EngineId[];
  }> {
    const installed: EngineId[] = [];
    const bound: EngineId[] = [];
    const skipped: EngineId[] = [];
    const failed: EngineId[] = [];
    if (this.preinstallInFlight) {
      return { installed, bound, skipped, failed };
    }
    this.preinstallInFlight = true;
    try {
      const defaults = ENGINE_CATALOG.filter((item) => item.defaultPreinstall);
      if (defaults.length === 0) return { installed, bound, skipped, failed };
      const statuses = await this.listStatuses(paseo, { refreshVersions: false });
      for (const item of defaults) {
        const status = statuses.find((s) => s.id === item.id);
        if (status?.installed) {
          if (!status.paseoEnabled) {
            const bindRes = await this.bindToPaseo(paseo, item.id, true);
            if (bindRes.ok) {
              bound.push(item.id);
              options.onEngineReady?.(item.id);
            }
          } else {
            skipped.push(item.id);
          }
          continue;
        }
        if (this.preinstallAttempted.has(item.id) || this.installing.has(item.id)) {
          skipped.push(item.id);
          continue;
        }
        this.preinstallAttempted.add(item.id);
        const res = await this.installEngine(paseo, item.id, {
          registry: options.registry,
          proxyUrl: options.proxyUrl,
          operation: "preinstall",
        });
        if (res.ok) {
          installed.push(item.id);
          options.onEngineReady?.(item.id);
        } else {
          failed.push(item.id);
        }
      }
      return { installed, bound, skipped, failed };
    } finally {
      this.preinstallInFlight = false;
    }
  }

  async bindToPaseo(
    paseo: PaseoApi,
    engineId: EngineId,
    enabled: boolean,
  ): Promise<{ ok: boolean; message: string }> {
    const item = ENGINE_CATALOG.find((e) => e.id === engineId);
    if (!item) return { ok: false, message: serverText("em.unknownEngine", { id: engineId }) };

    const detected = await this.detectEngine(item, true);
    if (enabled && !detected.binaryPath) {
      return { ok: false, message: serverText("em.notInstalledClick", { name: item.name }) };
    }

    const providerPatch: Record<string, unknown> = {
      enabled,
    };
    if (detected.binaryPath) {
      providerPatch.command = [detected.binaryPath, ...item.paseoLaunchArgs];
    }
    if (item.extendsAcp) {
      providerPatch.extends = "acp";
      providerPatch.label = item.name;
      providerPatch.description = item.tagline;
    }

    await paseo.config.patch({
      providers: {
        [engineId]: providerPatch,
      },
    });
    try {
      await paseo.providers.refresh({ providers: [engineId] });
    } catch {
      // Refresh can take a moment or fail if user hasn't signed in yet; config patch succeeded.
    }

    return {
      ok: true,
      message: enabled
        ? serverText("em.boundEnabled", {
            name: item.name,
            path: detected.binaryPath ?? serverText("em.defaultPath"),
          })
        : serverText("em.disabledInLmp", { name: item.name }),
    };
  }

  /**
   * Starts a clean headless in-app OAuth login session for an official CLI.
   * Captures the exact OAuth authorization URL from stdout/stderr, streams it to
   * Paseo's built-in modal (so the user can open it directly in Paseo's built-in
   * browser or system browser), and supports piping pasted auth codes to stdin.
   * Zero external terminal windows required!
   */
  async startInAppLogin(
    paseo: PaseoApi,
    engineId: EngineId,
    options?: { proxyUrl?: string },
  ): Promise<{ ok: boolean; sessionId: string | null; message: string }> {
    const item = ENGINE_CATALOG.find((e) => e.id === engineId);
    if (!item)
      return { ok: false, sessionId: null, message: serverText("em.unknownEngine", { id: engineId }) };

    const detected = await this.detectEngine(item, true);
    if (!detected.installed || !detected.binaryPath) {
      return {
        ok: false,
        sessionId: null,
        message: serverText("em.notInstalledClick", { name: item.name }),
      };
    }

    // Terminate any previous unfinished login session for the same engine to free local callback ports
    for (const existing of Array.from(this.activeLogins.values())) {
      if (existing.engineId === engineId) {
        this.cancelLogin(existing.sessionId);
      }
    }

    const sessionId = `login_${randomUUID().slice(0, 10)}`;
    const loginSpec = getOfficialLoginCommand(engineId);
    const env = buildCleanOfficialEnv(detected.binaryPath, options?.proxyUrl);
    // Prevent CLI from failing on headless browser launch; our Paseo UI will open the captured URL cleanly
    env.BROWSER = "echo";
    env.FORCE_COLOR = "0";
    env.NO_COLOR = "1";

    this.emitLogin({
      sessionId,
      engineId,
      phase: "started",
      line: serverText("em.loginStarting", {
          name: item.name,
          command: `${item.binName}${loginSpec.args.length > 0 ? ` ${loginSpec.args.join(" ")}` : ""}`,
        }),
    });

    const direct = resolveDirectExecutable(detected.binaryPath);
    const launchArgs = [...direct.prefixArgs, ...loginSpec.args];
    const child = spawn(direct.command, launchArgs, {
      env,
      shell: IS_WIN && /\.(cmd|bat)$/iu.test(direct.command),
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const timeoutTimer = setTimeout(() => {
      const active = this.activeLogins.get(sessionId);
      if (!active) return;
      active.canceled = true;
      if (active.pollTimer) clearInterval(active.pollTimer);
      this.activeLogins.delete(sessionId);
      killProcessTree(active.child.pid);
      this.emitLogin({
        sessionId,
        engineId,
        phase: "failed",
        line: serverText("em.loginTimeout"),
      });
    }, LOGIN_SESSION_TIMEOUT_MS);
    timeoutTimer.unref?.();

    const session: ActiveLoginSession = {
      sessionId,
      engineId,
      child,
      canceled: false,
      emittedUrls: new Set<string>(),
      timeoutTimer,
      pollTimer: null,
    };
    this.activeLogins.set(sessionId, session);

    let dshWatcherArmed = false;
    const armDshCredentialWatcher = () => {
      if (engineId !== "dsh" || dshWatcherArmed || session.canceled) return;
      dshWatcherArmed = true;
      const credPath = resolveDshCredentialsPath();
      // Wait 3s after DSH Web UI announces its URL so any startup file init settles first
      const armTimer = setTimeout(() => {
        if (session.canceled) return;
        const baselineHash = readDshCredentialHash(credPath);
        session.pollTimer = setInterval(() => {
          if (session.canceled) return;
          const currentHash = readDshCredentialHash(credPath);
          if (currentHash && currentHash !== baselineHash && hasDshCredentialsFile(credPath)) {
            session.canceled = true;
            clearTimeout(session.timeoutTimer);
            if (session.pollTimer) {
              clearInterval(session.pollTimer);
              session.pollTimer = null;
            }
            this.activeLogins.delete(sessionId);
            this.cache.delete(engineId);
            this.emitLogin({
              sessionId,
              engineId,
              phase: "completed",
              line: serverText("em.loginSuccessSync", { name: item.name }),
            });
            void paseo.providers.refresh({ providers: [engineId] }).catch(() => undefined);
            setTimeout(() => killProcessTree(session.child.pid), 2_000).unref?.();
          }
        }, 2_000);
        session.pollTimer.unref?.();
      }, 3_000);
      armTimer.unref?.();
    };

    const emitTextLine = (rawLine: string) => {
      const line = stripAnsi(rawLine).trim();
      if (!line) return;
      for (const url of extractAuthUrls(line, { allowLoopback: engineId === "dsh" })) {
        if (!session.emittedUrls.has(url)) {
          session.emittedUrls.add(url);
          this.emitLogin({
            sessionId,
            engineId,
            phase: "url",
            url,
            line: serverText("em.loginLinkObtained", { url }),
          });
          armDshCredentialWatcher();
        }
      }
      this.emitLogin({
        sessionId,
        engineId,
        phase: "output",
        line,
      });
    };

    const createLineReader = () => {
      let buf = "";
      let flushTimer: ReturnType<typeof setTimeout> | null = null;
      const flushRemainder = () => {
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        if (buf.length > 0) {
          const rest = buf;
          buf = "";
          emitTextLine(rest);
        }
      };
      const push = (raw: Buffer | string) => {
        buf += typeof raw === "string" ? raw : raw.toString("utf8");
        const parts = buf.split(/\r?\n/);
        buf = parts.pop() ?? "";
        for (const part of parts) {
          emitTextLine(part);
        }
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        if (buf.length > 0) {
          flushTimer = setTimeout(flushRemainder, 150);
        }
      };
      return { push, flushRemainder };
    };

    const stdoutReader = createLineReader();
    const stderrReader = createLineReader();
    child.stdout?.on("data", stdoutReader.push);
    child.stderr?.on("data", stderrReader.push);

    child.once("error", (err) => {
      clearTimeout(session.timeoutTimer);
      if (session.pollTimer) clearInterval(session.pollTimer);
      stdoutReader.flushRemainder();
      stderrReader.flushRemainder();
      this.activeLogins.delete(sessionId);
      if (session.canceled) return;
      this.emitLogin({
        sessionId,
        engineId,
        phase: "failed",
        line: serverText("em.loginProcessFailed", { message: err.message }),
      });
    });

    child.once("close", (code) => {
      clearTimeout(session.timeoutTimer);
      if (session.pollTimer) clearInterval(session.pollTimer);
      stdoutReader.flushRemainder();
      stderrReader.flushRemainder();
      this.activeLogins.delete(sessionId);
      if (session.canceled) return;
      this.cache.delete(engineId);
      if (code === 0) {
        this.emitLogin({
          sessionId,
          engineId,
          phase: "completed",
          line: serverText("em.loginSuccessModels", { name: item.name }),
        });
        void paseo.providers.refresh({ providers: [engineId] }).catch(() => undefined);
      } else {
        this.emitLogin({
          sessionId,
          engineId,
          phase: "failed",
          line: serverText("em.loginEnded", { code: code ?? serverText("em.unknown") }),
        });
      }
    });

    return {
      ok: true,
      sessionId,
      message: serverText("em.fetchingLoginLink", { name: item.name }),
    };
  }

  sendLoginInput(sessionId: string, text: string): { ok: boolean; message: string } {
    const session = this.activeLogins.get(sessionId);
    if (!session || !session.child.stdin || session.child.stdin.destroyed) {
      return { ok: false, message: serverText("em.loginSessionEnded") };
    }
    try {
      session.child.stdin.write(`${text.trim()}\n`);
      this.emitLogin({
        sessionId,
        engineId: session.engineId,
        phase: "output",
        line: text.trim() ? serverText("em.codeSubmitted") : serverText("em.enterSent"),
      });
      return { ok: true, message: serverText("em.submittedToProcess") };
    } catch (err) {
      return {
        ok: false,
        message: serverText("em.sendFailed", {
        message: err instanceof Error ? err.message : String(err),
      }),
      };
    }
  }

  cancelLogin(sessionId: string): boolean {
    const session = this.activeLogins.get(sessionId);
    if (!session) return false;
    session.canceled = true;
    clearTimeout(session.timeoutTimer);
    if (session.pollTimer) clearInterval(session.pollTimer);
    this.activeLogins.delete(sessionId);
    killProcessTree(session.child.pid);
    this.emitLogin({
      sessionId,
      engineId: session.engineId,
      phase: "canceled",
      line: serverText("em.loginCanceled"),
    });
    return true;
  }

  async installEngine(
    paseo: PaseoApi,
    engineId: EngineId,
    options: { registry: string; proxyUrl?: string; operation?: EngineInstallOperation },
  ): Promise<{
    ok: boolean;
    engineId: EngineId;
    binaryPath: string | null;
    version: string | null;
    message: string;
  }> {
    const item = ENGINE_CATALOG.find((e) => e.id === engineId);
    if (!item) {
      return {
        ok: false,
        engineId,
        binaryPath: null,
        version: null,
        message: serverText("em.unknownEngine", { id: engineId }),
      };
    }

    if (item.installMethod === "manual") {
      const detected = await this.detectEngine(item, true);
      if (detected.installed && detected.binaryPath) {
        const bind = await this.bindToPaseo(paseo, engineId, true);
        return {
          ok: bind.ok,
          engineId,
          binaryPath: detected.binaryPath,
          version: detected.version,
          message: serverText("em.detectedInstalled", {
        name: item.name,
        version: detected.version ?? serverText("em.ready"),
        message: bind.message,
      }),
        };
      }
      return {
        ok: false,
        engineId,
        binaryPath: null,
        version: null,
        message: serverText("em.manualInstall", { name: item.name, url: item.docsUrl }),
      };
    }

    if (this.installing.has(engineId)) {
      return {
        ok: false,
        engineId,
        binaryPath: null,
        version: null,
        message: serverText("em.installingWait", { name: item.name }),
      };
    }

    const wasInstalled =
      this.cache.get(engineId)?.installed ?? resolveManagedBinPath(item) !== null;
    const operation: EngineInstallOperation =
      options.operation ?? (wasInstalled ? "update" : "install");
    const opVerb =
      operation === "update"
    ? serverText("em.opUpdate")
    : operation === "preinstall"
      ? serverText("em.opPreinstall")
      : serverText("em.opInstall");

    this.installing.add(engineId);
    const startedAt = Date.now();
    let currentPercent = 4;
    let manifestsFetched = 0;
    let tarballsFetched = 0;
    let currentStage: EngineInstallStage = "preparing";
    let currentStageLabel = serverText("em.prepareOp", { op: opVerb });
    let latestDetail = serverText("em.mirrorSource", {
    registry: options.registry.trim() || "https://registry.npmmirror.com",
  });
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

    const pushProgress = (
      phase: EngineInstallLogEvent["phase"],
      line: string,
      next: {
        stage?: EngineInstallStage;
        stageLabel?: string;
        percent?: number;
        detail?: string;
      },
    ) => {
      if (next.stage) currentStage = next.stage;
      if (next.stageLabel) currentStageLabel = next.stageLabel;
      if (next.detail !== undefined) latestDetail = next.detail;
      const snap = buildInstallProgressSnapshot({
        operation,
        stage: currentStage,
        stageLabel: currentStageLabel,
        percent: next.percent ?? currentPercent,
        prevPercent: currentPercent,
        packagesFetched: manifestsFetched + tarballsFetched,
        startedAt,
        detail: latestDetail,
      });
      currentPercent = snap.percent;
      this.emit(engineId, phase, line, snap);
    };

    const engineDir = getManagedEngineDir(engineId);
    const pkgSpec = `${item.npmPackage!}@latest`;
    const registry = options.registry.trim() || "https://registry.npmmirror.com";
    const npmBin = resolveNpmExecutable();

    try {
      mkdirSync(engineDir, { recursive: true });
      const pkgJsonPath = path.join(engineDir, "package.json");
      if (!existsSync(pkgJsonPath)) {
        writeFileSync(
          pkgJsonPath,
          `${JSON.stringify({ name: `cn-hub-engine-${engineId}`, private: true }, null, 2)}\n`,
          "utf8",
        );
      }

      pushProgress(
    "started",
    serverText("em.startOp", {
      op: opVerb,
      name: item.name,
      package: pkgSpec,
      registry,
    }),
    {
        stage: "preparing",
        stageLabel: serverText("em.prepareOp", { op: opVerb }),
        percent: 6,
        detail: `${pkgSpec} · ${registry}`,
      });

      const env: NodeJS.ProcessEnv = { ...process.env };
      if (options.proxyUrl?.trim()) {
        env.HTTP_PROXY = options.proxyUrl.trim();
        env.HTTPS_PROXY = options.proxyUrl.trim();
      }

      const child = spawnProcess(
        npmBin,
        [
          "install",
          "--prefix",
          engineDir,
          "--no-audit",
          "--no-fund",
          "--loglevel=http",
          "--registry",
          registry,
          pkgSpec,
        ],
        {
          cwd: engineDir,
          env,
        },
      );

      heartbeatTimer = setInterval(() => {
        if (
          currentStage === "extracting" ||
          currentStage === "verifying" ||
          currentStage === "binding"
        ) {
          pushProgress("progress", "", {});
          return;
        }
        const est = estimateDownloadPercent({
          manifestsFetched,
          tarballsFetched,
          elapsedMs: Date.now() - startedAt,
        });
        pushProgress("progress", "", {
          stage: est.stage,
          stageLabel: est.stageLabel,
          percent: est.percent,
        });
      }, PROGRESS_HEARTBEAT_MS);
      heartbeatTimer.unref?.();

      let stderrTail = "";
      let lastMilestoneLogged = 0;
      const forwardChunk = (phase: "stdout" | "stderr", chunk: Buffer | string) => {
        const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
        for (const rawLine of text.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line) continue;
          const parsed = parseNpmProgressLine(line);
          if (parsed.kind === "manifest" || parsed.kind === "tarball") {
            if (parsed.kind === "tarball") tarballsFetched += 1;
            else manifestsFetched += 1;
            const total = manifestsFetched + tarballsFetched;
            const est = estimateDownloadPercent({
              manifestsFetched,
              tarballsFetched,
              elapsedMs: Date.now() - startedAt,
            });
            const detail = parsed.resourceName
      ? serverText("em.fetchingResource", { resource: parsed.resourceName })
      : latestDetail;
            const shouldLogMilestone = total === 1 || total - lastMilestoneLogged >= 15;
            if (shouldLogMilestone) {
              lastMilestoneLogged = total;
              pushProgress(
                "stdout",
                serverText("em.stageWithCurrent", {
      stage: est.stageLabel,
      current: parsed.resourceName || pkgSpec,
    }),
                {
                  stage: est.stage,
                  stageLabel: est.stageLabel,
                  percent: est.percent,
                  detail,
                },
              );
            } else {
              pushProgress("progress", "", {
                stage: est.stage,
                stageLabel: est.stageLabel,
                percent: est.percent,
                detail,
              });
            }
            continue;
          }

          if (parsed.kind === "reify" || parsed.kind === "summary") {
            const label =
              parsed.packageCount !== undefined
                ? serverText("em.installedPackages", { count: parsed.packageCount })
                : serverText("em.extracting");
            pushProgress("stdout", line, {
              stage: "extracting",
              stageLabel: label,
              percent: parsed.kind === "summary" ? 86 : 80,
              detail: line.slice(0, 120),
            });
            continue;
          }

          if (parsed.kind === "noise") {
            continue;
          }

          if (phase === "stderr" && !/^npm\s+(?:warn|notice)\b/i.test(line)) {
            stderrTail = `${stderrTail}\n${line}`.slice(-600);
          }
          this.emit(engineId, phase, line);
        }
      };

      child.stdout?.on("data", (chunk: Buffer) => forwardChunk("stdout", chunk));
      child.stderr?.on("data", (chunk: Buffer) => forwardChunk("stderr", chunk));

      const exitCode = await new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? 1));
      });

      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }

      if (exitCode !== 0) {
        const msg = serverText("em.opFailed", {
      op: opVerb,
      code: exitCode,
      detail: stderrTail ? `: ${stderrTail.trim()}` : "",
    });
        pushProgress("failed", msg, {
          stage: "failed",
          stageLabel: serverText("em.opFailedStage", { op: opVerb }),
          percent: currentPercent,
          detail: stderrTail.trim().slice(0, 140) || serverText("em.exitCode", { code: exitCode }),
        });
        return { ok: false, engineId, binaryPath: null, version: null, message: msg };
      }

      pushProgress("configuring", serverText("em.verifyingCli"), {
        stage: "verifying",
        stageLabel: serverText("em.verifyingVersion"),
        percent: 90,
        detail: serverText("em.checkVersion", { bin: item.binName }),
      });

      this.cache.delete(engineId);
      const detected = await this.detectEngine(item, true);
      if (!detected.binaryPath) {
        const msg = serverText("em.binaryNotFound", {
      op: opVerb,
      dir: engineDir,
      bin: item.binName,
    });
        pushProgress("failed", msg, {
          stage: "failed",
          stageLabel: serverText("em.binaryNotFoundStage"),
          percent: 90,
          detail: msg,
        });
        return { ok: false, engineId, binaryPath: null, version: null, message: msg };
      }

      pushProgress(
        "configuring",
        serverText("em.installedBinding", {
      op: opVerb,
      name: item.name,
      version: detected.version ?? "",
    }),
        {
          stage: "binding",
          stageLabel: serverText("em.bindingStage"),
          percent: 95,
          detail: `${item.name}${detected.version ? ` v${detected.version}` : ""}`,
        },
      );
      const bindResult = await this.bindToPaseo(paseo, engineId, true);
      const finalMsg = serverText("em.opDone", {
      name: item.name,
      version: detected.version ?? "",
      op: opVerb,
      message: bindResult.message,
    });
      pushProgress("completed", finalMsg, {
        stage: "completed",
        stageLabel: serverText("em.opDoneStage", {
      op: opVerb,
      version: detected.version ? ` (v${detected.version})` : "",
    }),
        percent: 100,
        detail: bindResult.message,
      });
      return {
        ok: true,
        engineId,
        binaryPath: detected.binaryPath,
        version: detected.version,
        message: finalMsg,
      };
    } catch (err) {
      const msg = serverText("em.opError", {
      op: opVerb,
      message: err instanceof Error ? err.message : String(err),
    });
      pushProgress("failed", msg, {
        stage: "failed",
        stageLabel: serverText("em.opErrorStage", { op: opVerb }),
        percent: currentPercent,
        detail: msg.slice(0, 140),
      });
      return { ok: false, engineId, binaryPath: null, version: null, message: msg };
    } finally {
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      this.installing.delete(engineId);
    }
  }
}
