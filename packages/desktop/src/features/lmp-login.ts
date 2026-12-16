import { app, BrowserWindow, ipcMain, safeStorage, net, dialog } from "electron";
import path from "node:path";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { pathToFileURL } from "node:url";

type Login = { token: string; email: string; expiresAt: number };
let login: Login | undefined;
let account: BrowserWindow | undefined;
let ready: (() => void) | undefined;
let unlocked = false;
let checking = false;
const file = () => path.join(app.getPath("userData"), "lmp-login.bin");
const page = () => path.join(process.resourcesPath, "account-ui", "index.html");
const hidden = new Set<BrowserWindow>();
function clearLogin() {
  login = undefined;
  rmSync(file(), {force:true});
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
    width: 510, height: 750, minWidth: 370, minHeight: 500,
    title: "Let Me Play · 账号中心", backgroundColor:"#f3f6f3",
    webPreferences: { partition:"persist:lmp-account", sandbox:true, contextIsolation:true,
      nodeIntegration:false, preload:path.join(__dirname,"../account-preload.js") },
  });
  account = win;
  win.setMenu(null);
  win.webContents.setWindowOpenHandler(()=>({action:"deny"}));
  win.webContents.on("will-navigate", e=>e.preventDefault());
  win.webContents.session.setPermissionRequestHandler((_w,_p,cb)=>cb(false));
  win.once("closed",()=>{
    account = undefined;
    if (!unlocked) app.quit();
  });
  void win.loadFile(page()).catch(()=>dialog.showErrorBox("LMP","无法打开账号页面，请重新安装客户端。"));
}
async function api(route:string, body?: Record<string,unknown>) {
  const current = login;
  const response = await net.fetch("https://api.letmeplay.cn:8446/v1/"+route,{
    method: route.startsWith("devices/") ? "DELETE" : body ? "POST" : "GET",
    redirect:"error",credentials:"omit",cache:"no-store",signal:AbortSignal.timeout(12000),
    headers:{"Content-Type":"application/json",...(current?{Authorization:"Bearer "+current.token}:{})},
    ...(body?{body:JSON.stringify(body)}:{}),
  });
  const data = await response.json();
  if (current && current===login && (response.status===401 || (route==="logout" && response.ok))) clearLogin();
  if (route==="email/verify" && response.ok) {
    if (!data.token || !data.expiresAt || typeof body?.email!=="string") throw Error("Invalid login");
    login={token:data.token,expiresAt:data.expiresAt,email:body.email.trim().toLowerCase()};
    delete data.token;
    try {
      writeFileSync(file(),safeStorage.encryptString(JSON.stringify(login)));
    } catch {
      dialog.showErrorBox("LMP","当前电脑无法保存登录状态，下次启动需重新登录。");
    }
    enter();
  }
  return {status:response.status,ok:response.ok,data};
}
async function logout() {
  if (!login) return;
  const current=login;
  try {await api("logout",{});} catch { /* Local sign-out still works offline. */ }
  if (login===current) clearLogin();
}
export async function requireLogin() {
  try {
    login=JSON.parse(safeStorage.decryptString(readFileSync(file()))) as Login;
    if (!login?.token || !login.email || !(login.expiresAt>Date.now())) clearLogin();
  } catch { login=undefined; }
  ipcMain.handle("lmp:account",async(event,route:string,body?:Record<string,unknown>)=>{
    if (event.sender!==account?.webContents || event.senderFrame?.url!==pathToFileURL(page()).href)
      throw Error("Invalid account window");
    if(route==="state") return {email:login?.email,locked:!unlocked};
    if(route==="resume" && login && !unlocked) {
      try {const r=await api("me");if(r.ok && r.data.id) enter();return r.ok;} catch {return false;}
    }
    if(route==="forget"){await logout();return true;}
    if(route==="logout") {
      await logout();
      return {ok:true,status:200,data:{}};
    }
    if(!/^(me|devices|devices\/[a-f0-9-]{36}|bindings|bindings\/(bind|pulse|connect|disconnect|remove|rename)|email\/(send|verify))$/.test(route))
      throw Error("Invalid operation");
    if (route.startsWith("email/") && unlocked) throw Error("Already signed in");
    try {
      const result=await api(route,body);
      if (route.startsWith("devices/") && result.ok && login) await api("me");
      return result;
    } catch {return {ok:false,status:0,data:{}};}
  });
  ipcMain.handle("lmp:sidebar",async(event,action:string)=>{
    if (!event.senderFrame?.url.startsWith("paseo://app/") || !unlocked) return "";
    if(action==="open") openLoginWindow();
    if(action==="logout"){
      const answer=await dialog.showMessageBox({message:"退出当前 LMP 账号？",buttons:["退出登录","取消"],cancelId:1,defaultId:1});
      if(answer.response===0) await logout();
    }
    return login?.email || "";
  });
  if(login) {
    try {
      const res=await api("me");
      if(res.ok && res.data.id) unlocked=true;
    } catch { /* Show retry on the sign-in screen. */ }
  }
  if(!unlocked) {
    await new Promise<void>(resolve=>{ready=resolve;openLoginWindow();});
  }
  setInterval(async()=>{
    if (!unlocked || checking || !login) return;
    if(login.expiresAt<=Date.now()){clearLogin();return;}
    checking=true;
    try {await api("me");} catch { /* Retry on next tick. */ } finally {checking=false;}
  },60000).unref();
}

