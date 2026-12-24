import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

// ---------------------------------------------------------------------------
// Shared metadata keys (persisted per-conversation via Composer + agent.open.before)
// ---------------------------------------------------------------------------

/** Metadata key storing the selected route/model target for an individual conversation. */
export const COMPOSER_ROUTE_META_KEY = "cn-engine-hub.routeTarget";

/**
 * Special routeTarget values stored in agent metadata:
 * - "direct": bypass gateway completely, use CLI's native official login/subscription
 * - "auto": use the active primary route + failover chain for the CLI's protocol
 * - "route:<routeId>::<modelId>": pin this conversation to a specific route + model
 */
export const ROUTE_TARGET_DIRECT = "direct";
export const ROUTE_TARGET_AUTO = "auto";

// ---------------------------------------------------------------------------
// Plugin Settings
// ---------------------------------------------------------------------------

export const MobileRelayModeSchema = z.enum([
  "lan_direct",
  "public_reverse_proxy",
  "outbound_wss_tunnel",
]);
export type MobileRelayMode = z.infer<typeof MobileRelayModeSchema>;

export const hubSettings = defineSettings({
  id: "hub",
  scope: "host",
  version: 1,
  schema: z.object({
    npmRegistry: z.string().default("https://registry.npmmirror.com"),
    gatewayEnabled: z.boolean().default(true),
    gatewayPort: z.number().int().min(1024).max(65535).default(18765),
    autoInjectGatewayEnv: z.boolean().default(true),
    autoInjectGlobalMcp: z.boolean().default(true),
    autoInjectSystemPrompt: z.boolean().default(true),
    autoPreinstallDefaults: z.boolean().default(true),
    autoUpdateManagedEngines: z.boolean().default(true),
    autoUpdateIntervalHours: z.number().int().min(1).max(168).default(24),
    proxyUrl: z.string().default(""),
    noProxy: z.string().default("127.0.0.1,localhost,::1"),
    circuitBreakerThreshold: z.number().int().min(1).max(20).default(3),
    circuitBreakerCooldownSec: z.number().int().min(5).max(600).default(60),
    mobileBridgeEnabled: z.boolean().default(true),
    mobileBridgePort: z.number().int().min(1024).max(65535).default(18766),
    // [COWORKER-RELAY-HANDOFF] Switch between LAN direct, HTTPS reverse proxy (frp/nginx),
    // or PC-outbound WSS tunnel to your own ICP-filed relay server. See docs/SERVER_RELAY_HANDOFF.md
    mobileRelayMode: MobileRelayModeSchema.default("lan_direct"),
    mobilePublicUrl: z.string().default(""),
    mobileRelayServerUrl: z.string().default(""),
    // [COWORKER-PAIR-CODE-HANDOFF] Cloud 6-digit pair-code backend URL (POST/GET/DELETE /v1/pair-codes)
    pairCodeServiceUrl: z.string().default(""),
  }),
});

// ---------------------------------------------------------------------------
// Managed Engine Catalog (keeps official vendor CLIs untouched & compliant)
// ---------------------------------------------------------------------------

export const EngineIdSchema = z.enum([
  "opencode",
  "dsh",
  "antigravity",
  "codex",
  "claude",
  "gemini",
  "qwen-code",
]);

export type EngineId = z.infer<typeof EngineIdSchema>;

export interface EngineCatalogItem {
  readonly id: EngineId;
  readonly name: string;
  readonly tagline: string;
  readonly category: "recommended" | "vendor" | "domestic";
  readonly installMethod: "npm" | "manual";
  readonly npmPackage?: string;
  readonly binName: string;
  readonly paseoLaunchArgs: readonly string[];
  readonly extendsAcp?: boolean;
  /** Whether LMP auto-preinstalls and binds this engine out of the box. */
  readonly defaultPreinstall?: boolean;
  /** Whether cc-switch gateway routing applies to this engine. */
  readonly supportsGatewayEnv: boolean;
  /** Native wire protocol this CLI speaks when calling models. */
  readonly wireProtocol: "openai" | "anthropic" | "both" | "proprietary";
  readonly authHint: string;
  readonly docsUrl: string;
}

