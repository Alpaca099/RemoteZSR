import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

export type SciFiBackdropVariant = "auth" | "devices" | "chat";

export interface SciFiBackdropProps {
  subtle?: boolean;
  variant?: SciFiBackdropVariant;
  interactive?: boolean;
}

interface RippleSpec {
  x: number;
  y: number;
  start: number;
}

interface WebBackdropPreset {
  baseColor: string;
  dotAlpha: number;
  glowTopAlpha: number;
  glowBottomAlpha: number;
  lineAlpha: number;
  showLines: boolean;
  maxWaveRadius: number;
  maxDotRadius: number;
  dotBoostAlpha: number;
  ringAlpha: number;
}

const GRID_STEP = 28;
const GRID_OFFSET = 14;
const BASE_DOT_RADIUS = 1.15;
const RIPPLE_DURATION_MS = 740;
const WAVE_BAND_PX = 42;
const MAX_CONCURRENT_RIPPLES = 4;

const WEB_PRESETS: Record<SciFiBackdropVariant, WebBackdropPreset> = {
  auth: {
    baseColor: "#141211",
    dotAlpha: 0.19,
    glowTopAlpha: 0.16,
    glowBottomAlpha: 0.11,
    lineAlpha: 0.22,
    showLines: true,
    maxWaveRadius: 158,
    maxDotRadius: 3.6,
    dotBoostAlpha: 0.78,
    ringAlpha: 0.2,
  },
  devices: {
    baseColor: "#141211",
    dotAlpha: 0.15,
    glowTopAlpha: 0.11,
    glowBottomAlpha: 0.08,
    lineAlpha: 0.15,
    showLines: true,
    maxWaveRadius: 150,
    maxDotRadius: 3.5,
    dotBoostAlpha: 0.72,
    ringAlpha: 0.18,
  },
  chat: {
    baseColor: "transparent",
    dotAlpha: 0.11,
    glowTopAlpha: 0.055,
    glowBottomAlpha: 0.04,
    lineAlpha: 0,
    showLines: false,
    maxWaveRadius: 136,
    maxDotRadius: 3.15,
    dotBoostAlpha: 0.58,
    ringAlpha: 0.14,
  },
};

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

