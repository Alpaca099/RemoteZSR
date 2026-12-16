import { dialog, app, Menu, BrowserWindow, ipcMain, net } from "electron";
import { openLoginWindow } from "./lmp-login.js";
import { getActivePaseoBrowserWebContentsForHostWindow } from "./browser-webviews/index.js";

const accountUrl = "https://api.letmeplay.cn:8446/account";
let accountWindow: BrowserWindow | undefined;
let checkingAccount = false;

async function checkAccountService(): Promise<void> {
  if (checkingAccount) return;
  checkingAccount = true;
  let online = false;
  try {
    const response = await net.fetch(new URL("/accounts/health", accountUrl).href, {
      signal: AbortSignal.timeout(8000),
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
    });
    online = response.ok && (await response.json()).status === "ok";
  } catch {
    online = false;
  } finally {
    checkingAccount = false;
  }
  const result = await dialog.showMessageBox({
    type: online ? "info" : "warning",
    title: "Let Me Play · 连接检查",
    message: online ? "账号服务连接正常" : "暂时无法连接账号服务",
    detail: online
      ? "打开账号中心即可使用邮箱登录、绑定设备或查看登录记录。设备列表中的在线状态表示账号页最近有活动。"
      : "请检查网络连接，稍后重新检测。",
    buttons: [online ? "打开账号中心" : "重新检测", "关闭"],
    cancelId: 1,
  });
  if (result.response === 0) {
    if (online) openAccountCenter();
    else void checkAccountService();
  }
}

function openAccountCenter(): void {
  if (app.isPackaged && process.platform === "win32") return openLoginWindow();
  if (accountWindow && !accountWindow.isDestroyed()) {
    if (accountWindow.isMinimized()) accountWindow.restore();
    accountWindow.show();
    accountWindow.focus();
    return;
  }
  const win = new BrowserWindow({
    width: 540,
    height: 800,
    minWidth: 360,
    minHeight: 480,
    title: "Let Me Play · 邮箱登录与设备管理",
    backgroundColor: "#f3f6f3",
    webPreferences: {
      partition: "persist:lmp-account",
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
    },
  });
  accountWindow = win;
  win.setMenu(null);
  win.once("closed", () => {
    if (accountWindow === win) accountWindow = undefined;
  });
  win.on("page-title-updated", (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  );
  win.webContents.on("will-navigate", (event, url) => {
    if (url !== accountUrl) event.preventDefault();
  });
  win.webContents.on("will-redirect", (event) => event.preventDefault());
  void win.loadURL(accountUrl).catch(() => {
    if (win.isDestroyed()) return;
    win.close();
    dialog.showErrorBox("Let Me Play · 账号中心", "暂时无法打开账号中心，请检查网络连接后重试。");
  });
}

interface ShowContextMenuInput {
  kind?: "terminal";
  hasSelection?: boolean;
}

interface ApplicationMenuOptions {
  onNewWindow: () => void;
}

function withBrowserWindow(
  callback: (win: BrowserWindow) => void,
): (_item: Electron.MenuItem, baseWin: Electron.BaseWindow | undefined) => void {
  return (_item, baseWin) => {
    const win = baseWin instanceof BrowserWindow ? baseWin : BrowserWindow.getFocusedWindow();
    if (win) callback(win);
  };
}

interface ReloadableWebContents {
  isLoadingMainFrame(): boolean;
  stop(): void;
  reload(): void;
  reloadIgnoringCache(): void;
}

interface ReloadableWindow {
  webContents: ReloadableWebContents & { id: number };
}

interface ReloadActiveBrowserOrWindowInput {
  win: ReloadableWindow;
  getActiveBrowserContentsForHostWindow: (
    hostWebContentsId: number,
  ) => ReloadableWebContents | null;
  ignoreCache?: boolean;
}

export function reloadActiveBrowserOrWindow({
  win,
  getActiveBrowserContentsForHostWindow,
  ignoreCache = false,
}: ReloadActiveBrowserOrWindowInput): void {
  const browserContents = getActiveBrowserContentsForHostWindow(win.webContents.id);
  if (browserContents) {
    if (ignoreCache) {
      browserContents.reloadIgnoringCache();
      return;
    }
    if (browserContents.isLoadingMainFrame()) {
      browserContents.stop();
      return;
    }
    browserContents.reload();
    return;
  }

  if (ignoreCache) {
    win.webContents.reloadIgnoringCache();
    return;
  }
  win.webContents.reload();
}

function buildApplicationMenuTemplate(
  options: ApplicationMenuOptions,
  capturing: boolean,
): Electron.MenuItemConstructorOptions[] {
  const isMac = process.platform === "darwin";
  const zoomEnabled = !capturing;

  return [
    ...(!isMac
      ? [
          {
            label: "LMP 账号",
            submenu: [
              {
                label: "邮箱登录与设备管理",
                accelerator: "Ctrl+Alt+L",
                click: openAccountCenter,
              },
              {
                label: "检查账号服务连接",
                click: () => void checkAccountService(),
              },
            ],
          },
        ]
      : []),
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" as const },
              { type: "separator" as const },
              { role: "services" as const },
              { type: "separator" as const },
              { role: "hide" as const },
              { role: "hideOthers" as const },
              { role: "unhide" as const },
              { type: "separator" as const },
              { role: "quit" as const },
            ],
          },
        ]
      : []),
    {
      label: "文件",
      submenu: [
        {
          label: "新建窗口",
          accelerator: "CmdOrCtrl+Shift+N",
          click: () => {
            options.onNewWindow();
          },
        },
      ],
    },
    {
      label: "编辑",
      submenu: [
        { label: "撤销", role: "undo" },
        { label: "重做", role: "redo" },
        { type: "separator" },
        { label: "剪切", role: "cut" },
        { label: "复制", role: "copy" },
        { label: "粘贴", role: "paste" },
        { label: "全选", role: "selectAll" },
      ],
    },
    {
      label: "视图",
      submenu: [
        {
          label: "放大",
          accelerator: "CmdOrCtrl+=",
          enabled: zoomEnabled,
          click: withBrowserWindow((win) => {
            win.webContents.setZoomLevel(win.webContents.getZoomLevel() + 0.5);
          }),
        },
        {
          label: "缩小",
          accelerator: "CmdOrCtrl+-",
          enabled: zoomEnabled,
          click: withBrowserWindow((win) => {
            win.webContents.setZoomLevel(win.webContents.getZoomLevel() - 0.5);
          }),
        },
        {
          label: "实际大小",
          accelerator: "CmdOrCtrl+0",
          enabled: zoomEnabled,
          click: withBrowserWindow((win) => {
            win.webContents.setZoomLevel(0);
          }),
        },
        { type: "separator" },
        {
          label: "重新加载",
          accelerator: "CmdOrCtrl+R",
          click: withBrowserWindow((win) => {
            reloadActiveBrowserOrWindow({
              win,
              getActiveBrowserContentsForHostWindow: getActivePaseoBrowserWebContentsForHostWindow,
            });
          }),
        },
        {
          label: "强制重新加载",
          accelerator: "CmdOrCtrl+Shift+R",
          click: withBrowserWindow((win) => {
            reloadActiveBrowserOrWindow({
              win,
              getActiveBrowserContentsForHostWindow: getActivePaseoBrowserWebContentsForHostWindow,
              ignoreCache: true,
            });
          }),
        },
        { label: "开发者工具", role: "toggleDevTools" },
        { type: "separator" },
        { label: "切换全屏", role: "togglefullscreen" },
      ],
    },
    {
      label: "窗口",
      submenu: [
        { label: "最小化", role: "minimize" },
        { label: "缩放窗口", role: "zoom" },
        ...(isMac
          ? [{ type: "separator" as const }, { role: "front" as const }]
          : [{ label: "关闭窗口", role: "close" as const }]),
      ],
    },
  ];
}

