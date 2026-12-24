import { useCallback } from "react";
import {
  ActivityIndicator,  ScrollView,  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { PaseoLogo } from "@/components/icons/paseo-logo";
import { FormTextInput } from "@/components/ui/form-field";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { Device } from "./api";
import { SciFiBackdrop, StatusPill, TechCard } from "./sci-fi-backdrop";


export function AccountActionButton({
  label,
  onPress,
  disabled = false,
  variant = "primary",
  compact = false,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  variant?: "primary" | "secondary" | "ghost" | "danger";
  compact?: boolean;
}) {
  return (
    <PressHighlight
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={[
        s.button,
        compact && s.buttonCompact,
        variant === "secondary" && s.buttonSecondary,
        variant === "ghost" && s.buttonGhost,
        variant === "danger" && s.buttonDanger,
        disabled && s.dim,
      ]}
    >
      <Text
        style={[
          s.actionText,
          compact && s.actionTextCompact,
          variant === "secondary" && s.actionSecondary,
          variant === "ghost" && s.actionGhost,
          variant === "danger" && s.actionDanger,
        ]}
      >
        {label}
      </Text>
    </PressHighlight>
  );
}

export function SciFiLoadingScreen({ label = "正在验证本地登录状态…" }: { label?: string }) {
  const { theme } = useUnistyles();
  return (
    <View style={s.fullScreen}>
      <SciFiBackdrop />
      <View style={s.loadingCenter}>
        <View style={s.logoBadge}>
          <PaseoLogo size={36} color={theme.colors.foreground} />
        </View>
        <ActivityIndicator color={theme.colors.accent} />
        <Text style={s.loadingLabel}>{label}</Text>
      </View>
    </View>
  );
}

function BrandCapability({ text }: { text: string }) {
  return (
    <View style={s.capabilityRow}>
      <View style={s.capabilityDot} />
      <Text style={s.capabilityText}>{text}</Text>
    </View>
  );
}

const CHECKBOX_ON = { checked: true } as const;
const CHECKBOX_OFF = { checked: false } as const;

function LoginFormPane({
  isWide,
  isDesktop,
  subtitle,
  email,
  code,
  codeReset,
  seconds,
  pending,
  error,
  enableSharing,
  onToggleSharing,
  onEditEmail,
  onEditCode,
  onSendCode,
  onLogin,
}: {
  isWide: boolean;
  isDesktop: boolean;
  subtitle: string;
  email: string;
  code: string;
  codeReset: number;
  seconds: number;
  pending: boolean;
  error: string;
  enableSharing?: boolean;
  onToggleSharing?: () => void;
  onEditEmail: (value: string) => void;
  onEditCode: (value: string) => void;
  onSendCode: () => void;
  onLogin: () => void;
}) {
  const { theme } = useUnistyles();
  return (
    <View style={[s.formPane, isWide && s.formPaneWide]}>
      <View style={s.formHeader}>
        <Text style={s.formTitle}>登录 / 注册</Text>
        <Text style={s.formSubtitle}>{subtitle}</Text>
      </View>

      <View style={s.fieldGroup}>
        <Text style={s.fieldLabel}>邮箱地址</Text>
        <FormTextInput
          placeholderTextColor={theme.colors.foregroundExtraMuted}
          placeholder="name@qq.com"
          accessibilityLabel="邮箱地址"
          style={s.input}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          editable={!pending}
          initialValue={email}
          onChangeText={onEditEmail}
        />
      </View>

      <View style={s.fieldGroup}>
        <Text style={s.fieldLabel}>邮箱验证码</Text>
        <View style={s.otpRow}>
          <View style={s.otpInputWrap}>
            <FormTextInput
              placeholderTextColor={theme.colors.foregroundExtraMuted}
              placeholder="6 位数字"
              accessibilityLabel="验证码"
              style={s.input}
              keyboardType="number-pad"
              maxLength={6}
              initialValue=""
              resetKey={`${email}-${codeReset}`}
              onChangeText={onEditCode}
              editable={!pending}
            />
          </View>
          <AccountActionButton
            label={seconds ? `${seconds}s` : "获取验证码"}
            disabled={pending || seconds > 0 || !email.trim()}
            onPress={onSendCode}
            variant="secondary"
            compact
          />
        </View>
      </View>

      {isDesktop && onToggleSharing ? (
        <PressHighlight
          accessibilityRole="checkbox"
          accessibilityState={enableSharing ? CHECKBOX_ON : CHECKBOX_OFF}
          onPress={onToggleSharing}
          style={s.toggleRow}
        >
          <View style={[s.checkbox, enableSharing && s.checkboxChecked]}>
            {enableSharing ? <View style={s.checkboxDot} /> : null}
          </View>
          <Text style={s.toggleLabel}>登录后自动允许同账号网页/手机远程连接本机</Text>
        </PressHighlight>
      ) : null}

      <AccountActionButton
        label={pending ? "正在验证并绑定本机…" : "进入工作区"}
        disabled={pending || code.length !== 6 || !email.trim()}
        onPress={onLogin}
      />

      {!!error && (
        <View style={s.feedbackBanner}>
          <Text accessibilityLiveRegion="polite" style={s.feedbackText}>
            {error}
          </Text>
        </View>
      )}
    </View>
  );
}

export function SciFiLoginScreen({
  platformMode,
  email,
  code,
  codeReset,
  seconds,
  pending,
  error,
  enableSharing,
  onToggleSharing,
  onEditEmail,
  onEditCode,
  onSendCode,
  onLogin,
}: {
  platformMode: "desktop" | "web" | "android";
  email: string;
  code: string;
  codeReset: number;
  seconds: number;
  pending: boolean;
  error: string;
  enableSharing?: boolean;
  onToggleSharing?: () => void;
  onEditEmail: (value: string) => void;
  onEditCode: (value: string) => void;
  onSendCode: () => void;
  onLogin: () => void;
}) {
  const { theme } = useUnistyles();
  const { width } = useWindowDimensions();
  const isWide = width >= 780;
  const isDesktop = platformMode === "desktop";
  const nodeTag = isDesktop
    ? "DESKTOP NODE // RELAY.LETMEPLAY.CN"
    : "WEB & MOBILE DECK // E2EE RELAY";
  const subtitle = isDesktop
    ? "首次验证邮箱自动注册并绑定本机，登录状态本地持久保存，后续打开直接进入工作区。"
    : "使用与电脑端相同的邮箱登录，自动绑定当前设备并加密直连你的在线电脑。";

  return (
    <View style={s.fullScreen}>
      <SciFiBackdrop />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.scrollContainer}>
        <TechCard style={[s.authCard, isWide ? s.authCardWide : s.authCardNarrow]}>
          <View style={[s.brandPane, isWide && s.brandPaneWide]}>
            <View style={s.brandTop}>
              <View style={s.logoBadge}>
                <PaseoLogo size={38} color={theme.colors.foreground} />
              </View>
              <View style={s.brandTitleGroup}>
                <Text style={s.brandName}>Let Me Play</Text>
                <Text style={s.brandKicker}>CLOUD CONTROL DECK</Text>
              </View>
            </View>
            <View style={s.orangeRule} />
            <View style={s.capabilityList}>
              <BrandCapability text="同账号自动发现并加密直连设备" />
              <BrandCapability text="本地持久保持登录，无需反复验证" />
              <BrandCapability text="统一管理 CLI 引擎、模型路由与远程终端" />
            </View>
            <View style={s.brandFooter}>
              <StatusPill label={nodeTag} tone="accent" />
            </View>
          </View>

          <View style={isWide ? s.verticalDivider : s.horizontalDivider} />

          <LoginFormPane
            isWide={isWide}
            isDesktop={isDesktop}
            subtitle={subtitle}
            email={email}
            code={code}
            codeReset={codeReset}
            seconds={seconds}
            pending={pending}
            error={error}
            enableSharing={enableSharing}
            onToggleSharing={onToggleSharing}
            onEditEmail={onEditEmail}
            onEditCode={onEditCode}
            onSendCode={onSendCode}
            onLogin={onLogin}
          />
        </TechCard>
      </ScrollView>
    </View>
  );
}