export const ENGINE_CATALOG: readonly EngineCatalogItem[] = [
  {
    id: "dsh",
    name: "DeepSeek Harness (DSH)",
    tagline:
      "默认预装 · DeepSeek 官方开源 Agent 框架（原生 ACP），直连 DeepSeek 与任意 OpenAI 路由",
    category: "recommended",
    installMethod: "npm",
    npmPackage: "@deepseek-ai/dsh",
    binName: "dsh",
    paseoLaunchArgs: ["--profile", "acp"],
    extendsAcp: true,
    defaultPreinstall: true,
    supportsGatewayEnv: true,
    wireProtocol: "openai",
    authHint: "LMP 默认自动预装并注册 ACP；在「API 路由」填入 DeepSeek Key 即可开箱即用",
    docsUrl: "https://github.com/deepseek-ai/deepseek-harness",
  },
  {
    id: "opencode",
    name: "OpenCode",
    tagline: "推荐主力 · 原生多协议，完美配合任意国产/中转路由与 Google AI Ultra",
    category: "recommended",
    installMethod: "npm",
    npmPackage: "opencode-ai",
    binName: "opencode",
    paseoLaunchArgs: [],
    supportsGatewayEnv: true,
    wireProtocol: "both",
    authHint: "在「API 与模型路由」添加线路后，新建对话即可任意选模型开聊",
    docsUrl: "https://opencode.ai/docs",
  },
  {
    id: "claude",
    name: "Claude Code",
    tagline: "Anthropic 官方 CLI · 经内置协议转换网关可通吃 OpenAI & Claude 兼容国产模型",
    category: "vendor",
    installMethod: "npm",
    npmPackage: "@anthropic-ai/claude-code",
    binName: "claude",
    paseoLaunchArgs: [],
    supportsGatewayEnv: true,
    wireProtocol: "anthropic",
    authHint:
      "既可用官方 Claude 订阅，也支持直接路由到 DeepSeek / 智谱 / Kimi / 百炼（自动转协议+模型映射）",
    docsUrl: "https://docs.anthropic.com/en/docs/claude-code",
  },
  {
    id: "antigravity",
    name: "Antigravity (agy)",
    tagline: "Google 官方 CLI · 直连 Gemini 4 Neon/Carbon/Hydrogen 与 Claude 5.5 官方配额",
    category: "vendor",
    installMethod: "manual",
    binName: "agy",
    paseoLaunchArgs: ["acp"],
    supportsGatewayEnv: false,
    wireProtocol: "proprietary",
    authHint: "本机已装 agy.exe 自动识别；固定走官方 Google 订阅直连，不受第三方 API 网关覆盖",
    docsUrl: "https://antigravity.google/docs/getting-started?tab=cli",
  },
  {
    id: "codex",
    name: "OpenAI Codex",
    tagline: "OpenAI 官方 CLI · 支持 ChatGPT 订阅直连或接入 OpenAI 兼容模型路由",
    category: "vendor",
    installMethod: "npm",
    npmPackage: "@openai/codex",
    binName: "codex",
    paseoLaunchArgs: [],
    supportsGatewayEnv: true,
    wireProtocol: "openai",
    authHint: "可运行 codex login 用官方订阅，或在新建对话时切换到任意已配 API 路由",
    docsUrl: "https://developers.openai.com/codex/cli",
  },
  {
    id: "qwen-code",
    name: "Qwen Code",
    tagline: "阿里通义开源 CLI · 原生 ACP 接入，适配通义千问 / 百炼 Coding Plan",
    category: "domestic",
    installMethod: "npm",
    npmPackage: "@qwen-code/qwen-code",
    binName: "qwen",
    paseoLaunchArgs: ["--acp", "--experimental-skills"],
    extendsAcp: true,
    supportsGatewayEnv: true,
    wireProtocol: "openai",
    authHint: "一键安装并自动注册 ACP，配合阿里云百炼或任意 OpenAI 路由即用",
    docsUrl: "https://qwenlm.github.io/qwen-code-docs/en/users/overview",
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    tagline: "Google 开源终端 CLI · 通过官方 ACP 接入 Gemini 模型",
    category: "vendor",
    installMethod: "npm",
    npmPackage: "@google/gemini-cli",
    binName: "gemini",
    paseoLaunchArgs: ["--acp"],
    extendsAcp: true,
    supportsGatewayEnv: false,
    wireProtocol: "proprietary",
    authHint: "一键安装后自动注册 ACP，需登录 Google 账号或设置 GEMINI_API_KEY",
    docsUrl: "https://geminicli.com",
  },
];

// ---------------------------------------------------------------------------
// Model Mapping & Advanced cc-switch Schemas
// ---------------------------------------------------------------------------

export const RouteProtocolSchema = z.enum(["openai", "anthropic"]);
export type RouteProtocol = z.infer<typeof RouteProtocolSchema>;

export const RouteSourceCategorySchema = z.enum(["vendor", "relay"]);
export type RouteSourceCategory = z.infer<typeof RouteSourceCategorySchema>;

export const ModelMappingRuleSchema = z.object({
  /** Wildcard pattern matching incoming requested model (e.g. "claude-opus-*", "claude-haiku-*", "*"). */
  sourcePattern: z.string().min(1),
  /** Target upstream model ID to substitute. */
  targetModel: z.string().min(1),
});
export type ModelMappingRule = z.infer<typeof ModelMappingRuleSchema>;

export const TierModelMappingSchema = z.object({
  /** Overrides requests containing "opus" / heavy reasoning tier. */
  opus: z.string().default(""),
  /** Overrides requests containing "sonnet" / primary coding tier. */
  sonnet: z.string().default(""),
  /** Overrides requests containing "haiku" / fast background tier. */
  haiku: z.string().default(""),
});
export type TierModelMapping = z.infer<typeof TierModelMappingSchema>;

export interface ModelPreset {
  readonly id: string;
  readonly name: string;
  readonly protocol: RouteProtocol;
  readonly sourceCategory: RouteSourceCategory;
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly models: readonly string[];
  readonly tierMapping?: Partial<TierModelMapping>;
  readonly description: string;
}

