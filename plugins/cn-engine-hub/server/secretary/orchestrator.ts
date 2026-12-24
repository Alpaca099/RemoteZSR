import { serverText } from "../i18n.js";
import path from "node:path";
import { defineAgentTool, type AgentToolDefinition, type PaseoApi } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  COMPOSER_ROUTE_META_KEY,
  ENGINE_CATALOG,
  ROUTE_TARGET_AUTO,
  ROUTE_TARGET_DIRECT,
  type EngineId,
  type EngineStatusView,
  type SecretaryReadiness,
} from "../../shared/contracts.js";
import type { EngineManager } from "../engine-manager.js";
import type { HubStore, StoredModelRoute } from "../store.js";
import {
  SecretaryMemoryStore,
  toSecretaryConfigView,
  type SecretaryActionCard,
  type SecretaryConfigView,
  type SecretaryMemoryCategory,
  type SecretaryMemoryItem,
  type SecretaryProfile,
} from "./memory-store.js";
import { resolveCloudSttCredentials } from "./transcribe.js";

export const SECRETARY_META_KEY = "lmp.secretary";
export const SECRETARY_PROMPT_VERSION_META_KEY = "lmp.secretaryPromptVersion";
export const SECRETARY_PROMPT_VERSION = "v2";
const ENGINE_STATUS_CACHE_TTL_MS = 15_000;

export interface SecretaryConversationSummary {
  agentId: string;
  workspaceId: string | null;
  workspaceName: string;
  title: string;
  provider: string;
  model: string | null;
  status: string;
  cwd: string;
  pendingPermissionsCount: number;
  updatedAt: string;
}

export interface SecretaryChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  timestamp: string | null;
}

export interface SecretaryStateSnapshot {
  config: SecretaryConfigView;
  profile: SecretaryProfile;
  memories: SecretaryMemoryItem[];
  readiness: SecretaryReadiness;
  agentId: string | null;
  agentProvider: string | null;
  agentModel: string | null;
  agentStatus: string;
  availableProviders: {
    id: EngineId;
    name: string;
    installed: boolean;
    paseoEnabled: boolean;
    supportsGatewayEnv: boolean;
    authStatus?: "logged_in" | "logged_out" | "unknown";
  }[];
  overview: SecretaryConversationSummary[];
  messages: SecretaryChatMessage[];
  recentActions: SecretaryActionCard[];
  cloudSttReady: boolean;
  cloudSttLabel: string | null;
}

const FALLBACK_MODEL_BY_PROVIDER: Record<string, string> = {
  codex: "gpt-5.4",
  claude: "claude-sonnet-4-6",
  dsh: "deepseek-chat",
  opencode: "deepseek-chat",
  antigravity: "gemini-2.5-pro",
  gemini: "gemini-2.5-pro",
  "qwen-code": "qwen3-coder-plus",
};

const PREFERRED_SECRETARY_ORDER: readonly EngineId[] = [
  "codex",
  "claude",
  "dsh",
  "opencode",
  "antigravity",
  "qwen-code",
  "gemini",
];

function stripInjectedContextWrapper(raw: string): string {
  const marker = "\n---\n用户指令：";
  const idx = raw.indexOf(marker);
  if (idx >= 0) {
    return raw.slice(idx + marker.length).trim();
  }
  return raw.trim();
}

function isAgentNotificationText(text: string): boolean {
  const trimmed = text.trim();
  return (
    trimmed.includes('<paseo-message kind="agent-notification"') ||
    trimmed.startsWith("[Agent finished]") ||
    trimmed.startsWith("[Agent errored]") ||
    trimmed.startsWith("[System notification]")
  );
}

/**
 * Projects raw timeline entries from the secretary agent into clean user/assistant chat messages,
 * stripping dynamic context wrappers and filtering out redundant Paseo `agent-notification` turns
 * (and their echo-only assistant acknowledgements).
 */
export function extractSecretaryChatMessages(entries: readonly unknown[]): SecretaryChatMessage[] {
  const messages: SecretaryChatMessage[] = [];
  let inNotificationTurn = false;

  for (const raw of entries) {
    const row = raw as {
      seq?: number;
      timestamp?: string | null;
      item?: {
        type?: string;
        text?: string;
        name?: string;
        agentMessage?: { source?: { kind?: string } };
      };
    };
    const item = row.item;
    if (!item?.type) continue;

    if (
      item.type === "tool_call" &&
      (item.agentMessage?.source?.kind === "agent-notification" || item.name === "agent_message")
    ) {
      if (item.agentMessage?.source?.kind === "agent-notification") {
        inNotificationTurn = true;
      }
      continue;
    }

    if (item.type === "user_message" && typeof item.text === "string") {
      if (isAgentNotificationText(item.text)) {
        inNotificationTurn = true;
        continue;
      }
      inNotificationTurn = false;
      const display = stripInjectedContextWrapper(item.text);
      if (display) {
        messages.push({
          id: `u_${row.seq ?? messages.length}`,
          role: "user",
          text: display,
          timestamp: row.timestamp ?? null,
        });
      }
      continue;
    }

    if (item.type === "assistant_message" && typeof item.text === "string" && item.text.trim()) {
      if (inNotificationTurn) {
        continue;
      }
      messages.push({
        id: `a_${row.seq ?? messages.length}`,
        role: "assistant",
        text: item.text.trim(),
        timestamp: row.timestamp ?? null,
      });
    }
  }

  return messages;
}

function extractLatestAssistantReply(entries: readonly unknown[], afterSeq: number): string | null {
  const parts: string[] = [];
  for (const raw of entries) {
    const row = raw as {
      seq?: number;
      item?: { type?: string; text?: string };
    };
    if (typeof row.seq === "number" && row.seq <= afterSeq) continue;
    if (row.item?.type === "assistant_message" && typeof row.item.text === "string") {
      const clean = row.item.text.trim();
      if (clean) parts.push(clean);
    }
  }
  if (parts.length === 0) return null;
  return parts.join("\n\n").slice(0, 2000);
}

function getLastTimelineSeq(entries: readonly unknown[]): number {
  let maxSeq = 0;
  for (const raw of entries) {
    const seq = (raw as { seq?: unknown })?.seq;
    if (typeof seq === "number" && seq > maxSeq) {
      maxSeq = seq;
    }
  }
  return maxSeq;
}

