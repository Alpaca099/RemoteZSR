import AsyncStorage from "@react-native-async-storage/async-storage";
import { type Href, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Easing,
  Image,
  PanResponder,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { PressHighlight } from "@/components/ui/press-highlight";
import { buildPluginSurfaceRoute } from "@/plugins/routes";
import { useLocalSpeechModels } from "@/screens/settings/voice/use-local-speech-models";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import { buildHostAgentDetailRoute, buildSettingsHostSectionRoute } from "@/utils/host-routes";
import { diagnoseVoiceIssue, type VoiceIssueGuidance } from "@/voice/voice-guidance";
import { ACTIVE_MASCOT_SKIN } from "./mascot-skin";
import { SecretaryDrawer } from "./secretary-drawer";
import { secretaryStyles } from "./secretary-styles";
import {
  CN_HUB_PLUGIN_ID,
  type SecretaryConversationSummary,
  type SecretaryPetSize,
} from "./types";
import { cancelBrowserSpeech, useSecretary } from "./use-secretary";
import { useSecretaryVoice } from "./use-secretary-voice";

const PET_POSITION_KEY = "lmp.secretary.petPosition.v1";
const LONG_PRESS_MS = 220;
const DRAG_THRESHOLD_PX = 10;
const CANCEL_SLIDE_UP_PX = -55;

export function resolvePetDimensions(size: SecretaryPetSize): { width: number; height: number } {
  if (size === "sm") return { width: 58, height: 78 };
  if (size === "lg") return { width: 90, height: 120 };
  return { width: 72, height: 96 };
}

export function clampPetPosition(
  pos: { x: number; y: number },
  viewport: { width: number; height: number },
  pet: { width: number; height: number },
): { x: number; y: number } {
  const maxX = Math.max(12, viewport.width - pet.width - 12);
  const maxY = Math.max(48, viewport.height - pet.height - 20);
  return {
    x: Math.min(Math.max(12, pos.x), maxX),
    y: Math.min(Math.max(48, pos.y), maxY),
  };
}

function buildHeadBubbleText(input: {
  voicePhase: "idle" | "recording" | "transcribing";
  cancelSlide: boolean;
  voicePartialText: string;
  voiceNotice: string | null;
  voiceIssue: VoiceIssueGuidance | null;
  isRunning: boolean;
  liveStreamText: string | null;
  liveToolActivity: string | null;
  replyPreview: string | null;
}): string | null {
  if (input.voicePhase === "recording") {
    if (input.cancelSlide) return "松开取消录音";
    return input.voicePartialText || "正在听你说，上滑取消，松开发送...";
  }
  if (input.voicePhase === "transcribing") return "正在识别语音指令...";
  if (input.voiceIssue) return input.voiceIssue.bubbleText;
  if (input.voiceNotice) return input.voiceNotice;
  if (input.isRunning) {
    if (input.liveStreamText) {
      const compact = input.liveStreamText.replace(/\s+/g, " ").trim().slice(0, 68);
      return compact.length >= 68 ? `${compact}...` : compact;
    }
    if (input.liveToolActivity) return input.liveToolActivity;
    return "大肥鱼正在查看全局并思考中...";
  }
  return input.replyPreview;
}

function usePetPosition(petDims: { width: number; height: number }) {
  const { width: winWidth, height: winHeight } = useWindowDimensions();
  const defaultPos = useMemo(
    () =>
      clampPetPosition(
        { x: winWidth - petDims.width - 24, y: winHeight - petDims.height - 86 },
        { width: winWidth, height: winHeight },
        petDims,
      ),
    [petDims, winHeight, winWidth],
  );

  const [petPos, setPetPos] = useState<{ x: number; y: number }>(defaultPos);
  const hasLoadedPosRef = useRef(false);
  const basePosRef = useRef<{ x: number; y: number }>(defaultPos);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const raw = await AsyncStorage.getItem(PET_POSITION_KEY);
        if (!active) return;
        hasLoadedPosRef.current = true;
        if (!raw) {
          basePosRef.current = defaultPos;
          setPetPos(defaultPos);
          return;
        }
        const parsed = JSON.parse(raw) as { x?: number; y?: number };
        if (typeof parsed.x === "number" && typeof parsed.y === "number") {
          const clamped = clampPetPosition(
            { x: parsed.x, y: parsed.y },
            { width: winWidth, height: winHeight },
            petDims,
          );
          basePosRef.current = clamped;
          setPetPos(clamped);
        }
      } catch {
        hasLoadedPosRef.current = true;
      }
    })();
    return () => {
      active = false;
    };
  }, [defaultPos, petDims, winHeight, winWidth]);

  useEffect(() => {
    const clamped = clampPetPosition(
      hasLoadedPosRef.current ? basePosRef.current : defaultPos,
      { width: winWidth, height: winHeight },
      petDims,
    );
    basePosRef.current = clamped;
    setPetPos(clamped);
  }, [defaultPos, petDims, winHeight, winWidth]);

  return { petPos, setPetPos, basePosRef, winWidth, winHeight };
}

