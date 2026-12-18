import React, { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Pressable, type PressableStateCallbackType, Text, View } from "react-native";
import {
  queryOptions,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type {
  DaemonClient,
  FetchRecentProviderSessionEntry,
} from "@getpaseo/client/internal/daemon-client";
import type { AgentProvider } from "@getpaseo/protocol/agent-types";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import Inbox from "lucide-react-native/icons/inbox";
import Layers from "lucide-react-native/icons/layers";
import RotateCw from "lucide-react-native/icons/rotate-cw";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import {
  AdaptiveModalSheet,
  SheetHeaderIconButton,
  type SheetHeader,
} from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { ImportSessionList } from "@/components/import-session-list";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { Combobox, ComboboxItem, type ComboboxOption } from "@/components/ui/combobox";
import { useProviderIcon, useProviderIcons } from "@/components/provider-icons";
import { useTimeAgo } from "@/hooks/use-time-ago";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useHostProjects } from "@/projects/host-projects";
import { useHostFeature } from "@/runtime/host-features";
import { useHosts } from "@/runtime/host-runtime";
import { i18n } from "@/i18n/i18next";
import {
  aggregateSessionEntries,
  ALL_FILTER_VALUE,
  buildProviderLabelMap,
  collectProviderErrorRows,
  computeEmptyState,
  type DirectoryProject,
  formatDirectoryLabel,
  getPromptPreview,
  getSessionTitle,
  hasMoreSessions,
  resolveDirectoryLabel,
  nextPageLimit,
  PER_PROVIDER_LIMIT,
  previousPageLimit,
  type ProviderErrorRow,
  type SessionsListing,
  resolveImportTarget,
  resolveProvidersToFetch,
  requiresImportSessionsHostUpgrade,
  sumFilteredAlreadyImportedCount,
} from "@/components/import-session-sheet-view-model";

const IMPORT_SHEET_SNAP_POINTS = ["70%", "92%"];
const DISABLED_ACCESSIBILITY_STATE = { disabled: true };
/** Long enough that a typed word is one request, short enough to feel live. */
const SEARCH_DEBOUNCE_MS = 200;

type RecentProviderSessionsClient = Pick<
  DaemonClient,
  "fetchRecentProviderSessions" | "importAgent"
> &
  Partial<Pick<DaemonClient, "fetchAgents">>;

type ImportedAgent = Awaited<ReturnType<RecentProviderSessionsClient["importAgent"]>>;

interface ImportSessionSheetProps {
  visible: boolean;
  client: RecentProviderSessionsClient | null;
  serverId: string | null;
  cwd?: string | null;
  workspaceId?: string | null;
  /** Each import gets a fresh workspace instead of joining the one open at its directory. */
  newWorkspace?: boolean;
  onClose: () => void;
  /** The agent belongs to the workspace the sheet was opened from; open it here. */
  onImportedAgent?: (agentId: string) => void;
  /** The agent belongs to its own workspace; open that workspace and navigate. */
  onImported?: (agent: ImportedAgent) => void;
}

type SessionsQueryKey = ReadonlyArray<string | number | null>;

function buildSessionsQueryRoot(serverId: string | null, cwd: string | null) {
  return ["recent-provider-sessions", serverId, cwd] as const;
}

function buildSessionsQueryKey(input: {
  serverId: string | null;
  cwd: string | null;
  query: string;
  limit: number;
  provider?: string;
}): SessionsQueryKey {
  return [
    ...buildSessionsQueryRoot(input.serverId, input.cwd),
    input.query,
    input.limit,
    ...(input.provider === undefined ? [] : [input.provider]),
  ];
}

function buildSessionsQueriesConfig(args: {
  queryClient: QueryClient;
  providersToFetch: AgentProvider[] | null;
  visible: boolean;
  client: RecentProviderSessionsClient | null;
  serverId: string | null;
  cwd: string | null;
  query: string;
  limit: number;
  hostDisconnectedMessage?: string;
}) {
  const { queryClient, providersToFetch, visible, client, serverId, cwd, query, limit } = args;
  const { hostDisconnectedMessage } = args;
  if (providersToFetch === null) return [];
  const enabled = visible && Boolean(client);
  const previousLimit = previousPageLimit(limit);
  const defaultStaleTime = queryClient.getDefaultOptions().queries?.staleTime;
  return providersToFetch.map((provider) => {
    const queryKey = buildSessionsQueryKey({ serverId, cwd, query, limit, provider });
    return queryOptions({
      queryKey,
      enabled,
      // Let the user retry a failed listing without an automatic retry loop.
      retry: false,
      // An import can invalidate an inactive host. Refresh its listing when observed again.
      refetchOnMount: true,
      refetchInterval: enabled && !query ? 20000 : false,
      // While Load more fetches the next page, keep showing the page it grew from. React Query's
      // keepPreviousData cannot do this here: useQueries gives a changed key a new observer, which
      // has no previous data, so the rows would vanish and the list would remount at the top.
      placeholderData: () => {
        if (previousLimit === null) return undefined;
        const previous = queryClient.getQueryData<SessionsListing>(
          buildSessionsQueryKey({ serverId, cwd, query, limit: previousLimit, provider }),
        );
        return previous?.response ? { response: previous.response, requestError: null } : undefined;
      },
      // Refetch failed listings when the sheet reopens.
      staleTime: (listingQuery) => {
        if (listingQuery.state.data?.requestError != null) return 0;
        if (typeof defaultStaleTime !== "function") return defaultStaleTime ?? 0;
        const cachedQuery = queryClient.getQueryCache().get(listingQuery.queryHash);
        return cachedQuery ? defaultStaleTime(cachedQuery) : 0;
      },
      queryFn: async (): Promise<SessionsListing> => {
        try {
          if (!client) {
            throw new Error(
              hostDisconnectedMessage ?? i18n.t("workspace.terminal.hostDisconnected"),
            );
          }
          const response = await client.fetchRecentProviderSessions({
            ...(cwd ? { cwd } : {}),
            providers: [provider],
            limit,
            ...(query ? { query } : {}),
          });
          return { response, requestError: null };
        } catch (error) {
          // Cache the last outcome so a new fetch cannot clear the error row.
          return {
            response: queryClient.getQueryData<SessionsListing>(queryKey)?.response,
            requestError: error instanceof Error ? error.message : String(error),
          };
        }
      },
    });
  });
}

