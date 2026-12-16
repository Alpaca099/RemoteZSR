import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useIsCompactFormFactor } from "@/constants/layout";
import KeyRound from "lucide-react-native/icons/key-round";
import type { HostProfile } from "@/types/host-connection";
import { useHosts, useHostMutations, type PasswordRequiredPairing } from "@/runtime/host-runtime";
import { uriHostLabel } from "./direct-connection";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { getIsElectron, isWeb } from "@/constants/platform";
import {
  isPasswordRefusal,
  resolveHostRefusal,
  type HostRefusalPresentation,
} from "@/hosts/host-refusal";
import { HostRefusalInlineAlert } from "@/hosts/host-refusal-body";
import {
  isSixDigitPairCode,
  loadPairCodeServiceUrl,
  normalizeSixDigitPairCode,
  redeemPairCode,
  resolveDefaultPairCodeServiceUrl,
  savePairCodeServiceUrl,
  type RedeemedPairCodePayload,
} from "@/hosts/pair-code-client";
import { getConnectionHelloRejection } from "@/utils/test-daemon-connection";
import { PairingTargetTracker } from "@/components/pair-link-credentials";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import type { EditingTextInputHandle } from "@/components/ui/text-input";

const FLEX_ONE_STYLE = { flex: 1 } as const;

function parsedHostLabel(input: string, redeemed?: RedeemedPairCodePayload | null): string {
  if (redeemed?.hostName) return redeemed.hostName;
  return uriHostLabel(input) ?? "host";
}

function isDirectLinkInput(raw: string): boolean {
  return raw.includes("#offer=") || raw.startsWith("relay://") || raw.includes("#connect=");
}

const styles = StyleSheet.create((theme) => ({
  helper: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    lineHeight: theme.fontSize.base * 1.45,
  },
  serverToggleRow: {
    alignItems: "flex-start",
  },
  serverBox: {
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
    gap: theme.spacing[2],
  },
  serverHint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: theme.fontSize.sm * 1.4,
  },
  actions: {
    flexDirection: "row",
    gap: theme.spacing[3],
    marginTop: theme.spacing[2],
  },
}));

export interface PairLinkModalProps {
  visible: boolean;
  /** Continues a confirmed pairing whose host asked for a password. */
  passwordRequired?: PasswordRequiredPairing;
  onClose: () => void;
  onCancel?: () => void;
  onSaved?: (result: {
    profile: HostProfile;
    serverId: string;
    hostname: string | null;
    isNewHost: boolean;
  }) => void;
}

export function PairLinkModal({
  visible,
  passwordRequired,
  onClose,
  onCancel,
  onSaved,
}: PairLinkModalProps) {
  return (
    <PairLinkModalContent
      key={`${visible}:${passwordRequired?.link ?? ""}`}
      visible={visible}
      passwordRequired={passwordRequired}
      onClose={onClose}
      onCancel={onCancel}
      onSaved={onSaved}
    />
  );
}

interface PairSaveOutcome {
  profile: HostProfile;
  serverId: string;
  hostname: string | null;
}

async function connectRedeemedPayload(input: {
  redeemed: RedeemedPairCodePayload;
  password: string | undefined;
  submitLink: (
    link: string,
    password?: string,
  ) => Promise<({ status: "connected" } & PairSaveOutcome) | { status: "cancelled" }>;
  probeDirect: (args: {
    endpoint: string;
    password?: string;
    label?: string;
  }) => Promise<PairSaveOutcome>;
}): Promise<PairSaveOutcome | null> {
  if (input.redeemed.nativeOfferUrl) {
    const res = await input.submitLink(input.redeemed.nativeOfferUrl, input.password);
    if (res.status === "cancelled") return null;
    return res;
  }

  let lastError: unknown = null;
  for (const endpoint of input.redeemed.nativeDirectEndpoints) {
    try {
      return await input.probeDirect({
        endpoint,
        ...(input.password ? { password: input.password } : {}),
        label: input.redeemed.hostName,
      });
    } catch (err) {
      if (getConnectionHelloRejection(err)) throw err;
      lastError = err;
    }
  }

  if (lastError instanceof Error) throw lastError;
  throw new Error(
    "该配对码未包含可用的原生连接通道，请在电脑端「设置 → 主机 → 配对设备」开启中继或检查局域网连接。",
  );
}

