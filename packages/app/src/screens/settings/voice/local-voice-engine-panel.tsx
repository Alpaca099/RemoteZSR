import Check from "lucide-react-native/icons/check";
import CircleCheck from "lucide-react-native/icons/circle-check";
import Download from "lucide-react-native/icons/download";
import HardDrive from "lucide-react-native/icons/hard-drive";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Trash from "lucide-react-native/icons/trash";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type {
  LocalSpeechModel,
  SpeechSettings,
  SpeechSettingsPatch,
} from "@getpaseo/protocol/speech/rpc-schemas";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { StatusBadge } from "@/components/ui/status-badge";
import { useToast } from "@/contexts/toast-api-context";
import type { Theme } from "@/styles/theme";
import { confirmDialog } from "@/utils/confirm-dialog";
import {
  computeLocalSpeechDiskSummary,
  diagnoseLocalModelError,
  formatBytesCompact,
  getModelDownloadPercent,
  sortLocalSpeechModels,
  supportsChinese,
  type LocalSpeechDiskSummary,
} from "@/voice/voice-guidance";
import type { LocalSpeechModels } from "./use-local-speech-models";
import {
  buildSpeechSitePatch,
  formatLanguages,
  getSpeechSite,
  resolveLocalModel,
  speechSiteFieldPath,
  type SpeechModelKind,
} from "./voice-settings";

const ThemedHardDrive = withUnistyles(HardDrive);
const ThemedCircleCheck = withUnistyles(CircleCheck);
const ThemedTriangleAlert = withUnistyles(TriangleAlert);

const mutedIconColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const primaryIconColor = (theme: Theme) => ({ color: theme.colors.primary });
const dangerIconColor = (theme: Theme) => ({ color: theme.colors.destructive });

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const KIND_OPTIONS: { value: SpeechModelKind; label: string }[] = [
  { value: "stt", label: "语音识别 (STT)" },
  { value: "tts", label: "语音播报 (TTS)" },
];

function formatBusyHeading(model: LocalSpeechModel, percent: number | null): string {
  if (model.status === "extracting") return `正在解压本地模型：${model.label}`;
  if (percent !== null) return `正在下载 ${model.label} · ${percent}%`;
  return `正在后台下载 ${model.label}...`;
}

function formatInlineProgressText(model: LocalSpeechModel, percent: number | null): string {
  if (model.status === "extracting") return "正在校验并解压模型文件...";
  if (percent !== null) {
    const received = formatBytesCompact(model.receivedBytes ?? 0);
    const total = formatBytesCompact(model.totalBytes ?? model.downloadSizeBytes);
    return `正在下载 ${percent}% · ${received} / ${total}`;
  }
  return "正在连接下载源...";
}

function ProgressTrack({ percent }: { percent: number | null }) {
  const clamped = percent === null ? 24 : Math.max(4, Math.min(100, percent));
  const fillStyle = useMemo(
    () => [styles.progressFill, { width: `${clamped}%` as const }],
    [clamped],
  );
  return (
    <View style={styles.progressTrack}>
      <View style={fillStyle} />
    </View>
  );
}

function OverviewStatusBadge({ summary }: { summary: LocalSpeechDiskSummary }) {
  if (summary.busyModels.length > 0) {
    return <StatusBadge size="xs" label={`下载中 (${summary.busyModels.length})`} />;
  }
  if (summary.failedModels.length > 0) {
    return <StatusBadge size="xs" variant="error" label="存在下载失败" />;
  }
  if (summary.activeSttModel?.status === "installed") {
    return <StatusBadge size="xs" variant="success" label="离线语音已就绪" />;
  }
  return <StatusBadge size="xs" label="待下载" />;
}

function BusyModelBanner({ model }: { model: LocalSpeechModel }) {
  const percent = getModelDownloadPercent(model);
  const totalBytes = model.totalBytes ?? model.downloadSizeBytes;
  const receivedBytes = model.receivedBytes ?? 0;
  const detail =
    model.status === "extracting"
      ? "压缩包校验完成，正在解压模型文件，预计 5–15 秒后自动就绪。"
      : `已下载 ${formatBytesCompact(receivedBytes)} / ${formatBytesCompact(totalBytes)}。首次安装完成后永久缓存在本机，更新软件不会重下。`;

  return (
    <View style={styles.infoBanner}>
      <View style={styles.bannerHeader}>
        <LoadingSpinner size="small" color={styles.accentIcon.color} />
        <Text style={styles.bannerTitle}>{formatBusyHeading(model, percent)}</Text>
      </View>
      <ProgressTrack percent={model.status === "extracting" ? 99 : percent} />
      <Text style={styles.bannerBody}>{detail}</Text>
    </View>
  );
}

