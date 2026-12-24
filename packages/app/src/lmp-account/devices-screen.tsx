import { useCallback, useEffect, useRef } from "react";
import { ScrollView, Text, useWindowDimensions, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18next";
import { FormTextInput } from "@/components/ui/form-field";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useHosts } from "@/runtime/host-runtime";
import { buildNewWorkspaceRoute } from "@/utils/host-routes";
import type { Computer, Device } from "./api";
import { AccountActionButton } from "./auth-screens";
import { useLmpAccount, type LmpAccountContextValue } from "./context";
import { SciFiBackdrop, StatusPill, TechCard } from "./sci-fi-backdrop";


function formatDeviceKind(kind?: string): string {
  if (kind === "desktop") return i18n.t("lmpAccount.devices.kindDesktop");
  if (kind === "mobile") return i18n.t("lmpAccount.devices.kindMobile");
  return i18n.t("lmpAccount.devices.kindLegacy");
}

function resolveComputerPill(
  isActive: boolean,
  online: boolean,
): { label: string; tone: "online" | "accent" | "neutral" } {
  if (isActive) return { label: i18n.t("lmpAccount.devices.active"), tone: "online" };
  if (online) return { label: i18n.t("lmpAccount.devices.online"), tone: "accent" };
  return { label: i18n.t("lmpAccount.devices.offline"), tone: "neutral" };
}

function resolveHeroStatusLabel(account: LmpAccountContextValue): string {
  if (account.mode === "desktop") {
    return account.sharing
      ? i18n.t("lmpAccount.devices.sharingOnline")
      : i18n.t("lmpAccount.devices.sharingPaused");
  }
  return account.isConnected
    ? i18n.t("lmpAccount.devices.connectedToComputer")
    : i18n.t("lmpAccount.devices.waitingComputer");
}

function ComputerCard({
  computer,
  selected,
  connected,
  pending,
  onSelect,
  onEnterWorkspace,
  onDisconnect,
}: {
  computer: Computer;
  selected: boolean;
  connected: boolean;
  pending: boolean;
  onSelect: (c: Computer) => void;
  onEnterWorkspace: () => void;
  onDisconnect: () => void;
}) {
  const handleConnect = useCallback(() => onSelect(computer), [computer, onSelect]);
  const isActive = selected && connected;
  const pill = resolveComputerPill(isActive, computer.online);

  return (
    <View style={[s.itemCard, isActive && s.itemCardActive]}>
      <View style={s.itemHeader}>
        <View style={s.itemTitleRow}>
          <View style={[s.statusDot, computer.online ? s.dotOnline : s.dotOffline]} />
          <Text style={s.itemTitle} numberOfLines={1}>
            {computer.label}
          </Text>
        </View>
        <StatusPill label={pill.label} tone={pill.tone} />
      </View>
      <View style={s.itemActions}>
        {isActive ? (
          <>
            <AccountActionButton
              label={i18n.t("lmpAccount.devices.enterWorkspace")}
              disabled={pending}
              onPress={onEnterWorkspace}
              compact
            />
            <AccountActionButton
              label={i18n.t("lmpAccount.devices.disconnect")}
              disabled={pending}
              onPress={onDisconnect}
              variant="secondary"
              compact
            />
          </>
        ) : (
          <AccountActionButton
            label={
              computer.online
                ? i18n.t("lmpAccount.devices.connectComputer")
                : i18n.t("lmpAccount.devices.waitComputerOnline")
            }
            disabled={!computer.online || pending}
            onPress={handleConnect}
            compact
          />
        )}
      </View>
    </View>
  );
}

