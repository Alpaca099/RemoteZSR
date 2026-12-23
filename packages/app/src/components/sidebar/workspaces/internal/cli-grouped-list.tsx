import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { router, type Href } from "expo-router";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { AgentStatusDot } from "@/components/agent-status-dot";
import { PressRow } from "@/components/ui/press-row";
import { buildHostAgentDetailRoute } from "@/utils/host-routes";
import { useSessionStore, type Agent } from "@/stores/session-store";

const PROVIDER_LABELS: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  omp: "OMP",
  pi: "Pi",
  copilot: "GitHub Copilot",
  dsh: "DeepSeek Harness",
  "dsh-pi": "DeepSeek Harness",
  antigravity: "Antigravity",
  gemini: "Gemini CLI",
  "qwen-code": "Qwen Code",
  kimi: "Kimi Code",
  "kimi-code": "Kimi Code",
  cursor: "Cursor",
  goose: "Goose",
  hermes: "Hermes",
  hoplite: "Hoplite",
};

interface WorkspaceSessionGroup {
  key: string;
  name: string;
  sessions: Agent[];
  latest: number;
}

interface CliSessionGroup {
  provider: string;
  label: string;
  workspaces: WorkspaceSessionGroup[];
  count: number;
}

function formatRelativeTime(date: Date | null | undefined): string {
  if (!date || Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h`;
  return `${Math.floor(diff / 86_400_000)}d`;
}

function workspaceNameFor(agent: Agent, workspaceName: string | null, fallback: string): string {
  const trimmed = workspaceName?.trim();
  if (trimmed) return trimmed;
  const cwd = agent.cwd.replace(/[\\/]+$/, "");
  const segments = cwd.split(/[\\/]/).filter(Boolean);
  return segments.at(-1) ?? fallback;
}

function buildCliGroups(
  sessions: ReturnType<typeof useSessionStore.getState>["sessions"],
): CliSessionGroup[] {
  const byProvider = new Map<string, Map<string, WorkspaceSessionGroup>>();
  for (const [serverId, session] of Object.entries(sessions)) {
    for (const agent of session.agents.values()) {
      if (agent.background || agent.archivedAt || agent.parentAgentId) continue;
      const workspaceId = agent.workspaceId ?? "";
      const workspace = workspaceId ? session.workspaces.get(workspaceId) : undefined;
      if (workspace?.archivingAt) continue;
      const provider = agent.provider || "unknown";
      const workspaceKey = `${serverId}:${workspaceId || agent.cwd}`;
      const name = workspaceNameFor(
        agent,
        workspace?.title ?? workspace?.name ?? null,
        "未命名工作区",
      );
      let workspaces = byProvider.get(provider);
      if (!workspaces) {
        workspaces = new Map();
        byProvider.set(provider, workspaces);
      }
      let group = workspaces.get(workspaceKey);
      if (!group) {
        group = { key: workspaceKey, name, sessions: [], latest: 0 };
        workspaces.set(workspaceKey, group);
      }
      group.sessions.push(agent);
      group.latest = Math.max(group.latest, agent.lastActivityAt.getTime());
    }
  }
  return [...byProvider.entries()]
    .map(([provider, workspaceMap]) => {
      const workspaces = [...workspaceMap.values()]
        .map((workspace) => {
          workspace.sessions.sort(
            (a, b) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime(),
          );
          return workspace;
        })
        .sort((a, b) => b.latest - a.latest || a.name.localeCompare(b.name));
      return {
        provider,
        label: PROVIDER_LABELS[provider] ?? provider,
        workspaces,
        count: workspaces.reduce((total, workspace) => total + workspace.sessions.length, 0),
      };
    })
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

function CliProviderRow({
  group,
  collapsed,
  onToggle,
}: {
  group: CliSessionGroup;
  collapsed: boolean;
  onToggle: (provider: string) => void;
}) {
  const handlePress = useCallback(() => onToggle(group.provider), [onToggle, group.provider]);
  return (
    <PressRow
      accessibilityRole="button"
      accessibilityLabel={group.label}
      onPress={handlePress}
      style={styles.providerRow}
      highlightStyle={styles.rowPressed}
      pressTestID={`cli-provider-${group.provider}`}
    >
      <Text style={styles.chevron}>{collapsed ? "▸" : "▾"}</Text>
      <Text style={styles.providerLabel}>{group.label}</Text>
      <Text style={styles.count}>{group.count}</Text>
    </PressRow>
  );
}

function CliWorkspaceRow({
  workspace,
  expanded,
  onToggle,
}: {
  workspace: WorkspaceSessionGroup;
  expanded: boolean;
  onToggle: (key: string) => void;
}) {
  const handlePress = useCallback(() => onToggle(workspace.key), [onToggle, workspace.key]);
  return (
    <PressRow
      accessibilityRole="button"
      accessibilityLabel={workspace.name}
      onPress={handlePress}
      style={styles.workspaceRow}
      highlightStyle={styles.rowPressed}
      pressTestID={`cli-workspace-${workspace.key}`}
    >
      <Text style={styles.chevronSmall}>{expanded ? "▾" : "▸"}</Text>
      <Text numberOfLines={1} style={styles.workspaceName}>
        {workspace.name}
      </Text>
      <Text style={styles.count}>{workspace.sessions.length}</Text>
    </PressRow>
  );
}

function CliSessionRow({ agent, onOpen }: { agent: Agent; onOpen: (agent: Agent) => void }) {
  const { t } = useTranslation();
  const handlePress = useCallback(() => onOpen(agent), [onOpen, agent]);
  return (
    <PressRow
      accessibilityRole="button"
      accessibilityLabel={agent.title ?? t("agentList.fallbackTitle")}
      onPress={handlePress}
      style={styles.sessionRow}
      highlightStyle={styles.rowPressed}
      pressTestID={`cli-session-${agent.id}`}
    >
      <AgentStatusDot
        status={agent.status}
        requiresAttention={agent.requiresAttention}
        attentionReason={agent.attentionReason}
        pendingPermissionCount={agent.pendingPermissions?.length ?? 0}
      />
      <Text numberOfLines={1} style={styles.sessionTitle}>
        {agent.title?.trim() || t("agentList.fallbackTitle")}
      </Text>
      <Text style={styles.time}>{formatRelativeTime(agent.lastActivityAt)}</Text>
    </PressRow>
  );
}

export function CliGroupedWorkspaceList() {
  const { t } = useTranslation();
  const sessions = useSessionStore((state) => state.sessions);
  const groups = useMemo(() => buildCliGroups(sessions), [sessions]);
  const [collapsedProviders, setCollapsedProviders] = useState<Set<string>>(() => new Set());
  const [expandedWorkspaces, setExpandedWorkspaces] = useState<Set<string>>(() => new Set());

  const toggleProvider = useCallback((provider: string) => {
    setCollapsedProviders((current) => {
      const next = new Set(current);
      if (next.has(provider)) next.delete(provider);
      else next.add(provider);
      return next;
    });
  }, []);

  const toggleWorkspace = useCallback((key: string) => {
    setExpandedWorkspaces((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const openAgent = useCallback((agent: Agent) => {
    router.navigate(buildHostAgentDetailRoute(agent.serverId, agent.id, agent.workspaceId) as Href);
  }, []);

  if (groups.length === 0) {
    return <Text style={styles.empty}>{t("shell.commandCenter.noMatches")}</Text>;
  }

  return (
    <View style={styles.root} testID="cli-grouped-workspaces">
      {groups.map((group) => {
        const providerCollapsed = collapsedProviders.has(group.provider);
        return (
          <View key={group.provider} style={styles.providerBlock}>
            <CliProviderRow group={group} collapsed={providerCollapsed} onToggle={toggleProvider} />
            {!providerCollapsed
              ? group.workspaces.map((workspace) => {
                  const expanded = expandedWorkspaces.has(workspace.key);
                  return (
                    <View key={workspace.key} style={styles.workspaceBlock}>
                      <CliWorkspaceRow
                        workspace={workspace}
                        expanded={expanded}
                        onToggle={toggleWorkspace}
                      />
                      {expanded
                        ? workspace.sessions.map((agent) => (
                            <CliSessionRow key={agent.id} agent={agent} onOpen={openAgent} />
                          ))
                        : null}
                    </View>
                  );
                })
              : null}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    paddingTop: theme.spacing[1],
    paddingBottom: theme.spacing[2],
  },
  providerBlock: {
    paddingTop: theme.spacing[1],
  },
  providerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
  },
  providerLabel: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: 12,
    fontWeight: "600",
  },
  workspaceBlock: {
    marginLeft: theme.spacing[2],
  },
  workspaceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
  },
  workspaceName: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: 12,
  },
  sessionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    paddingLeft: theme.spacing[4],
    paddingRight: theme.spacing[2],
  },
  sessionTitle: {
    flex: 1,
    color: theme.colors.foregroundMuted,
    fontSize: 12,
  },
  chevron: {
    width: 10,
    color: theme.colors.foregroundMuted,
    fontSize: 11,
  },
  chevronSmall: {
    width: 10,
    color: theme.colors.foregroundMuted,
    fontSize: 10,
  },
  count: {
    color: theme.colors.foregroundMuted,
    fontSize: 10,
  },
  time: {
    color: theme.colors.foregroundMuted,
    fontSize: 10,
  },
  rowPressed: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  empty: {
    color: theme.colors.foregroundMuted,
    padding: theme.spacing[3],
    fontSize: 12,
  },
}));
