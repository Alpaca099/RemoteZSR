import { serverText } from "../i18n.js";
import type { HubStore } from "../store.js";
import type { SecretaryConfigRecord, SecretaryProfile } from "./memory-store.js";

export interface TranscribeAudioInput {
  pcm16Base64: string;
  sampleRate?: number;
  workspaceNames?: readonly string[];
  fetchFn?: typeof fetch;
}

export interface TranscribeAudioResult {
  ok: boolean;
  text: string;
  latencyMs: number;
  providerLabel: string;
  error: string | null;
}

const DEFAULT_TECH_HOTWORDS = [
  "大肥鱼",
  "Codex",
  "Claude",
  "OpenCode",
  "Antigravity",
  "DeepSeek",
  "Gemini",
  "Worktree",
  "PR",
  "LMP",
] as const;

/**
 * Wraps raw signed 16-bit little-endian mono PCM bytes in a standard RIFF WAV container.
 */
export function encodePcm16ToWav(pcmBuffer: Buffer, sampleRate = 16000): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const wav = Buffer.alloc(44 + pcmBuffer.length);

  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + pcmBuffer.length, 4);
  wav.write("WAVE", 8);
  wav.write("fmt ", 12);
  wav.writeUInt32LE(16, 16); // PCM chunk size
  wav.writeUInt16LE(1, 20); // AudioFormat = PCM
  wav.writeUInt16LE(numChannels, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(byteRate, 28);
  wav.writeUInt16LE(blockAlign, 32);
  wav.writeUInt16LE(bitsPerSample, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(pcmBuffer.length, 40);
  pcmBuffer.copy(wav, 44);
  return wav;
}

/**
 * Builds a concise hotword hint prompt combining CLI names, active workspace names, and user aliases
 * so cloud STT models accurately recognize mixed Chinese + English coding terms.
 */
export function buildHotwordPrompt(
  profile: SecretaryProfile,
  workspaceNames: readonly string[] = [],
): string {
  const terms = new Set<string>(DEFAULT_TECH_HOTWORDS);
  for (const ws of workspaceNames) {
    const clean = ws.trim();
    if (clean && clean.length <= 40) terms.add(clean);
  }
  for (const [alias, target] of Object.entries(profile.projectAliases)) {
    if (alias.trim()) terms.add(alias.trim());
    if (target.trim()) terms.add(target.trim());
  }
  return Array.from(terms).slice(0, 32).join("、");
}

/**
 * Resolves the effective cloud STT endpoint & API key.
 * If the user didn't paste a dedicated `sttApiKey`, automatically reuses a matching enabled
 * SiliconFlow or OpenAI-compatible route key from `HubStore` when available.
 */
export function resolveCloudSttCredentials(
  config: SecretaryConfigRecord,
  hubStore: HubStore,
): { baseUrl: string; apiKey: string; model: string; providerLabel: string } | null {
  const baseUrl = (config.sttBaseUrl.trim() || "https://api.siliconflow.cn/v1").replace(/\/+$/, "");
  const model = config.sttModel.trim() || "FunAudioLLM/SenseVoiceSmall";

  if (config.sttApiKey.trim()) {
    return {
      baseUrl,
      apiKey: config.sttApiKey.trim(),
      model,
      providerLabel: `${new URL(baseUrl).hostname} · ${model}`,
    };
  }

  const routes = hubStore.getOrderedRoutes().filter((r) => r.enabled && r.apiKey.trim().length > 0);
  const targetHost = (() => {
    try {
      return new URL(baseUrl).hostname.toLowerCase();
    } catch {
      return "";
    }
  })();

  const exactHostMatch = routes.find((r) => {
    try {
      return new URL(r.baseUrl).hostname.toLowerCase() === targetHost;
    } catch {
      return false;
    }
  });
  if (exactHostMatch) {
    return {
      baseUrl,
      apiKey: exactHostMatch.apiKey.trim(),
      model,
      providerLabel: `${exactHostMatch.name} · ${model}`,
    };
  }

  const siliconflowRoute = routes.find((r) => r.baseUrl.toLowerCase().includes("siliconflow"));
  if (siliconflowRoute) {
    return {
      baseUrl: siliconflowRoute.baseUrl.replace(/\/+$/, ""),
      apiKey: siliconflowRoute.apiKey.trim(),
      model,
      providerLabel: `${siliconflowRoute.name} · ${model}`,
    };
  }

  return null;
}

export async function transcribeSecretaryAudio(
  input: TranscribeAudioInput,
  config: SecretaryConfigRecord,
  profile: SecretaryProfile,
  hubStore: HubStore,
): Promise<TranscribeAudioResult> {
  const startedAt = Date.now();
  const pcmBuffer = Buffer.from(input.pcm16Base64, "base64");
  if (pcmBuffer.length < 1600) {
    return {
      ok: false,
      text: "",
      latencyMs: Date.now() - startedAt,
      providerLabel: "none",
      error: serverText("tr.tooShort"),
    };
  }

  const creds = resolveCloudSttCredentials(config, hubStore);
  if (!creds) {
    return {
      ok: false,
      text: "",
      latencyMs: Date.now() - startedAt,
      providerLabel: "unconfigured",
      error:
        serverText("tr.noCloudKey"),
    };
  }

  const sampleRate = input.sampleRate && input.sampleRate >= 8000 ? input.sampleRate : 16000;
  const wavBuffer = encodePcm16ToWav(pcmBuffer, sampleRate);
  const hotwords = buildHotwordPrompt(profile, input.workspaceNames);
  const form = new FormData();
  form.append(
    "file",
    new Blob([new Uint8Array(wavBuffer)], { type: "audio/wav" }),
    "secretary-voice.wav",
  );
  form.append("model", creds.model);
  form.append("language", "zh");
  if (hotwords) {
    form.append("prompt", hotwords);
  }

  const endpoint = `${creds.baseUrl}/audio/transcriptions`;
  const fetchImpl = input.fetchFn ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);

  try {
    const res = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${creds.apiKey}`,
      },
      body: form,
      signal: controller.signal,
    });
    const latencyMs = Date.now() - startedAt;
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 240);
      return {
        ok: false,
        text: "",
        latencyMs,
        providerLabel: creds.providerLabel,
        error: serverText("tr.httpError", {
        status: res.status,
        detail: detail ? `: ${detail}` : "",
      }),
      };
    }

    const contentType = res.headers.get("content-type") ?? "";
    let text = "";
    if (contentType.includes("application/json")) {
      const parsed = (await res.json()) as { text?: unknown };
      text = typeof parsed.text === "string" ? parsed.text.trim() : "";
    } else {
      text = (await res.text()).trim();
    }

    if (!text) {
      return {
        ok: false,
        text: "",
        latencyMs,
        providerLabel: creds.providerLabel,
        error: serverText("tr.noSpeech"),
      };
    }

    return {
      ok: true,
      text,
      latencyMs,
      providerLabel: creds.providerLabel,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      text: "",
      latencyMs: Date.now() - startedAt,
      providerLabel: creds.providerLabel,
      error: serverText("tr.failed", {
        message: err instanceof Error ? err.message : String(err),
      }),
    };
  } finally {
    clearTimeout(timer);
  }
}
