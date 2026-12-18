import { describe, expect, test, vi } from "vitest";
import pino from "pino";
import { generateKeyPair } from "@getpaseo/relay";
import { createRelayRuntime } from "./relay-runtime.js";
import { startRelayTransport, type RelayTransportController } from "./relay-transport.js";

describe("RelayRuntime", () => {
  test("starts and stops transport as enabled state changes", async () => {
    const stops: Array<ReturnType<typeof vi.fn>> = [];
    const starts: string[] = [];
    const startTransport: typeof startRelayTransport = (options) => {
      starts.push(options.relayEndpoint);
      const stop = vi.fn(async () => undefined);
      stops.push(stop);
      return { stop } satisfies RelayTransportController;
    };
    const runtime = createRelayRuntime({
      config: {
        enabled: false,
        endpoint: "relay.example.test:443",
        publicEndpoint: "relay.example.test:443",
        useTls: true,
        publicUseTls: true,
      },
      logger: pino({ level: "silent" }),
      attachSocket: async () => undefined,
      serverId: "relay-runtime-test",
      daemonKeyPair: generateKeyPair(),
      startTransport,
    });

    expect(starts).toEqual([]);
    runtime.setEnabled(true);
    runtime.setEnabled(true);
    expect(starts).toEqual(["relay.example.test:443"]);
    expect(runtime.getConfig().enabled).toBe(true);

    runtime.setEnabled(false);
    await vi.waitFor(() => expect(stops[0]).toHaveBeenCalledOnce());
    expect(runtime.getConfig().enabled).toBe(false);
  });

  test("keeps relay disabled when transport startup fails", () => {
    const runtime = createRelayRuntime({
      config: {
        enabled: false,
        endpoint: "invalid-endpoint",
        publicEndpoint: "invalid-endpoint",
        useTls: false,
        publicUseTls: false,
      },
      logger: pino({ level: "silent" }),
      attachSocket: async () => undefined,
      serverId: "relay-runtime-test",
      daemonKeyPair: generateKeyPair(),
      startTransport: () => {
        throw new Error("Invalid relay endpoint");
      },
    });

    expect(() => runtime.setEnabled(true)).toThrow("Invalid relay endpoint");
    expect(runtime.getConfig().enabled).toBe(false);
  });
});

test("account relay waits for publication, stops on expiry and resumes on renewal", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "lmp-presence-"));
  const file = path.join(home, "lmp-access.json");
  vi.useFakeTimers();
  const stop = vi.fn(async () => undefined);
  const startTransport = vi.fn(() => ({ stop }));
  const runtime = createRelayRuntime({
    config: {
      enabled: true,
      endpoint: "localhost:443",
      publicEndpoint: "localhost:443",
      useTls: true,
      publicUseTls: true,
    },
    logger: pino({ level: "silent" }),
    accountHome: home,
    serverId: "test",
    attachSocket: async () => undefined,
    startTransport,
  });
  try {
    expect(startTransport).not.toHaveBeenCalled();
    fs.writeFileSync(file, "[]");
    vi.advanceTimersByTime(2000);
    expect(startTransport).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(16000);
    expect(stop).toHaveBeenCalledTimes(1);
    fs.utimesSync(file, new Date(), new Date());
    vi.advanceTimersByTime(1000);
    expect(startTransport).toHaveBeenCalledTimes(2);
    fs.unlinkSync(file);
    vi.advanceTimersByTime(1000);
    expect(stop).toHaveBeenCalledTimes(2);
  } finally {
    await runtime.stop();
    vi.useRealTimers();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
