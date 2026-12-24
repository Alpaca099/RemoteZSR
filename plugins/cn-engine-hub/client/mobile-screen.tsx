import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRpc, useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getMobileBridgeStatusRpc,
  getPairCodeRpc,
  refreshPairCodeRpc,
  revokePairCodeRpc,
  rotateMobileTokenRpc,
  type PairCodeStatus,
} from "../shared/contracts.js";
import { useHubStyles } from "./styles.js";
import { hubMessages } from "./messages.js";
import { useHubLocale } from "./use-hub-locale.js";

const QR_STYLES = StyleSheet.create({
  digitRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    flexWrap: "wrap",
    gap: 8,
    paddingVertical: 14,
  },
  digitGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  digitSep: {
    width: 10,
    height: 3,
    borderRadius: 2,
    marginHorizontal: 4,
  },
  digitBox: {
    width: 48,
    height: 60,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  digitText: {
    fontSize: 28,
    fontWeight: "700",
    fontFamily: "monospace",
  },
  countdownRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    marginBottom: 8,
  },
  heroActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: 10,
    marginTop: 6,
  },
  qrOuter: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 8,
  },
  qrPaper: {
    backgroundColor: "#FFFFFF",
    padding: 14,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  qrRow: {
    flexDirection: "row",
  },
  qrDark: {
    backgroundColor: "#141210",
  },
  qrLight: {
    backgroundColor: "#FFFFFF",
  },
  qrCaption: {
    marginTop: 8,
    fontSize: 11,
    fontWeight: "600",
    color: "#3F3A35",
  },
  layoutRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 16,
    alignItems: "flex-start",
  },
  qrColumn: {
    minWidth: 250,
    alignItems: "center",
  },
  detailColumn: {
    flex: 1,
    minWidth: 260,
    gap: 10,
  },
  tokenText: {
    flex: 1,
  },
});

