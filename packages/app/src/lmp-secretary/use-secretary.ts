import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useHostRuntimeAgentDirectoryStatus,
  useHostRuntimeClient,
  useHostRuntimeConnectionStatuses,
  useHostRuntimeIsConnected,
  useHosts,
} from "@/runtime/host-runtime";
import { useActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import {
  CN_HUB_PLUGIN_ID,
  type SecretaryChatMessage,
  type SecretaryMemoryCategory,
  type SecretaryPetSize,
  type SecretaryStateSnapshot,
  type SecretarySttMode,
  type SecretaryTranscribeResult,
} from "./types";

const POLL_ACTIVE_MS = 1_500;
const POLL_OPEN_IDLE_MS = 5_000;

const TOOL_ACTIVITY_LABELS: Record<string, string> = {
  secretary_overview: "正在扫描全部项目与对话状态...",
  secretary_inspect_conversation: "正在查看目标对话最新进展...",
  secretary_dispatch_conversation: "正在向目标对话发消息并等待回复...",
  secretary_stop_conversation: "正在暂停目标对话...",
  secretary_handoff_to_cli: "正在跨 CLI 交接上下文并启动任务...",
  secretary_remember: "正在保存长期记忆...",
  secretary_update_profile: "正在更新用户画像与项目别称...",
};

function describeToolActivity(toolName: string): string {
  const exact = TOOL_ACTIVITY_LABELS[toolName];
  if (exact) return exact;
  for (const [key, label] of Object.entries(TOOL_ACTIVITY_LABELS)) {
    if (toolName.endsWith(key)) return label;
  }
  return `正在调用工具 ${toolName}...`;
}

export function cancelBrowserSpeech(): void {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Ignore browser TTS cancellation errors
  }
}

