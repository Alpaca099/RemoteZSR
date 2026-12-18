import { describe, expect, it } from "vitest";
import { LmpLoginStatusBanner } from "@/components/lmp-login-status-banner";
import { clampPetPosition, resolvePetDimensions } from "./dafeiyu-floating-host";
import { concatBase64PcmSegments } from "./use-secretary-voice";

describe("lmp-secretary client helpers", () => {
  it("concatenates multiple base64 PCM16 segments into one intact byte stream", () => {
    const a = Buffer.from([1, 2, 3, 4]).toString("base64");
    const b = Buffer.from([5, 6, 7, 8, 9, 10]).toString("base64");
    const merged = concatBase64PcmSegments([a, b]);
    expect(Array.from(Buffer.from(merged, "base64"))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it("handles empty and single PCM segments", () => {
    expect(concatBase64PcmSegments([])).toBe("");
    const only = Buffer.from([42, 43]).toString("base64");
    expect(concatBase64PcmSegments([only])).toBe(only);
  });

  it("clamps floating mascot coordinates strictly inside viewport bounds", () => {
    const pet = resolvePetDimensions("md");
    expect(clampPetPosition({ x: -100, y: -50 }, { width: 1200, height: 800 }, pet)).toEqual({
      x: 12,
      y: 48,
    });
    expect(clampPetPosition({ x: 2000, y: 2000 }, { width: 1200, height: 800 }, pet)).toEqual({
      x: 1200 - pet.width - 12,
      y: 800 - pet.height - 20,
    });
  });

  it("returns distinct sizes for sm, md, and lg mascot presets", () => {
    const sm = resolvePetDimensions("sm");
    const md = resolvePetDimensions("md");
    const lg = resolvePetDimensions("lg");
    expect(sm.width).toBeLessThan(md.width);
    expect(md.width).toBeLessThan(lg.width);
  });

  it("exports LmpLoginStatusBanner with valid icon and module imports", () => {
    expect(typeof LmpLoginStatusBanner).toBe("function");
  });
});
