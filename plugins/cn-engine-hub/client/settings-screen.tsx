import { useCallback, useMemo, useState } from "react";
import { Text } from "react-native";
import { useSettings, type PluginSurfaceProps, type SettingsState } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsSection,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { hubSettings } from "../shared/contracts.js";

type ReadySettings = Extract<SettingsState<typeof hubSettings.schema>, { status: "ready" }>;

function HubSettingsForm({
  settings,
  theme,
}: {
  settings: ReadySettings;
  theme: PluginSurfaceProps["theme"];
}) {
  const toast = useToast();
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
      toast.error("网关端口必须在 1024 - 65535 之间");
      return;
    }
    if (!Number.isFinite(parsedThreshold) || parsedThreshold < 1 || parsedThreshold > 20) {
      toast.error("熔断阈值必须在 1 - 20 之间");
      return;
    }
    if (!Number.isFinite(parsedCooldown) || parsedCooldown < 5 || parsedCooldown > 600) {
      toast.error("熔断冷却时间必须在 5 - 600 秒之间");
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
      "中枢网络、网关与熔断配置已保存",
    );
  }, [
    cbCooldownDraft,
    cbThresholdDraft,
    noProxyDraft,
    portDraft,
    proxyDraft,
    registryDraft,
    savePatch,
    toast,
  ]);

  return (
    <>
      <SettingsSection title="本地跨协议网关与会话注入">
        <SettingsCard>
          <SettingsSwitch
            label="启用本地跨协议与故障转移网关"
            hint="在 127.0.0.1 上运行 cc-switch 风格路由，支持 Anthropic↔OpenAI 互转与会话级隔离"
            value={settings.values.gatewayEnabled}
            disabled={settings.saving}
            onValueChange={(gatewayEnabled) =>
              void savePatch(
                { gatewayEnabled },
                gatewayEnabled ? "本地网关已启用" : "本地网关已关闭",
              )
            }
          />
          <SettingsSwitch
            label="启动会话时自动注入网关环境变量"
            hint="新对话未显式选「官方订阅直连」时，自动向兼容引擎注入本地路由环境变量"
            value={settings.values.autoInjectGatewayEnv}
            disabled={settings.saving}
            onValueChange={(autoInjectGatewayEnv) =>
              void savePatch({ autoInjectGatewayEnv }, "环境变量注入开关已更新")
            }
          />
          <SettingsSwitch
            label="启动会话时自动注入全局 MCP"
            hint="将已启用的全局 MCP 服务器自动挂载到所有支持 MCP 的引擎"
            value={settings.values.autoInjectGlobalMcp}
            disabled={settings.saving}
            onValueChange={(autoInjectGlobalMcp) =>
              void savePatch({ autoInjectGlobalMcp }, "全局 MCP 注入开关已更新")
            }
          />
          <SettingsSwitch
            label="启动会话时自动附加全局提示词"
            hint="将全局系统提示词自动附加到每次新会话中"
            value={settings.values.autoInjectSystemPrompt}
            disabled={settings.saving}
            onValueChange={(autoInjectSystemPrompt) =>
              void savePatch({ autoInjectSystemPrompt }, "全局提示词开关已更新")
            }
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="国内镜像源、代理与熔断策略">
        <SettingsCard>
          <SettingsInput
            label="npm 安装镜像源"
            hint="默认使用国内 npmmirror 镜像加速一键安装各厂 CLI"
            initialValue={registryDraft}
            onChangeText={setRegistryDraft}
            placeholder="https://registry.npmmirror.com"
            disabled={settings.saving}
          />
          <SettingsInput
            label="本地网关监听端口"
            hint="仅监听 127.0.0.1 回环地址"
            initialValue={portDraft}
            onChangeText={setPortDraft}
            placeholder="18765"
            disabled={settings.saving}
          />
          <SettingsInput
            label="熔断连续失败阈值"
            hint="某条线路连续失败达到此次数后，自动熔断并直接走备用线路（默认 3）"
            initialValue={cbThresholdDraft}
            onChangeText={setCbThresholdDraft}
            placeholder="3"
            disabled={settings.saving}
          />
          <SettingsInput
            label="熔断冷却恢复时间（秒）"
            hint="冷却期满后自动重新尝试该线路（默认 60 秒）"
            initialValue={cbCooldownDraft}
            onChangeText={setCbCooldownDraft}
            placeholder="60"
            disabled={settings.saving}
          />
          <SettingsInput
            label="海外引擎 HTTP 代理（可选）"
            hint="如需驱动 agy / codex / claude / gemini 等海外 CLI，可填 http://127.0.0.1:7897"
            initialValue={proxyDraft}
            onChangeText={setProxyDraft}
            placeholder="留空则直连"
            disabled={settings.saving}
          />
          <SettingsInput
            label="代理排除列表 (NO_PROXY)"
            hint="本地回环与内网地址不走代理"
            initialValue={noProxyDraft}
            onChangeText={setNoProxyDraft}
            placeholder="127.0.0.1,localhost,::1"
            disabled={settings.saving}
          />
          <SettingsAction
            label="保存网络与熔断参数"
            actionLabel={settings.saving ? "保存中…" : "保存配置"}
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
    </>
  );
}

export function HubSettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(hubSettings);
  const mutedStyle = useMemo(
    () => ({ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.base ?? 14 }),
    [theme],
  );

  if (settings.status === "loading") {
    return <Text style={mutedStyle}>正在加载中枢配置…</Text>;
  }
  if (settings.status !== "ready") {
    return (
      <SettingsSection title="引擎与模型中枢">
        <Text style={mutedStyle}>{settings.error}</Text>
        <SettingsAction label="重新加载配置" actionLabel="重试" onPress={settings.reload} />
        {settings.status === "invalid" ? (
          <SettingsAction label="恢复默认配置" actionLabel="重置" onPress={settings.reset} />
        ) : null}
      </SettingsSection>
    );
  }
  return <HubSettingsForm settings={settings} theme={theme} />;
}
