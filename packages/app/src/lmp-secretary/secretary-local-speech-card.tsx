import Check from "lucide-react-native/icons/check";
import Cpu from "lucide-react-native/icons/cpu";
import Download from "lucide-react-native/icons/download";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Settings from "lucide-react-native/icons/settings";
import Trash from "lucide-react-native/icons/trash";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import { useCallback, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { LocalSpeechModel } from "@getpaseo/protocol/speech/rpc-schemas";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import type { LocalSpeechModels } from "@/screens/settings/voice/use-local-speech-models";
import { confirmDialog } from "@/utils/confirm-dialog";
import {
  computeLocalSpeechDiskSummary,
  diagnoseLocalModelError,
  formatBytesCompact,
  getModelDownloadPercent,
  sortLocalSpeechModels,
  supportsChinese,
} from "@/voice/voice-guidance";
import { SECRETARY_COLORS, secretaryStyles } from "./secretary-styles";

function formatBusyModelText(model: LocalSpeechModel, percent: number | null): string {
  if (model.status === "extracting") return "正在解压模型...";
  if (percent !== null) {
    const received = formatBytesCompact(model.receivedBytes ?? 0);
    const total = formatBytesCompact(model.totalBytes ?? model.downloadSizeBytes);
    return `下载中 ${percent}%（${received} / ${total}）`;
  }
  return "正在连接下载源...";
}

function formatSwitchLabel(isSwitching: boolean, isInstalled: boolean): string {
  if (isSwitching) return "切换中...";
  if (isInstalled) return "设为默认";
  return "切换并下载";
}

function ModelStateBadges({ model }: { model: LocalSpeechModel }) {
  const isInstalled = model.status === "installed";
  return (
    <>
      {model.inUse ? (
        <View style={localStyles.badgeSuccess}>
          <Text style={localStyles.badgeSuccessText}>使用中</Text>
        </View>
      ) : null}
      {!model.inUse && isInstalled ? (
        <View style={localStyles.badgeNeutral}>
          <Text style={localStyles.badgeNeutralText}>已缓存</Text>
        </View>
      ) : null}
      {supportsChinese(model) ? (
        <View style={localStyles.badgeAccent}>
          <Text style={localStyles.badgeAccentText}>中文</Text>
        </View>
      ) : null}
    </>
  );
}

function ActiveStatusBadge({
  activeStt,
  activePercent,
}: {
  activeStt: LocalSpeechModel | null;
  activePercent: number | null;
}) {
  if (activeStt?.status === "extracting") {
    return (
      <View style={localStyles.badgeAccent}>
        <Text style={localStyles.badgeAccentText}>解压中</Text>
      </View>
    );
  }
  if (activeStt?.status === "downloading") {
    const label = activePercent !== null ? `下载中 ${activePercent}%` : "下载中";
    return (
      <View style={localStyles.badgeAccent}>
        <Text style={localStyles.badgeAccentText}>{label}</Text>
      </View>
    );
  }
  if (activeStt?.status === "failed") {
    return (
      <View style={localStyles.badgeDanger}>
        <Text style={localStyles.badgeDangerText}>下载失败</Text>
      </View>
    );
  }
  if (activeStt?.status === "installed") {
    return (
      <View style={localStyles.badgeSuccess}>
        <Text style={localStyles.badgeSuccessText}>已就绪</Text>
      </View>
    );
  }
  return (
    <View style={localStyles.badgeNeutral}>
      <Text style={localStyles.badgeNeutralText}>未下载</Text>
    </View>
  );
}

function CompactModelRow({
  model,
  switchingId,
  onSelect,
  onDownload,
  onDelete,
}: {
  model: LocalSpeechModel;
  switchingId: string | null;
  onSelect: (model: LocalSpeechModel) => void;
  onDownload: (modelId: string) => void;
  onDelete: (model: LocalSpeechModel) => void;
}) {
  const isBusy = model.status === "downloading" || model.status === "extracting";
  const isInstalled = model.status === "installed";
  const isFailed = model.status === "failed";
  const percent = getModelDownloadPercent(model);
  const diagnosed = isFailed ? diagnoseLocalModelError(model.error ?? "") : null;

  const handleSelect = useCallback(() => onSelect(model), [model, onSelect]);
  const handleDownload = useCallback(() => onDownload(model.id), [model.id, onDownload]);
  const handleDelete = useCallback(() => onDelete(model), [model, onDelete]);

  const progressWidth = model.status === "extracting" ? 99 : Math.max(4, percent ?? 16);
  const progressFillStyle = useMemo(
    () => [localStyles.progressFill, { width: `${progressWidth}%` as const }],
    [progressWidth],
  );

  return (
    <View style={[localStyles.modelItem, model.inUse && localStyles.modelItemActive]}>
      <View style={secretaryStyles.rowBetween}>
        <View style={localStyles.titleWrap}>
          <Text style={localStyles.modelName} numberOfLines={1}>
            {model.label}
          </Text>
          <ModelStateBadges model={model} />
        </View>
        <Text style={localStyles.sizeText}>{formatBytesCompact(model.downloadSizeBytes)}</Text>
      </View>

      {isBusy ? (
        <View style={localStyles.progressWrap}>
          <View style={localStyles.progressTrack}>
            <View style={progressFillStyle} />
          </View>
          <Text style={localStyles.progressText}>{formatBusyModelText(model, percent)}</Text>
        </View>
      ) : null}

      {isFailed && diagnosed ? (
        <View style={localStyles.errorInline}>
          <Text style={localStyles.errorInlineTitle}>失败：{diagnosed.summary}</Text>
          <Text style={localStyles.errorInlineHint}>{diagnosed.suggestion}</Text>
        </View>
      ) : null}

      <View style={secretaryStyles.rowWrap}>
        {!model.inUse ? (
          <PressHighlight
            onPress={handleSelect}
            disabled={switchingId === model.id}
            style={secretaryStyles.chipActive}
          >
            <View style={secretaryStyles.rowGap}>
              <Check size={11} color={SECRETARY_COLORS.accentBright} />
              <Text style={secretaryStyles.chipTextActive}>
                {formatSwitchLabel(switchingId === model.id, isInstalled)}
              </Text>
            </View>
          </PressHighlight>
        ) : null}

        {!isInstalled && !isBusy ? (
          <PressHighlight onPress={handleDownload} style={secretaryStyles.chip}>
            <View style={secretaryStyles.rowGap}>
              {isFailed ? (
                <RefreshCw size={11} color={SECRETARY_COLORS.accentBright} />
              ) : (
                <Download size={11} color={SECRETARY_COLORS.textSecondary} />
              )}
              <Text style={secretaryStyles.chipText}>{isFailed ? "重试下载" : "下载"}</Text>
            </View>
          </PressHighlight>
        ) : null}

        {isInstalled && !model.inUse ? (
          <PressHighlight onPress={handleDelete} style={secretaryStyles.dangerBtn}>
            <Trash size={11} color={SECRETARY_COLORS.danger} />
            <Text style={secretaryStyles.dangerBtnText}>删除</Text>
          </PressHighlight>
        ) : null}
      </View>
    </View>
  );
}

function ActiveProgressBlock({
  activeStt,
  activePercent,
}: {
  activeStt: LocalSpeechModel;
  activePercent: number | null;
}) {
  const width = activeStt.status === "extracting" ? 99 : Math.max(4, activePercent ?? 18);
  const progressStyle = useMemo(
    () => [localStyles.progressFill, { width: `${width}%` as const }],
    [width],
  );
  const progressText =
    activeStt.status === "extracting"
      ? "安装包已下载完成，正在校验并解压到本机目录..."
      : `正在下载 ${formatBytesCompact(activeStt.receivedBytes ?? 0)} / ${formatBytesCompact(activeStt.totalBytes ?? activeStt.downloadSizeBytes)}`;

  return (
    <View style={localStyles.progressWrap}>
      <View style={localStyles.progressTrack}>
        <View style={progressStyle} />
      </View>
      <Text style={localStyles.progressText}>{progressText}</Text>
    </View>
  );
}

export function SecretaryLocalSpeechCard({
  serverId,
  localModels,
  onOpenVoiceSettings,
  onToast,
}: {
  serverId: string | null;
  localModels: LocalSpeechModels;
  onOpenVoiceSettings: () => void;
  onToast: (msg: string) => void;
}) {
  const { patchConfig } = useDaemonConfig(serverId ?? "");
  const [expanded, setExpanded] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);

  const summary = useMemo(
    () => computeLocalSpeechDiskSummary(localModels.models),
    [localModels.models],
  );
  const sttModels = useMemo(() => {
    const allStt = sortLocalSpeechModels(localModels.models.filter((m) => m.kind === "stt"));
    return allStt.filter(
      (m) => m.inUse || m.isDefault || supportsChinese(m) || m.status === "installed",
    );
  }, [localModels.models]);

  const activeStt = summary.activeSttModel;
  const activeBusy =
    activeStt !== null && (activeStt.status === "downloading" || activeStt.status === "extracting");
  const activeFailed = activeStt?.status === "failed";
  const activePercent = activeStt ? getModelDownloadPercent(activeStt) : null;
  const activeDiagnosed = activeFailed ? diagnoseLocalModelError(activeStt.error ?? "") : null;

  const toggleExpanded = useCallback(() => setExpanded((prev) => !prev), []);

  const handleDownload = useCallback(
    (modelId: string) => {
      void (async () => {
        try {
          await localModels.download(modelId);
          onToast("已开始下载本地语音模型");
        } catch (err: unknown) {
          onToast(`触发下载失败：${err instanceof Error ? err.message : String(err)}`);
        }
      })();
    },
    [localModels, onToast],
  );

  const handleRetryActive = useCallback(() => {
    if (!activeStt) return;
    handleDownload(activeStt.id);
  }, [activeStt, handleDownload]);

  const handleSelectModel = useCallback(
    (model: LocalSpeechModel) => {
      if (!serverId) return;
      setSwitchingId(model.id);
      void (async () => {
        try {
          await patchConfig({
            features: {
              dictation: { stt: { provider: "local", model: model.id } },
            },
          });
          if (model.status !== "installed" && model.status !== "downloading") {
            await localModels.download(model.id).catch(() => undefined);
          }
          localModels.refresh();
          onToast(
            model.status === "installed"
              ? `已切到本机模型：${model.label}`
              : `已切到 ${model.label}，正在后台下载`,
          );
        } catch (err: unknown) {
          onToast(`切换失败：${err instanceof Error ? err.message : String(err)}`);
        } finally {
          setSwitchingId(null);
        }
      })();
    },
    [localModels, onToast, patchConfig, serverId],
  );

  const handleDeleteModel = useCallback(
    (model: LocalSpeechModel) => {
      void (async () => {
        try {
          const ok = await confirmDialog({
            title: `删除模型「${model.label}」？`,
            message: `将释放约 ${formatBytesCompact(model.downloadSizeBytes)} 磁盘空间。`,
            confirmLabel: "删除",
            destructive: true,
          });
          if (!ok) return;
          await localModels.remove(model.id);
          onToast(`已删除 ${model.label}`);
        } catch (err: unknown) {
          onToast(`删除失败：${err instanceof Error ? err.message : String(err)}`);
        }
      })();
    },
    [localModels, onToast],
  );

  return (
    <View style={localStyles.panel}>
      <View style={secretaryStyles.rowBetween}>
        <View style={secretaryStyles.rowGap}>
          <Cpu size={13} color={SECRETARY_COLORS.accentBright} />
          <Text style={localStyles.panelTitle}>本机离线语音引擎</Text>
          <ActiveStatusBadge activeStt={activeStt} activePercent={activePercent} />
        </View>

        <PressHighlight onPress={localModels.refresh} style={secretaryStyles.iconBtn}>
          <RefreshCw size={12} color={SECRETARY_COLORS.textSecondary} />
        </PressHighlight>
      </View>

      <Text style={secretaryStyles.sectionHint}>
        当前模型：{activeStt?.label ?? "SenseVoice (中英多语)"} · 本机已缓存{" "}
        {summary.installedCount} 个（{formatBytesCompact(summary.installedBytes)}
        ）。首次下载后永久缓存，更新软件不会重下。
      </Text>

      {activeBusy ? (
        <ActiveProgressBlock activeStt={activeStt} activePercent={activePercent} />
      ) : null}

      {activeFailed && activeDiagnosed ? (
        <View style={localStyles.errorInline}>
          <View style={secretaryStyles.rowGap}>
            <TriangleAlert size={12} color={SECRETARY_COLORS.danger} />
            <Text style={localStyles.errorInlineTitle}>{activeDiagnosed.summary}</Text>
          </View>
          <Text style={localStyles.errorInlineHint}>{activeDiagnosed.suggestion}</Text>
          <PressHighlight onPress={handleRetryActive} style={secretaryStyles.primaryBtn}>
            <RefreshCw size={12} color="#15110F" />
            <Text style={secretaryStyles.primaryBtnText}>立即重试下载</Text>
          </PressHighlight>
        </View>
      ) : null}

      <View style={secretaryStyles.rowWrap}>
        <PressHighlight onPress={toggleExpanded} style={secretaryStyles.secondaryBtn}>
          <Text style={secretaryStyles.secondaryBtnText}>
            {expanded ? "收起本地模型列表" : `管理/切换模型 (${sttModels.length})`}
          </Text>
        </PressHighlight>

        <PressHighlight onPress={onOpenVoiceSettings} style={secretaryStyles.secondaryBtn}>
          <Settings size={12} color={SECRETARY_COLORS.accentBright} />
          <Text style={secretaryStyles.secondaryBtnText}>完整语音引擎管理</Text>
        </PressHighlight>
      </View>

      {expanded ? (
        <View style={localStyles.modelList}>
          {sttModels.map((entry) => (
            <CompactModelRow
              key={entry.id}
              model={entry}
              switchingId={switchingId}
              onSelect={handleSelectModel}
              onDownload={handleDownload}
              onDelete={handleDeleteModel}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const localStyles = StyleSheet.create({
  panel: {
    marginTop: 4,
    padding: 10,
    borderRadius: 10,
    backgroundColor: SECRETARY_COLORS.bgElevated,
    borderWidth: 1,
    borderColor: SECRETARY_COLORS.border,
    gap: 7,
  },
  panelTitle: {
    color: SECRETARY_COLORS.textPrimary,
    fontSize: 12,
    fontWeight: "700",
  },
  titleWrap: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 5,
  },
  modelName: {
    color: SECRETARY_COLORS.textPrimary,
    fontSize: 12,
    fontWeight: "600",
  },
  sizeText: {
    color: SECRETARY_COLORS.textMuted,
    fontSize: 11,
  },
  badgeSuccess: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 999,
    backgroundColor: SECRETARY_COLORS.successSoft,
  },
  badgeSuccessText: {
    color: SECRETARY_COLORS.success,
    fontSize: 10,
    fontWeight: "700",
  },
  badgeAccent: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 999,
    backgroundColor: SECRETARY_COLORS.accentSoft,
  },
  badgeAccentText: {
    color: SECRETARY_COLORS.accentBright,
    fontSize: 10,
    fontWeight: "700",
  },
  badgeDanger: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 999,
    backgroundColor: SECRETARY_COLORS.dangerSoft,
  },
  badgeDangerText: {
    color: SECRETARY_COLORS.danger,
    fontSize: 10,
    fontWeight: "700",
  },
  badgeNeutral: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 999,
    backgroundColor: SECRETARY_COLORS.bgCard,
    borderWidth: 1,
    borderColor: SECRETARY_COLORS.border,
  },
  badgeNeutralText: {
    color: SECRETARY_COLORS.textMuted,
    fontSize: 10,
    fontWeight: "600",
  },
  progressWrap: {
    gap: 4,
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
  progressText: {
    color: SECRETARY_COLORS.accentBright,
    fontSize: 11,
  },
  errorInline: {
    padding: 8,
    borderRadius: 8,
    backgroundColor: SECRETARY_COLORS.dangerSoft,
    borderWidth: 1,
    borderColor: "rgba(224, 93, 93, 0.35)",
    gap: 5,
  },
  errorInlineTitle: {
    color: SECRETARY_COLORS.danger,
    fontSize: 11,
    fontWeight: "700",
  },
  errorInlineHint: {
    color: SECRETARY_COLORS.textSecondary,
    fontSize: 11,
    lineHeight: 16,
  },
  modelList: {
    gap: 7,
    marginTop: 2,
  },
  modelItem: {
    padding: 8,
    borderRadius: 8,
    backgroundColor: SECRETARY_COLORS.bgCard,
    borderWidth: 1,
    borderColor: SECRETARY_COLORS.border,
    gap: 6,
  },
  modelItemActive: {
    borderColor: SECRETARY_COLORS.borderAccent,
  },
});
