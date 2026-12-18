import http from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PaseoApi, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { COMPOSER_ROUTE_META_KEY, ROUTE_TARGET_DIRECT } from "../shared/contracts.js";
import {
  applyAgentOpenHook,
  ensureIsolatedCodexHome,
  extractInheritableCodexConfigSections,
  syncCodexSessionRollouts,
} from "./config-sync.js";
import {
  EngineManager,
  compareSemver,
  fetchLatestNpmVersion,
  resolveDirectExecutable,
} from "./engine-manager.js";
import { LocalModelGateway, parseGatewayUrl } from "./gateway.js";
import { HubStore } from "./store.js";

function startMockUpstream(
  handler: (
    body: Record<string, unknown>,
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ) => void | { status: number; json: unknown },
): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const parsed = chunks.length
          ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>)
          : {};
        const out = handler(parsed, req, res);
        if (out) {
          res.writeHead(out.status, { "content-type": "application/json" });
          res.end(JSON.stringify(out.json));
        }
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({ server, url: `http://127.0.0.1:${port}/v1` });
    });
  });
}

describe("cn-engine-hub V2 gateway, protocol translator, model mapping & per-session hook", () => {
  const cleanups: (() => Promise<void> | void)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("parses global, pinned, and live per-agent session gateway URLs accurately", () => {
    expect(parseGatewayUrl("/s/agent_42/openai/v1/responses")).toEqual({
      sessionId: "agent_42",
      pinnedRouteId: null,
      pinnedModel: null,
      incomingProtocol: "openai",
      suffixPath: "/v1/responses",
      isResponsesApi: true,
    });
    expect(parseGatewayUrl("/r/route_1/m/deepseek-reasoner/anthropic/v1/messages")).toEqual({
      sessionId: null,
      pinnedRouteId: "route_1",
      pinnedModel: "deepseek-reasoner",
      incomingProtocol: "anthropic",
      suffixPath: "/v1/messages",
      isResponsesApi: false,
    });
    expect(parseGatewayUrl("/r/route_2/openai/v1/chat/completions")).toEqual({
      sessionId: null,
      pinnedRouteId: "route_2",
      pinnedModel: null,
      incomingProtocol: "openai",
      suffixPath: "/v1/chat/completions",
      isResponsesApi: false,
    });
  });

  it("translates Anthropic Messages (with tool_use + Haiku/Opus mapping) to OpenAI upstream", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "cnhub-translate-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const receivedModels: string[] = [];
    let receivedToolsCount = 0;

    const openAiUpstream = await startMockUpstream((body) => {
      receivedModels.push(String(body.model ?? ""));
      receivedToolsCount = Array.isArray(body.tools) ? body.tools.length : 0;
      return {
        status: 200,
        json: {
          id: "chatcmpl-1",
          choices: [
            {
              index: 0,
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                content: "Let me read that file.",
                reasoning_content: "Checking workspace file first",
                tool_calls: [
                  {
                    id: "call_abc",
                    type: "function",
                    function: {
                      name: "read_file",
                      arguments: JSON.stringify({ path: "README.md" }),
                    },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 42, completion_tokens: 18 },
        },
      };
    });
    cleanups.push(() => new Promise<void>((r) => openAiUpstream.server.close(() => r())));

    const store = new HubStore(tmpDir);
    const route = store.upsertRoute({
      name: "DeepSeek OpenAI",
      protocol: "openai",
      baseUrl: openAiUpstream.url,
      model: "deepseek-chat",
      models: ["deepseek-chat", "deepseek-reasoner"],
      tierMapping: {
        opus: "deepseek-reasoner",
        sonnet: "deepseek-chat",
        haiku: "deepseek-fast-haiku",
      },
      modelMappings: [{ sourcePattern: "claude-special-*", targetModel: "deepseek-special" }],
      apiKey: "sk-ds-1234567890",
      enabled: true,
      setActive: true,
    });

    const gateway = new LocalModelGateway(store, 0);
    await gateway.start(0);
    cleanups.push(() => gateway.stop());

    const urls = gateway.buildSessionUrls(route.id, "deepseek-reasoner");

    // 1. Pinned model request (Sonnet -> uses pinned deepseek-reasoner) with tool schema
    const resp = await fetch(`${urls.anthropicBaseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": gateway.getLocalToken(),
      },
      body: JSON.stringify({
        model: "claude-sonnet-4-6",
        max_tokens: 1024,
        system: "You are helpful.",
        messages: [{ role: "user", content: "Read README.md" }],
        tools: [
          {
            name: "read_file",
            description: "Read a file",
            input_schema: { type: "object", properties: { path: { type: "string" } } },
          },
        ],
      }),
    });

    expect(resp.status).toBe(200);
    expect(resp.headers.get("x-cn-hub-translated")).toBe("1");
    expect(receivedToolsCount).toBe(1);
    const anthropicOut = (await resp.json()) as {
      type: string;
      stop_reason: string;
      content: { type: string; name?: string; input?: { path?: string } }[];
      usage: { input_tokens: number; output_tokens: number };
    };
    expect(anthropicOut.type).toBe("message");
    expect(anthropicOut.stop_reason).toBe("tool_use");
    expect(anthropicOut.content.some((b) => b.type === "thinking")).toBe(true);
    expect(anthropicOut.content.some((b) => b.type === "text")).toBe(true);
    const toolBlock = anthropicOut.content.find((b) => b.type === "tool_use");
    expect(toolBlock?.name).toBe("read_file");
    expect(toolBlock?.input?.path).toBe("README.md");
    expect(anthropicOut.usage).toEqual({ input_tokens: 42, output_tokens: 18 });

    // 2. Haiku background call on the same pinned session honors tierMapping.haiku!
    await fetch(`${urls.anthropicBaseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": gateway.getLocalToken(),
      },
      body: JSON.stringify({
        model: "claude-haiku-4-5-20251001",
        max_tokens: 64,
        messages: [{ role: "user", content: "Make title" }],
      }),
    });

    expect(receivedModels).toEqual(["deepseek-reasoner", "deepseek-fast-haiku"]);
    expect(gateway.getStatus().translatedRequests).toBe(2);
    expect(gateway.getRecentLogs().length).toBe(2);
  });

  it("translates OpenAI streaming SSE to Anthropic SSE cleanly", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "cnhub-sse-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const sseUpstream = await startMockUpstream((_body, _req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "你好" }, finish_reason: null }] })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "世界" }, finish_reason: "stop" }] })}\n\n`,
      );
      res.write("data: [DONE]\n\n");
      res.end();
    });
    cleanups.push(() => new Promise<void>((r) => sseUpstream.server.close(() => r())));

    const store = new HubStore(tmpDir);
    store.upsertRoute({
      name: "Stream OpenAI",
      protocol: "openai",
      baseUrl: sseUpstream.url,
      model: "glm-4.7",
      apiKey: "sk-stream-1234567890",
      enabled: true,
      setActive: true,
    });

    const gateway = new LocalModelGateway(store, 0);
    await gateway.start(0);
    cleanups.push(() => gateway.stop());

    const resp = await fetch(`${gateway.getStatus().anthropicBaseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": gateway.getLocalToken(),
      },
      body: JSON.stringify({
        model: "claude-sonnet-4-6",
        max_tokens: 256,
        stream: true,
        messages: [{ role: "user", content: "say hi" }],
      }),
    });

    expect(resp.status).toBe(200);
    const sseText = await resp.text();
    expect(sseText).toContain("event: message_start");
    expect(sseText).toContain("event: content_block_delta");
    expect(sseText).toContain("你好");
    expect(sseText).toContain("世界");
    expect(sseText).toContain("event: message_stop");
  });

  it("fails over on 429 and trips circuit breaker after threshold", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "cnhub-cb-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    let primaryHits = 0;
    const primarySrv = await startMockUpstream(() => {
      primaryHits += 1;
      return { status: 429, json: { error: { message: "rate limited" } } };
    });
    cleanups.push(() => new Promise<void>((r) => primarySrv.server.close(() => r())));

    const backupSrv = await startMockUpstream((body) => ({
      status: 200,
      json: { id: "ok", model: body.model, choices: [{ message: { content: "backup" } }] },
    }));
    cleanups.push(() => new Promise<void>((r) => backupSrv.server.close(() => r())));

    const store = new HubStore(tmpDir);
    const primary = store.upsertRoute({
      name: "Primary",
      protocol: "openai",
      baseUrl: primarySrv.url,
      model: "deepseek-chat",
      apiKey: "sk-p-1234567890",
      enabled: true,
      setActive: true,
    });
    store.upsertRoute({
      name: "Backup",
      protocol: "openai",
      baseUrl: backupSrv.url,
      model: "glm-4.7",
      apiKey: "sk-b-1234567890",
      enabled: true,
      setActive: false,
    });

    const gateway = new LocalModelGateway(store, 0);
    gateway.configureCircuitBreaker(1, 60); // Trip on first failure
    await gateway.start(0);
    cleanups.push(() => gateway.stop());

    // First call hits primary -> 429 -> trips circuit -> fails over to backup
    const r1 = await fetch(`${gateway.getStatus().openaiBaseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${gateway.getLocalToken()}`,
      },
      body: JSON.stringify({ model: "deepseek-chat", messages: [{ role: "user", content: "1" }] }),
    });
    expect(r1.status).toBe(200);
    expect(r1.headers.get("x-cn-hub-failover")).toBe("1");
    expect(primaryHits).toBe(1);

    // Second call skips tripped primary directly!
    const r2 = await fetch(`${gateway.getStatus().openaiBaseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${gateway.getLocalToken()}`,
      },
      body: JSON.stringify({ model: "deepseek-chat", messages: [{ role: "user", content: "2" }] }),
    });
    expect(r2.status).toBe(200);
    expect(primaryHits).toBe(1);
    expect(store.getRouteById(primary.id)?.circuitOpenUntil).not.toBeNull();
  });

  it("translates OpenAI Responses API (/v1/responses) to Chat Completions SSE and supports 0ms mid-chat hot switching", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "cnhub-resp-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const upstreamModels: string[] = [];
    const upstreamPaths: string[] = [];
    let callCount = 0;

    const deepseekMock = await startMockUpstream((body, req, res) => {
      upstreamModels.push(String(body.model ?? ""));
      upstreamPaths.push(req.url ?? "");
      callCount += 1;

      res.writeHead(200, { "content-type": "text/event-stream" });
      if (callCount === 1) {
        res.write(
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "Hi from chat" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`,
        );
      } else {
        res.write(
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: "thinking step" }, finish_reason: null }] })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_shell_1",
                      type: "function",
                      function: { name: "shell", arguments: '{"cmd":"ls"}' },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
            usage: { prompt_tokens: 20, completion_tokens: 12 },
          })}\n\n`,
        );
      }
      res.write("data: [DONE]\n\n");
      res.end();
    });
    cleanups.push(() => new Promise<void>((r) => deepseekMock.server.close(() => r())));

    const store = new HubStore(tmpDir);
    const ds = store.upsertRoute({
      name: "DeepSeek",
      protocol: "openai",
      baseUrl: deepseekMock.url,
      model: "deepseek-chat",
      models: ["deepseek-chat", "deepseek-reasoner"],
      apiKey: "sk-ds-1234567890",
      enabled: true,
      setActive: true,
    });

    const gateway = new LocalModelGateway(store, 0);
    await gateway.start(0);
    cleanups.push(() => gateway.stop());

    const sessionUrls = gateway.buildAgentSessionUrls("agent-codex-live");

    // Turn 1: pinned to deepseek-chat
    gateway.setSessionTarget("agent-codex-live", {
      kind: "pinned",
      routeId: ds.id,
      modelId: "deepseek-chat",
    });

    const r1 = await fetch(`${sessionUrls.openaiBaseUrl}/responses`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${gateway.getLocalToken()}`,
      },
      body: JSON.stringify({
        model: "gpt-5.4",
        instructions: "You are Codex.",
        input: [
          { type: "message", role: "user", content: [{ type: "input_text", text: "Hello" }] },
        ],
        stream: true,
      }),
    });
    expect(r1.status).toBe(200);
    expect(r1.headers.get("x-cn-hub-translated")).toBe("1");
    const sse1 = await r1.text();
    expect(sse1).toContain("event: response.created");
    expect(sse1).toContain("event: response.output_text.delta");
    expect(sse1).toContain("Hi from chat");
    expect(sse1).toContain("event: response.completed");

    // Mid-conversation live hot switch to deepseek-reasoner (EXACT SAME session URL, zero restart!)
    gateway.setSessionTarget("agent-codex-live", {
      kind: "pinned",
      routeId: ds.id,
      modelId: "deepseek-reasoner",
    });

    const r2 = await fetch(`${sessionUrls.openaiBaseUrl}/responses`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${gateway.getLocalToken()}`,
      },
      body: JSON.stringify({
        model: "gpt-5.4",
        input: [{ type: "message", role: "user", content: "Run ls" }],
        tools: [
          {
            type: "function",
            name: "shell",
            description: "Run shell command",
            parameters: { type: "object", properties: { cmd: { type: "string" } } },
          },
        ],
        stream: true,
      }),
    });
    expect(r2.status).toBe(200);
    const sse2 = await r2.text();
    expect(sse2).toContain("event: response.reasoning_summary_text.delta");
    expect(sse2).toContain("thinking step");
    expect(sse2).toContain("event: response.output_item.done");
    expect(sse2).toContain('"type":"function_call"');
    expect(sse2).toContain("call_shell_1");
    expect(sse2).toContain("event: response.completed");

    expect(upstreamPaths).toEqual(["/v1/chat/completions", "/v1/chat/completions"]);
    expect(upstreamModels).toEqual(["deepseek-chat", "deepseek-reasoner"]);
  });

  it("keeps official logins untouched by default and isolates per-conversation sessions + CODEX_HOME", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "cnhub-iso-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const prevPaseoHome = process.env.PASEO_HOME;
    process.env.PASEO_HOME = tmpDir;
    cleanups.push(() => {
      if (prevPaseoHome === undefined) delete process.env.PASEO_HOME;
      else process.env.PASEO_HOME = prevPaseoHome;
    });

    const store = new HubStore(tmpDir);
    // Safe default: routedEngines starts EMPTY so adding DeepSeek NEVER hijacks official Codex/Claude!
    expect(store.getState().routedEngines).toEqual([]);

    const ds = store.upsertRoute({
      name: "DeepSeek",
      protocol: "openai",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      models: ["deepseek-chat", "deepseek-reasoner"],
      tierMapping: { opus: "deepseek-reasoner", sonnet: "deepseek-chat", haiku: "deepseek-chat" },
      apiKey: "sk-ds-1234567890",
      enabled: true,
      setActive: true,
    });

    const gateway = new LocalModelGateway(store, 0);
    await gateway.start(0);
    cleanups.push(() => gateway.stop());

    const makeReq = (
      agentId: string,
      provider: string,
      routeTarget?: string,
    ): PluginSessionOpenRequest => ({
      agentId,
      workspaceId: "w1",
      provider,
      cwd: tmpDir,
      reason: "create",
      purpose: "interactive",
      title: null,
      background: false,
      labels: {},
      metadata: routeTarget ? { [COMPOSER_ROUTE_META_KEY]: routeTarget } : {},
      capabilities: { tools: true, disabledTools: [], appendSystemPrompt: true, mcpServers: true },
      tools: [],
      env: {},
      mcpServers: {},
    });

    const settings = {
      npmRegistry: "https://registry.npmmirror.com",
      gatewayEnabled: true,
      gatewayPort: gateway.getStatus().port,
      autoInjectGatewayEnv: true,
      autoInjectGlobalMcp: true,
      autoInjectSystemPrompt: true,
      proxyUrl: "",
      noProxy: "127.0.0.1,localhost",
      circuitBreakerThreshold: 3,
      circuitBreakerCooldownSec: 60,
    };

    const modes = new Map<string, "gateway" | "direct">();

    // Conversation 0: Officially logged-in Codex (no routeTarget metadata) -> stays 100% Official Direct!
    const convOfficialCodex = applyAgentOpenHook(
      makeReq("agent-official", "codex"),
      store,
      gateway,
      settings,
      modes,
      { hasOfficialAuth: () => true },
    );
    expect(convOfficialCodex).toBeUndefined();
    expect(modes.get("agent-official")).toBe("direct");

    // Conversation 0b: Legacy Codex with NO official auth + enabled DeepSeek -> auto-rescues via gateway!
    const convUnauthLegacyCodex = applyAgentOpenHook(
      makeReq("agent-legacy-unauth", "codex"),
      store,
      gateway,
      settings,
      modes,
      { hasOfficialAuth: () => false },
    );
    expect(convUnauthLegacyCodex?.env.OPENAI_BASE_URL).toContain(
      "/s/agent-legacy-unauth/openai/v1",
    );
    expect(modes.get("agent-legacy-unauth")).toBe("gateway");

    // Conversation A: Codex explicitly pinned to DeepSeek -> gets live /s/<agentId> URL + isolated CODEX_HOME!
    const convCodexDs = applyAgentOpenHook(
      makeReq("agent-codex-ds", "codex", `route:${ds.id}::deepseek-chat`),
      store,
      gateway,
      settings,
      modes,
    );
    expect(convCodexDs?.env.OPENAI_BASE_URL).toContain("/s/agent-codex-ds/openai/v1");
    expect(convCodexDs?.env.CODEX_HOME).toBeTruthy();
    const codexTomlPath = path.join(convCodexDs!.env.CODEX_HOME!, "config.toml");
    expect(existsSync(codexTomlPath)).toBe(true);
    const codexToml = readFileSync(codexTomlPath, "utf8");
    expect(codexToml).toContain('wire_api = "responses"');
    expect(codexToml).toContain("/s/agent-codex-ds/openai/v1");
    expect(codexToml).toContain("requires_openai_auth = false");
    expect(modes.get("agent-codex-ds")).toBe("gateway");

    // Conversation B: Claude Code pinned to DeepSeek reasoner -> live /s/<agentId>/anthropic URL
    const convClaudeDs = applyAgentOpenHook(
      makeReq("agent-claude-ds", "claude", `route:${ds.id}::deepseek-reasoner`),
      store,
      gateway,
      settings,
      modes,
    );
    expect(convClaudeDs?.env.ANTHROPIC_BASE_URL).toContain("/s/agent-claude-ds/anthropic");
    expect(convClaudeDs?.env.ANTHROPIC_MODEL).toBe("deepseek-reasoner");
    expect(convClaudeDs?.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe("deepseek-chat");
    expect(gateway.getSessionTarget("agent-claude-ds")).toEqual({
      kind: "pinned",
      routeId: ds.id,
      modelId: "deepseek-reasoner",
    });

    // Conversation C: Explicitly choosing Official Direct subscription
    const convDirect = applyAgentOpenHook(
      makeReq("agent-direct", "claude", ROUTE_TARGET_DIRECT),
      store,
      gateway,
      settings,
      modes,
    );
    expect(convDirect).toBeUndefined();

    // Conversation D: Antigravity always stays proprietary direct
    const convAgy = applyAgentOpenHook(
      makeReq("agent-agy", "antigravity", `route:${ds.id}::deepseek-reasoner`),
      store,
      gateway,
      settings,
      modes,
    );
    expect(convAgy).toBeUndefined();
  });

  it("inherits ~/.codex skills, plugins, and AGENTS.md into isolated CODEX_HOME while keeping auth.json isolated", () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "cnhub-codex-skills-"));
    cleanups.push(() => rmSync(tmpRoot, { recursive: true, force: true }));

    const fakeUserCodex = path.join(tmpRoot, "user-codex");
    const hubDataDir = path.join(tmpRoot, "hub-data");
    mkdirSync(path.join(fakeUserCodex, "skills", "demo-skill"), { recursive: true });
    mkdirSync(path.join(fakeUserCodex, "plugins", "demo-plugin"), { recursive: true });
    writeFileSync(
      path.join(fakeUserCodex, "skills", "demo-skill", "SKILL.md"),
      "# Demo Skill\n",
      "utf8",
    );
    writeFileSync(
      path.join(fakeUserCodex, "plugins", "demo-plugin", "plugin.json"),
      '{"name":"demo"}',
      "utf8",
    );
    writeFileSync(path.join(fakeUserCodex, "AGENTS.md"), "Always reply in Chinese.\n", "utf8");
    writeFileSync(path.join(fakeUserCodex, "auth.json"), '{"token":"official-secret"}', "utf8");

    const isolatedDir = ensureIsolatedCodexHome(
      "agent-skill-test",
      "http://127.0.0.1:18765/s/agent-skill-test/openai/v1",
      "deepseek-chat",
      hubDataDir,
      fakeUserCodex,
    );

    // Skills, plugins, and AGENTS.md are inherited
    expect(readFileSync(path.join(isolatedDir, "skills", "demo-skill", "SKILL.md"), "utf8")).toBe(
      "# Demo Skill\n",
    );
    expect(
      readFileSync(path.join(isolatedDir, "plugins", "demo-plugin", "plugin.json"), "utf8"),
    ).toBe('{"name":"demo"}');
    expect(readFileSync(path.join(isolatedDir, "AGENTS.md"), "utf8")).toBe(
      "Always reply in Chinese.\n",
    );

    // auth.json stays strictly isolated and config.toml points at our gateway
    expect(existsSync(path.join(isolatedDir, "auth.json"))).toBe(false);
    expect(readFileSync(path.join(isolatedDir, "config.toml"), "utf8")).toContain(
      "requires_openai_auth = false",
    );

    // Re-running is idempotent and picks up updated AGENTS.md
    writeFileSync(path.join(fakeUserCodex, "AGENTS.md"), "Updated rules.\n", "utf8");
    ensureIsolatedCodexHome(
      "agent-skill-test",
      "http://127.0.0.1:18765/s/agent-skill-test/openai/v1",
      "deepseek-reasoner",
      hubDataDir,
      fakeUserCodex,
    );
    expect(readFileSync(path.join(isolatedDir, "AGENTS.md"), "utf8")).toBe("Updated rules.\n");
  });

  it("unwraps Windows npm .cmd shims into direct shell-free executables for ConPTY", () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "cnhub-shim-"));
    cleanups.push(() => rmSync(tmpRoot, { recursive: true, force: true }));

    const binDir = path.join(tmpRoot, "node_modules", ".bin");
    const claudeExe = path.join(
      tmpRoot,
      "node_modules",
      "@anthropic-ai",
      "claude-code",
      "bin",
      "claude.exe",
    );
    const codexJs = path.join(tmpRoot, "node_modules", "@openai", "codex", "bin", "codex.js");
    const fakeNodeDir = path.join(tmpRoot, "node-bin");
    const fakeNodeExe = path.join(fakeNodeDir, process.platform === "win32" ? "node.exe" : "node");

    mkdirSync(binDir, { recursive: true });
    mkdirSync(path.dirname(claudeExe), { recursive: true });
    mkdirSync(path.dirname(codexJs), { recursive: true });
    mkdirSync(fakeNodeDir, { recursive: true });

    writeFileSync(claudeExe, "", "utf8");
    writeFileSync(codexJs, "console.log('codex');", "utf8");
    writeFileSync(fakeNodeExe, "", "utf8");

    const claudeCmd = path.join(binDir, "claude.cmd");
    writeFileSync(
      claudeCmd,
      '@ECHO off\r\n"%dp0%\\..\\@anthropic-ai\\claude-code\\bin\\claude.exe" %*\r\n',
      "utf8",
    );
    const codexCmd = path.join(binDir, "codex.cmd");
    writeFileSync(
      codexCmd,
      '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (SET "_prog=%dp0%\\node.exe")\r\n"%_prog%" "%dp0%\\..\\@openai\\codex\\bin\\codex.js" %*\r\n',
      "utf8",
    );

    // Claude shim unwraps directly to claude.exe (zero cmd.exe!)
    expect(resolveDirectExecutable(claudeCmd, fakeNodeDir)).toEqual({
      command: claudeExe,
      prefixArgs: [],
    });

    // Codex shim unwraps directly to node.exe + codex.js (zero cmd.exe!)
    expect(resolveDirectExecutable(codexCmd, fakeNodeDir)).toEqual({
      command: fakeNodeExe,
      prefixArgs: [codexJs],
    });

    // Native binary passes through untouched
    expect(resolveDirectExecutable(claudeExe, fakeNodeDir)).toEqual({
      command: claudeExe,
      prefixArgs: [],
    });
  });

  it("bidirectionally syncs Codex rollout files between ~/.codex and isolated CODEX_HOME without touching auth.json", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "cnhub-rollout-sync-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const userCodexHome = path.join(tmpDir, "user-codex");
    const hubDataDir = path.join(tmpDir, "hub-data");
    const officialRolloutRel = path.join(
      "sessions",
      "2026",
      "12",
      "18",
      "rollout-2026-12-18-thread-official.jsonl",
    );
    const officialRolloutPath = path.join(userCodexHome, officialRolloutRel);
    mkdirSync(path.dirname(officialRolloutPath), { recursive: true });
    writeFileSync(officialRolloutPath, '{"type":"session_meta","id":"thread-official"}\n', "utf8");
    writeFileSync(
      path.join(userCodexHome, "auth.json"),
      '{"tokens":{"access_token":"secret-official-token"}}\n',
      "utf8",
    );
    writeFileSync(path.join(userCodexHome, "config.toml"), 'model = "gpt-5.4"\n', "utf8");

    const store = new HubStore(hubDataDir);
    const ds = store.upsertRoute({
      name: "DeepSeek",
      protocol: "openai",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      models: ["deepseek-chat"],
      tierMapping: { opus: "deepseek-chat", sonnet: "deepseek-chat", haiku: "deepseek-chat" },
      apiKey: "sk-ds-rollout",
      enabled: true,
      setActive: true,
    });
    const gateway = new LocalModelGateway(store, 0);
    await gateway.start(0);
    cleanups.push(() => gateway.stop());

    const settings = {
      npmRegistry: "https://registry.npmmirror.com",
      gatewayEnabled: true,
      gatewayPort: gateway.getStatus().port,
      autoInjectGatewayEnv: true,
      autoInjectGlobalMcp: false,
      autoInjectSystemPrompt: false,
      proxyUrl: "",
      noProxy: "127.0.0.1,localhost",
      circuitBreakerThreshold: 3,
      circuitBreakerCooldownSec: 60,
    };

    const makeReq = (routeTarget: string): PluginSessionOpenRequest => ({
      agentId: "agent-codex-switch",
      workspaceId: "w1",
      provider: "codex",
      cwd: tmpDir,
      reason: "refresh",
      purpose: "interactive",
      title: null,
      background: false,
      labels: {},
      metadata: { [COMPOSER_ROUTE_META_KEY]: routeTarget },
      capabilities: { tools: true, disabledTools: [], appendSystemPrompt: true, mcpServers: true },
      tools: [],
      env: {},
      mcpServers: {},
    });

    // Step 1: Switch Official -> Third-Party route: copies official rollout into isolated CODEX_HOME
    const gatewayOpen = applyAgentOpenHook(
      makeReq(`route:${ds.id}::deepseek-chat`),
      store,
      gateway,
      settings,
      undefined,
      { hasOfficialAuth: () => true, hubDataDir, userCodexHome },
    );
    const isolatedHome = gatewayOpen?.env.CODEX_HOME;
    expect(isolatedHome).toBeTruthy();
    expect(readFileSync(path.join(isolatedHome!, officialRolloutRel), "utf8")).toContain(
      "thread-official",
    );
    // auth.json must remain strictly isolated (never copied into isolated CODEX_HOME)
    expect(existsSync(path.join(isolatedHome!, "auth.json"))).toBe(false);

    // Unmodified file must NOT be needlessly re-copied in reverse
    expect(syncCodexSessionRollouts(isolatedHome!, userCodexHome)).toBe(0);

    // Step 2: New rollout written inside isolated CODEX_HOME while using Third-Party route
    const isolatedRolloutRel = path.join(
      "archived_sessions",
      "rollout-2026-12-18-thread-gateway.jsonl.zst",
    );
    const isolatedRolloutPath = path.join(isolatedHome!, isolatedRolloutRel);
    mkdirSync(path.dirname(isolatedRolloutPath), { recursive: true });
    writeFileSync(isolatedRolloutPath, "compressed-rollout-bytes", "utf8");

    // Step 3: Switch Third-Party -> Official Direct: copies new isolated rollout back to ~/.codex
    applyAgentOpenHook(makeReq(ROUTE_TARGET_DIRECT), store, gateway, settings, undefined, {
      hasOfficialAuth: () => true,
      hubDataDir,
      userCodexHome,
    });
    expect(readFileSync(path.join(userCodexHome, isolatedRolloutRel), "utf8")).toBe(
      "compressed-rollout-bytes",
    );
    // Official config.toml and auth.json must stay untouched
    expect(readFileSync(path.join(userCodexHome, "config.toml"), "utf8")).toBe(
      'model = "gpt-5.4"\n',
    );
    expect(readFileSync(path.join(userCodexHome, "auth.json"), "utf8")).toContain(
      "secret-official-token",
    );
  });

  it("inherits Codex plugins, marketplaces, MCP servers, and features into isolated config.toml while stripping official provider/auth sections", () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "cnhub-codex-plugins-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const userCodexHome = path.join(tmpDir, "user-codex");
    const hubDataDir = path.join(tmpDir, "hub-data");
    mkdirSync(path.join(userCodexHome, "plugins", "my-plugin"), { recursive: true });
    mkdirSync(path.join(userCodexHome, "mcp"), { recursive: true });
    mkdirSync(path.join(userCodexHome, "vendor_imports"), { recursive: true });
    writeFileSync(path.join(userCodexHome, "plugins", "my-plugin", "plugin.json"), "{}", "utf8");
    writeFileSync(path.join(userCodexHome, "mcp", "server.json"), "{}", "utf8");
    writeFileSync(path.join(userCodexHome, "vendor_imports", "bundle.json"), "{}", "utf8");
    writeFileSync(path.join(userCodexHome, "auth.json"), '{"secret":"official"}\n', "utf8");

    const userToml = [
      'model = "gpt-5.4"',
      'model_provider = "openai"',
      "",
      "[model_providers.openai]",
      'base_url = "https://api.openai.com/v1"',
      "",
      "[profiles.official]",
      'model = "o3"',
      "",
      "[marketplaces.openai-bundled]",
      'source = "builtin"',
      "",
      '[plugins."documents@openai-primary-runtime"]',
      "enabled = true",
      "",
      "[features]",
      "multi_agent = true",
      "",
      "[mcp_servers.node_repl]",
      'command = "node"',
      "args = [",
      '  "--experimental-vm-modules",',
      '  "repl.mjs"',
      "]",
      "",
      "[[skills.config]]",
      'path = "D:/skills/demo"',
      "enabled = true",
      "",
      "[projects.'D:\\CODEX\\draw']",
      'trust_level = "trusted"',
      "",
    ].join("\n");
    writeFileSync(path.join(userCodexHome, "config.toml"), userToml, "utf8");

    const extracted = extractInheritableCodexConfigSections(userToml);
    expect(extracted).toContain('[plugins."documents@openai-primary-runtime"]');
    expect(extracted).toContain("[marketplaces.openai-bundled]");
    expect(extracted).toContain("[mcp_servers.node_repl]");
    expect(extracted).toContain('"--experimental-vm-modules"');
    expect(extracted).toContain("[features]");
    expect(extracted).toContain("[[skills.config]]");
    expect(extracted).toContain("[projects.'D:\\CODEX\\draw']");
    expect(extracted).not.toContain("[model_providers.openai]");
    expect(extracted).not.toContain("[profiles.official]");
    expect(extracted).not.toContain('model_provider = "openai"');

    const isolatedDir = ensureIsolatedCodexHome(
      "agent-plugin-inherit",
      "http://127.0.0.1:18765/s/agent-plugin-inherit/openai/v1",
      "deepseek-chat",
      hubDataDir,
      userCodexHome,
    );
    const isolatedToml = readFileSync(path.join(isolatedDir, "config.toml"), "utf8");
    expect(isolatedToml).toContain('model_provider = "cn_hub"');
    expect(isolatedToml).toContain("[model_providers.cn_hub]");
    expect(isolatedToml).toContain('[plugins."documents@openai-primary-runtime"]');
    expect(isolatedToml).toContain("[mcp_servers.node_repl]");
    expect(isolatedToml).not.toContain("[model_providers.openai]");
    expect(existsSync(path.join(isolatedDir, "auth.json"))).toBe(false);
    expect(existsSync(path.join(isolatedDir, "plugins", "my-plugin", "plugin.json"))).toBe(true);
    expect(existsSync(path.join(isolatedDir, "mcp", "server.json"))).toBe(true);
    expect(existsSync(path.join(isolatedDir, "vendor_imports", "bundle.json"))).toBe(true);
  });

  it("compares semver, fetches latest CLI version from domestic registry, and skips auto-update while engine has active running agents", async () => {
    expect(compareSemver("0.115.0", "0.114.9")).toBe(1);
    expect(compareSemver("v1.2.3", "1.2.3")).toBe(0);
    expect(compareSemver("1.2.3", "1.2.3-beta.1")).toBe(1);
    expect(compareSemver("1.2.0", "1.3.0")).toBe(-1);

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/@openai/codex/latest")) {
        return new Response(JSON.stringify({ version: "0.120.0" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const fetched = await fetchLatestNpmVersion("@openai/codex", "https://registry.npmmirror.com", {
      fetchFn: mockFetch,
    });
    expect(fetched).toBe("0.120.0");

    const manager = new EngineManager();
    cleanups.push(() => manager.dispose());

    let agentRunning = true;
    const installCalls: string[] = [];
    const fakePaseo = {
      providers: {
        listAvailable: async () => ({ providers: [] }),
        refresh: async () => undefined,
      },
      config: {
        get: async () => ({ config: { providers: {} } }),
        patch: async () => undefined,
      },
      agents: {
        list: async () => ({
          entries: [
            {
              agent: {
                id: "ag-1",
                provider: "codex",
                status: agentRunning ? "running" : "idle",
                archivedAt: null,
              },
            },
          ],
        }),
      },
    } as unknown as PaseoApi;

    // Stub detectEngine & installEngine so the test is 100% hermetic across machines
    (
      manager as unknown as {
        detectEngine: (item: { id: string }) => Promise<unknown>;
        installEngine: EngineManager["installEngine"];
      }
    ).detectEngine = async (item) =>
      item.id === "codex"
        ? {
            checkedAt: Date.now(),
            installed: true,
            installSource: "managed",
            binaryPath: "C:\\fake\\codex.cmd",
            version: "0.115.0",
            authStatus: "logged_in",
            authSummary: null,
          }
        : {
            checkedAt: Date.now(),
            installed: false,
            installSource: "none",
            binaryPath: null,
            version: null,
            authStatus: "unknown",
            authSummary: null,
          };
    (manager as unknown as { installEngine: EngineManager["installEngine"] }).installEngine =
      async (_paseo, engineId) => {
        installCalls.push(engineId);
        return {
          ok: true,
          engineId,
          binaryPath: "C:\\fake\\codex.cmd",
          version: "0.120.0",
          message: "updated",
        };
      };

    // Pass 1: Codex has an active running agent -> MUST skip safely without interrupting!
    const busyRun = await manager.runAutoUpdateCycle(fakePaseo, {
      registry: "https://registry.npmmirror.com",
      minIntervalMs: 0,
      fetchFn: mockFetch,
    });
    expect(busyRun.ran).toBe(true);
    expect(busyRun.skipped).toEqual(["codex"]);
    expect(busyRun.updated).toEqual([]);
    expect(installCalls).toEqual([]);

    // Pass 2: Agent is now idle -> auto-updates cleanly!
    agentRunning = false;
    const idleRun = await manager.runAutoUpdateCycle(fakePaseo, {
      registry: "https://registry.npmmirror.com",
      minIntervalMs: 0,
      fetchFn: mockFetch,
    });
    expect(idleRun.ran).toBe(true);
    expect(idleRun.skipped).toEqual([]);
    expect(idleRun.updated).toEqual(["codex"]);
    expect(installCalls).toEqual(["codex"]);
  });
});