export const MODEL_PRESETS: readonly ModelPreset[] = [
  {
    id: "deepseek-openai",
    name: "DeepSeek 官方 (OpenAI)",
    protocol: "openai",
    sourceCategory: "vendor",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    models: ["deepseek-chat", "deepseek-reasoner"],
    tierMapping: { opus: "deepseek-reasoner", sonnet: "deepseek-chat", haiku: "deepseek-chat" },
    description: "深度求索官方接口，支持 V3 / R1 双模型，国内直连低价",
  },
  {
    id: "deepseek-anthropic",
    name: "DeepSeek 官方 (Claude 兼容)",
    protocol: "anthropic",
    sourceCategory: "vendor",
    baseUrl: "https://api.deepseek.com/anthropic",
    defaultModel: "deepseek-chat",
    models: ["deepseek-chat", "deepseek-reasoner"],
    tierMapping: { opus: "deepseek-reasoner", sonnet: "deepseek-chat", haiku: "deepseek-chat" },
    description: "DeepSeek 原生 Anthropic 端点，零转换直连 Claude Code",
  },
  {
    id: "zhipu-glm",
    name: "智谱 BigModel / GLM",
    protocol: "openai",
    sourceCategory: "vendor",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-4.7",
    models: ["glm-4.7", "glm-4.6", "glm-4.5-air"],
    tierMapping: { opus: "glm-4.7", sonnet: "glm-4.7", haiku: "glm-4.5-air" },
    description: "智谱开放平台 / Coding Plan 国内直连",
  },
  {
    id: "zhipu-anthropic",
    name: "智谱 GLM (Claude 兼容)",
    protocol: "anthropic",
    sourceCategory: "vendor",
    baseUrl: "https://open.bigmodel.cn/api/anthropic",
    defaultModel: "glm-4.7",
    models: ["glm-4.7", "glm-4.5-air"],
    tierMapping: { opus: "glm-4.7", sonnet: "glm-4.7", haiku: "glm-4.5-air" },
    description: "智谱原生 Anthropic 兼容接口",
  },
  {
    id: "moonshot-kimi",
    name: "月之暗面 Kimi",
    protocol: "openai",
    sourceCategory: "vendor",
    baseUrl: "https://api.moonshot.cn/v1",
    defaultModel: "kimi-k2.5",
    models: ["kimi-k2.5", "kimi-k2-thinking", "moonshot-v1-128k"],
    tierMapping: { opus: "kimi-k2-thinking", sonnet: "kimi-k2.5", haiku: "kimi-k2.5" },
    description: "Kimi 长上下文与 Coding 接口国内直连",
  },
  {
    id: "dashscope-qwen",
    name: "阿里云百炼 / 通义千问",
    protocol: "openai",
    sourceCategory: "vendor",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen3-coder-plus",
    models: ["qwen3-coder-plus", "qwen3-max", "qwen-plus", "qwen-turbo"],
    tierMapping: { opus: "qwen3-max", sonnet: "qwen3-coder-plus", haiku: "qwen-turbo" },
    description: "阿里云百炼 OpenAI 兼容模式，通吃 OpenCode / Claude Code / Qwen Code",
  },
  {
    id: "minimax-cn",
    name: "MiniMax 开放平台",
    protocol: "anthropic",
    sourceCategory: "vendor",
    baseUrl: "https://api.minimaxi.com/anthropic",
    defaultModel: "MiniMax-M2.5",
    models: ["MiniMax-M2.5", "MiniMax-M2.1"],
    tierMapping: { opus: "MiniMax-M2.5", sonnet: "MiniMax-M2.5", haiku: "MiniMax-M2.1" },
    description: "MiniMax Coding Plan（Anthropic 兼容端点）",
  },
  {
    id: "siliconflow",
    name: "硅基流动 SiliconFlow",
    protocol: "openai",
    sourceCategory: "relay",
    baseUrl: "https://api.siliconflow.cn/v1",
    defaultModel: "deepseek-ai/DeepSeek-V3",
    models: [
      "deepseek-ai/DeepSeek-V3",
      "deepseek-ai/DeepSeek-R1",
      "Qwen/Qwen3-Coder-480B-A35B-Instruct",
    ],
    tierMapping: {
      opus: "deepseek-ai/DeepSeek-R1",
      sonnet: "deepseek-ai/DeepSeek-V3",
      haiku: "deepseek-ai/DeepSeek-V3",
    },
    description: "国内高速多模型聚合平台",
  },
  {
    id: "openrouter",
    name: "OpenRouter 聚合",
    protocol: "openai",
    sourceCategory: "relay",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "anthropic/claude-sonnet-4.6",
    models: [
      "anthropic/claude-sonnet-4.6",
      "anthropic/claude-opus-4.6",
      "google/gemini-3-pro",
      "openai/gpt-5.4",
    ],
    tierMapping: {
      opus: "anthropic/claude-opus-4.6",
      sonnet: "anthropic/claude-sonnet-4.6",
      haiku: "anthropic/claude-haiku-4.5",
    },
    description: "海外全模型统一聚合入口",
  },
  {
    id: "custom-openai",
    name: "自定义中转 / 私有网关 (OpenAI)",
    protocol: "openai",
    sourceCategory: "relay",
    baseUrl: "https://your-relay.example.com/v1",
    defaultModel: "gpt-5.4",
    models: ["gpt-5.4"],
    description:
      "任意 OpenAI 兼容格式中转站或企业内网网关（Claude Code 也能经本插件自动转协议调用）",
  },
  {
    id: "custom-anthropic",
    name: "自定义中转 (Claude 兼容)",
    protocol: "anthropic",
    sourceCategory: "relay",
    baseUrl: "https://your-relay.example.com",
    defaultModel: "claude-sonnet-4-6",
    models: ["claude-sonnet-4-6", "claude-opus-4-6", "claude-haiku-4-5"],
    description: "任意 Anthropic Messages 兼容中转站",
  },
];

