import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { resolvePaseoHome } from "@getpaseo/server/daemon-control";
import { app, BrowserWindow, dialog, ipcMain, net, powerMonitor, safeStorage } from "electron";

export interface DesktopAccountDevice {
  kind?: string;
  id: string;
  label: string;
  current: boolean;
  online: boolean;
  seen: number;
}

export interface DesktopAccountState {
  enabled: boolean;
  signedIn: boolean;
  email: string;
  uid: string;
  bound: boolean;
  sharing: boolean;
  deviceLabel: string;
  serverId: string;
  relayEndpoint: string;
  devices: DesktopAccountDevice[];
  lastPublishedAt: number | null;
  lastError: string;
}

interface StoredLogin {
  token: string;
  email: string;
  uid: string;
  expiresAt: number;
  sharing: boolean;
  deviceLabel: string;
  bindingId?: string;
  bindingProof?: string;
}

interface StoredProofEntry {
  id: string;
  proof: string;
}

const API_BASE = "https://api.letmeplay.cn:8446/v1/";
const RELAY_ENDPOINT = "relay.letmeplay.cn:8446";

const ERROR_MESSAGES: Record<string, string> = {
  update_required: "远程控制需要升级 LMP 客户端，请在设置中检查更新。",
  invalid_email: "请填写有效的邮箱地址。",
  invalid_code: "验证码不匹配，请使用最新邮件中的验证码。",
  code_exhausted: "已达到尝试次数上限，请重新获取验证码。",
  code_unavailable: "验证码已失效，请重新获取。",
  code_pending: "验证码正在发送，请稍候。",
  cooldown: "请在上次发送 60 秒后重试。",
  quota: "今天的发信额度已用完，请明天再试。",
  mail_failed: "验证码发送失败，请稍后重试。",
  disabled: "账号已停用，请联系管理员。",
  invite_required: "当前为内测阶段，请先激活邀请码后再登录。",
  unbind_code: "解绑验证码有误或已过期，请核对邮件。",
  binding_required: "本机授权已失效，请重新绑定。",
  binding_limit: "该账号已绑定另一台电脑，请先解绑原电脑。",
  already_bound: "当前登录已绑定。",
  disconnected: "设备已断开，请重新连接。",
  not_found: "设备记录已更新，请刷新列表。",
};

let login: StoredLogin | undefined;
let cachedDevices: DesktopAccountDevice[] = [];
let bound = false;
let initialized = false;
let updateWarned = false;
let publishing = false;
let checking = false;
let lastPublishedAt: number | null = null;
let lastError = "";
let received: string[] = [];
let instance: string = randomUUID();

export function isDesktopAccountEnabled(): boolean {
  return (app.isPackaged && process.platform === "win32") || process.env.LMP_DEV_ACCOUNT === "1";
}

export function updateAudience(): string {
  return login
    ? createHash("sha256")
        .update("lmp-release:" + login.email.trim().toLowerCase())
        .digest("hex")
    : "";
}

const loginFile = () => path.join(app.getPath("userData"), "lmp-login.bin");
const proofsFile = () => path.join(app.getPath("userData"), "lmp-device-proofs.bin");
const daemonHome = () => resolvePaseoHome(process.env);
const accessFile = () => path.join(daemonHome(), "lmp-access.json");

function defaultDeviceLabel(): string {
  const raw = hostname().trim();
  return (raw || "我的电脑").slice(0, 40);
}

function readServerId(): string {
  try {
    return readFileSync(path.join(daemonHome(), "server-id"), "utf8").trim();
  } catch {
    return "";
  }
}

function formatError(
  status: number,
  data: { error?: string } | undefined,
  hasToken: boolean,
): string {
  if (data?.error && ERROR_MESSAGES[data.error]) {
    return ERROR_MESSAGES[data.error]!;
  }
  if (hasToken && status === 401) return "登录已失效，请重新登录。";
  if (status === 429) return "请求频繁，请稍后重试。";
  if (status === 0) return "无法连接账号服务，请检查网络后重试。";
  return "操作未完成，请稍后重试。";
}

function saveEncryptedJson(targetPath: string, value: unknown): void {
  try {
    const serialized = JSON.stringify(value);
    const payload = safeStorage.isEncryptionAvailable()
      ? safeStorage.encryptString(serialized)
      : Buffer.from(serialized, "utf8");
    writeFileSync(targetPath + ".tmp", payload);
    renameSync(targetPath + ".tmp", targetPath);
  } catch {
    // Ignore persistence failure on restricted environments.
  }
}

