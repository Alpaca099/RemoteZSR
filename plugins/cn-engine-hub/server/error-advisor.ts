import { ENGINE_CATALOG, type EngineId } from "../shared/contracts.js";
import { serverText } from "./i18n.js";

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
  return provider?.trim() || serverText("errorAdvisor.currentEngine");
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
          label: serverText("errorAdvisor.switchFallback", { name: ctx.fallbackRoute.name }),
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
        label: serverText("errorAdvisor.openLogin", { name: engineName }),
        primary: !fallbackAction,
        engineId,
      });
      actions.push({ id: "open_routes", label: serverText("errorAdvisor.openRoutes") });

      return {
        code: "auth_missing_official",
        title: serverText("errorAdvisor.authMissing.title", { engine: engineName }),
        message: fallbackAction
          ? serverText("errorAdvisor.authMissing.messageFallback", {
              engine: engineName,
              route: ctx.fallbackRoute!.name,
            })
          : serverText("errorAdvisor.authMissing.message", { engine: engineName }),
        hint: serverText("errorAdvisor.authMissing.hint"),
        rawDetail: cleanRaw,
        actions,
      };
    }

    return {
      code: "auth_invalid_api_key",
      title: serverText("errorAdvisor.invalidKey.title"),
      message: serverText("errorAdvisor.invalidKey.message"),
      hint: serverText("errorAdvisor.invalidKey.hint"),
      rawDetail: cleanRaw,
      actions: [
        { id: "open_routes", label: serverText("errorAdvisor.invalidKey.checkLabel"), primary: true },
        { id: "open_model_picker", label: serverText("errorAdvisor.invalidKey.switchModel") },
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
    actions.push({
      id: "open_model_picker",
      label: serverText("errorAdvisor.rateLimit.switchHot"),
      primary: actions.length === 0,
    });
    actions.push({
      id: "open_routes",
      label: serverText("errorAdvisor.rateLimit.checkQuota"),
    });

    return {
      code: "rate_limit_or_quota",
      title: serverText("errorAdvisor.rateLimit.title"),
      message: serverText("errorAdvisor.rateLimit.message"),
      hint: serverText("errorAdvisor.rateLimit.hint"),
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
      label: serverText("errorAdvisor.network.switchDomestic"),
      primary: !fallbackAction,
    });
    return {
      code: "network_unreachable",
      title: serverText("errorAdvisor.network.title"),
      message: serverText("errorAdvisor.network.message"),
      hint: serverText("errorAdvisor.network.hint"),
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
      title: serverText("errorAdvisor.modelNotFound.title"),
      message: serverText("errorAdvisor.modelNotFound.message"),
      hint: serverText("errorAdvisor.modelNotFound.hint"),
      rawDetail: cleanRaw,
      actions: [
        { id: "open_model_picker", label: serverText("errorAdvisor.modelNotFound.switchAvailable"), primary: true },
        { id: "open_routes", label: serverText("errorAdvisor.modelNotFound.configureMapping") },
      ],
    };
  }

  // 5. Generic fallback
  const actions: ErrorRecoveryAction[] = [];
  if (fallbackAction) actions.push(fallbackAction);
  actions.push({
    id: "open_model_picker",
    label: serverText("errorAdvisor.unknown.switchRetry"),
    primary: !fallbackAction,
  });
  actions.push({ id: "open_routes", label: serverText("errorAdvisor.unknown.openRoutes") });

  return {
    code: "unknown_system_error",
    title: serverText("errorAdvisor.unknown.title", { engine: engineName }),
    message: serverText("errorAdvisor.unknown.message"),
    hint: serverText("errorAdvisor.unknown.hint"),
    rawDetail: cleanRaw,
    actions,
  };
}
