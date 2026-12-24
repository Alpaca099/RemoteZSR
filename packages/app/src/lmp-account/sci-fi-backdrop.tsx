import type { ReactNode } from "react";
import { Text, View, type StyleProp, type ViewStyle } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import Svg, { Circle, Defs, Line, Pattern, RadialGradient, Rect, Stop } from "react-native-svg";

export type SciFiBackdropVariant = "auth" | "devices" | "chat";

export interface SciFiBackdropProps {
  subtle?: boolean;
  variant?: SciFiBackdropVariant;
  interactive?: boolean;
}

const VARIANT_PRESETS: Record<
  SciFiBackdropVariant,
  {
    baseFill: string | null;
    dotOpacity: number;
    glowOpacity: number;
    lineOpacity: number;
    showLines: boolean;
  }
> = {
  auth: {
    baseFill: "#141211",
    dotOpacity: 0.18,
    glowOpacity: 0.16,
    lineOpacity: 0.22,
    showLines: true,
  },
  devices: {
    baseFill: "#141211",
    dotOpacity: 0.14,
    glowOpacity: 0.11,
    lineOpacity: 0.15,
    showLines: true,
  },
  chat: {
    baseFill: null,
    dotOpacity: 0.11,
    glowOpacity: 0.06,
    lineOpacity: 0,
    showLines: false,
  },
};

export function SciFiBackdrop({ subtle = false, variant }: SciFiBackdropProps) {
  const { theme } = useUnistyles();
  const resolved: SciFiBackdropVariant = variant ?? (subtle ? "devices" : "auth");
  const preset = VARIANT_PRESETS[resolved];

  return (
    <View
      pointerEvents="none"
      style={[
        styles.backdropFill,
        preset.baseFill ? { backgroundColor: theme.colors.surface0 } : styles.backdropTransparent,
      ]}
    >
      <Svg width="100%" height="100%" style={styles.backdropSvg}>
        <Defs>
          <Pattern id={`lmpDots-${resolved}`} width="28" height="28" patternUnits="userSpaceOnUse">
            <Circle cx="14" cy="14" r="1.15" fill={theme.colors.accent} fillOpacity={preset.dotOpacity} />
          </Pattern>
          <RadialGradient id={`lmpTopGlow-${resolved}`} cx="18%" cy="14%" r="52%">
            <Stop offset="0%" stopColor={theme.colors.accent} stopOpacity={preset.glowOpacity} />
            <Stop offset="100%" stopColor={theme.colors.accent} stopOpacity="0" />
          </RadialGradient>
          <RadialGradient id={`lmpBottomGlow-${resolved}`} cx="84%" cy="88%" r="48%">
            <Stop offset="0%" stopColor={theme.colors.accentBright} stopOpacity={preset.glowOpacity * 0.75} />
            <Stop offset="100%" stopColor={theme.colors.accentBright} stopOpacity="0" />
          </RadialGradient>
        </Defs>
        {preset.baseFill ? (
          <Rect x="0" y="0" width="100%" height="100%" fill={theme.colors.surface0} />
        ) : null}
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#lmpTopGlow-${resolved})`} />
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#lmpBottomGlow-${resolved})`} />
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#lmpDots-${resolved})`} />
        {preset.showLines ? (
          <>
            <Line
              x1="0"
              y1="44"
              x2="100%"
              y2="44"
              stroke={theme.colors.accent}
              strokeOpacity={preset.lineOpacity}
              strokeWidth="1"
            />
            <Line
              x1="0"
              y1="96%"
              x2="100%"
              y2="96%"
              stroke={theme.colors.accent}
              strokeOpacity={preset.lineOpacity * 0.7}
              strokeWidth="1"
            />
          </>
        ) : null}
      </Svg>
    </View>
  );
}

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
  const toneStyles =
    tone === "online"
      ? { dot: styles.dotOnline, text: styles.pillTextOnline }
      : tone === "accent"
        ? { dot: styles.dotAccent, text: styles.pillTextAccent }
        : { dot: styles.dotNeutral, text: styles.pillTextNeutral };

  return (
    <View style={styles.pill}>
      <View style={[styles.dot, toneStyles.dot]} />
      <Text style={[styles.pillText, toneStyles.text]}>{label}</Text>
    </View>
  );
}

const CORNER_SIZE = 10;

const styles = StyleSheet.create((theme) => ({
  backdropFill: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    overflow: "hidden",
  },
  backdropTransparent: {
    backgroundColor: "transparent",
  },
  backdropSvg: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  techCard: {
    position: "relative",
    backgroundColor: theme.colors.surface1,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 18,
    overflow: "hidden",
  },
  corner: {
    position: "absolute",
    width: CORNER_SIZE,
    height: CORNER_SIZE,
    borderColor: theme.colors.accent,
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
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 999,
  },
  dotOnline: {
    backgroundColor: theme.colors.statusSuccess,
  },
  dotAccent: {
    backgroundColor: theme.colors.accent,
  },
  dotNeutral: {
    backgroundColor: theme.colors.foregroundExtraMuted,
  },
  pillText: {
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.3,
  },
  pillTextOnline: {
    color: theme.colors.statusSuccess,
  },
  pillTextAccent: {
    color: theme.colors.accentBright,
  },
  pillTextNeutral: {
    color: theme.colors.foregroundMuted,
  },
}));
