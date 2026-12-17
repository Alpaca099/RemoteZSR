import { expect, test } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { AgentManager } from "./agent-manager.js";
import { startAgentRun } from "./agent-prompt.js";
import { AgentStorage } from "./agent-storage.js";
import {
  isMissingCodexRolloutMessage,
  isMissingProviderRolloutError,
  MissingProviderRolloutError,
} from "./stale-provider-session-error.js";
import { renderProviderPromptText } from "./provider-switch/index.js";
import type {
  AgentClient,
  AgentPersistenceHandle,
  AgentPromptInput,
  AgentRunResult,
  AgentSession,
  AgentStreamEvent,
} from "./agent-sdk-types.js";

const TEST_CAPABILITIES = {
  supportsStreaming: true,
  supportsSessionPersistence: true,
  supportsSessionListing: true,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoningStream: false,
  supportsToolInvocations: false,
} as const;

class FakeRecoverableCodexSession implements AgentSession {
  readonly provider = "codex" as const;
  readonly capabilities = TEST_CAPABILITIES;
  readonly receivedPrompts: AgentPromptInput[] = [];
  private readonly subscribers = new Set<(event: AgentStreamEvent) => void>();
  private turnCounter = 0;
  private threadId: string | null;

  constructor(
    readonly id: string,
    private readonly options: {
      initialThreadId?: string | null;
      assignedThreadIdOnTurn?: string;
      failTurnWithMissingRollout?: boolean;
      replyText?: string;
    } = {},
  ) {
    this.threadId = options.initialThreadId ?? null;
  }

  async run(): Promise<AgentRunResult> {
    return { sessionId: this.id, finalText: "", timeline: [] };
  }

  async startTurn(prompt: AgentPromptInput): Promise<{ turnId: string }> {
    this.receivedPrompts.push(prompt);
    if (this.options.failTurnWithMissingRollout) {
      const deadId = this.threadId ?? this.id;
      throw new MissingProviderRolloutError(
        deadId,
        `Failed to resume Codex thread ${deadId}: no rollout found for thread id ${deadId}`,
      );
    }
    if (!this.threadId) {
      this.threadId = this.options.assignedThreadIdOnTurn ?? `thread-${this.id}`;
    }
    this.turnCounter += 1;
    const turnId = `turn-${this.id}-${this.turnCounter}`;
    const reply = this.options.replyText ?? `reply-${this.turnCounter}`;
    queueMicrotask(() => {
      this.emit({ type: "turn_started", provider: this.provider, turnId });
      this.emit({
        type: "timeline",
        provider: this.provider,
        turnId,
        item: { type: "assistant_message", text: reply },
      });
      this.emit({ type: "turn_completed", provider: this.provider, turnId });
    });
    return { turnId };
  }

  subscribe(callback: (event: AgentStreamEvent) => void): () => void {
    this.subscribers.add(callback);
    return () => {
      this.subscribers.delete(callback);
    };
  }

  private emit(event: AgentStreamEvent): void {
    for (const callback of this.subscribers) {
      callback(event);
    }
  }

  async *streamHistory(): AsyncGenerator<AgentStreamEvent> {}

  async getRuntimeInfo() {
    return {
      provider: this.provider,
      sessionId: this.threadId,
      model: "deepseek-chat",
      modeId: null,
    };
  }

  async getAvailableModes() {
    return [];
  }

  async getCurrentMode() {
    return null;
  }

  async setMode(): Promise<void> {}

  getPendingPermissions() {
    return [];
  }

  async respondToPermission(): Promise<void> {}

  describePersistence(): AgentPersistenceHandle | null {
    return this.threadId ? { provider: this.provider, sessionId: this.threadId } : null;
  }

  async interrupt(): Promise<void> {}

  async close(): Promise<void> {}
}

class FakeRecoverableCodexClient implements AgentClient {
  readonly provider = "codex" as const;
  readonly capabilities = TEST_CAPABILITIES;
  readonly createdSessions: FakeRecoverableCodexSession[] = [];
  readonly resumedSessions: FakeRecoverableCodexSession[] = [];
  resumeFailureMode: "none" | "lazy-turn" | "eager-resume" = "none";

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async createSession(): Promise<AgentSession> {
    const index = this.createdSessions.length + 1;
    const session = new FakeRecoverableCodexSession(`fresh-${index}`, {
      initialThreadId: null,
      assignedThreadIdOnTurn: `thread-fresh-${index}`,
      replyText: `recovered-reply-${index}`,
    });
    this.createdSessions.push(session);
    return session;
  }

  async fetchCatalog() {
    return { models: [], modes: [] };
  }

