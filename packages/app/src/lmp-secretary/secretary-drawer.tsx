import Brain from "lucide-react-native/icons/brain";
import Eye from "lucide-react-native/icons/eye";
import EyeOff from "lucide-react-native/icons/eye-off";
import MessageSquare from "lucide-react-native/icons/message-square";
import Radar from "lucide-react-native/icons/radar";
import X from "lucide-react-native/icons/x";
import { useCallback, useState } from "react";
import { Image, Text, useWindowDimensions, View } from "react-native";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { LocalSpeechModels } from "@/screens/settings/voice/use-local-speech-models";
import type { VoiceIssueGuidance } from "@/voice/voice-guidance";
import { ACTIVE_MASCOT_SKIN } from "./mascot-skin";
import { SecretaryChatTab } from "./secretary-chat-tab";
import { SecretaryRadarTab } from "./secretary-radar-tab";
import { SecretarySettingsTab } from "./secretary-settings-tab";
import { SECRETARY_COLORS, secretaryStyles } from "./secretary-styles";
import type {
  SecretaryChatMessage,
  SecretaryConversationSummary,
  SecretaryMemoryCategory,
  SecretaryPetSize,
  SecretaryStateSnapshot,
  SecretarySttMode,
} from "./types";
import type { SecretaryVoicePhase } from "./use-secretary-voice";

type DrawerTabId = "chat" | "radar" | "settings";

interface SecretaryDrawerProps {
  visible: boolean;
  serverId: string | null;
  state: SecretaryStateSnapshot | null;
  isRunning: boolean;
  sending: boolean;
  liveStreamText: string | null;
  liveToolActivity: string | null;
  optimisticUserMsg: SecretaryChatMessage | null;
  error: string | null;
  voicePhase: SecretaryVoicePhase;
  voicePartialText: string;
  voiceMode: SecretarySttMode;
  voiceNotice: string | null;
  voiceIssue: VoiceIssueGuidance | null;
  isLocalDictationReady: boolean;
  localModels: LocalSpeechModels;
  onClose: () => void;
  onRefresh: () => void;
  onSend: (text: string) => void;
  onStop: () => void;
  onStopConversation: (item: SecretaryConversationSummary) => void;
  onStartVoice: () => void;
  onFinishVoice: () => void;
  onDismissVoiceIssue: () => void;
  onRetryLocalModel: (modelId: string) => void;
  onOpenVoiceSettings: () => void;
  onResetSession: () => Promise<{ ok: boolean; message: string }>;
  onSaveConfig: (patch: {
    provider?: string;
    routeTarget?: string;
    model?: string;
    sttMode?: SecretarySttMode;
    sttBaseUrl?: string;
    sttApiKey?: string;
    sttModel?: string;
    ttsEnabled?: boolean;
    petVisible?: boolean;
    petSize?: SecretaryPetSize;
  }) => Promise<{ ok: boolean; message: string }>;
  onSaveProfile: (patch: {
    userName?: string;
    personaStyle?: string;
    preferredCodingCli?: string;
    preferredReviewCli?: string;
    projectAliases?: Record<string, string>;
    notes?: string;
  }) => Promise<{ ok: boolean }>;
  onUpsertMemory: (input: {
    id?: string;
    category?: SecretaryMemoryCategory;
    projectTag?: string;
    content: string;
    pinned?: boolean;
  }) => Promise<{ ok: boolean }>;
  onDeleteMemory: (id: string) => Promise<{ ok: boolean }>;
  onOpenConversation: (agentId: string, workspaceId: string | null) => void;
  onOpenHubSurface: (surfaceId: "engines" | "routes") => void;
}

