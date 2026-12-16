import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getMobileBridgeStatusRpc,
  getPairCodeRpc,
  refreshPairCodeRpc,
  revokePairCodeRpc,
  rotateMobileTokenRpc,
  type MobileRelayMode,
  type PairCodeStatus,
} from "../shared/contracts.js";
import { useHubStyles } from "./styles.js";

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

function formatRelayModeLabel(mode: MobileRelayMode): string {
  if (mode === "public_reverse_proxy") return "公网反向代理";
  if (mode === "outbound_wss_tunnel") return "自建出站中继";
  return "局域网直连";
}

function formatRemainingTime(expiresAt: number, now: number): string {
  if (!expiresAt || expiresAt <= now) return "已过期";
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
  const cellSize = useMemo(() => {
    if (qrSize <= 0) return 4;
    if (qrSize >= 49) return 4;
    if (qrSize >= 41) return 5;
    return 6;
  }, [qrSize]);

  if (qrSize <= 0 || qrRows.length === 0) {
    return (
      <View style={QR_STYLES.qrPaper}>
        <Text style={QR_STYLES.qrCaption}>二维码生成中…</Text>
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
      <Text style={QR_STYLES.qrCaption}>微信小程序扫一扫备用二维码</Text>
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
  const remaining = pairCode ? formatRemainingTime(pairCode.expiresAt, now) : "--:--";
  const isExpired = Boolean(pairCode && (!pairCode.code || pairCode.expiresAt <= now));
  const modeLabel =
    pairCode?.serviceMode === "cloud_backend" ? "云端配对服务器" : "本机联调服务（等待接入后端）";

  return (
    <View style={styles.card}>
      <View style={styles.rowBetween}>
        <View style={styles.rowInline}>
          <Icon name="KeyRound" size={18} color={theme.colors.accent} />
          <Text style={styles.cardTitle}>6 位数字配对码（三端统一入口）</Text>
          <View style={styles.primaryBadge}>
            <Text style={styles.primaryBadgeText}>推荐</Text>
          </View>
        </View>
        <View style={styles.protoBadge}>
          <Text style={styles.protoBadgeText}>{modeLabel}</Text>
        </View>
      </View>

      <Text style={styles.mutedSmall}>
        在 Android / iOS 原生 App 或微信小程序首页输入下方 6 位数字即可自动配对本机（用完即毁，5
        分钟有效）。
      </Text>

      {isLoading && !pairCode ? (
        <Text style={styles.mutedText}>正在向配对服务申请 6 位数字配对码…</Text>
      ) : (
        <>
          <PairCodeDigits code={isExpired ? "" : (pairCode?.code ?? "")} theme={theme} />

          <View style={QR_STYLES.countdownRow}>
            <Text style={styles.mutedSmall}>
              {pairCode?.consumed
                ? "该配对码已被使用，请点击「换一个新码」重新生成"
                : isExpired
                  ? "配对码已失效，请点击「换一个新码」重新生成"
                  : `有效期倒计时：${remaining}`}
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
              <Text style={styles.primaryBtnText}>复制 6 位配对码</Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              style={styles.secondaryBtn}
              disabled={refreshing}
              onPress={onRefresh}
            >
              <Icon name="RefreshCw" size={14} color={theme.colors.foreground} />
              <Text style={styles.secondaryBtnText}>{refreshing ? "生成中…" : "换一个新码"}</Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              style={styles.dangerBtn}
              disabled={revoking || !pairCode?.code || isExpired}
              onPress={onRevoke}
            >
              <Text style={styles.dangerBtnText}>{revoking ? "作废中…" : "立即作废"}</Text>
            </Pressable>
          </View>

          {pairCode?.lastError ? (
            <Text style={styles.warningSmall}>{pairCode.lastError}</Text>
          ) : null}

          <View style={styles.subItem}>
            <View style={styles.rowInline}>
              <View style={styles.protoBadge}>
                <Text style={styles.protoBadgeText}>
                  原生通道：{pairCode?.nativeOfferReady ? "E2EE 公网中继已就绪" : "局域网/本机直连"}
                </Text>
              </View>
              <View style={styles.protoBadge}>
                <Text style={styles.protoBadgeText}>小程序通道：已就绪</Text>
              </View>
            </View>
            <Text style={styles.codeText} numberOfLines={1}>
              配对后端接口：{pairCode?.serviceUrl || "未配置"}/v1/pair-codes
            </Text>
            {!pairCode?.nativeOfferReady ? (
              <Text style={styles.mutedSmall}>
                提示：如需外网 4G/5G 使用原生 App，可在左下角「设置 → 主机 →
                配对设备」开启中继，此后生成的 6 位码将自动附带端到端加密公网凭证。
              </Text>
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
      toast.show(`已生成新配对码：${next.code}`, { variant: "success" });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "刷新配对码失败");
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
      toast.show("已作废当前 6 位配对码", { variant: "success" });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "作废配对码失败");
    },
  });

  const rotateMutation = useMutation({
    mutationFn: () => rotateToken({}),
    onSuccess: (next) => {
      queryClient.setQueryData(["cn-engine-hub", "mobile-status", preferredIp ?? "auto"], next);
      void queryClient.invalidateQueries({ queryKey: ["cn-engine-hub", "pair-code"] });
      toast.show("已刷新配对密钥并断开所有旧设备连接", { variant: "success" });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "刷新配对密钥失败");
    },
  });

  const handleCopy = useCallback(
    async (value: string, label: string) => {
      try {
        await copyText(value);
        toast.show(`已复制${label}`, { variant: "success" });
      } catch {
        toast.error(`复制${label}失败`);
      }
    },
    [toast],
  );

  const handleCopyCode = useCallback(
    (code: string) => {
      void handleCopy(code, " 6 位配对码");
    },
    [handleCopy],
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
          <Text style={styles.title}>手机连接中心</Text>
          <Text style={styles.subtitle}>
            原生 Android / iOS 与微信小程序统一使用 6 位数字配对码连接本机 LMP
          </Text>
        </View>
        <View style={styles.actionRow}>
          <Pressable
            accessibilityRole="button"
            style={styles.secondaryBtn}
            onPress={handleRefreshAll}
          >
            <Icon name="RefreshCw" size={14} color={theme.colors.foreground} />
            <Text style={styles.secondaryBtnText}>刷新状态</Text>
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
              <Text style={styles.mutedText}>正在读取桥接服务状态…</Text>
            </View>
          ) : statusQuery.error || !status ? (
            <View style={styles.card}>
              <Text style={styles.dangerText}>
                无法读取手机连接服务：
                {statusQuery.error instanceof Error ? statusQuery.error.message : "未知错误"}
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
                    <Text style={styles.cardTitle}>备用扫码与桥接详情（{status.hostName}）</Text>
                    <View style={[styles.statusBadge, { borderColor: statusColor }]}>
                      <Text style={[styles.statusBadgeText, { color: statusColor }]}>
                        {status.running ? `监听中 :${status.port}` : "已停止"}
                      </Text>
                    </View>
                    <View style={styles.protoBadge}>
                      <Text style={styles.protoBadgeText}>
                        {formatRelayModeLabel(status.relayMode)}
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.linkText}>
                    {showAdvancedQr ? "收起 ▲" : `展开 · 在线 ${status.connectedClients} 台 ▾`}
                  </Text>
                </Pressable>

                {status.lastError ? (
                  <Text style={styles.dangerSmall}>桥接异常：{status.lastError}</Text>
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
                          服务地址：{status.primaryUrl}
                        </Text>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => void handleCopy(status.primaryUrl, "服务地址")}
                        >
                          <Text style={styles.linkText}>复制</Text>
                        </Pressable>
                      </View>

                      <View style={styles.endpointRow}>
                        <Text style={[styles.codeText, QR_STYLES.tokenText]} numberOfLines={1}>
                          配对密钥：{showFullToken ? status.tokenFull : status.tokenMasked}
                        </Text>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => setShowFullToken((v) => !v)}
                        >
                          <Text style={styles.linkText}>{showFullToken ? "隐藏" : "显示"}</Text>
                        </Pressable>
                      </View>

                      {status.lanIps.length > 1 && !status.relayPublicUrl ? (
                        <View style={styles.subItem}>
                          <Text style={styles.mutedSmall}>
                            切换局域网网卡 IP（如果手机连不上请换一个）：
                          </Text>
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
                          onPress={() => void handleCopy(status.pairingUrl, "小程序连接码")}
                        >
                          <Icon name="Copy" size={14} color={theme.colors.foreground} />
                          <Text style={styles.secondaryBtnText}>复制小程序连接码</Text>
                        </Pressable>

                        <Pressable
                          accessibilityRole="button"
                          style={styles.secondaryBtn}
                          onPress={() => void handleCopy(status.tokenFull, "配对密钥")}
                        >
                          <Icon name="KeyRound" size={14} color={theme.colors.foreground} />
                          <Text style={styles.secondaryBtnText}>复制密钥</Text>
                        </Pressable>

                        <Pressable
                          accessibilityRole="button"
                          style={styles.dangerBtn}
                          disabled={rotateMutation.isPending}
                          onPress={() => rotateMutation.mutate()}
                        >
                          <Text style={styles.dangerBtnText}>
                            {rotateMutation.isPending ? "重置中…" : "重置密钥（踢出旧设备）"}
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  </View>
                ) : null}
              </View>

              <View style={styles.infoBanner}>
                <Icon name="Globe" size={16} color={theme.colors.accent} />
                <Text style={styles.infoBannerText}>
                  服务端后端对接说明：上线公网时，只需在「设置 → 引擎与模型中枢」填入你们后端的「6
                  位配对码服务地址」（实现 POST/GET/DELETE
                  /v1/pair-codes），无需修改任何客户端交互。完整接口契约与参考实现见仓库
                  docs/SERVER_RELAY_HANDOFF.md。
                </Text>
              </View>
            </>
          )}
        </View>
      </ScrollView>
    </View>
  );
}
