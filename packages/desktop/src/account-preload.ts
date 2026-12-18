import { contextBridge, ipcRenderer } from "electron";
contextBridge.exposeInMainWorld("lmpAccount", {
  call: (route: string, body?: unknown) => ipcRenderer.invoke("lmp:account", route, body),
  onReset: (fn: () => void) => ipcRenderer.on("lmp:reset", () => fn()),
});