function drawSingleRipple(
  ctx: CanvasRenderingContext2D,
  ripple: RippleSpec,
  now: number,
  width: number,
  height: number,
  preset: WebBackdropPreset,
): boolean {
  const elapsed = now - ripple.start;
  if (elapsed >= RIPPLE_DURATION_MS) return false;

  const progress = Math.max(0, elapsed / RIPPLE_DURATION_MS);
  const fade = (1 - progress) ** 1.3;
  const waveR = easeOutCubic(progress) * preset.maxWaveRadius;
  const reach = waveR + WAVE_BAND_PX * 1.9;

  const minCol = Math.max(0, Math.floor((ripple.x - reach - GRID_OFFSET) / GRID_STEP));
  const maxCol = Math.min(
    Math.ceil(width / GRID_STEP),
    Math.ceil((ripple.x + reach - GRID_OFFSET) / GRID_STEP),
  );
  const minRow = Math.max(0, Math.floor((ripple.y - reach - GRID_OFFSET) / GRID_STEP));
  const maxRow = Math.min(
    Math.ceil(height / GRID_STEP),
    Math.ceil((ripple.y + reach - GRID_OFFSET) / GRID_STEP),
  );

  const twoBandSq = 2 * WAVE_BAND_PX * WAVE_BAND_PX;
  const coreSpreadSq = 2 * 26 * 26;
  const coreFade = Math.max(0, 1 - progress * 2.1);

  for (let row = minRow; row <= maxRow; row++) {
    const gy = row * GRID_STEP + GRID_OFFSET;
    const dy = gy - ripple.y;
    for (let col = minCol; col <= maxCol; col++) {
      const gx = col * GRID_STEP + GRID_OFFSET;
      const dx = gx - ripple.x;
      const dist = Math.hypot(dx, dy);
      const diff = dist - waveR;
      const waveStrength = Math.exp(-(diff * diff) / twoBandSq);
      const coreStrength = coreFade > 0 ? Math.exp(-(dist * dist) / coreSpreadSq) * coreFade : 0;
      const intensity = Math.min(1, (waveStrength + coreStrength * 0.7) * fade);
      if (intensity < 0.03) continue;

      const dotRadius = BASE_DOT_RADIUS + (preset.maxDotRadius - BASE_DOT_RADIUS) * intensity;
      const alpha = Math.min(0.95, preset.dotBoostAlpha * intensity);
      ctx.beginPath();
      ctx.arc(gx, gy, dotRadius, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(232, 134, 96, ${alpha.toFixed(3)})`;
      ctx.fill();
    }
  }

  if (preset.ringAlpha > 0 && waveR > 6) {
    ctx.beginPath();
    ctx.arc(ripple.x, ripple.y, waveR, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(217, 119, 87, ${(preset.ringAlpha * fade).toFixed(3)})`;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  return true;
}

export function SciFiBackdrop({ subtle = false, variant, interactive = true }: SciFiBackdropProps) {
  const resolved: SciFiBackdropVariant = variant ?? (subtle ? "devices" : "auth");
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

    syncCanvasSize();

    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncCanvasSize) : null;
    resizeObserver?.observe(host);

    const tick = (now: number) => {
      ctx.clearRect(0, 0, cssWidth, cssHeight);
      const alive: RippleSpec[] = [];
      for (const ripple of ripples) {
        if (drawSingleRipple(ctx, ripple, now, cssWidth, cssHeight, preset)) {
          alive.push(ripple);
        }
      }
      ripples = alive;
      if (ripples.length > 0) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        rafId = 0;
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (event.button !== 0 && event.pointerType === "mouse") return;
      const rect = host.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      if (x < 0 || y < 0 || x > rect.width || y > rect.height) return;

      if (ripples.length >= MAX_CONCURRENT_RIPPLES) {
        ripples.shift();
      }
      ripples.push({ x, y, start: performance.now() });
      if (!rafId) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    window.addEventListener("pointerdown", handlePointerDown, { passive: true, capture: true });

    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, { capture: true });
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
          `radial-gradient(circle at 18% 14%, rgba(217, 119, 87, ${preset.glowTopAlpha}), transparent 52%)`,
          `radial-gradient(circle at 84% 88%, rgba(200, 106, 72, ${preset.glowBottomAlpha}), transparent 48%)`,
          `radial-gradient(circle, rgba(217, 119, 87, ${preset.dotAlpha}) ${BASE_DOT_RADIUS}px, transparent ${BASE_DOT_RADIUS}px)`,
        ].join(", "),
        backgroundSize: `100% 100%, 100% 100%, ${GRID_STEP}px ${GRID_STEP}px`,
        backgroundPosition: "0 0, 0 0, 0 0",
      }) as const,
    [preset],
  );

  const topLineStyle = useMemo(
    () =>
      ({
        position: "absolute",
        top: 44,
        left: 0,
        right: 0,
        height: 1,
        backgroundColor: `rgba(217, 119, 87, ${preset.lineAlpha})`,
        pointerEvents: "none",
      }) as const,
    [preset.lineAlpha],
  );

  const bottomLineStyle = useMemo(
    () =>
      ({
        position: "absolute",
        bottom: "4%",
        left: 0,
        right: 0,
        height: 1,
        backgroundColor: `rgba(217, 119, 87, ${(preset.lineAlpha * 0.7).toFixed(3)})`,
        pointerEvents: "none",
      }) as const,
    [preset.lineAlpha],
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
    backgroundColor: "#1C1917",
    borderWidth: 1,
    borderColor: "#2F2925",
    borderRadius: 18,
    overflow: "hidden",
  },
  corner: {
    position: "absolute",
    width: CORNER_SIZE,
    height: CORNER_SIZE,
    borderColor: "#D97757",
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
    backgroundColor: "#241F1C",
    borderWidth: 1,
    borderColor: "#362E29",
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 999,
  },
  dotOnline: {
    backgroundColor: "#63C789",
  },
  dotAccent: {
    backgroundColor: "#D97757",
  },
  dotNeutral: {
    backgroundColor: "#7E746C",
  },
  pillText: {
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.3,
  },
  pillTextOnline: {
    color: "#9DE2B7",
  },
  pillTextAccent: {
    color: "#EC9C7B",
  },
  pillTextNeutral: {
    color: "#ADA39D",
  },
});

const PILL_TONES = {
  online: { dot: styles.dotOnline, text: styles.pillTextOnline },
  accent: { dot: styles.dotAccent, text: styles.pillTextAccent },
  neutral: { dot: styles.dotNeutral, text: styles.pillTextNeutral },
} as const;
