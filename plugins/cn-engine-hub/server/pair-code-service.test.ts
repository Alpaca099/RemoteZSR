import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  LocalPairCodeStore,
  PairCodeManager,
  normalizeSixDigitCode,
  readNativeDaemonOfferSnapshot,
  type PairCodePayload,
} from "./pair-code-service.js";

const SAMPLE_PAYLOAD: PairCodePayload = {
  version: 1,
  hostName: "TEST-PC",
  serverId: "srv_test123",
  nativeOfferUrl: "https://app.paseo.sh/#offer=eyJ2IjoyfQ",
  nativeDirectEndpoints: ["192.168.1.10:6788", "127.0.0.1:6788"],
  miniProgram: {
    url: "http://192.168.1.10:18766",
    token: "lmp_secret_token",
  },
};

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("LocalPairCodeStore", () => {
  it("normalizes 6-digit codes and enforces single-use redemption", () => {
    expect(normalizeSixDigitCode("482 917")).toBe("482917");
    expect(normalizeSixDigitCode("482-917")).toBe("482917");
    expect(normalizeSixDigitCode("12345")).toBeNull();
    expect(normalizeSixDigitCode("abcdef")).toBeNull();

    const store = new LocalPairCodeStore();
    const created = store.create(SAMPLE_PAYLOAD, 300, 1_000_000);
    expect(created.code).toMatch(/^\d{6}$/);

    const first = store.redeem(
      `${created.code.slice(0, 3)} ${created.code.slice(3)}`,
      "10.0.0.1",
      1_001_000,
    );
    expect(first.status).toBe(200);
    if (first.status === 200) {
      expect(first.body.hostName).toBe("TEST-PC");
      expect(first.body.nativeOfferUrl).toBe(SAMPLE_PAYLOAD.nativeOfferUrl);
      expect(first.body.miniProgram.token).toBe("lmp_secret_token");
    }

    const second = store.redeem(created.code, "10.0.0.1", 1_002_000);
    expect(second.status).toBe(410);
    if (second.status !== 200) {
      expect(second.body.error).toBe("CODE_CONSUMED");
    }
  });

  it("expires codes after TTL and enforces per-IP rate limiting", () => {
    const store = new LocalPairCodeStore();
    const created = store.create(SAMPLE_PAYLOAD, 60, 10_000);

    const expired = store.redeem(created.code, "10.0.0.2", 80_000);
    expect(expired.status).toBe(404);

    let lastStatus = 0;
    for (let i = 0; i < 10; i += 1) {
      const outcome = store.redeem("000000", "10.0.0.99", 100_000 + i * 100);
      lastStatus = outcome.status;
    }
    expect(lastStatus).toBe(429);
  });

  it("revokes codes only when revokeSecret matches", () => {
    const store = new LocalPairCodeStore();
    const created = store.create(SAMPLE_PAYLOAD, 300, 1_000);
    expect(store.revoke(created.code, "wrong_secret")).toBe(false);
    expect(store.revoke(created.code, created.revokeSecret)).toBe(true);
    expect(store.redeem(created.code, "10.0.0.3", 2_000).status).toBe(404);
  });
});

describe("readNativeDaemonOfferSnapshot", () => {
  it("constructs V2 offer URL when relay is enabled and includes direct endpoints", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "lmp-offer-"));
    tempDirs.push(dir);
    writeFileSync(path.join(dir, "server-id"), "srv_demo999\n", "utf8");
    writeFileSync(
      path.join(dir, "daemon-keypair.json"),
      JSON.stringify({ v: 2, publicKeyB64: "PUBKEY_BASE64", secretKeyB64: "SECRET" }),
      "utf8",
    );
    writeFileSync(
      path.join(dir, "config.json"),
      JSON.stringify({
        daemon: {
          listen: "0.0.0.0:6788",
          relay: { enabled: true, endpoint: "relay.example.cn:443", useTls: true },
        },
      }),
      "utf8",
    );

    const snap = readNativeDaemonOfferSnapshot(dir, ["192.168.1.25"]);
    expect(snap.serverId).toBe("srv_demo999");
    expect(snap.relayEnabled).toBe(true);
    expect(snap.nativeDirectEndpoints).toEqual(["192.168.1.25:6788", "127.0.0.1:6788"]);
    expect(snap.nativeOfferUrl).toMatch(/^https:\/\/app\.paseo\.sh\/#offer=/);
    const encoded = snap.nativeOfferUrl!.split("#offer=")[1]!;
    const decoded = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as {
      v: number;
      serverId: string;
      daemonPublicKeyB64: string;
      relay: { endpoint: string; useTls: boolean };
    };
    expect(decoded).toMatchObject({
      v: 2,
      serverId: "srv_demo999",
      daemonPublicKeyB64: "PUBKEY_BASE64",
      relay: { endpoint: "relay.example.cn:443", useTls: true },
    });
  });
});

describe("PairCodeManager cloud backend delegation", () => {
  it("delegates POST and DELETE /v1/pair-codes to configured cloud backend", async () => {
    const received: Array<{ method: string; url: string; secret?: string }> = [];
    const srv = http.createServer((req, res) => {
      received.push({
        method: req.method ?? "",
        url: req.url ?? "",
        secret:
          typeof req.headers["x-lmp-revoke-secret"] === "string"
            ? req.headers["x-lmp-revoke-secret"]
            : undefined,
      });
      if (req.method === "POST" && req.url === "/v1/pair-codes") {
        res.writeHead(201, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            code: "739204",
            expiresAt: Date.now() + 300_000,
            ttlSeconds: 300,
            revokeSecret: "sec_cloud_1",
          }),
        );
        return;
      }
      if (req.method === "DELETE" && req.url === "/v1/pair-codes/739204") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const addr = srv.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const manager = new PairCodeManager(() => baseUrl);
      const session = await manager.ensureActive(SAMPLE_PAYLOAD, "http://127.0.0.1:18766");
      expect(session.serviceMode).toBe("cloud_backend");
      expect(session.code).toBe("739204");
      expect(session.serviceUrl).toBe(baseUrl);

      await manager.revokeActive();
      expect(received).toEqual([
        { method: "POST", url: "/v1/pair-codes", secret: undefined },
        { method: "DELETE", url: "/v1/pair-codes/739204", secret: "sec_cloud_1" },
      ]);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});
