/**
 * ============================================================================
 * [COWORKER-RELAY-HANDOFF] Pluggable Mobile / Mini Program Relay Transport
 * ============================================================================
 *
 * Read `docs/SERVER_RELAY_HANDOFF.md` for the full server integration blueprint.
 *
 * WHY THIS ADAPTER EXISTS:
 * - Paseo's built-in daemon relay (`relay.paseo.sh:443`) still works out-of-the-box
 *   for native Paseo clients / Web / Desktop remote pairing (see
 *   `packages/server/src/server/config.ts` -> `DEFAULT_RELAY_ENDPOINT`).
 * - WeChat Mini Program (`packages/miniprogram`) speaks standard HTTPS + WSS
 *   (`wx.request` + `wx.connectSocket`) against an ICP-filed Chinese domain in
 *   production, and direct LAN HTTP/WS during local development.
 *
 * HOW YOUR SERVER COWORKER (OR THEIR AGENT) PLUGS IN A SELF-HOSTED CHINA RELAY:
 *
 *   Option A — Zero-code Reverse Proxy (fastest: Nginx / Frp / Cloudflare Tunnel / Caddy)
 *     1. Forward `https://lmp.your-domain.com` -> PC `http://127.0.0.1:18766`
 *        (including `Upgrade: websocket` on `/ws`).
 *     2. Set `mobileRelayMode = "public_reverse_proxy"` and
 *        `mobilePublicUrl = "https://lmp.your-domain.com"` in LMP Settings (or env
 *        `LMP_MOBILE_PUBLIC_URL`). No code change required!
 *
 *   Option B — Multi-Tenant Outbound WSS Reverse Tunnel (recommended for SaaS users
 *              behind home NAT with no public IP and no frp client setup)
 *     1. Implement `OutboundWssRelayAdapter.connect()` below to open an outbound
 *        WebSocket from PC -> `wss://relay.your-domain.com/lmp-host` carrying
 *        `hostId` + `pairingToken` (or device certificate).
 *     2. Your server allocates a public base URL for this PC, e.g.:
 *          `https://relay.your-domain.com/h/<hostId>`
 *        and sends `{ type: "registered", publicUrl: "https://relay.your-domain.com/h/<hostId>" }`.
 *     3. Whenever a WeChat Mini Program sends an HTTP request to
 *        `https://relay.your-domain.com/h/<hostId>/api/...`, your server forwards a
 *        JSON frame `{ type: "http_request", reqId, method, path, headers, bodyBase64 }`
 *        down the PC's outbound tunnel; `OutboundWssRelayAdapter` proxies it to
 *        `http://127.0.0.1:<localPort>` and sends `{ type: "http_response", ... }` back.
 *     4. Whenever a Mini Program connects `wss://relay.your-domain.com/h/<hostId>/ws?token=...`,
 *        your server opens a multiplexed channel `{ type: "ws_open", connId, query }` and
 *        forwards frames `{ type: "ws_frame", connId, data }` <-> `ws://127.0.0.1:<localPort>/ws`.
 *     5. Desktop QR screen (`client/mobile-screen.tsx`) and Mini Program
 *        (`packages/miniprogram/utils/lmp-client.js`) automatically pick up
 *        `adapter.getStatus().publicUrl` — ZERO UI or Mini Program changes required!
 */

import type { MobileRelayMode } from "../shared/contracts.js";

export interface MobileRelayStartConfig {
  mode: MobileRelayMode;
  localPort: number;
  hostName: string;
  pairingToken: string;
  /** Used in `public_reverse_proxy` mode (e.g. "https://lmp.your-domain.com"). */
  publicUrl: string;
  /** Used in `outbound_wss_tunnel` mode (e.g. "wss://relay.your-domain.com/lmp-host"). */
  relayServerUrl: string;
}

export interface MobileRelayStatus {
  mode: MobileRelayMode;
  connected: boolean;
  /** When non-null, overrides the LAN IP inside Desktop QR code & Mini Program pairing URL. */
  publicUrl: string | null;
  message: string;
}

export interface MobileRelayAdapter {
  start(config: MobileRelayStartConfig): Promise<void>;
  stop(): Promise<void>;
  getStatus(): MobileRelayStatus;
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

/**
 * Default built-in adapter:
 * - `lan_direct`: zero external server needed (same Wi-Fi LAN)
 * - `public_reverse_proxy`: delegates public URL to an external HTTPS/WSS reverse proxy
 * - `outbound_wss_tunnel`: delegates to `OutboundWssRelayAdapter` (coworker plug-in point)
 */
export class OutboundWssRelayAdapter implements MobileRelayAdapter {
  private relayServerUrl = "";
  private publicUrl: string | null = null;
  private connected = false;
  private statusMessage = "等待接入自建外网中继服务端";

