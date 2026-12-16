import { test, expect } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { parseEnv } from "node:util";
import { loadConfig } from "./config.js";
import { generateLocalPairingOffer } from "./pairing-offer.js";
import { parseConnectionOfferFromUrl } from "@getpaseo/protocol/connection-offer";
test("LMP protected pairing uses own endpoints and stable identity", async () => {
  const env = parseEnv(
    await readFile(new URL("../../../../scripts/lmp.env.example", import.meta.url), "utf8"),
  );
  const paseoHome = await mkdtemp("lmp-test-");
  try {
    const cfg = loadConfig(paseoHome, { env });
    expect(cfg.relayEndpoint).toBe("relay.letmeplay.cn:8446");
    expect(cfg.relayUseTls).toBe(true);
    const generate = async () => {
      const { url, qr } = await generateLocalPairingOffer({ ...cfg, paseoHome });
      expect(qr).toBeTruthy();
      expect(new URL(url!).origin).toBe("https://app.letmeplay.cn");
      const offer = parseConnectionOfferFromUrl(url!);
      expect(offer).toMatchObject({
        v: 2,
        minimumSecurityMode: "protected",
        relay: { endpoint: "relay.letmeplay.cn:8446", useTls: true },
      });
      return offer;
    };
    expect(await generate()).toEqual(await generate());
  } finally {
    await rm(paseoHome, { recursive: true, force: true });
  }
});
