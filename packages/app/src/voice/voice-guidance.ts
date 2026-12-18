import type { LocalSpeechModel } from "@getpaseo/protocol/speech/rpc-schemas";

export type VoiceIssueKind =
  | "downloading"
  | "extracting"
  | "download_failed"
  | "models_missing"
  | "disabled"
  | "mic_permission"
  | "cloud_key_missing"
  | "disconnected"
  | "generic";

export interface VoiceIssueGuidance {
  kind: VoiceIssueKind;
  severity: "info" | "warning" | "error";
  title: string;
  detail: string;
  suggestion: string;
  bubbleText: string;
  retryModelId: string | null;
  progressPercent: number | null;
  canOpenVoiceSettings: boolean;
  canSwitchToCloud: boolean;
  canSwitchToLocal: boolean;
}

export interface LocalSpeechDiskSummary {
  installedCount: number;
  installedBytes: number;
  unusedInstalledModels: LocalSpeechModel[];
  unusedBytes: number;
  busyModels: LocalSpeechModel[];
  failedModels: LocalSpeechModel[];
  activeSttModel: LocalSpeechModel | null;
  activeTtsModel: LocalSpeechModel | null;
}

const KNOWN_MODEL_LABELS: Record<string, string> = {
  "sense-voice-int8": "SenseVoice (中英多语)",
  "kokoro-int8-multi-lang-v1_1": "Kokoro (中英双语)",
  "parakeet-tdt-0.6b-v2-int8": "Parakeet v2",
  "dolphin-base-int8": "Dolphin",
  "whisper-base": "Whisper Base",
  "whisper-turbo": "Whisper Turbo",
};

const DISABLED_MARKERS = [
  "dictation is off",
  "voice mode is off",
  "voice features are disabled",
] as const;

const MIC_ERROR_MARKERS = [
  "notallowederror",
  "permission",
  "notfounderror",
  "microphone",
  "麦克风",
  "录音权限",
] as const;

const CLOUD_KEY_MARKERS = ["api key", "unauthorized", "401", "未配置", "missing"] as const;

const LOCK_ERROR_MARKERS = ["eperm", "ebusy", "eacces", "operation not permitted"] as const;

const NETWORK_ERROR_MARKERS = [
  "enotfound",
  "etimedout",
  "econnreset",
  "econnrefused",
  "fetch failed",
  "network",
  "socket",
  "failed to download",
  "aborted",
] as const;

