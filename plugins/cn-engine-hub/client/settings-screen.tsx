import { useCallback, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  useSettings,
  useTranslation,
  type PluginSurfaceProps,
  type SettingsState,
} from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsSection,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { hubSettings, type MobileRelayMode } from "../shared/contracts.js";
import { hubMessages } from "./messages.js";
import { useHubLocale } from "./use-hub-locale.js";

type ReadySettings = Extract<SettingsState<typeof hubSettings.schema>, { status: "ready" }>;

function HubSettingsForm({
  settings,
  theme,
}: {
  settings: ReadySettings;
  theme: PluginSurfaceProps["theme"];
}) {
  const toast = useToast();
  const { t } = useTranslation(hubMessages);
  const [registryDraft, setRegistryDraft] = useState(settings.values.npmRegistry);
  const [portDraft, setPortDraft] = useState(String(settings.values.gatewayPort));
  const [proxyDraft, setProxyDraft] = useState(settings.values.proxyUrl);
  const [noProxyDraft, setNoProxyDraft] = useState(settings.values.noProxy);
  const [cbThresholdDraft, setCbThresholdDraft] = useState(
    String(settings.values.circuitBreakerThreshold),
  );
  const [cbCooldownDraft, setCbCooldownDraft] = useState(
    String(settings.values.circuitBreakerCooldownSec),
  );
  const [mobilePortDraft, setMobilePortDraft] = useState(
    String(settings.values.mobileBridgePort ?? 18766),
  );
  const [mobilePublicUrlDraft, setMobilePublicUrlDraft] = useState(
    settings.values.mobilePublicUrl ?? "",
  );
  const [mobileRelayServerUrlDraft, setMobileRelayServerUrlDraft] = useState(
    settings.values.mobileRelayServerUrl ?? "",
  );
  const [pairCodeServiceUrlDraft, setPairCodeServiceUrlDraft] = useState(
    settings.values.pairCodeServiceUrl ?? "",
  );

  const errorStyle = useMemo(
    () => ({
      color: theme.colors.statusDanger,
      fontSize: theme.fontSize?.sm ?? 12,
      marginTop: 6,
    }),
    [theme],
  );

  const savePatch = useCallback(
    async (patch: Partial<ReadySettings["values"]>, okMsg: string) => {
      const saved = await settings.save({ ...settings.values, ...patch }, settings.revision);
      if (saved) {
        toast.show(okMsg, { variant: "success" });
      }
    },
    [settings, toast],
  );

  const handleSaveNetwork = useCallback(() => {
    const parsedPort = Number.parseInt(portDraft.trim(), 10);
    const parsedThreshold = Number.parseInt(cbThresholdDraft.trim(), 10);
    const parsedCooldown = Number.parseInt(cbCooldownDraft.trim(), 10);
    if (!Number.isFinite(parsedPort) || parsedPort < 1024 || parsedPort > 65535) {
      toast.error(t("settings.portRangeError"));
      return;
    }
    if (!Number.isFinite(parsedThreshold) || parsedThreshold < 1 || parsedThreshold > 20) {
      toast.error(t("settings.thresholdRangeError"));
      return;
    }
    if (!Number.isFinite(parsedCooldown) || parsedCooldown < 5 || parsedCooldown > 600) {
      toast.error(t("settings.cooldownRangeError"));
      return;
    }
    void savePatch(
      {
        npmRegistry: registryDraft.trim() || "https://registry.npmmirror.com",
        gatewayPort: parsedPort,
        proxyUrl: proxyDraft.trim(),
        noProxy: noProxyDraft.trim() || "127.0.0.1,localhost,::1",
        circuitBreakerThreshold: parsedThreshold,
        circuitBreakerCooldownSec: parsedCooldown,
      },
      t("settings.networkSaved"),
    );
  }, [
    cbCooldownDraft,
    cbThresholdDraft,
    noProxyDraft,
    portDraft,
    proxyDraft,
    registryDraft,
    savePatch,
    t,
    toast,
  ]);

  const handleSaveMobile = useCallback(() => {
    const parsedMobilePort = Number.parseInt(mobilePortDraft.trim(), 10);
    if (!Number.isFinite(parsedMobilePort) || parsedMobilePort < 1024 || parsedMobilePort > 65535) {
      toast.error(t("settings.mobilePortRangeError"));
      return;
    }
    void savePatch(
      {
        mobileBridgePort: parsedMobilePort,
        mobilePublicUrl: mobilePublicUrlDraft.trim(),
        mobileRelayServerUrl: mobileRelayServerUrlDraft.trim(),
        pairCodeServiceUrl: pairCodeServiceUrlDraft.trim(),
      },
      t("settings.mobileSaved"),
    );
  }, [
    mobilePortDraft,
    mobilePublicUrlDraft,
    mobileRelayServerUrlDraft,
    pairCodeServiceUrlDraft,
    savePatch,
    t,
    toast,
  ]);

  const relayModes: readonly { readonly id: MobileRelayMode; readonly label: string }[] = useMemo(
    () => [
      { id: "lan_direct", label: t("settings.relayLanDirect") },
      { id: "public_reverse_proxy", label: t("settings.relayPublicReverseProxy") },
      { id: "outbound_wss_tunnel", label: t("settings.relayOutboundWssTunnel") },
    ],
    [t],
  );

  return (
    <>
      <SettingsSection title={t("settings.networkTitle")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settings.gatewayEnableLabel")}
            hint={t("settings.gatewayEnableHint")}
            value={settings.values.gatewayEnabled}
            disabled={settings.saving}
            onValueChange={(gatewayEnabled) =>
              void savePatch(
                { gatewayEnabled },
                gatewayEnabled ? t("settings.gatewayEnabled") : t("settings.gatewayDisabled"),
              )
            }
          />
          <SettingsSwitch
            label={t("settings.injectGatewayLabel")}
            hint={t("settings.injectGatewayHint")}
            value={settings.values.autoInjectGatewayEnv}
            disabled={settings.saving}
            onValueChange={(autoInjectGatewayEnv) =>
              void savePatch({ autoInjectGatewayEnv }, t("settings.injectGatewayUpdated"))
            }
          />
          <SettingsSwitch
            label={t("settings.injectMcpLabel")}
            hint={t("settings.injectMcpHint")}
            value={settings.values.autoInjectGlobalMcp}
            disabled={settings.saving}
            onValueChange={(autoInjectGlobalMcp) =>
              void savePatch({ autoInjectGlobalMcp }, t("settings.injectMcpUpdated"))
            }
          />
          <SettingsSwitch
            label={t("settings.injectPromptLabel")}
            hint={t("settings.injectPromptHint")}
            value={settings.values.autoInjectSystemPrompt}
            disabled={settings.saving}
            onValueChange={(autoInjectSystemPrompt) =>
              void savePatch({ autoInjectSystemPrompt }, t("settings.injectPromptUpdated"))
            }
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settings.mirrorTitle")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settings.autoUpdateLabel")}
            hint={t("settings.autoUpdateHint")}
            value={settings.values.autoUpdateManagedEngines ?? true}
            disabled={settings.saving}
            onValueChange={(autoUpdateManagedEngines) =>
              void savePatch(
                { autoUpdateManagedEngines },
                autoUpdateManagedEngines ? t("settings.autoUpdateOn") : t("settings.autoUpdateOff"),
              )
            }
          />
          <SettingsInput
            label={t("settings.npmRegistryLabel")}
            hint={t("settings.npmRegistryHint")}
            initialValue={registryDraft}
            onChangeText={setRegistryDraft}
            placeholder="https://registry.npmmirror.com"
            disabled={settings.saving}
          />
          <SettingsInput
            label={t("settings.gatewayPortLabel")}
            hint={t("settings.gatewayPortHint")}
            initialValue={portDraft}
            onChangeText={setPortDraft}
            placeholder="18765"
            disabled={settings.saving}
          />
          <SettingsInput
            label={t("settings.cbThresholdLabel")}
            hint={t("settings.cbThresholdHint")}
            initialValue={cbThresholdDraft}
            onChangeText={setCbThresholdDraft}
            placeholder="3"
            disabled={settings.saving}
          />
          <SettingsInput
            label={t("settings.cbCooldownLabel")}
            hint={t("settings.cbCooldownHint")}
            initialValue={cbCooldownDraft}
            onChangeText={setCbCooldownDraft}
            placeholder="60"
            disabled={settings.saving}
          />
          <SettingsInput
            label={t("settings.proxyLabel")}
            hint={t("settings.proxyHint")}
            initialValue={proxyDraft}
            onChangeText={setProxyDraft}
            placeholder={t("settings.proxyPlaceholder")}
            disabled={settings.saving}
          />
          <SettingsInput
            label={t("settings.noProxyLabel")}
            hint={t("settings.noProxyHint")}
            initialValue={noProxyDraft}
            onChangeText={setNoProxyDraft}
            placeholder="127.0.0.1,localhost,::1"
            disabled={settings.saving}
          />
          <SettingsAction
            label={t("settings.saveNetworkLabel")}
            actionLabel={settings.saving ? t("settings.saving") : t("settings.saveConfig")}
            disabled={settings.saving}
            onPress={handleSaveNetwork}
          />
        </SettingsCard>
        {settings.saveError ? (
          <Text accessibilityRole="alert" style={errorStyle}>
            {settings.saveError}
          </Text>
        ) : null}
      </SettingsSection>

      {/* [COWORKER-RELAY-HANDOFF] Mobile & Mini Program Relay Settings */}
      <SettingsSection title={t("settings.mobileTitle")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settings.bridgeEnableLabel")}
            hint={t("settings.bridgeEnableHint")}
            value={settings.values.mobileBridgeEnabled ?? true}
            disabled={settings.saving}
            onValueChange={(mobileBridgeEnabled) =>
              void savePatch(
                { mobileBridgeEnabled },
                mobileBridgeEnabled ? t("settings.bridgeEnabled") : t("settings.bridgeDisabled"),
              )
            }
          />
          <View style={{ paddingHorizontal: 14, paddingVertical: 10, gap: 8 }}>
            <Text
              style={{
                color: theme.colors.foreground,
                fontSize: theme.fontSize?.sm ?? 13,
                fontWeight: "600",
              }}
            >
              {t("settings.bridgeModeLabel")}
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {relayModes.map((item) => {
                const active = (settings.values.mobileRelayMode ?? "lan_direct") === item.id;
                return (
                  <Pressable
                    key={item.id}
                    accessibilityRole="button"
                    disabled={settings.saving}
                    onPress={() =>
                      void savePatch(
                        { mobileRelayMode: item.id },
                        t("settings.relayModeSwitched", { mode: item.label }),
                      )
                    }
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 6,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: active ? theme.colors.accent : theme.colors.border,
                      backgroundColor: active ? theme.colors.accent : theme.colors.surface2,
                    }}
                  >
                    <Text
                      style={{
                        color: active ? theme.colors.accentForeground : theme.colors.foreground,
                        fontSize: theme.fontSize?.sm ?? 12,
                        fontWeight: "600",
                      }}
                    >
                      {item.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
          <SettingsInput
            label={t("settings.pairCodeLabel")}
            hint={t("settings.pairCodeHint")}
            initialValue={pairCodeServiceUrlDraft}
            onChangeText={setPairCodeServiceUrlDraft}
            placeholder={t("settings.pairCodePlaceholder")}
            disabled={settings.saving}
          />
          <SettingsInput
            label={t("settings.mobilePortLabel")}
            hint={t("settings.mobilePortHint")}
            initialValue={mobilePortDraft}
            onChangeText={setMobilePortDraft}
            placeholder="18766"
            disabled={settings.saving}
          />
          <SettingsInput
            label={t("settings.publicUrlLabel")}
            hint={t("settings.publicUrlHint")}
            initialValue={mobilePublicUrlDraft}
            onChangeText={setMobilePublicUrlDraft}
            placeholder={t("settings.publicUrlPlaceholder")}
            disabled={settings.saving}
          />
          <SettingsInput
            label={t("settings.relayUrlLabel")}
            hint={t("settings.relayUrlHint")}
            initialValue={mobileRelayServerUrlDraft}
            onChangeText={setMobileRelayServerUrlDraft}
            placeholder={t("settings.relayUrlPlaceholder")}
            disabled={settings.saving}
          />
          <SettingsAction
            label={t("settings.saveMobileLabel")}
            actionLabel={settings.saving ? t("settings.saving") : t("settings.saveConfig")}
            disabled={settings.saving}
            onPress={handleSaveMobile}
          />
        </SettingsCard>
      </SettingsSection>
    </>
  );
}

export function HubSettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(hubSettings);
  const { t, locale } = useTranslation(hubMessages);
  useHubLocale(locale);
  const mutedStyle = useMemo(
    () => ({ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.base ?? 14 }),
    [theme],
  );

  if (settings.status === "loading") {
    return <Text style={mutedStyle}>{t("settings.loading")}</Text>;
  }
  if (settings.status !== "ready") {
    return (
      <SettingsSection title={t("settings.hubTitle")}>
        <Text style={mutedStyle}>{settings.error}</Text>
        <SettingsAction
          label={t("settings.reloadLabel")}
          actionLabel={t("settings.retryAction")}
          onPress={settings.reload}
        />
        {settings.status === "invalid" ? (
          <SettingsAction
            label={t("settings.resetLabel")}
            actionLabel={t("settings.resetAction")}
            onPress={settings.reset}
          />
        ) : null}
      </SettingsSection>
    );
  }
  return <HubSettingsForm settings={settings} theme={theme} />;
}
