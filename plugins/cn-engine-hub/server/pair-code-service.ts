/**
 * Let Me Play (LMP) — Unified 6-Digit Short Pairing Code Service
 *
 * ============================================================================
 * [COWORKER-PAIR-CODE-HANDOFF] BACKEND SERVER INTERFACE (v1)
 * ----------------------------------------------------------------------------
 * When your production pair-code backend is deployed, configure ONE URL:
 *   - Desktop Settings -> 引擎与模型中枢 -> 6 位配对码后端服务地址
 *   - Or env: `LMP_PAIR_CODE_SERVICE_URL=https://api.your-domain.cn`
 *
 * Your backend only needs 3 lightweight stateless endpoints (Redis TTL = 300s):
 *   1. POST   /v1/pair-codes        (Desktop registers payload -> returns 6-digit code)
 *   2. GET    /v1/pair-codes/:code  (Mobile redeems 6-digit code -> atomic single-use consume)
 *   3. DELETE /v1/pair-codes/:code  (Desktop revokes active code via `X-LMP-Revoke-Secret`)
 *
 * Until a cloud backend URL is configured, Desktop automatically falls back to
 * `LocalPairCodeStore` mounted at the exact same `/v1/pair-codes` paths on
 * MobileBridgeServer (`:18766`) so Android Emulator & WeChat DevTools can test
 * the full 6-digit flow immediately with zero protocol changes.
 *
 * Full OpenAPI spec + runnable Node.js reference server:
 *   `docs/SERVER_RELAY_HANDOFF.md` & `docs/pair-code-server-reference.mjs`
 * ============================================================================
 */
import { serverText } from "./i18n.js";
import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export const PAIR_CODE_TTL_SECONDS = 300;
export const PAIR_CODE_LENGTH = 6;

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_ATTEMPTS = 8;
const DEFAULT_APP_BASE_URL = "https://app.paseo.sh";
const DEFAULT_RELAY_ENDPOINT = "relay.paseo.sh:443";

export interface PairCodeMiniProgramPayload {
  url: string;
  token: string;
}

export interface PairCodePayload {
  version: 1;
  hostName: string;
  serverId: string | null;
  /** Standard Paseo V2 E2EE offer URL (`https://app.paseo.sh/#offer=...`) when relay is enabled. */
  nativeOfferUrl: string | null;
  /** Direct daemon endpoints (e.g. `127.0.0.1:6788`, `192.168.1.8:6788`) for LAN/emulator direct connect. */
  nativeDirectEndpoints: string[];
  /** WeChat Mini Program bridge credentials. */
  miniProgram: PairCodeMiniProgramPayload;
}

export interface ActivePairCodeSession {
  code: string;
  expiresAt: number;
  ttlSeconds: number;
  serviceMode: "cloud_backend" | "local_dev";
  serviceUrl: string;
  nativeOfferReady: boolean;
  nativeOfferUrl: string | null;
  nativeDirectEndpoints: string[];
  consumed: boolean;
  lastError: string | null;
}

export type LocalRedeemOutcome =
  | {
      status: 200;
      body: {
        ok: true;
        code: string;
        expiresAt: number;
      } & PairCodePayload;
    }
  | {
      status: 400 | 404 | 410 | 429;
      body: {
        ok: false;
        error: "INVALID_CODE" | "CODE_NOT_FOUND" | "CODE_CONSUMED" | "RATE_LIMITED";
        message: string;
        retryAfterSeconds?: number;
      };
    };

export interface NativeDaemonOfferSnapshot {
  serverId: string | null;
  relayEnabled: boolean;
  nativeOfferUrl: string | null;
  nativeDirectEndpoints: string[];
}