function usePetAnimations() {
  const floatAnim = useRef(new Animated.Value(0)).current;
  const pressScaleAnim = useRef(new Animated.Value(1)).current;
  const jumpAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(floatAnim, {
          toValue: -4,
          duration: 1300,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(floatAnim, {
          toValue: 0,
          duration: 1300,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [floatAnim]);

  const triggerHappyJump = useCallback(() => {
    Animated.sequence([
      Animated.timing(jumpAnim, {
        toValue: -11,
        duration: 110,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
      Animated.spring(jumpAnim, {
        toValue: 0,
        friction: 5,
        tension: 120,
        useNativeDriver: true,
      }),
    ]).start();
  }, [jumpAnim]);

  const bodyAnimatedStyle = useMemo(
    () => ({
      transform: [{ translateY: Animated.add(floatAnim, jumpAnim) }, { scale: pressScaleAnim }],
    }),
    [floatAnim, jumpAnim, pressScaleAnim],
  );

  return { pressScaleAnim, triggerHappyJump, bodyAnimatedStyle };
}

function usePetGestures(options: {
  petDims: { width: number; height: number };
  winWidth: number;
  winHeight: number;
  basePosRef: React.MutableRefObject<{ x: number; y: number }>;
  setPetPos: (pos: { x: number; y: number }) => void;
  pressScaleAnim: Animated.Value;
  triggerHappyJump: () => void;
  onStartVoice: () => Promise<boolean>;
  onFinishVoice: () => Promise<void>;
  onCancelVoice: () => Promise<void>;
  onToggleDrawer: () => void;
  onVoiceNotice: (msg: string | null) => void;
  onClearPreview: () => void;
}) {
  const {
    petDims,
    winWidth,
    winHeight,
    basePosRef,
    setPetPos,
    pressScaleAnim,
    triggerHappyJump,
    onStartVoice,
    onFinishVoice,
    onCancelVoice,
    onToggleDrawer,
    onVoiceNotice,
    onClearPreview,
  } = options;

  const [isDragging, setIsDragging] = useState(false);
  const [dragDir, setDragDir] = useState<"left" | "right">("right");
  const [cancelSlide, setCancelSlide] = useState(false);

  const callbacksRef = useRef({
    onStartVoice,
    onFinishVoice,
    onCancelVoice,
    onToggleDrawer,
    onVoiceNotice,
    onClearPreview,
  });
  useEffect(() => {
    callbacksRef.current = {
      onStartVoice,
      onFinishVoice,
      onCancelVoice,
      onToggleDrawer,
      onVoiceNotice,
      onClearPreview,
    };
  }, [onCancelVoice, onClearPreview, onFinishVoice, onStartVoice, onToggleDrawer, onVoiceNotice]);

  const viewportRef = useRef({ width: winWidth, height: winHeight, pet: petDims });
  useEffect(() => {
    viewportRef.current = { width: winWidth, height: winHeight, pet: petDims };
  }, [petDims, winHeight, winWidth]);

  const gestureStateRef = useRef<{
    timer: ReturnType<typeof setTimeout> | null;
    holdingVoice: boolean;
    dragging: boolean;
    cancelSlide: boolean;
    latestPos: { x: number; y: number };
  }>({
    timer: null,
    holdingVoice: false,
    dragging: false,
    cancelSlide: false,
    latestPos: { x: 0, y: 0 },
  });

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          const g = gestureStateRef.current;
          g.holdingVoice = false;
          g.dragging = false;
          g.cancelSlide = false;
          g.latestPos = basePosRef.current;
          Animated.spring(pressScaleAnim, { toValue: 0.93, useNativeDriver: true }).start();

          if (g.timer) clearTimeout(g.timer);
          g.timer = setTimeout(() => {
            if (g.dragging) return;
            g.holdingVoice = true;
            callbacksRef.current.onVoiceNotice(null);
            callbacksRef.current.onClearPreview();
            void callbacksRef.current.onStartVoice();
          }, LONG_PRESS_MS);
        },
        onPanResponderMove: (_evt, gesture) => {
          const g = gestureStateRef.current;
          if (g.holdingVoice) {
            const shouldCancel = gesture.dy < CANCEL_SLIDE_UP_PX;
            if (shouldCancel !== g.cancelSlide) {
              g.cancelSlide = shouldCancel;
              setCancelSlide(shouldCancel);
            }
            return;
          }

          const dist = Math.hypot(gesture.dx, gesture.dy);
          if (!g.dragging && dist > DRAG_THRESHOLD_PX) {
            if (g.timer) {
              clearTimeout(g.timer);
              g.timer = null;
            }
            g.dragging = true;
            setIsDragging(true);
          }

          if (g.dragging) {
            if (gesture.dx < -3) setDragDir("left");
            else if (gesture.dx > 3) setDragDir("right");
            const vp = viewportRef.current;
            const nextPos = clampPetPosition(
              { x: basePosRef.current.x + gesture.dx, y: basePosRef.current.y + gesture.dy },
              { width: vp.width, height: vp.height },
              vp.pet,
            );
            g.latestPos = nextPos;
            setPetPos(nextPos);
          }
        },
        onPanResponderRelease: () => {
          const g = gestureStateRef.current;
          if (g.timer) {
            clearTimeout(g.timer);
            g.timer = null;
          }
          Animated.spring(pressScaleAnim, { toValue: 1, useNativeDriver: true }).start();

          if (g.holdingVoice) {
            const shouldCancel = g.cancelSlide;
            g.holdingVoice = false;
            g.cancelSlide = false;
            setCancelSlide(false);
            if (shouldCancel) {
              void callbacksRef.current.onCancelVoice();
              callbacksRef.current.onVoiceNotice("已取消语音录音");
            } else {
              void callbacksRef.current.onFinishVoice();
            }
            return;
          }

          if (g.dragging) {
            g.dragging = false;
            setIsDragging(false);
            basePosRef.current = g.latestPos;
            void AsyncStorage.setItem(PET_POSITION_KEY, JSON.stringify(g.latestPos)).catch(
              () => undefined,
            );
            return;
          }

          triggerHappyJump();
          callbacksRef.current.onClearPreview();
          callbacksRef.current.onToggleDrawer();
        },
        onPanResponderTerminate: () => {
          const g = gestureStateRef.current;
          if (g.timer) {
            clearTimeout(g.timer);
            g.timer = null;
          }
          Animated.spring(pressScaleAnim, { toValue: 1, useNativeDriver: true }).start();
          if (g.holdingVoice) {
            g.holdingVoice = false;
            g.cancelSlide = false;
            setCancelSlide(false);
            void callbacksRef.current.onCancelVoice();
          }
          if (g.dragging) {
            g.dragging = false;
            setIsDragging(false);
            basePosRef.current = g.latestPos;
          }
        },
      }),
    [basePosRef, pressScaleAnim, setPetPos, triggerHappyJump],
  );

  return { panResponder, isDragging, dragDir, cancelSlide };
}

function PetFloatingWidget(props: {
  petVisible: boolean;
  displayName: string;
  petPos: { x: number; y: number };
  petDims: { width: number; height: number };
  isDragging: boolean;
  dragDir: "left" | "right";
  cancelSlide: boolean;
  headBubble: string | null;
  drawerOpen: boolean;
  isRecording: boolean;
  volume: number;
  pendingCount: number;
  statusPillText: string | null;
  bodyAnimatedStyle: ReturnType<typeof usePetAnimations>["bodyAnimatedStyle"];
  panHandlers: ReturnType<typeof PanResponder.create>["panHandlers"];
  onOpenFromBubble: () => void;
  onOpenFromPill: () => void;
}) {
  const {
    petVisible,
    displayName,
    petPos,
    petDims,
    isDragging,
    dragDir,
    cancelSlide,
    headBubble,
    drawerOpen,
    isRecording,
    volume,
    pendingCount,
    statusPillText,
    bodyAnimatedStyle,
    panHandlers,
    onOpenFromBubble,
    onOpenFromPill,
  } = props;

  const anchorDynamicStyle = useMemo(
    () => [
      secretaryStyles.petAnchor,
      { transform: [{ translateX: petPos.x }, { translateY: petPos.y }] },
    ],
    [petPos.x, petPos.y],
  );

  const spriteDynamicStyle = useMemo(
    () => ({
      width: petDims.width,
      height: petDims.height,
      transform: [{ scaleX: isDragging && dragDir === "left" ? -1 : 1 }],
    }),
    [dragDir, isDragging, petDims.height, petDims.width],
  );

  const haloSize = Math.round(petDims.width * (1.16 + Math.min(0.45, volume * 0.9)));
  const haloDynamicStyle = useMemo(
    () => [secretaryStyles.petHaloOuter, { width: haloSize, height: haloSize }],
    [haloSize],
  );

  if (!petVisible) {
    return (
      <PressHighlight
        onPress={onOpenFromPill}
        style={secretaryStyles.restorePill}
        accessibilityLabel="打开大肥鱼全局秘书"
      >
        <Image
          source={ACTIVE_MASCOT_SKIN.front}
          resizeMode="contain"
          style={secretaryStyles.restorePillImg}
        />
        <Text style={secretaryStyles.restorePillText}>{displayName}</Text>
      </PressHighlight>
    );
  }

  const activeSprite = isDragging ? ACTIVE_MASCOT_SKIN.side : ACTIVE_MASCOT_SKIN.front;
  const petBadgeText = pendingCount > 0 ? `待批 ${pendingCount}` : statusPillText;

  return (
    <View style={anchorDynamicStyle} pointerEvents="box-none">
      {headBubble && !drawerOpen ? (
        <PressHighlight
          onPress={onOpenFromBubble}
          style={cancelSlide ? secretaryStyles.petBubbleCancel : secretaryStyles.petBubble}
        >
          <Text style={secretaryStyles.petBubbleText}>{headBubble}</Text>
        </PressHighlight>
      ) : null}

      <View style={secretaryStyles.petHitArea} {...panHandlers}>
        {isRecording ? <View pointerEvents="none" style={haloDynamicStyle} /> : null}
        <Animated.View pointerEvents="none" style={bodyAnimatedStyle}>
          <Image source={activeSprite} resizeMode="contain" style={spriteDynamicStyle} />
        </Animated.View>
        {petBadgeText ? (
          <View pointerEvents="none" style={secretaryStyles.petBadge}>
            <Text style={secretaryStyles.petBadgeText}>{petBadgeText}</Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

function resolveDafeiyuServiceError(serviceReady: boolean, error: string | null): string | null {
  if (serviceReady) return error;
  return error || "正在连接电脑端服务，请稍候…";
}

export function DafeiyuFloatingHost() {
  const router = useRouter();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const [voiceIssue, setVoiceIssue] = useState<VoiceIssueGuidance | null>(null);
  const [replyPreview, setReplyPreview] = useState<string | null>(null);

  const secretary = useSecretary({ drawerOpen });
  const localModels = useLocalSpeechModels(secretary.serverId ?? "");
  const petDims = useMemo(
    () => resolvePetDimensions(secretary.state?.config.petSize ?? "md"),
    [secretary.state?.config.petSize],
  );
  const { petPos, setPetPos, basePosRef, winWidth, winHeight } = usePetPosition(petDims);
  const { pressScaleAnim, triggerHappyJump, bodyAnimatedStyle } = usePetAnimations();

  useEffect(() => {
    if (!voiceNotice) return;
    const timer = setTimeout(() => setVoiceNotice(null), 4200);
    return () => clearTimeout(timer);
  }, [voiceNotice]);

  // Keep an active downloading/extracting/failed voice guidance card live-synced with model polling,
  // and clear it automatically with a ready notice as soon as the model finishes installing.
  useEffect(() => {
    if (!voiceIssue) return;
    if (
      voiceIssue.kind !== "downloading" &&
      voiceIssue.kind !== "extracting" &&
      voiceIssue.kind !== "download_failed" &&
      voiceIssue.kind !== "models_missing"
    ) {
      return;
    }
    const activeStt =
      localModels.models.find((m) => m.kind === "stt" && m.inUse) ??
      localModels.models.find((m) => m.kind === "stt" && m.isDefault) ??
      null;
    if (!activeStt) return;
    if (activeStt.status === "installed") {
      setVoiceIssue(null);
      setVoiceNotice(`本地语音模型 ${activeStt.label} 已就绪，长按即可说话`);
      return;
    }
    if (activeStt.status === "downloading" || activeStt.status === "extracting") {
      const next = diagnoseVoiceIssue({
        message: `Voice features are unavailable while models download in the background (${activeStt.id}).`,
        models: localModels.models,
        mode: "local_daemon",
        isConnected: secretary.isConnected,
      });
      if (
        next.title !== voiceIssue.title ||
        next.detail !== voiceIssue.detail ||
        next.progressPercent !== voiceIssue.progressPercent
      ) {
        setVoiceIssue(next);
      }
    }
  }, [localModels.models, secretary.isConnected, voiceIssue]);

  useEffect(() => {
    if (!replyPreview) return;
    const timer = setTimeout(() => setReplyPreview(null), 5500);
    return () => clearTimeout(timer);
  }, [replyPreview]);

  const lastPreviewMsgIdRef = useRef<string | null>(null);
  useEffect(() => {
    const messages = secretary.state?.messages ?? [];
    const latestAssistant = messages.toReversed().find((m) => m.role === "assistant");
    if (!latestAssistant) return;
    if (lastPreviewMsgIdRef.current === null) {
      lastPreviewMsgIdRef.current = latestAssistant.id;
      return;
    }
    if (lastPreviewMsgIdRef.current !== latestAssistant.id && !secretary.isRunning) {
      lastPreviewMsgIdRef.current = latestAssistant.id;
      if (!drawerOpen) {
        const snippet = latestAssistant.text.replace(/\s+/g, " ").trim().slice(0, 72);
        setReplyPreview(snippet.length >= 72 ? `${snippet}...` : snippet);
      }
    }
  }, [drawerOpen, secretary.isRunning, secretary.state?.messages]);

  const handleTranscriptReady = useCallback(
    (text: string) => {
      setVoiceNotice(null);
      setVoiceIssue(null);
      const wasRunning = secretary.isRunning;
      setReplyPreview(
        wasRunning ? `已插话：「${text.slice(0, 28)}」` : `已收到：「${text.slice(0, 32)}」`,
      );
      void (async () => {
        const res = await secretary.sendPrompt(text, "voice", { interrupt: wasRunning });
        if (!res.ok) setVoiceNotice(res.message);
      })();
    },
    [secretary],
  );

  const handleVoiceIssue = useCallback(
    (guidance: VoiceIssueGuidance) => {
      setVoiceNotice(null);
      setVoiceIssue(guidance);
      if (
        guidance.kind === "downloading" ||
        guidance.kind === "extracting" ||
        guidance.kind === "download_failed" ||
        guidance.kind === "models_missing"
      ) {
        localModels.refresh();
      }
    },
    [localModels],
  );

  const handleDismissVoiceIssue = useCallback(() => {
    setVoiceIssue(null);
  }, []);

  const handleRetryLocalModel = useCallback(
    (modelId: string) => {
      void (async () => {
        try {
          await localModels.download(modelId);
          localModels.refresh();
          setVoiceIssue(
            diagnoseVoiceIssue({
              message: `Voice features are unavailable while models download in the background (${modelId}).`,
              models: localModels.models,
              mode: "local_daemon",
              isConnected: secretary.isConnected,
            }),
          );
        } catch (err: unknown) {
          setVoiceNotice(`重试下载失败：${err instanceof Error ? err.message : String(err)}`);
        }
      })();
    },
    [localModels, secretary.isConnected],
  );

  const voice = useSecretaryVoice({
    serverId: secretary.serverId,
    client: secretary.client,
    isConnected: secretary.isConnected,
    agentDirectoryStatus: secretary.agentDirectoryStatus,
    preferredMode: secretary.state?.config.sttMode ?? "cloud_api",
    cloudSttReady: secretary.state?.cloudSttReady ?? false,
    localModels: localModels.models,
    transcribeCloudPcm: secretary.transcribeCloudPcm,
    onTranscriptReady: handleTranscriptReady,
    onVoiceIssue: handleVoiceIssue,
  });

  const handleToggleDrawer = useCallback(() => {
    setDrawerOpen((prev) => !prev);
  }, []);

  const handleCloseDrawer = useCallback(() => {
    setDrawerOpen(false);
  }, []);

  const handleOpenDrawer = useCallback(() => {
    setReplyPreview(null);
    setDrawerOpen(true);
  }, []);

  const handleClearPreview = useCallback(() => {
    setReplyPreview(null);
  }, []);

  const handlePetStartVoice = useCallback(async (): Promise<boolean> => {
    cancelBrowserSpeech();
    setVoiceIssue(null);
    const readiness = secretary.state?.readiness;
    if (readiness && !readiness.ready) {
      setVoiceNotice(`${readiness.title}（点我查看配置引导）`);
      void secretary.refresh();
      return false;
    }
    return voice.startHoldVoice();
  }, [secretary, voice]);

  const { panResponder, isDragging, dragDir, cancelSlide } = usePetGestures({
    petDims,
    winWidth,
    winHeight,
    basePosRef,
    setPetPos,
    pressScaleAnim,
    triggerHappyJump,
    onStartVoice: handlePetStartVoice,
    onFinishVoice: voice.finishHoldVoice,
    onCancelVoice: voice.cancelHoldVoice,
    onToggleDrawer: handleToggleDrawer,
    onVoiceNotice: setVoiceNotice,
    onClearPreview: handleClearPreview,
  });

  const handleOpenConversation = useCallback(
    (agentId: string, workspaceId: string | null) => {
      const serverId = secretary.serverId;
      if (!serverId) return;
      setDrawerOpen(false);
      const resolvedWorkspaceId =
        workspaceId ??
        useSessionStore.getState().sessions[serverId]?.agents.get(agentId)?.workspaceId ??
        null;
      if (resolvedWorkspaceId) {
        navigateToWorkspace({
          serverId,
          workspaceId: resolvedWorkspaceId,
          target: { kind: "agent", agentId },
          pin: true,
        });
        return;
      }
      router.navigate(buildHostAgentDetailRoute(serverId, agentId) as Href);
    },
    [router, secretary.serverId],
  );

  const handleOpenHubSurface = useCallback(
    (surfaceId: "engines" | "routes") => {
      const serverId = secretary.serverId;
      if (!serverId) return;
      setDrawerOpen(false);
      router.push(
        buildPluginSurfaceRoute(serverId, CN_HUB_PLUGIN_ID, {
          kind: "surface",
          id: surfaceId,
        }) as Href,
      );
    },
    [router, secretary.serverId],
  );

  const handleOpenVoiceSettings = useCallback(() => {
    const serverId = secretary.serverId;
    if (!serverId) return;
    setDrawerOpen(false);
    router.push(buildSettingsHostSectionRoute(serverId, "voice") as Href);
  }, [router, secretary.serverId]);

  const handleSendText = useCallback(
    (text: string) => {
      setVoiceNotice(null);
      void (async () => {
        const res = await secretary.sendPrompt(text, "text");
        if (!res.ok) setVoiceNotice(res.message);
      })();
    },
    [secretary],
  );

  const handleRefresh = useCallback(() => {
    void secretary.refresh();
  }, [secretary]);

  const handleStop = useCallback(() => {
    void secretary.stopTurn();
  }, [secretary]);

  const handleStopConversation = useCallback(
    (item: SecretaryConversationSummary) => {
      void (async () => {
        const res = await secretary.stopConversation(
          item.agentId,
          `在雷达中手动暂停「${item.title}」`,
        );
        setVoiceNotice(res.message);
      })();
    },
    [secretary],
  );

  const handleStartVoice = useCallback(() => {
    cancelBrowserSpeech();
    setVoiceIssue(null);
    const readiness = secretary.state?.readiness;
    if (readiness && !readiness.ready) {
      setVoiceNotice(`${readiness.title}：${readiness.suggestion}`);
      void secretary.refresh();
      return;
    }
    void voice.startHoldVoice();
  }, [secretary, voice]);

  const handleFinishVoice = useCallback(() => {
    void voice.finishHoldVoice();
  }, [voice]);

  // Keep the pet and drawer mounted while the local service is starting.
  // Previously this returned null when serverId/client had not finished
  // initializing, so the conversation page had no clickable pet and no
  // visible drawer even though the Settings entry could still open it.
  const serviceReady = Boolean(secretary.serverId && secretary.client);

  const headBubble = buildHeadBubbleText({
    voicePhase: voice.phase,
    cancelSlide,
    voicePartialText: voice.partialText,
    voiceNotice,
    voiceIssue,
    isRunning: secretary.isRunning,
    liveStreamText: secretary.liveStreamText,
    liveToolActivity: secretary.liveToolActivity,
    replyPreview,
  });

  const pendingCount = (secretary.state?.overview ?? []).reduce(
    (sum, item) => sum + item.pendingPermissionsCount,
    0,
  );

  const readiness = secretary.state?.readiness;
  let statusPillText: string | null = null;
  if (readiness && !readiness.ready) {
    statusPillText = readiness.reasonCode === "engine_installing" ? "安装中" : "待配置";
  }

  return (
    <>
      <PetFloatingWidget
        petVisible={secretary.state?.config.petVisible ?? true}
        displayName={secretary.state?.config.name || ACTIVE_MASCOT_SKIN.displayName}
        petPos={petPos}
        petDims={petDims}
        isDragging={isDragging}
        dragDir={dragDir}
        cancelSlide={cancelSlide}
        headBubble={headBubble}
        drawerOpen={drawerOpen}
        isRecording={voice.phase === "recording"}
        volume={voice.volume}
        pendingCount={pendingCount}
        statusPillText={statusPillText}
        bodyAnimatedStyle={bodyAnimatedStyle}
        panHandlers={panResponder.panHandlers}
        onOpenFromBubble={handleOpenDrawer}
        onOpenFromPill={handleOpenDrawer}
      />

      <SecretaryDrawer
        visible={drawerOpen}
        serverId={secretary.serverId}
        state={secretary.state}
        isRunning={secretary.isRunning}
        sending={secretary.sending}
        liveStreamText={secretary.liveStreamText}
        liveToolActivity={secretary.liveToolActivity}
        optimisticUserMsg={secretary.optimisticUserMsg}
        error={resolveDafeiyuServiceError(serviceReady, secretary.error)}
        voicePhase={voice.phase}
        voicePartialText={voice.partialText}
        voiceMode={voice.effectiveMode}
        voiceNotice={voiceNotice}
        voiceIssue={voiceIssue}
        isLocalDictationReady={voice.isLocalReady}
        localModels={localModels}
        onClose={handleCloseDrawer}
        onRefresh={handleRefresh}
        onSend={handleSendText}
        onStop={handleStop}
        onStopConversation={handleStopConversation}
        onStartVoice={handleStartVoice}
        onFinishVoice={handleFinishVoice}
        onDismissVoiceIssue={handleDismissVoiceIssue}
        onRetryLocalModel={handleRetryLocalModel}
        onOpenVoiceSettings={handleOpenVoiceSettings}
        onResetSession={secretary.resetSession}
        onSaveConfig={secretary.saveConfig}
        onSaveProfile={secretary.saveProfile}
        onUpsertMemory={secretary.upsertMemory}
        onDeleteMemory={secretary.deleteMemory}
        onOpenConversation={handleOpenConversation}
        onOpenHubSurface={handleOpenHubSurface}
      />
    </>
  );
}