function readEncryptedJson<T>(targetPath: string): T | undefined {
  try {
    const raw = readFileSync(targetPath);
    const text = safeStorage.isEncryptionAvailable()
      ? safeStorage.decryptString(raw)
      : raw.toString("utf8");
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

function readSavedProof(uid: string): StoredProofEntry | undefined {
  const map = readEncryptedJson<Record<string, StoredProofEntry>>(proofsFile());
  const entry = map?.[uid];
  if (entry && typeof entry.id === "string" && typeof entry.proof === "string") {
    return entry;
  }
  return undefined;
}

function writeSavedProof(uid: string, entry: StoredProofEntry | null): void {
  const existing = readEncryptedJson<Record<string, StoredProofEntry>>(proofsFile()) ?? {};
  if (entry) {
    existing[uid] = entry;
  } else {
    delete existing[uid];
  }
  saveEncryptedJson(proofsFile(), existing);
}

function saveLogin(): void {
  if (!login) return;
  saveEncryptedJson(loginFile(), login);
}

function stopSharingGrants(): void {
  instance = randomUUID();
  received = [];
  lastPublishedAt = null;
  rmSync(accessFile(), { force: true });
}

export function getDesktopAccountState(): DesktopAccountState {
  return {
    enabled: isDesktopAccountEnabled(),
    signedIn: Boolean(login && login.expiresAt > Date.now()),
    email: login?.email ?? "",
    uid: login?.uid ?? "",
    bound,
    sharing: Boolean(login?.sharing && bound),
    deviceLabel: login?.deviceLabel || defaultDeviceLabel(),
    serverId: readServerId(),
    relayEndpoint: RELAY_ENDPOINT,
    devices: cachedDevices,
    lastPublishedAt,
    lastError,
  };
}

function broadcastState(): void {
  const snapshot = getDesktopAccountState();
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send("lmp:auth:changed", snapshot);
      win.webContents.send("lmp:email", snapshot.email);
    }
  }
}

function isTrustedRenderer(event: Electron.IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? "";
  if (url.startsWith("paseo://app/")) return true;
  if (!app.isPackaged && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) return true;
  return false;
}

function clearLogin(reason = ""): void {
  stopSharingGrants();
  login = undefined;
  bound = false;
  cachedDevices = [];
  lastError = reason;
  rmSync(loginFile(), { force: true });
  broadcastState();
}

function resolveApiMethod(
  route: string,
  body?: Record<string, unknown>,
): "DELETE" | "POST" | "GET" {
  if (route.startsWith("devices/")) return "DELETE";
  return body ? "POST" : "GET";
}

