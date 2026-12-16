import { ENGINE_CATALOG, type EngineId } from "../shared/contracts.js";

export type ErrorAdviceCode =
  | "auth_missing_official"
  | "auth_invalid_api_key"
  | "network_unreachable"
  | "rate_limit_or_quota"
  | "model_not_found"
  | "unknown_system_error";

export interface ErrorRecoveryAction {
  id: "switch_route_retry" | "open_login" | "open_routes" | "open_model_picker";
  label: string;
  primary?: boolean;
  routeTarget?: string;
  engineId?: string;
}

export interface FriendlyErrorAdvice {
  code: ErrorAdviceCode;
  title: string;
  message: string;
  hint: string;
  rawDetail: string;
  actions: ErrorRecoveryAction[];
}

export interface ErrorAdvisorContext {
  provider?: string | null;
  routeTarget?: string | null;
  fallbackRoute?: {
    id: string;
    name: string;
    model: string;
  } | null;
}

const SYSTEM_ERROR_PREFIX = /^\s*\[System Error\]\s*/i;

export function isSystemErrorText(text: string | null | undefined): boolean {
  if (!text) return false;
  return SYSTEM_ERROR_PREFIX.test(text);
}

export function stripSystemErrorPrefix(text: string): string {
  return text.replace(SYSTEM_ERROR_PREFIX, "").trim();
}

function resolveEngineDisplayName(provider: string | null | undefined): string {
  const clean = provider?.trim().toLowerCase() ?? "";
  const match = ENGINE_CATALOG.find((e) => e.id === clean);
  if (match) return match.name;
  return provider?.trim() || "当前 CLI 引擎";
}

function supportsGateway(provider: string | null | undefined): boolean {
  const clean = provider?.trim().toLowerCase() ?? "";
  const match = ENGINE_CATALOG.find((e) => e.id === clean);
  return match ? match.supportsGatewayEnv : true;
}

