import { describe, expect, it } from "vitest";
import { validateWSOutboundMessage as validateAot } from "@getpaseo/protocol/validation/ws-outbound";
import { validateWSOutboundMessage as validateWeb } from "./daemon-outbound-validator.web.js";

const samples: unknown[] = [
  { type: "pong" },
  { type: "session", message: { type: "session/unknown-variant" } },
  { type: "session", message: { type: "server_info", status: "server_info", serverId: "srv_1" } },
  { type: "not-a-message" },
  null,
];

describe("web outbound validator parity", () => {
  it("matches the AOT validator on representative messages", () => {
    for (const sample of samples) {
      expect(validateWeb(sample)).toEqual(validateAot(sample));
    }
  });
});