function safeSecretEquals(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function normalizeSixDigitCode(raw: string): string | null {
  const digits = String(raw || "").replace(/[\s-]+/g, "");
  if (!/^\d{6}$/.test(digits)) return null;
  return digits;
}

export function normalizeServiceBaseUrl(raw?: string | null): string {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  return trimmed.replace(/\/+$/, "");
}

function parseListenPort(listen: unknown): { host: string; port: number } {
  if (typeof listen === "string" && listen.trim()) {
    const trimmed = listen.trim();
    const lastColon = trimmed.lastIndexOf(":");
    if (lastColon > 0) {
      const host = trimmed.slice(0, lastColon).replace(/^\[|\]$/g, "");
      const port = Number.parseInt(trimmed.slice(lastColon + 1), 10);
      if (Number.isFinite(port) && port >= 1 && port <= 65535) {
        return { host, port };
      }
    }
  }
  return { host: "127.0.0.1", port: 6788 };
}

/**
 * Inspects `PASEO_HOME` (`config.json`, `server-id`, `daemon-keypair.json`) to construct
 * both the standard V2 E2EE pairing offer URL (when relay is enabled) and direct endpoints
 * (for LAN / Android Emulator `adb reverse` connections).
 */
export function readNativeDaemonOfferSnapshot(
  paseoHome: string,
  lanIps: readonly string[],
): NativeDaemonOfferSnapshot {
  let serverId: string | null = null;
  const serverIdPath = path.join(paseoHome, "server-id");
  if (existsSync(serverIdPath)) {
    try {
      const raw = readFileSync(serverIdPath, "utf8").trim();
      if (raw) serverId = raw;
    } catch {
      // Ignore unreadable server-id
    }
  }

  let daemonConfig: {
    listen?: string;
    relay?: {
      enabled?: boolean;
      endpoint?: string;
      publicEndpoint?: string;
      useTls?: boolean;
      publicUseTls?: boolean;
    };
  } = {};
  const configPath = path.join(paseoHome, "config.json");
  if (existsSync(configPath)) {
    try {
      const parsed = JSON.parse(readFileSync(configPath, "utf8")) as {
        daemon?: typeof daemonConfig;
      };
      if (parsed?.daemon && typeof parsed.daemon === "object") {
        daemonConfig = parsed.daemon;
      }
    } catch {
      // Ignore malformed config.json
    }
  }

  const { host, port } = parseListenPort(daemonConfig.listen);
  const directEndpoints: string[] = [];
  const isLoopbackOnly = host === "127.0.0.1" || host === "localhost" || host === "::1";
  if (!isLoopbackOnly) {
    for (const ip of lanIps) {
      if (ip && !directEndpoints.includes(`${ip}:${port}`)) {
        directEndpoints.push(`${ip}:${port}`);
      }
    }
  }
  const loopbackEndpoint = `127.0.0.1:${port}`;
  if (!directEndpoints.includes(loopbackEndpoint)) {
    directEndpoints.push(loopbackEndpoint);
  }

  const relayEnabled = daemonConfig.relay?.enabled === true;
  let nativeOfferUrl: string | null = null;
  if (relayEnabled && serverId) {
    const keypairPath = path.join(paseoHome, "daemon-keypair.json");
    if (existsSync(keypairPath)) {
      try {
        const keypair = JSON.parse(readFileSync(keypairPath, "utf8")) as {
          publicKeyB64?: unknown;
        };
        if (typeof keypair.publicKeyB64 === "string" && keypair.publicKeyB64.length > 0) {
          const relayEndpoint =
            daemonConfig.relay?.publicEndpoint ||
            daemonConfig.relay?.endpoint ||
            process.env.PASEO_RELAY_PUBLIC_ENDPOINT ||
            process.env.PASEO_RELAY_ENDPOINT ||
            DEFAULT_RELAY_ENDPOINT;
          const useTls =
            daemonConfig.relay?.publicUseTls ??
            daemonConfig.relay?.useTls ??
            relayEndpoint === DEFAULT_RELAY_ENDPOINT;
          const offer = {
            v: 2 as const,
            serverId,
            daemonPublicKeyB64: keypair.publicKeyB64,
            relay: {
              endpoint: relayEndpoint,
              useTls,
            },
            minimumSecurityMode: "protected" as const,
          };
          const encoded = Buffer.from(JSON.stringify(offer), "utf8").toString("base64url");
          nativeOfferUrl = `${DEFAULT_APP_BASE_URL}/#offer=${encoded}`;
        }
      } catch {
        // Ignore unreadable daemon-keypair.json
      }
    }
  }

  return {
    serverId,
    relayEnabled,
    nativeOfferUrl,
    nativeDirectEndpoints: directEndpoints,
  };
}

interface StoredLocalEntry {
  code: string;
  payload: PairCodePayload;
  expiresAt: number;
  revokeSecret: string;
  consumedAt: number | null;
}

/**
 * In-memory pair-code store matching the exact production backend contract:
 * 6-digit CSPRNG codes, 5-minute TTL, atomic single-use consumption, and per-IP rate limiting.
 */
export class LocalPairCodeStore {
  private readonly entries = new Map<string, StoredLocalEntry>();
  private readonly ipAttempts = new Map<string, number[]>();

  private prune(now = Date.now()): void {
    for (const [code, entry] of this.entries.entries()) {
      // Keep consumed entries briefly (60s) so second redeem gets a clear 410 CODE_CONSUMED
      const expireDeadline =
        entry.consumedAt !== null
          ? Math.min(entry.expiresAt, entry.consumedAt + 60_000)
          : entry.expiresAt;
      if (now >= expireDeadline) {
        this.entries.delete(code);
      }
    }
    for (const [ip, timestamps] of this.ipAttempts.entries()) {
      const recent = timestamps.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
      if (recent.length === 0) {
        this.ipAttempts.delete(ip);
      } else {
        this.ipAttempts.set(ip, recent);
      }
    }
  }

  private checkRateLimit(clientIp: string, now: number): number | null {
    const key = clientIp || "unknown";
    const recent = (this.ipAttempts.get(key) ?? []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
    if (recent.length >= RATE_LIMIT_MAX_ATTEMPTS) {
      const oldest = recent[0] ?? now;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((RATE_LIMIT_WINDOW_MS - (now - oldest)) / 1000),
      );
      return retryAfterSeconds;
    }
    recent.push(now);
    this.ipAttempts.set(key, recent);
    return null;
  }

  create(
    payload: PairCodePayload,
    ttlSeconds = PAIR_CODE_TTL_SECONDS,
    now = Date.now(),
  ): { code: string; expiresAt: number; ttlSeconds: number; revokeSecret: string } {
    this.prune(now);
    const boundedTtl = Math.max(30, Math.min(900, Math.round(ttlSeconds)));
    let code = "";
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const candidate = String(randomInt(0, 1_000_000)).padStart(PAIR_CODE_LENGTH, "0");
      if (!this.entries.has(candidate)) {
        code = candidate;
        break;
      }
    }
    if (!code) {
      code = String(randomInt(0, 1_000_000)).padStart(PAIR_CODE_LENGTH, "0");
    }
    const revokeSecret = `rev_${randomBytes(16).toString("hex")}`;
    const expiresAt = now + boundedTtl * 1000;
    this.entries.set(code, {
      code,
      payload,
      expiresAt,
      revokeSecret,
      consumedAt: null,
    });
    return { code, expiresAt, ttlSeconds: boundedTtl, revokeSecret };
  }

  redeem(rawCode: string, clientIp: string, now = Date.now()): LocalRedeemOutcome {
    this.prune(now);
    const retryAfter = this.checkRateLimit(clientIp, now);
    if (retryAfter !== null) {
      return {
        status: 429,
        body: {
          ok: false,
          error: "RATE_LIMITED",
          message: serverText("pc.tooManyAttempts", { seconds: retryAfter }),
          retryAfterSeconds: retryAfter,
        },
      };
    }

    const code = normalizeSixDigitCode(rawCode);
    if (!code) {
      return {
        status: 400,
        body: {
          ok: false,
          error: "INVALID_CODE",
          message: serverText("pc.enterCode"),
        },
      };
    }

    const entry = this.entries.get(code);
    if (!entry || now >= entry.expiresAt) {
      return {
        status: 404,
        body: {
          ok: false,
          error: "CODE_NOT_FOUND",
          message: serverText("pc.notFoundOrExpired"),
        },
      };
    }

    if (entry.consumedAt !== null) {
      return {
        status: 410,
        body: {
          ok: false,
          error: "CODE_CONSUMED",
          message: serverText("pc.used"),
        },
      };
    }

    entry.consumedAt = now;
    return {
      status: 200,
      body: {
        ok: true,
        code: entry.code,
        expiresAt: entry.expiresAt,
        ...entry.payload,
      },
    };
  }

  revoke(rawCode: string, revokeSecret?: string): boolean {
    const code = normalizeSixDigitCode(rawCode);
    if (!code) return false;
    const entry = this.entries.get(code);
    if (!entry) return false;
    if (revokeSecret && !safeSecretEquals(revokeSecret, entry.revokeSecret)) {
      return false;
    }
    this.entries.delete(code);
    return true;
  }

  isConsumed(rawCode: string): boolean {
    const code = normalizeSixDigitCode(rawCode);
    if (!code) return false;
    const entry = this.entries.get(code);
    return entry ? entry.consumedAt !== null : false;
  }
}

