import * as Crypto from "expo-crypto";
import { useSessionStore } from "@/stores/session-store";
import { planTimelineTailFetch } from "@/timeline/timeline-sync-plan";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import type { Computer } from "./api";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Alert,
  AppState, DeviceEventEmitter, NativeModules, Linking, PermissionsAndroid,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { FormTextInput } from "@/components/ui/form-field";
import { PressHighlight } from "@/components/ui/press-highlight";
import { getRandomBytesAsync } from "expo-crypto";
import { useNativeSplashLaunchCommit } from "@/native-splash";
import {
  AccountError,
  createAccountApi,
  type Binding,
  type Device,
  type Session,
} from "./api";
import * as vault from "expo-secure-store";
const api = createAccountApi();
const syncError = "设备状态更新失败，请刷新重试。";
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
    <PressHighlight
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={[s.button, disabled && s.dim]}
    >
      <Text style={s.action}>{label}</Text>
    </PressHighlight>
  );
}
export function AndroidAccountRow() {
  const value = useContext(menu);
  if (!value) return null;
  return (
    <PressHighlight
      accessibilityRole="button"
      onPress={value.open}
      style={s.row}
    >
      <Text numberOfLines={1} style={s.brand}>
        {value.email}
      </Text>
      <Text style={s.note}>账号与设备管理</Text>
    </PressHighlight>
  );
}
export function AndroidAccountGate({
  children,
}: {
  children: React.ReactNode;
}) {
  return Platform.OS === "android" ? <Gate>{children}</Gate> : children;
}
async function checkAndroidUpdate(manual = false,email="") {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const audience=email?await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,"lmp-release:"+email.trim().toLowerCase()):"";
    const response=await fetch("https://api.letmeplay.cn:8446/updates/android/latest.json",{signal:controller.signal,headers:{"X-Lmp-Audience":audience}});
    if (!response.ok) throw Error();
    const release = await response.json();
    const version = String(release.version).replace(/^v/, "");
    if (!/^\d+\.\d+\.\d+$/.test(version) || release.prerelease || release.draft) throw Error();
    const current = require("../../package.json").version.split(".").map(Number);
    const parts = version.split(".").map(Number);
    const diff = parts.findIndex((n, i) => n !== current[i]);
    if (diff < 0 || parts[diff] <= current[diff]) {
      if (manual) Alert.alert("已是最新版本");
      return;
    }
    if(!/^[a-f0-9]{64}$/.test(release.sha256))throw Error();
    if(AppState.currentState==="active")Alert.alert("发现 LMP "+version,(release.required?"远程控制需升级。":"")+release.releaseNotes+"\n下载校验后请在系统安装器中确认。",[
      {text:"稍后"},{text:"下载更新",onPress:async()=>{
        try{await NativeModules.LmpUpdater.install(version,release.sha256)}
        catch{Alert.alert("更新未完成","请检查网络、存储空间及安装包签名。开发版请联系邀请人。")}
        finally{DeviceEventEmitter.emit("LmpUpdateProgress",null)}
      }}
    ]);
  } catch {
    if (manual) Alert.alert("暂时无法获取更新信息，请稍后重试");
  } finally { clearTimeout(timeout); }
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
  const [codeReset, setCodeReset] = useState(0);
  const [seconds, setSeconds] = useState(0),
    [restoring, setRestoring] = useState(true);
  const [foreground, setForeground] = useState(true);
  const [computers, setComputers] = useState<Computer[]>([]);
  const [removing,setRemoving]=useState<Device|null>(null);
  const [pin,setPin]=useState("");
  const [health,setHealth]=useState("");
  const [diagnosis,setDiagnosis]=useState("");
  const serverRef=useRef("");
  const manualStop=useRef(false);
  const lostSince = useRef<number | null>(null);
  const nextProbe=useRef(0);
  const probeEpoch=useRef(0);
  const [selected, setSelected] = useState("");
  useEffect(()=>{if(session?.email)void checkAndroidUpdate(false,session.email)},[session?.email]);
  const [progress,setProgress]=useState<number|null>(null);
  useEffect(()=>{const sub=DeviceEventEmitter.addListener("LmpUpdateProgress",setProgress);return ()=>sub.remove()},[]);
  useEffect(() => {
    if (!selected || !session) return;
    const enable = () => NativeModules.LmpSync?.enable(true);
    if (AppState.currentState === "active") enable();
    const sub = AppState.addEventListener("change", state => { if (state === "active") enable(); });
    return () => { sub.remove(); NativeModules.LmpSync?.enable(false); };
  }, [selected, session]);
  const [status, setStatus] = useState("");
  const active = useRef(false);
  const revision = useRef(0);
  const change = useCallback((next: Session | null) => {
    revision.current++;
    current.current = next;
    setRemoving(null); setPin(""); setHealth(""); setDiagnosis("");
    serverRef.current=""; manualStop.current=false;
    lostSince.current = null;
    nextProbe.current=0; probeEpoch.current++;
    setSession(next);
    setDevices([]);
    setBinding(null);
    getHostRuntimeStore().switchEmailAccount(next?.uid ?? null);
    setSelected("");
    setComputers([]);
    setStatus("");
    setOpen(!!next);
    setCode("");
    setError("");
    setSeconds(0);
  }, []);
  const clear = useCallback(async () => {
    change(null);
    setEmail("");
    await vault.deleteItemAsync(key);
  }, [change]);
  const perform = useCallback(
    async (fn: () => Promise<void>) => {
      if (active.current) return;
      active.current = true;
      setPending(true);
      setError("");
      const started = current.current;
      try {
        await fn();
      } catch (e) {
        if (
          started &&
          started === current.current &&
          e instanceof AccountError &&
          e.status === 401
        )
          await clear();
        setError(
          e instanceof AccountError ? e.message : "操作未完成，请稍后重试。"
        );
      } finally {
        active.current = false;
        setPending(false);
      }
    },
    [clear]
  );
  useEffect(() => {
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
    void restore();
    const sub = AppState.addEventListener("change", (v) =>
      { if (v === "active") nextProbe.current = 0; setForeground(v === "active"); }
    );
    return () => sub.remove();
  }, [change, clear]);
  useEffect(() => {
    if (!seconds) return;
    const id = setTimeout(() => setSeconds((n) => Math.max(n - 1, 0)), 1000);
    return () => clearTimeout(id);
  }, [seconds]);
  const refresh = useCallback(async (user: Session, showList = true) => {
    const request = ++revision.current;
    const valid = () =>
      current.current === user && request === revision.current;
    if (user.expiresAt <= Date.now()) throw new AccountError(401, "登录已过期");
    const raw = await vault.getItemAsync("lmp.bind." + user.uid);
    if (!valid()) return;
    const local: Binding | null = raw ? JSON.parse(raw) : null;
    let verified = false;
    // Publish presence before reading the list, including on cold start.
    if (local) {
      try {
        await api.pulse(user.token, local);
        verified = true;
      } catch (e) {
        if (!(e instanceof AccountError) || ![404, 409].includes(e.status))
          throw e;
        // Only the explicit reconnect action can reclaim a disconnected device.
        if (!valid()) return;
        if (e.status === 404)
          await vault.deleteItemAsync("lmp.bind." + user.uid);
        showList = true;
      }
    } else if (!showList) await api.me(user.token);
    if (!valid()) return;
    if (!verified) {
      setBinding(null);
      setComputers([]);
      setSelected("");
      setOpen(true);
      getHostRuntimeStore().endAccountControl();
      const data = await api.devices(user.token);
      if (!valid()) return;
      setDevices(data.devices);
      setBinding(local && data.devices.some(d => d.id === local.id) ? local : null);
      setStatus("");
      return;
    }
    if (!showList) return;
    const listing = await api.computers(user.token).catch((e) => {
      if (e instanceof AccountError && e.status === 401) throw e;
      return null;
    });
    if (!valid()) return;
    if (listing) {
      setComputers(listing.hosts);
      setStatus(
        listing.hosts.length
          ? ""
          : "请在电脑端的设备管理中开启「允许同账号控制」。"
      );
    } else {
      setComputers([]);
      setStatus("电脑列表暂不可用，请检查账号服务版本。");
    }
    const data = await api.devices(user.token);
    if (!valid()) return;
    setDevices(data.devices);
    setBinding(
      local && data.devices.some((d) => d.id === local.id) ? local : null
    );
  }, []);
  useEffect(() => {
    if (!session || (!foreground && !selected)) return;
    let live = true;
    let checking = false;
    let last = 0;
    async function check(user: Session) {
      if (!live || checking || active.current || current.current !== user) return;
      checking = true;
      last = Date.now();
      try {
        await refresh(user, open);
        if (live && open)
          setError((previous) => (previous === syncError ? "" : previous));
      } catch (e) {
        if (!live || active.current || current.current !== user) return;
        if (e instanceof AccountError && e.status === 401) {
          await clear();
          setError("登录已失效，请重新登录。");
        } else if (open) setError(syncError);
      } finally { checking = false; }
    }
    void check(session);
    const heartbeat = selected && !foreground ? DeviceEventEmitter.addListener("LmpHeartbeat", () => {
      if (Date.now() - last >= 20000) void check(session);
    }) : undefined;
    const timer = setInterval(() => void check(session), open ? 10000 : 30000);
    return () => {
      live = false;
      heartbeat?.remove();
      clearInterval(timer);
    };
  }, [session, foreground, selected, open, refresh, clear]);
  const menuValue = useMemo(
    () =>
      session
        ? {
            email: session.email,
            open: () => {
              setError("");
              setOpen(true);
            },
          }
        : null,
    [session]
  );
  const selectComputer = useCallback(
    (computer: Computer) => {
      if (!session || !computer.online) return;
      void perform(async () => {
        manualStop.current=false;
        probeEpoch.current++;
        nextProbe.current=Date.now()+30000;
        revision.current++;
        let live = true;
        const valid = () => live && current.current === session;
        let stage = "账号服务";
        let timer: ReturnType<typeof setTimeout> | undefined;
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            live = false;
            reject(new AccountError(0, stage + "超时，请刷新电脑列表后重试。"));
          }, 30000);
        });
        try {
          setStatus("正在请求连接 " + computer.label + "…");
          const access = await Promise.race([
            api.select(session.token, computer.id),
            deadline,
          ]);
          if (!valid()) return;
          getHostRuntimeStore().endAccountControl();
          // Keep the current device selected while its replacement transport starts.
          stage = "电脑自动响应";
          setStatus("正在等待电脑自动响应，无需手动确认…");
          const waitForHost = async () => {
            for (let i = 0; i < 16; i++) {
              await new Promise((resolve) => setTimeout(resolve, 850));
              if (!valid()) return;
              if ((await api.ready(session.token, computer.id)).ok) return;
            }
            throw new AccountError(
              0,
              "电脑未响应，请检查电脑端是否在线并已开启同账号控制。"
            );
          };
          await Promise.race([waitForHost(), deadline]);
          if (!valid()) return;
          stage = "中继连接";
          setStatus("电脑已响应，正在连接中继…");
          const connected = await Promise.race([
            getHostRuntimeStore().selectAccountComputer(
              {
                v: 2,
                serverId: access.serverId,
                daemonPublicKeyB64: access.daemonPublicKeyB64,
                relay: { endpoint: "relay.letmeplay.cn:8446", useTls: true },
                minimumSecurityMode: "protected",
              },
              access.ticket,
              computer.label,
              valid
            ),
            deadline,
          ]);
          if (!connected && valid()) throw new AccountError(0, "中继尚未就绪，请检查电脑连接");
          if (connected && valid()) {
            setHealth("中继已连接");
            serverRef.current=access.serverId;
            setSelected(computer.id);
            setOpen(false);
          }
        } catch (e) {
          live = false;
          if (stage !== "账号服务") {
            setStatus("正在结束本次连接…");
            await api.release(session.token).catch(() => undefined);
          }
          if (e instanceof AccountError) throw e;
          throw new AccountError(
            0,
            stage === "中继连接"
              ? "电脑已响应，但中继连接未建立。请检查两端网络及电脑的独立密码设置，然后重新连接。"
              : stage + "失败，请刷新电脑列表后重试。"
          );
        } finally {
          live = false;
          clearTimeout(timer);
          setStatus("");
        }
      });
    },
    [session, perform]
  );
  const disconnect = useCallback(() => {
    if (session)
      void perform(async () => {
        manualStop.current=true; probeEpoch.current++; setHealth("已手动断开，请点击电脑名称重新连接");
        getHostRuntimeStore().endAccountControl();
        setSelected("");
        await api.release(session.token);
      });
  }, [session, perform]);
  const closePanel = useCallback(() => setOpen(false), []);
  const editEmail = useCallback((v: string) => {
    setEmail(v);
    setCode("");
  }, []);
  const editCode = useCallback(
    (v: string) => setCode(v.replace(/\D/g, "")),
    []
  );
  const sendCode = useCallback(
    () =>
      void perform(async () => {
        const result = await api.send(email);
        setCodeReset((n) => n + 1);
        setSeconds(result.retryAfter || 60);
        setCode("");
        setError("已发送，验证码 5 分钟内有效。");
      }),
    [perform, email]
  );
  const login = useCallback(
    () =>
      void perform(async () => {
        const user = await api.verify(email, code);
        await vault.setItemAsync(key, JSON.stringify(user));
        change(user);
      }),
    [perform, email, code, change]
  );
  const mine = devices.find((d) => d.id === binding?.id);
  const bound = mine?.current === true && mine.kind === "mobile";
  useEffect(()=>{
    if(!session || (!foreground && !selected) || !bound || removing) return;

    let syncing = false;
    let needsSync = !!selected;
    let retrySync = 0;
    let failures = 0;
    const sync = async () => {
      const id = serverRef.current;
      if (!id || syncing || Date.now() < retrySync) return;
      syncing = true;
      const runtime = getHostRuntimeStore();
      try {
        const agent = useSessionStore.getState().sessions[id]?.focusedAgentId;
        await Promise.all([
          runtime.refreshDirectories(id),
          runtime.refreshAgentDirectory({serverId:id}),
          agent ? runtime.fetchAgentTimeline(id, agent, planTimelineTailFetch()) : Promise.resolve(),
        ]);
        needsSync = false;
      } catch {
        retrySync = Date.now() + 15000;
      } finally { syncing = false; }
    };
    const tick=()=>{
      if(active.current || manualStop.current || current.current!==session) return;
      const client=selected ? getHostRuntimeStore().getSnapshot(serverRef.current)?.client : null;
      if(client?.getConnectionState().status==="connected"){
        failures = 0;
        if (needsSync || lostSince.current !== null) void sync();
        lostSince.current = null;
        if (nextProbe.current) probeEpoch.current++;
        nextProbe.current = 0;
        const ms=client.getLastLivenessRttMs();
        setHealth(ms==null?"中继已连接 · 等待延迟采样":"中继已连接 · "+Math.round(ms)+" ms");
        return;
      }
      if(selected){
        if (lostSince.current === null) setHealth("连接中断，正在恢复…");
        needsSync = true;
        lostSince.current ??= Date.now();
        if (Date.now() - lostSince.current < 4000) return;
      }
      if(Date.now()<nextProbe.current) return;
      nextProbe.current = Date.now() + Math.min(60000, 15000 * 2 ** Math.min(2, failures++));
      const epoch=++probeEpoch.current;
      const stillDisconnected = () => {
        if (cancelled || epoch !== probeEpoch.current || current.current !== session ||
            manualStop.current || active.current) return false;
        const client = getHostRuntimeStore().getSnapshot(serverRef.current)?.client;
        return !selected || client?.getConnectionState().status !== "connected";
      };
      void api.computers(session.token).then(({ hosts }) => {
        if (!stillDisconnected()) return;
        setComputers(hosts);
        const host = hosts.length === 1 ? hosts[0] : undefined;
        if (host?.online && (!selected || selected === host.id)) selectComputer(host);
        else if (host) setHealth("电脑离线，正在等待电脑恢复在线");
        else setHealth("未找到可连接的电脑，请检查设备绑定和同账号控制");
      }).catch(() => {
        if (stillDisconnected()) setHealth("账号服务暂时不可达，将自动重试");
      });
    };
    let cancelled=false;
    const pulse = selected ? DeviceEventEmitter.addListener("LmpHeartbeat", (network: boolean) => {
      if (cancelled || active.current || manualStop.current || current.current !== session) return;
      if (network) { failures = 0; nextProbe.current = 0; needsSync = true; }
      if (!foreground || network) {
        getHostRuntimeStore().getSnapshot(serverRef.current)?.client?.ensureConnected({verify:true});
        tick();
      }
    }) : undefined;
    const timer=setInterval(tick,foreground ? 2000 : 5000);
    tick();
    return ()=>{cancelled=true; pulse?.remove(); clearInterval(timer);};
  },[session,foreground,bound,selected,selectComputer,removing]);
  const bindPhone = useCallback(() => {
    if (!session) return;
    void perform(async () => {
      if (binding && mine) await api.connect(session.token, binding);
      else {
        const proof = Array.from(await getRandomBytesAsync(32), (b) =>
          b.toString(16).padStart(2, "0")
        ).join("");
        const { id } = await api.bind(session.token, proof);
        await vault.setItemAsync(
          "lmp.bind." + session.uid,
          JSON.stringify({ id, proof })
        );
      }
      await refresh(session);
    });
  }, [session, binding, mine, perform, refresh]);
  const reloadDevices = useCallback(() => {
    if (session) void perform(() => refresh(session));
  }, [session, perform, refresh]);
  const logout = useCallback(() => {
    if (session)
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
      ]);
  }, [session, perform, clear]);
  const confirmRemove = useCallback(
    (d: Device) => {
      if (!session) return;
      Alert.alert("解绑设备", "解绑 " + d.label + " 并退出其关联登录？", [
        { text: "取消" },
        {
          text: "发送解绑验证码",
          onPress: () =>
            void perform(async () => {
              await api.sendRemoval(session.token,d.id,session.email);
              setRemoving(d); setPin("");
            }),
        },
      ]);
    },
    [session, clear, perform, refresh]
  );
  if (restoring)
    return (
      <View style={s.page}>
        <ActivityIndicator color="#ed9367" />
      </View>
    );
  if (!session)
    return (
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={s.page}
      >
        <Text style={s.brand}>LET ME PLAY</Text>
        <Text style={s.title}>邮箱登录</Text>
        <Text style={s.note}>与电脑端使用同一邮箱，首次验证后自动注册。</Text>
        <FormTextInput
          placeholderTextColor="#a49b94"
          placeholder="邮箱地址"
          accessibilityLabel="邮箱地址"
          style={s.input}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          editable={!pending}
          initialValue={email}
          onChangeText={editEmail}
        />
        <Button
          label={seconds ? seconds + " 秒后重新发送" : "获取验证码"}
          disabled={pending || seconds > 0 || !email.trim()}
          onPress={sendCode}
        />
        <FormTextInput
          placeholderTextColor="#a49b94"
          placeholder="6 位邮箱验证码"
          accessibilityLabel="验证码"
          style={s.input}
          keyboardType="number-pad"
          maxLength={6}
          initialValue=""
          resetKey={email + "-" + codeReset}
          onChangeText={editCode}
          editable={!pending}
        />
        <Button
          label={pending ? "请稍候…" : "登录"}
          disabled={pending || code.length !== 6 || !email.trim()}
          onPress={login}
        />
        <Text accessibilityLiveRegion="polite" style={s.note}>
          {error}
        </Text>
      </ScrollView>
    );
  return (
    <menu.Provider value={menuValue}>
      {bound && children}
      <Modal visible={open || !bound} onRequestClose={bound ? closePanel : () => {}} animationType="slide">
        <ScrollView contentContainerStyle={s.page}>
          <Text style={s.brand}>LET ME PLAY</Text>
          <Text style={s.title}>账号与设备</Text>
          <Text style={s.note}>{session.email}</Text>
          <Text style={s.brand}>{bound ? "选择电脑" : "请先绑定这部手机"}</Text>
          {!!status && <Text style={s.note}>{status}</Text>}
          {!!health && <Text style={s.note}>{health}</Text>}
          {!!diagnosis && <Text style={s.note}>{diagnosis}</Text>}
          {bound && <Button label="一键诊断" disabled={pending} onPress={()=>void perform(async()=>{
            const start=Date.now();
            setDiagnosis("正在检查账号服务…");
            try {
              const {hosts}=await api.computers(session.token);
              setDiagnosis("账号接口 "+(Date.now()-start)+" ms · "+(!hosts.length?"未收到共享，请检查电脑端绑定及授权":hosts.some(h=>h.online)?"电脑在线，请查看中继连接状态":"电脑或中继离线"));
            }catch(e){setDiagnosis("账号接口请求失败");throw e;}
          })}/>}
          {!!error && (
            <Text accessibilityLiveRegion="polite" style={s.note}>
              {error}
            </Text>
          )}
          {bound && computers.map((c) => (
            <ComputerRow
              key={c.id}
              computer={c}
              pending={pending}
              select={selectComputer}
            />
          ))}
          <Button label={progress===null?"检查版本更新":"正在下载 "+progress+"%"} onPress={() => void checkAndroidUpdate(true,session?.email)} />
          {Number(Platform.Version) >= 33 && <Button label="开启任务通知" onPress={() => void PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS).then(result => {
            if (result !== "granted") void Linking.openSettings();
          })} />}
          {!!selected && (
            <Button
              label="断开当前电脑"
              onPress={disconnect}
              disabled={pending}
            />
          )}
          {bound && <Button
            label="刷新电脑列表"
            disabled={pending}
            onPress={reloadDevices}
          />}
          <Text style={s.brand}>手机 {devices.some(d=>d.kind==="mobile")?1:0}/1 · 电脑 {devices.some(d=>d.kind==="desktop")?1:0}/1</Text>
          {removing && <>
            <Text style={s.note}>解绑 {removing.label} · 请输入邮件中的验证码，5 分钟内有效</Text>
            <FormTextInput style={s.input} initialValue="" placeholder="解绑验证码" keyboardType="number-pad" maxLength={6} onChangeText={setPin}/>
            <Button label="确认解绑" disabled={pending||pin.length!==6} onPress={()=>void perform(async()=>{
              await api.remove(session.token,removing.id,pin);
              setRemoving(null);setPin("");
              if(removing.current) await clear();
              else {manualStop.current=true;getHostRuntimeStore().endAccountControl();setSelected("");setHealth("");await refresh(session);}
            })}/>
            <Button label="取消解绑" onPress={()=>{setRemoving(null);setPin("");}}/>
          </>}
          <Text style={s.note}>
            每个账号限绑定一部手机和一台电脑。换机前请先解绑原设备。
          </Text>
          {devices.map((d) => (
            <DeviceRow
              key={d.id}
              d={d}
              pending={pending}
              onRemove={confirmRemove}
            />
          ))}
          {!bound && (
            <Button
              label={mine ? "重新连接本机" : "绑定这部手机"}
              disabled={pending}
              onPress={bindPhone}
            />
          )}
          <Button label="刷新设备" disabled={pending} onPress={reloadDevices} />
          <Button label="退出登录" disabled={pending} onPress={logout} />
          {bound && <Button label="返回工作区" onPress={closePanel} />}
        </ScrollView>
      </Modal>
    </menu.Provider>
  );
}
function ComputerRow({
  computer,
  pending,
  select,
}: {
  computer: Computer;
  pending: boolean;
  select: (c: Computer) => void;
}) {
  const connect = useCallback(() => select(computer), [select, computer]);
  return (
    <Button
      label={computer.label + (computer.online ? " · 连接" : " · 离线")}
      disabled={!computer.online || pending}
      onPress={connect}
    />
  );
}
function DeviceRow({
  d,
  pending,
  onRemove,
}: {
  d: Device;
  pending: boolean;
  onRemove: (device: Device) => void;
}) {
  const removeDevice = useCallback(() => onRemove(d), [d, onRemove]);
  return (
    <View style={s.row}>
      <Text style={s.brand}>
        {d.kind === "mobile" ? "手机" : d.kind === "desktop" ? "电脑" : "旧设备"} · {d.label}
        {d.current ? " · 本机" : ""}
      </Text>
      <Text style={s.note}>
        {d.online ? "账号在线" : "离线"} · {new Date(d.seen).toLocaleString()}
      </Text>
      <Button label="解绑" disabled={pending} onPress={removeDevice} />
    </View>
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
  button: {
    backgroundColor: "#e99670",
    borderRadius: 12,
    padding: 13,
    alignItems: "center",
  },
  action: { color: "#281910", fontWeight: "700", fontSize: 15 },
  input: {
    backgroundColor: "#181615",
    color: "#fff",
    borderRadius: 12,
    borderColor: "#544943",
    borderWidth: 1,
    padding: 14,
    fontSize: 16,
  },
});
