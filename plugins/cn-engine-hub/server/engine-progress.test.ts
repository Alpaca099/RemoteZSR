import type { PaseoApi } from "@getpaseo/plugin/server";
import { describe, expect, it } from "vitest";
import { ENGINE_CATALOG } from "../shared/contracts.js";
import {
  buildInstallProgressSnapshot,
  EngineManager,
  estimateDownloadPercent,
  extractAuthUrls,
  parseNpmProgressLine,
} from "./engine-manager.js";

describe("CLI install/update progress & DSH default preinstall", () => {
  it("classifies npm --loglevel=http manifest, tarball, reify, and summary lines", () => {
    expect(
      parseNpmProgressLine(
        "npm http fetch GET 200 https://registry.npmmirror.com/@deepseek-ai%2fdsh 120ms",
      ),
    ).toEqual({
      kind: "manifest",
      resourceName: "@deepseek-ai/dsh",
    });

    expect(
      parseNpmProgressLine(
        "npm http fetch GET 200 https://registry.npmmirror.com/@deepseek-ai/dsh-acp-app/-/dsh-acp-app-0.3.0-rc.4.tgz 280ms",
      ),
    ).toEqual({
      kind: "tarball",
      resourceName: "dsh-acp-app-0.3.0-rc.4",
    });

    expect(parseNpmProgressLine("added 98 packages in 14s")).toEqual({
      kind: "summary",
      packageCount: 98,
    });

    expect(parseNpmProgressLine("npm timing reify:unpack Completed in 312ms")).toEqual({
      kind: "reify",
    });
  });

  it("estimates smooth, strictly monotonic progress across handshake -> resolving -> downloading", () => {
    const handshake = estimateDownloadPercent({
      manifestsFetched: 0,
      tarballsFetched: 0,
      elapsedMs: 4_000,
    });
    expect(handshake.stage).toBe("resolving");
    expect(handshake.percent).toBeGreaterThanOrEqual(10);
    expect(handshake.percent).toBeLessThanOrEqual(18);

    const resolving = estimateDownloadPercent({
      manifestsFetched: 10,
      tarballsFetched: 0,
      elapsedMs: 6_000,
    });
    expect(resolving.stage).toBe("resolving");
    expect(resolving.percent).toBeGreaterThan(handshake.percent);

    const downloading = estimateDownloadPercent({
      manifestsFetched: 12,
      tarballsFetched: 20,
      elapsedMs: 12_000,
    });
    expect(downloading.stage).toBe("downloading");
    expect(downloading.percent).toBeGreaterThan(50);
    expect(downloading.percent).toBeLessThanOrEqual(76);

    // Monotonic guard: percent never regresses on active steps
    const snap = buildInstallProgressSnapshot({
      operation: "update",
      stage: "downloading",
      stageLabel: downloading.stageLabel,
      percent: 40,
      prevPercent: 62,
      packagesFetched: 32,
      startedAt: 1000,
      detail: "拉取中",
      now: 13_000,
    });
    expect(snap.percent).toBe(62);
    expect(snap.elapsedMs).toBe(12_000);
  });

  it("marks DeepSeek Harness (dsh) as default pre-installed with native ACP launch args", () => {
    const dsh = ENGINE_CATALOG.find((item) => item.id === "dsh");
    expect(dsh).toBeDefined();
    expect(dsh?.defaultPreinstall).toBe(true);
    expect(dsh?.extendsAcp).toBe(true);
    expect(dsh?.paseoLaunchArgs).toEqual(["--profile", "acp"]);
    expect(ENGINE_CATALOG[0]?.id).toBe("dsh");
  });

  it("auto-preinstalls missing default engines once and binds already-installed ones", async () => {
    const mgr = new EngineManager();
    const calls: string[] = [];

    (mgr as unknown as { listStatuses: EngineManager["listStatuses"] }).listStatuses = async () => [
      {
        id: "dsh",
        name: "DeepSeek Harness (DSH)",
        tagline: "",
        category: "recommended",
        installMethod: "npm",
        npmPackage: "@deepseek-ai/dsh",
        authHint: "",
        docsUrl: "",
        defaultPreinstall: true,
        supportsGatewayEnv: true,
        wireProtocol: "openai",
        installed: false,
        installSource: "none",
        binaryPath: null,
        version: null,
        latestVersion: null,
        updateAvailable: false,
        lastCheckedAt: null,
        paseoEnabled: false,
        paseoStatus: null,
        authStatus: "unknown",
        authSummary: null,
        installing: false,
        progress: null,
      },
    ];

    (mgr as unknown as { installEngine: EngineManager["installEngine"] }).installEngine = async (
      _paseo,
      engineId,
      opts,
    ) => {
      calls.push(`${engineId}:${opts.operation}`);
      return {
        ok: true,
        engineId,
        binaryPath: "C:\\fake\\dsh.cmd",
        version: "0.3.0-rc.4",
        message: "ok",
      };
    };

    const fakePaseo = {} as unknown as PaseoApi;
    const ready: string[] = [];
    const first = await mgr.ensurePreinstalledEngines(fakePaseo, {
      registry: "https://registry.npmmirror.com",
      onEngineReady: (id) => ready.push(id),
    });
    expect(first.installed).toEqual(["dsh"]);
    expect(calls).toEqual(["dsh:preinstall"]);
    expect(ready).toEqual(["dsh"]);

    // Second invocation should not re-attempt preinstall within same daemon lifecycle
    const second = await mgr.ensurePreinstalledEngines(fakePaseo, {
      registry: "https://registry.npmmirror.com",
    });
    expect(second.installed).toEqual([]);
    expect(second.skipped).toEqual(["dsh"]);
    mgr.dispose();
  });

  it("captures loopback Web UI login URL for DSH while ignoring localhost OAuth callbacks for other CLIs", () => {
    const dshLine =
      "dsh web: http://127.0.0.1:65427/?token=f7cSh4DljNN0nPGNPUNT2U8PVB0PUuVPbFBS7O1Siv8";
    expect(extractAuthUrls(dshLine)).toEqual([]);
    expect(extractAuthUrls(dshLine, { allowLoopback: true })).toEqual([
      "http://127.0.0.1:65427/?token=f7cSh4DljNN0nPGNPUNT2U8PVB0PUuVPbFBS7O1Siv8",
    ]);
  });
});