function summarizeTimelineEntries(entries: readonly unknown[], maxItems = 24): string {
  const lines: string[] = [];
  for (const raw of entries.slice(-maxItems)) {
    const entry = raw as {
      item?: {
        type?: string;
        text?: string;
        name?: string;
        status?: string;
        error?: string;
      };
    };
    const item = entry?.item;
    if (!item?.type) continue;
    if (item.type === "user_message" && typeof item.text === "string" && item.text.trim()) {
      lines.push(`[用户] ${item.text.trim().slice(0, 420)}`);
    } else if (
      item.type === "assistant_message" &&
      typeof item.text === "string" &&
      item.text.trim()
    ) {
      lines.push(`[助手] ${item.text.trim().slice(0, 680)}`);
    } else if (item.type === "tool_call" && typeof item.name === "string") {
      lines.push(`[工具] ${item.name} (${item.status ?? "done"})`);
    } else if (item.type === "error" && typeof item.error === "string") {
      lines.push(`[报错] ${item.error.slice(0, 260)}`);
    }
  }
  return lines.join("\n");
}

function formatWorkspaceDisplayName(name: string | null | undefined, cwd: string): string {
  if (name?.trim()) return name.trim();
  const base = path.basename(cwd || "");
  return base || "未命名工作区";
}

function hasOfficialCredential(status: EngineStatusView): boolean {
  if (status.authStatus === "logged_in") return true;
  if (status.authStatus === "logged_out") return false;
  return status.paseoStatus === "available";
}

export interface SecretaryReadinessRouteLike {
  id: string;
  name: string;
  baseUrl: string;
  models: readonly string[];
  enabled: boolean;
  apiKey: string;
}

function hasRouteCredential(
  status: EngineStatusView,
  routeTarget: string,
  enabledRoutes: readonly SecretaryReadinessRouteLike[],
): boolean {
  if (!status.supportsGatewayEnv) return false;
  const trimmed = routeTarget.trim() || ROUTE_TARGET_AUTO;
  if (trimmed === ROUTE_TARGET_DIRECT) return false;
  if (trimmed.startsWith("route:")) {
    const payload = trimmed.slice("route:".length);
    const sep = payload.indexOf("::");
    const routeId = sep > 0 ? payload.slice(0, sep) : payload;
    return enabledRoutes.some((r) => r.id === routeId);
  }
  return enabledRoutes.length > 0;
}

function canEngineServeRoute(
  status: EngineStatusView,
  routeTarget: string,
  enabledRoutes: readonly SecretaryReadinessRouteLike[],
): boolean {
  if (!status.installed) return false;
  const trimmed = routeTarget.trim() || ROUTE_TARGET_AUTO;
  if (trimmed === ROUTE_TARGET_DIRECT) {
    return hasOfficialCredential(status);
  }
  if (trimmed.startsWith("route:")) {
    return hasRouteCredential(status, trimmed, enabledRoutes);
  }
  return (
    hasOfficialCredential(status) || hasRouteCredential(status, ROUTE_TARGET_AUTO, enabledRoutes)
  );
}

function makeReadyResult(engineId: EngineId): {
  readiness: SecretaryReadiness;
  selectedEngineId: EngineId;
} {
  return {
    selectedEngineId: engineId,
    readiness: {
      ready: true,
      reasonCode: "ready",
      title: serverText("orch.readyTitle"),
      detail: serverText("orch.readyDetail"),
      suggestion: "",
      recommendedEngineId: engineId,
      installPercent: null,
      canOpenEngines: true,
      canOpenRoutes: true,
    },
  };
}

function evaluateExplicitProviderReadiness(params: {
  provider: EngineId;
  routeTarget: string;
  statuses: readonly EngineStatusView[];
  enabledRoutes: readonly SecretaryReadinessRouteLike[];
}): { readiness: SecretaryReadiness; selectedEngineId: EngineId | null } {
  const { provider, routeTarget, statuses, enabledRoutes } = params;
  const target = statuses.find((s) => s.id === provider);
  const displayName = target?.name ?? provider;

  if (target?.installing) {
    return {
      selectedEngineId: null,
      readiness: {
        ready: false,
        reasonCode: "engine_installing",
        title: serverText("orch.installingTitle", { name: displayName }),
        detail:
          target.progress?.stageLabel || serverText("orch.installingDetail"),
        suggestion: serverText("orch.installingSuggestion"),
        recommendedEngineId: provider,
        installPercent: target.progress?.percent ?? null,
        canOpenEngines: true,
        canOpenRoutes: false,
      },
    };
  }

  if (!target || !target.installed) {
    return {
      selectedEngineId: null,
      readiness: {
        ready: false,
        reasonCode: "selected_engine_not_ready",
        title: serverText("orch.notInstalledTitle", { name: displayName }),
        detail: serverText("orch.notInstalledDetail"),
        suggestion: serverText("orch.notInstalledSuggestion"),
        recommendedEngineId: provider,
        installPercent: null,
        canOpenEngines: true,
        canOpenRoutes: false,
      },
    };
  }

  if (canEngineServeRoute(target, routeTarget, enabledRoutes)) {
    return makeReadyResult(target.id);
  }

  const trimmedRoute = routeTarget.trim() || ROUTE_TARGET_AUTO;
  if (trimmedRoute.startsWith("route:")) {
    return {
      selectedEngineId: null,
      readiness: {
        ready: false,
        reasonCode: "no_credentials",
        title: serverText("orch.routeUnavailableTitle"),
        detail: serverText("orch.routeUnavailableDetail"),
        suggestion: serverText("orch.routeUnavailableSuggestion"),
        recommendedEngineId: provider,
        installPercent: null,
        canOpenEngines: true,
        canOpenRoutes: true,
      },
    };
  }

  if (trimmedRoute === ROUTE_TARGET_DIRECT || !target.supportsGatewayEnv) {
    return {
      selectedEngineId: null,
      readiness: {
        ready: false,
        reasonCode: "no_credentials",
        title: serverText("orch.loginTitle", { name: displayName }),
        detail: serverText("orch.loginDetail", { name: displayName }),
        suggestion: target.supportsGatewayEnv
          ? serverText("orch.loginSuggestion1", { name: displayName })
          : serverText("orch.loginSuggestion2", { name: displayName }),
        recommendedEngineId: provider,
        installPercent: null,
        canOpenEngines: true,
        canOpenRoutes: target.supportsGatewayEnv,
      },
    };
  }

  return {
    selectedEngineId: null,
    readiness: {
      ready: false,
      reasonCode: "no_credentials",
      title: serverText("orch.notLoggedKeyTitle", { name: displayName }),
      detail: serverText("orch.notLoggedKeyDetail", { name: displayName }),
      suggestion: serverText("orch.notLoggedKeySuggestion", { name: displayName }),
      recommendedEngineId: provider,
      installPercent: null,
      canOpenEngines: true,
      canOpenRoutes: true,
    },
  };
}

