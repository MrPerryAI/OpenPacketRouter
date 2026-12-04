const {contextBridge, ipcRenderer} = require("electron");

contextBridge.exposeInMainWorld("oprDesktop", {
  isDesktop: true,
  project: {
    open: () => ipcRenderer.invoke("project:open"),
    save: (mode = "save") => ipcRenderer.invoke("project:save", mode),
    confirmReplace: () => ipcRenderer.invoke("project:confirm-replace"),
    ready: () => ipcRenderer.send("project:ready"),
    changed: (revision, type) => ipcRenderer.send("project:changed", revision, type),
  },
  onMenu(callback) {
    const listener = async (_event, id, action, data) => {
      try { ipcRenderer.send("project:reply", id, await callback(action, data)); }
      catch { ipcRenderer.send("project:reply", id, null); }
    };
    ipcRenderer.on("project:menu", listener);
    return () => ipcRenderer.removeListener("project:menu", listener);
  },
  terminal: {
    devices: () => ipcRenderer.invoke("terminal:devices"),
    connect: device => ipcRenderer.invoke("terminal:connect", device),
    input: line => ipcRenderer.invoke("terminal:input", line),
  },
});
