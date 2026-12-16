import { useCallback } from "react";
import type {
  PluginAgentCommandContext,
  PluginClientContext,
  PluginScreenProps,
  PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { ENGINE_CATALOG, openTuiRpc, type EngineId } from "./shared/contracts.js";
import { EnginesScreen } from "./client/engines-screen.js";
import { MobileScreen } from "./client/mobile-screen.js";
import { RoutesScreen } from "./client/routes-screen.js";
import { HubSettingsScreen } from "./client/settings-screen.js";

function resolveEngineId(raw: string | null | undefined): EngineId | null {
  const clean = raw?.trim().toLowerCase();
  if (!clean) return null;
  const matched = ENGINE_CATALOG.find((e) => e.id === clean || e.binName === clean);
  return matched ? matched.id : null;
}

const INTERCEPTED_TUI_COMMANDS: readonly {
  readonly name: string;
  readonly description: string;
  readonly argumentHint: string;
}[] = [
  {
    name: "permissions",
    description: "在应用内高级交互面板打开当前 CLI 的权限策略菜单",
    argumentHint: "",
  },
  {
    name: "hooks",
    description: "在应用内高级交互面板打开当前 CLI 的钩子（Hooks）管理菜单",
    argumentHint: "",
  },
  {
    name: "plugin",
    description: "在应用内高级交互面板打开当前 CLI 的原生插件管理菜单",
    argumentHint: "",
  },
  {
    name: "doctor",
    description: "在应用内高级交互面板运行当前 CLI 的环境诊断检查",
    argumentHint: "",
  },
  {
    name: "agents",
    description: "在应用内高级交互面板打开当前 CLI 的子代理管理菜单",
    argumentHint: "",
  },
];

async function launchWrappedTui(
  ctx: Pick<
    PluginAgentCommandContext,
    "agent" | "workspace" | "workspaceLayout" | "rpc" | "openScreen"
  >,
  options?: { engineOverride?: EngineId | null; initialCommand?: string | null },
): Promise<void> {
  const targetEngine = options?.engineOverride ?? resolveEngineId(ctx.agent.provider);
  if (!targetEngine) {
    ctx.openScreen({ screenId: "engines" });
    return;
  }

  const res = await ctx.rpc(openTuiRpc, {
    workspaceId: ctx.agent.workspaceId || ctx.workspace.ref.id,
    cwd: ctx.agent.cwd || ctx.workspace.directory,
    engineId: targetEngine,
    agentId: ctx.agent.id,
    initialCommand: options?.initialCommand ?? null,
  });

  if (res.ok && res.terminalId) {
    ctx.workspaceLayout.open(
      { panelId: "paseo/terminal", params: { terminalId: res.terminalId } },
      { placement: { type: "beside" } },
    );
  }
}

function EnginesSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  const open = useCallback(() => openScreen({ screenId: "engines" }), [openScreen]);
  return (
    <SidebarRow
      icon="Cpu"
      label="CLI 引擎"
      active={currentScreen?.screenId === "engines"}
      onPress={open}
    />
  );
}

function RoutesSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  const open = useCallback(() => openScreen({ screenId: "routes" }), [openScreen]);
  return (
    <SidebarRow
      icon="Route"
      label="API 路由"
      active={currentScreen?.screenId === "routes"}
      onPress={open}
    />
  );
}

function MobileSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  const open = useCallback(() => openScreen({ screenId: "mobile" }), [openScreen]);
  return (
    <SidebarRow
      icon="Smartphone"
      label="手机连接"
      active={currentScreen?.screenId === "mobile"}
      onPress={open}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  const openWorkspaceTerminal = (workspaceId: string, terminalId: string) => {
    client
      .workspaceLayout(workspaceId)
      .open(
        { panelId: "paseo/terminal", params: { terminalId } },
        { placement: { type: "beside" } },
      );
  };

  function BoundEnginesScreen(props: PluginScreenProps) {
    return <EnginesScreen {...props} onOpenWorkspaceTerminal={openWorkspaceTerminal} />;
  }

  // 1. Two dedicated standalone screens: CLI Engine Center + API & Model Router
  const stopEnginesScreen = client.addScreen({
    id: "engines",
    title: "CLI 引擎中心",
    Component: BoundEnginesScreen,
  });
  const stopRoutesScreen = client.addScreen({
    id: "routes",
    title: "API 与模型路由",
    Component: RoutesScreen,
  });
  const stopMobileScreen = client.addScreen({
    id: "mobile",
    title: "手机 / 微信小程序连接",
    Component: MobileScreen,
  });

  // 2. Three independent sidebar entries (synced across Desktop, Web, iOS, Android)
  // Note: CLI & Model selection is integrated natively into LMP's main conversation picker!
  const stopEnginesSidebar = client.addSidebarHeaderItem({
    id: "engines",
    title: "CLI 引擎",
    Component: EnginesSidebarItem,
  });
  const stopRoutesSidebar = client.addSidebarHeaderItem({
    id: "routes",
    title: "API 路由",
    Component: RoutesSidebarItem,
  });
  const stopMobileSidebar = client.addSidebarHeaderItem({
    id: "mobile",
    title: "手机连接",
    Component: MobileSidebarItem,
  });

  // 3. Intercept `/login` directly inside Paseo chat and open the In-App OAuth Login Modal
  const stopLoginSlash = client.addSlashCommand({
    name: "login",
    description: "打开应用内官方账号登录弹窗（获取浏览器授权链接与授权码提交）",
    argumentHint: "[claude|codex|opencode|qwen|gemini|agy]",
    context: "agent",
    onSubmit({ agent, args, openScreen }) {
      const targetEngine = resolveEngineId(args) ?? resolveEngineId(agent.provider);
      openScreen({
        screenId: "engines",
        params: targetEngine
          ? { loginEngine: targetEngine, loginNonce: String(Date.now()) }
          : undefined,
      });
    },
  });

  // 4. Unified `/tui` & common TUI-only slash commands -> launch shell-free in-app PTY panel beside chat
  const stopTuiSlash = client.addSlashCommand({
    name: "tui",
    description: "在应用内打开当前引擎的原版高级交互面板（承接 TUI 菜单，退出即回收）",
    argumentHint: "[可选命令或引擎，如 /permissions /doctor claude]",
    context: "agent",
    async onSubmit(ctx) {
      const trimmed = ctx.args.trim();
      const maybeEngine = trimmed && !trimmed.startsWith("/") ? resolveEngineId(trimmed) : null;
      const initialCommand = maybeEngine ? null : trimmed || null;
      await launchWrappedTui(ctx, {
        engineOverride: maybeEngine,
        initialCommand,
      });
    },
  });

  const stopInterceptedTuiCommands = INTERCEPTED_TUI_COMMANDS.map((cmd) =>
    client.addSlashCommand({
      name: cmd.name,
      description: cmd.description,
      argumentHint: cmd.argumentHint,
      context: "agent",
      async onSubmit(ctx) {
        const extra = ctx.args.trim();
        const fullCommand = extra ? `/${cmd.name} ${extra}` : `/${cmd.name}`;
        await launchWrappedTui(ctx, { initialCommand: fullCommand });
      },
    }),
  );

  // 5. Settings screen + Command Center shortcuts
  const stopSettings = client.addSettingsScreen({
    id: "settings",
    title: "引擎与模型中枢",
    icon: "SlidersHorizontal",
    Component: HubSettingsScreen,
  });

  const stopCmdEngines = client.addCommandCenterItem({
    id: "open-engines",
    title: "打开 CLI 引擎中心",
    icon: "Cpu",
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: "engines" });
    },
  });

  const stopCmdRoutes = client.addCommandCenterItem({
    id: "open-routes",
    title: "打开 API 与模型路由 (cc-switch)",
    icon: "Route",
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: "routes" });
    },
  });

  const stopCmdMobile = client.addCommandCenterItem({
    id: "open-mobile",
    title: "打开手机与微信小程序扫码连接",
    icon: "Smartphone",
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: "mobile" });
    },
  });

  const stopCmdAgentTui = client.addCommandCenterItem({
    id: "open-agent-tui",
    title: "打开当前引擎高级交互模式 (TUI)",
    icon: "PanelRight",
    context: "agent",
    async onSelect(ctx) {
      await launchWrappedTui(ctx);
    },
  });

  return () => {
    stopCmdAgentTui();
    stopCmdMobile();
    stopCmdRoutes();
    stopCmdEngines();
    stopSettings();
    for (const stop of stopInterceptedTuiCommands) {
      stop();
    }
    stopTuiSlash();
    stopLoginSlash();
    stopMobileSidebar();
    stopRoutesSidebar();
    stopEnginesSidebar();
    stopMobileScreen();
    stopRoutesScreen();
    stopEnginesScreen();
  };
}
