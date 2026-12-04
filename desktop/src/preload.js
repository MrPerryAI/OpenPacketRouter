const {contextBridge, ipcRenderer} = require("electron");

contextBridge.exposeInMainWorld("oprDesktop", {
  isDesktop: true,
  // One-file projects: Studio's Save project / Open project buttons call these; the File menu asks Studio to call them.
  openProject: () => ipcRenderer.invoke("project:open"),
  saveProject: contents => ipcRenderer.invoke("project:save", contents),
  documentState: state => ipcRenderer.send("project:document", state),
  ready: () => ipcRenderer.send("project:ready"),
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