// ---------------------------------------------------------------------------
// Wire Views
// ---------------------------------------------------------------------------

export const ModelRouteViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  protocol: RouteProtocolSchema,
  sourceCategory: RouteSourceCategorySchema,
  baseUrl: z.string(),
  /** Default/fallback model ID for this route. */
  model: z.string(),
  /** All selectable models exposed by this route in the new-chat Composer picker. */
  models: z.array(z.string()),
  /** Advanced cc-switch tier mapping (Opus / Sonnet / Haiku). */
  tierMapping: TierModelMappingSchema,
  /** Advanced wildcard model mapping rules (evaluated before tier mapping). */
  modelMappings: z.array(ModelMappingRuleSchema),
  /** Advanced custom HTTP headers sent to upstream. */
  customHeaders: z.record(z.string(), z.string()),
  /** Advanced per-route request timeout in milliseconds. */
  timeoutMs: z.number().int().min(5000).max(600000),
  /** Whether to force-rewrite every incoming model name through mapping/default. */
  forceModelRewrite: z.boolean(),
  apiKeyMasked: z.string(),
  hasApiKey: z.boolean(),
  enabled: z.boolean(),
  priority: z.number().int(),
  circuitOpenUntil: z.number().nullable(),
  consecutiveFailures: z.number().int(),
  lastLatencyMs: z.number().int().nullable(),
  lastCheckStatus: z.enum(["idle", "ok", "error"]),
  lastCheckMessage: z.string().nullable(),
});
export type ModelRouteView = z.infer<typeof ModelRouteViewSchema>;

export const GatewayRequestLogSchema = z.object({
  id: z.string(),
  timestamp: z.number(),
  routeId: z.string(),
  routeName: z.string(),
  incomingProtocol: RouteProtocolSchema,
  upstreamProtocol: RouteProtocolSchema,
  translated: z.boolean(),
  requestedModel: z.string(),
  resolvedModel: z.string(),
  statusCode: z.number().int().nullable(),
  latencyMs: z.number().int(),
  failover: z.boolean(),
  error: z.string().nullable(),
});
export type GatewayRequestLog = z.infer<typeof GatewayRequestLogSchema>;

export const GlobalMcpServerSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  transport: z.enum(["http", "stdio"]),
  url: z.string().optional(),
  command: z.string().optional(),
  args: z.array(z.string()).default([]),
  headers: z.record(z.string(), z.string()).default({}),
  env: z.record(z.string(), z.string()).default({}),
  enabled: z.boolean().default(true),
});
export type GlobalMcpServer = z.infer<typeof GlobalMcpServerSchema>;

export const EngineInstallOperationSchema = z.enum(["install", "update", "preinstall"]);
export type EngineInstallOperation = z.infer<typeof EngineInstallOperationSchema>;

export const EngineInstallStageSchema = z.enum([
  "preparing",
  "resolving",
  "downloading",
  "extracting",
  "verifying",
  "binding",
  "completed",
  "failed",
]);
export type EngineInstallStage = z.infer<typeof EngineInstallStageSchema>;

export const EngineInstallProgressSchema = z.object({
  operation: EngineInstallOperationSchema,
  stage: EngineInstallStageSchema,
  stageLabel: z.string(),
  percent: z.number().int().min(0).max(100),
  packagesFetched: z.number().int().min(0),
  elapsedMs: z.number().int().min(0),
  detail: z.string(),
  updatedAt: z.number(),
});
export type EngineInstallProgress = z.infer<typeof EngineInstallProgressSchema>;