function DrawerHeader({
  name,
  engineLabel,
  modelLabel,
  overviewCount,
  isRunning,
  isReady,
  isInstalling,
  petVisible,
  onOpenModelSettings,
  onTogglePet,
  onClose,
}: {
  name: string;
  engineLabel: string;
  modelLabel: string | null;
  overviewCount: number;
  isRunning: boolean;
  isReady: boolean;
  isInstalling: boolean;
  petVisible: boolean;
  onOpenModelSettings: () => void;
  onTogglePet: () => void;
  onClose: () => void;
}) {
  const modelDisplay = modelLabel ? `${engineLabel} · ${modelLabel}` : engineLabel;
  let statusText = "待命";
  if (!isReady) statusText = isInstalling ? "安装中" : "未就绪";
  else if (isRunning) statusText = "处理中";

  return (
    <View style={secretaryStyles.drawerHeader}>
      <View style={secretaryStyles.headerLeft}>
        <View style={secretaryStyles.headerAvatarWrap}>
          <Image
            source={ACTIVE_MASCOT_SKIN.front}
            resizeMode="contain"
            style={secretaryStyles.headerAvatarImg}
          />
        </View>
        <View style={secretaryStyles.headerTitleWrap}>
          <View style={secretaryStyles.headerTitleRow}>
            <Text style={secretaryStyles.headerTitle}>{name} · 全局秘书</Text>
            <View
              style={
                !isReady || isRunning
                  ? secretaryStyles.statusBadgeRunning
                  : secretaryStyles.statusBadge
              }
            >
              <Text style={secretaryStyles.statusBadgeText}>{statusText}</Text>
            </View>
          </View>
          <PressHighlight onPress={onOpenModelSettings}>
            <Text style={secretaryStyles.headerSub} numberOfLines={1}>
              {modelDisplay} · 监控 {overviewCount} 个会话（点此切模型）
            </Text>
          </PressHighlight>
        </View>
      </View>

      <View style={secretaryStyles.headerActions}>
        <PressHighlight
          onPress={onTogglePet}
          style={secretaryStyles.iconBtn}
          accessibilityLabel={petVisible ? "隐藏悬浮桌宠" : "显示悬浮桌宠"}
        >
          {petVisible ? (
            <Eye size={15} color={SECRETARY_COLORS.accentBright} />
          ) : (
            <EyeOff size={15} color={SECRETARY_COLORS.textMuted} />
          )}
        </PressHighlight>

        <PressHighlight
          onPress={onClose}
          style={secretaryStyles.iconBtn}
          accessibilityLabel="关闭大肥鱼面板"
        >
          <X size={15} color={SECRETARY_COLORS.textSecondary} />
        </PressHighlight>
      </View>
    </View>
  );
}

function DrawerTabBar({
  activeTab,
  radarCount,
  memoryCount,
  onSelect,
}: {
  activeTab: DrawerTabId;
  radarCount: number;
  memoryCount: number;
  onSelect: (tab: DrawerTabId) => void;
}) {
  const selectChat = useCallback(() => onSelect("chat"), [onSelect]);
  const selectRadar = useCallback(() => onSelect("radar"), [onSelect]);
  const selectSettings = useCallback(() => onSelect("settings"), [onSelect]);

  return (
    <View style={secretaryStyles.tabBar}>
      <PressHighlight
        onPress={selectChat}
        style={activeTab === "chat" ? secretaryStyles.tabItemActive : secretaryStyles.tabItem}
      >
        <MessageSquare
          size={14}
          color={activeTab === "chat" ? SECRETARY_COLORS.accentBright : SECRETARY_COLORS.textMuted}
        />
        <Text
          style={activeTab === "chat" ? secretaryStyles.tabTextActive : secretaryStyles.tabText}
        >
          对话
        </Text>
      </PressHighlight>

      <PressHighlight
        onPress={selectRadar}
        style={activeTab === "radar" ? secretaryStyles.tabItemActive : secretaryStyles.tabItem}
      >
        <Radar
          size={14}
          color={activeTab === "radar" ? SECRETARY_COLORS.accentBright : SECRETARY_COLORS.textMuted}
        />
        <Text
          style={activeTab === "radar" ? secretaryStyles.tabTextActive : secretaryStyles.tabText}
        >
          雷达 ({radarCount})
        </Text>
      </PressHighlight>

      <PressHighlight
        onPress={selectSettings}
        style={activeTab === "settings" ? secretaryStyles.tabItemActive : secretaryStyles.tabItem}
      >
        <Brain
          size={14}
          color={
            activeTab === "settings" ? SECRETARY_COLORS.accentBright : SECRETARY_COLORS.textMuted
          }
        />
        <Text
          style={activeTab === "settings" ? secretaryStyles.tabTextActive : secretaryStyles.tabText}
        >
          记忆与设置 ({memoryCount})
        </Text>
      </PressHighlight>
    </View>
  );
}

