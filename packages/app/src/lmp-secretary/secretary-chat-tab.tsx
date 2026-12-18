import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import Cloud from "lucide-react-native/icons/cloud";
import Cpu from "lucide-react-native/icons/cpu";
import Mic from "lucide-react-native/icons/mic";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Send from "lucide-react-native/icons/send";
import Settings from "lucide-react-native/icons/settings";
import Sparkles from "lucide-react-native/icons/sparkles";
import Square from "lucide-react-native/icons/square";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { FormTextInput } from "@/components/ui/form-field";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { VoiceIssueGuidance } from "@/voice/voice-guidance";
import { SECRETARY_COLORS, secretaryStyles } from "./secretary-styles";
import type {
  SecretaryActionCard,
  SecretaryChatMessage,
  SecretaryReadiness,
  SecretarySttMode,
} from "./types";
import type { SecretaryVoicePhase } from "./use-secretary-voice";

const QUICK_PROMPTS = [
  "帮我总结一下当前所有项目的进展",
  "看看有没有报错或卡在等待审批的对话",
  "帮我梳理下一步最该推进哪件事",
] as const;

interface SecretaryChatTabProps {
  messages: SecretaryChatMessage[];
  recentActions: SecretaryActionCard[];
  readiness: SecretaryReadiness | null;
  isRunning: boolean;
  sending: boolean;
  liveStreamText: string | null;
  liveToolActivity: string | null;
  optimisticUserMsg: SecretaryChatMessage | null;
  voicePhase: SecretaryVoicePhase;
  voicePartialText: string;
  voiceMode: SecretarySttMode;
  voiceNotice: string | null;
  voiceIssue: VoiceIssueGuidance | null;
  onSend: (text: string) => void;
  onStop: () => void;
  onRefresh: () => void;
  onStartVoice: () => void;
  onFinishVoice: () => void;
  onDismissVoiceIssue: () => void;
  onRetryLocalModel: (modelId: string) => void;
  onSwitchSttMode: (mode: SecretarySttMode) => void;
  onOpenVoiceSettings: () => void;
  onOpenHubSurface: (surfaceId: "engines" | "routes") => void;
  onOpenModelSettings: () => void;
  onOpenConversation: (agentId: string, workspaceId: string | null) => void;
}

function getMicLabel(voicePhase: SecretaryVoicePhase, isRunning: boolean): string {
  if (voicePhase === "recording") return "松开发送";
  if (voicePhase === "transcribing") return "转写中...";
  return isRunning ? "按住插话" : "按住说话";
}

function getVoiceBannerText(
  voiceNotice: string | null,
  voicePhase: SecretaryVoicePhase,
  voicePartialText: string,
  voiceMode: SecretarySttMode,
): string {
  if (voiceNotice) return voiceNotice;
  if (voicePhase === "recording") {
    if (voicePartialText) return voicePartialText;
    const engineLabel = voiceMode === "local_daemon" ? "本机离线识别" : "云端语音识别";
    return `正在聆听（${engineLabel}），松开发送...`;
  }
  return "正在将语音转写为指令...";
}

function resolveIssueCardStyle(severity: VoiceIssueGuidance["severity"]) {
  if (severity === "info") return issueStyles.cardInfo;
  if (severity === "warning") return issueStyles.cardWarn;
  return issueStyles.cardError;
}

function resolveIssueIconColor(severity: VoiceIssueGuidance["severity"]): string {
  if (severity === "info") return SECRETARY_COLORS.accentBright;
  if (severity === "warning") return SECRETARY_COLORS.warn;
  return SECRETARY_COLORS.danger;
}

