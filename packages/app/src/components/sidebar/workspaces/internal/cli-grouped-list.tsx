import { useCallback, useEffect, useMemo, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Text, View } from "react-native";
import { router, type Href } from "expo-router";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Folder from "lucide-react-native/icons/folder";
import Terminal from "lucide-react-native/icons/terminal";
import { AgentStatusDot } from "@/components/agent-status-dot";
import { PressRow } from "@/components/ui/press-row";
import { buildHostAgentDetailRoute } from "@/utils/host-routes";
import { useSessionStore, type Agent } from "@/stores/session-store";

const ThemedChevronDown = withUnistyles(ChevronDown, (theme) => ({
  color: theme.colors.foregroundMuted,
}));
const ThemedChevronRight = withUnistyles(ChevronRight, (theme) => ({
  color: theme.colors.foregroundMuted,
}));
const ThemedFolder = withUnistyles(Folder, (theme) => ({ color: theme.colors.foregroundMuted }));
const ThemedTerminal = withUnistyles(Terminal, (theme) => ({
  color: theme.colors.foregroundMuted,
}));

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

const WORKSPACE_PREVIEW_LIMIT = 6;
const COLLAPSED_WORKSPACES_STORAGE_KEY = "lmp.cliGrouped.collapsedWorkspaces.v1";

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

function CountBadge({ count }: { count: number }) {
  return <Text style={styles.countBadge}>{count}</Text>;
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
      {collapsed ? <ThemedChevronRight size={14} /> : <ThemedChevronDown size={14} />}
      <ThemedTerminal size={14} />
      <Text numberOfLines={1} style={styles.providerLabel}>
        {group.label}
      </Text>
      <CountBadge count={group.count} />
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
      {expanded ? <ThemedChevronDown size={13} /> : <ThemedChevronRight size={13} />}
      <ThemedFolder size={13} />
      <Text numberOfLines={1} style={styles.workspaceName}>
        {workspace.name}
      </Text>
      <CountBadge count={workspace.sessions.length} />
    </PressRow>
  );
}

function CliShowMoreRow({
  provider,
  hiddenCount,
  expanded,
  onToggle,
}: {
  provider: string;
  hiddenCount: number;
  expanded: boolean;
  onToggle: (provider: string) => void;
}) {
  const handlePress = useCallback(() => onToggle(provider), [onToggle, provider]);
  return (
    <PressRow
      accessibilityRole="button"
      accessibilityLabel={expanded ? "收起" : "显示更多"}
      onPress={handlePress}
      style={styles.showMoreRow}
      highlightStyle={styles.rowPressed}
      pressTestID="cli-show-more-workspaces"
    >
      <Text style={styles.showMoreText}>{expanded ? "收起" : `显示更多 (${hiddenCount})`}</Text>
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
  // Workspaces start expanded so their sessions are visible straight away, like the phone sidebar.
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<Set<string>>(() => new Set());
  const [expandedProviders, setExpandedProviders] = useState<Set<string>>(() => new Set());

  const toggleProvider = useCallback((provider: string) => {
    setCollapsedProviders((current) => {
      const next = new Set(current);
      if (next.has(provider)) next.delete(provider);
      else next.add(provider);
      return next;
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    void AsyncStorage.getItem(COLLAPSED_WORKSPACES_STORAGE_KEY)
      .then((raw) => {
        if (cancelled || !raw) return;
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setCollapsedWorkspaces(
            new Set(parsed.filter((value): value is string => typeof value === "string")),
          );
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleWorkspace = useCallback((key: string) => {
    setCollapsedWorkspaces((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      void AsyncStorage.setItem(
        COLLAPSED_WORKSPACES_STORAGE_KEY,
        JSON.stringify([...next]),
      ).catch(() => {});
      return next;
    });
  }, []);

  const toggleShowMore = useCallback((provider: string) => {
    setExpandedProviders((current) => {
      const next = new Set(current);
      if (next.has(provider)) next.delete(provider);
      else next.add(provider);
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
      {groups.map((group, groupIndex) => {
        const providerCollapsed = collapsedProviders.has(group.provider);
        const showAllWorkspaces = expandedProviders.has(group.provider);
        const visibleWorkspaces = showAllWorkspaces
          ? group.workspaces
          : group.workspaces.slice(0, WORKSPACE_PREVIEW_LIMIT);
        const hiddenWorkspaceCount = group.workspaces.length - visibleWorkspaces.length;
        return (
          <View
            key={group.provider}
            style={[styles.providerBlock, groupIndex > 0 && styles.providerDivider]}
          >
            <CliProviderRow group={group} collapsed={providerCollapsed} onToggle={toggleProvider} />
            {!providerCollapsed ? (
              <View style={styles.workspaceTree}>
                {visibleWorkspaces.map((workspace) => {
                  const expanded = !collapsedWorkspaces.has(workspace.key);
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
                })}
                {group.workspaces.length > WORKSPACE_PREVIEW_LIMIT ? (
                  <CliShowMoreRow
                    provider={group.provider}
                    hiddenCount={showAllWorkspaces ? 0 : hiddenWorkspaceCount}
                    expanded={showAllWorkspaces}
                    onToggle={toggleShowMore}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    paddingTop: theme.spacing[1],
    paddingBottom: theme.spacing[3],
  },
  providerBlock: {
    paddingTop: theme.spacing[2],
  },
  providerDivider: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    marginTop: theme.spacing[2],
  },
  providerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: 6,
    paddingHorizontal: theme.spacing[2],
    marginHorizontal: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
  },
  providerLabel: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: 13,
    fontWeight: "600",
  },
  workspaceTree: {
    marginLeft: theme.spacing[3],
    paddingLeft: theme.spacing[2],
    borderLeftWidth: 1,
    borderLeftColor: theme.colors.border,
  },
  workspaceBlock: {
    marginTop: 2,
  },
  workspaceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: 6,
    paddingHorizontal: theme.spacing[2],
    marginRight: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
  },
  workspaceName: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: 13,
  },
  sessionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: 5,
    paddingLeft: theme.spacing[4],
    paddingRight: theme.spacing[2],
    marginRight: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
  },
  sessionTitle: {
    flex: 1,
    color: theme.colors.foregroundMuted,
    fontSize: 13,
  },
  countBadge: {
    minWidth: 20,
    textAlign: "center",
    color: theme.colors.foregroundMuted,
    backgroundColor: theme.colors.surfaceSidebarHover,
    borderRadius: theme.borderRadius.full,
    paddingHorizontal: 6,
    paddingVertical: 1,
    fontSize: 11,
    overflow: "hidden",
  },
  showMoreRow: {
    paddingVertical: 5,
    paddingHorizontal: theme.spacing[2],
    marginRight: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
  },
  showMoreText: {
    color: theme.colors.foregroundMuted,
    fontSize: 11,
  },
  time: {
    color: theme.colors.foregroundMuted,
    fontSize: 11,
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