function speakChineseSummary(text: string): void {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  try {
    const clean = text
      .replace(/[#*`>\-_]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 220);
    if (!clean) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(clean);
    utterance.lang = "zh-CN";
    utterance.rate = 1.08;
    const voices = window.speechSynthesis.getVoices();
    const zhVoice = voices.find((v) => v.lang.toLowerCase().startsWith("zh"));
    if (zhVoice) utterance.voice = zhVoice;
    window.speechSynthesis.speak(utterance);
  } catch {
    // Best-effort browser TTS
  }
}

interface StreamTimelineItem {
  type?: string;
  text?: string;
  name?: string;
  status?: string;
}

export function useSecretary(options: { drawerOpen: boolean }) {
  const hosts = useHosts();
  const hostIds = useMemo(() => hosts.map((h) => h.serverId), [hosts]);
  const connectionStatuses = useHostRuntimeConnectionStatuses(hostIds);
  const activeSelection = useActiveWorkspaceSelection();
  const activeServerId = activeSelection?.serverId ?? null;

  const targetServerId = useMemo(() => {
    if (activeServerId && connectionStatuses.get(activeServerId) === "online") {
      return activeServerId;
    }
    const onlineHost = hosts.find((h) => connectionStatuses.get(h.serverId) === "online");
    return onlineHost?.serverId ?? hosts[0]?.serverId ?? null;
  }, [activeServerId, connectionStatuses, hosts]);

  const rawClient = useHostRuntimeClient(targetServerId ?? "");
  const isConnected = useHostRuntimeIsConnected(targetServerId ?? "");
  const agentDirectoryStatus = useHostRuntimeAgentDirectoryStatus(targetServerId ?? "");
  const client = targetServerId ? rawClient : null;

  const [state, setState] = useState<SecretaryStateSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [liveStreamText, setLiveStreamText] = useState<string | null>(null);
  const [liveToolActivity, setLiveToolActivity] = useState<string | null>(null);
  const [optimisticUserMsg, setOptimisticUserMsg] = useState<SecretaryChatMessage | null>(null);
  const lastSpokenMsgIdRef = useRef<string | null>(null);
  const refreshInFlightRef = useRef(false);

  const refresh = useCallback(async (): Promise<SecretaryStateSnapshot | null> => {
    if (!client) return null;
    if (refreshInFlightRef.current) return null;
    refreshInFlightRef.current = true;
    try {
      const next = (await client.invokePluginRpc(
        CN_HUB_PLUGIN_ID,
        "secretary.state",
        {},
      )) as SecretaryStateSnapshot;
      setState(next);
      setError(null);
      if (next.agentStatus !== "running" && next.agentStatus !== "initializing") {
        setLiveStreamText(null);
        setLiveToolActivity(null);
      }
      setOptimisticUserMsg((pending) => {
        if (!pending) return null;
        const matched = next.messages
          .slice(-4)
          .some((m) => m.role === "user" && m.text.trim() === pending.text.trim());
        return matched ? null : pending;
      });
      return next;
    } catch (err) {
      setError(err instanceof Error ? err.message : "连接大肥鱼秘书服务失败");
      return null;
    } finally {
      refreshInFlightRef.current = false;
    }
  }, [client]);

  useEffect(() => {
    if (!client) {
      setState(null);
      setLiveStreamText(null);
      setLiveToolActivity(null);
      setOptimisticUserMsg(null);
      return;
    }
    setLoading(true);
    void (async () => {
      try {
        await refresh();
      } finally {
        setLoading(false);
      }
    })();
  }, [client, refresh]);

  const isRunning = state?.agentStatus === "running" || state?.agentStatus === "initializing";
  const isReady = state ? state.readiness.ready : true;
  const isInstallingEngine = state?.readiness.reasonCode === "engine_installing";
  const secretaryAgentId = state?.agentId ?? null;

  // Real-time event subscriptions for instant opening ack streaming & 0ms completion wakeup
  useEffect(() => {
    if (!client || !isConnected || !secretaryAgentId) return;

    const unsubUpdate = client.on("agent_update", (msg) => {
      if (
        msg.type !== "agent_update" ||
        msg.payload.kind !== "upsert" ||
        msg.payload.agent.id !== secretaryAgentId
      ) {
        return;
      }
      const nextStatus = msg.payload.agent.status;
      setState((prev) => (prev ? { ...prev, agentStatus: nextStatus } : prev));
      if (nextStatus !== "running" && nextStatus !== "initializing") {
        setLiveStreamText(null);
        setLiveToolActivity(null);
        void refresh();
      }
    });

    const timelineSub = client.subscribeAgentTimeline(secretaryAgentId, (msg) => {
      if (msg.type !== "agent_stream") return;
      const event = msg.payload.event as {
        type?: string;
        item?: StreamTimelineItem;
      };
      if (event.type === "timeline" && event.item) {
        const item = event.item;
        if (
          item.type === "assistant_message" &&
          typeof item.text === "string" &&
          item.text.trim()
        ) {
          setLiveStreamText(item.text.trim());
          setLiveToolActivity(null);
          return;
        }
        if (item.type === "tool_call" && typeof item.name === "string") {
          if (item.status === "completed" || item.status === "failed") {
            setLiveToolActivity(null);
            void refresh();
          } else {
            setLiveToolActivity(describeToolActivity(item.name));
          }
          return;
        }
      }
      if (event.type === "turn_completed" || event.type === "turn_failed") {
        setLiveStreamText(null);
        setLiveToolActivity(null);
        void refresh();
      }
    });

    return () => {
      unsubUpdate();
      void timelineSub.release().catch(() => undefined);
    };
  }, [client, isConnected, refresh, secretaryAgentId]);

  useEffect(() => {
    if (!client || (!options.drawerOpen && !isRunning && !isInstallingEngine)) return;
    let intervalMs = POLL_OPEN_IDLE_MS;
    if (isRunning) intervalMs = POLL_ACTIVE_MS;
    else if (!isReady) intervalMs = 2_500;
    const timer = setInterval(() => {
      void refresh();
    }, intervalMs);
    return () => clearInterval(timer);
  }, [client, isInstallingEngine, isReady, isRunning, options.drawerOpen, refresh]);

  // Optional TTS readout when a new assistant reply finishes
  useEffect(() => {
    if (!state || isRunning) return;
    const latestAssistant = state.messages.toReversed().find((m) => m.role === "assistant");
    if (!latestAssistant) return;
    if (lastSpokenMsgIdRef.current === null) {
      lastSpokenMsgIdRef.current = latestAssistant.id;
      return;
    }
    if (lastSpokenMsgIdRef.current !== latestAssistant.id) {
      lastSpokenMsgIdRef.current = latestAssistant.id;
      if (state.config.ttsEnabled) {
        speakChineseSummary(latestAssistant.text);
      }
    }
  }, [isRunning, state]);

  const sendPrompt = useCallback(
    async (
      text: string,
      source: "voice" | "text" = "text",
      sendOpts?: { interrupt?: boolean },
    ): Promise<{ ok: boolean; message: string }> => {
      if (!client) return { ok: false, message: "尚未连接到主机守护进程" };
      const clean = text.trim();
      if (!clean) return { ok: false, message: "指令不能为空" };

      cancelBrowserSpeech();
      setLiveStreamText(null);
      setLiveToolActivity(null);
      setOptimisticUserMsg({
        id: `opt_${Date.now()}`,
        role: "user",
        text: clean,
        timestamp: new Date().toISOString(),
      });
      setSending(true);
      try {
        const res = (await client.invokePluginRpc(CN_HUB_PLUGIN_ID, "secretary.send", {
          text: clean,
          source,
          interrupt: sendOpts?.interrupt ?? isRunning,
        })) as { ok: boolean; message: string };
        setState((prev) => (prev ? { ...prev, agentStatus: "running" } : prev));
        void refresh();
        return res;
      } catch (err) {
        setOptimisticUserMsg(null);
        const msg = err instanceof Error ? err.message : "发送失败";
        return { ok: false, message: msg };
      } finally {
        setSending(false);
      }
    },
    [client, isRunning, refresh],
  );

  const stopTurn = useCallback(async () => {
    cancelBrowserSpeech();
    if (!client) return;
    setLiveStreamText(null);
    setLiveToolActivity(null);
    await client.invokePluginRpc(CN_HUB_PLUGIN_ID, "secretary.stop", {}).catch(() => undefined);
    await refresh();
  }, [client, refresh]);

  const stopConversation = useCallback(
    async (agentId: string, reason?: string): Promise<{ ok: boolean; message: string }> => {
      if (!client) return { ok: false, message: "尚未连接主机" };
      try {
        const res = (await client.invokePluginRpc(CN_HUB_PLUGIN_ID, "secretary.conversation.stop", {
          agentId,
          reason,
        })) as { ok: boolean; message: string };
        await refresh();
        return res;
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : "暂停失败" };
      }
    },
    [client, refresh],
  );

  const resetSession = useCallback(async (): Promise<{ ok: boolean; message: string }> => {
    cancelBrowserSpeech();
    if (!client) return { ok: false, message: "尚未连接主机" };
    setLiveStreamText(null);
    setLiveToolActivity(null);
    setOptimisticUserMsg(null);
    const res = (await client.invokePluginRpc(CN_HUB_PLUGIN_ID, "secretary.reset", {})) as {
      ok: boolean;
      message: string;
    };
    await refresh();
    return res;
  }, [client, refresh]);

  const saveConfig = useCallback(
    async (patch: {
      enabled?: boolean;
      name?: string;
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
    }): Promise<{ ok: boolean; message: string }> => {
      if (!client) return { ok: false, message: "尚未连接主机" };
      const res = (await client.invokePluginRpc(
        CN_HUB_PLUGIN_ID,
        "secretary.config.save",
        patch,
      )) as { ok: boolean; message: string };
      await refresh();
      return res;
    },
    [client, refresh],
  );

  const saveProfile = useCallback(
    async (patch: {
      userName?: string;
      personaStyle?: string;
      preferredCodingCli?: string;
      preferredReviewCli?: string;
      projectAliases?: Record<string, string>;
      notes?: string;
    }): Promise<{ ok: boolean }> => {
      if (!client) return { ok: false };
      const res = (await client.invokePluginRpc(
        CN_HUB_PLUGIN_ID,
        "secretary.profile.save",
        patch,
      )) as { ok: boolean };
      await refresh();
      return res;
    },
    [client, refresh],
  );

  const upsertMemory = useCallback(
    async (input: {
      id?: string;
      category?: SecretaryMemoryCategory;
      projectTag?: string;
      content: string;
      pinned?: boolean;
    }): Promise<{ ok: boolean }> => {
      if (!client) return { ok: false };
      const res = (await client.invokePluginRpc(
        CN_HUB_PLUGIN_ID,
        "secretary.memory.upsert",
        input,
      )) as { ok: boolean };
      await refresh();
      return res;
    },
    [client, refresh],
  );

  const deleteMemory = useCallback(
    async (id: string): Promise<{ ok: boolean }> => {
      if (!client) return { ok: false };
      const res = (await client.invokePluginRpc(CN_HUB_PLUGIN_ID, "secretary.memory.delete", {
        id,
      })) as { ok: boolean };
      await refresh();
      return res;
    },
    [client, refresh],
  );

  const transcribeCloudPcm = useCallback(
    async (pcm16Base64: string, sampleRate = 16000): Promise<SecretaryTranscribeResult> => {
      if (!client) {
        return {
          ok: false,
          text: "",
          latencyMs: 0,
          providerLabel: "disconnected",
          error: "尚未连接到电脑守护进程",
        };
      }
      return (await client.invokePluginRpc(CN_HUB_PLUGIN_ID, "secretary.transcribe", {
        pcm16Base64,
        sampleRate,
      })) as SecretaryTranscribeResult;
    },
    [client],
  );

  return {
    serverId: targetServerId,
    client,
    isConnected,
    agentDirectoryStatus,
    state,
    loading,
    sending,
    isRunning,
    isReady,
    liveStreamText,
    liveToolActivity,
    optimisticUserMsg,
    error,
    refresh,
    sendPrompt,
    stopTurn,
    stopConversation,
    resetSession,
    saveConfig,
    saveProfile,
    upsertMemory,
    deleteMemory,
    transcribeCloudPcm,
  };
}
