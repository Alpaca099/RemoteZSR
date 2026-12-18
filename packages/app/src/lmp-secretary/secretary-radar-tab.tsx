import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Sparkles from "lucide-react-native/icons/sparkles";
import Square from "lucide-react-native/icons/square";
import { useCallback } from "react";
import { ScrollView, Text, View } from "react-native";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SECRETARY_COLORS, secretaryStyles } from "./secretary-styles";
import type { SecretaryConversationSummary } from "./types";

interface SecretaryRadarTabProps {
  overview: SecretaryConversationSummary[];
  onRefresh: () => void;
  onAskSummary: (item: SecretaryConversationSummary) => void;
  onStopConversation: (item: SecretaryConversationSummary) => void;
  onOpenConversation: (agentId: string, workspaceId: string | null) => void;
}

function getStatusDotStyle(status: string) {
  if (status === "running" || status === "initializing") {
    return secretaryStyles.statusDotRunning;
  }
  if (status === "error") {
    return secretaryStyles.statusDotError;
  }
  return secretaryStyles.statusDotIdle;
}

function RadarCard({
  item,
  onAskSummary,
  onStopConversation,
  onOpenConversation,
}: {
  item: SecretaryConversationSummary;
  onAskSummary: (item: SecretaryConversationSummary) => void;
  onStopConversation: (item: SecretaryConversationSummary) => void;
  onOpenConversation: (agentId: string, workspaceId: string | null) => void;
}) {
  const isItemRunning = item.status === "running" || item.status === "initializing";

  const handleAsk = useCallback(() => {
    onAskSummary(item);
  }, [item, onAskSummary]);

  const handleStop = useCallback(() => {
    onStopConversation(item);
  }, [item, onStopConversation]);

  const handleOpen = useCallback(() => {
    onOpenConversation(item.agentId, item.workspaceId);
  }, [item.agentId, item.workspaceId, onOpenConversation]);

  return (
    <View style={secretaryStyles.radarItem}>
      <View style={secretaryStyles.rowBetween}>
        <View style={secretaryStyles.rowGap}>
          <View style={getStatusDotStyle(item.status)} />
          <Text style={secretaryStyles.radarTitle} numberOfLines={1}>
            {item.title}
          </Text>
        </View>
        {item.pendingPermissionsCount > 0 ? (
          <View style={secretaryStyles.permPill}>
            <Text style={secretaryStyles.permPillText}>待审批 {item.pendingPermissionsCount}</Text>
          </View>
        ) : null}
      </View>

      <Text style={secretaryStyles.radarMeta} numberOfLines={1}>
        项目：{item.workspaceName} · 引擎：{item.provider}
        {item.model ? ` (${item.model})` : ""} · 状态：{item.status}
      </Text>

      <View style={secretaryStyles.rowWrap}>
        <PressHighlight onPress={handleAsk} style={secretaryStyles.secondaryBtn}>
          <Sparkles size={12} color={SECRETARY_COLORS.accentBright} />
          <Text style={secretaryStyles.secondaryBtnText}>问大肥鱼进展</Text>
        </PressHighlight>

        {isItemRunning ? (
          <PressHighlight onPress={handleStop} style={secretaryStyles.dangerBtn}>
            <Square size={11} color={SECRETARY_COLORS.danger} />
            <Text style={secretaryStyles.dangerBtnText}>暂停</Text>
          </PressHighlight>
        ) : null}

        <PressHighlight onPress={handleOpen} style={secretaryStyles.secondaryBtn}>
          <ArrowUpRight size={12} color={SECRETARY_COLORS.textPrimary} />
          <Text style={secretaryStyles.secondaryBtnText}>打开对话</Text>
        </PressHighlight>
      </View>
    </View>
  );
}

export function SecretaryRadarTab({
  overview,
  onRefresh,
  onAskSummary,
  onStopConversation,
  onOpenConversation,
}: SecretaryRadarTabProps) {
  return (
    <ScrollView
      style={secretaryStyles.tabBody}
      contentContainerStyle={secretaryStyles.scrollContent}
    >
      <View style={secretaryStyles.rowBetween}>
        <Text style={secretaryStyles.sectionTitle}>全局会话雷达（{overview.length}）</Text>
        <PressHighlight onPress={onRefresh} style={secretaryStyles.secondaryBtn}>
          <RefreshCw size={12} color={SECRETARY_COLORS.accentBright} />
          <Text style={secretaryStyles.secondaryBtnText}>刷新</Text>
        </PressHighlight>
      </View>

      {overview.length === 0 ? (
        <View style={secretaryStyles.sectionCard}>
          <Text style={secretaryStyles.sectionHint}>
            当前没有活跃的项目会话。开启任意工作区对话后，大肥鱼会自动纳入全局监控。
          </Text>
        </View>
      ) : (
        overview.map((item) => (
          <RadarCard
            key={item.agentId}
            item={item}
            onAskSummary={onAskSummary}
            onStopConversation={onStopConversation}
            onOpenConversation={onOpenConversation}
          />
        ))
      )}
    </ScrollView>
  );
}