export const EngineStatusViewSchema = z.object({
  id: EngineIdSchema,
  name: z.string(),
  tagline: z.string(),
  category: z.enum(["recommended", "vendor", "domestic"]),
  installMethod: z.enum(["npm", "manual"]),
  npmPackage: z.string().nullable(),
  authHint: z.string(),
  docsUrl: z.string(),
  defaultPreinstall: z.boolean(),
  supportsGatewayEnv: z.boolean(),
  wireProtocol: z.enum(["openai", "anthropic", "both", "proprietary"]),
  installed: z.boolean(),
  installSource: z.enum(["managed", "system", "none"]),
  binaryPath: z.string().nullable(),
  version: z.string().nullable(),
  latestVersion: z.string().nullable(),
  updateAvailable: z.boolean(),
  lastCheckedAt: z.number().nullable(),
  paseoEnabled: z.boolean(),
  paseoStatus: z.string().nullable(),
  authStatus: z.enum(["logged_in", "logged_out", "unknown"]),
  authSummary: z.string().nullable(),
  installing: z.boolean(),
  progress: EngineInstallProgressSchema.nullable(),
});
export type EngineStatusView = z.infer<typeof EngineStatusViewSchema>;

export const GatewayStatusSchema = z.object({
  running: z.boolean(),
  port: z.number().int(),
  openaiBaseUrl: z.string(),
  anthropicBaseUrl: z.string(),
  localTokenMasked: z.string(),
  activeOpenaiRouteId: z.string().nullable(),
  activeAnthropicRouteId: z.string().nullable(),
  totalRequests: z.number().int(),
  translatedRequests: z.number().int(),
  failoverCount: z.number().int(),
  errorCount: z.number().int(),
  lastError: z.string().nullable(),
});
export type GatewayStatus = z.infer<typeof GatewayStatusSchema>;

export const ComposerRouteOptionSchema = z.object({
  value: z.string(),
  label: z.string(),
  description: z.string(),
  protocol: RouteProtocolSchema.optional(),
  routeId: z.string().optional(),
  routeName: z.string().optional(),
  modelId: z.string().optional(),
  sourceCategory: RouteSourceCategorySchema.optional(),
});
export type ComposerRouteOption = z.infer<typeof ComposerRouteOptionSchema>;

export const ComposerEngineOptionSchema = z.object({
  id: EngineIdSchema,
  name: z.string(),
  description: z.string(),
  supportsGatewayEnv: z.boolean(),
  installed: z.boolean(),
  paseoEnabled: z.boolean(),
});
export type ComposerEngineOption = z.infer<typeof ComposerEngineOptionSchema>;

export const HubSnapshotSchema = z.object({
  engines: z.array(EngineStatusViewSchema),
  routes: z.array(ModelRouteViewSchema),
  activeOpenaiRouteId: z.string().nullable(),
  activeAnthropicRouteId: z.string().nullable(),
  gateway: GatewayStatusSchema,
  recentLogs: z.array(GatewayRequestLogSchema),
  mcpServers: z.array(GlobalMcpServerSchema),
  globalSystemPrompt: z.string(),
  routedEngines: z.array(EngineIdSchema),
  lastSyncSummary: z.string().nullable(),
});
export type HubSnapshot = z.infer<typeof HubSnapshotSchema>;

// ---------------------------------------------------------------------------
// RPC & Subscription Contracts (strictly lowercase + ._- per Paseo RPC_NAME)
// ---------------------------------------------------------------------------

export const getHubSnapshotRpc = defineRpc({
  name: "hub.snapshot",
  input: z.object({ refreshVersions: z.boolean().optional() }),
  output: HubSnapshotSchema,
});

export const setHubLocaleRpc = defineRpc({
  name: "hub.set_locale",
  input: z.object({ locale: z.string() }),
  output: z.object({ ok: z.boolean() }),
});

export const getComposerOptionsRpc = defineRpc({
  name: "hub.composer_options",
  input: z.object({}),
  output: z.object({
    gatewayRunning: z.boolean(),
    routedEngines: z.array(EngineIdSchema),
    engines: z.array(ComposerEngineOptionSchema),
    options: z.array(ComposerRouteOptionSchema),
  }),
});

export const syncSessionRouteRpc = defineRpc({
  name: "session.sync_route",
  input: z.object({
    provider: z.string().nullable().optional(),
    target: z.string(),
  }),
  output: z.object({
    ok: z.boolean(),
    action: z.enum(["hot_switched", "reloaded", "saved_only", "codex_boundary"]),
    message: z.string(),
  }),
});

export const recoverSessionRpc = defineRpc({
  name: "session.recover",
  input: z.object({
    agentId: z.string().min(1),
    routeTarget: z.string().optional(),
    resendLastPrompt: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    action: z.string(),
    routeTarget: z.string().nullable(),
    resentText: z.string().nullable(),
    message: z.string(),
  }),
});

export const installEngineRpc = defineRpc({
  name: "engine.install",
  input: z.object({
    engineId: EngineIdSchema,
    registry: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    engineId: EngineIdSchema,
    binaryPath: z.string().nullable(),
    version: z.string().nullable(),
    message: z.string(),
  }),
});

export const checkEngineUpdatesRpc = defineRpc({
  name: "engine.check_updates",
  input: z.object({
    engineId: EngineIdSchema.optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    checkedCount: z.number().int(),
    updatesAvailable: z.number().int(),
    message: z.string(),
  }),
});

export const updateEnginesRpc = defineRpc({
  name: "engine.update_all",
  input: z.object({
    engineIds: z.array(EngineIdSchema).optional(),
    onlyManaged: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    updated: z.array(EngineIdSchema),
    skipped: z.array(EngineIdSchema),
    failed: z.array(EngineIdSchema),
    message: z.string(),
  }),
});

