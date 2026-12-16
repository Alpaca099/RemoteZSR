import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useFetchQuery } from "@/data/query";
import { useSessionStore } from "@/stores/session-store";
import type { ProviderSelectionModelRow, ProviderSelectorProvider } from "./provider-selection";

export const CN_HUB_PLUGIN_ID = "cn-engine-hub";
export const CN_HUB_ROUTE_META_KEY = "cn-engine-hub.routeTarget";
export const CN_HUB_MODEL_PREFIX = "__cnhub__:";
export const CN_HUB_DIRECT_TARGET = "direct";

/** Official-only proprietary CLIs that cannot be routed through third-party API gateways. */
const PROPRIETARY_ONLY_PROVIDERS = new Set(["antigravity", "gemini"]);

export interface CnHubRouteModel {
  value: string;
  routeId: string;
  routeName: string;
  modelId: string;
  protocol: "openai" | "anthropic";
  sourceCategory: "vendor" | "relay";
  description: string;
}

export interface CnHubSyncRouteResult {
  ok: boolean;
  action: "hot_switched" | "reloaded" | "saved_only" | "codex_boundary";
  message: string;
}

export function isCnHubModelId(modelId: string | null | undefined): boolean {
  return typeof modelId === "string" && modelId.startsWith(CN_HUB_MODEL_PREFIX);
}

export function toCnHubModelId(routeTarget: string): string {
  return `${CN_HUB_MODEL_PREFIX}${routeTarget}`;
}

export function fromCnHubModelId(modelId: string): string | null {
  if (!modelId.startsWith(CN_HUB_MODEL_PREFIX)) return null;
  const target = modelId.slice(CN_HUB_MODEL_PREFIX.length).trim();
  return target.length > 0 ? target : null;
}

export function supportsCnHubGateway(providerId: string | null | undefined): boolean {
  if (!providerId) return false;
  return !PROPRIETARY_ONLY_PROVIDERS.has(providerId.trim().toLowerCase());
}

export function readCnHubRouteTarget(
  metadata: Readonly<Record<string, JsonValue>> | null | undefined,
): string | null {
  const raw = metadata?.[CN_HUB_ROUTE_META_KEY];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function resolveDisplaySelectedModelId(
  metadata: Readonly<Record<string, JsonValue>> | null | undefined,
  nativeModelId: string | null | undefined,
): string {
  const routeTarget = readCnHubRouteTarget(metadata);
  if (routeTarget && routeTarget.startsWith("route:")) {
    return toCnHubModelId(routeTarget);
  }
  return nativeModelId ?? "";
}

function parseSingleRouteOption(item: unknown): CnHubRouteModel | null {
  if (!item || typeof item !== "object") return null;
  const rec = item as Record<string, unknown>;
  const value = typeof rec.value === "string" ? rec.value : "";
  if (!value.startsWith("route:")) return null;

  const protocol = rec.protocol === "anthropic" ? "anthropic" : "openai";
  const sourceCategory = rec.sourceCategory === "relay" ? "relay" : "vendor";
  const description = typeof rec.description === "string" ? rec.description : "";
  const routeId = typeof rec.routeId === "string" ? rec.routeId : "";
  const routeName = typeof rec.routeName === "string" ? rec.routeName : "";
  const modelId = typeof rec.modelId === "string" ? rec.modelId : "";

  if (modelId && routeName) {
    return { value, routeId, routeName, modelId, protocol, sourceCategory, description };
  }

  // Backwards-compatible fallback parsing from `route:<id>::<model>`
  const payload = value.slice("route:".length);
  const sep = payload.indexOf("::");
  const fallbackModel = sep > 0 ? payload.slice(sep + 2) : payload;
  const label = typeof rec.label === "string" ? rec.label : fallbackModel;
  const labelParts = label.split(" · ");
  return {
    value,
    routeId: sep > 0 ? payload.slice(0, sep) : payload,
    routeName: labelParts.length > 1 ? labelParts[0]! : "自定义 API",
    modelId: fallbackModel,
    protocol,
    sourceCategory,
    description,
  };
}

function parseComposerOptionsResponse(raw: unknown): CnHubRouteModel[] {
  if (!raw || typeof raw !== "object") return [];
  const options = (raw as { options?: unknown }).options;
  if (!Array.isArray(options)) return [];
  const out: CnHubRouteModel[] = [];
  for (const item of options) {
    const parsed = parseSingleRouteOption(item);
    if (parsed) out.push(parsed);
  }
  return out;
}

const EMPTY_ROUTES: readonly CnHubRouteModel[] = [];

export function useCnHubRouteModels(serverId: string | null): {
  routeModels: readonly CnHubRouteModel[];
  refetch: () => void;
} {
  const client = useSessionStore((state) =>
    serverId ? (state.sessions[serverId]?.client ?? null) : null,
  );
  const queryClient = useQueryClient();
  const queryKey = useMemo(
    () => ["cn-engine-hub", "app-route-models", serverId] as const,
    [serverId],
  );

  const query = useFetchQuery({
    queryKey,
    dataShape: "list",
    enabled: Boolean(serverId && client),
    staleTimeMs: 3_000,
    retry: false,
    queryFn: async (): Promise<readonly CnHubRouteModel[]> => {
      if (!client) return EMPTY_ROUTES;
      try {
        const res = await client.invokePluginRpc(CN_HUB_PLUGIN_ID, "hub.composer_options", {});
        return parseComposerOptionsResponse(res);
      } catch {
        return EMPTY_ROUTES;
      }
    },
  });

  const refetch = useCallback(() => {
    if (!serverId) return;
    void queryClient.invalidateQueries({ queryKey });
  }, [queryClient, queryKey, serverId]);

  return {
    routeModels: query.data ?? EMPTY_ROUTES,
    refetch,
  };
}

export async function syncCnHubSessionRoute(
  client: DaemonClient,
  target: string,
  provider?: string | null,
): Promise<CnHubSyncRouteResult> {
  const raw = await client.invokePluginRpc(CN_HUB_PLUGIN_ID, "session.sync_route", {
    provider: provider ?? null,
    target,
  });
  if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    return {
      ok: rec.ok !== false,
      action:
        rec.action === "hot_switched" ||
        rec.action === "reloaded" ||
        rec.action === "codex_boundary"
          ? rec.action
          : "saved_only",
      message: typeof rec.message === "string" ? rec.message : "已更新模型路由",
    };
  }
  return { ok: true, action: "saved_only", message: "已更新模型路由" };
}