function matchesAny(text: string, markers: readonly string[]): boolean {
  return markers.some((marker) => text.includes(marker));
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const mb = bytes / 1_000_000;
  if (mb >= 1000) return `${(mb / 1000).toFixed(2)} GB`;
  if (mb >= 100) return `${Math.round(mb)} MB`;
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1000))} KB`;
}

export function getModelDownloadPercent(model: LocalSpeechModel): number | null {
  if (model.status !== "downloading") return null;
  const total = model.totalBytes ?? model.downloadSizeBytes;
  const received = model.receivedBytes ?? 0;
  if (!total || total <= 0) return null;
  return Math.max(0, Math.min(100, Math.floor((received / total) * 100)));
}

export function extractModelIdsFromMessage(message: string): string[] {
  const match = message.match(/\(([a-z0-9._-]+(?:\s*,\s*[a-z0-9._-]+)*)\)/i);
  if (!match?.[1]) return [];
  return match[1]
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part !== "none");
}

function resolveModelLabel(modelId: string, models?: readonly LocalSpeechModel[]): string {
  const fromCatalog = models?.find((m) => m.id === modelId);
  if (fromCatalog) return fromCatalog.label;
  return KNOWN_MODEL_LABELS[modelId] ?? modelId;
}

export function supportsChinese(model: LocalSpeechModel): boolean {
  return model.languages.some((lang) => {
    const lower = lang.toLowerCase();
    return lower === "zh" || lower.startsWith("zh-") || lower === "yue";
  });
}

export function sortLocalSpeechModels(models: readonly LocalSpeechModel[]): LocalSpeechModel[] {
  return [...models].sort((a, b) => {
    const score = (m: LocalSpeechModel): number => {
      if (m.inUse) return 0;
      if (m.isDefault) return 1;
      if (m.status === "downloading" || m.status === "extracting") return 2;
      if (supportsChinese(m) && m.status === "installed") return 3;
      if (supportsChinese(m)) return 4;
      if (m.status === "installed") return 5;
      return 6;
    };
    const diff = score(a) - score(b);
    if (diff !== 0) return diff;
    return a.downloadSizeBytes - b.downloadSizeBytes;
  });
}

export function computeLocalSpeechDiskSummary(
  models: readonly LocalSpeechModel[],
): LocalSpeechDiskSummary {
  const installed = models.filter((m) => m.status === "installed");
  const unusedInstalledModels = installed.filter((m) => !m.inUse);
  const busyModels = models.filter((m) => m.status === "downloading" || m.status === "extracting");
  const failedModels = models.filter((m) => m.status === "failed");
  const activeSttModel =
    models.find((m) => m.kind === "stt" && m.inUse) ??
    models.find((m) => m.kind === "stt" && m.isDefault) ??
    null;
  const activeTtsModel =
    models.find((m) => m.kind === "tts" && m.inUse) ??
    models.find((m) => m.kind === "tts" && m.isDefault) ??
    null;

  return {
    installedCount: installed.length,
    installedBytes: installed.reduce((sum, m) => sum + m.downloadSizeBytes, 0),
    unusedInstalledModels,
    unusedBytes: unusedInstalledModels.reduce((sum, m) => sum + m.downloadSizeBytes, 0),
    busyModels,
    failedModels,
    activeSttModel,
    activeTtsModel,
  };
}

export function diagnoseLocalModelError(rawError: string): {
  summary: string;
  suggestion: string;
} {
  const lower = rawError.toLowerCase();
  if (matchesAny(lower, LOCK_ERROR_MARKERS)) {
    return {
      summary: "模型文件被系统或安全软件短暂占用",
      suggestion:
        "通常是 Windows Defender 正在扫描刚解压的模型文件，稍等几秒后点「重试下载」即可完成。",
    };
  }
  if (matchesAny(lower, NETWORK_ERROR_MARKERS)) {
    return {
      summary: "模型下载网络连接失败",
      suggestion:
        "模型安装包托管在 GitHub Releases，请检查网络或开启代理后点「重试下载」，也可先切换云端语音 API。",
    };
  }
  if (lower.includes("size mismatch") || lower.includes("sha256 mismatch")) {
    return {
      summary: "模型安装包不完整或校验未通过",
      suggestion: "上次下载中途断开导致压缩包损坏，点「重试下载」会自动清理残余并重新拉取。",
    };
  }
  if (lower.includes("enospc") || lower.includes("no space")) {
    return {
      summary: "本地磁盘空间不足",
      suggestion: "请清理至少 500 MB 磁盘空间（或在下方删除未使用的旧语音模型）后重试。",
    };
  }
  return {
    summary: "本地模型下载或解压异常",
    suggestion: "可点击「重试下载」重新安装，或先切换到云端语音 API 继续使用。",
  };
}

function buildBusyGuidance(model: LocalSpeechModel): VoiceIssueGuidance {
  if (model.status === "extracting") {
    return {
      kind: "extracting",
      severity: "info",
      title: `正在解压本地语音模型：${model.label}`,
      detail: "安装包已下载完成，正在校验并解压到本机目录，通常需要 5–15 秒。",
      suggestion: "首次安装完成后会永久缓存在本机，后续重启或更新软件无需重新下载。",
      bubbleText: `正在解压 ${model.label}，稍等几秒即可使用（点此查看）`,
      retryModelId: null,
      progressPercent: 99,
      canOpenVoiceSettings: true,
      canSwitchToCloud: true,
      canSwitchToLocal: false,
    };
  }

  const percent = getModelDownloadPercent(model);
  const totalBytes = model.totalBytes ?? model.downloadSizeBytes;
  const receivedBytes = model.receivedBytes ?? 0;
  const progressStr =
    percent !== null
      ? `${percent}%（${formatBytesCompact(receivedBytes)} / ${formatBytesCompact(totalBytes)}）`
      : `共 ${formatBytesCompact(model.downloadSizeBytes)}`;

  return {
    kind: "downloading",
    severity: "info",
    title:
      percent !== null
        ? `本地语音模型下载中（${percent}%）`
        : `正在后台下载本地语音模型：${model.label}`,
    detail: `${model.label} 当前进度 ${progressStr}。首次下载完成后将永久缓存在本机，更新软件不会重下。`,
    suggestion: "可点「语音引擎管理」查看实时进度，或先切换到云端语音 API 立即使用。",
    bubbleText:
      percent !== null
        ? `${model.label} 下载中 ${percent}%（点此查看进度）`
        : `正在下载 ${model.label}（点此查看进度）`,
    retryModelId: null,
    progressPercent: percent,
    canOpenVoiceSettings: true,
    canSwitchToCloud: true,
    canSwitchToLocal: false,
  };
}

function findRelevantModel(
  mentionedIds: readonly string[],
  models: readonly LocalSpeechModel[],
): LocalSpeechModel | null {
  if (mentionedIds.length > 0) {
    const matched = models.find((m) => mentionedIds.includes(m.id));
    if (matched) return matched;
  }
  return (
    models.find((m) => m.inUse && m.status !== "installed") ??
    models.find((m) => m.kind === "stt" && m.isDefault && m.status !== "installed") ??
    null
  );
}

function buildDownloadFailedGuidance(params: {
  raw: string;
  mentionedIds: readonly string[];
  models: readonly LocalSpeechModel[];
  targetModel: LocalSpeechModel | null;
}): VoiceIssueGuidance {
  const errorDetail = params.targetModel?.error || params.raw;
  const diagnosed = diagnoseLocalModelError(errorDetail);
  const retryModelId = params.targetModel?.id ?? params.mentionedIds[0] ?? "sense-voice-int8";
  const label = resolveModelLabel(retryModelId, params.models);
  return {
    kind: "download_failed",
    severity: "error",
    title: `本地语音模型下载失败（${label}）`,
    detail: diagnosed.summary,
    suggestion: diagnosed.suggestion,
    bubbleText: `${label} 下载失败：${diagnosed.summary}（点此重试）`,
    retryModelId,
    progressPercent: null,
    canOpenVoiceSettings: true,
    canSwitchToCloud: true,
    canSwitchToLocal: false,
  };
}

function diagnoseLocalModelState(params: {
  raw: string;
  lower: string;
  mentionedIds: readonly string[];
  models: readonly LocalSpeechModel[];
  targetModel: LocalSpeechModel | null;
}): VoiceIssueGuidance | null {
  const { raw, lower, mentionedIds, models, targetModel } = params;
  if (
    targetModel &&
    (targetModel.status === "downloading" || targetModel.status === "extracting")
  ) {
    return buildBusyGuidance(targetModel);
  }

  if (
    lower.includes("download in the background") ||
    lower.includes("model_download_in_progress")
  ) {
    const modelId = mentionedIds[0] ?? "sense-voice-int8";
    const label = resolveModelLabel(modelId, models);
    return {
      kind: "downloading",
      severity: "info",
      title: `正在后台下载本地语音模型：${label}`,
      detail: "首次启用或切换新语音模型时会自动下载一次并永久缓存于本机，更新软件不会重下。",
      suggestion: "可点击「语音引擎管理」查看实时下载百分比，或先切换云端语音 API。",
      bubbleText: `正在下载 ${label}，点此查看实时进度`,
      retryModelId: null,
      progressPercent: null,
      canOpenVoiceSettings: true,
      canSwitchToCloud: true,
      canSwitchToLocal: false,
    };
  }

  if (
    lower.includes("model download failed") ||
    lower.includes("model_download_failed") ||
    targetModel?.status === "failed"
  ) {
    return buildDownloadFailedGuidance({ raw, mentionedIds, models, targetModel });
  }

  if (lower.includes("missing local models") || lower.includes("models_missing")) {
    const modelId = mentionedIds[0] ?? targetModel?.id ?? "sense-voice-int8";
    const label = resolveModelLabel(modelId, models);
    return {
      kind: "models_missing",
      severity: "warning",
      title: `尚未安装本地语音模型：${label}`,
      detail: "离线语音识别需要先下载一次本地模型包（约 165 MB），下载后可完全离线使用。",
      suggestion: "点击「立即下载」开始安装，或前往「语音引擎管理」选择其他离线模型。",
      bubbleText: `尚未下载 ${label}，点此开始下载`,
      retryModelId: modelId,
      progressPercent: null,
      canOpenVoiceSettings: true,
      canSwitchToCloud: true,
      canSwitchToLocal: false,
    };
  }

  return null;
}

function diagnoseRuntimeError(params: {
  lower: string;
  mode?: "local_daemon" | "cloud_api" | "dictation" | "voice";
}): VoiceIssueGuidance | null {
  const { lower, mode } = params;
  if (matchesAny(lower, DISABLED_MARKERS)) {
    return {
      kind: "disabled",
      severity: "warning",
      title: "语音功能当前处于关闭状态",
      detail: "主机配置中未开启听写或语音模式。",
      suggestion: "请点击「语音引擎管理」将听写 / 语音模式开关打开。",
      bubbleText: "语音功能已关闭，点此去设置开启",
      retryModelId: null,
      progressPercent: null,
      canOpenVoiceSettings: true,
      canSwitchToCloud: false,
      canSwitchToLocal: false,
    };
  }

  if (matchesAny(lower, MIC_ERROR_MARKERS)) {
    return {
      kind: "mic_permission",
      severity: "error",
      title: "无法启动麦克风录音",
      detail: "系统或浏览器拒绝了麦克风权限，或当前未检测到可用录音设备。",
      suggestion: "请在系统隐私设置 / 浏览器地址栏允许麦克风权限，确认麦克风正常连接后再试。",
      bubbleText: "无法访问麦克风，请检查系统录音权限",
      retryModelId: null,
      progressPercent: null,
      canOpenVoiceSettings: false,
      canSwitchToCloud: false,
      canSwitchToLocal: false,
    };
  }

  if (mode === "cloud_api" && matchesAny(lower, CLOUD_KEY_MARKERS)) {
    return {
      kind: "cloud_key_missing",
      severity: "warning",
      title: "云端语音 API 尚未配置密钥",
      detail: "当前选择了云端语音识别，但尚未检测到可用的硅基流动或 OpenAI 兼容 API Key。",
      suggestion:
        "可在「大肥鱼设置」填入 STT API Key，或一键改用免 Key 的「本机离线 SenseVoice」。",
      bubbleText: "云端语音缺少 API Key，点此配置或改用本地离线",
      retryModelId: null,
      progressPercent: null,
      canOpenVoiceSettings: true,
      canSwitchToCloud: false,
      canSwitchToLocal: true,
    };
  }

  return null;
}

export function diagnoseVoiceIssue(input: {
  message?: string | null;
  models?: readonly LocalSpeechModel[];
  mode?: "local_daemon" | "cloud_api" | "dictation" | "voice";
  isConnected?: boolean;
}): VoiceIssueGuidance {
  const raw = (input.message ?? "").trim();
  const lower = raw.toLowerCase();
  const models = input.models ?? [];

  if (input.isConnected === false || lower.includes("disconnected") || lower.includes("未连接")) {
    return {
      kind: "disconnected",
      severity: "warning",
      title: "主机尚未连接",
      detail: "当前与本机后台服务的连接已断开，暂时无法启动语音识别。",
      suggestion: "请等待左下角主机状态恢复在线后再重试。",
      bubbleText: "主机未连接，等待重连后再试",
      retryModelId: null,
      progressPercent: null,
      canOpenVoiceSettings: false,
      canSwitchToCloud: false,
      canSwitchToLocal: false,
    };
  }

  const mentionedIds = extractModelIdsFromMessage(raw);
  const targetModel = findRelevantModel(mentionedIds, models);

  const localModelGuidance = diagnoseLocalModelState({
    raw,
    lower,
    mentionedIds,
    models,
    targetModel,
  });
  if (localModelGuidance) return localModelGuidance;

  const runtimeGuidance = diagnoseRuntimeError({ lower, mode: input.mode });
  if (runtimeGuidance) return runtimeGuidance;

  return {
    kind: "generic",
    severity: "error",
    title: "语音识别暂时不可用",
    detail: raw || "未能启动语音识别流程。",
    suggestion: "请打开「语音引擎管理」检查模型与引擎状态，或稍后重试。",
    bubbleText: raw ? `语音暂不可用：${raw.slice(0, 38)}` : "语音识别暂不可用，点此检查设置",
    retryModelId: targetModel && targetModel.status !== "installed" ? targetModel.id : null,
    progressPercent: null,
    canOpenVoiceSettings: true,
    canSwitchToCloud: input.mode === "local_daemon",
    canSwitchToLocal: input.mode === "cloud_api",
  };
}