function VoiceIssueCard({
  issue,
  onDismiss,
  onRetryLocalModel,
  onSwitchSttMode,
  onOpenVoiceSettings,
}: {
  issue: VoiceIssueGuidance;
  onDismiss: () => void;
  onRetryLocalModel: (modelId: string) => void;
  onSwitchSttMode: (mode: SecretarySttMode) => void;
  onOpenVoiceSettings: () => void;
}) {
  const handleRetry = useCallback(() => {
    if (issue.retryModelId) onRetryLocalModel(issue.retryModelId);
  }, [issue.retryModelId, onRetryLocalModel]);

  const handleSwitchCloud = useCallback(() => {
    onSwitchSttMode("cloud_api");
  }, [onSwitchSttMode]);

  const handleSwitchLocal = useCallback(() => {
    onSwitchSttMode("local_daemon");
  }, [onSwitchSttMode]);

  const progressFillStyle = useMemo(
    () =>
      issue.progressPercent !== null
        ? [
            issueStyles.progressFill,
            { width: `${Math.max(4, Math.min(100, issue.progressPercent))}%` as const },
          ]
        : null,
    [issue.progressPercent],
  );

  return (
    <View style={[issueStyles.card, resolveIssueCardStyle(issue.severity)]}>
      <View style={secretaryStyles.rowBetween}>
        <View style={issueStyles.titleRow}>
          <TriangleAlert size={13} color={resolveIssueIconColor(issue.severity)} />
          <Text style={issueStyles.title}>{issue.title}</Text>
        </View>
        <PressHighlight onPress={onDismiss} style={issueStyles.closeBtn}>
          <X size={12} color={SECRETARY_COLORS.textMuted} />
        </PressHighlight>
      </View>

      <Text style={issueStyles.detail}>{issue.detail}</Text>

      {progressFillStyle ? (
        <View style={issueStyles.progressTrack}>
          <View style={progressFillStyle} />
        </View>
      ) : null}

      <Text style={issueStyles.suggestion}>{issue.suggestion}</Text>

      <View style={secretaryStyles.rowWrap}>
        {issue.retryModelId ? (
          <PressHighlight onPress={handleRetry} style={secretaryStyles.primaryBtn}>
            <RefreshCw size={11} color="#15110F" />
            <Text style={secretaryStyles.primaryBtnText}>
              {issue.kind === "models_missing" ? "立即下载" : "重试下载"}
            </Text>
          </PressHighlight>
        ) : null}

        {issue.canOpenVoiceSettings ? (
          <PressHighlight onPress={onOpenVoiceSettings} style={secretaryStyles.secondaryBtn}>
            <Settings size={11} color={SECRETARY_COLORS.accentBright} />
            <Text style={secretaryStyles.secondaryBtnText}>语音引擎管理</Text>
          </PressHighlight>
        ) : null}

        {issue.canSwitchToCloud ? (
          <PressHighlight onPress={handleSwitchCloud} style={secretaryStyles.secondaryBtn}>
            <Cloud size={11} color={SECRETARY_COLORS.textSecondary} />
            <Text style={secretaryStyles.secondaryBtnText}>改用云端 API</Text>
          </PressHighlight>
        ) : null}

        {issue.canSwitchToLocal ? (
          <PressHighlight onPress={handleSwitchLocal} style={secretaryStyles.secondaryBtn}>
            <Cpu size={11} color={SECRETARY_COLORS.accentBright} />
            <Text style={secretaryStyles.secondaryBtnText}>改用本机离线</Text>
          </PressHighlight>
        ) : null}
      </View>
    </View>
  );
}

function formatReadinessBadge(readiness: SecretaryReadiness): string {
  if (readiness.reasonCode !== "engine_installing") return "未就绪";
  return readiness.installPercent !== null ? `${readiness.installPercent}%` : "安装中";
}

function formatComposerPlaceholder(isReady: boolean, isRunning: boolean): string {
  if (!isReady) return "请先完成上方就绪体检（登录 DeepSeek / CLI 或配置 API Key）...";
  if (isRunning) return "输入指令直接插话打断，或点右侧停止...";
  return "对大肥鱼说点什么...";
}