function FailedModelBanner({
  model,
  onRetry,
}: {
  model: LocalSpeechModel;
  onRetry: (modelId: string) => void;
}) {
  const diagnosed = diagnoseLocalModelError(model.error ?? "");
  const handleRetry = useCallback(() => onRetry(model.id), [model.id, onRetry]);

  return (
    <View style={styles.errorBanner}>
      <View style={styles.bannerHeader}>
        <ThemedTriangleAlert size={15} uniProps={dangerIconColor} />
        <Text style={styles.bannerTitle}>
          {model.label} 下载失败：{diagnosed.summary}
        </Text>
      </View>
      <Text style={styles.bannerBody}>{diagnosed.suggestion}</Text>
      {model.error ? (
        <Text style={styles.rawErrorText} numberOfLines={2}>
          技术详情：{model.error}
        </Text>
      ) : null}
      <View style={styles.bannerActions}>
        <Button size="sm" variant="default" leftIcon={RefreshCw} onPress={handleRetry}>
          重试下载
        </Button>
      </View>
    </View>
  );
}

function ModelBadges({ model, selected }: { model: LocalSpeechModel; selected: boolean }) {
  const isInstalled = model.status === "installed";
  const inUseOrSelected = model.inUse || selected;
  return (
    <>
      {inUseOrSelected ? <StatusBadge size="xs" variant="success" label="使用中" /> : null}
      {model.isDefault ? <StatusBadge size="xs" label="默认推荐" /> : null}
      {supportsChinese(model) ? <StatusBadge size="xs" label="支持中文" /> : null}
      {isInstalled && !inUseOrSelected ? (
        <StatusBadge size="xs" variant="success" label="已下载" />
      ) : null}
    </>
  );
}

function ModelActions({
  model,
  selected,
  selectionLocked,
  switchingId,
  onSelect,
  onDownload,
  onDelete,
}: {
  model: LocalSpeechModel;
  selected: boolean;
  selectionLocked: boolean;
  switchingId: string | null;
  onSelect: () => void;
  onDownload: () => void;
  onDelete: () => void;
}) {
  const isBusy = model.status === "downloading" || model.status === "extracting";
  const isInstalled = model.status === "installed";
  const isFailed = model.status === "failed";

  return (
    <View style={styles.modelActionRow}>
      {!selected && !selectionLocked ? (
        <Button
          size="sm"
          variant={isInstalled ? "default" : "secondary"}
          leftIcon={Check}
          loading={switchingId === model.id}
          onPress={onSelect}
        >
          {isInstalled ? "设为默认" : "切换并下载"}
        </Button>
      ) : null}

      {!isInstalled && !isBusy ? (
        <Button
          size="sm"
          variant={isFailed ? "default" : "outline"}
          leftIcon={isFailed ? RefreshCw : Download}
          onPress={onDownload}
        >
          {isFailed ? "重试下载" : "仅下载"}
        </Button>
      ) : null}

      {isInstalled && !model.inUse ? (
        <Button size="sm" variant="ghost" leftIcon={Trash} onPress={onDelete}>
          删除释放空间
        </Button>
      ) : null}
    </View>
  );
}