function findAutoReadyEngine(
  statuses: readonly EngineStatusView[],
  routeTarget: string,
  enabledRoutes: readonly SecretaryReadinessRouteLike[],
): EngineStatusView | null {
  const hasDeepSeekRoute = enabledRoutes.some((r) =>
    `${r.name} ${r.baseUrl} ${r.models.join(" ")}`.toLowerCase().includes("deepseek"),
  );
  const dsh = statuses.find((s) => s.id === "dsh");
  if (
    dsh &&
    dsh.installed &&
    dsh.paseoEnabled &&
    (hasOfficialCredential(dsh) ||
      (hasDeepSeekRoute && canEngineServeRoute(dsh, routeTarget, enabledRoutes)))
  ) {
    return dsh;
  }

  for (const preferred of PREFERRED_SECRETARY_ORDER) {
    const match = statuses.find(
      (s) =>
        s.id === preferred &&
        s.installed &&
        s.paseoEnabled &&
        canEngineServeRoute(s, routeTarget, enabledRoutes),
    );
    if (match) return match;
  }

  return (
    statuses.find((s) => s.installed && canEngineServeRoute(s, routeTarget, enabledRoutes)) ?? null
  );
}

/**
 * Mandatory pre-flight readiness check for Dafeiyu: guarantees at least one installed CLI engine
 * AND valid credentials (official CLI login or enabled API route) before allowing the assistant to run.
 */
export function evaluateSecretaryReadiness(params: {
  config: { provider: EngineId | ""; routeTarget: string };
  statuses: readonly EngineStatusView[];
  enabledRoutes: readonly SecretaryReadinessRouteLike[];
}): { readiness: SecretaryReadiness; selectedEngineId: EngineId | null } {
  const { config, statuses, enabledRoutes } = params;
  if (config.provider) {
    return evaluateExplicitProviderReadiness({
      provider: config.provider,
      routeTarget: config.routeTarget,
      statuses,
      enabledRoutes,
    });
  }

  const readyEngine = findAutoReadyEngine(statuses, config.routeTarget, enabledRoutes);
  if (readyEngine) {
    return makeReadyResult(readyEngine.id);
  }

  const installing = statuses.find((s) => s.installing);
  if (installing) {
    return {
      selectedEngineId: null,
      readiness: {
        ready: false,
        reasonCode: "engine_installing",
        title: serverText("orch.preparingTitle", { name: installing.name }),
        detail:
          installing.progress?.stageLabel ||
          serverText("orch.preparingDetail"),
        suggestion: serverText("orch.preparingSuggestion"),
        recommendedEngineId: installing.id,
        installPercent: installing.progress?.percent ?? null,
        canOpenEngines: true,
        canOpenRoutes: true,
      },
    };
  }

  const installedEngines = statuses.filter((s) => s.installed);
  if (installedEngines.length === 0) {
    return {
      selectedEngineId: null,
      readiness: {
        ready: false,
        reasonCode: "no_engine_installed",
        title: serverText("orch.noEngineTitle"),
        detail:
          serverText("orch.noEngineDetail"),
        suggestion: serverText("orch.noEngineSuggestion"),
        recommendedEngineId: "dsh",
        installPercent: null,
        canOpenEngines: true,
        canOpenRoutes: false,
      },
    };
  }

  const recommended = installedEngines.find((s) => s.id === "dsh") ?? installedEngines[0]!;
  return {
    selectedEngineId: null,
    readiness: {
      ready: false,
      reasonCode: "no_credentials",
      title: serverText("orch.needLoginTitle"),
      detail: serverText("orch.needLoginDetail", { name: recommended.name }),
      suggestion: serverText("orch.needLoginSuggestion", { name: recommended.name }),
      recommendedEngineId: recommended.id,
      installPercent: null,
      canOpenEngines: true,
      canOpenRoutes: true,
    },
  };
}

export class SecretaryOrchestrator {
  readonly memoryStore: SecretaryMemoryStore;
  private readonly hubStore: HubStore;
  private readonly engineManager: EngineManager;
  private cachedEngineStatuses: {
    expiresAt: number;
    items: Awaited<ReturnType<EngineManager["listStatuses"]>>;
  } | null = null;
  private lastReady = false;

  constructor(options: {
    memoryStore: SecretaryMemoryStore;
    hubStore: HubStore;
    engineManager: EngineManager;
  }) {
    this.memoryStore = options.memoryStore;
    this.hubStore = options.hubStore;
    this.engineManager = options.engineManager;
  }

  private async getCachedEngineStatuses(
    paseo: PaseoApi,
    forceFresh = false,
  ): Promise<Awaited<ReturnType<EngineManager["listStatuses"]>>> {
    const now = Date.now();
    if (
      !forceFresh &&
      this.lastReady &&
      this.cachedEngineStatuses &&
      this.cachedEngineStatuses.expiresAt > now
    ) {
      return this.cachedEngineStatuses.items;
    }
    const items = await this.engineManager.listStatuses(paseo, { refreshVersions: false });
    this.cachedEngineStatuses = {
      expiresAt: now + ENGINE_STATUS_CACHE_TTL_MS,
      items,
    };
    return items;
  }

  private getEnabledRoutes(): StoredModelRoute[] {
    return this.hubStore.getOrderedRoutes().filter((r) => r.enabled && r.apiKey.trim().length > 0);
  }

  async checkReadiness(
    paseo: PaseoApi,
    options?: { forceFresh?: boolean },
  ): Promise<{
    readiness: SecretaryReadiness;
    selectedEngineId: EngineId | null;
    statuses: EngineStatusView[];
  }> {
    const config = this.memoryStore.getConfig();
    const statuses = await this.getCachedEngineStatuses(paseo, options?.forceFresh === true);
    const enabledRoutes = this.getEnabledRoutes();
    const evalRes = evaluateSecretaryReadiness({
      config: { provider: config.provider, routeTarget: config.routeTarget },
      statuses,
      enabledRoutes,
    });
    this.lastReady = evalRes.readiness.ready;
    return { ...evalRes, statuses };
  }

