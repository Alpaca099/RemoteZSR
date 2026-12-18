import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import {
  CN_HUB_DIRECT_TARGET,
  supportsCnHubGateway,
  useCnHubRouteModels,
  type CnHubRouteModel,
} from "@/provider-selection/cn-hub-routes";
import { filterSelectableModels } from "@/provider-selection/model-catalog";
import { SECRETARY_COLORS, secretaryStyles } from "./secretary-styles";
import type { SecretaryConfigView, SecretaryProviderOption } from "./types";

export interface SecretaryModelPickerProps {
  serverId: string | null;
  config: SecretaryConfigView;
  activeProvider: string;
  availableProviders: SecretaryProviderOption[];
  onSaveModelChoice: (patch: {
    provider?: string;
    routeTarget?: string;
    model?: string;
  }) => Promise<{ ok: boolean; message: string }>;
  onResetSession: () => Promise<{ ok: boolean; message: string }>;
  onOpenHubSurface: (surfaceId: "engines" | "routes") => void;
  onToast: (msg: string) => void;
}

function formatProviderChipSuffix(provider: SecretaryProviderOption): string {
  if (!provider.installed) return " (未装)";
  if (provider.authStatus === "logged_in") return " · 已登录";
  if (provider.authStatus === "logged_out") return " · 未登录";
  return "";
}

function ProviderChoiceChip({
  provider,
  active,
  onSelect,
}: {
  provider: SecretaryProviderOption;
  active: boolean;
  onSelect: (provider: SecretaryProviderOption) => void;
}) {
  const handlePress = useCallback(() => {
    onSelect(provider);
  }, [onSelect, provider]);

  return (
    <PressHighlight
      onPress={handlePress}
      style={active ? secretaryStyles.chipActive : secretaryStyles.chip}
    >
      <Text style={active ? secretaryStyles.chipTextActive : secretaryStyles.chipText}>
        {provider.name}
        {formatProviderChipSuffix(provider)}
      </Text>
    </PressHighlight>
  );
}

function RouteModelChoiceChip({
  routeModel,
  active,
  onSelect,
}: {
  routeModel: CnHubRouteModel;
  active: boolean;
  onSelect: (value: string) => void;
}) {
  const handlePress = useCallback(() => {
    onSelect(routeModel.value);
  }, [onSelect, routeModel.value]);

  const tag = routeModel.sourceCategory === "relay" ? "第三方中转站" : "其他厂商";
  return (
    <PressHighlight
      onPress={handlePress}
      style={active ? secretaryStyles.chipActive : secretaryStyles.chip}
    >
      <Text style={active ? secretaryStyles.chipTextActive : secretaryStyles.chipText}>
        {routeModel.modelId} · {routeModel.routeName}（{tag}）
      </Text>
    </PressHighlight>
  );
}

function OfficialModelChoiceChip({
  modelId,
  label,
  active,
  onSelect,
}: {
  modelId: string;
  label: string;
  active: boolean;
  onSelect: (modelId: string) => void;
}) {
  const handlePress = useCallback(() => {
    onSelect(modelId);
  }, [modelId, onSelect]);

  return (
    <PressHighlight
      onPress={handlePress}
      style={active ? secretaryStyles.chipActive : secretaryStyles.chip}
    >
      <Text style={active ? secretaryStyles.chipTextActive : secretaryStyles.chipText}>
        {label}（官方订阅）
      </Text>
    </PressHighlight>
  );
}