interface ActiveCodeRecord {
  code: string;
  expiresAt: number;
  ttlSeconds: number;
  revokeSecret: string;
  serviceMode: "cloud_backend" | "local_dev";
  serviceUrl: string;
  payload: PairCodePayload;
}

/**
 * Coordinates 6-digit pair code lifecycle on Desktop:
 * - Delegates to coworker's cloud backend (`POST/DELETE /v1/pair-codes`) when configured
 * - Falls back seamlessly to `LocalPairCodeStore` (`:18766`) during local dev / LAN testing
 */
export class PairCodeManager {
  readonly localStore = new LocalPairCodeStore();
  private active: ActiveCodeRecord | null = null;
  private lastError: string | null = null;

  constructor(private readonly getCloudServiceUrl: () => string) {}

  private resolveCloudUrl(): string {
    return normalizeServiceBaseUrl(
      this.getCloudServiceUrl() || process.env.LMP_PAIR_CODE_SERVICE_URL || "",
    );
  }

  private toView(
    record: ActiveCodeRecord | null,
    fallbackUrl: string,
    snapshot: Pick<PairCodePayload, "nativeOfferUrl" | "nativeDirectEndpoints">,
  ): ActivePairCodeSession {
    const cloudUrl = this.resolveCloudUrl();
    const defaultMode: "cloud_backend" | "local_dev" = cloudUrl ? "cloud_backend" : "local_dev";
    if (!record) {
      return {
        code: "",
        expiresAt: 0,
        ttlSeconds: PAIR_CODE_TTL_SECONDS,
        serviceMode: defaultMode,
        serviceUrl: cloudUrl || fallbackUrl,
        nativeOfferReady: Boolean(snapshot.nativeOfferUrl),
        nativeOfferUrl: snapshot.nativeOfferUrl,
        nativeDirectEndpoints: snapshot.nativeDirectEndpoints,
        consumed: false,
        lastError: this.lastError,
      };
    }
    const consumed =
      record.serviceMode === "local_dev" ? this.localStore.isConsumed(record.code) : false;
    return {
      code: record.code,
      expiresAt: record.expiresAt,
      ttlSeconds: record.ttlSeconds,
      serviceMode: record.serviceMode,
      serviceUrl: record.serviceUrl,
      nativeOfferReady: Boolean(record.payload.nativeOfferUrl),
      nativeOfferUrl: record.payload.nativeOfferUrl,
      nativeDirectEndpoints: record.payload.nativeDirectEndpoints,
      consumed,
      lastError: this.lastError,
    };
  }