  async buildGlobalOverview(paseo: PaseoApi): Promise<SecretaryConversationSummary[]> {
    const [wsRes, agentsRes] = await Promise.all([
      paseo.workspaces.list().catch(() => ({ entries: [] })),
      paseo.agents.list().catch(() => ({ entries: [] })),
    ]);

    const workspaceNameById = new Map<string, string>();
    for (const ws of wsRes.entries) {
      workspaceNameById.set(
        ws.id,
        formatWorkspaceDisplayName(ws.name || ws.projectDisplayName, ws.workspaceDirectory),
      );
    }

    const out: SecretaryConversationSummary[] = [];
    for (const entry of agentsRes.entries) {
      const agent = entry.agent;
      if (agent.archivedAt || agent.background) continue;
      if (agent.metadata?.[SECRETARY_META_KEY] === "true") continue;

      const wsName =
        (agent.workspaceId ? workspaceNameById.get(agent.workspaceId) : undefined) ??
        formatWorkspaceDisplayName(null, agent.cwd);
      out.push({
        agentId: agent.id,
        workspaceId: agent.workspaceId ?? null,
        workspaceName: wsName,
        title: agent.title?.trim() || serverText("orch.unnamedChat"),
        provider: agent.provider,
        model: agent.model ?? agent.runtimeInfo?.model ?? null,
        status: agent.status,
        cwd: agent.cwd,
        pendingPermissionsCount: agent.pendingPermissions?.length ?? 0,
        updatedAt: String(agent.updatedAt ?? agent.createdAt ?? ""),
      });
    }

    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  buildSystemPrompt(): string {
    const config = this.memoryStore.getConfig();
    const profile = this.memoryStore.getProfile();
    const aliases = Object.entries(profile.projectAliases);
    const aliasText =
      aliases.length > 0
        ? aliases.map(([alias, target]) => `- 「${alias}」→ ${target}`).join("\n")
        : "- （暂无自定义项目别称，如用户提到模糊项目名可结合实时对话列表推断并记住）";

    return [
      `你是 Let Me Play (LMP) 的全局 AI 研发秘书「${config.name}」，负责统筹用户的全部项目工作区与所有 CLI 对话。`,
      `称呼用户为「${profile.userName}」；表达风格：${profile.personaStyle}。`,
      `默认分工偏好：写代码/执行优先「${profile.preferredCodingCli || "codex"}」，评审/讨论优先「${profile.preferredReviewCli || "claude"}」。`,
      profile.notes ? `用户长期画像备注：${profile.notes}` : "",
      `项目别称映射：\n${aliasText}`,
      "",
      "工作原则（务必严格遵守）：",
      "1. 【先自然应声，再动手】：当你需要调用工具（向别的对话发消息、查看项目进展、暂停某任务、跨 CLI 交接等）时，先在发起工具调用前用一句简短自然的话回应用户（不要套固定死板模板，按当下语境口语化传达「收到 + 准备怎么做」，例如「明白，我这就去『你好哦』里帮你问问，拿到答复立刻转告你」或「好嘞，先帮你把那个项目暂停下来」），随后再调工具并在拿到结果后直接汇报最终结论。",
      "2. 【只用 secretary_* 工具，严禁底层订阅】：跨对话操作一律只使用 `secretary_overview`、`secretary_inspect_conversation`、`secretary_dispatch_conversation`、`secretary_stop_conversation`、`secretary_handoff_to_cli`。绝对不要调用 `subscribe_agent`、`send_agent_message` 等底层订阅/通知工具，避免产生重复的「运行结束通知」打扰用户。",
      "3. 【高效一步拿回复】：调用 `secretary_dispatch_conversation` 向其他对话提问或下发简短指令时，默认保持 `waitForReply: true`，它会在目标对话结束的一瞬间把最新答复直接返回给你，你拿到后直接向用户转述/总结即可，不要再重复调用 `secretary_inspect_conversation`。如果是耗时较长的编码/重构任务，可将 `waitForReply` 设为 `false`，告知用户已派发后台执行。",
      "4. 【随时暂停/打断其他对话】：当用户让你把某个正在运行的项目或对话暂停、先停一下或打断时，立刻调用 `secretary_stop_conversation`（会中断其当前运行但完整保留上下文历史），并告诉用户已暂停。",
      "5. 【跨 CLI 接力】：当用户让你把某个对话的成果/思路交给另一个 CLI（例如「让 Codex 接着它的思路执行」）时，调用 `secretary_handoff_to_cli`，把上下文摘要与执行指令完整交接给目标 CLI。",
      "6. 【长期记忆】：当用户透露了新的偏好、称呼习惯、项目别称或关键决策时，主动调用 `secretary_remember` 或 `secretary_update_profile` 落盘长期记忆。",
      "7. 【简洁好读】：保持回复精炼、像真人贴身秘书汇报一样直接，除非用户追问细节，不要输出冗长代码块。",
    ]
      .filter(Boolean)
      .join("\n");
  }

  buildDynamicTurnContext(
    userPrompt: string,
    overview: readonly SecretaryConversationSummary[],
  ): string {
    const memories = this.memoryStore.selectRelevantMemories(userPrompt, 10);
    const memoryLines =
      memories.length > 0
        ? memories.map(
            (m) =>
              `- [${m.category}${m.projectTag ? `/${m.projectTag}` : ""}${m.pinned ? "/置顶" : ""}] ${m.content}`,
          )
        : ["- （暂无相关长期记忆）"];

    const convLines =
      overview.length > 0
        ? overview.slice(0, 20).map((c) => {
            const permNote =
              c.pendingPermissionsCount > 0 ? ` | 待审批:${c.pendingPermissionsCount}` : "";
            return `- agentId=${c.agentId} | 项目=${c.workspaceName} | 标题=${c.title} | CLI=${c.provider}${c.model ? `/${c.model}` : ""} | 状态=${c.status}${permNote}`;
          })
        : ["- （当前没有活跃的项目对话）"];

    return [
      "[全局实时态势与长期记忆（系统自动注入，回答时无需复述本段格式）]",
      "相关长期记忆：",
      ...memoryLines,
      "当前电脑上的全部活跃对话：",
      ...convLines,
      "---",
      `用户指令：${userPrompt}`,
    ].join("\n");
  }

  createAgentTools(): AgentToolDefinition[] {
    const overviewTool = defineAgentTool({
      name: "secretary_overview",
      title: "全局对话总览",
      description:
        "刷新并列出用户电脑上全部活跃工作区与对话列表（含 agentId、项目名、标题、CLI、运行状态、待审批数量）。",
      input: z.object({}),
      execute: async (_input, { paseo }) => {
        const items = await this.buildGlobalOverview(paseo);
        if (items.length === 0) {
          return { text: serverText("orch.noActiveChats") };
        }
        const text = items
          .map(
            (c, idx) =>
              `${idx + 1}. [${c.workspaceName}] ${c.title} (agentId=${c.agentId}, CLI=${c.provider}${c.model ? `/${c.model}` : ""}, 状态=${c.status}, 待审批=${c.pendingPermissionsCount}, 目录=${c.cwd})`,
          )
          .join("\n");
        return { text, structuredContent: { conversations: items } };
      },
    });

    const inspectTool = defineAgentTool({
      name: "secretary_inspect_conversation",
      title: "深度查看某个对话进度",
      description:
        "读取指定对话（agentId）最近的聊天记录、工具调用摘要与报错信息，用于向用户总结项目进度。",
      input: z.object({
        agentId: z.string().min(1),
        limit: z.number().int().min(4).max(60).optional(),
      }),
      execute: async ({ agentId, limit }, { paseo }) => {
        const handle = paseo.agents.ref(agentId);
        const refreshed = await handle.refresh().catch(() => null);
        const tl = await handle.timeline.refetch({
          direction: "tail",
          limit: limit ?? 24,
        });
        const digest = summarizeTimelineEntries(tl.entries ?? [], limit ?? 24);
        const title = refreshed?.agent.title?.trim() || agentId;
        const provider = refreshed?.agent.provider ?? null;
        const workspaceId = refreshed?.agent.workspaceId ?? null;
        const status = refreshed?.agent.status ?? "unknown";

        this.memoryStore.recordAction({
          kind: "inspected",
          title: serverText("orch.inspectedTitle", { title }),
          detail: serverText("orch.inspectedDetail", { provider: provider ?? "CLI", status }),
          agentId,
          workspaceId,
          provider,
        });

        return {
          text: [
            `对话：${title} (agentId=${agentId})`,
            `CLI：${provider ?? "未知"} | 状态：${status} | 目录：${refreshed?.agent.cwd ?? "未知"}`,
            `最近记录：\n${digest || "（暂无对话内容）"}`,
          ].join("\n"),
        };
      },
    });

    const dispatchTool = defineAgentTool({
      name: "secretary_dispatch_conversation",
      title: serverText("orch.dispatchToolTitle"),
      description:
        "向已存在的对话（agentId）发送消息。默认 waitForReply=true 会以事件驱动方式立即等待目标回复并直接返回其最新回答（零额外轮询、不产生重复完成通知）；耗时长的编码任务可设 waitForReply=false 后台执行；若需打断目标当前任务改发新指令可设 interrupt=true。",
      input: z.object({
        agentId: z.string().min(1),
        instruction: z.string().min(1),
        waitForReply: z.boolean().optional(),
        waitTimeoutSec: z.number().int().min(3).max(90).optional(),
        interrupt: z.boolean().optional(),
      }),
      execute: async (
        { agentId, instruction, waitForReply, waitTimeoutSec, interrupt },
        { paseo },
      ) => {
        const handle = paseo.agents.ref(agentId);
        const [refreshed, beforeTl] = await Promise.all([
          handle.refresh().catch(() => null),
          handle.timeline.refetch({ direction: "tail", limit: 2 }).catch(() => ({ entries: [] })),
        ]);
        const beforeSeq = getLastTimelineSeq(beforeTl.entries ?? []);

        const activeTurnBehavior = interrupt ? "interrupt" : "queue";
        await handle.send(instruction, { activeTurnBehavior });

        const title = refreshed?.agent.title?.trim() || agentId;
        const provider = refreshed?.agent.provider ?? null;
        const workspaceId = refreshed?.agent.workspaceId ?? null;

        this.memoryStore.recordAction({
          kind: "dispatched",
          title: serverText("orch.dispatchTitleResult", { title }),
          detail: instruction.slice(0, 120),
          agentId,
          workspaceId,
          provider,
        });

        const shouldWait = waitForReply !== false;
        if (!shouldWait) {
          return {
            text: serverText("orch.dispatchBg", {
        title,
        provider: provider ?? "CLI",
        instruction,
      }),
          };
        }

        const timeoutMs = (waitTimeoutSec ?? 35) * 1000;
        let finishedStatus = "unknown";
        let timedOut = false;
        try {
          if (typeof handle.waitForFinish === "function") {
            const waitRes = await handle.waitForFinish(timeoutMs);
            finishedStatus = String(waitRes?.status ?? "idle");
          }
        } catch {
          timedOut = true;
        }

        const afterTl = await handle.timeline
          .refetch({ direction: "tail", limit: 16 })
          .catch(() => ({ entries: [] }));
        const reply = extractLatestAssistantReply(afterTl.entries ?? [], beforeSeq);
        const latestSnapshot = await handle.refresh().catch(() => null);
        const latestStatus = latestSnapshot?.agent.status ?? finishedStatus;

        if (reply) {
          return {
            text: [
              serverText("orch.latestStatus", {
            title,
            provider: provider ?? "CLI",
            status: latestStatus,
          }),
              serverText("orch.latestReply", { reply }),
              "（已拿到最新回复，无需再调用 inspect 或任何订阅工具，请直接向用户汇报）",
            ].join("\n\n"),
          };
        }

        if (timedOut || latestStatus === "running" || latestStatus === "initializing") {
          return {
            text: serverText("orch.dispatchAccepted", {
          title,
          provider: provider ?? "CLI",
          status: latestStatus,
        }),
          };
        }

        return {
          text: serverText("orch.dispatchNoReply", {
          title,
          provider: provider ?? "CLI",
          status: latestStatus,
        }),
        };
      },
    });

    const stopConversationTool = defineAgentTool({
      name: "secretary_stop_conversation",
      title: "暂停/打断指定对话的运行",
      description:
        "立即暂停或打断电脑上某个正在运行中的项目对话（agentId），同时完整保留其上下文历史，随时可恢复继续。",
      input: z.object({
        agentId: z.string().min(1),
        reason: z.string().optional(),
      }),
      execute: async ({ agentId, reason }, { paseo }) => {
        const res = await this.stopConversation(paseo, agentId, reason);
        return { text: res.message, ...(res.ok ? {} : { isError: true }) };
      },
    });

    const handoffTool = defineAgentTool({
      name: "secretary_handoff_to_cli",
      title: "跨 CLI 接力执行任务",
      description:
        "读取源对话（sourceAgentId）的最新思路与进展，在同工作区启动指定目标 CLI（如 codex / claude / opencode）接力继续执行。",
      input: z.object({
        sourceAgentId: z.string().min(1),
        targetProvider: z.string().min(1),
        instruction: z.string().min(1),
        title: z.string().optional(),
        routeTarget: z.string().optional(),
      }),
      execute: async (
        { sourceAgentId, targetProvider, instruction, title, routeTarget },
        { paseo },
      ) => {
        const sourceHandle = paseo.agents.ref(sourceAgentId);
        const sourceInfo = await sourceHandle.refresh();
        if (!sourceInfo) {
          return { text: serverText("orch.handoffNotFound", { id: sourceAgentId }), isError: true };
        }
        const sourceAgent = sourceInfo.agent;
        const tl = await sourceHandle.timeline.refetch({ direction: "tail", limit: 24 });
        const digest = summarizeTimelineEntries(tl.entries ?? [], 24);

        const nextTitle =
          title?.trim() ||
    serverText("orch.handoffTitle", {
      title: sourceAgent.title?.trim() || serverText("orch.handoffTask"),
      provider: targetProvider,
    });
        const handoffPrompt = [
          "以下是前序对话的进展与思路摘要，请你在此基础上无缝接力执行用户的最新指令：",
          "",
          `源对话标题：${sourceAgent.title ?? sourceAgentId}（原 CLI：${sourceAgent.provider}）`,
          `工作目录：${sourceAgent.cwd}`,
          "",
          "## 前序进展摘要",
          digest || "（无历史摘要）",
          "",
          "## 用户最新执行指令",
          instruction,
        ].join("\n");

        const metadata: Record<string, string> = {
          "lmp.handoffFrom": sourceAgentId,
        };
        const effectiveHandoffRoute =
          routeTarget?.trim() ||
          this.resolveEffectiveRouteTarget(targetProvider as EngineId, ROUTE_TARGET_AUTO);
        metadata[COMPOSER_ROUTE_META_KEY] = effectiveHandoffRoute;
        const providerModel = await this.resolveProviderModelSelection(
          paseo,
          targetProvider,
          effectiveHandoffRoute,
          "",
        );

        const created = await paseo.agents.create({
          cwd: sourceAgent.cwd,
          title: nextTitle,
          config: { provider: providerModel },
          metadata,
          prompt: handoffPrompt,
        });

        this.memoryStore.recordAction({
          kind: "handed_off",
          title: serverText("orch.handoffDoneTitle", { provider: targetProvider }),
          detail: serverText("orch.handoffDoneDetail", {
          source: sourceAgent.title ?? sourceAgentId,
          target: nextTitle,
        }),
          agentId: created.id,
          workspaceId: sourceAgent.workspaceId ?? null,
          provider: targetProvider,
        });

        return {
          text: serverText("orch.handoffDoneText", {
        dir: sourceAgent.cwd,
        provider: targetProvider,
        title: nextTitle,
        id: created.id,
      }),
          structuredContent: {
            newAgentId: created.id,
            workspaceId: sourceAgent.workspaceId ?? null,
            provider: targetProvider,
          },
        };
      },
    });

    const rememberTool = defineAgentTool({
      name: "secretary_remember",
      title: "保存长期记忆",
      description:
        "将用户的长期偏好、项目背景、关键决定或工作习惯写入本地记忆库（~/.paseo/secretary/memories.json）。",
      input: z.object({
        content: z.string().min(1),
        category: z.enum(["preference", "project", "decision", "habit", "fact"]).optional(),
        projectTag: z.string().optional(),
        pinned: z.boolean().optional(),
      }),
      execute: async ({ content, category, projectTag, pinned }) => {
        const saved = this.memoryStore.upsertMemory({
          content,
          category: (category ?? "fact") as SecretaryMemoryCategory,
          projectTag,
          pinned,
        });
        this.memoryStore.recordAction({
          kind: "memory_saved",
          title: serverText("orch.rememberedTitle"),
          detail: saved.content.slice(0, 120),
          agentId: null,
          workspaceId: null,
          provider: null,
        });
        return { text: serverText("orch.rememberedText", { id: saved.id, content: saved.content }) };
      },
    });

    const updateProfileTool = defineAgentTool({
      name: "secretary_update_profile",
      title: "更新用户画像与项目别称",
      description:
        "更新用户称呼、偏好 CLI、风格备注，或添加一条项目别称映射（如把「我那个项目」映射到具体项目名）。",
      input: z.object({
        userName: z.string().optional(),
        preferredCodingCli: z.string().optional(),
        preferredReviewCli: z.string().optional(),
        aliasKey: z.string().optional(),
        aliasTarget: z.string().optional(),
        notes: z.string().optional(),
      }),
      execute: async (input) => {
        const current = this.memoryStore.getProfile();
        const nextAliases = { ...current.projectAliases };
        if (input.aliasKey?.trim() && input.aliasTarget?.trim()) {
          nextAliases[input.aliasKey.trim()] = input.aliasTarget.trim();
        }
        const updated = this.memoryStore.updateProfile({
          ...(input.userName ? { userName: input.userName } : {}),
          ...(input.preferredCodingCli ? { preferredCodingCli: input.preferredCodingCli } : {}),
          ...(input.preferredReviewCli ? { preferredReviewCli: input.preferredReviewCli } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          projectAliases: nextAliases,
        });
        this.memoryStore.recordAction({
          kind: "profile_updated",
          title: serverText("orch.profileUpdatedTitle"),
          detail: input.aliasKey
            ? serverText("orch.aliasUpdated", { from: input.aliasKey, to: input.aliasTarget })
            : serverText("orch.profileSummary", {
                name: updated.userName,
                cli: updated.preferredCodingCli || serverText("orch.auto"),
              }),
          agentId: null,
          workspaceId: null,
          provider: null,
        });
        return { text: serverText("orch.profileUpdatedText") };
      },
    });

    return [
      overviewTool,
      inspectTool,
      dispatchTool,
      stopConversationTool,
      handoffTool,
      rememberTool,
      updateProfileTool,
    ];
  }

  private async resolveSecretaryProvider(paseo: PaseoApi): Promise<EngineId> {
    const { readiness, selectedEngineId } = await this.checkReadiness(paseo, { forceFresh: true });
    if (!readiness.ready || !selectedEngineId) {
      throw new Error(`${readiness.title}。${readiness.suggestion}`);
    }
    return selectedEngineId;
  }

  private async resolveProviderModelSelection(
    paseo: PaseoApi,
    provider: string,
    effectiveRouteTarget: string,
    explicitModel: string,
  ): Promise<string> {
    if (provider.includes("/")) return provider;

    if (effectiveRouteTarget.startsWith("route:")) {
      const payload = effectiveRouteTarget.slice("route:".length);
      const sep = payload.indexOf("::");
      const routedModel = sep > 0 ? payload.slice(sep + 2).trim() : "";
      if (routedModel) return `${provider}/${routedModel}`;
    }

    if (explicitModel.trim()) {
      return `${provider}/${explicitModel.trim()}`;
    }

    try {
      const res = await paseo.providers.listModels(provider);
      const models = Array.isArray(res?.models) ? res.models : [];
      const preferred =
        models.find((m) => (m as { isDefault?: boolean }).isDefault)?.id ?? models[0]?.id;
      if (typeof preferred === "string" && preferred.trim()) {
        return `${provider}/${preferred.trim()}`;
      }
    } catch {
      // Fall through to configured route / deterministic provider default
    }

    if (effectiveRouteTarget === ROUTE_TARGET_AUTO) {
      const primary = this.hubStore
        .getOrderedRoutes()
        .find((r) => r.enabled && r.apiKey.trim().length > 0 && r.models.length > 0);
      if (primary?.models[0]) {
        return `${provider}/${primary.models[0]}`;
      }
    }

    return `${provider}/${FALLBACK_MODEL_BY_PROVIDER[provider] ?? "default"}`;
  }

  private resolveEffectiveRouteTarget(provider: EngineId, routeTarget: string): string {
    const engineSpec = ENGINE_CATALOG.find((item) => item.id === provider);
    if (engineSpec && !engineSpec.supportsGatewayEnv) {
      return ROUTE_TARGET_DIRECT;
    }
    const trimmed = routeTarget.trim() || ROUTE_TARGET_AUTO;
    if (trimmed !== ROUTE_TARGET_AUTO) {
      return trimmed;
    }
    const enabledRoutes = this.hubStore
      .getOrderedRoutes()
      .filter((r) => r.enabled && r.apiKey.trim().length > 0);
    const deepseekRoute = enabledRoutes.find((r) => {
      const hay = `${r.name} ${r.baseUrl} ${r.models.join(" ")}`.toLowerCase();
      return hay.includes("deepseek");
    });
    if (deepseekRoute && deepseekRoute.models.length > 0) {
      const chatModel =
        deepseekRoute.models.find((m) => m.toLowerCase().includes("deepseek-chat")) ??
        deepseekRoute.models[0]!;
      return `route:${deepseekRoute.id}::${chatModel}`;
    }
    return ROUTE_TARGET_AUTO;
  }

  private resolveConfiguredModelLabel(
    provider: EngineId | "",
    routeTarget: string,
    model: string,
  ): string | null {
    const effective = provider
      ? this.resolveEffectiveRouteTarget(provider, routeTarget)
      : routeTarget;
    if (effective.startsWith("route:")) {
      const payload = effective.slice("route:".length);
      const sep = payload.indexOf("::");
      const routeId = sep > 0 ? payload.slice(0, sep) : payload;
      const modelId = sep > 0 ? payload.slice(sep + 2) : "";
      const route = this.hubStore.getRouteById(routeId);
      if (route && modelId) return `${route.name} · ${modelId}`;
      if (modelId) return modelId;
    }
    if (effective === ROUTE_TARGET_DIRECT) {
      return model
      ? serverText("orch.modelOfficialSub", { model })
      : serverText("orch.officialDefault");
    }
    const primary = this.hubStore
      .getOrderedRoutes()
      .find((r) => r.enabled && r.apiKey.trim().length > 0);
    if (primary && primary.models[0]) {
      return serverText("orch.autoRoute", {
        name: primary.name,
        model: primary.models[0],
      });
    }
    return model || null;
  }

  async ensureSecretaryAgent(
    paseo: PaseoApi,
    options?: { recreate?: boolean },
  ): Promise<{ agentId: string; provider: string }> {
    const config = this.memoryStore.getConfig();
    const desiredProvider = await this.resolveSecretaryProvider(paseo);
    const effectiveRouteTarget = this.resolveEffectiveRouteTarget(
      desiredProvider,
      config.routeTarget,
    );

    if (config.secretaryAgentId && !options?.recreate) {
      try {
        const handle = paseo.agents.ref(config.secretaryAgentId);
        const refreshed = await handle.refresh();
        const promptVersion = refreshed?.agent.metadata?.[SECRETARY_PROMPT_VERSION_META_KEY];
        if (
          refreshed &&
          !refreshed.agent.archivedAt &&
          refreshed.agent.provider === desiredProvider &&
          promptVersion === SECRETARY_PROMPT_VERSION
        ) {
          return { agentId: refreshed.agent.id, provider: refreshed.agent.provider };
        }
      } catch {
        // Stale or deleted agent id -> recreate below cleanly
      }
    }

    if (config.secretaryAgentId) {
      try {
        await paseo.agents.ref(config.secretaryAgentId).archive();
      } catch {
        // Ignore already archived or missing agent
      }
    }

    const providerModel = await this.resolveProviderModelSelection(
      paseo,
      desiredProvider,
      effectiveRouteTarget,
      effectiveRouteTarget === ROUTE_TARGET_DIRECT ? config.model : "",
    );

    const created = await paseo.agents.create({
      cwd: this.memoryStore.workspaceDir,
      title: serverText("orch.secretaryTitle", { name: config.name }),
      background: true,
      config: {
        provider: providerModel,
      },
      metadata: {
        [SECRETARY_META_KEY]: "true",
        [SECRETARY_PROMPT_VERSION_META_KEY]: SECRETARY_PROMPT_VERSION,
        [COMPOSER_ROUTE_META_KEY]: effectiveRouteTarget,
      },
    });
    this.memoryStore.updateConfig({
      secretaryAgentId: created.id,
      provider: desiredProvider,
    });
    return { agentId: created.id, provider: desiredProvider };
  }

  async sendPrompt(
    paseo: PaseoApi,
    input: { text: string; source?: "voice" | "text"; interrupt?: boolean },
  ): Promise<{ ok: boolean; agentId: string | null; message: string }> {
    const cleanText = input.text.trim();
    if (!cleanText) {
      return { ok: false, agentId: null, message: serverText("orch.emptyPrompt") };
    }
    const { readiness } = await this.checkReadiness(paseo, { forceFresh: true });
    if (!readiness.ready) {
      return {
        ok: false,
        agentId: null,
        message: `${readiness.title}。${readiness.suggestion}`,
      };
    }
    const { agentId } = await this.ensureSecretaryAgent(paseo);
    const handle = paseo.agents.ref(agentId);
    const [overview, refreshed] = await Promise.all([
      this.buildGlobalOverview(paseo),
      handle.refresh().catch(() => null),
    ]);
    const enrichedPrompt = this.buildDynamicTurnContext(cleanText, overview);
    const isBusy =
      refreshed?.agent.status === "running" || refreshed?.agent.status === "initializing";
    const shouldInterrupt = input.interrupt === true || isBusy;

    if (shouldInterrupt) {
      try {
        await handle.send(enrichedPrompt, { activeTurnBehavior: "interrupt" });
      } catch {
        await handle.reload().catch(() => undefined);
        await handle.send(enrichedPrompt);
      }
    } else {
      await handle.send(enrichedPrompt);
    }

    return {
      ok: true,
      agentId,
      message: shouldInterrupt
        ? serverText("orch.interruptedAndSent")
        : input.source === "voice"
          ? serverText("orch.voiceSent")
          : serverText("orch.sent"),
    };
  }

  async stopConversation(
    paseo: PaseoApi,
    agentId: string,
    reason?: string,
  ): Promise<{ ok: boolean; message: string }> {
    const cleanId = agentId.trim();
    if (!cleanId) {
      return { ok: false, message: serverText("orch.missingPauseId") };
    }
    const handle = paseo.agents.ref(cleanId);
    const before = await handle.refresh().catch(() => null);
    const title = before?.agent.title?.trim() || cleanId;
    const provider = before?.agent.provider ?? null;
    const workspaceId = before?.agent.workspaceId ?? null;

    try {
      await handle.reload();
      this.memoryStore.recordAction({
        kind: "stopped",
        title: serverText("orch.pausedTitle", { title }),
        detail:
        reason?.trim() ||
        serverText("orch.pausedDetail", { provider: provider ?? "CLI" }),
        agentId: cleanId,
        workspaceId,
        provider,
      });
      return {
        ok: true,
        message: serverText("orch.pausedMessage", {
          title,
          provider: provider ?? "CLI",
        }),
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        message: serverText("orch.pauseFailed", { title, error: errMsg }),
      };
    }
  }

  async stopActiveTurn(paseo: PaseoApi): Promise<{ ok: boolean }> {
    const agentId = this.memoryStore.getConfig().secretaryAgentId;
    if (!agentId) return { ok: false };
    try {
      await paseo.agents.ref(agentId).reload();
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  async resetSession(paseo: PaseoApi): Promise<{ ok: boolean; message: string }> {
    this.cachedEngineStatuses = null;
    const agentId = this.memoryStore.getConfig().secretaryAgentId;
    if (agentId) {
      try {
        await paseo.agents.ref(agentId).archive();
      } catch {
        // Ignore archive failure on already-gone agent
      }
    }
    this.memoryStore.updateConfig({ secretaryAgentId: null });
    return { ok: true, message: serverText("orch.contextReset") };
  }

  async getState(paseo: PaseoApi): Promise<SecretaryStateSnapshot> {
    const config = this.memoryStore.getConfig();
    const profile = this.memoryStore.getProfile();
    const memories = this.memoryStore.listMemories();
    const [overview, readinessCheck] = await Promise.all([
      this.buildGlobalOverview(paseo),
      this.checkReadiness(paseo),
    ]);
    const engineStatuses = readinessCheck.statuses;
    const readiness = readinessCheck.readiness;

    const availableProviders = ENGINE_CATALOG.map((item) => {
      const found = engineStatuses.find((s) => s.id === item.id);
      return {
        id: item.id,
        name: item.name,
        installed: found?.installed ?? false,
        paseoEnabled: found?.paseoEnabled ?? false,
        supportsGatewayEnv: item.supportsGatewayEnv,
        authStatus: found?.authStatus ?? "unknown",
      };
    });

    let agentId: string | null = config.secretaryAgentId;
    let agentProvider: string | null = config.provider || null;
    let agentModel: string | null = this.resolveConfiguredModelLabel(
      config.provider,
      config.routeTarget,
      config.model,
    );
    let agentStatus = "idle";
    const messages: SecretaryChatMessage[] = [];

    if (agentId) {
      try {
        const handle = paseo.agents.ref(agentId);
        const [refreshed, tl] = await Promise.all([
          handle.refresh(),
          handle.timeline.refetch({ direction: "tail", limit: 40 }),
        ]);
        if (!refreshed || refreshed.agent.archivedAt) {
          agentId = null;
        } else {
          agentProvider = refreshed.agent.provider;
          agentModel =
            this.resolveConfiguredModelLabel(
              refreshed.agent.provider as EngineId,
              config.routeTarget,
              config.model,
            ) ??
            refreshed.agent.model ??
            refreshed.agent.runtimeInfo?.model ??
            null;
          agentStatus = refreshed.agent.status;
          messages.push(...extractSecretaryChatMessages(tl.entries ?? []));
        }
      } catch {
        agentId = null;
      }
    }

    const cloudStt = resolveCloudSttCredentials(config, this.hubStore);

    return {
      config: toSecretaryConfigView(config),
      profile,
      memories,
      readiness,
      agentId,
      agentProvider,
      agentModel,
      agentStatus,
      availableProviders,
      overview,
      messages: messages.slice(-24),
      recentActions: this.memoryStore.listRecentActions(12),
      cloudSttReady: cloudStt !== null,
      cloudSttLabel: cloudStt?.providerLabel ?? null,
    };
  }
}