  async resumeSession(handle: AgentPersistenceHandle): Promise<AgentSession> {
    if (this.resumeFailureMode === "eager-resume") {
      throw new MissingProviderRolloutError(
        handle.sessionId,
        `Failed to resume Codex thread ${handle.sessionId}: no rollout found for thread id ${handle.sessionId}`,
      );
    }
    const index = this.resumedSessions.length + 1;
    const session = new FakeRecoverableCodexSession(`resumed-${index}`, {
      initialThreadId: handle.sessionId,
      failTurnWithMissingRollout: this.resumeFailureMode === "lazy-turn",
      replyText: `resumed-reply-${index}`,
    });
    this.resumedSessions.push(session);
    return session;
  }
}

async function waitForIdle(agentManager: AgentManager, agentId: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const snapshot = agentManager.getAgent(agentId);
    if (snapshot?.lifecycle === "idle" && !agentManager.hasInFlightRun(agentId)) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for agent ${agentId} to settle`);
}

test("classifies Codex missing rollout errors cleanly", () => {
  expect(
    isMissingCodexRolloutMessage(
      "no rollout found for thread id 01a27e0f-dd0d-7ef1-8ffc-1d0c7d64d0f5",
    ),
  ).toBe(true);
  expect(isMissingCodexRolloutMessage("unexpected status 401 Unauthorized")).toBe(false);
  const err = new MissingProviderRolloutError("tid-1", "Failed to resume Codex thread tid-1");
  expect(isMissingProviderRolloutError(err)).toBe(true);
  expect(isMissingProviderRolloutError(new Error("other"))).toBe(false);
});

test("startAgentRun recovers transparently from lazy missing rollout while preserving timeline and injecting history handoff", async () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "missing-rollout-start-"));
  const workdir = join(tmpRoot, "work");
  mkdirSync(workdir, { recursive: true });
  const storageDir = join(tmpRoot, "agents");
  const logger = createTestLogger();
  const storage = new AgentStorage(storageDir, logger);
  await storage.initialize();

  const client = new FakeRecoverableCodexClient();
  const agentManager = new AgentManager({
    clients: { codex: client },
    registry: storage,
    logger,
  });

  let createdId: string | null = null;
  try {
    // Turn 1: establish a normal conversation and persist history + thread handle
    const created = await agentManager.createAgent(
      { provider: "codex", cwd: workdir },
      undefined,
      {},
    );
    createdId = created.id;
    const turn1 = await agentManager.runAgent(created.id, "记住我的暗号是：火星橘子", {
      clientMessageId: "msg-turn-1",
    });
    expect(turn1.finalText).toBe("recovered-reply-1");
    await storage.flush();
    const persistedBefore = await storage.get(created.id);
    expect(persistedBefore?.persistence?.sessionId).toBe("thread-fresh-1");

    // Simulate daemon restart / route switch where the old rollout file is now missing on resume
    await agentManager.closeAgent(created.id);
    client.resumeFailureMode = "lazy-turn";
    await agentManager.resumeAgentFromPersistence(
      persistedBefore!.persistence!,
      { provider: "codex", cwd: workdir },
      created.id,
      undefined,
      { purpose: "interactive" },
    );

    const turnFailedEvents: AgentStreamEvent[] = [];
    const unsub = agentManager.subscribe((event) => {
      if (event.type === "agent_stream" && event.event.type === "turn_failed") {
        turnFailedEvents.push(event.event);
      }
    });

    // Turn 2 via startAgentRun (exact interactive send path)
    const dispatch = await startAgentRun(
      agentManager,
      created.id,
      "我刚才说的暗号是什么？",
      logger,
      { runOptions: { clientMessageId: "msg-turn-2" } },
    );
    expect(dispatch.disposition).toBe("turn_started");
    if (dispatch.disposition === "turn_started") {
      await dispatch.started;
    }
    await waitForIdle(agentManager, created.id);
    unsub();

    // Zero turn_failed errors surfaced to UI!
    expect(turnFailedEvents).toEqual([]);

    // Fresh session was created and received the prior AgentTimeline handoff context!
    expect(client.createdSessions).toHaveLength(2);
    const recoveredSession = client.createdSessions[1]!;
    expect(recoveredSession.receivedPrompts).toHaveLength(1);
    const recoveredPromptText = renderProviderPromptText(recoveredSession.receivedPrompts[0]!);
    expect(recoveredPromptText).toContain("<chat-history-summary>");
    expect(recoveredPromptText).toContain("reconnecting to a fresh codex session");
    expect(recoveredPromptText).toContain("记住我的暗号是：火星橘子");
    expect(recoveredPromptText).toContain("recovered-reply-1");
    expect(recoveredPromptText).toContain("我刚才说的暗号是什么？");

    // Full UI timeline history is preserved across recovery!
    const items = await agentManager.getTimeline(created.id);
    const userTexts = items.filter((item) => item.type === "user_message").map((item) => item.text);
    const assistantTexts = items
      .filter((item) => item.type === "assistant_message")
      .map((item) => item.text);
    expect(userTexts).toEqual(["记住我的暗号是：火星橘子", "我刚才说的暗号是什么？"]);
    expect(assistantTexts).toEqual(["recovered-reply-1", "recovered-reply-2"]);

    // Turn 3 must NOT re-attach the one-shot recovery handoff
    const turn3 = await agentManager.runAgent(created.id, "好的继续");
    expect(turn3.finalText).toBe("recovered-reply-2");
    expect(recoveredSession.receivedPrompts).toHaveLength(2);
    expect(renderProviderPromptText(recoveredSession.receivedPrompts[1]!)).not.toContain(
      "<chat-history-summary>",
    );

    // Persisted handle now points at the new healthy thread id
    await storage.flush();
    const persistedAfter = await storage.get(created.id);
    expect(persistedAfter?.persistence?.sessionId).toBe("thread-fresh-2");
  } finally {
    if (createdId) {
      await agentManager.closeAgent(createdId).catch(() => undefined);
    }
    await storage.flush();
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("resumeAgentFromPersistence recovers when provider eagerly throws MissingProviderRolloutError", async () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "missing-rollout-eager-"));
  const workdir = join(tmpRoot, "work");
  mkdirSync(workdir, { recursive: true });
  const storageDir = join(tmpRoot, "agents");
  const logger = createTestLogger();
  const storage = new AgentStorage(storageDir, logger);
  await storage.initialize();

  const client = new FakeRecoverableCodexClient();
  const agentManager = new AgentManager({
    clients: { codex: client },
    registry: storage,
    logger,
  });

  let createdId: string | null = null;
  try {
    const created = await agentManager.createAgent(
      { provider: "codex", cwd: workdir },
      undefined,
      {},
    );
    createdId = created.id;
    await agentManager.runAgent(created.id, "历史消息一", { clientMessageId: "msg-eager-1" });
    await storage.flush();
    const persistedBefore = await storage.get(created.id);
    await agentManager.closeAgent(created.id);

    client.resumeFailureMode = "eager-resume";
    await agentManager.resumeAgentFromPersistence(
      persistedBefore!.persistence!,
      { provider: "codex", cwd: workdir },
      created.id,
      undefined,
      { purpose: "interactive" },
    );

    // Dead thread handle is cleared on disk until the new session establishes one
    await storage.flush();
    const persistedMid = await storage.get(created.id);
    expect(persistedMid?.persistence ?? null).toBeNull();

    // Next turn succeeds via runAgent and automatically carries the timeline handoff
    const next = await agentManager.runAgent(created.id, "接着聊");
    expect(next.finalText).toBe("recovered-reply-2");
    const recoveredSession = client.createdSessions[1]!;
    const promptText = renderProviderPromptText(recoveredSession.receivedPrompts[0]!);
    expect(promptText).toContain("<chat-history-summary>");
    expect(promptText).toContain("历史消息一");
    expect(promptText).toContain("接着聊");
  } finally {
    if (createdId) {
      await agentManager.closeAgent(createdId).catch(() => undefined);
    }
    await storage.flush();
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("runAgent recovers transparently from lazy missing rollout with timeline handoff", async () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "missing-rollout-run-"));
  const workdir = join(tmpRoot, "work");
  mkdirSync(workdir, { recursive: true });
  const storageDir = join(tmpRoot, "agents");
  const logger = createTestLogger();
  const storage = new AgentStorage(storageDir, logger);
  await storage.initialize();

  const client = new FakeRecoverableCodexClient();
  const agentManager = new AgentManager({
    clients: { codex: client },
    registry: storage,
    logger,
  });

  let createdId: string | null = null;
  try {
    const created = await agentManager.createAgent(
      { provider: "codex", cwd: workdir },
      undefined,
      {},
    );
    createdId = created.id;
    await agentManager.runAgent(created.id, "项目代号叫小青龙", { clientMessageId: "msg-run-1" });
    await storage.flush();
    const persistedBefore = await storage.get(created.id);
    await agentManager.closeAgent(created.id);

    client.resumeFailureMode = "lazy-turn";
    await agentManager.resumeAgentFromPersistence(
      persistedBefore!.persistence!,
      { provider: "codex", cwd: workdir },
      created.id,
      undefined,
      { purpose: "interactive" },
    );

    const recovered = await agentManager.runAgent(created.id, "我刚说的代号是什么？");
    expect(recovered.finalText).toBe("recovered-reply-2");
    const recoveredSession = client.createdSessions[1]!;
    const promptText = renderProviderPromptText(recoveredSession.receivedPrompts[0]!);
    expect(promptText).toContain("<chat-history-summary>");
    expect(promptText).toContain("项目代号叫小青龙");
    expect(promptText).toContain("我刚说的代号是什么？");
  } finally {
    if (createdId) {
      await agentManager.closeAgent(createdId).catch(() => undefined);
    }
    await storage.flush();
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});