export const bindEngineRpc = defineRpc({
  name: "engine.bind",
  input: z.object({
    engineId: EngineIdSchema,
    enabled: z.boolean(),
  }),
  output: z.object({
    ok: z.boolean(),
    message: z.string(),
  }),
});

export const loginEngineRpc = defineRpc({
  name: "engine.login",
  input: z.object({
    engineId: EngineIdSchema,
  }),
  output: z.object({
    ok: z.boolean(),
    sessionId: z.string().nullable(),
    message: z.string(),
  }),
});

export const loginInputRpc = defineRpc({
  name: "engine.login_input",
  input: z.object({
    sessionId: z.string().min(1),
    text: z.string(),
  }),
  output: z.object({
    ok: z.boolean(),
    message: z.string(),
  }),
});

export const loginCancelRpc = defineRpc({
  name: "engine.login_cancel",
  input: z.object({
    sessionId: z.string().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
  }),
});

export const engineLoginEventsSub = defineSubscription({
  name: "engine.login.events",
  input: z.object({}),
  event: z.object({
    sessionId: z.string(),
    engineId: EngineIdSchema,
    phase: z.enum(["started", "url", "output", "completed", "failed", "canceled"]),
    url: z.string().nullable().optional(),
    line: z.string(),
    timestamp: z.number(),
  }),
});

export const openTuiRpc = defineRpc({
  name: "engine.open_tui",
  input: z.object({
    workspaceId: z.string().min(1),
    cwd: z.string().optional(),
    engineId: EngineIdSchema,
    agentId: z.string().nullable().optional(),
    initialCommand: z.string().nullable().optional(),
    title: z.string().nullable().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    terminalId: z.string().nullable(),
    reused: z.boolean(),
    title: z.string(),
    message: z.string(),
  }),
});

export const closeTuiRpc = defineRpc({
  name: "engine.close_tui",
  input: z.object({
    terminalId: z.string().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
  }),
});

export const MobileBridgeStatusSchema = z.object({
  running: z.boolean(),
  port: z.number().int(),
  hostName: z.string(),
  lanIps: z.array(z.string()),
  primaryUrl: z.string(),
  wsUrl: z.string(),
  pairingUrl: z.string(),
  tokenMasked: z.string(),
  tokenFull: z.string(),
  connectedClients: z.number().int(),
  relayMode: MobileRelayModeSchema,
  relayConnected: z.boolean(),
  relayPublicUrl: z.string().nullable(),
  relayMessage: z.string(),
  qrSize: z.number().int(),
  qrRows: z.array(z.string()),
  lastError: z.string().nullable(),
});
export type MobileBridgeStatus = z.infer<typeof MobileBridgeStatusSchema>;

export const getMobileBridgeStatusRpc = defineRpc({
  name: "mobile.status",
  input: z.object({
    preferredIp: z.string().optional(),
  }),
  output: MobileBridgeStatusSchema,
});

export const rotateMobileTokenRpc = defineRpc({
  name: "mobile.rotate_token",
  input: z.object({}),
  output: MobileBridgeStatusSchema,
});

export const PairCodeStatusSchema = z.object({
  code: z.string(),
  expiresAt: z.number(),
  ttlSeconds: z.number().int(),
  serviceMode: z.enum(["cloud_backend", "local_dev"]),
  serviceUrl: z.string(),
  nativeOfferReady: z.boolean(),
  nativeOfferUrl: z.string().nullable(),
  nativeDirectEndpoints: z.array(z.string()),
  consumed: z.boolean(),
  lastError: z.string().nullable(),
});
export type PairCodeStatus = z.infer<typeof PairCodeStatusSchema>;

export const getPairCodeRpc = defineRpc({
  name: "mobile.get_pair_code",
  input: z.object({
    preferredIp: z.string().optional(),
  }),
  output: PairCodeStatusSchema,
});

export const refreshPairCodeRpc = defineRpc({
  name: "mobile.refresh_pair_code",
  input: z.object({
    preferredIp: z.string().optional(),
  }),
  output: PairCodeStatusSchema,
});

export const revokePairCodeRpc = defineRpc({
  name: "mobile.revoke_pair_code",
  input: z.object({}),
  output: z.object({ ok: z.boolean() }),
});

export const engineInstallLogsSub = defineSubscription({
  name: "engine.install.logs",
  input: z.object({}),
  event: z.object({
    engineId: EngineIdSchema,
    phase: z.enum([
      "started",
      "progress",
      "stdout",
      "stderr",
      "configuring",
      "completed",
      "failed",
    ]),
    line: z.string(),
    progress: EngineInstallProgressSchema.optional(),
    timestamp: z.number(),
  }),
});