function ModelCardRow({
  model,
  selected,
  selectionLocked,
  switchingId,
  onSelectAsDefault,
  onDownload,
  onDelete,
}: {
  model: LocalSpeechModel;
  selected: boolean;
  selectionLocked: boolean;
  switchingId: string | null;
  onSelectAsDefault: (model: LocalSpeechModel) => void;
  onDownload: (modelId: string) => void;
  onDelete: (model: LocalSpeechModel) => void;
}) {
  const { t, i18n } = useTranslation();
  const isBusy = model.status === "downloading" || model.status === "extracting";
  const isFailed = model.status === "failed";
  const percent = getModelDownloadPercent(model);

  const languages = useMemo(
    () =>
      formatLanguages({
        languages: model.languages,
        locale: i18n.language,
        formatMore: (listed, count) =>
          t("settings.voice.models.moreLanguages", { languages: listed, count }),
      }),
    [i18n.language, model.languages, t],
  );

  const handleSelect = useCallback(() => onSelectAsDefault(model), [model, onSelectAsDefault]);
  const handleDownload = useCallback(() => onDownload(model.id), [model.id, onDownload]);
  const handleDelete = useCallback(() => onDelete(model), [model, onDelete]);
  const diagnosed = isFailed ? diagnoseLocalModelError(model.error ?? "") : null;

  return (
    <View style={[styles.modelRow, selected && styles.modelRowSelected]}>
      <View style={styles.modelTitleGroup}>
        <Text style={styles.modelTitle}>{model.label}</Text>
        <Text style={styles.sizeText}>({formatBytesCompact(model.downloadSizeBytes)})</Text>
        <ModelBadges model={model} selected={selected} />
      </View>

      {model.description ? <Text style={styles.modelDesc}>{model.description}</Text> : null}
      <Text style={styles.modelLangs} numberOfLines={1}>
        语言：{languages}
      </Text>

      {isBusy ? (
        <View style={styles.inlineProgressWrap}>
          <ProgressTrack percent={model.status === "extracting" ? 99 : percent} />
          <Text style={styles.inlineProgressText}>{formatInlineProgressText(model, percent)}</Text>
        </View>
      ) : null}

      {isFailed && diagnosed ? (
        <View style={styles.inlineErrorBox}>
          <Text style={styles.inlineErrorTitle}>原因：{diagnosed.summary}</Text>
          <Text style={styles.inlineErrorHint}>{diagnosed.suggestion}</Text>
        </View>
      ) : null}

      <ModelActions
        model={model}
        selected={selected}
        selectionLocked={selectionLocked}
        switchingId={switchingId}
        onSelect={handleSelect}
        onDownload={handleDownload}
        onDelete={handleDelete}
      />
    </View>
  );
}

function ModelsBody({
  error,
  isLoading,
  visibleModels,
  selectedModelId,
  selectionLocked,
  switchingId,
  onRefresh,
  onSelectAsDefault,
  onDownload,
  onDelete,
}: {
  error: Error | null;
  isLoading: boolean;
  visibleModels: LocalSpeechModel[];
  selectedModelId: string | null;
  selectionLocked: boolean;
  switchingId: string | null;
  onRefresh: () => void;
  onSelectAsDefault: (model: LocalSpeechModel) => void;
  onDownload: (modelId: string) => void;
  onDelete: (model: LocalSpeechModel) => void;
}) {
  if (error && visibleModels.length === 0) {
    return (
      <View style={styles.errorBanner}>
        <Text style={styles.bannerTitle}>无法读取本地语音模型列表</Text>
        <Text style={styles.bannerBody}>{error.message}</Text>
        <View style={styles.bannerActions}>
          <Button size="sm" variant="outline" leftIcon={RefreshCw} onPress={onRefresh}>
            重试加载
          </Button>
        </View>
      </View>
    );
  }
  if (isLoading && visibleModels.length === 0) {
    return (
      <View style={styles.loadingWrap}>
        <LoadingSpinner size="small" color={styles.mutedIcon.color} />
        <Text style={styles.metricText}>正在检查本机语音模型...</Text>
      </View>
    );
  }
  return (
    <View style={styles.modelList}>
      {visibleModels.map((entry) => (
        <ModelCardRow
          key={entry.id}
          model={entry}
          selected={entry.id === selectedModelId}
          selectionLocked={selectionLocked}
          switchingId={switchingId}
          onSelectAsDefault={onSelectAsDefault}
          onDownload={onDownload}
          onDelete={onDelete}
        />
      ))}
    </View>
  );
}

