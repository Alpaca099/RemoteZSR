import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { useUnistyles } from "react-native-unistyles";

export type SciFiBackdropVariant = "auth" | "devices" | "chat";

export interface SciFiBackdropProps {
  subtle?: boolean;
  variant?: SciFiBackdropVariant;
  interactive?: boolean;
}

interface HoldSpec {
  pointerId: number;
  x: number;
  y: number;
  downAt: number;
}

interface RippleSpec {
  x: number;
  y: number;
  start: number;
  startRadius: number;
  charge: number;
}

interface WebBackdropPreset {
  baseColor: string;
  dotAlpha: number;
  glowTopAlpha: number;
  glowBottomAlpha: number;
  lineAlpha: number;
  showLines: boolean;
  holdRadius: number;
  maxWaveRadius: number;
  rippleDurationMs: number;
  maxDotRadius: number;
  dotBoostAlpha: number;
}

interface PreparedHold {
  x: number;
  y: number;
  intensity: number;
  invTwoSigmaSq: number;
  reach: number;
  reachSq: number;
}

interface PreparedRipple {
  x: number;
  y: number;
  waveR: number;
  fadeEnergy: number;
  invTwoBandSq: number;
  coreFade: number;
  invTwoCoreSq: number;
  reach: number;
  reachSq: number;
}

function hexToRgbTriplet(hex: string): string {
  const clean = hex.replace("#", "");
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((channel) => channel + channel)
          .join("")
      : clean;
  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return "217, 119, 87";
  }
  return `${r}, ${g}, ${b}`;
}

const GRID_STEP = 28;
const GRID_OFFSET = 14;
const BASE_DOT_RADIUS = 1.15;
const HOLD_SWELL_MS = 185;
const HOLD_FULL_CHARGE_MS = 700;
const WAVE_BAND_PX = 52;
const MAX_CONCURRENT_RIPPLES = 8;

const WEB_PRESETS: Record<SciFiBackdropVariant, WebBackdropPreset> = {
  auth: {
    baseColor: "var(--colors-surface0)",
    dotAlpha: 0.19,
    glowTopAlpha: 0.16,
    glowBottomAlpha: 0.11,
    lineAlpha: 0.22,
    showLines: true,
    holdRadius: 68,
    maxWaveRadius: 430,
    rippleDurationMs: 1710,
    maxDotRadius: 3.7,
    dotBoostAlpha: 0.8,
  },
  devices: {
    baseColor: "var(--colors-surface0)",
    dotAlpha: 0.15,
    glowTopAlpha: 0.11,
    glowBottomAlpha: 0.08,
    lineAlpha: 0.15,
    showLines: true,
    holdRadius: 64,
    maxWaveRadius: 410,
    rippleDurationMs: 1655,
    maxDotRadius: 3.55,
    dotBoostAlpha: 0.74,
  },
  chat: {
    baseColor: "transparent",
    dotAlpha: 0.11,
    glowTopAlpha: 0.055,
    glowBottomAlpha: 0.04,
    lineAlpha: 0,
    showLines: false,
    holdRadius: 58,
    maxWaveRadius: 370,
    rippleDurationMs: 1575,
    maxDotRadius: 3.25,
    dotBoostAlpha: 0.62,
  },
};

function easeOutCubic(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  const inv = 1 - clamped;
  return 1 - inv * inv * inv;
}

function easeOutQuart(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  const inv = 1 - clamped;
  return 1 - inv * inv * inv * inv;
}

function prepareHold(hold: HoldSpec, now: number, preset: WebBackdropPreset): PreparedHold {
  const heldMs = Math.max(0, now - hold.downAt);
  const swell = easeOutCubic(heldMs / HOLD_SWELL_MS);
  const charge = easeOutCubic(heldMs / HOLD_FULL_CHARGE_MS);
  const breath = 1 + 0.045 * Math.sin(heldMs * 0.0041);
  const sigma = preset.holdRadius * (0.68 + 0.36 * charge) * breath;
  const reach = sigma * 2.75;
  return {
    x: hold.x,
    y: hold.y,
    intensity: (0.82 + 0.28 * charge) * swell,
    invTwoSigmaSq: 1 / (2 * sigma * sigma),
    reach,
    reachSq: reach * reach,
  };
}