interface SheetStatusMessagesProps {
  isClientReady: boolean;
  isSnapshotUnsupported: boolean;
  hasNoImportableProviders: boolean;
  isLoadingSessions: boolean;
  hasRows: boolean;
  importErrored: boolean;
}

function SheetStatusMessages({
  isClientReady,
  isSnapshotUnsupported,
  hasNoImportableProviders,
  isLoadingSessions,
  hasRows,
  importErrored,
}: SheetStatusMessagesProps) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  if (!isClientReady) {
    return <Text style={styles.statusText}>{t("importSession.status.connectHost")}</Text>;
  }
  if (isSnapshotUnsupported) {
    return <Text style={styles.statusText}>{t("importSession.status.updateHost")}</Text>;
  }
  return (
    <>
      {hasNoImportableProviders ? (
        <Text style={styles.statusText}>{t("importSession.status.noProviders")}</Text>
      ) : null}
      {isLoadingSessions && !hasRows ? (
        <View style={styles.statusRow}>
          <LoadingSpinner color={theme.colors.foregroundMuted} />
          <Text style={styles.statusText}>{t("importSession.status.loading")}</Text>
        </View>
      ) : null}
      {importErrored ? (
        <Text style={styles.statusText}>{t("importSession.status.failedImport")}</Text>
      ) : null}
    </>
  );
}

function ProviderErrorBanner({
  rows,
  onRetry,
}: {
  rows: ReadonlyArray<ProviderErrorRow>;
  onRetry: (provider: string) => void;
}) {
  return (
    <View style={styles.errorBanner} testID="import-session-provider-errors">
      {rows.map((row) => (
        <ProviderErrorBannerRow key={row.provider} row={row} onRetry={onRetry} />
      ))}
    </View>
  );
}

function ProviderErrorBannerRow({
  row,
  onRetry,
}: {
  row: ProviderErrorRow;
  onRetry: (provider: string) => void;
}) {
  const { t } = useTranslation();
  const handleRetry = useCallback(() => onRetry(row.provider), [onRetry, row.provider]);
  return (
    <View style={styles.errorRow}>
      <View style={styles.errorContent}>
        <Text style={styles.errorText}>
          {t("importSession.status.failedProvider", { provider: row.label })}
        </Text>
        {row.message ? (
          <Text style={styles.errorDetail} selectable>
            {row.message}
          </Text>
        ) : null}
      </View>
      <Button
        variant="ghost"
        size="sm"
        onPress={handleRetry}
        loading={row.retrying}
        testID={`import-session-retry-${row.provider}`}
      >
        {t("common.actions.retry")}
      </Button>
    </View>
  );
}

function ScopeSubtitle({
  hostLabel,
  isScoped,
  onShowAll,
}: {
  hostLabel: string;
  isScoped: boolean;
  onShowAll: () => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.subtitleRow}>
      <Text style={styles.subtitleText} numberOfLines={1} testID="import-session-scope">
        {isScoped
          ? t("importSession.scope.workspace")
          : t("importSession.scope.host", { host: hostLabel })}
      </Text>
      {isScoped ? (
        <Button
          variant="ghost"
          size="sm"
          onPress={onShowAll}
          testID="import-session-show-all"
          style={styles.subtitleAction}
        >
          {t("importSession.actions.showAll")}
        </Button>
      ) : null}
    </View>
  );
}

function SheetEmptyState({ title }: { title: string }) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.emptyState} testID="import-session-empty-state">
      <View style={styles.emptyStateIcon}>
        <Inbox size={theme.iconSize.lg} color={theme.colors.foregroundMuted} />
      </View>
      <Text style={styles.emptyStateTitle}>{title}</Text>
    </View>
  );
}

