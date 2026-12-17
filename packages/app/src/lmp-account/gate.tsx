import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { getRandomBytesAsync } from "expo-crypto";
import { useNativeSplashLaunchCommit } from "@/native-splash";
import { AccountError, createAccountApi, type Binding, type Device, type Session } from "./api";
import * as vault from "expo-secure-store";
const api = createAccountApi();
const key = "lmp.android.session";
const menu = createContext<{ email: string; open: () => void } | null>(null);
function Button({
  label,
  onPress,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={[s.button, disabled && s.dim]}
    >
      <Text style={s.action}>{label}</Text>
    </Pressable>
  );
}
export function AndroidAccountRow() {
  const value = useContext(menu);
  if (!value) return null;
  return (
    <Pressable accessibilityRole="button" onPress={value.open} style={s.row}>
      <Text numberOfLines={1} style={s.brand}>
        {value.email}
      </Text>
      <Text style={s.note}>账号与设备管理</Text>
    </Pressable>
  );
}
export function AndroidAccountGate({ children }: { children: React.ReactNode }) {
  return Platform.OS === "android" ? <Gate>{children}</Gate> : <>{children}</>;
}
function Gate({ children }: { children: React.ReactNode }) {
  useNativeSplashLaunchCommit();
  const [session, setSession] = useState<Session | null>(null);
  const current = useRef<Session | null>(null);
  const [pending, setPending] = useState(false),
    [error, setError] = useState(""),
    [email, setEmail] = useState(""),
    [code, setCode] = useState("");
  const [open, setOpen] = useState(false),
    [devices, setDevices] = useState<Device[]>([]),
    [binding, setBinding] = useState<Binding | null>(null);
  const [seconds, setSeconds] = useState(0),
    [restoring, setRestoring] = useState(true);
  const [foreground, setForeground] = useState(true);
  const active = useRef(false);
  function change(next: Session | null) {
    current.current = next;
    setSession(next);
    setDevices([]);
    setBinding(null);
    setOpen(false);
    setCode("");
    setError("");
    setSeconds(0);
  }
  async function clear() {
    change(null);
    setEmail("");
    await vault.deleteItemAsync(key);
  }
  async function perform(fn: () => Promise<void>) {
    if (active.current) return;
    active.current = true;
    setPending(true);
    setError("");
    const started = current.current;
    try {
      await fn();
    } catch (e) {
      if (started && started === current.current && e instanceof AccountError && e.status === 401)
        await clear();
      setError(e instanceof AccountError ? e.message : "操作未完成，请稍后重试。");
    } finally {
      active.current = false;
      setPending(false);
    }
  }
  async function restore() {
    try {
      const raw = await vault.getItemAsync(key);
      if (raw) {
        const saved: Session = JSON.parse(raw);
        if (saved.expiresAt > Date.now() && saved.token && saved.uid) {
          const user = await api.me(saved.token);
          if (user.id === saved.uid) change(saved);
        } else await clear();
      }
    } catch (e) {
      if (e instanceof AccountError && e.status === 401) await clear();
      setError("暂时无法恢复登录，请重新验证邮箱。");
    } finally {
      setRestoring(false);
    }
  }
  useEffect(() => {
    void restore();
    const sub = AppState.addEventListener("change", (v) => setForeground(v === "active"));
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (!seconds) return;
    const id = setTimeout(() => setSeconds((n) => Math.max(n - 1, 0)), 1000);
    return () => clearTimeout(id);
  }, [seconds]);
  async function refresh(user: Session) {
    const data = await api.devices(user.token);
    const raw = await vault.getItemAsync("lmp.bind." + user.uid);
    const local: Binding | null = raw ? JSON.parse(raw) : null;
    if (current.current !== user) return;
    setDevices(data.devices);
    setBinding(local && data.devices.some((d) => d.id === local.id) ? local : null);
  }
  useEffect(() => {
    if (!session || !foreground) return;
    let live = true;
    async function check(user: Session) {
      try {
        if (user.expiresAt <= Date.now()) throw new AccountError(401, "登录已过期");
        if (binding && devices.some((d) => d.id === binding.id && d.current))
          await api.pulse(user.token, binding);
        else await api.me(user.token);
      } catch (e) {
        if (!live || current.current !== user) return;
        if (e instanceof AccountError && e.status === 401) {
          await clear();
          setError("登录已失效，请重新登录。");
        } else if (e instanceof AccountError && [404, 409].includes(e.status)) setBinding(null);
      }
    }
    void check(session);
    const timer = setInterval(() => void check(session), 30000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [session, foreground, binding, devices]);
  if (restoring)
    return (
      <View style={s.page}>
        <ActivityIndicator color="#ed9367" />
      </View>
    );
  if (!session)
    return (
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.page}>
        <Text style={s.brand}>LET ME PLAY</Text>
        <Text style={s.title}>邮箱登录</Text>
        <Text style={s.note}>与电脑端使用同一邮箱，首次验证后自动注册。</Text>
        <TextInput
          placeholderTextColor="#a49b94"
          placeholder="邮箱地址"
          accessibilityLabel="邮箱地址"
          style={s.input}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          editable={!pending}
          value={email}
          onChangeText={(v) => {
            setEmail(v);
            setCode("");
          }}
        />
        <Button
          label={seconds ? seconds + " 秒后重新发送" : "获取验证码"}
          disabled={pending || seconds > 0 || !email.trim()}
          onPress={() =>
            void perform(async () => {
              const result = await api.send(email);
              setSeconds(result.retryAfter || 60);
              setCode("");
              setError("已发送，验证码 5 分钟内有效。");
            })
          }
        />
        <TextInput
          placeholderTextColor="#a49b94"
          placeholder="6 位邮箱验证码"
          accessibilityLabel="验证码"
          style={s.input}
          keyboardType="number-pad"
          maxLength={6}
          value={code}
          onChangeText={(v) => setCode(v.replace(/\D/g, ""))}
          editable={!pending}
        />
        <Button
          label={pending ? "请稍候…" : "登录"}
          disabled={pending || code.length !== 6 || !email.trim()}
          onPress={() =>
            void perform(async () => {
              const user = await api.verify(email, code);
              await vault.setItemAsync(key, JSON.stringify(user));
              change(user);
              await refresh(user);
            })
          }
        />
        <Text accessibilityLiveRegion="polite" style={s.note}>
          {error}
        </Text>
      </ScrollView>
    );
  const mine = devices.find((d) => d.id === binding?.id);
  return (
    <menu.Provider
      value={{
        email: session.email,
        open: () => {
          setOpen(true);
          void perform(() => refresh(session));
        },
      }}
    >
      {children}
      <Modal visible={open} onRequestClose={() => setOpen(false)} animationType="slide">
        <ScrollView contentContainerStyle={s.page}>
          <Text style={s.brand}>LET ME PLAY</Text>
          <Text style={s.title}>账号与设备</Text>
          <Text style={s.note}>{session.email}</Text>
          <Text style={s.note}>在线表示账号最近有活动。绑定后仍需电脑端授权才能远程连接。</Text>
          {devices.map((d) => (
            <View key={d.id} style={s.row}>
              <Text style={s.brand}>
                {d.label}
                {d.current ? " · 本机" : ""}
              </Text>
              <Text style={s.note}>
                {d.online ? "账号在线" : "离线"} · {new Date(d.seen).toLocaleString()}
              </Text>
              <Button
                label="解绑"
                disabled={pending}
                onPress={() =>
                  Alert.alert("解绑设备", "解绑 " + d.label + " 并退出其关联登录？", [
                    { text: "取消" },
                    {
                      text: "解绑",
                      onPress: () =>
                        void perform(async () => {
                          await api.remove(session.token, d.id);
                          if (d.current) await clear();
                          else await refresh(session);
                        }),
                    },
                  ])
                }
              />
            </View>
          ))}
          {!devices.some((d) => d.current) && (
            <Button
              label={mine ? "重新连接本机" : "绑定这部手机"}
              disabled={pending}
              onPress={() =>
                void perform(async () => {
                  if (binding && mine) await api.connect(session.token, binding);
                  else {
                    const proof = Array.from(await getRandomBytesAsync(32), (b) =>
                      b.toString(16).padStart(2, "0"),
                    ).join("");
                    const { id } = await api.bind(session.token, proof);
                    await vault.setItemAsync(
                      "lmp.bind." + session.uid,
                      JSON.stringify({ id, proof }),
                    );
                  }
                  await refresh(session);
                })
              }
            />
          )}
          <Text style={s.note}>{error}</Text>
          <Button
            label="刷新设备"
            disabled={pending}
            onPress={() => void perform(() => refresh(session))}
          />
          <Button
            label="退出登录"
            disabled={pending}
            onPress={() =>
              Alert.alert("退出登录", "确定退出当前账号？", [
                { text: "取消" },
                {
                  text: "退出",
                  onPress: () =>
                    void perform(async () => {
                      try {
                        await api.logout(session.token);
                      } finally {
                        await clear();
                      }
                    }),
                },
              ])
            }
          />
          <Button label="返回工作区" onPress={() => setOpen(false)} />
        </ScrollView>
      </Modal>
    </menu.Provider>
  );
}
const s = StyleSheet.create({
  page: {
    flexGrow: 1,
    justifyContent: "center",
    backgroundColor: "#181615",
    paddingHorizontal: 26,
    paddingVertical: 52,
    gap: 15,
  },
  title: { color: "#f7f2ed", fontSize: 29, fontWeight: "700" },
  brand: { color: "#e6936f", fontSize: 16, fontWeight: "600" },
  note: { color: "#ada39d", fontSize: 14, lineHeight: 21 },
  row: { padding: 12, gap: 6 },
  dim: { opacity: 0.5 },
  button: { backgroundColor: "#e99670", borderRadius: 12, padding: 13, alignItems: "center" },
  action: { color: "#281910", fontWeight: "700", fontSize: 15 },
  input: {
    color: "#fff",
    borderRadius: 12,
    borderColor: "#544943",
    borderWidth: 1,
    padding: 14,
    fontSize: 16,
  },
});
