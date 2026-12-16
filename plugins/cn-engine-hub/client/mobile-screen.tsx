import { useCallback, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getMobileBridgeStatusRpc,
  rotateMobileTokenRpc,
  type MobileRelayMode,
} from "../shared/contracts.js";
import { useHubStyles } from "./styles.js";

const QR_STYLES = StyleSheet.create({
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
    backgroundColor: "#0F1117",
  },
  qrLight: {
    backgroundColor: "#FFFFFF",
  },
  qrCaption: {
    marginTop: 8,
    fontSize: 11,
    fontWeight: "600",
    color: "#334155",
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
      <Text style={QR_STYLES.qrCaption}>使用 LMP 微信小程序扫一扫配对</Text>
    </View>
  );
}

export function MobileScreen({ theme, layout }: PluginScreenProps) {
  const compact = layout.compact;
  const styles = useHubStyles(theme, compact);
  const toast = useToast();
  const fetchStatus = useRpc(getMobileBridgeStatusRpc);
  const rotateToken = useRpc(rotateMobileTokenRpc);
  const queryClient = useQueryClient();

  const [preferredIp, setPreferredIp] = useState<string | undefined>(undefined);
  const [showFullToken, setShowFullToken] = useState(false);

  const statusQuery = useQuery({
    queryKey: ["cn-engine-hub", "mobile-status", preferredIp ?? "auto"],
    queryFn: () => fetchStatus(preferredIp ? { preferredIp } : {}),
    refetchInterval: 6000,
  });

  const rotateMutation = useMutation({
    mutationFn: () => rotateToken({}),
    onSuccess: (next) => {
      queryClient.setQueryData(["cn-engine-hub", "mobile-status", preferredIp ?? "auto"], next);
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

  const status = statusQuery.data;
  const statusColor = status?.running ? theme.colors.statusSuccess : theme.colors.statusDanger;

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <View style={styles.headerTextWrap}>
          <Text style={styles.title}>手机与微信小程序连接</Text>
          <Text style={styles.subtitle}>
            微信扫一扫即连本机 LMP，手机端完整支持双步选 CLI×模型、权限审批、引擎中心与 API 路由
          </Text>
        </View>
        <View style={styles.actionRow}>
          <Pressable
            accessibilityRole="button"
            style={styles.secondaryBtn}
            onPress={() => void statusQuery.refetch()}
          >
            <Icon name="RefreshCw" size={14} color={theme.colors.foreground} />
            <Text style={styles.secondaryBtnText}>刷新状态</Text>
          </Pressable>
        </View>
      </View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        <View style={styles.sectionStack}>
          {statusQuery.isLoading ? (
            <View style={styles.card}>
              <Text style={styles.mutedText}>正在读取手机连接桥接服务状态…</Text>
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
                <View style={styles.rowBetween}>
                  <View style={styles.rowInline}>
                    <Icon name="Smartphone" size={18} color={theme.colors.accent} />
                    <Text style={styles.cardTitle}>扫码配对（{status.hostName}）</Text>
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
                  <Text style={styles.mutedSmall}>在线手机端：{status.connectedClients} 台</Text>
                </View>

                {status.lastError ? (
                  <Text style={styles.dangerSmall}>桥接异常：{status.lastError}</Text>
                ) : null}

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
                        style={styles.primaryBtn}
                        onPress={() => void handleCopy(status.pairingUrl, "小程序连接码")}
                      >
                        <Icon name="Copy" size={14} color={theme.colors.accentForeground} />
                        <Text style={styles.primaryBtnText}>复制小程序连接码</Text>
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
              </View>

              <View style={styles.card}>
                <Text style={styles.cardTitle}>三步连上微信小程序（iOS & Android 通用）</Text>
                <Text style={styles.mutedSmall}>
                  1. 用「微信开发者工具」导入项目目录
                  packages/miniprogram（已内置测试配置且关闭域名校验）。
                </Text>
                <Text style={styles.mutedSmall}>
                  2. 电脑和手机连同一个
                  Wi-Fi，在微信开发者工具点「预览」后用微信扫码打开小程序，再点「扫一扫连接电脑」扫描上方二维码即可秒连。
                </Text>
                <Text style={styles.mutedSmall}>
                  3. 若真机提示无法访问，请在 Windows 防火墙放行 TCP {status.port}{" "}
                  端口，或将网络类型设为「专用网络」。
                </Text>
              </View>

              <View style={styles.infoBanner}>
                <Icon name="Globe" size={16} color={theme.colors.accent} />
                <Text style={styles.infoBannerText}>
                  公网远程与自建国内服务器切换：当前原生通道默认继续复用 Paseo
                  官方中继；微信小程序上线外网时，可在「设置 → 引擎与模型中枢」填入你已 ICP
                  备案的公网域名或中继地址。完整服务端交接说明见仓库 docs/SERVER_RELAY_HANDOFF.md。
                </Text>
              </View>
            </>
          )}
        </View>
      </ScrollView>
    </View>
  );
}
