import { statSync } from "node:fs";
import { join } from "node:path";
import type pino from "pino";
import type { ExternalSocketMetadata } from "./websocket-server.js";
import {
  startRelayTransport,
  type RelaySocketLike,
  type RelayTransportController,
} from "./relay-transport.js";

export interface RelayRuntimeConfig {
  enabled: boolean;
  endpoint: string;
  publicEndpoint: string;
  useTls: boolean;
  publicUseTls: boolean;
}

interface RelayRuntimeOptions {
  accountHome?: string;
  config: RelayRuntimeConfig;
  logger: pino.Logger;
  attachSocket(ws: RelaySocketLike, metadata?: ExternalSocketMetadata): Promise<void>;
  serverId: string;
  startTransport?: typeof startRelayTransport;
}

export interface RelayRuntime {
  getConfig(): RelayRuntimeConfig;
  setEnabled(enabled: boolean): void;
  stop(): Promise<void>;
}

export function createRelayRuntime(options: RelayRuntimeOptions): RelayRuntime {
  const startTransport = options.startTransport ?? startRelayTransport;
  let config = options.config;
  let transport: RelayTransportController | null = null;

  function start(): void {
    if (transport) return;
    transport = startTransport({
      logger: options.logger,
      attachSocket: options.attachSocket,
      relayEndpoint: config.endpoint,
      relayUseTls: config.useTls,
      serverId: options.serverId,
    });
  }

  function setEnabled(enabled: boolean): void {
    if (config.enabled === enabled) return;
    const previous = config;
    config = { ...config, enabled };
    try {
      reconcile();
    } catch (error) {
      config = previous;
      throw error;
    }
  }

  function reconcile(): void {
    // Desktop renews this file only after a successful, user-approved publication.
    let published = !options.accountHome;
    if (options.accountHome) {
      try {
        const age = Date.now() - statSync(join(options.accountHome, "lmp-access.json")).mtimeMs;
        published = age >= 0 && age < 15000;
      } catch {
        published = false;
      }
    }
    if (config.enabled && published) return start();
    const current = transport;
    transport = null;
    void current?.stop().catch((error) => {
      options.logger.warn({ err: error }, "Failed to stop relay transport");
    });
  }

  async function stop(): Promise<void> {
    clearInterval(timer);
    const current = transport;
    transport = null;
    await current?.stop();
  }

  reconcile();
  const timer = options.accountHome ? setInterval(reconcile, 1000) : undefined;
  timer?.unref();

  return {
    getConfig: () => config,
    setEnabled,
    stop,
  };
}