function formatRemainingTime(expiresAt: number, now: number, expiredLabel: string): string {
  if (!expiresAt || expiresAt <= now) return expiredLabel;
  const sec = Math.max(0, Math.floor((expiresAt - now) / 1000));
  const m = String(Math.floor(sec / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function PairCodeDigits({ code, theme }: { code: string; theme: PluginScreenProps["theme"] }) {
  const chars = (code && code.length === 6 ? code : "------").split("");
  const boxStyle = useMemo(
    () => [
      QR_STYLES.digitBox,
      {
        backgroundColor: theme.colors.surface0,
        borderColor: code.length === 6 ? theme.colors.accent : theme.colors.border,
      },
    ],
    [code.length, theme],
  );
  const textStyle = useMemo(
    () => [QR_STYLES.digitText, { color: theme.colors.foreground }],
    [theme],
  );
  const sepStyle = useMemo(
    () => [QR_STYLES.digitSep, { backgroundColor: theme.colors.accent }],
    [theme],
  );

  return (
    <View style={QR_STYLES.digitRow}>
      <View style={QR_STYLES.digitGroup}>
        {chars.slice(0, 3).map((ch, idx) => (
          <View key={`l-${idx}`} style={boxStyle}>
            <Text style={textStyle}>{ch}</Text>
          </View>
        ))}
      </View>
      <View style={sepStyle} />
      <View style={QR_STYLES.digitGroup}>
        {chars.slice(3, 6).map((ch, idx) => (
          <View key={`r-${idx}`} style={boxStyle}>
            <Text style={textStyle}>{ch}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function QrMatrixView({ qrSize, qrRows }: { qrSize: number; qrRows: string[] }) {
  const { t } = useTranslation(hubMessages);
  const cellSize = useMemo(() => {
    if (qrSize <= 0) return 4;
    if (qrSize >= 49) return 4;
    if (qrSize >= 41) return 5;
    return 6;
  }, [qrSize]);

  if (qrSize <= 0 || qrRows.length === 0) {
    return (
      <View style={QR_STYLES.qrPaper}>
        <Text style={QR_STYLES.qrCaption}>{t("mobile.qrGenerating")}</Text>
      </View>
    );
  }

  return (
    <View style={QR_STYLES.qrPaper}>
      <View>
        {qrRows.map((row, rIdx) => (
          <View key={rIdx} style={QR_STYLES.qrRow}>
            {Array.from(row).map((bit, cIdx) => (
              <View
                key={cIdx}
                style={[
                  bit === "1" ? QR_STYLES.qrDark : QR_STYLES.qrLight,
                  { width: cellSize, height: cellSize },
                ]}
              />
            ))}
          </View>
        ))}
      </View>
      <Text style={QR_STYLES.qrCaption}>{t("mobile.qrCaption")}</Text>
    </View>
  );
}

function PairCodeHeroCard({
  pairCode,
  isLoading,
  now,
  refreshing,
  revoking,
  theme,
  styles,
  onCopyCode,
  onRefresh,
  onRevoke,
}: {
  pairCode: PairCodeStatus | undefined;
  isLoading: boolean;
  now: number;
  refreshing: boolean;
  revoking: boolean;
  theme: PluginScreenProps["theme"];
  styles: ReturnType<typeof useHubStyles>;
  onCopyCode: (code: string) => void;
  onRefresh: () => void;
  onRevoke: () => void;
}) {
  const { t } = useTranslation(hubMessages);
  const remaining = pairCode
    ? formatRemainingTime(pairCode.expiresAt, now, t("mobile.expired"))
    : "--:--";
  const isExpired = Boolean(pairCode && (!pairCode.code || pairCode.expiresAt <= now));
  const modeLabel =
    pairCode?.serviceMode === "cloud_backend"
      ? t("mobile.cloudPairServer")
      : t("mobile.localPairServer");

  return (
    <View style={styles.card}>
      <View style={styles.rowBetween}>
        <View style={styles.rowInline}>
          <Icon name="KeyRound" size={18} color={theme.colors.accent} />
          <Text style={styles.cardTitle}>{t("mobile.pairCodeTitle")}</Text>
          <View style={styles.primaryBadge}>
            <Text style={styles.primaryBadgeText}>{t("mobile.recommended")}</Text>
          </View>
        </View>
        <View style={styles.protoBadge}>
          <Text style={styles.protoBadgeText}>{modeLabel}</Text>
        </View>
      </View>

      <Text style={styles.mutedSmall}>{t("mobile.pairCodeDescription")}</Text>

      {isLoading && !pairCode ? (
        <Text style={styles.mutedText}>{t("mobile.requestingPairCode")}</Text>
      ) : (
        <>
          <PairCodeDigits code={isExpired ? "" : (pairCode?.code ?? "")} theme={theme} />

          <View style={QR_STYLES.countdownRow}>
            <Text style={styles.mutedSmall}>
              {pairCode?.consumed
                ? t("mobile.consumedDesc")
                : isExpired
                  ? t("mobile.expiredDesc")
                  : t("mobile.countdown", { time: remaining })}
            </Text>
          </View>

          <View style={QR_STYLES.heroActions}>
            <Pressable
              accessibilityRole="button"
              style={styles.primaryBtn}
              disabled={!pairCode?.code || isExpired}
              onPress={() => {
                if (pairCode?.code) onCopyCode(pairCode.code);
              }}
            >
              <Icon name="Copy" size={14} color={theme.colors.accentForeground} />
              <Text style={styles.primaryBtnText}>{t("mobile.copyPairCode")}</Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              style={styles.secondaryBtn}
              disabled={refreshing}
              onPress={onRefresh}
            >
              <Icon name="RefreshCw" size={14} color={theme.colors.foreground} />
              <Text style={styles.secondaryBtnText}>
                {refreshing ? t("mobile.generating") : t("mobile.newCode")}
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              style={styles.dangerBtn}
              disabled={revoking || !pairCode?.code || isExpired}
              onPress={onRevoke}
            >
              <Text style={styles.dangerBtnText}>
                {revoking ? t("mobile.revoking") : t("mobile.revokeNow")}
              </Text>
            </Pressable>
          </View>

          {pairCode?.lastError ? (
            <Text style={styles.warningSmall}>{pairCode.lastError}</Text>
          ) : null}

          <View style={styles.subItem}>
            <View style={styles.rowInline}>
              <View style={styles.protoBadge}>
                <Text style={styles.protoBadgeText}>
                  {t("mobile.nativeChannel", {
                    status: pairCode?.nativeOfferReady
                      ? t("mobile.nativeReady")
                      : t("mobile.nativeLan"),
                  })}
                </Text>
              </View>
              <View style={styles.protoBadge}>
                <Text style={styles.protoBadgeText}>{t("mobile.miniProgramChannel")}</Text>
              </View>
            </View>
            <Text style={styles.codeText} numberOfLines={1}>
              {t("mobile.pairBackend", {
                url: pairCode?.serviceUrl || t("mobile.notConfigured"),
              })}
            </Text>
            {!pairCode?.nativeOfferReady ? (
              <Text style={styles.mutedSmall}>{t("mobile.nativeHint")}</Text>
            ) : null}
          </View>
        </>
      )}
    </View>
  );
}

export function MobileScreen({ theme, layout }: PluginScreenProps) {
  const compact = layout.compact;
  const styles = useHubStyles(theme, compact);
  const toast = useToast();
  const { t, locale } = useTranslation(hubMessages);
  useHubLocale(locale);
  const fetchStatus = useRpc(getMobileBridgeStatusRpc);
  const rotateToken = useRpc(rotateMobileTokenRpc);
  const fetchPairCode = useRpc(getPairCodeRpc);
  const refreshPairCode = useRpc(refreshPairCodeRpc);
  const revokePairCode = useRpc(revokePairCodeRpc);
  const queryClient = useQueryClient();

  const [preferredIp, setPreferredIp] = useState<string | undefined>(undefined);
  const [showFullToken, setShowFullToken] = useState(false);
  const [showAdvancedQr, setShowAdvancedQr] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const statusQuery = useQuery({
    queryKey: ["cn-engine-hub", "mobile-status", preferredIp ?? "auto"],
    queryFn: () => fetchStatus(preferredIp ? { preferredIp } : {}),
    refetchInterval: 6000,
  });

  const pairCodeQuery = useQuery({
    queryKey: ["cn-engine-hub", "pair-code", preferredIp ?? "auto"],
    queryFn: () => fetchPairCode(preferredIp ? { preferredIp } : {}),
    refetchInterval: 15_000,
  });

  const refreshCodeMutation = useMutation({
    mutationFn: () => refreshPairCode(preferredIp ? { preferredIp } : {}),
    onSuccess: (next) => {
      queryClient.setQueryData(["cn-engine-hub", "pair-code", preferredIp ?? "auto"], next);
      toast.show(t("mobile.toastNewCode", { code: next.code }), { variant: "success" });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : t("mobile.refreshFailed"));
    },
  });

  const revokeCodeMutation = useMutation({
    mutationFn: () => revokePairCode({}),
    onSuccess: () => {
      queryClient.setQueryData(
        ["cn-engine-hub", "pair-code", preferredIp ?? "auto"],
        (prev: PairCodeStatus | undefined) =>
          prev ? { ...prev, code: "", expiresAt: 0, consumed: false } : prev,
      );
      toast.show(t("mobile.revokedToast"), { variant: "success" });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : t("mobile.revokeFailed"));
    },
  });

  const rotateMutation = useMutation({
    mutationFn: () => rotateToken({}),
    onSuccess: (next) => {
      queryClient.setQueryData(["cn-engine-hub", "mobile-status", preferredIp ?? "auto"], next);
      void queryClient.invalidateQueries({ queryKey: ["cn-engine-hub", "pair-code"] });
      toast.show(t("mobile.rotatedToast"), { variant: "success" });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : t("mobile.rotateFailed"));
    },
  });

  const handleCopy = useCallback(
    async (value: string, label: string) => {
      try {
        await copyText(value);
        toast.show(t("mobile.copied", { label }), { variant: "success" });
      } catch {
        toast.error(t("mobile.copyFailed", { label }));
      }
    },
    [t, toast],
  );

  const handleCopyCode = useCallback(
    (code: string) => {
      void handleCopy(code, t("mobile.copyCodeLabel"));
    },
    [handleCopy, t],
  );

  const handleRefreshAll = useCallback(() => {
    void statusQuery.refetch();
    void pairCodeQuery.refetch();
  }, [pairCodeQuery, statusQuery]);

  const status = statusQuery.data;
  const statusColor = status?.running ? theme.colors.statusSuccess : theme.colors.statusDanger;

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <View style={styles.headerTextWrap}>
          <Text style={styles.title}>{t("mobile.headerTitle")}</Text>
          <Text style={styles.subtitle}>{t("mobile.headerSubtitle")}</Text>
        </View>
        <View style={styles.actionRow}>
          <Pressable
            accessibilityRole="button"
            style={styles.secondaryBtn}
            onPress={handleRefreshAll}
          >
            <Icon name="RefreshCw" size={14} color={theme.colors.foreground} />
            <Text style={styles.secondaryBtnText}>{t("mobile.refreshStatus")}</Text>
          </Pressable>
        </View>
      </View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        <View style={styles.sectionStack}>
          <PairCodeHeroCard
            pairCode={pairCodeQuery.data}
            isLoading={pairCodeQuery.isLoading}
            now={now}
            refreshing={refreshCodeMutation.isPending}
            revoking={revokeCodeMutation.isPending}
            theme={theme}
            styles={styles}
            onCopyCode={handleCopyCode}
            onRefresh={() => refreshCodeMutation.mutate()}
            onRevoke={() => revokeCodeMutation.mutate()}
          />

          {statusQuery.isLoading ? (
            <View style={styles.card}>
              <Text style={styles.mutedText}>{t("mobile.readingStatus")}</Text>
            </View>
          ) : statusQuery.error || !status ? (
            <View style={styles.card}>
              <Text style={styles.dangerText}>
                {t("mobile.readFailed", {
                  error:
                    statusQuery.error instanceof Error
                      ? statusQuery.error.message
                      : t("mobile.unknownError"),
                })}
              </Text>
            </View>
          ) : (
            <>
              <View style={styles.card}>
                <Pressable
                  accessibilityRole="button"
                  style={styles.rowBetween}
                  onPress={() => setShowAdvancedQr((v) => !v)}
                >
                  <View style={styles.rowInline}>
                    <Icon name="QrCode" size={18} color={theme.colors.accent} />
                    <Text style={styles.cardTitle}>
                      {t("mobile.advancedQrTitle", { host: status.hostName })}
                    </Text>
                    <View style={[styles.statusBadge, { borderColor: statusColor }]}>
                      <Text style={[styles.statusBadgeText, { color: statusColor }]}>
                        {status.running
                          ? t("mobile.listening", { port: status.port })
                          : t("mobile.stopped")}
                      </Text>
                    </View>
                    <View style={styles.protoBadge}>
                      <Text style={styles.protoBadgeText}>
                        {status.relayMode === "public_reverse_proxy"
                          ? t("mobile.relayPublicReverseProxy")
                          : status.relayMode === "outbound_wss_tunnel"
                            ? t("mobile.relayOutboundTunnel")
                            : t("mobile.relayLanDirect")}
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.linkText}>
                    {showAdvancedQr
                      ? t("mobile.collapse")
                      : t("mobile.expandOnline", { count: status.connectedClients })}
                  </Text>
                </Pressable>

                {status.lastError ? (
                  <Text style={styles.dangerSmall}>
                    {t("mobile.bridgeError", { error: status.lastError })}
                  </Text>
                ) : null}

                {showAdvancedQr ? (
                  <View style={QR_STYLES.layoutRow}>
                    <View style={QR_STYLES.qrColumn}>
                      <View style={QR_STYLES.qrOuter}>
                        <QrMatrixView qrSize={status.qrSize} qrRows={status.qrRows} />
                      </View>
                    </View>

                    <View style={QR_STYLES.detailColumn}>
                      <Text style={styles.mutedSmall}>{status.relayMessage}</Text>

                      <View style={styles.endpointRow}>
                        <Text style={[styles.codeText, QR_STYLES.tokenText]} numberOfLines={1}>
                          {t("mobile.serviceUrl", { url: status.primaryUrl })}
                        </Text>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() =>
                            void handleCopy(status.primaryUrl, t("mobile.serviceAddress"))
                          }
                        >
                          <Text style={styles.linkText}>{t("mobile.copy")}</Text>
                        </Pressable>
                      </View>

                      <View style={styles.endpointRow}>
                        <Text style={[styles.codeText, QR_STYLES.tokenText]} numberOfLines={1}>
                          {t("mobile.pairKey", {
                            key: showFullToken ? status.tokenFull : status.tokenMasked,
                          })}
                        </Text>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => setShowFullToken((v) => !v)}
                        >
                          <Text style={styles.linkText}>
                            {showFullToken ? t("mobile.hide") : t("mobile.show")}
                          </Text>
                        </Pressable>
                      </View>

                      {status.lanIps.length > 1 && !status.relayPublicUrl ? (
                        <View style={styles.subItem}>
                          <Text style={styles.mutedSmall}>{t("mobile.lanIpHint")}</Text>
                          <View style={styles.rowInline}>
                            {status.lanIps.map((ip) => {
                              const active = status.primaryUrl.includes(ip);
                              return (
                                <Pressable
                                  key={ip}
                                  accessibilityRole="button"
                                  style={[styles.tabChip, active && styles.tabChipActive]}
                                  onPress={() => setPreferredIp(ip)}
                                >
                                  <Text
                                    style={[styles.tabChipText, active && styles.tabChipTextActive]}
                                  >
                                    {ip}
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                        </View>
                      ) : null}

                      <View style={styles.actionRow}>
                        <Pressable
                          accessibilityRole="button"
                          style={styles.secondaryBtn}
                          onPress={() =>
                            void handleCopy(status.pairingUrl, t("mobile.miniProgramCodeLabel"))
                          }
                        >
                          <Icon name="Copy" size={14} color={theme.colors.foreground} />
                          <Text style={styles.secondaryBtnText}>
                            {t("mobile.copyMiniProgramCode")}
                          </Text>
                        </Pressable>

                        <Pressable
                          accessibilityRole="button"
                          style={styles.secondaryBtn}
                          onPress={() => void handleCopy(status.tokenFull, t("mobile.pairKeyLabel"))}
                        >
                          <Icon name="KeyRound" size={14} color={theme.colors.foreground} />
                          <Text style={styles.secondaryBtnText}>{t("mobile.copyKey")}</Text>
                        </Pressable>

                        <Pressable
                          accessibilityRole="button"
                          style={styles.dangerBtn}
                          disabled={rotateMutation.isPending}
                          onPress={() => rotateMutation.mutate()}
                        >
                          <Text style={styles.dangerBtnText}>
                            {rotateMutation.isPending ? t("mobile.resetting") : t("mobile.resetKey")}
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  </View>
                ) : null}
              </View>

              <View style={styles.infoBanner}>
                <Icon name="Globe" size={16} color={theme.colors.accent} />
                <Text style={styles.infoBannerText}>{t("mobile.backendNotes")}</Text>
              </View>
            </>
          )}
        </View>
      </ScrollView>
    </View>
  );
}