function ReadinessGateCard({
  readiness,
  onOpenHubSurface,
  onOpenModelSettings,
  onRefresh,
}: {
  readiness: SecretaryReadiness;
  onOpenHubSurface: (surfaceId: "engines" | "routes") => void;
  onOpenModelSettings: () => void;
  onRefresh: () => void;
}) {
  const handleOpenEngines = useCallback(() => {
    onOpenHubSurface("engines");
  }, [onOpenHubSurface]);

  const handleOpenRoutes = useCallback(() => {
    onOpenHubSurface("routes");
  }, [onOpenHubSurface]);

  const isInstalling = readiness.reasonCode === "engine_installing";
  const progressFillStyle = useMemo(
    () =>
      isInstalling
        ? [
            issueStyles.progressFill,
            {
              width: `${Math.max(8, Math.min(100, readiness.installPercent ?? 20))}%` as const,
            },
          ]
        : null,
    [isInstalling, readiness.installPercent],
  );

  return (
    <View style={[issueStyles.card, isInstalling ? issueStyles.cardInfo : issueStyles.cardWarn]}>
      <View style={secretaryStyles.rowBetween}>
        <View style={issueStyles.titleRow}>
          <TriangleAlert
            size={14}
            color={isInstalling ? SECRETARY_COLORS.accentBright : SECRETARY_COLORS.warn}
          />
          <Text style={issueStyles.title}>{readiness.title}</Text>
        </View>
        <View style={secretaryStyles.permPill}>
          <Text style={secretaryStyles.permPillText}>{formatReadinessBadge(readiness)}</Text>
        </View>
      </View>

      <Text style={issueStyles.detail}>{readiness.detail}</Text>

      {progressFillStyle ? (
        <View style={issueStyles.progressTrack}>
          <View style={progressFillStyle} />
        </View>
      ) : null}

      <Text style={issueStyles.suggestion}>{readiness.suggestion}</Text>

      <View style={secretaryStyles.rowWrap}>
        {readiness.canOpenEngines ? (
          <PressHighlight onPress={handleOpenEngines} style={secretaryStyles.primaryBtn}>
            <Cpu size={12} color="#15110F" />
            <Text style={secretaryStyles.primaryBtnText}>
              {readiness.reasonCode === "no_engine_installed"
                ? "去 CLI 引擎安装"
                : "去 CLI 引擎登录 / 查看"}
            </Text>
          </PressHighlight>
        ) : null}

        {readiness.canOpenRoutes ? (
          <PressHighlight onPress={handleOpenRoutes} style={secretaryStyles.secondaryBtn}>
            <Cloud size={12} color={SECRETARY_COLORS.accentBright} />
            <Text style={secretaryStyles.secondaryBtnText}>去 API 路由配 Key</Text>
          </PressHighlight>
        ) : null}

        <PressHighlight onPress={onOpenModelSettings} style={secretaryStyles.secondaryBtn}>
          <Settings size={12} color={SECRETARY_COLORS.textSecondary} />
          <Text style={secretaryStyles.secondaryBtnText}>切换大肥鱼引擎</Text>
        </PressHighlight>

        <PressHighlight onPress={onRefresh} style={secretaryStyles.secondaryBtn}>
          <RefreshCw size={11} color={SECRETARY_COLORS.textSecondary} />
          <Text style={secretaryStyles.secondaryBtnText}>重新体检</Text>
        </PressHighlight>
      </View>
    </View>
  );
}

function QuickPromptChip({
  prompt,
  disabled,
  onSelect,
}: {
  prompt: string;
  disabled: boolean;
  onSelect: (text: string) => void;
}) {
  const handlePress = useCallback(() => {
    onSelect(prompt);
  }, [onSelect, prompt]);

  return (
    <PressHighlight onPress={handlePress} disabled={disabled} style={secretaryStyles.chip}>
      <Text style={secretaryStyles.chipText}>{prompt}</Text>
    </PressHighlight>
  );
}

function ActionCardItem({
  action,
  onOpenConversation,
}: {
  action: SecretaryActionCard;
  onOpenConversation: (agentId: string, workspaceId: string | null) => void;
}) {
  const canJump = Boolean(action.agentId);
  const handlePress = useCallback(() => {
    if (action.agentId) {
      onOpenConversation(action.agentId, action.workspaceId);
    }
  }, [action.agentId, action.workspaceId, onOpenConversation]);

  return (
    <PressHighlight disabled={!canJump} onPress={handlePress} style={secretaryStyles.actionCard}>
      <View style={secretaryStyles.rowBetween}>
        <Text style={secretaryStyles.actionCardTitle} numberOfLines={1}>
          {action.title}
        </Text>
        {canJump ? <ArrowUpRight size={14} color={SECRETARY_COLORS.accentBright} /> : null}
      </View>
      {action.detail ? (
        <Text style={secretaryStyles.actionCardDetail} numberOfLines={2}>
          {action.detail}
        </Text>
      ) : null}
    </PressHighlight>
  );
}