function prepareRipple(
  ripple: RippleSpec,
  now: number,
  preset: WebBackdropPreset,
): PreparedRipple | null {
  const elapsed = now - ripple.start;
  if (elapsed >= preset.rippleDurationMs) return null;

  const progress = Math.max(0, elapsed / preset.rippleDurationMs);
  const chargeEase = easeOutCubic(ripple.charge);
  const maxRadius = preset.maxWaveRadius * (0.92 + 0.28 * chargeEase);
  const waveR = ripple.startRadius + (maxRadius - ripple.startRadius) * easeOutQuart(progress);
  const band = WAVE_BAND_PX * (0.85 + 0.55 * progress);
  const energy = 0.8 + 0.34 * chargeEase;
  const fade = (1 - progress) ** 1.35;
  const coreFade = Math.max(0, 1 - progress * 4.2) * (0.65 + 0.35 * chargeEase);
  const coreSigma = preset.holdRadius * 0.62;
  const reach = Math.max(waveR + band * 2.5, coreFade > 0 ? coreSigma * 2.6 : 0);

  return {
    x: ripple.x,
    y: ripple.y,
    waveR,
    fadeEnergy: fade * energy,
    invTwoBandSq: 1 / (2 * band * band),
    coreFade,
    invTwoCoreSq: 1 / (2 * coreSigma * coreSigma),
    reach,
    reachSq: reach * reach,
  };
}

/**
 * Evaluates constructive wave fusion across all active holds and propagating ripples at dot `(gx, gy)`.
 * Overlapping waves smoothly amplify into a soft-saturated crest (`intensity` up to ~1.35, `fusion` in `[0, 1]`).
 */
export function evaluateFusedWaveField(
  gx: number,
  gy: number,
  holds: readonly PreparedHold[],
  ripples: readonly PreparedRipple[],
): { intensity: number; fusion: number } {
  let linearSum = 0;
  let peakSingle = 0;

  for (const hold of holds) {
    const dx = gx - hold.x;
    const dy = gy - hold.y;
    const distSq = dx * dx + dy * dy;
    if (distSq > hold.reachSq) continue;
    const amp = hold.intensity * Math.exp(-distSq * hold.invTwoSigmaSq);
    if (amp <= 0.01) continue;
    linearSum += amp;
    if (amp > peakSingle) peakSingle = amp;
  }

  for (const ripple of ripples) {
    const dx = gx - ripple.x;
    const dy = gy - ripple.y;
    const distSq = dx * dx + dy * dy;
    if (distSq > ripple.reachSq) continue;
    const dist = Math.sqrt(distSq);
    const diff = dist - ripple.waveR;
    const crest = Math.exp(-(diff * diff) * ripple.invTwoBandSq);
    const core =
      ripple.coreFade > 0 ? Math.exp(-distSq * ripple.invTwoCoreSq) * ripple.coreFade : 0;
    const amp = (crest + core * 0.72) * ripple.fadeEnergy;
    if (amp <= 0.01) continue;
    linearSum += amp;
    if (amp > peakSingle) peakSingle = amp;
  }

  if (linearSum < 0.025) {
    return { intensity: 0, fusion: 0 };
  }

  const overlap = Math.max(0, linearSum - peakSingle);
  // Soft saturation: single wave ≈ 1.0, colliding waves constructively fuse up to ~1.36x
  const intensity = (linearSum * 1.38) / (1 + 0.38 * linearSum);
  const fusion = overlap > 0 ? Math.min(1, overlap / (0.55 + overlap)) : 0;
  return { intensity: Math.min(1.38, intensity), fusion };
}