export function classifyFriendlyError(
  rawText: string,
  ctx: ErrorAdvisorContext = {},
): FriendlyErrorAdvice {
  const cleanRaw = stripSystemErrorPrefix(rawText);
  const lower = cleanRaw.toLowerCase();
  const engineName = resolveEngineDisplayName(ctx.provider);
  const engineId = (ctx.provider?.trim().toLowerCase() || undefined) as EngineId | undefined;
  const canUseGateway = supportsGateway(ctx.provider);
  const isOfficialUrl =
    lower.includes("api.openai.com") ||
    lower.includes("chatgpt.com") ||
    lower.includes("api.anthropic.com") ||
    lower.includes("generativelanguage.googleapis.com");
  const isGatewayTarget = Boolean(ctx.routeTarget && ctx.routeTarget.startsWith("route:"));

  const fallbackAction: ErrorRecoveryAction | null =
    canUseGateway && ctx.fallbackRoute
      ? {
          id: "switch_route_retry",
          label: `一键改用「${ctx.fallbackRoute.name}」并重试`,
          primary: true,
          routeTarget: `route:${ctx.fallbackRoute.id}::${ctx.fallbackRoute.model}`,
        }
      : null;

  // 1. Auth missing / 401 / invalid key
  if (
    lower.includes("401") ||
    lower.includes("unauthorized") ||
    lower.includes("missing bearer") ||
    lower.includes("not logged in") ||
    lower.includes("authentication_error") ||
    lower.includes("invalid_api_key") ||
    lower.includes("invalid x-api-key") ||
    lower.includes("please run /login") ||
    lower.includes("login required")
  ) {
    if (isOfficialUrl || !isGatewayTarget) {
      const actions: ErrorRecoveryAction[] = [];
      if (fallbackAction) actions.push(fallbackAction);
      actions.push({
        id: "open_login",
        label: `去登录 ${engineName} 官方账号`,
        primary: !fallbackAction,
        engineId,
      });
      actions.push({ id: "open_routes", label: "管理 API 路由" });

      return {
        code: "auth_missing_official",
        title: `${engineName} 官方账号未登录或认证已失效`,
        message: fallbackAction
          ? `当前对话正在直连官方接口，但本机尚未登录 ${engineName} 官方账号。你可以直接一键改用已配置好的「${ctx.fallbackRoute!.name}」继续当前对话，或前往登录官方账号。`
          : `当前对话正在直连官方接口，但本机尚未登录 ${engineName} 官方账号。请先完成官方登录，或在「API 路由」添加 DeepSeek / 智谱 / Kimi 等国内模型。`,
        hint: "提示：若你想用国内 API 而不买海外官方订阅，直接点击一键切换即可自动接管当前对话。",
        rawDetail: cleanRaw,
        actions,
      };
    }

    return {
      code: "auth_invalid_api_key",
      title: "第三方 API 密钥无效或已失效 (401)",
      message:
        "当前线路的 API Key 被上游拒绝，请检查是否填写完整、余额是否充足，或切换至其他可用线路。",
      hint: "可在「API 路由」点击「测速」快速验证 Key 与接口地址是否正确。",
      rawDetail: cleanRaw,
      actions: [
        { id: "open_routes", label: "检查 API 密钥", primary: true },
        { id: "open_model_picker", label: "切换其他模型" },
      ],
    };
  }

  // 2. Rate limit / quota exhausted (429)
  if (
    lower.includes("429") ||
    lower.includes("rate limit") ||
    lower.includes("rate_limit") ||
    lower.includes("insufficient_quota") ||
    lower.includes("exceeded your current quota") ||
    lower.includes("too many requests") ||
    lower.includes("balance") ||
    lower.includes("quota")
  ) {
    const actions: ErrorRecoveryAction[] = [];
    if (fallbackAction && !isGatewayTarget) actions.push(fallbackAction);
    actions.push({ id: "open_model_picker", label: "热切其他模型", primary: actions.length === 0 });
    actions.push({ id: "open_routes", label: "检查额度 / 备用线路" });

    return {
      code: "rate_limit_or_quota",
      title: "上游接口触发限流或额度不足 (429)",
      message: "当前账号或 API 线路请求频率过高或余额已用尽，建议临时切换至其他模型线路继续对话。",
      hint: "在「API 路由」配置多条同协议线路后，本地网关会在遇到 429 时自动故障转移。",
      rawDetail: cleanRaw,
      actions,
    };
  }

  // 3. Network / proxy / TLS failure
  if (
    lower.includes("econnrefused") ||
    lower.includes("etimedout") ||
    lower.includes("enotfound") ||
    lower.includes("econnreset") ||
    lower.includes("fetch failed") ||
    lower.includes("network") ||
    lower.includes("socket hang up") ||
    lower.includes("proxy") ||
    lower.includes("certificate") ||
    lower.includes("timed out")
  ) {
    const actions: ErrorRecoveryAction[] = [];
    if (fallbackAction) actions.push(fallbackAction);
    actions.push({
      id: "open_routes",
      label: "切换到国内直连 API",
      primary: !fallbackAction,
    });
    return {
      code: "network_unreachable",
      title: "无法连接到上游模型服务器",
      message: "可能是海外厂商接口受当前网络环境限制无法直连，或本地代理端口未开启。",
      hint: "建议优先改用国内厂商 API（如 DeepSeek / 智谱 / Kimi），或在桌面端设置中检查海外引擎 HTTP 代理。",
      rawDetail: cleanRaw,
      actions,
    };
  }

  // 4. Model not found / unsupported
  if (
    lower.includes("404") ||
    lower.includes("model_not_found") ||
    lower.includes("does not exist") ||
    lower.includes("unsupported model") ||
    lower.includes("unknown model")
  ) {
    return {
      code: "model_not_found",
      title: "所选模型不存在或当前线路不支持",
      message:
        "上游接口未能识别当前模型名称，建议切换为该线路支持的模型，或在 API 路由中开启模型映射。",
      hint: "点击顶部模型胶囊可立刻切换到其他可用模型。",
      rawDetail: cleanRaw,
      actions: [
        { id: "open_model_picker", label: "切换可用模型", primary: true },
        { id: "open_routes", label: "配置模型映射" },
      ],
    };
  }

  // 5. Generic fallback
  const actions: ErrorRecoveryAction[] = [];
  if (fallbackAction) actions.push(fallbackAction);
  actions.push({ id: "open_model_picker", label: "切换模型重试", primary: !fallbackAction });
  actions.push({ id: "open_routes", label: "查看 API 路由" });

  return {
    code: "unknown_system_error",
    title: `${engineName} 执行遇到异常`,
    message:
      "上游模型服务返回了异常状态，你可以尝试切换其他模型线路重试，或展开下方技术详情查看原因。",
    hint: "如果持续报错，建议在「API 路由」测速检查线路连通性。",
    rawDetail: cleanRaw,
    actions,
  };
}