function ChatMessageList({
  displayedMessages,
  liveStreamText,
  showLiveStreamBubble,
  isRunning,
  sending,
  activeStatusLabel,
  recentFourActions,
  onOpenConversation,
}: {
  displayedMessages: SecretaryChatMessage[];
  liveStreamText: string | null;
  showLiveStreamBubble: boolean;
  isRunning: boolean;
  sending: boolean;
  activeStatusLabel: string;
  recentFourActions: SecretaryActionCard[];
  onOpenConversation: (agentId: string, workspaceId: string | null) => void;
}) {
  return (
    <>
      {displayedMessages.length === 0 ? (
        <View style={secretaryStyles.emptyState}>
          <Sparkles size={22} color={SECRETARY_COLORS.accent} />
          <Text style={secretaryStyles.emptyTitle}>嗨！我是你的全局 AI 秘书「大肥鱼」</Text>
          <Text style={secretaryStyles.emptyBody}>
            按住我说话，或直接打字告诉我。我可以帮你总览所有项目进度、深入查看任意会话、随时暂停正在跑的任务，还能把思路直接交接给
            Codex / Claude / OpenCode 继续执行。
          </Text>
        </View>
      ) : (
        displayedMessages.map((msg) => (
          <View
            key={msg.id}
            style={
              msg.role === "user" ? secretaryStyles.bubbleUser : secretaryStyles.bubbleAssistant
            }
          >
            <Text
              selectable
              style={
                msg.role === "user"
                  ? secretaryStyles.bubbleUserText
                  : secretaryStyles.bubbleAssistantText
              }
            >
              {msg.text}
            </Text>
          </View>
        ))
      )}

      {showLiveStreamBubble && liveStreamText ? (
        <View style={secretaryStyles.bubbleAssistant}>
          <Text selectable style={secretaryStyles.bubbleAssistantText}>
            {liveStreamText}
          </Text>
        </View>
      ) : null}

      {isRunning || sending ? (
        <View style={secretaryStyles.thinkingBanner}>
          <Sparkles size={14} color={SECRETARY_COLORS.accentBright} />
          <Text style={secretaryStyles.thinkingText}>{activeStatusLabel}</Text>
        </View>
      ) : null}

      {recentFourActions.length > 0 ? (
        <View style={secretaryStyles.sectionCard}>
          <Text style={secretaryStyles.sectionTitle}>最近调度与行动</Text>
          {recentFourActions.map((act) => (
            <ActionCardItem key={act.id} action={act} onOpenConversation={onOpenConversation} />
          ))}
        </View>
      ) : null}
    </>
  );
}

function mergeDisplayedMessages(
  messages: readonly SecretaryChatMessage[],
  optimisticUserMsg: SecretaryChatMessage | null,
): SecretaryChatMessage[] {
  const out = [...messages];
  if (!optimisticUserMsg) return out;
  const alreadyPresent = out
    .slice(-3)
    .some((m) => m.role === "user" && m.text.trim() === optimisticUserMsg.text.trim());
  if (!alreadyPresent) {
    out.push(optimisticUserMsg);
  }
  return out;
}