export function LocalVoiceEnginePanel({
  features,
  envOverrides,
  localModels,
  save,
}: {
  features: SpeechSettings;
  envOverrides: Record<string, string>;
  localModels: LocalSpeechModels;
  save: (patch: SpeechSettingsPatch) => Promise<unknown>;
}) {
  const toast = useToast();
  const [kind, setKind] = useState<SpeechModelKind>("stt");
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [cleaningUnused, setCleaningUnused] = useState(false);

  const { models, isLoading, error, refresh, download, remove } = localModels;
  const summary = useMemo(() => computeLocalSpeechDiskSummary(models), [models]);

  const activeSiteId = kind === "stt" ? "dictation.stt" : "voiceMode.tts";
  const activeSite = getSpeechSite(features, activeSiteId);
  const savedLocalModel = activeSite.provider === "local" ? activeSite.model : undefined;
  const selectedModelId =
    resolveLocalModel({ kind, model: savedLocalModel, localModels: models })?.id ?? null;
  const selectionLocked = Boolean(
    envOverrides[speechSiteFieldPath(activeSiteId, "model")] ||
    envOverrides[speechSiteFieldPath(activeSiteId, "provider")],
  );

  const visibleModels = useMemo(
    () => sortLocalSpeechModels(models.filter((entry) => entry.kind === kind)),
    [kind, models],
  );

  const handleDownload = useCallback(
    (modelId: string) => {
      void (async () => {
        try {
          await download(modelId);
        } catch (err: unknown) {
          toast.error(`触发下载失败：${errorMessage(err)}`);
        }
      })();
    },
    [download, toast],
  );

  const handleSelectAsDefault = useCallback(
    (model: LocalSpeechModel) => {
      setSwitchingId(model.id);
      const patch: SpeechSettingsPatch =
        model.kind === "stt"
          ? {
              dictation: { stt: { provider: "local", model: model.id } },
              ...(features.voiceMode.stt.provider === "local"
                ? { voiceMode: { stt: { provider: "local", model: model.id } } }
                : {}),
            }
          : buildSpeechSitePatch("voiceMode.tts", { provider: "local", model: model.id });

      void (async () => {
        try {
          await save(patch);
          if (model.status !== "installed" && model.status !== "downloading") {
            await download(model.id).catch(() => undefined);
          }
          toast.show(
            model.status === "installed"
              ? `已切换本地语音引擎为 ${model.label}`
              : `已切换为 ${model.label}，正在后台下载模型`,
            { variant: "success", durationMs: 3000 },
          );
        } catch (err: unknown) {
          toast.error(`切换模型失败：${errorMessage(err)}`);
        } finally {
          setSwitchingId(null);
        }
      })();
    },
    [download, features.voiceMode.stt.provider, save, toast],
  );

  const handleDelete = useCallback(
    (model: LocalSpeechModel) => {
      void (async () => {
        try {
          const confirmed = await confirmDialog({
            title: `删除本地模型「${model.label}」？`,
            message: `将释放约 ${formatBytesCompact(model.downloadSizeBytes)} 磁盘空间。之后随时可以重新下载。`,
            confirmLabel: "删除",
            destructive: true,
          });
          if (!confirmed) return;
          await remove(model.id);
          toast.show(`已删除 ${model.label}，释放 ${formatBytesCompact(model.downloadSizeBytes)}`, {
            variant: "success",
          });
        } catch (err: unknown) {
          toast.error(`删除失败：${errorMessage(err)}`);
        }
      })();
    },
    [remove, toast],
  );

  const handleCleanUnused = useCallback(() => {
    const unused = summary.unusedInstalledModels;
    if (unused.length === 0) return;
    void (async () => {
      try {
        const confirmed = await confirmDialog({
          title: `清理 ${unused.length} 个未使用的语音模型？`,
          message: `将删除 ${unused.map((m) => m.label).join("、")}，预计释放 ${formatBytesCompact(summary.unusedBytes)} 空间。正在使用的模型不受影响。`,
          confirmLabel: "确认清理",
          destructive: true,
        });
        if (!confirmed) return;
        setCleaningUnused(true);
        for (const entry of unused) {
          await remove(entry.id);
        }
        toast.show(`已清理完成，释放 ${formatBytesCompact(summary.unusedBytes)}`, {
          variant: "success",
        });
      } catch (err: unknown) {
        toast.error(`清理失败：${errorMessage(err)}`);
      } finally {
        setCleaningUnused(false);
      }
    })();
  }, [remove, summary.unusedBytes, summary.unusedInstalledModels, toast]);

  const handleKindChange = useCallback((next: SpeechModelKind) => {
    setKind(next);
  }, []);

  const overviewBadge = useMemo(
    () => (
      <View style={styles.overviewAccessory}>
        <ThemedHardDrive size={14} uniProps={mutedIconColor} />
        <OverviewStatusBadge summary={summary} />
      </View>
    ),
    [summary],
  );

  return (
    <SettingsSection
      title="本地离线语音引擎管理"
      info="本地离线语音模型首次下载后会永久缓存在本机，重启或更新软件都不会重复下载；默认已启用支持中英混说的 SenseVoice。"
      testID="voice-local-engine-manager"
    >
      <SettingsCard>
        <SettingsRow
          label="本机模型状态与缓存"
          labelAccessory={overviewBadge}
          hint={`主力识别：${summary.activeSttModel?.label ?? "SenseVoice (中英多语)"} · 已缓存 ${summary.installedCount} 个模型（${formatBytesCompact(summary.installedBytes)}）`}
        >
          <Button size="sm" variant="ghost" leftIcon={RefreshCw} onPress={refresh}>
            刷新
          </Button>
        </SettingsRow>

        <View style={styles.overviewBlock}>
          <View style={styles.metricsRow}>
            <View style={styles.metricPill}>
              <ThemedCircleCheck size={13} uniProps={primaryIconColor} />
              <Text style={styles.metricText}>首次下载后永久缓存，更新软件不重下</Text>
            </View>
          </View>

          {summary.busyModels.map((model) => (
            <BusyModelBanner key={model.id} model={model} />
          ))}

          {summary.failedModels.map((model) => (
            <FailedModelBanner key={model.id} model={model} onRetry={handleDownload} />
          ))}

          {summary.unusedInstalledModels.length > 0 ? (
            <View style={styles.unusedHintBox}>
              <Text style={styles.unusedHintText}>
                检测到 {summary.unusedInstalledModels.length} 个未使用的历史模型（占用{" "}
                {formatBytesCompact(summary.unusedBytes)}），可一键清理释放磁盘空间。
              </Text>
              <View style={styles.bannerActions}>
                <Button
                  size="sm"
                  variant="outline"
                  leftIcon={Trash}
                  loading={cleaningUnused}
                  onPress={handleCleanUnused}
                >
                  清理未用模型
                </Button>
              </View>
            </View>
          ) : null}

          <View style={styles.filterRow}>
            <SegmentedControl<SpeechModelKind>
              options={KIND_OPTIONS}
              value={kind}
              onValueChange={handleKindChange}
            />
          </View>
        </View>

        <ModelsBody
          error={error}
          isLoading={isLoading}
          visibleModels={visibleModels}
          selectedModelId={selectedModelId}
          selectionLocked={selectionLocked}
          switchingId={switchingId}
          onRefresh={refresh}
          onSelectAsDefault={handleSelectAsDefault}
          onDownload={handleDownload}
          onDelete={handleDelete}
        />
      </SettingsCard>
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  overviewAccessory: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  overviewBlock: {
    padding: theme.spacing[3.5],
    gap: theme.spacing[2],
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
  },
  metricsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  metricPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
  },
  metricText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  infoBanner: {
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface2,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
    gap: theme.spacing[2],
  },
  errorBanner: {
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface2,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.destructive,
    gap: theme.spacing[2],
  },
  bannerHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  bannerTitle: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  bannerBody: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
  },
  rawErrorText: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
    lineHeight: 16,
  },
  bannerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    marginTop: theme.spacing[1],
  },
  unusedHintBox: {
    padding: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
    gap: theme.spacing[1.5],
  },
  unusedHintText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
  },
  filterRow: {
    marginTop: theme.spacing[1],
  },
  loadingWrap: {
    padding: theme.spacing[4],
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[2],
  },
  modelList: {
    padding: theme.spacing[3],
    gap: theme.spacing[2],
  },
  modelRow: {
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    gap: theme.spacing[1.5],
  },
  modelRowSelected: {
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.surface2,
  },
  modelTitleGroup: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[1.5],
  },
  modelTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
  },
  sizeText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  modelDesc: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
  },
  modelLangs: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  inlineProgressWrap: {
    marginTop: theme.spacing[1],
    gap: theme.spacing[1],
  },
  progressTrack: {
    height: 6,
    width: "100%",
    borderRadius: 999,
    backgroundColor: theme.colors.surface3,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: 999,
    backgroundColor: theme.colors.accent,
  },
  inlineProgressText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  inlineErrorBox: {
    marginTop: theme.spacing[1],
    padding: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.destructive,
    gap: theme.spacing[1],
  },
  inlineErrorTitle: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  inlineErrorHint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 16,
  },
  modelActionRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[2],
    marginTop: theme.spacing[1],
  },
  accentIcon: {
    color: theme.colors.accent,
  },
  mutedIcon: {
    color: theme.colors.foregroundMuted,
  },
}));