export function SecretaryModelPicker(props: SecretaryModelPickerProps) {
  const {
    serverId,
    config,
    activeProvider,
    availableProviders,
    onSaveModelChoice,
    onResetSession,
    onOpenHubSurface,
    onToast,
  } = props;

  const { routeModels } = useCnHubRouteModels(serverId);
  const { entries: snapshotEntries } = useProvidersSnapshot(serverId ?? "");

  const effectiveProvider = config.provider || activeProvider || "codex";
  const selectedProviderMeta = availableProviders.find((p) => p.id === effectiveProvider);
  const canUseGateway =
    selectedProviderMeta?.supportsGatewayEnv ?? supportsCnHubGateway(effectiveProvider);

  const officialModels = useMemo(() => {
    const entry = snapshotEntries?.find((item) => item.provider === effectiveProvider);
    return filterSelectableModels(entry?.models ?? null) ?? [];
  }, [effectiveProvider, snapshotEntries]);

  const vendorRoutes = useMemo(
    () => routeModels.filter((r) => r.sourceCategory !== "relay"),
    [routeModels],
  );
  const relayRoutes = useMemo(
    () => routeModels.filter((r) => r.sourceCategory === "relay"),
    [routeModels],
  );

  const applyChoice = useCallback(
    async (patch: { provider?: string; routeTarget?: string; model?: string }) => {
      const res = await onSaveModelChoice(patch);
      onToast(res.message || "已更新大肥鱼 CLI / 模型");
    },
    [onSaveModelChoice, onToast],
  );

  const handleSelectProvider = useCallback(
    (prov: SecretaryProviderOption) => {
      const nextPatch: { provider: string; routeTarget?: string; model?: string } = {
        provider: prov.id,
        model: "",
      };
      if (!prov.supportsGatewayEnv) {
        nextPatch.routeTarget = CN_HUB_DIRECT_TARGET;
      }
      void applyChoice(nextPatch);
    },
    [applyChoice],
  );

  const handleSelectAuto = useCallback(() => {
    void applyChoice({ routeTarget: "auto", model: "" });
  }, [applyChoice]);

  const handleSelectRoute = useCallback(
    (routeValue: string) => {
      void applyChoice({ routeTarget: routeValue, model: "" });
    },
    [applyChoice],
  );

  const handleSelectOfficial = useCallback(
    (modelId: string) => {
      void applyChoice({ routeTarget: CN_HUB_DIRECT_TARGET, model: modelId });
    },
    [applyChoice],
  );

  const handleReset = useCallback(() => {
    void (async () => {
      const res = await onResetSession();
      onToast(res.message || "已重置对话上下文");
    })();
  }, [onResetSession, onToast]);

  const handleOpenEngines = useCallback(() => {
    onOpenHubSurface("engines");
  }, [onOpenHubSurface]);

  const handleOpenRoutes = useCallback(() => {
    onOpenHubSurface("routes");
  }, [onOpenHubSurface]);

  const isDirectSelected = !canUseGateway || config.routeTarget === CN_HUB_DIRECT_TARGET;
  const isAutoSelected = canUseGateway && (config.routeTarget === "auto" || !config.routeTarget);

  return (
    <View style={secretaryStyles.sectionCard}>
      <View style={secretaryStyles.sectionTitleRow}>
        <Text style={secretaryStyles.sectionTitle}>CLI 引擎与模型选择</Text>
        <View style={secretaryStyles.rowGap}>
          <PressHighlight onPress={handleOpenEngines} style={secretaryStyles.secondaryBtn}>
            <Text style={secretaryStyles.secondaryBtnText}>CLI 引擎</Text>
            <ArrowUpRight size={11} color={SECRETARY_COLORS.accentBright} />
          </PressHighlight>
          <PressHighlight onPress={handleOpenRoutes} style={secretaryStyles.secondaryBtn}>
            <Text style={secretaryStyles.secondaryBtnText}>API 路由</Text>
            <ArrowUpRight size={11} color={SECRETARY_COLORS.accentBright} />
          </PressHighlight>
        </View>
      </View>

      <Text style={secretaryStyles.fieldLabel}>1. 选择底层 CLI 引擎</Text>
      <View style={secretaryStyles.rowWrap}>
        {availableProviders.map((prov) => (
          <ProviderChoiceChip
            key={prov.id}
            provider={prov}
            active={effectiveProvider === prov.id}
            onSelect={handleSelectProvider}
          />
        ))}
      </View>

      <Text style={secretaryStyles.fieldLabel}>2. 选择模型 / API 线路</Text>
      {canUseGateway ? (
        <View style={secretaryStyles.rowWrap}>
          <PressHighlight
            onPress={handleSelectAuto}
            style={isAutoSelected ? secretaryStyles.chipActive : secretaryStyles.chip}
          >
            <Text
              style={isAutoSelected ? secretaryStyles.chipTextActive : secretaryStyles.chipText}
            >
              自动（优先 DeepSeek / 主线路）
            </Text>
          </PressHighlight>

          {vendorRoutes.map((rm) => (
            <RouteModelChoiceChip
              key={rm.value}
              routeModel={rm}
              active={config.routeTarget === rm.value}
              onSelect={handleSelectRoute}
            />
          ))}

          {relayRoutes.map((rm) => (
            <RouteModelChoiceChip
              key={rm.value}
              routeModel={rm}
              active={config.routeTarget === rm.value}
              onSelect={handleSelectRoute}
            />
          ))}
        </View>
      ) : (
        <Text style={secretaryStyles.sectionHint}>
          当前引擎为官方订阅独占模式，固定使用下方官方订阅模型。
        </Text>
      )}

      {canUseGateway && routeModels.length === 0 ? (
        <Text style={secretaryStyles.sectionHint}>
          还没有配置 DeepSeek 等第三方 API？点右上角「API 路由」添加后会自动出现在这里。
        </Text>
      ) : null}

      <Text style={secretaryStyles.fieldLabel}>官方订阅直连模型</Text>
      <View style={secretaryStyles.rowWrap}>
        <OfficialModelChoiceChip
          modelId=""
          label="官方默认模型"
          active={isDirectSelected && !config.model}
          onSelect={handleSelectOfficial}
        />
        {officialModels.map((m) => (
          <OfficialModelChoiceChip
            key={m.id}
            modelId={m.id}
            label={m.label || m.id}
            active={isDirectSelected && config.model === m.id}
            onSelect={handleSelectOfficial}
          />
        ))}
      </View>

      <View style={secretaryStyles.rowBetween}>
        <Text style={secretaryStyles.sectionHint}>
          切换 CLI 或模型后，大肥鱼会自动保留本地长期记忆。
        </Text>
        <PressHighlight onPress={handleReset} style={secretaryStyles.secondaryBtn}>
          <RefreshCw size={12} color={SECRETARY_COLORS.textSecondary} />
          <Text style={secretaryStyles.secondaryBtnText}>重置上下文</Text>
        </PressHighlight>
      </View>
    </View>
  );
}