function DrawerTabContent({
  activeTab,
  props,
  onAskRadarSummary,
  onSwitchSttMode,
  onOpenModelSettings,
}: {
  activeTab: DrawerTabId;
  props: SecretaryDrawerProps;
  onAskRadarSummary: (item: SecretaryConversationSummary) => void;
  onSwitchSttMode: (mode: SecretarySttMode) => void;
  onOpenModelSettings: () => void;
}) {
  const { state } = props;
  if (activeTab === "radar") {
    return (
      <SecretaryRadarTab
        overview={state?.overview ?? []}
        onRefresh={props.onRefresh}
        onAskSummary={onAskRadarSummary}
        onStopConversation={props.onStopConversation}
        onOpenConversation={props.onOpenConversation}
      />
    );
  }
  if (activeTab === "settings" && state) {
    return (
      <SecretarySettingsTab
        serverId={props.serverId}
        activeProvider={state.agentProvider || state.config.provider || "codex"}
        config={state.config}
        profile={state.profile}
        memories={state.memories}
        availableProviders={state.availableProviders}
        cloudSttReady={state.cloudSttReady}
        cloudSttLabel={state.cloudSttLabel}
        isLocalDictationReady={props.isLocalDictationReady}
        localModels={props.localModels}
        onSaveConfig={props.onSaveConfig}
        onSaveProfile={props.onSaveProfile}
        onUpsertMemory={props.onUpsertMemory}
        onDeleteMemory={props.onDeleteMemory}
        onResetSession={props.onResetSession}
        onOpenHubSurface={props.onOpenHubSurface}
        onOpenVoiceSettings={props.onOpenVoiceSettings}
      />
    );
  }
  return (
    <SecretaryChatTab
      messages={state?.messages ?? []}
      recentActions={state?.recentActions ?? []}
      readiness={state?.readiness ?? null}
      isRunning={props.isRunning}
      sending={props.sending}
      liveStreamText={props.liveStreamText}
      liveToolActivity={props.liveToolActivity}
      optimisticUserMsg={props.optimisticUserMsg}
      voicePhase={props.voicePhase}
      voicePartialText={props.voicePartialText}
      voiceMode={props.voiceMode}
      voiceNotice={props.voiceNotice}
      voiceIssue={props.voiceIssue}
      onSend={props.onSend}
      onStop={props.onStop}
      onRefresh={props.onRefresh}
      onStartVoice={props.onStartVoice}
      onFinishVoice={props.onFinishVoice}
      onDismissVoiceIssue={props.onDismissVoiceIssue}
      onRetryLocalModel={props.onRetryLocalModel}
      onSwitchSttMode={onSwitchSttMode}
      onOpenVoiceSettings={props.onOpenVoiceSettings}
      onOpenHubSurface={props.onOpenHubSurface}
      onOpenModelSettings={onOpenModelSettings}
      onOpenConversation={props.onOpenConversation}
    />
  );
}

function resolveDrawerMeta(state: SecretaryStateSnapshot | null) {
  return {
    petVisible: state?.config.petVisible ?? true,
    engineLabel: state?.agentProvider || state?.config.provider || "codex",
    modelLabel: state?.agentModel ?? null,
    displayName: state?.config.name || ACTIVE_MASCOT_SKIN.displayName,
    overviewCount: state?.overview.length ?? 0,
    memoryCount: state?.memories.length ?? 0,
  };
}

export function SecretaryDrawer(props: SecretaryDrawerProps) {
  const { visible, state, isRunning, error, onClose, onSend, onSaveConfig } = props;
  const [activeTab, setActiveTab] = useState<DrawerTabId>("chat");
  const { width } = useWindowDimensions();

  const meta = resolveDrawerMeta(state);

  const handleOpenModelSettings = useCallback(() => {
    setActiveTab("settings");
  }, []);

  const handleTogglePet = useCallback(() => {
    void onSaveConfig({ petVisible: !meta.petVisible });
  }, [meta.petVisible, onSaveConfig]);

  const handleAskRadarSummary = useCallback(
    (item: SecretaryConversationSummary) => {
      setActiveTab("chat");
      onSend(
        `帮我看看「${item.workspaceName} / ${item.title}」（agentId: ${item.agentId}）现在干咋样了，给出简洁总结和下一步建议。`,
      );
    },
    [onSend],
  );

  const handleSwitchSttMode = useCallback(
    (mode: SecretarySttMode) => {
      void (async () => {
        await onSaveConfig({ sttMode: mode });
        props.onDismissVoiceIssue();
        if (mode === "cloud_api" && !state?.cloudSttReady) {
          setActiveTab("settings");
        }
      })();
    },
    [onSaveConfig, props, state?.cloudSttReady],
  );

  if (!visible) return null;

  const isCompact = width < 680;

  return (
    <View style={isCompact ? secretaryStyles.drawerOverlayMobile : secretaryStyles.drawerOverlay}>
      <PressHighlight onPress={onClose} style={secretaryStyles.drawerBackdrop} />

      <View
        style={isCompact ? secretaryStyles.drawerCardMobile : secretaryStyles.drawerCardDesktop}
      >
        <DrawerHeader
          name={meta.displayName}
          engineLabel={meta.engineLabel}
          modelLabel={meta.modelLabel}
          overviewCount={meta.overviewCount}
          isRunning={isRunning}
          isReady={state ? state.readiness.ready : true}
          isInstalling={state?.readiness.reasonCode === "engine_installing"}
          petVisible={meta.petVisible}
          onOpenModelSettings={handleOpenModelSettings}
          onTogglePet={handleTogglePet}
          onClose={onClose}
        />

        <DrawerTabBar
          activeTab={activeTab}
          radarCount={meta.overviewCount}
          memoryCount={meta.memoryCount}
          onSelect={setActiveTab}
        />

        {error ? (
          <View style={secretaryStyles.voiceBannerError}>
            <Text style={secretaryStyles.voiceBannerText}>{error}</Text>
          </View>
        ) : null}

        <DrawerTabContent
          activeTab={activeTab}
          props={props}
          onAskRadarSummary={handleAskRadarSummary}
          onSwitchSttMode={handleSwitchSttMode}
          onOpenModelSettings={handleOpenModelSettings}
        />
      </View>
    </View>
  );
}
