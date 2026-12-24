import { useCallback } from "react";
import { useTranslation } from "@getpaseo/plugin/client";
import type {
  PluginAgentCommandContext,
  PluginClientContext,
  PluginScreenProps,
  PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { ENGINE_CATALOG, openTuiRpc, type EngineId } from "./shared/contracts.js";
import { EnginesScreen } from "./client/engines-screen.js";
import { RoutesScreen } from "./client/routes-screen.js";
import { HubSettingsScreen } from "./client/settings-screen.js";
import { hubMessages } from "./client/messages.js";

function resolveEngineId(raw: string | null | undefined): EngineId | null {
  const clean = raw?.trim().toLowerCase();
  if (!clean) return null;
  const matched = ENGINE_CATALOG.find((e) => e.id === clean || e.binName === clean);
  return matched ? matched.id : null;
}

const INTERCEPTED_TUI_COMMANDS = [
  {
    name: "permissions",
    description: hubMessages.message("manifest.tuiCmdPermissions"),
    argumentHint: "",
  },
  {
    name: "hooks",
    description: hubMessages.message("manifest.tuiCmdHooks"),
    argumentHint: "",
  },
  {
    name: "plugin",
    description: hubMessages.message("manifest.tuiCmdPlugin"),
    argumentHint: "",
  },
  {
    name: "doctor",
    description: hubMessages.message("manifest.tuiCmdDoctor"),
    argumentHint: "",
  },
  {
    name: "agents",
    description: hubMessages.message("manifest.tuiCmdAgents"),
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
  const { t } = useTranslation(hubMessages);
  return (
    <SidebarRow
      icon="Cpu"
      label={t("manifest.sidebarEngines")}
      active={currentScreen?.screenId === "engines"}
      onPress={open}
    />
  );
}

function RoutesSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  const open = useCallback(() => openScreen({ screenId: "routes" }), [openScreen]);
  const { t } = useTranslation(hubMessages);
  return (
    <SidebarRow
      icon="Route"
      label={t("manifest.sidebarRoutes")}
      active={currentScreen?.screenId === "routes"}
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
    title: hubMessages.message("manifest.screenEngines"),
    Component: BoundEnginesScreen,
  });
  const stopRoutesScreen = client.addScreen({
    id: "routes",
    title: hubMessages.message("manifest.screenRoutes"),
    Component: RoutesScreen,
  });

  // 2. Two independent sidebar entries (CLI 引擎 / API 路由; 设备连接 is owned natively by LMP app shell)
  const stopEnginesSidebar = client.addSidebarHeaderItem({
    id: "engines",
    title: hubMessages.message("manifest.sidebarEngines"),
    Component: EnginesSidebarItem,
  });
  const stopRoutesSidebar = client.addSidebarHeaderItem({
    id: "routes",
    title: hubMessages.message("manifest.sidebarRoutes"),
    Component: RoutesSidebarItem,
  });

  // 3. Intercept `/login` directly inside Paseo chat and open the In-App OAuth Login Modal
  const stopLoginSlash = client.addSlashCommand({
    name: "login",
    description: hubMessages.message("manifest.loginDescription"),
    argumentHint: hubMessages.message("manifest.loginHint"),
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
    description: hubMessages.message("manifest.tuiDescription"),
    argumentHint: hubMessages.message("manifest.tuiHint"),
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
    title: hubMessages.message("manifest.settingsTitle"),
    icon: "SlidersHorizontal",
    Component: HubSettingsScreen,
  });

  const stopCmdEngines = client.addCommandCenterItem({
    id: "open-engines",
    title: hubMessages.message("manifest.commandEngines"),
    icon: "Cpu",
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: "engines" });
    },
  });

  const stopCmdRoutes = client.addCommandCenterItem({
    id: "open-routes",
    title: hubMessages.message("manifest.commandRoutes"),
    icon: "Route",
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: "routes" });
    },
  });

  const stopCmdAgentTui = client.addCommandCenterItem({
    id: "open-agent-tui",
    title: hubMessages.message("manifest.commandTui"),
    icon: "PanelRight",
    context: "agent",
    async onSelect(ctx) {
      await launchWrappedTui(ctx);
    },
  });

  return () => {
    stopCmdAgentTui();
    stopCmdRoutes();
    stopCmdEngines();
    stopSettings();
    for (const stop of stopInterceptedTuiCommands) {
      stop();
    }
    stopTuiSlash();
    stopLoginSlash();
    stopRoutesSidebar();
    stopEnginesSidebar();
    stopRoutesScreen();
    stopEnginesScreen();
  };
}