function computeDirtyBounds(
  holds: readonly PreparedHold[],
  ripples: readonly PreparedRipple[],
  width: number,
  height: number,
): { minCol: number; maxCol: number; minRow: number; maxRow: number } | null {
  let minX = width;
  let maxX = 0;
  let minY = height;
  let maxY = 0;

  for (const hold of holds) {
    if (hold.x - hold.reach < minX) minX = hold.x - hold.reach;
    if (hold.x + hold.reach > maxX) maxX = hold.x + hold.reach;
    if (hold.y - hold.reach < minY) minY = hold.y - hold.reach;
    if (hold.y + hold.reach > maxY) maxY = hold.y + hold.reach;
  }

  for (const ripple of ripples) {
    if (ripple.x - ripple.reach < minX) minX = ripple.x - ripple.reach;
    if (ripple.x + ripple.reach > maxX) maxX = ripple.x + ripple.reach;
    if (ripple.y - ripple.reach < minY) minY = ripple.y - ripple.reach;
    if (ripple.y + ripple.reach > maxY) maxY = ripple.y + ripple.reach;
  }

  if (maxX < 0 || maxY < 0 || minX > width || minY > height) return null;

  const minCol = Math.max(0, Math.floor((minX - GRID_OFFSET) / GRID_STEP));
  const maxCol = Math.min(
    Math.ceil(width / GRID_STEP),
    Math.ceil((maxX - GRID_OFFSET) / GRID_STEP),
  );
  const minRow = Math.max(0, Math.floor((minY - GRID_OFFSET) / GRID_STEP));
  const maxRow = Math.min(
    Math.ceil(height / GRID_STEP),
    Math.ceil((maxY - GRID_OFFSET) / GRID_STEP),
  );
  return { minCol, maxCol, minRow, maxRow };
}

