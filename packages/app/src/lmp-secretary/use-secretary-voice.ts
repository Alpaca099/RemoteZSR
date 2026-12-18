import { useCallback, useRef, useState } from "react";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { LocalSpeechModel } from "@getpaseo/protocol/speech/rpc-schemas";
import type { HostRuntimeAgentDirectoryStatus } from "@/runtime/host-runtime";
import { useDictation } from "@/hooks/use-dictation";
import { useDictationAudioSource } from "@/hooks/use-dictation-audio-source";
import { useIsDictationReady } from "@/hooks/use-is-dictation-ready";
import { useSessionStore } from "@/stores/session-store";
import { resolveVoiceUnavailableMessage } from "@/utils/server-info-capabilities";
import { diagnoseVoiceIssue, type VoiceIssueGuidance } from "@/voice/voice-guidance";
import type { SecretarySttMode, SecretaryTranscribeResult } from "./types";

export type SecretaryVoicePhase = "idle" | "recording" | "transcribing";

export function concatBase64PcmSegments(segments: readonly string[]): string {
  if (segments.length === 0) return "";
  if (segments.length === 1) return segments[0]!;
  const decoded: Uint8Array[] = [];
  let totalBytes = 0;
  for (const b64 of segments) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    decoded.push(bytes);
    totalBytes += bytes.length;
  }
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of decoded) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < merged.length; i += chunkSize) {
    binary += String.fromCharCode(...merged.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Dual-mode press-to-talk voice engine for Dafeiyu:
 * - `cloud_api`: captures 16kHz PCM across Web/Electron/Mobile via `useDictationAudioSource` and
 *   transcribes on the daemon against SiliconFlow SenseVoiceSmall / OpenAI-compatible STT with
 *   dynamic project + CLI hotwords.
 * - `local_daemon`: streams directly to Paseo's native `useDictation` (local Sherpa-ONNX SenseVoice),
 *   pre-checking model download/readiness state so we surface actionable guidance instead of throwing
 *   raw dictation stream errors.
 */
export function useSecretaryVoice(options: {
  serverId: string | null;
  client: DaemonClient | null;
  isConnected: boolean;
  agentDirectoryStatus: HostRuntimeAgentDirectoryStatus;
  preferredMode: SecretarySttMode;
  cloudSttReady: boolean;
  localModels: readonly LocalSpeechModel[];
  transcribeCloudPcm: (
    pcm16Base64: string,
    sampleRate?: number,
  ) => Promise<SecretaryTranscribeResult>;
  onTranscriptReady: (text: string, meta: { mode: SecretarySttMode; latencyMs?: number }) => void;
  onVoiceIssue: (guidance: VoiceIssueGuidance) => void;
}) {
  const {
    serverId,
    client,
    isConnected,
    agentDirectoryStatus,
    preferredMode,
    cloudSttReady,
    localModels,
    transcribeCloudPcm,
    onTranscriptReady,
    onVoiceIssue,
  } = options;

  const isLocalReady = useIsDictationReady({
    serverId: serverId ?? "",
    isConnected: Boolean(serverId && isConnected),
    agentDirectoryStatus,
  });

  const serverInfo = useSessionStore(
    useCallback(
      (state) => {
        if (!serverId) return null;
        return state.sessions[serverId]?.serverInfo ?? null;
      },
      [serverId],
    ),
  );
  const dictationUnavailableMessage = resolveVoiceUnavailableMessage({
    serverInfo,
    mode: "dictation",
  });

  const effectiveMode: SecretarySttMode =
    preferredMode === "local_daemon" || (!cloudSttReady && isLocalReady)
      ? "local_daemon"
      : "cloud_api";

  const [cloudPhase, setCloudPhase] = useState<SecretaryVoicePhase>("idle");
  const [activeMode, setActiveMode] = useState<SecretarySttMode>("cloud_api");
  const activeModeRef = useRef<SecretarySttMode>("cloud_api");
  const pcmChunksRef = useRef<string[]>([]);

  const emitIssue = useCallback(
    (message: string | null | undefined, mode: SecretarySttMode) => {
      onVoiceIssue(
        diagnoseVoiceIssue({
          message,
          models: localModels,
          mode,
          isConnected,
        }),
      );
    },
    [isConnected, localModels, onVoiceIssue],
  );

  const handleLocalTranscript = useCallback(
    (text: string) => {
      const clean = text.trim();
      if (clean) {
        onTranscriptReady(clean, { mode: "local_daemon" });
      }
    },
    [onTranscriptReady],
  );

  const handleLocalError = useCallback(
    (err: Error) => {
      emitIssue(err.message || "本地语音识别失败", "local_daemon");
    },
    [emitIssue],
  );

  const localDictation = useDictation({
    client,
    onTranscript: handleLocalTranscript,
    onError: handleLocalError,
  });

  const handleCloudPcm = useCallback((pcm16Base64: string) => {
    pcmChunksRef.current.push(pcm16Base64);
  }, []);

  const handleCloudAudioError = useCallback(
    (err: Error) => {
      setCloudPhase("idle");
      pcmChunksRef.current = [];
      emitIssue(err.message || "麦克风启动失败，请检查录音权限", "cloud_api");
    },
    [emitIssue],
  );

  const cloudAudio = useDictationAudioSource({
    onPcmSegment: handleCloudPcm,
    onError: handleCloudAudioError,
  });

  const startHoldVoice = useCallback(async (): Promise<boolean> => {
    activeModeRef.current = effectiveMode;
    setActiveMode(effectiveMode);

    if (!isConnected) {
      emitIssue("主机连接已断开", effectiveMode);
      return false;
    }

    if (effectiveMode === "local_daemon") {
      // Pre-check server capability and local STT model state before capturing mic audio
      // so background model downloads or failures produce clear guidance instead of raw stream errors.
      const activeLocalStt =
        localModels.find((m) => m.kind === "stt" && m.inUse) ??
        localModels.find((m) => m.kind === "stt" && m.isDefault) ??
        null;
      if (dictationUnavailableMessage) {
        emitIssue(dictationUnavailableMessage, "local_daemon");
        return false;
      }
      if (activeLocalStt && activeLocalStt.status !== "installed") {
        let syntheticMsg = `Voice features are unavailable: missing local models (${activeLocalStt.id}).`;
        if (activeLocalStt.status === "downloading" || activeLocalStt.status === "extracting") {
          syntheticMsg = `Voice features are unavailable while models download in the background (${activeLocalStt.id}).`;
        } else if (activeLocalStt.status === "failed") {
          syntheticMsg = `Voice features are unavailable: model download failed (${activeLocalStt.error ?? activeLocalStt.id}).`;
        }
        emitIssue(syntheticMsg, "local_daemon");
        return false;
      }

      try {
        await localDictation.startDictation();
        return true;
      } catch (err) {
        emitIssue(err instanceof Error ? err.message : "启动本地语音识别失败", "local_daemon");
        return false;
      }
    }

    if (!cloudSttReady) {
      emitIssue("云端语音识别尚未配置 API Key", "cloud_api");
      return false;
    }

    pcmChunksRef.current = [];
    setCloudPhase("recording");
    try {
      await cloudAudio.start();
      return true;
    } catch (err) {
      setCloudPhase("idle");
      pcmChunksRef.current = [];
      emitIssue(
        err instanceof Error ? err.message : "无法开启麦克风，请允许麦克风权限",
        "cloud_api",
      );
      return false;
    }
  }, [
    cloudAudio,
    cloudSttReady,
    dictationUnavailableMessage,
    effectiveMode,
    emitIssue,
    isConnected,
    localDictation,
    localModels,
  ]);

  const cancelHoldVoice = useCallback(async () => {
    if (activeModeRef.current === "local_daemon") {
      await localDictation.cancelDictation().catch(() => undefined);
      return;
    }
    pcmChunksRef.current = [];
    setCloudPhase("idle");
    await cloudAudio.stop().catch(() => undefined);
  }, [cloudAudio, localDictation]);

  const finishHoldVoice = useCallback(async () => {
    if (activeModeRef.current === "local_daemon") {
      await localDictation.confirmDictation().catch(() => undefined);
      return;
    }

    await cloudAudio.stop().catch(() => undefined);
    const chunks = pcmChunksRef.current.splice(0);
    if (chunks.length === 0) {
      setCloudPhase("idle");
      emitIssue("没有录到声音，请长按后靠近麦克风说话", "cloud_api");
      return;
    }

    setCloudPhase("transcribing");
    try {
      const mergedBase64 = concatBase64PcmSegments(chunks);
      const res = await transcribeCloudPcm(mergedBase64, 16000);
      if (res.ok && res.text.trim()) {
        onTranscriptReady(res.text.trim(), { mode: "cloud_api", latencyMs: res.latencyMs });
      } else {
        emitIssue(res.error || "语音转写失败，请检查语音识别设置", "cloud_api");
      }
    } catch (err) {
      emitIssue(err instanceof Error ? err.message : "语音转写异常", "cloud_api");
    } finally {
      setCloudPhase("idle");
    }
  }, [cloudAudio, emitIssue, localDictation, onTranscriptReady, transcribeCloudPcm]);

  let phase: SecretaryVoicePhase = cloudPhase;
  if (activeMode === "local_daemon") {
    if (localDictation.isRecording) phase = "recording";
    else if (localDictation.isProcessing) phase = "transcribing";
    else phase = "idle";
  }

  const volume = activeMode === "local_daemon" ? localDictation.volume : cloudAudio.volume;
  const partialText = activeMode === "local_daemon" ? localDictation.partialTranscript : "";

  return {
    phase,
    volume,
    partialText,
    effectiveMode,
    isLocalReady,
    startHoldVoice,
    finishHoldVoice,
    cancelHoldVoice,
  };
}
