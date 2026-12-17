import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { PaseoApi } from "@getpaseo/plugin/server";
import { afterEach, describe, expect, it } from "vitest";
import { COMPOSER_ROUTE_META_KEY, ROUTE_TARGET_DIRECT } from "../shared/contracts.js";
import type { RuntimeHubSettings } from "./config-sync.js";
import { EngineManager } from "./engine-manager.js";
import { classifyFriendlyError } from "./error-advisor.js";
import { LocalModelGateway } from "./gateway.js";
import { buildQrMatrix, MobileBridgeServer } from "./mobile-bridge.js";
import { HubStore } from "./store.js";

const requireFromHere = createRequire(import.meta.url);
const { WebSocket } = requireFromHere("ws") as {
  WebSocket: new (url: string) => {
    readyState: number;
    send(data: string): void;
    close(): void;
    on(event: string, cb: (...args: unknown[]) => void): void;
  };
};

function createMockPaseo(): {
  paseo: PaseoApi;
  sentPrompts: string[];
  permissionResponses: Array<{ requestId: string; response: unknown }>;
  metadataUpdates: Array<Record<string, unknown>>;
} {
  const sentPrompts: string[] = [];
  const permissionResponses: Array<{ requestId: string; response: unknown }> = [];
  const metadataUpdates: Array<Record<string, unknown>> = [];

  const mockAgent = {
    id: "agent_test_1",
    workspaceId: "ws_1",
    title: "测试对话",
    provider: "claude",
    model: "claude-sonnet-4-6",
    status: "idle",
    cwd: "D:\\demo",
    metadata: { [COMPOSER_ROUTE_META_KEY]: ROUTE_TARGET_DIRECT },
    pendingPermissions: [],
    createdAt: "2026-12-16T10:00:00.000Z",
    updatedAt: "2026-12-16T10:05:00.000Z",
  };

  const mockHandle = {
    id: mockAgent.id,
    current: () => mockAgent,
    refresh: async () => ({ agent: mockAgent }),
    reload: async () => ({ agent: mockAgent }),
    send: async (text: string) => {
      sentPrompts.push(text);
    },
    setMetadata: async (patch: Record<string, unknown>) => {
      metadataUpdates.push(patch);
      mockAgent.metadata = { ...mockAgent.metadata, ...patch };
    },
    setOptions: async () => undefined,
    respondToPermission: async (opts: { requestId: string; response: unknown }) => {
      permissionResponses.push(opts);
    },
    archive: async () => ({ archivedAt: new Date().toISOString() }),
    subscribe: () => () => undefined,
    timeline: {
      refetch: async () => ({
        entries: [
          {
            seq: 1,
            timestamp: "2026-12-16T10:01:00.000Z",
            item: { type: "user_message", messageId: "m1", text: "你好 LMP" },
          },
          {
            seq: 2,
            timestamp: "2026-12-16T10:01:02.000Z",
            item: { type: "assistant_message", messageId: "m2", text: "你好，已通过小程序连接！" },
          },
        ],
      }),
      subscribe: () => {
        const unsub = () => undefined;
        return unsub;
      },
    },
  };

  const paseo = {
    workspaces: {
      list: async () => ({
        entries: [
          {
            id: "ws_1",
            name: "demo-repo",
            title: "Demo Repo",
            workspaceDirectory: "D:\\demo",
            branch: "main",
            status: "ready",
          },
        ],
      }),
      ref: () => ({
        refresh: async () => ({ id: "ws_1", workspaceDirectory: "D:\\demo" }),
        agents: {
          create: async () => mockHandle,
        },
      }),
    },
    agents: {
      list: async () => ({ entries: [{ agent: mockAgent }] }),
      create: async () => mockHandle,
      ref: () => mockHandle,
    },
    providers: {
      snapshot: async () => ({
        entries: [
          {
            provider: "claude",
            models: [{ id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" }],
          },
        ],
      }),
      listAvailable: async () => ({ providers: [] }),
    },
    config: {
      get: async () => ({ providers: {} }),
      update: async () => ({ providers: {} }),
    },
  } as unknown as PaseoApi;

  return { paseo, sentPrompts, permissionResponses, metadataUpdates };
}

describe("MobileBridgeServer + QR matrix + Relay Adapter", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it("generates a valid square QR matrix for lmp:// pairing URLs", () => {
    const qr = buildQrMatrix(
      "lmp://connect?url=http%3A%2F%2F192.168.1.8%3A18766&token=lmp_abc123&name=MyPC",
    );
    expect(qr.qrSize).toBeGreaterThanOrEqual(21);
    expect(qr.qrRows).toHaveLength(qr.qrSize);
    for (const row of qr.qrRows) {
      expect(row).toHaveLength(qr.qrSize);
      expect(/^[01]+$/.test(row)).toBe(true);
    }
  });

  it("enforces Bearer auth, serves REST chat/routes APIs, supports WS ping & token rotation", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmp-mobile-bridge-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const store = new HubStore(tmpDir);
    const gateway = new LocalModelGateway(store, 0);
    const engineManager = new EngineManager(tmpDir);
    const { paseo, sentPrompts, permissionResponses } = createMockPaseo();

    const settings: RuntimeHubSettings = {
      npmRegistry: "https://registry.npmmirror.com",
      gatewayEnabled: true,
      gatewayPort: 18765,
      autoInjectGatewayEnv: true,
      autoInjectGlobalMcp: true,
      autoInjectSystemPrompt: true,
      proxyUrl: "",
      noProxy: "127.0.0.1,localhost,::1",
      circuitBreakerThreshold: 3,
      circuitBreakerCooldownSec: 60,
      mobileBridgeEnabled: true,
      mobileBridgePort: 0,
      mobileRelayMode: "lan_direct",
      mobilePublicUrl: "",
      mobileRelayServerUrl: "",
    };

    const bridge = new MobileBridgeServer({
      store,
      gateway,
      engineManager,
      getPaseo: () => paseo,
      getSettings: () => settings,
      syncAgentRoute: async (_p, _id, _prov, target) => ({
        ok: true,
        action: "hot_switched",
        message: `switched:${target}`,
      }),
      recoverAgent: async (_p, _id, target, resend) => ({
        ok: true,
        action: "reloaded",
        routeTarget: target ?? "route:ds::deepseek-chat",
        resentText: resend ? "重试消息" : null,
        message: "已自动切换至 DeepSeek 并重试",
      }),
    });

    await bridge.start(0);
    cleanups.push(async () => {
      await bridge.stop();
      engineManager.dispose();
    });

    const status = bridge.getStatus();
    expect(status.running).toBe(true);
    expect(status.port).toBeGreaterThan(0);
    expect(status.qrSize).toBeGreaterThanOrEqual(21);
    expect(status.relayMode).toBe("lan_direct");

    const base = `http://127.0.0.1:${status.port}`;
    const token = status.tokenFull;
    const authHeaders = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    };

    // 1. /health is public & leaks no token
    const healthRes = await fetch(`${base}/health`);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as Record<string, unknown>;
    expect(healthJson.shortName).toBe("LMP");
    expect(JSON.stringify(healthJson)).not.toContain(token);

    // 2. Unauthorized /api/ping -> 401
    const unauthRes = await fetch(`${base}/api/ping`);
    expect(unauthRes.status).toBe(401);
    const wrongRes = await fetch(`${base}/api/ping`, {
      headers: { authorization: "Bearer lmp_wrong" },
    });
    expect(wrongRes.status).toBe(401);

    // 3. Authorized /api/ping -> 200
    const pingRes = await fetch(`${base}/api/ping`, { headers: authHeaders });
    expect(pingRes.status).toBe(200);
    const pingJson = (await pingRes.json()) as Record<string, unknown>;
    expect(pingJson.ok).toBe(true);
    expect(pingJson.daemonConnected).toBe(true);

    // 4. Workspaces, Agents, Timeline, Prompt, Permission, Model switch
    const wsRes = await fetch(`${base}/api/workspaces`, { headers: authHeaders });
    expect(wsRes.status).toBe(200);
    const wsJson = (await wsRes.json()) as { workspaces: Array<{ id: string }> };
    expect(wsJson.workspaces[0]?.id).toBe("ws_1");

    const timelineRes = await fetch(`${base}/api/agents/agent_test_1/timeline`, {
      headers: authHeaders,
    });
    expect(timelineRes.status).toBe(200);
    const timelineJson = (await timelineRes.json()) as { items: Array<{ text: string }> };
    expect(timelineJson.items).toHaveLength(2);
    expect(timelineJson.items[0]?.text).toBe("你好 LMP");

    const promptRes = await fetch(`${base}/api/agents/agent_test_1/prompt`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ text: "来自微信小程序的测试消息" }),
    });
    expect(promptRes.status).toBe(200);
    expect(sentPrompts).toEqual(["来自微信小程序的测试消息"]);

    const permRes = await fetch(`${base}/api/agents/agent_test_1/permissions/req_42`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ behavior: "allow" }),
    });
    expect(permRes.status).toBe(200);
    expect(permissionResponses).toHaveLength(1);
    expect(permissionResponses[0]?.requestId).toBe("req_42");

    // 4b. One-tap recovery endpoint + error advisor classification
    const recoverRes = await fetch(`${base}/api/agents/agent_test_1/recover`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ routeTarget: "route:ds::deepseek-chat", resendLastPrompt: true }),
    });
    expect(recoverRes.status).toBe(200);
    const recoverJson = (await recoverRes.json()) as { ok: boolean; resentText: string | null };
    expect(recoverJson.ok).toBe(true);
    expect(recoverJson.resentText).toBe("重试消息");

    const advice = classifyFriendlyError(
      "[System Error] unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses",
      {
        provider: "codex",
        routeTarget: null,
        fallbackRoute: { id: "r1", name: "DeepSeek 官方", model: "deepseek-chat" },
      },
    );
    expect(advice.code).toBe("auth_missing_official");
    expect(advice.actions[0]?.id).toBe("switch_route_retry");
    expect(advice.actions[0]?.routeTarget).toBe("route:r1::deepseek-chat");

    // 5. Routes CRUD via Mobile Bridge
    const createRouteRes = await fetch(`${base}/api/hub/routes`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "DeepSeek 测试",
        protocol: "openai",
        sourceCategory: "vendor",
        baseUrl: "https://api.deepseek.com/v1",
        model: "deepseek-chat",
        models: ["deepseek-chat", "deepseek-reasoner"],
        apiKey: "sk-test-123456",
        setActive: true,
      }),
    });
    expect(createRouteRes.status).toBe(200);
    const created = (await createRouteRes.json()) as { route: { id: string } };
    expect(created.route.id).toBeTruthy();

    const delRouteRes = await fetch(`${base}/api/hub/routes/${created.route.id}`, {
      method: "DELETE",
      headers: authHeaders,
    });
    expect(delRouteRes.status).toBe(200);

    // 6. WebSocket handshake, hello + ping/pong
    const wsClient = new WebSocket(
      `ws://127.0.0.1:${status.port}/ws?token=${encodeURIComponent(token)}`,
    );
    const received: Array<Record<string, unknown>> = [];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("WS timeout")), 3000);
      wsClient.on("message", (raw: unknown) => {
        const msg = JSON.parse(String(raw)) as Record<string, unknown>;
        received.push(msg);
        if (msg.type === "hello") {
          wsClient.send(JSON.stringify({ type: "ping" }));
        } else if (msg.type === "pong") {
          clearTimeout(timer);
          resolve();
        }
      });
      wsClient.on("error", (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
    expect(received.some((m) => m.type === "hello")).toBe(true);
    expect(received.some((m) => m.type === "pong")).toBe(true);

    // 7. Token rotation kicks existing clients & invalidates old token
    const nextToken = store.rotateMobileBridgeToken();
    expect(nextToken).not.toBe(token);
    bridge.disconnectAllClients();
    wsClient.close();

    const oldTokenRes = await fetch(`${base}/api/ping`, { headers: authHeaders });
    expect(oldTokenRes.status).toBe(401);
    const newTokenRes = await fetch(`${base}/api/ping`, {
      headers: { authorization: `Bearer ${nextToken}` },
    });
    expect(newTokenRes.status).toBe(200);
  });

  it("overrides pairing QR URL when public_reverse_proxy mode has mobilePublicUrl", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmp-mobile-relay-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const store = new HubStore(tmpDir);
    const gateway = new LocalModelGateway(store, 0);
    const engineManager = new EngineManager(tmpDir);

    const settings: RuntimeHubSettings = {
      npmRegistry: "https://registry.npmmirror.com",
      gatewayEnabled: true,
      gatewayPort: 18765,
      autoInjectGatewayEnv: true,
      autoInjectGlobalMcp: true,
      autoInjectSystemPrompt: true,
      proxyUrl: "",
      noProxy: "127.0.0.1,localhost,::1",
      circuitBreakerThreshold: 3,
      circuitBreakerCooldownSec: 60,
      mobileBridgeEnabled: true,
      mobileBridgePort: 0,
      mobileRelayMode: "public_reverse_proxy",
      mobilePublicUrl: "https://lmp.demo-cn.example.com/",
      mobileRelayServerUrl: "",
    };

    const bridge = new MobileBridgeServer({
      store,
      gateway,
      engineManager,
      getPaseo: () => null,
      getSettings: () => settings,
      syncAgentRoute: async () => ({ ok: true, action: "saved_only", message: "ok" }),
    });

    await bridge.start(0);
    cleanups.push(async () => {
      await bridge.stop();
      engineManager.dispose();
    });

    const status = bridge.getStatus();
    expect(status.relayMode).toBe("public_reverse_proxy");
    expect(status.relayConnected).toBe(true);
    expect(status.primaryUrl).toBe("https://lmp.demo-cn.example.com");
    expect(status.wsUrl).toBe("wss://lmp.demo-cn.example.com/ws");
    expect(status.pairingUrl).toContain(encodeURIComponent("https://lmp.demo-cn.example.com"));
  });
});
