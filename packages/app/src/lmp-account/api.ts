import { Platform } from "react-native";
import { i18n } from "@/i18n/i18next";

export interface Computer {
  id: string;
  label: string;
  online: boolean;
}
export interface Device {
  kind?: string;
  id: string;
  label: string;
  current: boolean;
  online: boolean;
  seen: number;
}
export interface Session {
  token: string;
  email: string;
  expiresAt: number;
  uid: string;
}
export interface Binding {
  id: string;
  proof: string;
}

export class AccountError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const DEFAULT_ACCOUNT_API_BASE = "https://api.letmeplay.cn:8446/v1/";
const DEFAULT_RELAY_ENDPOINT = "relay.letmeplay.cn:8446";

function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_ACCOUNT_API_BASE;
  return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

export function resolveAccountApiBaseUrl(): string {
  const envBase = process.env.EXPO_PUBLIC_LMP_ACCOUNT_API_URL?.trim();
  if (envBase) {
    return normalizeBaseUrl(envBase);
  }
  if (Platform.OS === "web") {
    const runtimeBase = (globalThis as { __LMP_ACCOUNT_API_BASE__?: unknown })
      .__LMP_ACCOUNT_API_BASE__;
    if (typeof runtimeBase === "string" && runtimeBase.trim()) {
      return normalizeBaseUrl(runtimeBase);
    }
    if (typeof window !== "undefined") {
      const host = window.location.hostname.toLowerCase();
      if (host === "app.letmeplay.cn" || host === "api.letmeplay.cn" || host === "letmeplay.cn") {
        return "/v1/";
      }
    }
  }
  return DEFAULT_ACCOUNT_API_BASE;
}

export function resolveAccountRelayEndpoint(): string {
  const envRelay = process.env.EXPO_PUBLIC_LMP_RELAY_ENDPOINT?.trim();
  if (envRelay) return envRelay;
  if (Platform.OS === "web") {
    const runtimeRelay = (globalThis as { __LMP_RELAY_ENDPOINT__?: unknown })
      .__LMP_RELAY_ENDPOINT__;
    if (typeof runtimeRelay === "string" && runtimeRelay.trim()) {
      return runtimeRelay.trim();
    }
  }
  return DEFAULT_RELAY_ENDPOINT;
}

function resolveClientPlatform(): "android" | "web" {
  return Platform.OS === "android" ? "android" : "web";
}

function resolveDefaultLoginLabel(): string {
  return Platform.OS === "android"
    ? i18n.t("lmpAccount.api.deviceAndroid")
    : i18n.t("lmpAccount.api.deviceWeb");
}

function resolveDefaultBindLabel(): string {
  return Platform.OS === "android"
    ? i18n.t("lmpAccount.api.myPhone")
    : i18n.t("lmpAccount.api.myBrowser");
}

const messages: Record<string, () => string> = {
  update_required: () => i18n.t("lmpAccount.api.err.update_required"),
  invalid_email: () => i18n.t("lmpAccount.api.err.invalid_email"),
  invalid_code: () => i18n.t("lmpAccount.api.err.invalid_code"),
  code_exhausted: () => i18n.t("lmpAccount.api.err.code_exhausted"),
  code_unavailable: () => i18n.t("lmpAccount.api.err.code_unavailable"),
  code_pending: () => i18n.t("lmpAccount.api.err.code_pending"),
  cooldown: () => i18n.t("lmpAccount.api.err.cooldown"),
  quota: () => i18n.t("lmpAccount.api.err.quota"),
  mail_failed: () => i18n.t("lmpAccount.api.err.mail_failed"),
  disabled: () => i18n.t("lmpAccount.api.err.disabled"),
  invite_required: () => i18n.t("lmpAccount.api.err.invite_required"),
  unbind_code: () => i18n.t("lmpAccount.api.err.unbind_code"),
  binding_required: () => i18n.t("lmpAccount.api.err.binding_required"),
  binding_limit: () => i18n.t("lmpAccount.api.err.binding_limit"),
  host_missing: () => i18n.t("lmpAccount.api.err.host_missing"),
  host_offline: () => i18n.t("lmpAccount.api.err.host_offline"),
  already_bound: () => i18n.t("lmpAccount.api.err.already_bound"),
  disconnected: () => i18n.t("lmpAccount.api.err.disconnected"),
  not_found: () => i18n.t("lmpAccount.api.err.not_found"),
};

export function createAccountApi(request: typeof fetch = fetch) {
  const appVersion = String(
    (require("../../package.json") as { version?: string }).version ?? "0.23.0",
  );

  async function call<T>(path: string, token?: string, body?: object): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), path === "control/release" ? 3000 : 12000);
    try {
      const res = await request(resolveAccountApiBaseUrl() + path, {
        method: body ? "POST" : "GET",
        headers: {
          "Content-Type": "application/json",
          "X-Lmp-Version": appVersion,
          "X-Lmp-Platform": resolveClientPlatform(),
          ...(token ? { Authorization: "Bearer " + token } : {}),
        },
        credentials: "omit",
        signal: controller.signal,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        const fallback =
          res.status === 429
            ? i18n.t("lmpAccount.api.rateLimited")
            : i18n.t("lmpAccount.api.requestFailed");
        const message =
          token && res.status === 401 ? i18n.t("lmpAccount.api.sessionInvalid") : fallback;
        throw new AccountError(
          res.status,
          (data?.error && messages[data.error]?.()) || message,
        );
      }
      return data as T;
    } catch (error) {
      if (error instanceof AccountError) throw error;
      throw new AccountError(0, i18n.t("lmpAccount.api.networkFailed"));
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    send: (email: string) =>
      call<{ retryAfter: number }>("email/send", undefined, {
        email: email.trim(),
      }),
    async verify(email: string, code: string): Promise<Session> {
      const address = email.trim().toLowerCase();
      const result = await call<{
        token: string;
        expiresAt: number;
        user: { id: string };
      }>("email/verify", undefined, {
        email: address,
        code: code.trim(),
        label: resolveDefaultLoginLabel(),
      });
      if (!result.token || !result.user?.id || !(result.expiresAt > Date.now())) {
        throw new AccountError(0, i18n.t("lmpAccount.api.invalidLoginResult"));
      }
      return {
        token: result.token,
        expiresAt: result.expiresAt,
        email: address,
        uid: result.user.id,
      };
    },
    me: (token: string) => call<{ id: string }>("me", token),
    computers: (token: string) => call<{ hosts: Computer[] }>("control/list", token, {}),
    select: (token: string, id: string) =>
      call<{ ticket: string; serverId: string; daemonPublicKeyB64: string }>(
        "control/select",
        token,
        { id },
      ),
    ready: (token: string, id: string) => call<{ ok: boolean }>("control/ready", token, { id }),
    release: (token: string) => call("control/release", token, {}),
    devices: (token: string) => call<{ devices: Device[] }>("bindings", token),
    bind: (token: string, proof: string, label?: string) =>
      call<{ id: string }>("bindings/bind", token, {
        kind: "mobile",
        label: label?.trim() || resolveDefaultBindLabel(),
        proof,
      }),
    connect: (token: string, binding: Binding) =>
      call("bindings/connect", token, { ...binding, kind: "mobile" }),
    pulse: (token: string, binding: Binding) =>
      call("bindings/pulse", token, { ...binding, kind: "mobile" }),
    sendRemoval: (token: string, id: string, email: string) =>
      call("bindings/send-remove", token, { id, email }),
    remove: (token: string, id: string, code: string) =>
      call("bindings/remove", token, { id, code }),
    logout: (token: string) => call("logout", token, {}),
  };
}