function PairLinkModalContent({
  visible,
  passwordRequired,
  onClose,
  onCancel,
  onSaved,
}: PairLinkModalProps) {
  const { t } = useTranslation();
  const daemons = useHosts();
  const { beginLinkPairing, probeAndUpsertDirectConnection } = useHostMutations();
  const [pairing] = useState(() => passwordRequired?.pairing ?? beginLinkPairing());
  const initialUrl = passwordRequired?.link;
  const isMobile = useIsCompactFormFactor();

  const offerUrlRef = useRef(initialUrl ?? "");
  const redeemedCacheRef = useRef<{ code: string; payload: RedeemedPairCodePayload } | null>(null);
  const targetTracker = useRef(new PairingTargetTracker(initialUrl));
  const inputRef = useRef<EditingTextInputHandle>(null);

  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [refusalPresentation, setRefusalPresentation] = useState<HostRefusalPresentation | null>(
    null,
  );
  const [password, setPassword] = useState("");
  const [needsPassword, setNeedsPassword] = useState(passwordRequired !== undefined);
  const [passwordResetKey, resetPasswordInput] = useReducer((key: number) => key + 1, 0);
  const [showServerConfig, setShowServerConfig] = useState(false);
  const [pairServiceUrl, setPairServiceUrl] = useState(resolveDefaultPairCodeServiceUrl);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    void (async () => {
      const url = await loadPairCodeServiceUrl();
      if (active) setPairServiceUrl(url);
    })();
    return () => {
      active = false;
    };
  }, [visible]);

  const clearInput = useCallback(() => {
    offerUrlRef.current = "";
    redeemedCacheRef.current = null;
    targetTracker.current = new PairingTargetTracker();
    inputRef.current?.replaceText("");
    setPassword("");
    setNeedsPassword(false);
    setRefusalPresentation(null);
    resetPasswordInput();
  }, []);

  const pairIcon = useMemo(() => <ThemedKeyRound size={16} />, []);

  const handleClose = useCallback(() => {
    if (isSaving) return;
    clearInput();
    setErrorMessage("");
    onClose();
  }, [isSaving, clearInput, onClose]);

  const handleCancel = useCallback(() => {
    if (isSaving) return;
    clearInput();
    setErrorMessage("");
    (onCancel ?? onClose)();
  }, [isSaving, clearInput, onCancel, onClose]);

  const handleToggleServerConfig = useCallback(() => {
    setShowServerConfig((prev) => !prev);
  }, []);

  const handleChangePairServiceUrl = useCallback((next: string) => {
    setPairServiceUrl(next);
  }, []);

  const handleSave = useCallback(
    async (input?: string) => {
      if (isSaving) return;
      const raw = (input ?? offerUrlRef.current).trim();
      if (!raw) {
        setErrorMessage(t("pairing.link.errors.required"));
        return;
      }

      const sixDigit = normalizeSixDigitPairCode(raw);
      if (!sixDigit && !isDirectLinkInput(raw)) {
        setErrorMessage(t("pairing.link.errors.missingOffer"));
        return;
      }

      try {
        setIsSaving(true);
        setErrorMessage("");
        setRefusalPresentation(null);

        let connected: PairSaveOutcome | null = null;
        if (sixDigit) {
          const effectiveServiceUrl = await savePairCodeServiceUrl(pairServiceUrl);
          const cached =
            redeemedCacheRef.current?.code === sixDigit ? redeemedCacheRef.current.payload : null;
          const redeemed =
            cached ?? (await redeemPairCode({ code: sixDigit, serviceUrl: effectiveServiceUrl }));
          redeemedCacheRef.current = { code: sixDigit, payload: redeemed };
          connected = await connectRedeemedPayload({
            redeemed,
            password: password || undefined,
            submitLink: (link, pwd) => pairing.submit(link, pwd),
            probeDirect: probeAndUpsertDirectConnection,
          });
        } else {
          const result = await pairing.submit(raw, password || undefined);
          connected = result.status === "cancelled" ? null : result;
        }

        if (!connected) return;
        const { profile, serverId, hostname } = connected;
        const isNewHost = !daemons.some((daemon) => daemon.serverId === serverId);
        onSaved?.({ profile, serverId, hostname, isNewHost });
        handleClose();
      } catch (error) {
        const rejection = getConnectionHelloRejection(error);
        if (rejection) {
          const presentation = resolveHostRefusal({
            rejection,
            hostName: parsedHostLabel(raw, redeemedCacheRef.current?.payload),
            t,
            canUpdateApp: getIsElectron(),
            canScanQr: !isWeb,
          });
          setRefusalPresentation(presentation);
          setNeedsPassword(isPasswordRefusal(rejection));
          return;
        }
        const message =
          error instanceof Error ? error.message : t("pairing.link.errors.unableToPair");
        setErrorMessage(message);
        if (!isMobile) {
          Alert.alert(t("pairing.link.alert.failedTitle"), message);
        }
      } finally {
        setIsSaving(false);
      }
    },
    [
      daemons,
      handleClose,
      isMobile,
      isSaving,
      onSaved,
      pairServiceUrl,
      pairing,
      password,
      probeAndUpsertDirectConnection,
      t,
    ],
  );

  const handleChangeOfferUrl = useCallback((next: string) => {
    const nextSix = normalizeSixDigitPairCode(next);
    if (redeemedCacheRef.current && redeemedCacheRef.current.code !== nextSix) {
      redeemedCacheRef.current = null;
      setPassword("");
      setNeedsPassword(false);
      resetPasswordInput();
    }
    if (!isSixDigitPairCode(next) && targetTracker.current.changeUrl(next)) {
      setPassword("");
      setNeedsPassword(false);
      resetPasswordInput();
      setErrorMessage("");
      setRefusalPresentation(null);
    }
    offerUrlRef.current = next;
  }, []);

  const handleSavePress = useCallback(() => {
    void handleSave();
  }, [handleSave]);

  const header = useMemo<SheetHeader>(() => ({ title: t("pairing.link.title") }), [t]);

  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={handleClose}
      testID="pair-link-modal"
    >
      <Text style={styles.helper}>{t("pairing.link.helper")}</Text>

      <Field label={t("pairing.link.label")} error={errorMessage || null}>
        <FormTextInput
          ref={inputRef}
          initialValue={initialUrl}
          testID="pair-link-input"
          nativeID="pair-link-input"
          accessibilityLabel={t("pairing.link.label")}
          onChangeText={handleChangeOfferUrl}
          placeholder="482 917 或 https://app.paseo.sh/#offer=..."
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="default"
          invalid={errorMessage.length > 0}
        />
      </Field>
      {refusalPresentation ? (
        <HostRefusalInlineAlert presentation={refusalPresentation} testID="pair-link-refusal" />
      ) : null}

      {needsPassword ? (
        <Field
          label={t("pairing.hostPassword.title", {
            host: parsedHostLabel(offerUrlRef.current, redeemedCacheRef.current?.payload),
          })}
        >
          <FormTextInput
            testID="pair-link-password-input"
            resetKey={`pair-link-password-${passwordResetKey}`}
            accessibilityLabel={t("pairing.hostPassword.label")}
            placeholder={t("pairing.hostPassword.label")}
            onChangeText={setPassword}
            autoFocus
            secureTextEntry
            revealable
            revealAccessibilityLabel={t("pairing.direct.passwordVisibility.show")}
            hideAccessibilityLabel={t("pairing.direct.passwordVisibility.hide")}
          />
        </Field>
      ) : null}

      <View style={styles.serverToggleRow}>
        <Button size="sm" variant="ghost" onPress={handleToggleServerConfig}>
          {showServerConfig ? "收起配对服务器配置 ▲" : "配对服务器地址（高级） ▾"}
        </Button>
      </View>

      {showServerConfig ? (
        <View style={styles.serverBox}>
          <Field label="配对码后端接口地址">
            <FormTextInput
              initialValue={pairServiceUrl}
              onChangeText={handleChangePairServiceUrl}
              placeholder="https://api.your-domain.cn"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
            />
          </Field>
          <Text style={styles.serverHint}>
            默认优先读取云端配对服务地址，开发联调时指向本机 http://127.0.0.1:18766（对应接口 GET
            /v1/pair-codes/:code）。
          </Text>
        </View>
      ) : null}

      <View style={styles.actions}>
        <Button
          style={FLEX_ONE_STYLE}
          variant="secondary"
          onPress={handleCancel}
          disabled={isSaving}
          testID="pair-link-cancel"
          accessibilityRole="button"
          accessibilityLabel={t("pairing.link.actions.cancel")}
        >
          {t("pairing.link.actions.cancel")}
        </Button>
        <Button
          style={FLEX_ONE_STYLE}
          variant="default"
          onPress={handleSavePress}
          disabled={isSaving}
          testID="pair-link-submit"
          accessibilityRole="button"
          accessibilityLabel={t("pairing.link.actions.pair")}
          leftIcon={pairIcon}
        >
          {isSaving ? t("pairing.link.actions.pairing") : t("pairing.link.actions.pair")}
        </Button>
      </View>
    </AdaptiveModalSheet>
  );
}

const ThemedKeyRound = withUnistyles(KeyRound, (theme) => ({
  color: theme.colors.accentForeground,
}));
