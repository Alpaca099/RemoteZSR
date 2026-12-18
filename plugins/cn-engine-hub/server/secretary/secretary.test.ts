import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PaseoApi } from "@getpaseo/plugin/server";
import { afterEach, describe, expect, it } from "vitest";
import type { EngineStatusView } from "../../shared/contracts.js";
import { EngineManager } from "../engine-manager.js";
import { HubStore } from "../store.js";
import { SecretaryMemoryStore } from "./memory-store.js";
import {
  evaluateSecretaryReadiness,
  extractSecretaryChatMessages,
  SECRETARY_META_KEY,
  SecretaryOrchestrator,
} from "./orchestrator.js";
import { buildHotwordPrompt, encodePcm16ToWav, transcribeSecretaryAudio } from "./transcribe.js";

describe("LMP Global AI Secretary (Phase 1 server core)", () => {
  const cleanups: (() => void)[] = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  it("persists profile, project aliases, and retrieves pinned + keyword-matched long-term memories", () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmp-sec-mem-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const store = new SecretaryMemoryStore(tmpDir);
    store.updateProfile({
      userName: "阿强",
      preferredCodingCli: "codex",
      projectAliases: { 我那个项目: "RemoteZSR", 网页版: "app.letmeplay.cn" },
    });
    store.upsertMemory({
      category: "preference",
      content: "回复保持精简，先给结论再给细节",
      pinned: true,
    });
    store.upsertMemory({
      category: "project",
      projectTag: "RemoteZSR",
      content: "RemoteZSR 的账号后端部署在 api.letmeplay.cn:8446",
    });
    store.upsertMemory({
      category: "fact",
      projectTag: "Other",
      content: "测试环境在端口 9999",
    });

    // Reload from disk to verify persistence
    const reloaded = new SecretaryMemoryStore(tmpDir);
    expect(reloaded.getProfile().userName).toBe("阿强");
    expect(reloaded.getProfile().projectAliases["我那个项目"]).toBe("RemoteZSR");

    const recalled = reloaded.selectRelevantMemories("帮我看看 RemoteZSR 账号接口情况", 2);
    expect(recalled).toHaveLength(2);
    expect(recalled[0]!.pinned).toBe(true);
    expect(recalled[1]!.content).toContain("RemoteZSR");
  });

  it("builds real-time global overview, executes inspect/dispatch/handoff/remember MCP tools, and injects context into CLI secretary", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmp-sec-orch-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const memStore = new SecretaryMemoryStore(path.join(tmpDir, "secretary"));
    const hubStore = new HubStore(path.join(tmpDir, "hub"));
    const deepseekRoute = hubStore.upsertRoute({
      name: "DeepSeek",
      protocol: "openai",
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "sk-ds-test-key",
      model: "deepseek-chat",
      models: ["deepseek-chat", "deepseek-reasoner"],
      enabled: true,
    });
    const engineManager = new EngineManager();
    cleanups.push(() => engineManager.dispose());

    (
      engineManager as unknown as {
        listStatuses: EngineManager["listStatuses"];
      }
    ).listStatuses = async () => [
      {
        id: "codex",
        name: "OpenAI Codex",
        tagline: "",
        category: "vendor",
        installMethod: "npm",
        npmPackage: "@openai/codex",
        authHint: "",
        docsUrl: "",
        defaultPreinstall: false,
        supportsGatewayEnv: true,
        wireProtocol: "openai",
        installed: true,
        installSource: "managed",
        binaryPath: "C:\\fake\\codex.cmd",
        version: "0.115.0",
        latestVersion: null,
        updateAvailable: false,
        lastCheckedAt: null,
        paseoEnabled: true,
        paseoStatus: "available",
        authStatus: "logged_in",
        authSummary: null,
        installing: false,
        progress: null,
      },
    ];

    const sentMessages: { agentId: string; text: string }[] = [];
    const createdAgents: {
      id: string;
      cwd: string;
      provider: string;
      title?: string;
      background?: boolean;
      prompt?: string;
      metadata?: Record<string, unknown>;
    }[] = [];

    const fakePaseo = {
      workspaces: {
        list: async () => ({
          entries: [{ id: "ws-1", name: "RemoteZSR", workspaceDirectory: "D:\\forfun\\Paseo" }],
        }),
      },
      agents: {
        list: async () => ({
          entries: [
            {
              agent: {
                id: "ag-project-1",
                workspaceId: "ws-1",
                title: "排查登录流程",
                provider: "claude",
                model: "claude-sonnet-4-6",
                status: "idle",
                cwd: "D:\\forfun\\Paseo",
                pendingPermissions: [],
                archivedAt: null,
                background: false,
                metadata: {},
                updatedAt: "2026-12-18T08:00:00Z",
              },
            },
            {
              agent: {
                id: "ag-sec-hidden",
                workspaceId: "ws-bg",
                title: "大肥鱼 · 全局秘书",
                provider: "codex",
                status: "idle",
                cwd: memStore.workspaceDir,
                pendingPermissions: [],
                archivedAt: null,
                background: true,
                metadata: { [SECRETARY_META_KEY]: "true" },
                updatedAt: "2026-12-18T08:01:00Z",
              },
            },
          ],
        }),
        create: async (opts: {
          cwd: string;
          title?: string;
          background?: boolean;
          config: { provider: string };
          metadata?: Record<string, unknown>;
          prompt?: string;
        }) => {
          const id = `ag-created-${createdAgents.length + 1}`;
          createdAgents.push({
            id,
            cwd: opts.cwd,
            provider: opts.config.provider,
            title: opts.title,
            background: opts.background,
            prompt: opts.prompt,
            metadata: opts.metadata,
          });
          return { id };
        },
        ref: (agentId: string) => ({
          refresh: async () => ({
            agent: {
              id: agentId,
              workspaceId: "ws-1",
              title: agentId === "ag-project-1" ? "排查登录流程" : "大肥鱼 · 全局秘书",
              provider: agentId === "ag-project-1" ? "claude" : "codex",
              status: "idle",
              cwd: "D:\\forfun\\Paseo",
              archivedAt: null,
            },
          }),
          timeline: {
            refetch: async () => ({
              entries: [
                { seq: 1, item: { type: "user_message", text: "帮我检查登录接口" } },
                {
                  seq: 2,
                  item: { type: "assistant_message", text: "已完成分析，建议把 CORS 白名单补上" },
                },
              ],
            }),
          },
          send: async (text: string) => {
            sentMessages.push({ agentId, text });
          },
          reload: async () => null,
          archive: async () => ({ archivedAt: new Date().toISOString() }),
        }),
      },
    } as unknown as PaseoApi;

    const orchestrator = new SecretaryOrchestrator({
      memoryStore: memStore,
      hubStore,
      engineManager,
    });

    // 1. Overview excludes background/secretary agents cleanly
    const overview = await orchestrator.buildGlobalOverview(fakePaseo);
    expect(overview).toHaveLength(1);
    expect(overview[0]!.agentId).toBe("ag-project-1");
    expect(overview[0]!.workspaceName).toBe("RemoteZSR");

    // 2. Sending a voice instruction lazily spins up hidden background CLI agent & injects live overview
    const sendRes = await orchestrator.sendPrompt(fakePaseo, {
      text: "大肥鱼，帮我看看 RemoteZSR 干咋样了",
      source: "voice",
    });
    expect(sendRes.ok).toBe(true);
    expect(createdAgents[0]!.background).toBe(true);
    expect(createdAgents[0]!.provider).toBe("codex/deepseek-chat");
    expect(createdAgents[0]!.metadata?.[SECRETARY_META_KEY]).toBe("true");
    expect(createdAgents[0]!.metadata?.["cn-engine-hub.routeTarget"]).toBe(
      `route:${deepseekRoute.id}::deepseek-chat`,
    );
    const snapshot = await orchestrator.getState(fakePaseo);
    expect(snapshot.agentModel).toBe("DeepSeek · deepseek-chat");
    expect(sentMessages[0]!.text).toContain("RemoteZSR");
    expect(sentMessages[0]!.text).toContain("ag-project-1");
    expect(sentMessages[0]!.text).toContain("大肥鱼，帮我看看 RemoteZSR 干咋样了");

    // 3. Test secretary_handoff_to_cli tool ("让 codex 接着它的思路执行")
    const tools = orchestrator.createAgentTools();
    const handoffTool = tools.find((t) => t.name === "secretary_handoff_to_cli")!;
    const handoffRes = await handoffTool.execute(
      {
        sourceAgentId: "ag-project-1",
        targetProvider: "codex",
        instruction: "按 Claude 的思路把 CORS 白名单补上并跑单测",
      },
      {
        paseo: fakePaseo,
        agent: {} as never,
        notifications: {} as never,
        signal: new AbortController().signal,
      },
    );
    expect(handoffRes.text).toContain("codex");
    expect(createdAgents).toHaveLength(2);
    expect(createdAgents[1]!.provider).toBe("codex/deepseek-chat");
    expect(createdAgents[1]!.prompt).toContain("已完成分析，建议把 CORS 白名单补上");
    expect(createdAgents[1]!.prompt).toContain("按 Claude 的思路把 CORS 白名单补上并跑单测");
    expect(memStore.listRecentActions(5)[0]!.kind).toBe("handed_off");
  });

  it("encodes 16kHz PCM to valid WAV and transcribes via cloud STT with hotwords", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmp-sec-stt-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const memStore = new SecretaryMemoryStore(path.join(tmpDir, "sec"));
    const hubStore = new HubStore(path.join(tmpDir, "hub"));
    hubStore.upsertRoute({
      name: "硅基流动",
      protocol: "openai",
      baseUrl: "https://api.siliconflow.cn/v1",
      model: "deepseek-ai/DeepSeek-V3",
      models: ["deepseek-ai/DeepSeek-V3"],
      tierMapping: { opus: "", sonnet: "", haiku: "" },
      apiKey: "sk-sf-reused-key-12345",
      enabled: true,
    });
    memStore.updateProfile({ projectAliases: { 大项目: "RemoteZSR" } });

    const pcm = Buffer.alloc(3200, 1); // 0.1s of 16kHz 16-bit mono PCM
    const wav = encodePcm16ToWav(pcm, 16000);
    expect(wav.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(wav.subarray(8, 12).toString("ascii")).toBe("WAVE");
    expect(wav.length).toBe(44 + pcm.length);

    const hotwords = buildHotwordPrompt(memStore.getProfile(), ["RemoteZSR"]);
    expect(hotwords).toContain("Codex");
    expect(hotwords).toContain("RemoteZSR");

    let capturedUrl = "";
    let capturedAuth = "";
    const result = await transcribeSecretaryAudio(
      {
        pcm16Base64: pcm.toString("base64"),
        sampleRate: 16000,
        workspaceNames: ["RemoteZSR"],
        fetchFn: async (input, init) => {
          capturedUrl = String(input);
          capturedAuth = String((init?.headers as Record<string, string>)?.authorization ?? "");
          return new Response(
            JSON.stringify({ text: "大肥鱼，让 Codex 接着 RemoteZSR 的思路执行" }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          );
        },
      },
      memStore.getConfig(),
      memStore.getProfile(),
      hubStore,
    );

    expect(result.ok).toBe(true);
    expect(capturedUrl).toBe("https://api.siliconflow.cn/v1/audio/transcriptions");
    expect(capturedAuth).toBe("Bearer sk-sf-reused-key-12345");
    expect(result.text).toBe("大肥鱼，让 Codex 接着 RemoteZSR 的思路执行");
  });

  it("filters redundant Paseo agent-notification turns and supports dispatch wait-for-reply + stop conversation", async () => {
    // 1. Notification echo filtering
    const projected = extractSecretaryChatMessages([
      { seq: 1, item: { type: "user_message", text: "前情\n---\n用户指令：问问你好哦晚上吃什么" } },
      { seq: 2, item: { type: "assistant_message", text: "明白，我这就去问问「你好哦」。" } },
      { seq: 3, item: { type: "assistant_message", text: "它推荐寿喜锅和鲜虾云吞面。" } },
      {
        seq: 4,
        item: {
          type: "tool_call",
          name: "agent_message",
          agentMessage: { source: { kind: "agent-notification" } },
        },
      },
      {
        seq: 5,
        item: { type: "assistant_message", text: "收到。这条是「你好哦」结束运行后的通知。" },
      },
      { seq: 6, item: { type: "user_message", text: "前情\n---\n用户指令：帮我暂停那个项目" } },
      { seq: 7, item: { type: "assistant_message", text: "已暂停该项目。" } },
    ]);
    expect(projected.map((m) => `${m.role}:${m.text}`)).toEqual([
      "user:问问你好哦晚上吃什么",
      "assistant:明白，我这就去问问「你好哦」。",
      "assistant:它推荐寿喜锅和鲜虾云吞面。",
      "user:帮我暂停那个项目",
      "assistant:已暂停该项目。",
    ]);

    // 2. Event-driven dispatch waitForFinish + secretary_stop_conversation
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmp-sec-ctrl-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));
    const memStore = new SecretaryMemoryStore(path.join(tmpDir, "sec"));
    const hubStore = new HubStore(path.join(tmpDir, "hub"));
    const engineManager = new EngineManager();
    cleanups.push(() => engineManager.dispose());
    const orchestrator = new SecretaryOrchestrator({
      memoryStore: memStore,
      hubStore,
      engineManager,
    });

    let reloadCalledOn = "";
    let waitCalled = false;
    let afterSend = false;
    const fakePaseo = {
      agents: {
        ref: (agentId: string) => ({
          refresh: async () => ({
            agent: {
              id: agentId,
              workspaceId: "ws-1",
              title: "你好哦",
              provider: "codex",
              status: afterSend ? "idle" : "running",
              cwd: tmpDir,
              archivedAt: null,
            },
          }),
          timeline: {
            refetch: async () => ({
              entries: afterSend
                ? [
                    { seq: 10, item: { type: "user_message", text: "老消息" } },
                    { seq: 11, item: { type: "assistant_message", text: "今晚吃鲜虾云吞面！" } },
                  ]
                : [{ seq: 10, item: { type: "user_message", text: "老消息" } }],
            }),
          },
          send: async () => {
            afterSend = true;
          },
          waitForFinish: async () => {
            waitCalled = true;
            return { status: "idle" };
          },
          reload: async () => {
            reloadCalledOn = agentId;
            return null;
          },
        }),
      },
    } as unknown as PaseoApi;

    const tools = orchestrator.createAgentTools();
    const dispatchTool = tools.find((t) => t.name === "secretary_dispatch_conversation")!;
    const stopTool = tools.find((t) => t.name === "secretary_stop_conversation")!;
    const ctx = {
      paseo: fakePaseo,
      agent: {} as never,
      notifications: {} as never,
      signal: new AbortController().signal,
    };

    const dispatchRes = await dispatchTool.execute(
      { agentId: "ag-ni-hao", instruction: "晚上吃什么" },
      ctx,
    );
    expect(waitCalled).toBe(true);
    expect(dispatchRes.text).toContain("今晚吃鲜虾云吞面！");

    const stopRes = await stopTool.execute(
      { agentId: "ag-project-2", reason: "用户要求先暂停" },
      ctx,
    );
    expect(reloadCalledOn).toBe("ag-project-2");
    expect(stopRes.text).toContain("已暂停并打断");
    expect(memStore.listRecentActions(5)[0]!.kind).toBe("stopped");
  });

  it("enforces mandatory readiness check when DSH/DeepSeek or credentials are missing", async () => {
    const makeStatus = (
      id: EngineStatusView["id"],
      overrides: Partial<EngineStatusView> = {},
    ): EngineStatusView => ({
      id,
      name: id === "dsh" ? "DeepSeek Harness (DSH)" : id.toUpperCase(),
      tagline: "",
      category: "vendor",
      installMethod: "npm",
      npmPackage: `@pkg/${id}`,
      authHint: "",
      docsUrl: "",
      defaultPreinstall: id === "dsh",
      supportsGatewayEnv: id !== "antigravity" && id !== "gemini",
      wireProtocol: id === "claude" ? "anthropic" : "openai",
      installed: false,
      installSource: "none",
      binaryPath: null,
      version: null,
      latestVersion: null,
      updateAvailable: false,
      lastCheckedAt: null,
      paseoEnabled: false,
      paseoStatus: null,
      authStatus: "logged_out",
      authSummary: null,
      installing: false,
      progress: null,
      ...overrides,
    });

    // 1. Nothing installed
    const emptyRes = evaluateSecretaryReadiness({
      config: { provider: "", routeTarget: "auto" },
      statuses: [makeStatus("dsh"), makeStatus("codex")],
      enabledRoutes: [],
    });
    expect(emptyRes.readiness.ready).toBe(false);
    expect(emptyRes.readiness.reasonCode).toBe("no_engine_installed");
    expect(emptyRes.readiness.recommendedEngineId).toBe("dsh");

    // 2. DSH currently installing in background
    const installingRes = evaluateSecretaryReadiness({
      config: { provider: "", routeTarget: "auto" },
      statuses: [
        makeStatus("dsh", {
          installing: true,
          progress: {
            engineId: "dsh",
            action: "install",
            stage: "downloading",
            stageLabel: "正在下载依赖",
            percent: 42,
            packagesFetched: 12,
            elapsedSec: 5,
            active: true,
          },
        }),
      ],
      enabledRoutes: [],
    });
    expect(installingRes.readiness.ready).toBe(false);
    expect(installingRes.readiness.reasonCode).toBe("engine_installing");
    expect(installingRes.readiness.installPercent).toBe(42);

    // 3. DSH installed but logged out and no API routes -> blocked with no_credentials
    const noCredRes = evaluateSecretaryReadiness({
      config: { provider: "", routeTarget: "auto" },
      statuses: [
        makeStatus("dsh", { installed: true, paseoEnabled: true, authStatus: "logged_out" }),
      ],
      enabledRoutes: [],
    });
    expect(noCredRes.readiness.ready).toBe(false);
    expect(noCredRes.readiness.reasonCode).toBe("no_credentials");
    expect(noCredRes.readiness.canOpenEngines).toBe(true);
    expect(noCredRes.readiness.canOpenRoutes).toBe(true);

    // 4. DSH logged out, but Claude logged in -> picks Claude cleanly
    const fallbackRes = evaluateSecretaryReadiness({
      config: { provider: "", routeTarget: "auto" },
      statuses: [
        makeStatus("dsh", { installed: true, paseoEnabled: true, authStatus: "logged_out" }),
        makeStatus("claude", { installed: true, paseoEnabled: true, authStatus: "logged_in" }),
      ],
      enabledRoutes: [],
    });
    expect(fallbackRes.readiness.ready).toBe(true);
    expect(fallbackRes.selectedEngineId).toBe("claude");

    // 5. DSH logged out, but DeepSeek API route configured -> ready on DSH
    const apiRouteRes = evaluateSecretaryReadiness({
      config: { provider: "", routeTarget: "auto" },
      statuses: [
        makeStatus("dsh", { installed: true, paseoEnabled: true, authStatus: "logged_out" }),
      ],
      enabledRoutes: [
        {
          id: "rt-ds",
          name: "DeepSeek",
          protocol: "openai",
          sourceCategory: "vendor",
          baseUrl: "https://api.deepseek.com/v1",
          apiKey: "sk-test",
          model: "deepseek-chat",
          models: ["deepseek-chat"],
          tierMapping: { opus: "", sonnet: "", haiku: "" },
          enabled: true,
          priority: 1,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    expect(apiRouteRes.readiness.ready).toBe(true);
    expect(apiRouteRes.selectedEngineId).toBe("dsh");

    // 6. sendPrompt hard-blocks when not ready without creating an agent
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmp-sec-gate-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));
    const memStore = new SecretaryMemoryStore(path.join(tmpDir, "sec"));
    const hubStore = new HubStore(path.join(tmpDir, "hub"));
    const engineManager = new EngineManager();
    cleanups.push(() => engineManager.dispose());
    (engineManager as unknown as { listStatuses: EngineManager["listStatuses"] }).listStatuses =
      async () => [
        makeStatus("dsh", { installed: true, paseoEnabled: true, authStatus: "logged_out" }),
      ];

    let createCalled = false;
    const fakePaseo = {
      workspaces: { list: async () => ({ entries: [] }) },
      agents: {
        list: async () => ({ entries: [] }),
        create: async () => {
          createCalled = true;
          return { id: "never" };
        },
      },
    } as unknown as PaseoApi;

    const orchestrator = new SecretaryOrchestrator({
      memoryStore: memStore,
      hubStore,
      engineManager,
    });
    const blocked = await orchestrator.sendPrompt(fakePaseo, {
      text: "帮我看看项目",
      source: "voice",
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.agentId).toBeNull();
    expect(createCalled).toBe(false);
  });
});
