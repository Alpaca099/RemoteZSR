/**
 * Let Me Play (LMP) — Native App 6-Digit Pairing Code Client
 *
 * ============================================================================
 * [COWORKER-PAIR-CODE-HANDOFF] PRODUCTION PAIR-CODE BACKEND URL
 * ----------------------------------------------------------------------------
 * When your production backend is deployed, set ONE value:
 *   1. Recommended: build APK with `EXPO_PUBLIC_LMP_PAIR_SERVICE_URL=https://api.your-domain.cn`
 *   2. Or hardcode `DEFAULT_PRODUCTION_PAIR_CODE_URL` below to `"https://api.your-domain.cn"`
 *
 * Endpoint contract (see `docs/SERVER_RELAY_HANDOFF.md`):
 *   GET <baseUrl>/v1/pair-codes/:code?client=native
 *   -> 200 { ok: true, code, hostName, serverId, nativeOfferUrl, nativeDirectEndpoints, miniProgram, expiresAt }
 *   -> 404 { ok: false, error: "CODE_NOT_FOUND", message }
 *   -> 410 { ok: false, error: "CODE_CONSUMED", message }
 *   -> 429 { ok: false, error: "RATE_LIMITED", message, retryAfterSeconds }
 * ============================================================================
 */
import AsyncStorage from "@react-native-async-storage/async-storage";

// [COWORKER-PAIR-CODE-HANDOFF] Replace "" with your production HTTPS domain (e.g. "https://api.your-domain.cn")
export const DEFAULT_PRODUCTION_PAIR_CODE_URL = "";
export const LOCAL_DEV_PAIR_CODE_URL = "http://127.0.0.1:18766";
const PAIR_SERVICE_STORAGE_KEY = "@lmp:pair-code-service-url";

export interface RedeemedPairCodePayload {
  code: string;
  hostName: string;
  serverId: string | null;
  nativeOfferUrl: string | null;
  nativeDirectEndpoints: string[];
  miniProgram: {
    url: string;
    token: string;
  } | null;
  expiresAt: number;
}

export function normalizeSixDigitPairCode(raw: string): string | null {
  const cleaned = String(raw || "").replace(/[\s-]+/g, "");
  if (!/^\d{6}$/.test(cleaned)) return null;
  return cleaned;
}

export function isSixDigitPairCode(raw: string): boolean {
  return normalizeSixDigitPairCode(raw) !== null;
}

export function normalizePairServiceUrl(raw?: string | null): string {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  return withScheme.replace(/\/+$/, "");
}

export function resolveDefaultPairCodeServiceUrl(): string {
  const fromEnv =
    typeof process !== "undefined" &&
    typeof process.env?.EXPO_PUBLIC_LMP_PAIR_SERVICE_URL === "string"
      ? process.env.EXPO_PUBLIC_LMP_PAIR_SERVICE_URL
      : "";
  return (
    normalizePairServiceUrl(fromEnv) ||
    normalizePairServiceUrl(DEFAULT_PRODUCTION_PAIR_CODE_URL) ||
    LOCAL_DEV_PAIR_CODE_URL
  );
}

export async function loadPairCodeServiceUrl(): Promise<string> {
  try {
    const saved = await AsyncStorage.getItem(PAIR_SERVICE_STORAGE_KEY);
    const normalized = normalizePairServiceUrl(saved);
    if (normalized) return normalized;
  } catch {
    // Fallback to default URL
  }
  return resolveDefaultPairCodeServiceUrl();
}

export async function savePairCodeServiceUrl(url: string): Promise<string> {
  const normalized = normalizePairServiceUrl(url);
  try {
    if (normalized) {
      await AsyncStorage.setItem(PAIR_SERVICE_STORAGE_KEY, normalized);
    } else {
      await AsyncStorage.removeItem(PAIR_SERVICE_STORAGE_KEY);
    }
  } catch {
    // Best-effort persistence
  }
  return normalized || resolveDefaultPairCodeServiceUrl();
}

interface RawRedeemResponse {
  ok?: boolean;
  error?: string;
  message?: string;
  hostName?: string;
  serverId?: string | null;
  nativeOfferUrl?: string | null;
  nativeDirectEndpoints?: unknown;
  miniProgram?: { url?: unknown; token?: unknown } | null;
  expiresAt?: unknown;
}

function readTrimmedString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function throwRedeemError(status: number, data: RawRedeemResponse): never {
  if (status === 410 || data.error === "CODE_CONSUMED") {
    throw new Error(data.message || "该配对码已被使用，请在电脑端点击「换一个新码」");
  }
  if (status === 404 || data.error === "CODE_NOT_FOUND") {
    throw new Error(data.message || "配对码不存在或已过期，请核对电脑端最新 6 位码");
  }
  if (status === 429 || data.error === "RATE_LIMITED") {
    throw new Error(data.message || "尝试过于频繁，请 1 分钟后再试");
  }
  throw new Error(data.message || data.error || `配对服务器返回异常 (HTTP ${status})`);
}

function parseRedeemedPayload(code: string, data: RawRedeemResponse): RedeemedPairCodePayload {
  const nativeDirectEndpoints = Array.isArray(data.nativeDirectEndpoints)
    ? data.nativeDirectEndpoints.filter(
        (item): item is string => typeof item === "string" && item.trim().length > 0,
      )
    : [];
  const mpUrl = readTrimmedString(data.miniProgram?.url);
  const mpToken = readTrimmedString(data.miniProgram?.token);

  return {
    code,
    hostName: readTrimmedString(data.hostName) ?? "LMP 电脑",
    serverId: readTrimmedString(data.serverId),
    nativeOfferUrl: readTrimmedString(data.nativeOfferUrl),
    nativeDirectEndpoints,
    miniProgram: mpUrl && mpToken ? { url: mpUrl, token: mpToken } : null,
    expiresAt: typeof data.expiresAt === "number" ? data.expiresAt : 0,
  };
}

export async function redeemPairCode(input: {
  code: string;
  serviceUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<RedeemedPairCodePayload> {
  const code = normalizeSixDigitPairCode(input.code);
  if (!code) {
    throw new Error("请输入有效的 6 位数字配对码");
  }
  const baseUrl = normalizePairServiceUrl(input.serviceUrl) || resolveDefaultPairCodeServiceUrl();
  const fetcher = input.fetchImpl ?? fetch;

  let res: Response;
  try {
    res = await fetcher(`${baseUrl}/v1/pair-codes/${encodeURIComponent(code)}?client=native`, {
      method: "GET",
      headers: { accept: "application/json" },
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`无法连接配对服务器（${baseUrl}）：${detail}`, { cause: err });
  }

  const data = (await res.json().catch(() => ({}))) as RawRedeemResponse;
  if (!res.ok || data.ok === false) {
    throwRedeemError(res.status, data);
  }
  return parseRedeemedPayload(code, data);
}