let applicationMenuOptions: ApplicationMenuOptions | null = null;
let capturingShortcut = false;

function rebuildApplicationMenu(): void {
  if (!applicationMenuOptions) return;
  const menu = Menu.buildFromTemplate(
    buildApplicationMenuTemplate(applicationMenuOptions, capturingShortcut),
  );
  Menu.setApplicationMenu(menu);
}

export function setupApplicationMenu(options: ApplicationMenuOptions): void {
  applicationMenuOptions = options;
  rebuildApplicationMenu();

  ipcMain.handle("paseo:menu:showContextMenu", (event, input?: ShowContextMenuInput) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) {
      return;
    }

    if (input?.kind !== "terminal") {
      return;
    }

    const contextMenu = Menu.buildFromTemplate([
      {
        label: "复制",
        role: "copy",
        enabled: input.hasSelection === true,
      },
      {
        label: "粘贴",
        role: "paste",
      },
      {
        type: "separator",
      },
      {
        label: "全选",
        role: "selectAll",
      },
    ]);

    contextMenu.popup({ window: win });
  });

  // Disable the zoom accelerators while capturing a shortcut so combos like
  // Cmd+- / Cmd+= reach the renderer instead of zooming the window.
  ipcMain.handle("paseo:menu:set-capturing-shortcut", (_event, capturing?: boolean) => {
    capturingShortcut = capturing === true;
    rebuildApplicationMenu();
  });

  // If the renderer reloads mid-capture (e.g. Cmd+R) the renderer-side effect
  // never gets to send `false`, so reset the flag from the main process when a
  // main window finishes loading. Workspace browser webviews are not
  // BrowserWindows, so they don't trigger this.
  app.on("browser-window-created", (_event, win) => {
    win.webContents.on("did-finish-load", () => {
      if (!capturingShortcut) return;
      capturingShortcut = false;
      rebuildApplicationMenu();
    });
  });
}
