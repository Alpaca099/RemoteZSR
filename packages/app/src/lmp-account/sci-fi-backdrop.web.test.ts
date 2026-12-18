import { describe, expect, it } from "vitest";
import { evaluateFusedWaveField } from "./sci-fi-backdrop.web";

describe("evaluateFusedWaveField", () => {
  it("enlarges dots near an active held pointer without fusing when alone", () => {
    const hold = {
      x: 100,
      y: 100,
      intensity: 1,
      invTwoSigmaSq: 1 / (2 * 64 * 64),
      reach: 180,
      reachSq: 180 * 180,
    };

    const center = evaluateFusedWaveField(100, 100, [hold], []);
    const mid = evaluateFusedWaveField(156, 100, [hold], []);
    const far = evaluateFusedWaveField(340, 100, [hold], []);

    expect(center.intensity).toBeCloseTo(1, 2);
    expect(center.fusion).toBe(0);
    expect(mid.intensity).toBeGreaterThan(0.5);
    expect(mid.intensity).toBeLessThan(center.intensity);
    expect(far.intensity).toBe(0);
  });

  it("constructively fuses overlapping ripples with soft saturation", () => {
    const rippleA = {
      x: 100,
      y: 100,
      waveR: 120,
      fadeEnergy: 0.9,
      invTwoBandSq: 1 / (2 * 52 * 52),
      coreFade: 0,
      invTwoCoreSq: 1 / (2 * 40 * 40),
      reach: 260,
      reachSq: 260 * 260,
    };
    const rippleB = {
      ...rippleA,
      x: 340,
      y: 100,
    };

    // Exact midpoint (220, 100) sits right on the 120px crest of BOTH ripples
    const single = evaluateFusedWaveField(220, 100, [], [rippleA]);
    const fused = evaluateFusedWaveField(220, 100, [], [rippleA, rippleB]);

    expect(single.fusion).toBe(0);
    expect(fused.fusion).toBeGreaterThan(0.5);
    expect(fused.intensity).toBeGreaterThan(single.intensity);
    expect(fused.intensity).toBeLessThanOrEqual(1.38);
  });

  it("fuses an active hold with an incoming released ripple smoothly", () => {
    const hold = {
      x: 200,
      y: 200,
      intensity: 0.95,
      invTwoSigmaSq: 1 / (2 * 60 * 60),
      reach: 165,
      reachSq: 165 * 165,
    };
    const ripple = {
      x: 50,
      y: 200,
      waveR: 150,
      fadeEnergy: 0.85,
      invTwoBandSq: 1 / (2 * 52 * 52),
      coreFade: 0,
      invTwoCoreSq: 1 / (2 * 40 * 40),
      reach: 280,
      reachSq: 280 * 280,
    };

    const holdOnly = evaluateFusedWaveField(200, 200, [hold], []);
    const combined = evaluateFusedWaveField(200, 200, [hold], [ripple]);

    expect(combined.fusion).toBeGreaterThan(0.4);
    expect(combined.intensity).toBeGreaterThan(holdOnly.intensity);
  });
});