function ImportSessionSheetRow({
  serverId,
  entry,
  disabled,
  importing,
  busy,
  wait,
  folder,
  onImportSession,
}: {
  serverId: string | null;
  entry: FetchRecentProviderSessionEntry;
  disabled: boolean;
  importing: boolean;
  busy: boolean;
  wait: ImportWait;
  /** The row's directory, shown only when rows can come from more than one. */
  folder: string | null;
  onImportSession: (entry: FetchRecentProviderSessionEntry) => void;
}) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const title = getSessionTitle(entry);
  const promptPreview = getPromptPreview(entry);
  const ProviderIcon = useProviderIcon(entry.providerId, serverId);
  const accessibilityState = useMemo(
    () => (disabled ? DISABLED_ACCESSIBILITY_STATE : undefined),
    [disabled],
  );
  const handlePress = useCallback(() => {
    onImportSession(entry);
  }, [entry, onImportSession]);
  const pressableStyle = useCallback(
    ({ pressed, hovered = false }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.row,
      Boolean(hovered) && styles.rowHovered,
      pressed && styles.rowPressed,
    ],
    [],
  );

  if (busy)
    return <BusySession wait={wait} entry={entry} onRetry={handlePress} disabled={disabled} />;
  return (
    <Pressable
      disabled={disabled}
      onPress={handlePress}
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      style={pressableStyle}
      testID={`import-session-session-${entry.providerId}-${entry.providerHandleId}`}
    >
      <View style={styles.rowIconWrap}>
        <ProviderIcon size={theme.iconSize.md} color={theme.colors.foregroundMuted} />
      </View>
      <View style={styles.rowContent}>
        <View style={styles.rowHeader}>
          <Text style={styles.rowTitle} numberOfLines={1}>
            {title}
          </Text>
          {importing ? (
            <Text style={styles.rowMeta}>{t("importSession.row.importing")}</Text>
          ) : (
            <ImportSessionActivityTime date={entry.lastActivityAt} />
          )}
        </View>
        <Text style={styles.rowPreview} numberOfLines={2}>
          {promptPreview}
        </Text>
        {folder ? (
          <Text
            style={styles.rowFolder}
            numberOfLines={1}
            testID={`import-session-row-folder-${entry.providerId}-${entry.providerHandleId}`}
          >
            {folder}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

// Native sheets can render outside the caller's context tree.
interface ImportWait {
  remaining: number;
  toggle: () => void;
}

function BusySession({
  wait,
  entry,
  onRetry,
  disabled,
}: {
  entry: FetchRecentProviderSessionEntry;
  wait: ImportWait;
  onRetry: () => void;
  disabled: boolean;
}) {
  const [since] = useState(Date.now);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const tick = setInterval(() => setElapsed(Math.floor((Date.now() - since) / 1000)), 1000);
    return () => clearInterval(tick);
  }, [since]);
  const [helpOpen, setHelpOpen] = useState(false);
  const toggleHelp = useCallback(() => setHelpOpen((open) => !open), []);
  const first = entry.firstPromptPreview?.trim();
  const last = entry.lastPromptPreview?.trim();
  const [expanded, setExpanded] = useState(false);
  const toggle = useCallback(() => setExpanded((v) => !v), []);
  return (
    <View style={styles.busyPanel} testID="import-session-busy">
      <Text style={styles.busyTitle} numberOfLines={2}>
        {getSessionTitle(entry)}
      </Text>
      <Text accessibilityRole="alert" style={styles.errorText}>
        会话服务报告当前不可写，客户端暂时无法确认占用进程
      </Text>
      <Text style={styles.rowPreview}>导入时未取得会话写入权 · 已等待 {elapsed} 秒</Text>
      <Text style={styles.rowPreview}>
        会话来源 · {entry.providerLabel || entry.providerId}（无法确认占用进程）{"\n"}
        即使任务已完成、窗口已关闭，后台仍可能继续占用这条会话。
      </Text>
      <Button variant="ghost" size="sm" onPress={toggleHelp} testID="import-session-help">
        {helpOpen ? "收起说明" : "如何解除占用？"}
      </Button>
      {helpOpen ? (
        <View>
          <Text selectable style={styles.rowPreview}>
            会话 ID · {entry.providerHandleId}
          </Text>
          <Text selectable style={styles.rowPreview}>
            目录 · {entry.cwd}
          </Text>
          <Text style={styles.rowPreview}>
            如果已在 LMP 中打开，刷新列表后点「直接打开」。否则，请在电脑上核对目录和会话
            ID。若原客户端支持，请在任务结束后关闭这一条会话，再点「重试导入」。
          </Text>
          <Text style={styles.rowPreview}>
            LMP 无法替其他客户端释放写入权。结束后台进程会影响其他会话。
          </Text>
        </View>
      ) : null}
      <Text style={styles.rowPreview}>等待期间请保持此页在前台。</Text>
      <Text style={styles.rowPreview}>
        {wait.remaining
          ? `每 10 秒重试一次，还可重试 ${wait.remaining} 次。关闭导入页会停止等待。`
          : "保持导入页打开，最多自动重试 12 次。"}
      </Text>
      <Button size="sm" disabled={disabled} onPress={wait.toggle} testID="import-session-wait">
        {wait.remaining ? "停止等待" : "等待并自动导入"}
      </Button>
      {expanded ? (
        <View>
          {first ? (
            <Text selectable style={styles.rowPreview}>
              首条提问 · {first}
            </Text>
          ) : null}
          {last && last !== first ? (
            <Text selectable style={styles.rowPreview}>
              最近提问 · {last}
            </Text>
          ) : null}
        </View>
      ) : null}
      <View style={styles.errorRow}>
        {first || last ? (
          <Button variant="ghost" size="sm" onPress={toggle} testID="import-session-preview">
            {expanded ? "收起摘要" : "只读摘要"}
          </Button>
        ) : null}
        <Button size="sm" disabled={disabled} onPress={onRetry} testID="import-session-retry-busy">
          重试导入
        </Button>
      </View>
    </View>
  );
}

function ImportSessionActivityTime({ date }: { date: string }) {
  const label = useTimeAgo(new Date(date));
  return <Text style={styles.rowMeta}>{label}</Text>;
}

function getSessionRowKey(entry: FetchRecentProviderSessionEntry): string {
  return `${entry.providerId}:${entry.providerHandleId}`;
}

function hasListHeader(
  input: SheetStatusMessagesProps & {
    showFilter: boolean;
    hasProviderErrors: boolean;
  },
): boolean {
  return (
    input.showFilter ||
    !input.isClientReady ||
    input.isSnapshotUnsupported ||
    input.hasNoImportableProviders ||
    (input.isLoadingSessions && !input.hasRows) ||
    input.importErrored ||
    input.hasProviderErrors
  );
}

function SessionRows({
  visible,
  onClose,
  header,
  listHeader,
  listFooter,
  serverId,
  entries,
  disabled,
  importingSessionKey,
  busyKey,
  wait,
  resolveFolder,
  onImportSession,
}: {
  visible: boolean;
  onClose: () => void;
  header: SheetHeader;
  listHeader: ReactNode;
  listFooter: ReactNode;
  serverId: string | null;
  entries: ReadonlyArray<FetchRecentProviderSessionEntry>;
  disabled: boolean;
  importingSessionKey: string | null;
  busyKey: string | null;
  wait: ImportWait;
  resolveFolder: (entry: FetchRecentProviderSessionEntry) => string | null;
  onImportSession: (entry: FetchRecentProviderSessionEntry) => void;
}) {
  // Keep short results content-sized; only long lists need a bounded viewport.
  const virtualized = ImportSessionList !== null && entries.length > 8;
  const renderSessionRow = useCallback(
    (entry: FetchRecentProviderSessionEntry) => (
      <ImportSessionSheetRow
        key={getSessionRowKey(entry)}
        serverId={serverId}
        entry={entry}
        disabled={disabled}
        wait={wait}
        busy={busyKey === getSessionRowKey(entry)}
        importing={importingSessionKey === getSessionRowKey(entry)}
        folder={resolveFolder(entry)}
        onImportSession={onImportSession}
      />
    ),
    [serverId, disabled, importingSessionKey, busyKey, wait, resolveFolder, onImportSession],
  );
  const renderItem = useCallback(
    (item: FetchRecentProviderSessionEntry) => (
      <View style={styles.listRow}>{renderSessionRow(item)}</View>
    ),
    [renderSessionRow],
  );
  const virtualHeader = useMemo(
    () => (listHeader ? <View style={styles.listHeader}>{listHeader}</View> : null),
    [listHeader],
  );
  const virtualFooter = useMemo(
    () => <View style={styles.listFooter}>{listFooter}</View>,
    [listFooter],
  );

  return (
    <AdaptiveModalSheet
      visible={visible}
      onClose={onClose}
      header={header}
      testID="import-session-sheet"
      desktopMaxWidth={560}
      desktopHeight={virtualized ? "85%" : undefined}
      snapPoints={IMPORT_SHEET_SNAP_POINTS}
      scrollable={!virtualized}
      contentStyle={virtualized ? styles.listBody : undefined}
    >
      {ImportSessionList && virtualized ? (
        <View style={styles.list}>
          <ImportSessionList
            data={entries}
            keyExtractor={getSessionRowKey}
            renderItem={renderItem}
            header={virtualHeader}
            footer={virtualFooter}
          />
        </View>
      ) : (
        <>
          {listHeader}
          {entries.length > 0 ? (
            <View style={styles.smallList}>{entries.map(renderSessionRow)}</View>
          ) : null}
          {listFooter}
        </>
      )}
    </AdaptiveModalSheet>
  );
}

// eslint-disable-next-line complexity
export function ImportSessionSheet({
  visible,
  client,
  serverId,
  cwd,
  workspaceId,
  newWorkspace = false,
  onClose,
  onImportedAgent,
  onImported,
}: ImportSessionSheetProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { theme } = useUnistyles();

  // "Show all" widens a workspace-scoped sheet to the whole host. The sheet's own
  // `cwd` stays the scope it was opened with, because that is what decides where
  // an imported agent lands.
  const [isShowingAllDirectories, setIsShowingAllDirectories] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [selectedProvider, setSelectedProvider] = useState<string>(ALL_FILTER_VALUE);

  const scopeCwd = isShowingAllDirectories ? null : (cwd ?? null);
  const supportsSearch = useHostFeature(serverId, "importSessionSearch");
  const query = useDebouncedValue(supportsSearch ? searchInput : "", SEARCH_DEBOUNCE_MS).trim();

  useEffect(() => {
    if (visible) return;
    setIsShowingAllDirectories(false);
    setSearchInput("");
  }, [visible]);

  const [page, setPage] = useState({ cwd: scopeCwd, query, limit: PER_PROVIDER_LIMIT });
  let pageLimit = page.limit;
  const pageScopeChanged = page.cwd !== scopeCwd || page.query !== query;
  // Reset before React Query observes the new scope. An effect starts a request
  // at the previous scope's larger limit before resetting it to page one.
  if (pageScopeChanged) {
    pageLimit = PER_PROVIDER_LIMIT;
    setPage({ cwd: scopeCwd, query, limit: PER_PROVIDER_LIMIT });
  }

  const { entries: snapshotEntries, supportsSnapshot } = useProvidersSnapshot(serverId, {
    cwd: scopeCwd,
    enabled: visible,
  });
  const supportsWorkspaceTarget = useHostFeature(serverId, "importSessionWorkspaceTarget");
  const requiresHostUpgrade = requiresImportSessionsHostUpgrade({
    supportsSnapshot,
    workspaceId,
    supportsWorkspaceTarget,
  });

  const providersToFetch = useMemo(
    () => (requiresHostUpgrade ? null : resolveProvidersToFetch(supportsSnapshot, snapshotEntries)),
    [requiresHostUpgrade, supportsSnapshot, snapshotEntries],
  );

  const providerLabelById = useMemo(
    () => buildProviderLabelMap(snapshotEntries),
    [snapshotEntries],
  );

  const sessionsQueryRoot = useMemo(
    () => buildSessionsQueryRoot(serverId, scopeCwd),
    [serverId, scopeCwd],
  );

  const queriesConfig = useMemo(
    () =>
      buildSessionsQueriesConfig({
        queryClient,
        providersToFetch,
        visible,
        client,
        serverId,
        cwd: scopeCwd,
        query,
        limit: pageLimit,
        hostDisconnectedMessage: t("workspace.terminal.hostDisconnected"),
      }),
    [queryClient, providersToFetch, visible, client, serverId, scopeCwd, query, pageLimit, t],
  );

  const queries = useQueries({ queries: queriesConfig });

  const waitingForWriter = useRef(false);
  const managed = useQuery({
    queryKey: ["lmp-open-sessions", serverId],
    enabled: visible && !!client?.fetchAgents && !!serverId && !newWorkspace,
    gcTime: 0,
    staleTime: 0,
    retry: false,
    refetchInterval: () => (waitingForWriter.current ? 2500 : 10000),
    queryFn: async ({ signal }) => {
      const agents: ImportedAgent[] = [];
      if (!client?.fetchAgents) return agents;
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const result = await client.fetchAgents({
          scope: "active",
          page: { limit: 100, ...(cursor ? { cursor } : {}) },
          signal,
        });
        for (const { agent } of result.entries) {
          if (
            !agent.archivedAt &&
            !agent.internal &&
            !agent.background &&
            agent.status !== "closed" &&
            (agent.persistence || agent.status === "running")
          )
            agents.push(agent);
        }
        cursor = result.pageInfo.hasMore ? (result.pageInfo.nextCursor ?? undefined) : undefined;
        if (!cursor || seen.has(cursor)) break;
        seen.add(cursor);
      } while (!signal.aborted);
      return agents;
    },
  });
  const direct = new Map<string, ImportedAgent>();
  const aggregatedEntries = aggregateSessionEntries(queries);
  if (visible && client?.fetchAgents && !newWorkspace && !managed.isError) {
    for (const agent of managed.data ?? []) {
      if (scopeCwd && agent.cwd !== scopeCwd) continue;
      const handle =
        agent.persistence?.nativeHandle || agent.persistence?.sessionId || "lmp-agent:" + agent.id;
      if (agent.persistence && agent.provider !== agent.persistence.provider) continue;
      const key = agent.provider + ":" + handle;
      if (direct.has(key)) continue;
      const index = aggregatedEntries.findIndex((row) => getSessionRowKey(row) === key);
      if (index >= 0 && aggregatedEntries[index].cwd !== agent.cwd) continue;
      if (
        index < 0 &&
        query &&
        ![agent.title, agent.cwd, handle].some((value) =>
          value?.toLowerCase().includes(query.toLowerCase()),
        )
      )
        continue;
      const row: FetchRecentProviderSessionEntry = {
        providerId: agent.provider,
        providerLabel: providerLabelById.get(agent.provider) ?? agent.provider,
        providerHandleId: handle,
        cwd: agent.cwd,
        title: agent.title || aggregatedEntries[index]?.title || "电脑端会话",
        firstPromptPreview: null,
        lastPromptPreview:
          agent.status === "running" ? "正在执行 · 直接打开" : "已在 LMP 中 · 直接打开",
        lastActivityAt: agent.updatedAt,
      };
      direct.set(key, agent);
      if (index >= 0) aggregatedEntries[index] = row;
      else aggregatedEntries.push(row);
    }
    aggregatedEntries.sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt));
  }
  const totalAlreadyImportedCount = useMemo(
    () => sumFilteredAlreadyImportedCount(queries),
    [queries],
  );

  const filterProviders = useMemo(() => [...(providersToFetch ?? [])].sort(), [providersToFetch]);
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const filterAnchorRef = useRef<View>(null);

  useEffect(() => {
    if (
      !visible ||
      (selectedProvider !== ALL_FILTER_VALUE && !filterProviders.includes(selectedProvider))
    ) {
      setSelectedProvider(ALL_FILTER_VALUE);
    }
  }, [visible, filterProviders, selectedProvider]);

  const visibleEntries = useMemo(() => {
    if (selectedProvider === ALL_FILTER_VALUE) return aggregatedEntries;
    return aggregatedEntries.filter((entry) => entry.providerId === selectedProvider);
  }, [aggregatedEntries, selectedProvider]);

  const projectServerIds = useMemo(() => (serverId ? [serverId] : []), [serverId]);
  const hostProjects = useHostProjects(projectServerIds);
  const directoryProjects = useMemo<DirectoryProject[]>(
    () =>
      hostProjects.map((project) => ({
        rootPath: project.iconWorkingDir,
        name: project.projectName,
      })),
    [hostProjects],
  );

  // A scoped sheet only lists one directory, so naming it on every row is noise.
  const showRowFolders = scopeCwd === null;
  const resolveFolder = useCallback(
    (entry: FetchRecentProviderSessionEntry) =>
      showRowFolders
        ? formatDirectoryLabel(resolveDirectoryLabel(entry.cwd, directoryProjects))
        : null,
    [showRowFolders, directoryProjects],
  );

  const filterComboboxOptions = useMemo<ComboboxOption[]>(
    () => [
      { id: ALL_FILTER_VALUE, label: t("importSession.filters.all") },
      ...filterProviders.map((provider) => ({
        id: provider,
        label: providerLabelById.get(provider) ?? provider,
      })),
    ],
    [filterProviders, providerLabelById, t],
  );

  const selectedProviderLabel = useMemo(
    () =>
      filterComboboxOptions.find((opt) => opt.id === selectedProvider)?.label ??
      t("importSession.filters.all"),
    [filterComboboxOptions, selectedProvider, t],
  );

  const handleFilterOpen = useCallback(() => setIsFilterOpen(true), []);

  const filterTriggerStyle = useCallback(
    ({ pressed, hovered = false }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.filterTrigger,
      Boolean(hovered) && styles.filterTriggerHovered,
      pressed && styles.filterTriggerPressed,
    ],
    [],
  );

  const handleFilterSelect = useCallback((id: string) => {
    setSelectedProvider(id);
    setIsFilterOpen(false);
  }, []);

  const getProviderIcon = useProviderIcons(serverId);
  const SelectedProviderIcon = useProviderIcon(selectedProvider, serverId);
  const filterOptionIcons = useMemo(() => {
    const map = new Map<string, React.ReactNode>();
    map.set(ALL_FILTER_VALUE, <Layers size={14} color={theme.colors.foregroundMuted} />);
    for (const provider of filterProviders) {
      const ProviderIcon = getProviderIcon(provider);
      map.set(provider, <ProviderIcon size={14} color={theme.colors.foregroundMuted} />);
    }
    return map;
  }, [filterProviders, getProviderIcon, theme.colors.foregroundMuted]);

  const renderFilterOption = useCallback(
    ({
      option,
      selected,
      active,
      onPress,
    }: {
      option: ComboboxOption;
      selected: boolean;
      active: boolean;
      onPress: () => void;
    }) => (
      <ComboboxItem
        label={option.label}
        selected={selected}
        active={active}
        onPress={onPress}
        leadingSlot={filterOptionIcons.get(option.id)}
      />
    ),
    [filterOptionIcons],
  );

  const importMutation = useMutation({
    retry: false,
    mutationKey: ["session-import", serverId, workspaceId, cwd],
    mutationFn: async (entry: FetchRecentProviderSessionEntry) => {
      if (!client) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      if (!entry.cwd) {
        throw new Error("Session is missing a working directory");
      }
      const target = resolveImportTarget({
        entryCwd: entry.cwd,
        workspaceCwd: cwd,
        workspaceId,
        isScopedListing: scopeCwd !== null,
        newWorkspace,
      });
      const agent = await client.importAgent({
        providerId: entry.providerId,
        providerHandleId: entry.providerHandleId,
        cwd: entry.cwd,
        ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}),
        ...(target.newWorkspace ? { newWorkspace: true } : {}),
      });
      // A pending import keeps the listing and navigation from the host it was sent to.
      void queryClient.invalidateQueries({
        queryKey: sessionsQueryRoot,
        refetchType: "none",
      });
      onClose();
      if (target.crossWorkspace) {
        onImported?.(agent);
      } else {
        onImportedAgent?.(agent.id);
      }
    },
  });

  const { reset: resetImport } = importMutation;

  const busyKey =
    importMutation.isError &&
    importMutation.variables &&
    importMutation.error instanceof Error &&
    /already has an active writer/i.test(importMutation.error.message)
      ? getSessionRowKey(importMutation.variables)
      : null;
  const [waiting, setWaiting] = useState<{ key: string; remaining: number } | null>(null);
  const { mutate, variables, isPending } = importMutation;
  const toggleWait = useCallback(() => {
    setWaiting((old) => (old || !busyKey ? null : { key: busyKey, remaining: 12 }));
  }, [busyKey]);
  // A writer error is a point-in-time result. Never release a live writer or
  // retry an import unless the user requested it.
  // Another device may have finished opening this thread while we were importing.
  const refreshManaged = managed.refetch;
  useEffect(() => {
    waitingForWriter.current = !!busyKey && visible;
    if (visible && busyKey && !newWorkspace && client?.fetchAgents && serverId) {
      const poll = () => {
        if (!AppState.currentState || AppState.currentState === "active") {
          void refreshManaged({ cancelRefetch: false });
        }
      };
      poll();
      const subscription = AppState.addEventListener("change", (status) => {
        if (status === "active") poll();
      });
      return () => subscription.remove();
    }
  }, [visible, busyKey, newWorkspace, client, serverId, refreshManaged]);
  const alreadyManaged = !!busyKey && direct.has(busyKey);
  useEffect(() => {
    if (!busyKey || !visible || isPending) return;
    if (alreadyManaged) {
      setWaiting(null);
      resetImport();
      return;
    }
    if (waiting) return;
    const expire = setTimeout(resetImport, 15000);
    return () => clearTimeout(expire);
  }, [busyKey, alreadyManaged, visible, isPending, waiting, resetImport]);
  const waitControls = useMemo(
    () => ({ remaining: waiting?.remaining ?? 0, toggle: toggleWait }),
    [waiting, toggleWait],
  );
  useEffect(() => {
    setWaiting(null);
    resetImport();
  }, [serverId, client, workspaceId, cwd, scopeCwd, newWorkspace, visible, resetImport]);
  const waitingListed =
    !!waiting &&
    !direct.has(waiting.key) &&
    visibleEntries.some((entry) => getSessionRowKey(entry) === waiting.key);
  useEffect(() => {
    if (!waiting || isPending) return;
    if (!visible || !client || !variables || waiting.key !== busyKey || !waitingListed) {
      setWaiting(null);
      return;
    }
    const timer = setTimeout(() => {
      if (AppState.currentState && AppState.currentState !== "active") {
        setWaiting(null);
        return;
      }
      setWaiting(waiting.remaining > 1 ? { ...waiting, remaining: waiting.remaining - 1 } : null);
      mutate(variables);
    }, 10000);
    return () => clearTimeout(timer);
  }, [waiting, isPending, visible, client, variables, busyKey, waitingListed, mutate]);
  const showImportError = importMutation.isError && !busyKey;
  const importingSessionKey =
    importMutation.isPending && importMutation.variables
      ? `${importMutation.variables.providerId}:${importMutation.variables.providerHandleId}`
      : null;

  const handleImportSession = useCallback(
    (entry: FetchRecentProviderSessionEntry) => {
      setWaiting(null);
      const existing = direct.get(getSessionRowKey(entry));
      if (existing) {
        onClose();
        if (onImportedAgent && (existing.workspaceId === workspaceId || !onImported)) {
          onImportedAgent(existing.id);
        } else {
          onImported?.(existing);
        }
        return;
      }
      importMutation.mutate(entry);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [direct, importMutation, onClose, onImported, onImportedAgent, workspaceId],
  );

  const providerErrorRows = useMemo(
    () => collectProviderErrorRows(providersToFetch, queries, providerLabelById),
    [queries, providersToFetch, providerLabelById],
  );

  // Every query settles, errors included, so this stops turning (#2512).
  const isRefreshing = queries.some((providerQuery) => providerQuery.isFetching);

  const handleRefresh = useCallback(() => {
    if (busyKey && !waiting && !isPending) resetImport();
    void queryClient.invalidateQueries({ queryKey: ["lmp-open-sessions", serverId] });
    void queryClient.invalidateQueries({ queryKey: sessionsQueryRoot });
  }, [queryClient, sessionsQueryRoot, serverId, busyKey, waiting, isPending, resetImport]);

  const handleRetryProvider = useCallback(
    (provider: string) => {
      void queryClient.refetchQueries({
        queryKey: buildSessionsQueryKey({
          serverId,
          cwd: scopeCwd,
          query,
          limit: pageLimit,
          provider,
        }),
      });
    },
    [pageLimit, query, queryClient, scopeCwd, serverId],
  );

  const handleShowAll = useCallback(() => setIsShowingAllDirectories(true), []);
  const handleLoadMore = useCallback(() => {
    setPage((current) => ({ ...current, limit: nextPageLimit(current.limit) }));
  }, []);

  const hosts = useHosts();
  const hostLabel = useMemo(
    () => hosts.find((host) => host.serverId === serverId)?.label ?? serverId ?? "",
    [hosts, serverId],
  );

  const header = useMemo<SheetHeader>(
    () => ({
      title: t("importSession.title"),
      subtitle: (
        <ScopeSubtitle
          hostLabel={hostLabel}
          isScoped={scopeCwd !== null}
          onShowAll={handleShowAll}
        />
      ),
      ...(supportsSearch
        ? {
            search: {
              onChange: setSearchInput,
              placeholder: t("importSession.searchPlaceholder"),
              // The compact sheet keeps its content mounted while hidden, so the
              // field has to be told to drop the text the state already dropped.
              resetKey: visible ? "open" : "closed",
              testID: "import-session-search",
            },
          }
        : {}),
      actions: (
        <SheetHeaderIconButton
          icon={RotateCw}
          label={t("importSession.actions.refresh")}
          onPress={handleRefresh}
          busy={isRefreshing}
          testID="import-session-refresh"
        />
      ),
    }),
    [handleRefresh, handleShowAll, hostLabel, isRefreshing, scopeCwd, supportsSearch, t, visible],
  );

  const isSnapshotUnsupported = requiresHostUpgrade;
  const isWaitingForSnapshot = supportsSnapshot && snapshotEntries === undefined;
  const hasNoImportableProviders = providersToFetch !== null && providersToFetch.length === 0;
  const isQueryingProviders = queries.length > 0;
  const isLoadingSessions =
    isWaitingForSnapshot ||
    (isQueryingProviders &&
      queries.some((providerQuery) => providerQuery.isLoading || providerQuery.isPending));
  const allQueriesErrored =
    isQueryingProviders &&
    queries.every((providerQuery) => providerQuery.data?.requestError != null);
  const allQueriesSettled =
    isQueryingProviders &&
    queries.every((providerQuery) => !providerQuery.isLoading && !providerQuery.isPending);
  const { showEmptyState, emptyStateTitle } = computeEmptyState({
    isLoadingSessions,
    allQueriesErrored,
    isQueryingProviders,
    allQueriesSettled,
    selectedProvider,
    hasQuery: query.length > 0,
    aggregatedCount: aggregatedEntries.length,
    visibleCount: visibleEntries.length,
    totalAlreadyImportedCount,
    providerLabelById,
  });
  const showFilter = filterProviders.length > 1;
  const showLoadMore = hasMoreSessions(queries, pageLimit);
  const showListHeader = hasListHeader({
    showFilter,
    isClientReady: Boolean(client),
    isSnapshotUnsupported,
    hasNoImportableProviders,
    isLoadingSessions,
    hasRows: visibleEntries.length > 0,
    importErrored: showImportError,
    hasProviderErrors: providerErrorRows.length > 0,
  });
  const listHeader = useMemo(
    () =>
      showListHeader ? (
        <View style={styles.listHeaderContent}>
          {showFilter ? (
            <View ref={filterAnchorRef} collapsable={false} style={styles.filterTriggerWrap}>
              <Pressable
                onPress={handleFilterOpen}
                style={filterTriggerStyle}
                testID="import-session-filter-trigger"
                accessibilityRole="button"
                accessibilityLabel={`Filter: ${selectedProviderLabel}`}
              >
                {selectedProvider === ALL_FILTER_VALUE ? (
                  <Layers size={14} color={theme.colors.foregroundMuted} />
                ) : (
                  <SelectedProviderIcon size={14} color={theme.colors.foregroundMuted} />
                )}
                <Text style={styles.filterTriggerText} numberOfLines={1}>
                  {selectedProviderLabel}
                </Text>
                <ChevronDown size={14} color={theme.colors.foregroundMuted} />
              </Pressable>
              <Combobox
                options={filterComboboxOptions}
                value={selectedProvider}
                onSelect={handleFilterSelect}
                renderOption={renderFilterOption}
                searchable={false}
                title="Filter by provider"
                open={isFilterOpen}
                onOpenChange={setIsFilterOpen}
                anchorRef={filterAnchorRef}
                desktopPlacement="bottom-start"
                desktopPreventInitialFlash
              />
            </View>
          ) : null}
          <SheetStatusMessages
            isClientReady={Boolean(client)}
            isSnapshotUnsupported={isSnapshotUnsupported}
            hasNoImportableProviders={hasNoImportableProviders}
            isLoadingSessions={isLoadingSessions}
            hasRows={visibleEntries.length > 0}
            importErrored={showImportError}
          />
          {providerErrorRows.length > 0 ? (
            <ProviderErrorBanner rows={providerErrorRows} onRetry={handleRetryProvider} />
          ) : null}
        </View>
      ) : null,
    [
      showListHeader,
      showFilter,
      filterTriggerStyle,
      handleFilterOpen,
      selectedProvider,
      theme.colors.foregroundMuted,
      SelectedProviderIcon,
      selectedProviderLabel,
      filterComboboxOptions,
      handleFilterSelect,
      renderFilterOption,
      isFilterOpen,
      client,
      isSnapshotUnsupported,
      hasNoImportableProviders,
      isLoadingSessions,
      visibleEntries.length,
      showImportError,
      providerErrorRows,
      handleRetryProvider,
    ],
  );
  const listFooter = useMemo(
    () => (
      <>
        {showLoadMore ? (
          <View style={styles.footer}>
            <Button
              variant="ghost"
              onPress={handleLoadMore}
              disabled={isRefreshing}
              testID="import-session-load-more"
            >
              {t("importSession.actions.loadMore")}
            </Button>
          </View>
        ) : null}
        {showEmptyState ? <SheetEmptyState title={emptyStateTitle} /> : null}
      </>
    ),
    [showLoadMore, handleLoadMore, isRefreshing, t, showEmptyState, emptyStateTitle],
  );
  return (
    <SessionRows
      wait={waitControls}
      visible={visible}
      onClose={onClose}
      header={header}
      listHeader={listHeader}
      listFooter={listFooter}
      serverId={serverId}
      entries={visibleEntries}
      disabled={importMutation.isPending}
      busyKey={busyKey && !direct.has(busyKey) ? busyKey : null}
      importingSessionKey={importingSessionKey}
      resolveFolder={resolveFolder}
      onImportSession={handleImportSession}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  subtitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minWidth: 0,
  },
  subtitleText: {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  subtitleAction: {
    marginHorizontal: -theme.spacing[2],
  },
  filterTriggerWrap: {
    paddingBottom: theme.spacing[2],
  },
  filterTrigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    alignSelf: "flex-start",
    maxWidth: "100%",
    paddingVertical: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface1,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  filterTriggerHovered: {
    backgroundColor: theme.colors.surface2,
  },
  filterTriggerPressed: {
    backgroundColor: theme.colors.surface3,
  },
  filterTriggerText: {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  listBody: {
    gap: 0,
  },
  list: {
    flex: 1,
    minHeight: 0,
    marginHorizontal: -theme.spacing[2],
  },
  listHeader: {
    marginHorizontal: theme.spacing[2],
    paddingBottom: theme.spacing[4],
  },
  listHeaderContent: {
    gap: theme.spacing[4],
  },
  smallList: {
    gap: theme.spacing[1],
  },
  listFooter: {
    marginHorizontal: theme.spacing[2],
  },
  listRow: {
    marginHorizontal: theme.spacing[2],
    paddingBottom: theme.spacing[1],
  },
  footer: {
    paddingTop: theme.spacing[2],
    alignItems: "center",
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    marginHorizontal: -theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
  },
  rowHovered: {
    backgroundColor: theme.colors.surfaceHover,
  },
  rowPressed: {
    backgroundColor: theme.colors.surfaceSelected,
  },
  rowIconWrap: {
    width: theme.iconSize.md,
    paddingTop: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  rowContent: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  rowHeader: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  rowTitle: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  rowMeta: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  rowPreview: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    lineHeight: 20,
  },
  rowFolder: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
  },
  statusText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  busyTitle: { color: theme.colors.foreground, fontSize: theme.fontSize.base, fontWeight: "600" },
  busyPanel: {
    padding: theme.spacing[3],
    gap: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  errorBanner: {
    marginBottom: theme.spacing[2],
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[3],
  },
  errorRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[1],
  },
  errorContent: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  errorText: {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.palette.red[300],
    fontSize: theme.fontSize.sm,
  },
  errorDetail: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  emptyState: {
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[8],
    paddingHorizontal: theme.spacing[4],
  },
  emptyStateIcon: {
    opacity: 0.6,
    marginBottom: theme.spacing[1],
  },
  emptyStateTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
}));