function drawFusedDotMatrix(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  holds: readonly PreparedHold[],
  ripples: readonly PreparedRipple[],
  preset: WebBackdropPreset,
): void {
  const bounds = computeDirtyBounds(holds, ripples, width, height);
  if (!bounds) return;

  const radiusDelta = preset.maxDotRadius - BASE_DOT_RADIUS;
  for (let row = bounds.minRow; row <= bounds.maxRow; row++) {
    const gy = row * GRID_STEP + GRID_OFFSET;
    for (let col = bounds.minCol; col <= bounds.maxCol; col++) {
      const gx = col * GRID_STEP + GRID_OFFSET;
      const { intensity, fusion } = evaluateFusedWaveField(gx, gy, holds, ripples);
      if (intensity < 0.03) continue;

      const dotRadius = BASE_DOT_RADIUS + radiusDelta * intensity;
      const alpha = Math.min(0.96, preset.dotBoostAlpha * intensity);
      const r = Math.round(232 + 20 * fusion);
      const g = Math.round(134 + 44 * fusion);
      const b = Math.round(96 + 38 * fusion);

      ctx.beginPath();
      ctx.arc(gx, gy, dotRadius, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
      ctx.fill();
    }
  }
}

export function SciFiBackdrop({ subtle = false, variant, interactive = true }: SciFiBackdropProps) {
  const resolved: SciFiBackdropVariant = variant ?? (subtle ? "devices" : "auth");
  const { theme } = useUnistyles();
  const accentRgb = useMemo(() => hexToRgbTriplet(theme.colors.accent), [theme.colors.accent]);
  const preset = WEB_PRESETS[resolved];
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!interactive || typeof window === "undefined") return;
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;

    const prefersReduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let cssWidth = 0;
    let cssHeight = 0;
    let dpr = 1;
    let rafId = 0;
    const activeHolds = new Map<number, HoldSpec>();
    let ripples: RippleSpec[] = [];

    const syncCanvasSize = () => {
      const rect = host.getBoundingClientRect();
      cssWidth = Math.max(0, Math.round(rect.width));
      cssHeight = Math.max(0, Math.round(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      const nextW = Math.max(1, Math.round(cssWidth * dpr));
      const nextH = Math.max(1, Math.round(cssHeight * dpr));
      if (canvas.width !== nextW || canvas.height !== nextH) {
        canvas.width = nextW;
        canvas.height = nextH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const ensureLoop = () => {
      if (!rafId) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const tick = (now: number) => {
      ctx.clearRect(0, 0, cssWidth, cssHeight);

      const preparedHolds: PreparedHold[] = [];
      for (const hold of activeHolds.values()) {
        preparedHolds.push(prepareHold(hold, now, preset));
      }

      const aliveRipples: RippleSpec[] = [];
      const preparedRipples: PreparedRipple[] = [];
      for (const ripple of ripples) {
        const prepared = prepareRipple(ripple, now, preset);
        if (prepared) {
          aliveRipples.push(ripple);
          preparedRipples.push(prepared);
        }
      }
      ripples = aliveRipples;

      if (preparedHolds.length > 0 || preparedRipples.length > 0) {
        drawFusedDotMatrix(ctx, cssWidth, cssHeight, preparedHolds, preparedRipples, preset);
        rafId = window.requestAnimationFrame(tick);
      } else {
        rafId = 0;
      }
    };

    const releaseHold = (hold: HoldSpec, now: number) => {
      const heldMs = Math.max(0, now - hold.downAt);
      const charge = Math.min(1, heldMs / HOLD_FULL_CHARGE_MS);
      const startRadius = preset.holdRadius * (0.34 + 0.24 * easeOutCubic(charge));
      if (ripples.length >= MAX_CONCURRENT_RIPPLES) {
        ripples.shift();
      }
      ripples.push({
        x: hold.x,
        y: hold.y,
        start: now,
        startRadius,
        charge,
      });
      ensureLoop();
    };

    syncCanvasSize();

    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncCanvasSize) : null;
    resizeObserver?.observe(host);

    const handlePointerDown = (event: PointerEvent) => {
      if (event.button !== 0 && event.pointerType === "mouse") return;
      const rect = host.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      if (x < 0 || y < 0 || x > rect.width || y > rect.height) return;

      activeHolds.set(event.pointerId, {
        pointerId: event.pointerId,
        x,
        y,
        downAt: performance.now(),
      });
      ensureLoop();
    };

    const handlePointerMove = (event: PointerEvent) => {
      const existing = activeHolds.get(event.pointerId);
      if (!existing) return;
      const rect = host.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      existing.x = Math.min(rect.width, Math.max(0, event.clientX - rect.left));
      existing.y = Math.min(rect.height, Math.max(0, event.clientY - rect.top));
    };

    const handlePointerRelease = (event: PointerEvent) => {
      const existing = activeHolds.get(event.pointerId);
      if (!existing) return;
      activeHolds.delete(event.pointerId);
      const rect = host.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        existing.x = Math.min(rect.width, Math.max(0, event.clientX - rect.left));
        existing.y = Math.min(rect.height, Math.max(0, event.clientY - rect.top));
      }
      releaseHold(existing, performance.now());
    };

    const handleWindowBlur = () => {
      if (activeHolds.size === 0) return;
      const now = performance.now();
      for (const hold of activeHolds.values()) {
        releaseHold(hold, now);
      }
      activeHolds.clear();
    };

    window.addEventListener("pointerdown", handlePointerDown, { passive: true, capture: true });
    window.addEventListener("pointermove", handlePointerMove, { passive: true, capture: true });
    window.addEventListener("pointerup", handlePointerRelease, { passive: true, capture: true });
    window.addEventListener("pointercancel", handlePointerRelease, {
      passive: true,
      capture: true,
    });
    window.addEventListener("dragstart", handleWindowBlur, { passive: true, capture: true });
    window.addEventListener("blur", handleWindowBlur);

    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, { capture: true });
      window.removeEventListener("pointermove", handlePointerMove, { capture: true });
      window.removeEventListener("pointerup", handlePointerRelease, { capture: true });
      window.removeEventListener("pointercancel", handlePointerRelease, { capture: true });
      window.removeEventListener("dragstart", handleWindowBlur, { capture: true });
      window.removeEventListener("blur", handleWindowBlur);
      resizeObserver?.disconnect();
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [interactive, preset]);

  const staticLayerStyle = useMemo(
    () =>
      ({
        position: "absolute",
        inset: 0,
        pointerEvents: "none",
        backgroundColor: preset.baseColor,
        backgroundImage: [
          `radial-gradient(circle at 18% 14%, rgba(${accentRgb}, ${preset.glowTopAlpha}), transparent 52%)`,
          `radial-gradient(circle at 84% 88%, rgba(${accentRgb}, ${preset.glowBottomAlpha}), transparent 48%)`,
          `radial-gradient(circle, rgba(${accentRgb}, ${preset.dotAlpha}) ${BASE_DOT_RADIUS}px, transparent ${BASE_DOT_RADIUS}px)`,
        ].join(", "),
        backgroundSize: `100% 100%, 100% 100%, ${GRID_STEP}px ${GRID_STEP}px`,
        backgroundPosition: "0 0, 0 0, 0 0",
      }) as const,
    [accentRgb, preset],
  );

  const topLineStyle = useMemo(
    () =>
      ({
        position: "absolute",
        top: 44,
        left: 0,
        right: 0,
        height: 1,
        backgroundColor: `rgba(${accentRgb}, ${preset.lineAlpha})`,
        pointerEvents: "none",
      }) as const,
    [accentRgb, preset.lineAlpha],
  );

  const bottomLineStyle = useMemo(
    () =>
      ({
        position: "absolute",
        bottom: "4%",
        left: 0,
        right: 0,
        height: 1,
        backgroundColor: `rgba(${accentRgb}, ${(preset.lineAlpha * 0.7).toFixed(3)})`,
        pointerEvents: "none",
      }) as const,
    [accentRgb, preset.lineAlpha],
  );

  return (
    <div ref={hostRef} aria-hidden style={WEB_HOST_STYLE}>
      <div style={staticLayerStyle} />
      {preset.showLines ? (
        <>
          <div style={topLineStyle} />
          <div style={bottomLineStyle} />
        </>
      ) : null}
      {interactive ? <canvas ref={canvasRef} style={WEB_CANVAS_STYLE} /> : null}
    </div>
  );
}

const WEB_HOST_STYLE = {
  position: "absolute",
  inset: 0,
  overflow: "hidden",
  pointerEvents: "none",
  zIndex: 0,
} as const;

const WEB_CANVAS_STYLE = {
  position: "absolute",
  inset: 0,
  width: "100%",
  height: "100%",
  pointerEvents: "none",
  display: "block",
} as const;

export function TechCard({
  children,
  style,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.techCard, style]}>
      <View pointerEvents="none" style={[styles.corner, styles.cornerTL]} />
      <View pointerEvents="none" style={[styles.corner, styles.cornerTR]} />
      <View pointerEvents="none" style={[styles.corner, styles.cornerBL]} />
      <View pointerEvents="none" style={[styles.corner, styles.cornerBR]} />
      {children}
    </View>
  );
}