function BoundDeviceCard({
  device,
  pending,
  removing,
  pin,
  onChangePin,
  onStartRemove,
  onConfirmRemove,
  onCancelRemove,
}: {
  device: Device;
  pending: boolean;
  removing: boolean;
  pin: string;
  onChangePin: (v: string) => void;
  onStartRemove: (d: Device) => void;
  onConfirmRemove: () => void;
  onCancelRemove: () => void;
}) {
  const { theme } = useUnistyles();
  const handleRemove = useCallback(() => onStartRemove(device), [device, onStartRemove]);

  return (
    <View style={[s.itemCard, device.current && s.itemCardCurrent]}>
      <View style={s.itemHeader}>
        <View style={s.itemMetaBlock}>
          <View style={s.itemTitleRow}>
            <View style={[s.statusDot, device.online ? s.dotOnline : s.dotOffline]} />
            <Text style={s.itemTitle} numberOfLines={1}>
              {device.label}
            </Text>
          </View>
          <Text style={s.itemSub}>
            {formatDeviceKind(device.kind)}
            {device.current ? i18n.t("lmpAccount.devices.thisDevice") : ""} ·{" "}
            {device.online
              ? i18n.t("lmpAccount.devices.online")
              : i18n.t("lmpAccount.devices.offline")}{" "}
            ·{" "}
            {new Date(device.seen).toLocaleString()}
          </Text>
        </View>
        <AccountActionButton
          label={i18n.t("lmpAccount.devices.unbind")}
          disabled={pending}
          onPress={handleRemove}
          variant="ghost"
          compact
        />
      </View>

      {removing ? (
        <View style={s.unbindInline}>
          <Text style={s.unbindHint}>{i18n.t("lmpAccount.devices.unbindHint")}</Text>
          <View style={s.otpRow}>
            <View style={s.otpInputWrap}>
              <FormTextInput
                style={s.input}
                initialValue=""
                placeholder={i18n.t("lmpAccount.devices.unbindPlaceholder")}
                placeholderTextColor={theme.colors.foregroundExtraMuted}
                keyboardType="number-pad"
                maxLength={6}
                onChangeText={onChangePin}
              />
            </View>
            <AccountActionButton
              label={i18n.t("lmpAccount.devices.confirmUnbind")}
              disabled={pending || pin.length !== 6}
              onPress={onConfirmRemove}
              variant="danger"
              compact
            />
            <AccountActionButton
              label={i18n.t("lmpAccount.devices.cancel")}
              onPress={onCancelRemove}
              variant="ghost"
              compact
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}

const SWITCH_ON = { checked: true } as const;
const SWITCH_OFF = { checked: false } as const;

function UpdateSettingToggle({
  label,
  value,
  onToggle,
}: {
  label: string;
  value: boolean;
  onToggle: (next: boolean) => void;
}) {
  const handlePress = useCallback(() => onToggle(!value), [onToggle, value]);
  return (
    <View style={s.updateSettingRow}>
      <Text style={s.updateSettingLabel}>{label}</Text>
      <PressHighlight
        accessibilityRole="switch"
        accessibilityState={value ? SWITCH_ON : SWITCH_OFF}
        onPress={handlePress}
        style={[s.switchTrack, value && s.switchTrackOn]}
      >
        <View style={[s.switchThumb, value && s.switchThumbOn]} />
      </PressHighlight>
    </View>
  );
}

function ClientUpdatePanel({ account }: { account: LmpAccountContextValue }) {
  if (!account.checkUpdate) return null;
  return (
    <View style={s.updatePanel}>
      <View style={s.updateHead}>
        <View style={s.updateHeadText}>
          <Text style={s.updateTitle}>{i18n.t("lmpAccount.devices.clientUpdate")}</Text>
          <Text style={s.updateMeta}>
            {i18n.t("lmpAccount.devices.currentVersion", {
              version: account.updateCurrentVersion ?? "—",
            })}
            {account.updateAvailableVersion
              ? i18n.t("lmpAccount.devices.updateAvailable", {
                  version: account.updateAvailableVersion,
                })
              : ""}
          </Text>
        </View>
        <AccountActionButton
          label={
            account.updateProgress === null
              ? i18n.t("lmpAccount.devices.checkUpdate")
              : i18n.t("lmpAccount.devices.downloading", { percent: account.updateProgress })
          }
          onPress={account.checkUpdate}
          variant="secondary"
          compact
        />
      </View>
      {account.updateProgress !== null ? (
        <View style={s.updateProgressTrack}>
          <View
            style={[
              s.updateProgressFill,
              { width: `${Math.max(2, Math.min(100, account.updateProgress))}%` },
            ]}
          />
        </View>
      ) : null}
      {account.setUpdateAutoCheck ? (
        <UpdateSettingToggle
          label={i18n.t("lmpAccount.devices.autoCheckUpdate")}
          value={account.updateAutoCheck ?? true}
          onToggle={account.setUpdateAutoCheck}
        />
      ) : null}
      {account.setUpdateWifiOnly ? (
        <UpdateSettingToggle
          label={i18n.t("lmpAccount.devices.wifiOnly")}
          value={account.updateWifiOnly ?? false}
          onToggle={account.setUpdateWifiOnly}
        />
      ) : null}
    </View>
  );
}

function DesktopSharingSection({ account }: { account: LmpAccountContextValue }) {
  const handleToggle = useCallback(() => {
    account.setSharing?.(!account.sharing);
  }, [account]);

  return (
    <TechCard style={s.sectionCard}>
      <View style={s.sectionHead}>
        <View style={s.sectionHeadText}>
          <Text style={s.sectionKicker}>HOST NODE // DESKTOP</Text>
          <Text style={s.sectionTitle}>{i18n.t("lmpAccount.devices.remoteControlTitle")}</Text>
          <Text style={s.sectionDesc}>{i18n.t("lmpAccount.devices.remoteControlBody")}</Text>
        </View>
        <PressHighlight
          accessibilityRole="switch"
          accessibilityState={account.sharing ? SWITCH_ON : SWITCH_OFF}
          disabled={account.pending}
          onPress={handleToggle}
          style={[s.switchTrack, account.sharing && s.switchTrackOn, account.pending && s.dim]}
        >
          <View style={[s.switchThumb, account.sharing && s.switchThumbOn]} />
        </PressHighlight>
      </View>

      <View style={s.telemetryGrid}>
        <View style={s.telemetryCell}>
          <Text style={s.telemetryLabel}>{i18n.t("lmpAccount.devices.deviceName")}</Text>
          <Text style={s.telemetryValue}>
            {account.deviceLabel || i18n.t("lmpAccount.devices.myComputer")}
          </Text>
        </View>
        <View style={s.telemetryCell}>
          <Text style={s.telemetryLabel}>{i18n.t("lmpAccount.devices.encryptedRelay")}</Text>
          <Text style={s.telemetryValue}>{account.relayEndpoint}</Text>
        </View>
        <View style={s.telemetryCell}>
          <Text style={s.telemetryLabel}>{i18n.t("lmpAccount.devices.shareStatus")}</Text>
          <Text style={[s.telemetryValue, account.sharing && s.telemetryAccent]}>
            {account.sharing
              ? i18n.t("lmpAccount.devices.sharingOn")
              : i18n.t("lmpAccount.devices.sharingOff")}
          </Text>
        </View>
      </View>

      {!!account.healthText && <Text style={s.subtleMeta}>{account.healthText}</Text>}
    </TechCard>
  );
}

function RemoteComputersSection({
  account,
  onSelectAndEnter,
  onEnterWorkspace,
}: {
  account: LmpAccountContextValue;
  onSelectAndEnter: (computer: Computer) => void;
  onEnterWorkspace: () => void;
}) {
  const handleDisconnect = useCallback(() => account.disconnectComputer?.(), [account]);

  return (
    <TechCard style={s.sectionCard}>
      <View style={s.sectionHead}>
        <View style={s.sectionHeadText}>
          <Text style={s.sectionKicker}>REMOTE TARGETS // E2EE</Text>
          <Text style={s.sectionTitle}>{i18n.t("lmpAccount.devices.onlineComputersTitle")}</Text>
          <Text style={s.sectionDesc}>{i18n.t("lmpAccount.devices.onlineComputersBody")}</Text>
        </View>
        <View style={s.inlineActions}>
          {account.diagnose ? (
            <AccountActionButton
              label={i18n.t("lmpAccount.devices.diagnostics")}
              disabled={account.pending}
              onPress={account.diagnose}
              variant="secondary"
              compact
            />
          ) : null}
        </View>
      </View>

      {!!account.statusText && <Text style={s.subtleMeta}>{account.statusText}</Text>}
      {!!account.healthText && <Text style={s.healthLine}>{account.healthText}</Text>}
      {!!account.diagnosisText && <Text style={s.subtleMeta}>{account.diagnosisText}</Text>}

      {account.computers.length > 0 ? (
        <View style={s.itemList}>
          {account.computers.map((c) => (
            <ComputerCard
              key={c.id}
              computer={c}
              selected={account.selectedComputerId === c.id}
              connected={account.isConnected}
              pending={account.pending}
              onSelect={onSelectAndEnter}
              onEnterWorkspace={onEnterWorkspace}
              onDisconnect={handleDisconnect}
            />
          ))}
        </View>
      ) : (
        <View style={s.emptyBox}>
          <Text style={s.emptyTitle}>{i18n.t("lmpAccount.devices.noComputerTitle")}</Text>
          <Text style={s.emptySub}>{i18n.t("lmpAccount.devices.noComputerBody")}</Text>
        </View>
      )}
    </TechCard>
  );
}

function DevicesHeroCard({
  account,
  isWide,
  pillLabel,
  isOnlinePill,
  canEnterWorkspace,
  onEnterWorkspace,
}: {
  account: LmpAccountContextValue;
  isWide: boolean;
  pillLabel: string;
  isOnlinePill: boolean;
  canEnterWorkspace: boolean;
  onEnterWorkspace: () => void;
}) {
  return (
    <TechCard style={s.heroCard}>
      <View style={[s.heroRow, !isWide && s.heroRowStacked]}>
        <View style={s.heroMeta}>
          <Text style={s.sectionKicker}>ACCOUNT & RELAY CONTROL</Text>
          <Text style={s.heroTitle}>{i18n.t("lmpAccount.devices.heroTitle")}</Text>
          <View style={s.heroBadges}>
            <StatusPill
              label={account.email || i18n.t("lmpAccount.devices.notSignedIn")}
              tone="accent"
            />
            <StatusPill label={pillLabel} tone={isOnlinePill ? "online" : "neutral"} />
          </View>
        </View>
        <View style={s.heroActions}>
          {canEnterWorkspace ? (
            <AccountActionButton
              label={i18n.t("lmpAccount.devices.enterWorkspace")}
              disabled={account.pending}
              onPress={onEnterWorkspace}
              compact
            />
          ) : null}
          <AccountActionButton
            label={
              account.pending
                ? i18n.t("lmpAccount.devices.syncing")
                : i18n.t("lmpAccount.devices.refresh")
            }
            disabled={account.pending}
            onPress={account.refreshAll}
            variant="secondary"
            compact
          />
        </View>
      </View>
      {!!account.error && (
        <View style={s.errorBanner}>
          <Text style={s.errorText}>{account.error}</Text>
        </View>
      )}
    </TechCard>
  );
}

export function DevicesScreen() {
  const account = useLmpAccount();
  useTranslation();
  const router = useRouter();
  const hosts = useHosts();
  const { width } = useWindowDimensions();
  const isWide = width >= 860;
  const enterAfterConnectRef = useRef(false);

  const activeServerId = account?.serverId || hosts[0]?.serverId || "";

  const handleEnterWorkspace = useCallback(() => {
    if (!activeServerId) return;
    router.replace(buildNewWorkspaceRoute({ serverId: activeServerId }));
  }, [activeServerId, router]);

  const handleSelectAndEnter = useCallback(
    (computer: Computer) => {
      enterAfterConnectRef.current = true;
      account?.selectComputer?.(computer);
    },
    [account],
  );

  useEffect(() => {
    if (enterAfterConnectRef.current && account?.isConnected && activeServerId) {
      enterAfterConnectRef.current = false;
      router.replace(buildNewWorkspaceRoute({ serverId: activeServerId }));
    }
  }, [account?.isConnected, activeServerId, router]);

  useEffect(() => {
    if (account?.enabled && account.signedIn) {
      account.refreshAll();
    }
    // Only refresh once on mount to avoid infinite refresh loops.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!account || account.mode === "local-dev" || !account.enabled) {
    return (
      <View style={s.screen}>
        <SciFiBackdrop variant="devices" interactive />
        <ScrollView contentContainerStyle={s.scroll}>
          <View style={s.inner}>
            <TechCard style={s.sectionCard}>
              <Text style={s.sectionKicker}>LOCAL DEV MODE</Text>
              <Text style={s.heroTitle}>{i18n.t("lmpAccount.devices.heroTitleCloud")}</Text>
              <Text style={s.sectionDesc}>{i18n.t("lmpAccount.devices.devModeBody")}</Text>
            </TechCard>
          </View>
        </ScrollView>
      </View>
    );
  }

  const desktopCount = account.devices.filter((d) => d.kind === "desktop").length;
  const controllerCount = account.devices.filter((d) => d.kind === "mobile").length;
  const isOnlinePill = account.mode === "desktop" ? account.sharing : account.isConnected;
  const pillLabel = resolveHeroStatusLabel(account);

  return (
    <View style={s.screen}>
      <SciFiBackdrop variant="devices" interactive />
      <ScrollView contentContainerStyle={s.scroll}>
        <View style={s.inner}>
          <DevicesHeroCard
            account={account}
            isWide={isWide}
            pillLabel={pillLabel}
            isOnlinePill={isOnlinePill}
            canEnterWorkspace={
              account.mode === "remote" && account.isConnected && Boolean(activeServerId)
            }
            onEnterWorkspace={handleEnterWorkspace}
          />

          {account.mode === "desktop" ? (
            <DesktopSharingSection account={account} />
          ) : (
            <RemoteComputersSection
              account={account}
              onSelectAndEnter={handleSelectAndEnter}
              onEnterWorkspace={handleEnterWorkspace}
            />
          )}

          <TechCard style={s.sectionCard}>
            <View style={s.sectionHead}>
              <View style={s.sectionHeadText}>
                <Text style={s.sectionKicker}>BOUND SLOTS</Text>
                <Text style={s.sectionTitle}>
                  {i18n.t("lmpAccount.devices.boundSummary", {
                    desktop: desktopCount,
                    controller: controllerCount,
                  })}
                </Text>
                {isWide ? (
                  <Text style={s.sectionDesc}>{i18n.t("lmpAccount.devices.boundHint")}</Text>
                ) : null}
              </View>
            </View>

            <View style={s.itemList}>
              {account.devices.map((device) => (
                <BoundDeviceCard
                  key={device.id}
                  device={device}
                  pending={account.pending}
                  removing={account.removingDevice?.id === device.id}
                  pin={account.unbindPin}
                  onChangePin={account.setUnbindPin}
                  onStartRemove={account.startRemoveDevice}
                  onConfirmRemove={account.confirmRemoveDevice}
                  onCancelRemove={account.cancelRemoveDevice}
                />
              ))}
            </View>

            <ClientUpdatePanel account={account} />

            {account.requestNotifications ? (
              <View style={s.extraRow}>
                <AccountActionButton
                  label={i18n.t("lmpAccount.devices.taskNotifications")}
                  onPress={account.requestNotifications}
                  variant="secondary"
                  compact
                />
              </View>
            ) : null}
          </TechCard>

          <View style={s.logoutRow}>
            <AccountActionButton
              label={i18n.t("lmpAccount.devices.logout")}
              disabled={account.pending}
              onPress={account.logout}
              variant="ghost"
              compact
            />
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create((theme) => ({
  screen: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  scroll: {
    flexGrow: 1,
    paddingHorizontal: 28,
    paddingVertical: 28,
  },
  inner: {
    width: "100%",
    maxWidth: 940,
    alignSelf: "center",
    gap: 18,
  },
  heroCard: {
    padding: 24,
    gap: 14,
  },
  heroRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 16,
  },
  heroRowStacked: {
    flexDirection: "column",
    alignItems: "flex-start",
  },
  heroMeta: {
    gap: 8,
    flex: 1,
  },
  heroTitle: {
    color: theme.colors.foreground,
    fontSize: 24,
    fontWeight: "700",
  },
  heroBadges: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  heroActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  logoutRow: {
    alignItems: "center",
    paddingTop: 4,
  },
  sectionCard: {
    padding: 24,
    gap: 16,
  },
  sectionHead: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 16,
  },
  sectionHeadText: {
    flex: 1,
    gap: 5,
  },
  sectionKicker: {
    color: theme.colors.accent,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.8,
  },
  sectionTitle: {
    color: theme.colors.foreground,
    fontSize: 17,
    fontWeight: "700",
  },
  sectionDesc: {
    color: theme.colors.foregroundMuted,
    fontSize: 13.5,
    lineHeight: 20,
  },
  inlineActions: {
    flexDirection: "row",
    gap: 8,
  },
  switchTrack: {
    width: 52,
    height: 30,
    borderRadius: 999,
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
    padding: 3,
    justifyContent: "center",
  },
  switchTrackOn: {
    backgroundColor: "rgba(217, 119, 87, 0.28)",
    borderColor: theme.colors.accent,
  },
  switchThumb: {
    width: 22,
    height: 22,
    borderRadius: 999,
    backgroundColor: theme.colors.foregroundExtraMuted,
    alignSelf: "flex-start",
  },
  switchThumbOn: {
    backgroundColor: theme.colors.accent,
    alignSelf: "flex-end",
  },
  dim: {
    opacity: 0.48,
  },
  telemetryGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
  },
  telemetryCell: {
    flexGrow: 1,
    minWidth: 180,
    padding: 14,
    borderRadius: 12,
    backgroundColor: theme.colors.surface0,
    borderWidth: 1,
    borderColor: theme.colors.border,
    gap: 4,
  },
  telemetryLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: 12,
  },
  telemetryValue: {
    color: theme.colors.foreground,
    fontSize: 14,
    fontWeight: "600",
  },
  telemetryAccent: {
    color: theme.colors.statusSuccess,
  },
  itemList: {
    gap: 10,
  },
  itemCard: {
    padding: 15,
    borderRadius: 12,
    backgroundColor: theme.colors.surface0,
    borderWidth: 1,
    borderColor: theme.colors.border,
    gap: 12,
  },
  itemCardActive: {
    borderColor: "rgba(99, 199, 137, 0.45)",
  },
  itemCardCurrent: {
    borderColor: "rgba(217, 119, 87, 0.4)",
  },
  itemHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  itemMetaBlock: {
    flex: 1,
    gap: 4,
  },
  itemTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 999,
  },
  dotOnline: {
    backgroundColor: theme.colors.statusSuccess,
  },
  dotOffline: {
    backgroundColor: theme.colors.foregroundExtraMuted,
  },
  itemTitle: {
    color: theme.colors.foreground,
    fontSize: 14.5,
    fontWeight: "600",
    flexShrink: 1,
  },
  itemSub: {
    color: theme.colors.foregroundMuted,
    fontSize: 12.5,
  },
  itemActions: {
    flexDirection: "row",
    gap: 10,
  },
  unbindInline: {
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    gap: 8,
  },
  unbindHint: {
    color: theme.colors.foregroundMuted,
    fontSize: 12.5,
  },
  otpRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  otpInputWrap: {
    flex: 1,
  },
  input: {
    backgroundColor: theme.colors.surface1,
    color: theme.colors.foreground,
    borderRadius: 9,
    borderColor: theme.colors.border,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  emptyBox: {
    padding: 20,
    borderRadius: 12,
    backgroundColor: theme.colors.surface0,
    borderWidth: 1,
    borderColor: theme.colors.border,
    gap: 6,
  },
  emptyTitle: {
    color: theme.colors.foreground,
    fontSize: 14.5,
    fontWeight: "600",
  },
  emptySub: {
    color: theme.colors.foregroundMuted,
    fontSize: 13,
    lineHeight: 19,
  },
  subtleMeta: {
    color: theme.colors.foregroundMuted,
    fontSize: 13,
  },
  healthLine: {
    color: theme.colors.statusSuccess,
    fontSize: 13,
    fontWeight: "500",
  },
  errorBanner: {
    backgroundColor: "rgba(217, 119, 87, 0.12)",
    borderWidth: 1,
    borderColor: "rgba(217, 119, 87, 0.35)",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  errorText: {
    color: theme.colors.accentBright,
    fontSize: 13,
  },
  extraRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    paddingTop: 4,
  },
  updatePanel: {
    gap: 10,
    paddingTop: 14,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  updateHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  updateHeadText: {
    flex: 1,
    gap: 3,
  },
  updateTitle: {
    color: theme.colors.foreground,
    fontSize: 14.5,
    fontWeight: "600",
  },
  updateMeta: {
    color: theme.colors.foregroundMuted,
    fontSize: 12.5,
  },
  updateProgressTrack: {
    height: 6,
    borderRadius: 999,
    backgroundColor: theme.colors.border,
    overflow: "hidden",
  },
  updateProgressFill: {
    height: 6,
    borderRadius: 999,
    backgroundColor: theme.colors.accent,
  },
  updateSettingRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 3,
  },
  updateSettingLabel: {
    color: theme.colors.foreground,
    fontSize: 13.5,
  },
}));