  async start(config: MobileRelayStartConfig): Promise<void> {
    this.relayServerUrl = normalizeBaseUrl(
      config.relayServerUrl || process.env.LMP_MOBILE_RELAY_URL || "",
    );
    this.publicUrl =
      normalizeBaseUrl(config.publicUrl || process.env.LMP_MOBILE_PUBLIC_URL || "") || null;
    this.connected = false;

    if (!this.relayServerUrl) {
      this.statusMessage =
        "已切换至自建出站隧道模式，请在设置中填写中继地址（LMP_MOBILE_RELAY_URL）并由服务端同学完成 OutboundWssRelayAdapter 对接";
      return;
    }

    // ========================================================================
    // [COWORKER-RELAY-HANDOFF] IMPLEMENT OUTBOUND WSS TUNNEL CLIENT HERE
    // ------------------------------------------------------------------------
    // Available inputs:
    //   - `this.relayServerUrl`: e.g. "wss://relay.your-domain.com/lmp-host"
    //   - `config.localPort`: local MobileBridgeServer port (default 18766 on 127.0.0.1)
    //   - `config.hostName`: PC hostname
    //   - `config.pairingToken`: persisted host secret (`lmp_...`)
    //
    // Expected steps for coworker's agent:
    //   1. Connect via `ws` (`createRequire(import.meta.url)("ws")`) to `this.relayServerUrl`
    //      with exponential-backoff auto-reconnect + 25s ping/pong keepalive.
    //   2. Send `{ type: "host_register", hostName: config.hostName, tokenHash: sha256(config.pairingToken) }`.
    //   3. On `{ type: "registered", publicUrl }`, set `this.publicUrl = publicUrl`,
    //      `this.connected = true`, `this.statusMessage = "已连接自建公网中继"`.
    //   4. Proxy incoming `http_request` frames -> `http://127.0.0.1:${config.localPort}${path}`
    //      and stream `ws_open`/`ws_frame`/`ws_close` -> `ws://127.0.0.1:${config.localPort}/ws`.
    //   5. Cleanly close the outbound socket in `stop()`.
    // ========================================================================
    this.statusMessage = `已配置自建中继端点 ${this.relayServerUrl}（等待服务端协议对接，当前自动回退局域网直连）`;
  }

  async stop(): Promise<void> {
    this.connected = false;
    this.publicUrl = null;
  }

  getStatus(): MobileRelayStatus {
    return {
      mode: "outbound_wss_tunnel",
      connected: this.connected,
      publicUrl: this.connected ? this.publicUrl : null,
      message: this.statusMessage,
    };
  }
}

export class CompositeMobileRelayAdapter implements MobileRelayAdapter {
  private mode: MobileRelayMode = "lan_direct";
  private publicUrl: string | null = null;
  private readonly outboundAdapter = new OutboundWssRelayAdapter();

  async start(config: MobileRelayStartConfig): Promise<void> {
    await this.outboundAdapter.stop();
    const envPublic = normalizeBaseUrl(process.env.LMP_MOBILE_PUBLIC_URL || "");
    const configuredPublic = normalizeBaseUrl(config.publicUrl || envPublic);
    const configuredRelay = normalizeBaseUrl(
      config.relayServerUrl || process.env.LMP_MOBILE_RELAY_URL || "",
    );

    if (
      config.mode === "outbound_wss_tunnel" ||
      (!configuredPublic && configuredRelay && config.mode !== "lan_direct")
    ) {
      this.mode = "outbound_wss_tunnel";
      this.publicUrl = configuredPublic || null;
      await this.outboundAdapter.start({
        ...config,
        publicUrl: configuredPublic,
        relayServerUrl: configuredRelay,
      });
      return;
    }

    if (config.mode === "public_reverse_proxy" || configuredPublic) {
      this.mode = "public_reverse_proxy";
      this.publicUrl = configuredPublic || null;
      return;
    }

    this.mode = "lan_direct";
    this.publicUrl = null;
  }

  async stop(): Promise<void> {
    await this.outboundAdapter.stop();
  }

  getStatus(): MobileRelayStatus {
    if (this.mode === "outbound_wss_tunnel") {
      return this.outboundAdapter.getStatus();
    }
    if (this.mode === "public_reverse_proxy") {
      return {
        mode: "public_reverse_proxy",
        connected: Boolean(this.publicUrl),
        publicUrl: this.publicUrl,
        message: this.publicUrl
          ? `已通过公网反向代理暴露：${this.publicUrl}`
          : "已选公网代理模式，但尚未填写公网域名（回退局域网直连）",
      };
    }
    return {
      mode: "lan_direct",
      connected: true,
      publicUrl: null,
      message: "局域网直连模式（同 Wi-Fi 免服务器；原生通道仍默认复用 Paseo 官方中继）",
    };
  }
}