async function api<T = Record<string, unknown>>(
  route: string,
  body?: Record<string, unknown>,
): Promise<{ status: number; ok: boolean; data: T & { error?: string } }> {
  const current = login;
  const method = resolveApiMethod(route, body);
  try {
    const response = await net.fetch(API_BASE + route, {
      method,
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(12000),
      headers: {
        "Content-Type": "application/json",
        "X-Lmp-Version": app.getVersion(),
        "X-Lmp-Platform": process.arch === "arm64" ? "windows-arm64" : "windows",
        ...(current ? { Authorization: "Bearer " + current.token } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = (await response.json()) as T & { error?: string };
    if (response.status === 426 && !updateWarned) {
      updateWarned = true;
      void dialog.showMessageBox({
        message: "远程控制需要升级 LMP",
        detail: "请在设置中检查更新，安装新版后再连接。",
        buttons: ["知道了"],
      });
    }
    if (
      current &&
      current === login &&
      (response.status === 401 || (route === "logout" && response.ok))
    ) {
      clearLogin(response.status === 401 ? "登录已失效，请重新登录。" : "");
    }
    return { status: response.status, ok: response.ok, data };
  } catch {
    return { status: 0, ok: false, data: {} as T & { error?: string } };
  }
}

async function publish(): Promise<void> {
  const current = login;
  const generation = instance;
  if (!bound || !current?.sharing || publishing) return;
  publishing = true;
  try {
    const server = readServerId();
    if (!server) return;
    const { publicKeyB64: pub } = JSON.parse(
      readFileSync(path.join(daemonHome(), "daemon-keypair.json"), "utf8"),
    ) as { publicKeyB64: string };
    const started = Date.now();
    const result = await api<{ grants: Array<{ verifier: string; ttl: number }> }>(
      "control/publish",
      {
        instance: generation,
        label: current.deviceLabel || defaultDeviceLabel(),
        server,
        pub,
        received,
      },
    );
    if (!result.ok || current !== login || generation !== instance || !current.sharing) return;
    const grants = result.data.grants.map((g) => ({
      verifier: g.verifier,
      until: started + Math.min(g.ttl, 15000),
    }));
    writeFileSync(accessFile() + ".tmp", JSON.stringify(grants), { mode: 0o600 });
    renameSync(accessFile() + ".tmp", accessFile());
    received = grants.map((g) => g.verifier);
    const wasUnpublished = lastPublishedAt === null;
    lastPublishedAt = Date.now();
    if (wasUnpublished) broadcastState();
  } catch {
    /* Existing grants expire locally on transient outages. */
  } finally {
    publishing = false;
  }
}

async function refreshDevicesFromServer(): Promise<{ ok: boolean; error?: string }> {
  const current = login;
  if (!current) return { ok: false, error: "尚未登录。" };
  const res = await api<{ devices: DesktopAccountDevice[] }>("bindings");
  if (!res.ok || current !== login) {
    return { ok: false, error: formatError(res.status, res.data, true) };
  }
  cachedDevices = Array.isArray(res.data.devices) ? res.data.devices : [];
  bound = cachedDevices.some((device) => device.current && device.kind === "desktop");
  broadcastState();
  return { ok: true };
}

async function ensureDesktopBound(labelOverride?: string): Promise<{
  ok: boolean;
  bound: boolean;
  slotFull?: boolean;
  error?: string;
}> {
  const current = login;
  if (!current) return { ok: false, bound: false, error: "尚未登录。" };
  const label = (labelOverride?.trim() || current.deviceLabel || defaultDeviceLabel()).slice(0, 40);
  current.deviceLabel = label;

  const savedProof =
    current.bindingId && current.bindingProof
      ? { id: current.bindingId, proof: current.bindingProof }
      : readSavedProof(current.uid);

  if (savedProof) {
    const pulse = await api("bindings/pulse", {
      id: savedProof.id,
      proof: savedProof.proof,
      kind: "desktop",
    });
    if (pulse.ok && current === login) {
      current.bindingId = savedProof.id;
      current.bindingProof = savedProof.proof;
      bound = true;
      saveLogin();
      await refreshDevicesFromServer();
      return { ok: true, bound: true };
    }
    if (pulse.status === 409) {
      const reconnect = await api("bindings/connect", {
        id: savedProof.id,
        proof: savedProof.proof,
        kind: "desktop",
      });
      if (reconnect.ok && current === login) {
        current.bindingId = savedProof.id;
        current.bindingProof = savedProof.proof;
        bound = true;
        saveLogin();
        await refreshDevicesFromServer();
        return { ok: true, bound: true };
      }
    }
    if (pulse.status === 404) {
      writeSavedProof(current.uid, null);
      delete current.bindingId;
      delete current.bindingProof;
    }
  }

  const proof = randomBytes(32).toString("hex");
  const bindRes = await api<{ id: string }>("bindings/bind", {
    kind: "desktop",
    label,
    proof,
  });
  if (bindRes.ok && bindRes.data.id && current === login) {
    current.bindingId = bindRes.data.id;
    current.bindingProof = proof;
    writeSavedProof(current.uid, { id: bindRes.data.id, proof });
    bound = true;
    saveLogin();
    await refreshDevicesFromServer();
    return { ok: true, bound: true };
  }

  await refreshDevicesFromServer();
  if (bindRes.status === 409) {
    return {
      ok: true,
      bound: false,
      slotFull: true,
      error: formatError(bindRes.status, bindRes.data, true),
    };
  }
  return {
    ok: false,
    bound: false,
    error: formatError(bindRes.status, bindRes.data, true),
  };
}

async function syncDesktopSessionInBackground(): Promise<void> {
  const current = login;
  if (!current || checking) return;
  if (current.expiresAt <= Date.now()) {
    clearLogin("登录已过期，请重新登录。");
    return;
  }
  checking = true;
  try {
    if (current.bindingId && current.bindingProof) {
      const pulse = await api("bindings/pulse", {
        id: current.bindingId,
        proof: current.bindingProof,
        kind: "desktop",
      });
      if (current !== login) return;
      if (pulse.ok) {
        bound = true;
        await refreshDevicesFromServer();
        if (current.sharing) void publish();
        return;
      }
      if (pulse.status === 409) {
        await ensureDesktopBound();
        if (login?.sharing && bound) void publish();
        return;
      }
      if (pulse.status === 404) {
        writeSavedProof(current.uid, null);
        delete current.bindingId;
        delete current.bindingProof;
        bound = false;
        saveLogin();
        await refreshDevicesFromServer();
        return;
      }
      if (pulse.status === 0) return;
    } else {
      await refreshDevicesFromServer();
    }
  } finally {
    checking = false;
  }
}

async function handleVerifyAndBind(payload: {
  email: string;
  code: string;
  label?: string;
  enableSharing?: boolean;
}): Promise<{
  ok: boolean;
  bound?: boolean;
  slotFull?: boolean;
  error?: string;
  state: DesktopAccountState;
}> {
  const email = typeof payload?.email === "string" ? payload.email.trim().toLowerCase() : "";
  const code = typeof payload?.code === "string" ? payload.code.trim() : "";
  const label = (payload?.label?.trim() || defaultDeviceLabel()).slice(0, 40);
  const enableSharing = payload?.enableSharing !== false;

  const res = await api<{ token: string; expiresAt: number; user: { id: string } }>(
    "email/verify",
    { email, code, label },
  );
  if (!res.ok || !res.data.token || !res.data.user?.id || !(res.data.expiresAt > Date.now())) {
    return {
      ok: false,
      error: formatError(res.status, res.data, false),
      state: getDesktopAccountState(),
    };
  }

  login = {
    token: res.data.token,
    email,
    uid: res.data.user.id,
    expiresAt: res.data.expiresAt,
    sharing: enableSharing,
    deviceLabel: label,
  };
  lastError = "";
  saveLogin();

  const bindResult = await ensureDesktopBound(label);
  if (bindResult.bound && login?.sharing) {
    stopSharingGrants();
    await publish();
  }
  broadcastState();
  return {
    ok: bindResult.ok,
    bound: bindResult.bound,
    slotFull: bindResult.slotFull,
    error: bindResult.error,
    state: getDesktopAccountState(),
  };
}

async function handleSetSharing(
  enabled: boolean,
): Promise<{ ok: boolean; state: DesktopAccountState }> {
  const current = login;
  if (!current || !bound) {
    return { ok: false, state: getDesktopAccountState() };
  }
  current.sharing = Boolean(enabled);
  stopSharingGrants();
  saveLogin();
  if (current.sharing) {
    await publish();
  } else {
    await api("control/stop", {}).catch(() => undefined);
  }
  broadcastState();
  return { ok: true, state: getDesktopAccountState() };
}

async function performLogout(): Promise<void> {
  if (!login) return;
  const current = login;
  try {
    await api("control/stop", {});
    await api("logout", {});
  } catch {
    /* Local sign-out still works offline. */
  }
  if (login === current) clearLogin();
}

export function closeLoginWindow(): void {
  // Single-window login runs inside the main app window; no auxiliary window exists.
}

export function openLoginWindow(): void {
  const target = BrowserWindow.getAllWindows().find((win) => !win.isDestroyed());
  if (!target) return;
  if (target.isMinimized()) target.restore();
  target.show();
  target.focus();
  target.webContents.send("lmp:open-devices");
}

function loadStoredLogin(): void {
  const saved = readEncryptedJson<StoredLogin>(loginFile());
  if (!saved?.token || !saved.email || !(saved.expiresAt > Date.now())) {
    if (saved) rmSync(loginFile(), { force: true });
    login = undefined;
    bound = false;
    return;
  }
  login = {
    token: saved.token,
    email: saved.email,
    uid: saved.uid || "",
    expiresAt: saved.expiresAt,
    sharing: Boolean(saved.sharing),
    deviceLabel: saved.deviceLabel || defaultDeviceLabel(),
    bindingId: saved.bindingId,
    bindingProof: saved.bindingProof,
  };
  // Trust locally persisted binding until background sync proves otherwise so startup never blocks.
  bound = Boolean(login.bindingId && login.bindingProof);
}

function registerAccountIpcHandlers(): void {
  ipcMain.handle("lmp:auth:state", (event) => {
    if (!isTrustedRenderer(event)) throw Error("Untrusted renderer");
    return getDesktopAccountState();
  });

  ipcMain.handle("lmp:auth:send-code", async (event, email: string) => {
    if (!isTrustedRenderer(event)) throw Error("Untrusted renderer");
    const res = await api<{ retryAfter?: number }>("email/send", {
      email: typeof email === "string" ? email.trim() : "",
    });
    if (!res.ok) {
      return { ok: false, error: formatError(res.status, res.data, false) };
    }
    return { ok: true, retryAfter: res.data.retryAfter ?? 60 };
  });

  ipcMain.handle(
    "lmp:auth:verify-and-bind",
    async (
      event,
      payload: { email: string; code: string; label?: string; enableSharing?: boolean },
    ) => {
      if (!isTrustedRenderer(event)) throw Error("Untrusted renderer");
      return handleVerifyAndBind(payload);
    },
  );

  ipcMain.handle("lmp:auth:bind-current", async (event, label?: string) => {
    if (!isTrustedRenderer(event)) throw Error("Untrusted renderer");
    const res = await ensureDesktopBound(label);
    if (res.bound && login?.sharing) {
      await publish();
    }
    broadcastState();
    return { ...res, state: getDesktopAccountState() };
  });

  ipcMain.handle("lmp:auth:set-sharing", async (event, enabled: boolean) => {
    if (!isTrustedRenderer(event)) throw Error("Untrusted renderer");
    return handleSetSharing(enabled);
  });

  ipcMain.handle("lmp:auth:devices", async (event) => {
    if (!isTrustedRenderer(event)) throw Error("Untrusted renderer");
    if (login && !bound) {
      await syncDesktopSessionInBackground();
    }
    const res = await refreshDevicesFromServer();
    return { ...res, state: getDesktopAccountState() };
  });

  ipcMain.handle("lmp:auth:send-unbind", async (event, deviceId: string) => {
    if (!isTrustedRenderer(event)) throw Error("Untrusted renderer");
    if (!login) return { ok: false, error: "尚未登录。" };
    const res = await api("bindings/send-remove", { id: deviceId, email: login.email });
    if (!res.ok) {
      return { ok: false, error: formatError(res.status, res.data, true) };
    }
    return { ok: true };
  });

  ipcMain.handle("lmp:auth:confirm-unbind", async (event, deviceId: string, code: string) => {
    if (!isTrustedRenderer(event)) throw Error("Untrusted renderer");
    if (!login) return { ok: false, error: "尚未登录。", state: getDesktopAccountState() };
    const isSelf = login.bindingId === deviceId;
    const res = await api("bindings/remove", { id: deviceId, code: code.trim() });
    if (!res.ok) {
      return {
        ok: false,
        error: formatError(res.status, res.data, true),
        state: getDesktopAccountState(),
      };
    }
    if (isSelf) {
      writeSavedProof(login.uid, null);
      clearLogin();
      return { ok: true, state: getDesktopAccountState() };
    }
    await refreshDevicesFromServer();
    return { ok: true, state: getDesktopAccountState() };
  });

  ipcMain.handle("lmp:auth:logout", async (event) => {
    if (!isTrustedRenderer(event)) throw Error("Untrusted renderer");
    await performLogout();
    return { ok: true, state: getDesktopAccountState() };
  });

  // Legacy sidebar compatibility channel
  ipcMain.handle("lmp:sidebar", async (event, action: string) => {
    if (!isTrustedRenderer(event)) return "";
    if (action === "open") openLoginWindow();
    if (action === "logout") await performLogout();
    return login?.email || "";
  });
}

export async function initDesktopAccountService(): Promise<void> {
  if (initialized) return;
  initialized = true;
  registerAccountIpcHandlers();
  if (!isDesktopAccountEnabled()) return;

  loadStoredLogin();
  stopSharingGrants();

  setInterval(() => void publish(), 4000).unref();
  setInterval(() => void syncDesktopSessionInBackground(), 20000).unref();

  const resume = () => {
    void syncDesktopSessionInBackground();
    void publish();
  };
  powerMonitor.on("resume", resume);
  app.once("before-quit", () => {
    powerMonitor.off("resume", resume);
    stopSharingGrants();
  });

  if (login) {
    // Hydrate user uid if upgrading from an older lmp-login.bin without uid.
    void (async () => {
      if (login && !login.uid) {
        const me = await api<{ id?: string }>("me");
        if (me.ok && me.data.id && login) {
          login.uid = me.data.id;
          saveLogin();
        }
      }
      await syncDesktopSessionInBackground();
      if (login && !bound) {
        await ensureDesktopBound();
      }
      if (login?.sharing && bound) {
        await publish();
      }
      broadcastState();
    })();
  }
}

export async function requireLogin(): Promise<void> {
  await initDesktopAccountService();
}