function SlotDeviceItem({
  device,
  pending,
  onStartRemove,
}: {
  device: Device;
  pending: boolean;
  onStartRemove: (device: Device) => void;
}) {
  const handlePress = useCallback(() => onStartRemove(device), [device, onStartRemove]);
  const kindLabel = device.kind === "desktop" ? "电脑" : "控制端";

  return (
    <View style={s.slotRow}>
      <View style={s.slotMeta}>
        <Text style={s.slotTitle}>
          {kindLabel} · {device.label}
        </Text>
        <Text style={s.slotSub}>
          {device.online ? "在线" : "离线"} · 最近活动 {new Date(device.seen).toLocaleString()}
        </Text>
      </View>
      <AccountActionButton
        label="替换此设备"
        disabled={pending}
        onPress={handlePress}
        variant="secondary"
        compact
      />
    </View>
  );
}

export function SciFiSlotReplaceScreen({
  email,
  targetKind,
  devices,
  removing,
  pin,
  pending,
  error,
  onChangePin,
  onStartRemove,
  onConfirmRemove,
  onCancelRemove,
  onRetryBind,
  onLogout,
}: {
  email: string;
  targetKind: "desktop" | "mobile";
  devices: Device[];
  removing: Device | null;
  pin: string;
  pending: boolean;
  error: string;
  onChangePin: (v: string) => void;
  onStartRemove: (d: Device) => void;
  onConfirmRemove: () => void;
  onCancelRemove: () => void;
  onRetryBind: () => void;
  onLogout: () => void;
}) {
  const { theme } = useUnistyles();
  const conflicting = devices.filter((d) => d.kind === targetKind);
  const slotName = targetKind === "desktop" ? "电脑端" : "网页 / 手机控制端";

  return (
    <View style={s.fullScreen}>
      <SciFiBackdrop />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.scrollContainer}>
        <TechCard style={s.replaceCard}>
          <View style={s.replaceHeader}>
            <StatusPill label={email} tone="accent" />
            <Text style={s.formTitle}>绑定当前{slotName}</Text>
            <Text style={s.formSubtitle}>
              每个账号默认支持 1 台电脑 + 1
              个控制端（网页/手机共用）。解绑旧设备后将自动绑定本机并进入工作区。
            </Text>
          </View>

          {conflicting.map((device) => (
            <SlotDeviceItem
              key={device.id}
              device={device}
              pending={pending}
              onStartRemove={onStartRemove}
            />
          ))}

          {removing ? (
            <View style={s.unbindPanel}>
              <Text style={s.fieldLabel}>已向 {email} 发送解绑验证码，请输入 6 位数字</Text>
              <View style={s.otpRow}>
                <View style={s.otpInputWrap}>
                  <FormTextInput
                    style={s.input}
                    initialValue=""
                    placeholder="6 位解绑验证码"
                    placeholderTextColor={theme.colors.foregroundExtraMuted}
                    keyboardType="number-pad"
                    maxLength={6}
                    onChangeText={onChangePin}
                  />
                </View>
                <AccountActionButton
                  label="确认解绑并绑定本机"
                  disabled={pending || pin.length !== 6}
                  onPress={onConfirmRemove}
                  compact
                />
              </View>
              <AccountActionButton label="取消" onPress={onCancelRemove} variant="ghost" compact />
            </View>
          ) : null}

          {!!error && (
            <View style={s.feedbackBanner}>
              <Text style={s.feedbackText}>{error}</Text>
            </View>
          )}

          <View style={s.replaceFooter}>
            <AccountActionButton
              label="重新尝试绑定本机"
              disabled={pending}
              onPress={onRetryBind}
            />
            <AccountActionButton
              label="切换其他邮箱账号"
              disabled={pending}
              onPress={onLogout}
              variant="ghost"
            />
          </View>
        </TechCard>
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create((theme) => ({
  fullScreen: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  scrollContainer: {
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 24,
    paddingVertical: 40,
  },
  loadingCenter: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: 16,
  },
  loadingLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: 13.5,
    letterSpacing: 0.4,
  },
  authCard: {
    width: "100%",
    maxWidth: 840,
  },
  authCardWide: {
    flexDirection: "row",
  },
  authCardNarrow: {
    maxWidth: 460,
    flexDirection: "column",
  },
  brandPane: {
    padding: 32,
    gap: 20,
    justifyContent: "space-between",
    backgroundColor: theme.colors.surface1,
  },
  brandPaneWide: {
    width: "44%",
  },
  brandTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
  },
  logoBadge: {
    width: 58,
    height: 58,
    borderRadius: 14,
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: "rgba(217, 119, 87, 0.45)",
    justifyContent: "center",
    alignItems: "center",
  },
  brandTitleGroup: {
    gap: 2,
  },
  brandName: {
    color: theme.colors.foreground,
    fontSize: 22,
    fontWeight: "700",
    letterSpacing: -0.3,
  },
  brandKicker: {
    color: theme.colors.accent,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.8,
  },
  orangeRule: {
    height: 1,
    backgroundColor: "rgba(217, 119, 87, 0.28)",
    width: 64,
  },
  capabilityList: {
    gap: 12,
  },
  capabilityRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  capabilityDot: {
    width: 5,
    height: 5,
    borderRadius: 999,
    backgroundColor: theme.colors.accent,
  },
  capabilityText: {
    color: theme.colors.foregroundMuted,
    fontSize: 13.5,
    lineHeight: 20,
    flex: 1,
  },
  brandFooter: {
    paddingTop: 8,
  },
  verticalDivider: {
    width: 1,
    backgroundColor: theme.colors.surface2,
  },
  horizontalDivider: {
    height: 1,
    backgroundColor: theme.colors.surface2,
  },
  formPane: {
    padding: 32,
    gap: 18,
    justifyContent: "center",
  },
  formPaneWide: {
    flex: 1,
  },
  formHeader: {
    gap: 6,
  },
  formTitle: {
    color: theme.colors.foreground,
    fontSize: 24,
    fontWeight: "700",
  },
  formSubtitle: {
    color: theme.colors.foregroundMuted,
    fontSize: 13.5,
    lineHeight: 20,
  },
  fieldGroup: {
    gap: 7,
  },
  fieldLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: 12.5,
    fontWeight: "600",
    letterSpacing: 0.3,
  },
  input: {
    backgroundColor: theme.colors.surface1,
    color: theme.colors.foreground,
    borderRadius: 10,
    borderColor: theme.colors.border,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
  otpRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  otpInputWrap: {
    flex: 1,
  },
  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 4,
  },
  checkbox: {
    width: 18,
    height: 18,
    borderRadius: 5,
    borderWidth: 1.5,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
    justifyContent: "center",
    alignItems: "center",
  },
  checkboxChecked: {
    borderColor: theme.colors.accent,
    backgroundColor: "rgba(217, 119, 87, 0.18)",
  },
  checkboxDot: {
    width: 8,
    height: 8,
    borderRadius: 2,
    backgroundColor: theme.colors.accent,
  },
  toggleLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: 13,
    flex: 1,
  },
  feedbackBanner: {
    backgroundColor: "rgba(217, 119, 87, 0.12)",
    borderWidth: 1,
    borderColor: "rgba(217, 119, 87, 0.35)",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  feedbackText: {
    color: theme.colors.accentBright,
    fontSize: 13,
    lineHeight: 19,
  },
  button: {
    backgroundColor: theme.colors.accent,
    borderRadius: 10,
    paddingVertical: 13,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonCompact: {
    paddingVertical: 12,
    paddingHorizontal: 14,
    minWidth: 108,
  },
  buttonSecondary: {
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  buttonGhost: {
    backgroundColor: "transparent",
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  buttonDanger: {
    backgroundColor: "rgba(217, 90, 74, 0.14)",
    borderWidth: 1,
    borderColor: "rgba(217, 90, 74, 0.42)",
  },
  dim: {
    opacity: 0.45,
  },
  actionText: {
    color: theme.colors.accentForeground,
    fontWeight: "700",
    fontSize: 14.5,
  },
  actionTextCompact: {
    fontSize: 13.5,
  },
  actionSecondary: {
    color: theme.colors.foreground,
    fontWeight: "600",
  },
  actionGhost: {
    color: theme.colors.foregroundMuted,
    fontWeight: "500",
  },
  actionDanger: {
    color: theme.colors.statusDanger,
    fontWeight: "600",
  },
  replaceCard: {
    width: "100%",
    maxWidth: 560,
    padding: 28,
    gap: 16,
  },
  replaceHeader: {
    gap: 8,
  },
  slotRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    padding: 14,
    borderRadius: 12,
    backgroundColor: theme.colors.surface0,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  slotMeta: {
    flex: 1,
    gap: 3,
  },
  slotTitle: {
    color: theme.colors.foreground,
    fontSize: 14.5,
    fontWeight: "600",
  },
  slotSub: {
    color: theme.colors.foregroundMuted,
    fontSize: 12.5,
  },
  unbindPanel: {
    padding: 14,
    borderRadius: 12,
    backgroundColor: theme.colors.surface0,
    borderWidth: 1,
    borderColor: "rgba(217, 119, 87, 0.42)",
    gap: 10,
  },
  replaceFooter: {
    gap: 10,
    paddingTop: 4,
  },
}));