export const upsertRouteRpc = defineRpc({
  name: "route.upsert",
  input: z.object({
    id: z.string().optional(),
    name: z.string().min(1),
    protocol: RouteProtocolSchema,
    sourceCategory: RouteSourceCategorySchema.optional(),
    baseUrl: z.string().min(1),
    model: z.string().min(1),
    models: z.array(z.string()).optional(),
    tierMapping: TierModelMappingSchema.optional(),
    modelMappings: z.array(ModelMappingRuleSchema).optional(),
    customHeaders: z.record(z.string(), z.string()).optional(),
    timeoutMs: z.number().int().min(5000).max(600000).optional(),
    forceModelRewrite: z.boolean().optional(),
    apiKey: z.string().optional(),
    enabled: z.boolean().default(true),
    setActive: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    route: ModelRouteViewSchema,
  }),
});

export const deleteRouteRpc = defineRpc({
  name: "route.delete",
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ ok: z.boolean() }),
});

export const activateRouteRpc = defineRpc({
  name: "route.activate",
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

export const reorderRouteRpc = defineRpc({
  name: "route.reorder",
  input: z.object({
    id: z.string().min(1),
    direction: z.enum(["up", "down"]),
  }),
  output: z.object({ ok: z.boolean() }),
});

export const resetCircuitRpc = defineRpc({
  name: "route.reset_circuit",
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ ok: z.boolean() }),
});

export const testRouteRpc = defineRpc({
  name: "route.test",
  input: z.object({ id: z.string().min(1) }),
  output: z.object({
    ok: z.boolean(),
    latencyMs: z.number().int(),
    statusCode: z.number().int().nullable(),
    message: z.string(),
  }),
});

export const setRoutedEnginesRpc = defineRpc({
  name: "route.set_engines",
  input: z.object({
    routedEngines: z.array(EngineIdSchema),
  }),
  output: z.object({ ok: z.boolean() }),
});

export const clearGatewayLogsRpc = defineRpc({
  name: "gateway.clear_logs",
  input: z.object({}),
  output: z.object({ ok: z.boolean() }),
});

export const upsertMcpRpc = defineRpc({
  name: "mcp.upsert",
  input: GlobalMcpServerSchema,
  output: z.object({ ok: z.boolean() }),
});

export const deleteMcpRpc = defineRpc({
  name: "mcp.delete",
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ ok: z.boolean() }),
});

export const savePromptRpc = defineRpc({
  name: "prompt.save",
  input: z.object({ globalSystemPrompt: z.string() }),
  output: z.object({ ok: z.boolean() }),
});

export const syncConfigsRpc = defineRpc({
  name: "config.sync_all",
  input: z.object({
    targets: z.array(z.enum(["opencode", "claude", "codex", "dsh"])).optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    summary: z.string(),
    results: z.array(
      z.object({
        target: z.string(),
        path: z.string(),
        ok: z.boolean(),
        message: z.string(),
      }),
    ),
  }),
});

// ---------------------------------------------------------------------------
// Global AI Secretary ("大肥鱼") Schemas & RPC Contracts
// ---------------------------------------------------------------------------

export const SecretarySttModeSchema = z.enum(["cloud_api", "local_daemon"]);
export const SecretaryPetSizeSchema = z.enum(["sm", "md", "lg"]);
export const SecretaryMemoryCategorySchema = z.enum([
  "preference",
  "project",
  "decision",
  "habit",
  "fact",
]);

export const SecretaryConfigViewSchema = z.object({
  enabled: z.boolean(),
  name: z.string(),
  provider: z.union([EngineIdSchema, z.literal("")]),
  routeTarget: z.string(),
  model: z.string(),
  secretaryAgentId: z.string().nullable(),
  sttMode: SecretarySttModeSchema,
  sttBaseUrl: z.string(),
  sttApiKeyMasked: z.string(),
  hasSttApiKey: z.boolean(),
  sttModel: z.string(),
  ttsEnabled: z.boolean(),
  petVisible: z.boolean(),
  petSize: SecretaryPetSizeSchema,
});

export const SecretaryProfileSchema = z.object({
  userName: z.string(),
  personaStyle: z.string(),
  preferredCodingCli: z.string(),
  preferredReviewCli: z.string(),
  projectAliases: z.record(z.string(), z.string()),
  notes: z.string(),
  updatedAt: z.number(),
});