  async ensureActive(
    payload: PairCodePayload,
    localFallbackUrl: string,
  ): Promise<ActivePairCodeSession> {
    const now = Date.now();
    const cloudUrl = this.resolveCloudUrl();
    const desiredMode: "cloud_backend" | "local_dev" = cloudUrl ? "cloud_backend" : "local_dev";
    const desiredUrl = cloudUrl || localFallbackUrl;

    if (
      this.active &&
      this.active.serviceMode === desiredMode &&
      this.active.serviceUrl === desiredUrl &&
      this.active.expiresAt - now > 15_000 &&
      !(desiredMode === "local_dev" && this.localStore.isConsumed(this.active.code))
    ) {
      return this.toView(this.active, localFallbackUrl, payload);
    }

    return this.refresh(payload, localFallbackUrl);
  }

  async refresh(
    payload: PairCodePayload,
    localFallbackUrl: string,
  ): Promise<ActivePairCodeSession> {
    await this.revokeActive();
    this.lastError = null;
    const cloudUrl = this.resolveCloudUrl();

    if (cloudUrl) {
      try {
        const res = await fetch(`${cloudUrl}/v1/pair-codes`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...payload,
            ttlSeconds: PAIR_CODE_TTL_SECONDS,
          }),
          signal: AbortSignal.timeout(8_000),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          code?: string;
          expiresAt?: number;
          ttlSeconds?: number;
          revokeSecret?: string;
          message?: string;
          error?: string;
        };
        const normalizedCode = normalizeSixDigitCode(data.code ?? "");
        if (!res.ok || !normalizedCode) {
          throw new Error(
          data.message ||
            data.error ||
            serverText("pc.httpError", { status: res.status }),
        );
        }
        const ttlSeconds =
          typeof data.ttlSeconds === "number" && data.ttlSeconds > 0
            ? data.ttlSeconds
            : PAIR_CODE_TTL_SECONDS;
        const expiresAt =
          typeof data.expiresAt === "number" && data.expiresAt > Date.now()
            ? data.expiresAt
            : Date.now() + ttlSeconds * 1000;
        this.active = {
          code: normalizedCode,
          expiresAt,
          ttlSeconds,
          revokeSecret: typeof data.revokeSecret === "string" ? data.revokeSecret : "",
          serviceMode: "cloud_backend",
          serviceUrl: cloudUrl,
          payload,
        };
        return this.toView(this.active, localFallbackUrl, payload);
      } catch (err) {
        this.lastError = serverText("pc.cloudUnreachable", {
          url: cloudUrl,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const created = this.localStore.create(payload, PAIR_CODE_TTL_SECONDS);
    this.active = {
      code: created.code,
      expiresAt: created.expiresAt,
      ttlSeconds: created.ttlSeconds,
      revokeSecret: created.revokeSecret,
      serviceMode: "local_dev",
      serviceUrl: localFallbackUrl,
      payload,
    };
    return this.toView(this.active, localFallbackUrl, payload);
  }

  async revokeActive(): Promise<void> {
    const current = this.active;
    this.active = null;
    if (!current) return;
    if (current.serviceMode === "local_dev") {
      this.localStore.revoke(current.code);
      return;
    }
    try {
      await fetch(`${current.serviceUrl}/v1/pair-codes/${encodeURIComponent(current.code)}`, {
        method: "DELETE",
        headers: current.revokeSecret ? { "x-lmp-revoke-secret": current.revokeSecret } : undefined,
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      // Best-effort remote revoke
    }
  }

  getActiveView(
    localFallbackUrl: string,
    snapshot: Pick<PairCodePayload, "nativeOfferUrl" | "nativeDirectEndpoints">,
  ): ActivePairCodeSession {
    if (this.active && Date.now() >= this.active.expiresAt) {
      this.active = null;
    }
    return this.toView(this.active, localFallbackUrl, snapshot);
  }
}
