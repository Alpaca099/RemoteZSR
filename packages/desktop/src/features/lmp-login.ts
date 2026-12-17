import { createHash, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { renameSync } from "node:fs";
import { app, BrowserWindow, ipcMain, powerMonitor, safeStorage, net, dialog } from "electron";
import path from "node:path";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { pathToFileURL } from "node:url";

interface Login {
  token: string;
  email: string;
  expiresAt: number;
  sharing?: boolean;
}
let login: Login | undefined;
export function updateAudience(){
  return login ? createHash("sha256").update("lmp-release:"+login.email.trim().toLowerCase()).digest("hex") : "";
}
let updateWarned=false;
let account: BrowserWindow | undefined;
let ready: (() => void) | undefined;
let unlocked = false;
let checking = false;
const file = () => path.join(app.getPath("userData"), "lmp-login.bin");
const page = () => path.join(process.resourcesPath, "account-ui", "index.html");
const hidden = new Set<BrowserWindow>();
const home = () => process.env.PASEO_HOME || path.join(app.getPath("userData"), "lmp-daemon");
const accessFile = () => path.join(home(), "lmp-access.json");
let publishing = false;
let received: string[] = [];
let instance: string = randomUUID();
function stopSharing() {
  instance = randomUUID();
  received = [];
  rmSync(accessFile(), { force: true });
}
async function publish() {
  const current = login,
    generation = instance;
  if (!unlocked || !current?.sharing || publishing) return;
  publishing = true;
  try {
    const server = readFileSync(path.join(home(), "server-id"), "utf8").trim();
    const { publicKeyB64: pub } = JSON.parse(
      readFileSync(path.join(home(), "daemon-keypair.json"), "utf8"),
    );
    const started = Date.now();
    const result = await api("control/publish", {
      instance: generation,
      label: hostname(),
      server,
      pub,
      received,
    });
    if (!result.ok || current !== login || generation !== instance || !current.sharing) return;
    const grants = result.data.grants.map((g: { verifier: string; ttl: number }) => ({
      verifier: g.verifier,
      until: started + Math.min(g.ttl, 15000),
    }));
    writeFileSync(accessFile() + ".tmp", JSON.stringify(grants), { mode: 0o600 });
    renameSync(accessFile() + ".tmp", accessFile());
    received = grants.map((g: { verifier: string }) => g.verifier);
  } catch {
    /* Existing grants expire locally on a network outage. */
  } finally {
    publishing = false;
  }
}
function clearLogin() {
  stopSharing();
  login = undefined;
  rmSync(file(), { force: true });
  if (!unlocked) return;
  unlocked = false;
  for (const win of BrowserWindow.getAllWindows()) {
    if (win !== account && win.isVisible()) {
      hidden.add(win);
      win.hide();
    }
  }
  openLoginWindow();
  account?.webContents.send("lmp:reset");
}
function enter() {
  unlocked = true;
  account?.hide();
  if (ready) {
    ready();
    ready = undefined;
  } else {
    for (const win of hidden) {
      if (!win.isDestroyed()) {
        win.show();
        win.webContents.send("lmp:email", login?.email);
      }
    }
    hidden.clear();
    closeLoginWindow();
  }
}
export function closeLoginWindow() {
  if (unlocked && account && !account.isDestroyed()) account.destroy();
}
export function openLoginWindow() {
  if (account && !account.isDestroyed()) {
    if (account.isMinimized()) account.restore();
    account.show();
    account.focus();
    return;
  }
  const win = new BrowserWindow({
    width: 510,
    height: 750,
    minWidth: 370,
    minHeight: 500,
    title: "Let Me Play · 账号中心",
    backgroundColor: "#f3f6f3",
    webPreferences: {
      partition: "persist:lmp-account",
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, "../account-preload.js"),
    },
  });
  account = win;
  win.setMenu(null);
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.session.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  win.once("closed", () => {
    account = undefined;
    if (!unlocked) app.quit();
  });
  void win
    .loadFile(page())
    .catch(() => dialog.showErrorBox("LMP", "无法打开账号页面，请重新安装客户端。"));
}
async function api(route: string, body?: Record<string, unknown>) {
  const current = login;
  const method = body ? "POST" : "GET";
  const response = await net.fetch("https://api.letmeplay.cn:8446/v1/" + route, {
    method: route.startsWith("devices/") ? "DELETE" : method,
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
    signal: AbortSignal.timeout(12000),
    headers: {
      "Content-Type": "application/json",
      "X-Lmp-Version":app.getVersion(), "X-Lmp-Platform":"windows",
      ...(current ? { Authorization: "Bearer " + current.token } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if(response.status===426&&!updateWarned){
    updateWarned=true;
    void dialog.showMessageBox({message:"远程控制需要升级 LMP",detail:"请在设置中检查更新，安装新版后再连接。",buttons:["知道了"]});
  }
  if (
    current &&
    current === login &&
    (response.status === 401 || (route === "logout" && response.ok))
  )
    clearLogin();
  if (route === "email/verify" && response.ok) {
    if (!data.token || !data.expiresAt || typeof body?.email !== "string")
      throw Error("Invalid login");
    login = {
      token: data.token,
      expiresAt: data.expiresAt,
      email: body.email.trim().toLowerCase(),
    };
    delete data.token;
    try {
      writeFileSync(file(), safeStorage.encryptString(JSON.stringify(login)));
    } catch {
      dialog.showErrorBox("LMP", "当前电脑无法保存登录状态，下次启动需重新登录。");
    }
  }
  return { status: response.status, ok: response.ok, data };
}
async function logout() {
  if (!login) return;
  const current = login;
  try {
    await api("logout", {});
  } catch {
    /* Local sign-out still works offline. */
  }
  if (login === current) clearLogin();
}
export async function requireLogin() {
  try {
    login = JSON.parse(safeStorage.decryptString(readFileSync(file()))) as Login;
    if (!login?.token || !login.email || !(login.expiresAt > Date.now())) clearLogin();
  } catch {
    login = undefined;
  }
  stopSharing();
  setInterval(() => void publish(), 4000).unref();
  const resume = () => void publish();
  powerMonitor.on("resume", resume);
  app.once("before-quit", () => {
    powerMonitor.off("resume", resume);
    stopSharing();
  });
  ipcMain.handle("lmp:account", async (event, route: string, body?: Record<string, unknown>) => {
    if (
      event.sender !== account?.webContents ||
      event.senderFrame?.url !== pathToFileURL(page()).href
    )
      throw Error("Invalid account window");
    return accountAction(route, body);
  });
  ipcMain.handle("lmp:sidebar", async (event, action: string) => {
    if (!event.senderFrame?.url.startsWith("paseo://app/") || !unlocked) return "";
    if (action === "open") openLoginWindow();
    if (action === "logout") {
      const answer = await dialog.showMessageBox({
        message: "退出当前 LMP 账号？",
        buttons: ["退出登录", "取消"],
        cancelId: 1,
        defaultId: 1,
      });
      if (answer.response === 0) await logout();
    }
    return login?.email || "";
  });
  if (login) {
    try {
      const res = await api("me");
      if (res.ok && res.data.id) unlocked = await desktopBound();
    } catch {
      /* Show retry on the sign-in screen. */
    }
  }
  if (!unlocked) {
    await new Promise<void>((resolve) => {
      ready = resolve;
      openLoginWindow();
    });
  }
  setInterval(async () => {
    if (!unlocked || checking || !login) return;
    if (login.expiresAt <= Date.now()) {
      clearLogin();
      return;
    }
    checking = true;
    try {
      if (!(await desktopBound())) clearLogin();
    } catch {
      /* Retry on next tick. */
    } finally {
      checking = false;
    }
  }, 15000).unref();
}

async function accountAction(route: string, body?: Record<string, unknown>) {
  if (route === "sharing") return setSharing(body);
  return loginAction(route, body);
}
async function setSharing(body?: Record<string, unknown>) {
  if (!login || !unlocked) return false;
  if (typeof body?.enabled === "boolean") {
    const current = login;
    if (body.enabled) {
      const answer = await dialog.showMessageBox({
        message: "允许同一邮箱登录的手机远程操作这台电脑？",
        detail: "登录 " + current.email + " 的手机可访问工作区、文件和终端。可在账号中心随时关闭。",
        buttons: ["取消", "允许"],
        defaultId: 0,
        cancelId: 0,
      });
      if (answer.response !== 1 || current !== login) return false;
    }
    current.sharing = body.enabled;
    stopSharing();
    writeFileSync(file(), safeStorage.encryptString(JSON.stringify(current)));
    if (current.sharing) await publish();
    else await api("control/stop", {}).catch(() => undefined);
  }
  return !!login?.sharing;
}
async function desktopBound() {
  const current = login;
  if (!current) return false;
  const r = await api("bindings");
  if (!r.ok && r.status !== 401) throw Error("Binding check failed");
  return current === login && r.ok && r.data.devices.some(
    (device: {current: boolean; kind: string}) => device.current && device.kind === "desktop"
  );
}
async function loginAction(route: string, body?: Record<string, unknown>) {
  if (route === "state") return { email: login?.email, locked: !unlocked };
  if (route === "resume" && login && !unlocked) {
    try {
      const r = await api("me");
      if (!r.ok || !(await desktopBound())) return false;
      enter();
      return true;
    } catch {
      return false;
    }
  }
  if (route === "forget") {
    await logout();
    return true;
  }
  if (route === "logout") {
    await logout();
    return { ok: true, status: 200, data: {} };
  }
  if (
    !/^(me|devices|devices\/[a-f0-9-]{36}|bindings|bindings\/(bind|pulse|connect|disconnect|send-remove|remove|rename)|email\/(send|verify))$/.test(
      route,
    )
  )
    throw Error("Invalid operation");
  if (route.startsWith("email/") && unlocked) throw Error("Already signed in");
  try {
    if (route==="bindings/send-remove") body={...body,email:login?.email};
    if (["bindings/bind","bindings/connect","bindings/pulse"].includes(route))
      body = { ...body, kind: "desktop" };
    const result = await api(route, body);
    if (result.ok && unlocked && ["bindings/remove","bindings/disconnect"].includes(route)
        && !(await desktopBound())) clearLogin();
    if (route.startsWith("devices/") && result.ok && login) await api("me");
    return result;
  } catch {
    return { ok: false, status: 0, data: {} };
  }
}