export const SecretaryMemoryItemSchema = z.object({
  id: z.string(),
  category: SecretaryMemoryCategorySchema,
  projectTag: z.string(),
  content: z.string(),
  pinned: z.boolean(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const SecretaryActionCardSchema = z.object({
  id: z.string(),
  kind: z.enum([
    "inspected",
    "dispatched",
    "stopped",
    "handed_off",
    "memory_saved",
    "profile_updated",
  ]),
  title: z.string(),
  detail: z.string(),
  agentId: z.string().nullable(),
  workspaceId: z.string().nullable(),
  provider: z.string().nullable(),
  timestamp: z.number(),
});

export const SecretaryConversationSummarySchema = z.object({
  agentId: z.string(),
  workspaceId: z.string().nullable(),
  workspaceName: z.string(),
  title: z.string(),
  provider: z.string(),
  model: z.string().nullable(),
  status: z.string(),
  cwd: z.string(),
  pendingPermissionsCount: z.number().int(),
  updatedAt: z.string(),
});

export const SecretaryChatMessageSchema = z.object({
  id: z.string(),
  role: z.enum(["user", "assistant"]),
  text: z.string(),
  timestamp: z.string().nullable(),
});

export const SecretaryReadinessReasonCodeSchema = z.enum([
  "ready",
  "engine_installing",
  "no_engine_installed",
  "no_credentials",
  "selected_engine_not_ready",
]);
export type SecretaryReadinessReasonCode = z.infer<typeof SecretaryReadinessReasonCodeSchema>;

export const SecretaryReadinessSchema = z.object({
  ready: z.boolean(),
  reasonCode: SecretaryReadinessReasonCodeSchema,
  title: z.string(),
  detail: z.string(),
  suggestion: z.string(),
  recommendedEngineId: EngineIdSchema.nullable(),
  installPercent: z.number().min(0).max(100).nullable(),
  canOpenEngines: z.boolean(),
  canOpenRoutes: z.boolean(),
});
export type SecretaryReadiness = z.infer<typeof SecretaryReadinessSchema>;

export const SecretaryStateSnapshotSchema = z.object({
  config: SecretaryConfigViewSchema,
  profile: SecretaryProfileSchema,
  memories: z.array(SecretaryMemoryItemSchema),
  readiness: SecretaryReadinessSchema,
  agentId: z.string().nullable(),
  agentProvider: z.string().nullable(),
  agentModel: z.string().nullable(),
  agentStatus: z.string(),
  availableProviders: z.array(
    z.object({
      id: EngineIdSchema,
      name: z.string(),
      installed: z.boolean(),
      paseoEnabled: z.boolean(),
      supportsGatewayEnv: z.boolean(),
      authStatus: z.enum(["logged_in", "logged_out", "unknown"]).optional(),
    }),
  ),
  overview: z.array(SecretaryConversationSummarySchema),
  messages: z.array(SecretaryChatMessageSchema),
  recentActions: z.array(SecretaryActionCardSchema),
  cloudSttReady: z.boolean(),
  cloudSttLabel: z.string().nullable(),
});

export const getSecretaryStateRpc = defineRpc({
  name: "secretary.state",
  input: z.object({}),
  output: SecretaryStateSnapshotSchema,
});

export const sendSecretaryPromptRpc = defineRpc({
  name: "secretary.send",
  input: z.object({
    text: z.string().min(1),
    source: z.enum(["voice", "text"]).optional(),
    interrupt: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    agentId: z.string().nullable(),
    message: z.string(),
  }),
});

export const stopSecretaryRpc = defineRpc({
  name: "secretary.stop",
  input: z.object({}),
  output: z.object({ ok: z.boolean() }),
});

export const stopSecretaryConversationRpc = defineRpc({
  name: "secretary.conversation.stop",
  input: z.object({
    agentId: z.string().min(1),
    reason: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    message: z.string(),
  }),
});

export const resetSecretaryRpc = defineRpc({
  name: "secretary.reset",
  input: z.object({}),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

export const saveSecretaryConfigRpc = defineRpc({
  name: "secretary.config.save",
  input: z.object({
    enabled: z.boolean().optional(),
    name: z.string().optional(),
    provider: z.union([EngineIdSchema, z.literal("")]).optional(),
    routeTarget: z.string().optional(),
    model: z.string().optional(),
    sttMode: SecretarySttModeSchema.optional(),
    sttBaseUrl: z.string().optional(),
    sttApiKey: z.string().optional(),
    sttModel: z.string().optional(),
    ttsEnabled: z.boolean().optional(),
    petVisible: z.boolean().optional(),
    petSize: SecretaryPetSizeSchema.optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    config: SecretaryConfigViewSchema,
    recreated: z.boolean(),
    message: z.string(),
  }),
});

export const saveSecretaryProfileRpc = defineRpc({
  name: "secretary.profile.save",
  input: z.object({
    userName: z.string().optional(),
    personaStyle: z.string().optional(),
    preferredCodingCli: z.string().optional(),
    preferredReviewCli: z.string().optional(),
    projectAliases: z.record(z.string(), z.string()).optional(),
    notes: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    profile: SecretaryProfileSchema,
  }),
});

export const upsertSecretaryMemoryRpc = defineRpc({
  name: "secretary.memory.upsert",
  input: z.object({
    id: z.string().optional(),
    category: SecretaryMemoryCategorySchema.optional(),
    projectTag: z.string().optional(),
    content: z.string().min(1),
    pinned: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    memory: SecretaryMemoryItemSchema,
  }),
});

export const deleteSecretaryMemoryRpc = defineRpc({
  name: "secretary.memory.delete",
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ ok: z.boolean() }),
});

export const transcribeSecretaryAudioRpc = defineRpc({
  name: "secretary.transcribe",
  input: z.object({
    pcm16Base64: z.string().min(1),
    sampleRate: z.number().int().min(8000).max(48000).optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    text: z.string(),
    latencyMs: z.number().int(),
    providerLabel: z.string(),
    error: z.string().nullable(),
  }),
});