function buildRouteRowsForProvider(
  provider: ProviderSelectorProvider,
  routeModels: readonly CnHubRouteModel[],
): ProviderSelectionModelRow[] {
  const vendorRows: ProviderSelectionModelRow[] = [];
  const relayRows: ProviderSelectionModelRow[] = [];

  for (const rm of routeModels) {
    const syntheticId = toCnHubModelId(rm.value);
    const isRelay = rm.sourceCategory === "relay";
    const row: ProviderSelectionModelRow = {
      favoriteKey: `${provider.id}:${syntheticId}`,
      provider: provider.id,
      providerLabel: provider.label,
      modelId: syntheticId,
      modelLabel: rm.modelId,
      description: rm.routeName,
      sourceGroup: rm.sourceCategory,
      sourceTag: isRelay ? "第三方中转站" : "其他厂商",
    };
    if (isRelay) relayRows.push(row);
    else vendorRows.push(row);
  }

  return [...vendorRows, ...relayRows];
}

/**
 * Integrates configured vendor APIs (其他厂商) & third-party relays (第三方中转站)
 * directly into Paseo's native CLI model picker, right alongside each CLI's 官方订阅 models!
 *
 * Also unlocks gateway-capable CLIs (like Claude Code / Codex / OpenCode) whose official
 * login failed or wasn't set up yet, as long as at least one API route is configured.
 */
export function enrichProvidersWithCnHubModels(
  providers: readonly ProviderSelectorProvider[],
  routeModels: readonly CnHubRouteModel[],
): ProviderSelectorProvider[] {
  return providers.map((provider) => {
    const canRoute = supportsCnHubGateway(provider.id);
    const routeRows =
      canRoute && routeModels.length > 0 ? buildRouteRowsForProvider(provider, routeModels) : [];

    if (provider.modelSelection.kind === "models") {
      const officialRows: ProviderSelectionModelRow[] = provider.modelSelection.rows.map((row) => ({
        ...row,
        sourceGroup: row.sourceGroup ?? "official",
        sourceTag: row.sourceTag ?? "官方订阅",
      }));
      return {
        ...provider,
        modelSelection: {
          kind: "models",
          rows: routeRows.length > 0 ? [...officialRows, ...routeRows] : officialRows,
        },
      };
    }

    // Even if official login is missing/errored, allow using the CLI via configured vendor/relay APIs!
    if (provider.modelSelection.kind === "error" && routeRows.length > 0) {
      return {
        ...provider,
        modelSelection: {
          kind: "models",
          rows: routeRows,
        },
      };
    }

    return provider;
  });
}
