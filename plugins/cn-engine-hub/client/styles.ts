import { useMemo } from "react";
import { StyleSheet } from "react-native";
import type { PluginScreenProps } from "@getpaseo/plugin/client";

export function useHubStyles(theme: PluginScreenProps["theme"], compact: boolean) {
  const fsSm = theme.fontSize?.sm ?? 12;
  const fsBase = theme.fontSize?.base ?? 14;
  const fsLg = theme.fontSize?.lg ?? 16;
  const fsXl = theme.fontSize?.xl ?? 20;
  const fsCode = theme.fontSize?.code ?? 12;

  return useMemo(
    () =>
      StyleSheet.create({
        root: {
          flex: 1,
          backgroundColor: theme.colors.surface0,
        },
        header: {
          paddingHorizontal: compact ? 16 : 24,
          paddingTop: compact ? 14 : 20,
          paddingBottom: 12,
          flexDirection: compact ? "column" : "row",
          alignItems: compact ? "flex-start" : "center",
          justifyContent: "space-between",
          gap: 10,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
        },
        headerTextWrap: {
          flex: 1,
          gap: 4,
        },
        title: {
          color: theme.colors.foreground,
          fontSize: fsXl,
          fontWeight: "700",
        },
        subtitle: {
          color: theme.colors.foregroundMuted,
          fontSize: fsSm,
        },
        tabBar: {
          flexDirection: "row",
          flexWrap: "wrap",
          gap: 8,
          paddingHorizontal: compact ? 16 : 24,
          paddingVertical: 10,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
        },
        tabChip: {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 12,
          paddingVertical: 7,
          borderRadius: 8,
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: theme.colors.border,
        },
        tabChipActive: {
          backgroundColor: theme.colors.accent,
          borderColor: theme.colors.accent,
        },
        tabChipText: {
          color: theme.colors.foreground,
          fontSize: fsSm,
          fontWeight: "600",
        },
        tabChipTextActive: {
          color: theme.colors.accentForeground,
        },
        scroll: {
          flex: 1,
        },
        scrollContent: {
          padding: compact ? 16 : 24,
          paddingBottom: 48,
        },
        sectionStack: {
          gap: 12,
        },
        sectionHeading: {
          color: theme.colors.foreground,
          fontSize: fsLg,
          fontWeight: "600",
          marginTop: 4,
        },
        infoBanner: {
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          padding: 12,
          borderRadius: 10,
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: theme.colors.border,
        },
        infoBannerText: {
          flex: 1,
          color: theme.colors.foregroundMuted,
          fontSize: fsSm,
          lineHeight: fsSm * 1.45,
        },
        card: {
          padding: compact ? 14 : 16,
          borderRadius: 12,
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: theme.colors.border,
          gap: 8,
        },
        subItem: {
          paddingTop: 10,
          borderTopWidth: 1,
          borderTopColor: theme.colors.border,
          gap: 6,
        },
        cardTitle: {
          color: theme.colors.foreground,
          fontSize: fsBase,
          fontWeight: "600",
        },
        mutedText: {
          color: theme.colors.foregroundMuted,
          fontSize: fsBase,
        },
        mutedSmall: {
          color: theme.colors.foregroundMuted,
          fontSize: fsSm,
          lineHeight: fsSm * 1.45,
        },
        successSmall: {
          color: theme.colors.statusSuccess,
          fontSize: fsSm,
        },
        warningSmall: {
          color: theme.colors.statusWarning,
          fontSize: fsSm,
        },
        dangerText: {
          color: theme.colors.statusDanger,
          fontSize: fsBase,
        },
        dangerSmall: {
          color: theme.colors.statusDanger,
          fontSize: fsSm,
        },
        codeText: {
          color: theme.colors.foregroundMuted,
          fontSize: fsCode,
        },
        linkText: {
          color: theme.colors.accent,
          fontSize: fsSm,
          fontWeight: "600",
        },
        rowBetween: {
          flexDirection: compact ? "column" : "row",
          alignItems: compact ? "flex-start" : "center",
          justifyContent: "space-between",
          gap: 8,
        },
        rowInline: {
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 6,
        },
        actionRow: {
          flexDirection: "row",
          flexWrap: "wrap",
          gap: 8,
          marginTop: 4,
        },
        endpointRow: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          paddingHorizontal: 10,
          paddingVertical: 6,
          borderRadius: 6,
          backgroundColor: theme.colors.surface2,
        },
        primaryBtn: {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 12,
          paddingVertical: 7,
          borderRadius: 8,
          backgroundColor: theme.colors.accent,
        },
        primaryBtnText: {
          color: theme.colors.accentForeground,
          fontSize: fsSm,
          fontWeight: "600",
        },
        secondaryBtn: {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 11,
          paddingVertical: 7,
          borderRadius: 8,
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.border,
        },
        secondaryBtnText: {
          color: theme.colors.foreground,
          fontSize: fsSm,
          fontWeight: "500",
        },
        dangerBtn: {
          paddingHorizontal: 11,
          paddingVertical: 7,
          borderRadius: 8,
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.statusDanger,
        },
        dangerBtnText: {
          color: theme.colors.statusDanger,
          fontSize: fsSm,
          fontWeight: "500",
        },
        statusBadge: {
          paddingHorizontal: 8,
          paddingVertical: 2,
          borderRadius: 999,
          borderWidth: 1,
        },
        statusBadgeText: {
          fontSize: 11,
          fontWeight: "600",
        },
        protoBadge: {
          paddingHorizontal: 7,
          paddingVertical: 2,
          borderRadius: 6,
          backgroundColor: theme.colors.surface2,
        },
        protoBadgeText: {
          color: theme.colors.foregroundMuted,
          fontSize: 11,
          fontWeight: "600",
        },
        primaryBadge: {
          paddingHorizontal: 8,
          paddingVertical: 2,
          borderRadius: 999,
          backgroundColor: theme.colors.accent,
        },
        primaryBadgeText: {
          color: theme.colors.accentForeground,
          fontSize: 11,
          fontWeight: "600",
        },
        warningBadge: {
          paddingHorizontal: 8,
          paddingVertical: 2,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: theme.colors.statusWarning,
        },
        warningBadgeText: {
          color: theme.colors.statusWarning,
          fontSize: 11,
          fontWeight: "600",
        },
        chipWrap: {
          flexDirection: "row",
          flexWrap: "wrap",
          gap: 8,
          marginTop: 4,
        },
        presetChip: {
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          paddingHorizontal: 10,
          paddingVertical: 6,
          borderRadius: 8,
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.border,
        },
        presetChipText: {
          color: theme.colors.foreground,
          fontSize: fsSm,
        },
        toggleChip: {
          paddingHorizontal: 10,
          paddingVertical: 6,
          borderRadius: 8,
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.border,
        },
        toggleChipActive: {
          backgroundColor: theme.colors.accent,
          borderColor: theme.colors.accent,
        },
        toggleChipText: {
          color: theme.colors.foreground,
          fontSize: fsSm,
        },
        toggleChipTextActive: {
          color: theme.colors.accentForeground,
          fontWeight: "600",
        },
        logBox: {
          padding: 10,
          borderRadius: 8,
          backgroundColor: theme.colors.surface0,
          borderWidth: 1,
          borderColor: theme.colors.border,
          gap: 3,
        },
        logLine: {
          color: theme.colors.foregroundMuted,
          fontSize: fsCode,
        },
        advancedToggle: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 12,
          paddingVertical: 10,
          borderRadius: 8,
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.border,
          marginTop: 8,
        },
        advancedBox: {
          padding: 12,
          borderRadius: 10,
          backgroundColor: theme.colors.surface0,
          borderWidth: 1,
          borderColor: theme.colors.border,
          gap: 8,
          marginTop: 4,
        },
        formStack: {
          gap: 8,
        },
        fieldLabel: {
          color: theme.colors.foreground,
          fontSize: fsSm,
          fontWeight: "600",
          marginTop: 4,
        },
        input: {
          paddingHorizontal: 10,
          paddingVertical: 8,
          borderRadius: 8,
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.border,
          color: theme.colors.foreground,
          fontSize: fsBase,
        },
        textArea: {
          minHeight: 96,
          padding: 10,
          borderRadius: 8,
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.border,
          color: theme.colors.foreground,
          fontSize: fsBase,
          textAlignVertical: "top",
        },
        urlBox: {
          padding: 10,
          borderRadius: 8,
          backgroundColor: theme.colors.surface0,
          borderWidth: 1,
          borderColor: theme.colors.accent,
          gap: 6,
        },
        urlText: {
          color: theme.colors.accent,
          fontSize: fsCode,
          lineHeight: fsCode * 1.45,
        },
        codeInputRow: {
          flexDirection: compact ? "column" : "row",
          alignItems: compact ? "stretch" : "center",
          gap: 8,
        },
        codeInputFlex: {
          flex: 1,
        },
      }),
    [theme, compact, fsSm, fsBase, fsLg, fsXl, fsCode],
  );
}