function ChatComposerBar({
  isReady,
  isRunning,
  sending,
  voicePhase,
  voiceNotice,
  voiceIssue,
  voiceBannerText,
  draftResetKey,
  onChangeDraft,
  onStartVoice,
  onFinishVoice,
  onStop,
  onSubmit,
  onDismissVoiceIssue,
  onRetryLocalModel,
  onSwitchSttMode,
  onOpenVoiceSettings,
}: {
  isReady: boolean;
  isRunning: boolean;
  sending: boolean;
  voicePhase: SecretaryVoicePhase;
  voiceNotice: string | null;
  voiceIssue: VoiceIssueGuidance | null;
  voiceBannerText: string;
  draftResetKey: number;
  onChangeDraft: (text: string) => void;
  onStartVoice: () => void;
  onFinishVoice: () => void;
  onStop: () => void;
  onSubmit: () => void;
  onDismissVoiceIssue: () => void;
  onRetryLocalModel: (modelId: string) => void;
  onSwitchSttMode: (mode: SecretarySttMode) => void;
  onOpenVoiceSettings: () => void;
}) {
  const showVoiceStatus = !voiceIssue && (voicePhase !== "idle" || Boolean(voiceNotice));
  const micLabel = getMicLabel(voicePhase, isRunning);
  const inputPlaceholder = formatComposerPlaceholder(isReady, isRunning);
  const isRecording = voicePhase === "recording";

  return (
    <View style={secretaryStyles.composerWrap}>
      {voiceIssue ? (
        <VoiceIssueCard
          issue={voiceIssue}
          onDismiss={onDismissVoiceIssue}
          onRetryLocalModel={onRetryLocalModel}
          onSwitchSttMode={onSwitchSttMode}
          onOpenVoiceSettings={onOpenVoiceSettings}
        />
      ) : null}

      {showVoiceStatus ? (
        <View style={voiceNotice ? secretaryStyles.voiceBannerError : secretaryStyles.voiceBanner}>
          <Text style={secretaryStyles.voiceBannerText}>{voiceBannerText}</Text>
        </View>
      ) : null}

      <View style={secretaryStyles.composerRow}>
        <PressHighlight
          onPressIn={onStartVoice}
          onPressOut={onFinishVoice}
          disabled={!isReady}
          style={isRecording ? secretaryStyles.micBtnRecording : secretaryStyles.micBtn}
        >
          <Mic size={15} color={isRecording ? "#15110F" : SECRETARY_COLORS.accentBright} />
          <Text
            style={isRecording ? secretaryStyles.primaryBtnText : secretaryStyles.secondaryBtnText}
          >
            {isReady ? micLabel : "未就绪"}
          </Text>
        </PressHighlight>

        <FormTextInput
          initialValue=""
          resetKey={draftResetKey}
          onChangeText={onChangeDraft}
          placeholder={inputPlaceholder}
          placeholderTextColor={SECRETARY_COLORS.textMuted}
          multiline
          onSubmitEditing={onSubmit}
          style={secretaryStyles.composerInput}
        />

        {isRunning ? (
          <PressHighlight
            onPress={onStop}
            style={secretaryStyles.stopBtn}
            accessibilityLabel="打断大肥鱼当前执行"
          >
            <Square size={14} color={SECRETARY_COLORS.textPrimary} />
          </PressHighlight>
        ) : null}

        <PressHighlight
          onPress={onSubmit}
          disabled={sending || !isReady}
          style={secretaryStyles.sendBtn}
          accessibilityLabel={isRunning ? "插话并发送新指令" : "发送消息"}
        >
          <Send size={15} color="#15110F" />
        </PressHighlight>
      </View>
    </View>
  );
}