export function StatusPill({
  label,
  tone = "neutral",
}: {
  label: string;
  tone?: "online" | "accent" | "neutral";
}) {
  const toneStyles = PILL_TONES[tone];

  return (
    <View style={styles.pill}>
      <View style={[styles.dot, toneStyles.dot]} />
      <Text style={[styles.pillText, toneStyles.text]}>{label}</Text>
    </View>
  );
}

const CORNER_SIZE = 10;

const styles = StyleSheet.create({
  techCard: {
    position: "relative",
    backgroundColor: "var(--colors-surface1)",
    borderWidth: 1,
    borderColor: "var(--colors-border)",
    borderRadius: 18,
    overflow: "hidden",
  },
  corner: {
    position: "absolute",
    width: CORNER_SIZE,
    height: CORNER_SIZE,
    borderColor: "var(--colors-accent)",
    zIndex: 2,
  },
  cornerTL: {
    top: 8,
    left: 8,
    borderTopWidth: 1.5,
    borderLeftWidth: 1.5,
    borderTopLeftRadius: 3,
  },
  cornerTR: {
    top: 8,
    right: 8,
    borderTopWidth: 1.5,
    borderRightWidth: 1.5,
    borderTopRightRadius: 3,
  },
  cornerBL: {
    bottom: 8,
    left: 8,
    borderBottomWidth: 1.5,
    borderLeftWidth: 1.5,
    borderBottomLeftRadius: 3,
  },
  cornerBR: {
    bottom: 8,
    right: 8,
    borderBottomWidth: 1.5,
    borderRightWidth: 1.5,
    borderBottomRightRadius: 3,
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    alignSelf: "flex-start",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: "var(--colors-surface2)",
    borderWidth: 1,
    borderColor: "var(--colors-border)",
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 999,
  },
  dotOnline: {
    backgroundColor: "var(--colors-status-success)",
  },
  dotAccent: {
    backgroundColor: "var(--colors-accent)",
  },
  dotNeutral: {
    backgroundColor: "var(--colors-foreground-extra-muted)",
  },
  pillText: {
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.3,
  },
  pillTextOnline: {
    color: "var(--colors-status-success)",
  },
  pillTextAccent: {
    color: "var(--colors-accent-bright)",
  },
  pillTextNeutral: {
    color: "var(--colors-foreground-muted)",
  },
});

const PILL_TONES = {
  online: { dot: styles.dotOnline, text: styles.pillTextOnline },
  accent: { dot: styles.dotAccent, text: styles.pillTextAccent },
  neutral: { dot: styles.dotNeutral, text: styles.pillTextNeutral },
} as const;
