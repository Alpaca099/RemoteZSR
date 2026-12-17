import { type Href, router, usePathname } from "expo-router";
import Radio from "lucide-react-native/icons/radio";
import { useCallback, useMemo, useRef } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { SidebarHeaderRow } from "@/components/sidebar/sidebar-header-row";
import { useLmpAccount } from "@/lmp-account/context";
import { PluginSidebarItem } from "@/plugins/sidebar-items";
import { canCreateWorktreeForProjectKind } from "@/projects/host-projects";
import { selectHostFeature } from "@/runtime/host-features";
import { shownSidebarItems, useSidebarArrangement } from "@/sidebar-nav";
import { useActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import { selectWorkspace } from "@/stores/session-store-hooks/selectors";
import { buildNewWorkspaceRoute } from "@/utils/host-routes";

interface SidebarNavRowProps {
  onBeforeNavigate?: () => void;
}

interface SidebarNavRowsProps extends SidebarNavRowProps {
  /** Style for the group wrapper, which the sidebar owns. */
  style?: StyleProp<ViewStyle>;
}

/** The top-level plugin items the user keeps visible, in display order. */
export function useVisibleSidebarNavItems() {
  const { arrangement } = useSidebarArrangement("wide");
  return useMemo(() => shownSidebarItems(arrangement.header), [arrangement]);
}

export function DeviceConnectionSidebarRow({ onBeforeNavigate }: SidebarNavRowProps) {
  const pathname = usePathname();
  const account = useLmpAccount();
  const isActive = pathname === "/devices";

  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    router.navigate("/devices" as Href);
  }, [onBeforeNavigate]);

  const isLive = account?.mode === "desktop" ? account.sharing : Boolean(account?.isConnected);
  let dotStyle = navStyles.dotIdle;
  if (isLive) {
    dotStyle = navStyles.dotOnline;
  } else if (account?.signedIn) {
    dotStyle = navStyles.dotAccent;
  }

  const trailing = useMemo(() => <View style={[navStyles.statusDot, dotStyle]} />, [dotStyle]);

  return (
    <SidebarHeaderRow
      icon={Radio}
      label="设备连接"
      variant="compact"
      isActive={isActive}
      onPress={handlePress}
      trailing={trailing}
      testID="sidebar-device-connection"
    />
  );
}

/**
 * Top-level sidebar navigation: plugin rows (CLI 引擎 / API 路由) plus the unified
 * 设备连接 account & relay control center.
 */
export function SidebarNavRows({ style, onBeforeNavigate }: SidebarNavRowsProps) {
  const visibleItems = useVisibleSidebarNavItems();
  const groupRef = useRef<View | null>(null);

  return (
    <View ref={groupRef} collapsable={false} style={style}>
      {visibleItems.map((item) => (
        <PluginSidebarItem
          key={item.key}
          group={item.group}
          section="header"
          fallbackAnchorRef={groupRef}
          onBeforeNavigate={onBeforeNavigate}
        />
      ))}
      <DeviceConnectionSidebarRow onBeforeNavigate={onBeforeNavigate} />
    </View>
  );
}

const navStyles = StyleSheet.create({
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
  },
  dotOnline: {
    backgroundColor: "#63C789",
  },
  dotAccent: {
    backgroundColor: "#D97757",
  },
  dotIdle: {
    backgroundColor: "#5C544E",
  },
});

export function resolveOpenNewWorkspaceRoute(
  sessionState: ReturnType<typeof useSessionStore.getState>,
  serverId: string | null,
  workspaceId: string | null,
) {
  if (!serverId) {
    return buildNewWorkspaceRoute();
  }

  const activeWorkspace = selectWorkspace(sessionState, serverId, workspaceId);
  // The next workspace starts where the active one is: with no project when it has none.
  if (activeWorkspace?.projectId === null) {
    const noProject = selectHostFeature(sessionState, serverId, "projectlessWorkspaces");
    return buildNewWorkspaceRoute({ serverId, noProject });
  }
  if (!activeWorkspace?.projectId || !activeWorkspace.projectRootPath) {
    return buildNewWorkspaceRoute({ serverId });
  }
  const supportsWorkspaceMultiplicity = selectHostFeature(
    sessionState,
    serverId,
    "workspaceMultiplicity",
  );
  if (
    !supportsWorkspaceMultiplicity &&
    !canCreateWorktreeForProjectKind(activeWorkspace.projectKind)
  ) {
    return buildNewWorkspaceRoute({ serverId });
  }
  return buildNewWorkspaceRoute({
    serverId,
    sourceDirectory: activeWorkspace.projectRootPath,
    projectId: activeWorkspace.projectId,
  });
}

/**
 * Opens New workspace in the active workspace's project when its host can make another one, or
 * with no project when the active workspace has none.
 */
export function useOpenNewWorkspace(onBeforeNavigate?: () => void): () => void {
  const activeWorkspaceSelection = useActiveWorkspaceSelection();
  const activeWorkspaceServerId = activeWorkspaceSelection?.serverId ?? null;
  const activeWorkspaceId = activeWorkspaceSelection?.workspaceId ?? null;

  return useCallback(() => {
    onBeforeNavigate?.();
    router.navigate(
      resolveOpenNewWorkspaceRoute(
        useSessionStore.getState(),
        activeWorkspaceServerId,
        activeWorkspaceId,
      ),
    );
  }, [activeWorkspaceId, activeWorkspaceServerId, onBeforeNavigate]);
}
