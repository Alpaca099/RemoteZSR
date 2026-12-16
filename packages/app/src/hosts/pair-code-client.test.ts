import { describe, expect, it } from "vitest";
import {
  isSixDigitPairCode,
  normalizePairServiceUrl,
  normalizeSixDigitPairCode,
  redeemPairCode,
} from "./pair-code-client";

function mockFetch(status: number, body: unknown): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
}

describe("pair-code-client", () => {
  it("normalizes 6-digit codes with spaces or hyphens and rejects non-6-digit strings", () => {
    expect(isSixDigitPairCode("482 917")).toBe(true);
    expect(normalizeSixDigitPairCode("482-917")).toBe("482917");
    expect(isSixDigitPairCode("https://app.paseo.sh/#offer=abc")).toBe(false);
    expect(isSixDigitPairCode("12345")).toBe(false);
    expect(normalizePairServiceUrl("api.example.cn/")).toBe("http://api.example.cn");
    expect(normalizePairServiceUrl("https://api.example.cn///")).toBe("https://api.example.cn");
  });

  it("redeems a valid 6-digit code into native offer and direct endpoints", async () => {
    const result = await redeemPairCode({
      code: "482 917",
      serviceUrl: "https://pair.example.cn",
      fetchImpl: mockFetch(200, {
        ok: true,
        code: "482917",
        hostName: "Office-PC",
        serverId: "srv_01",
        nativeOfferUrl: "https://app.paseo.sh/#offer=eyJ2IjoyfQ",
        nativeDirectEndpoints: ["127.0.0.1:6788"],
        miniProgram: { url: "https://bridge.example.cn", token: "lmp_tok" },
        expiresAt: 1_900_000_000_000,
      }),
    });

    expect(result).toEqual({
      code: "482917",
      hostName: "Office-PC",
      serverId: "srv_01",
      nativeOfferUrl: "https://app.paseo.sh/#offer=eyJ2IjoyfQ",
      nativeDirectEndpoints: ["127.0.0.1:6788"],
      miniProgram: { url: "https://bridge.example.cn", token: "lmp_tok" },
      expiresAt: 1_900_000_000_000,
    });
  });

  it("surfaces clear errors on consumed, missing, and rate-limited codes", async () => {
    await expect(
      redeemPairCode({
        code: "111222",
        serviceUrl: "https://pair.example.cn",
        fetchImpl: mockFetch(410, { ok: false, error: "CODE_CONSUMED" }),
      }),
    ).rejects.toThrow("已被使用");

    await expect(
      redeemPairCode({
        code: "333444",
        serviceUrl: "https://pair.example.cn",
        fetchImpl: mockFetch(404, { ok: false, error: "CODE_NOT_FOUND" }),
      }),
    ).rejects.toThrow("不存在或已过期");

    await expect(
      redeemPairCode({
        code: "555666",
        serviceUrl: "https://pair.example.cn",
        fetchImpl: mockFetch(429, { ok: false, error: "RATE_LIMITED" }),
      }),
    ).rejects.toThrow("过于频繁");
  });
});