export function SecretaryChatTab(props: SecretaryChatTabProps) {
  const {
    messages,
    recentActions,
    readiness,
    isRunning,
    sending,
    liveStreamText,
    liveToolActivity,
    optimisticUserMsg,
    voicePhase,
    voicePartialText,
    voiceMode,
    voiceNotice,
    voiceIssue,
    onSend,
    onStop,
    onRefresh,
    onStartVoice,
    onFinishVoice,
    onDismissVoiceIssue,
    onRetryLocalModel,
    onSwitchSttMode,
    onOpenVoiceSettings,
    onOpenHubSurface,
    onOpenModelSettings,
    onOpenConversation,
  } = props;

  const isReady = readiness ? readiness.ready : true;

  const [draft, setDraft] = useState("");
  const [draftResetKey, setDraftResetKey] = useState(0);
  const scrollRef = useRef<ScrollView | null>(null);
  const recentFourActions = recentActions.slice(-4).toReversed();

  const displayedMessages = useMemo(
    () => mergeDisplayedMessages(messages, optimisticUserMsg),
    [messages, optimisticUserMsg],
  );

  const showLiveStreamBubble = Boolean(
    liveStreamText && displayedMessages.at(-1)?.text.trim() !== liveStreamText.trim(),
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      scrollRef.current?.scrollToEnd({ animated: true });
    }, 60);
    return () => clearTimeout(timer);
  }, [displayedMessages.length, isRunning, liveStreamText, liveToolActivity]);

  const handleSubmit = useCallback(() => {
    const clean = draft.trim();
    if (!clean || sending || !isReady) return;
    setDraft("");
    setDraftResetKey((k) => k + 1);
    onSend(clean);
  }, [draft, isReady, onSend, sending]);

  const voiceBannerText = getVoiceBannerText(voiceNotice, voicePhase, voicePartialText, voiceMode);
  const activeStatusLabel =
    liveToolActivity || (sending ? "正在向大肥鱼传达指令..." : "大肥鱼正在处理并执行中...");

  return (
    <View style={secretaryStyles.tabBody}>
      {isReady ? (
        <View style={secretaryStyles.quickChipRow}>
          {QUICK_PROMPTS.map((prompt) => (
            <QuickPromptChip key={prompt} prompt={prompt} disabled={sending} onSelect={onSend} />
          ))}
        </View>
      ) : null}

      <ScrollView
        ref={scrollRef}
        style={secretaryStyles.chatList}
        contentContainerStyle={secretaryStyles.chatScrollContent}
      >
        {readiness && !readiness.ready ? (
          <ReadinessGateCard
            readiness={readiness}
            onOpenHubSurface={onOpenHubSurface}
            onOpenModelSettings={onOpenModelSettings}
            onRefresh={onRefresh}
          />
        ) : null}

        <ChatMessageList
          displayedMessages={displayedMessages}
          liveStreamText={liveStreamText}
          showLiveStreamBubble={showLiveStreamBubble}
          isRunning={isRunning}
          sending={sending}
          activeStatusLabel={activeStatusLabel}
          recentFourActions={recentFourActions}
          onOpenConversation={onOpenConversation}
        />
      </ScrollView>

      <ChatComposerBar
        isReady={isReady}
        isRunning={isRunning}
        sending={sending}
        voicePhase={voicePhase}
        voiceNotice={voiceNotice}
        voiceIssue={voiceIssue}
        voiceBannerText={voiceBannerText}
        draftResetKey={draftResetKey}
        onChangeDraft={setDraft}
        onStartVoice={onStartVoice}
        onFinishVoice={onFinishVoice}
        onStop={onStop}
        onSubmit={handleSubmit}
        onDismissVoiceIssue={onDismissVoiceIssue}
        onRetryLocalModel={onRetryLocalModel}
        onSwitchSttMode={onSwitchSttMode}
        onOpenVoiceSettings={onOpenVoiceSettings}
      />
    </View>
  );
}

const issueStyles = StyleSheet.create({
  card: {
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    gap: 6,
  },
  cardInfo: {
    backgroundColor: SECRETARY_COLORS.accentSoft,
    borderColor: SECRETARY_COLORS.borderAccent,
  },
  cardWarn: {
    backgroundColor: SECRETARY_COLORS.warnSoft,
    borderColor: "rgba(229, 164, 77, 0.45)",
  },
  cardError: {
    backgroundColor: SECRETARY_COLORS.dangerSoft,
    borderColor: "rgba(224, 93, 93, 0.45)",
  },
  titleRow: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  title: {
    flex: 1,
    color: SECRETARY_COLORS.textPrimary,
    fontSize: 12,
    fontWeight: "700",
  },
  closeBtn: {
    padding: 3,
    borderRadius: 6,
  },
  detail: {
    color: SECRETARY_COLORS.textSecondary,
    fontSize: 11,
    lineHeight: 16,
  },
  suggestion: {
    color: SECRETARY_COLORS.textPrimary,
    fontSize: 11,
    lineHeight: 16,
  },
  progressTrack: {
    height: 5,
    width: "100%",
    borderRadius: 999,
    backgroundColor: SECRETARY_COLORS.bgInput,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: 999,
    backgroundColor: SECRETARY_COLORS.accent,
  },
});
