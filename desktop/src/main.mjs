import {app, BrowserWindow, dialog, ipcMain, Menu, protocol, screen, session, shell} from "electron";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {fileArgument, recentFiles, saveName, specFormat, windowOptions} from "./paths.mjs";
import {installProtocol} from "./protocol.mjs";
import {checkProject, MAX_FILE, readProject, writeProject} from "./project-files.mjs";
import {projectTerminal} from "./terminal.mjs";

protocol.registerSchemesAsPrivileged([{scheme: "app", privileges: {standard: true, secure: true, supportFetchAPI: true, corsEnabled: true}}]);
const here = path.dirname(fileURLToPath(import.meta.url));
const data = path.join(here, "../app-dist");
const docs = app.isPackaged ? path.join(process.resourcesPath, "docs") : path.join(data, "docs");
const studioURL = "app://studio/";
const terminalURL = "app://terminal/";
const mac = process.platform === "darwin";
const dev = !app.isPackaged && process.argv.includes("--opr-dev");
const testMode = process.env.OPR_TEST === "1";
const filters = [{name: "OpenPacketRouter spec", extensions: ["json", "yaml", "yml"]}];
const {repository} = JSON.parse(fs.readFileSync(path.join(data, "metadata.json"), "utf8"));
const settingsFile = () => path.join(app.getPath("userData"), "desktop.json");

let studio, terminalWindow, terminal, settings = {}, initialized = false, quitting = false, allowClose = false;
let revision = 0, dirty = false, currentFile = null, ready = false;
let queued = Promise.resolve(), serial = 0;
const requests = new Map();
const pendingFiles = [];
let pendingMenu = null;

function report(error) {
  const message = String(error?.message || error).slice(0, 4000);
  if (studio && !studio.isDestroyed()) {
    void dialog.showMessageBox(studio, {type: "error", title: "OpenPacketRouter", message});
  } else console.error(message);
}

function enqueue(task) {
  const operation = queued.then(task);
  queued = operation.catch(report);
  return operation;
}
function run(task) { void enqueue(task).catch(() => {}); }

function persist() {
  const file = settingsFile();
  try {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file + ".tmp", JSON.stringify(settings), {mode: 0o600});
    fs.renameSync(file + ".tmp", file);
  } catch (error) { console.error("Could not save desktop settings:", error.message); }
}

function setTitle() {
  if (!studio || studio.isDestroyed()) return;
  const name = currentFile ? path.basename(currentFile) : "Untitled";
  studio.setTitle(`${dirty ? "* " : ""}${name} — OpenPacketRouter`);
  if (mac) {
    studio.setDocumentEdited(dirty);
    studio.setRepresentedFilename(currentFile || "");
  }
}

function remember(file) {
  settings.recent = recentFiles(settings.recent, file);
  persist();
  installMenu();
}

function openExternal(address) {
  let url;
  try { url = new URL(address); } catch { return; }
  if (!["https:", "http:"].includes(url.protocol)) return;
  if (testMode) (globalThis.oprTestExternal ??= []).push(url.href);
  else void shell.openExternal(url.href).catch(report);
}

function createWindow(options, preload = false) {
  const win = new BrowserWindow({
    ...options,
    webPreferences: {
      ...(preload ? {preload: path.join(here, "preload.js")} : {}),
      contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, devTools: dev,
    },
  });
  const contents = win.webContents;
  contents.on("will-frame-navigate", event => {
    event.preventDefault();
    if (event.isMainFrame) openExternal(event.url);
  });
  contents.on("will-redirect", event => event.preventDefault());
  contents.on("will-attach-webview", event => event.preventDefault());
  contents.setWindowOpenHandler(({url}) => {
    openExternal(url);
    return {action: "deny"};
  });
  return win;
}

function trusted(event, win, origin) {
  const frame = event.senderFrame;
  return win && !win.isDestroyed() && event.sender === win.webContents &&
    frame && frame === event.sender.mainFrame && frame.url.split(/[?#]/, 1)[0] === origin;
}

function askStudio(action, value) {
  if (!ready || !studio || studio.isDestroyed()) return Promise.resolve(null);
  const id = ++serial;
  return new Promise(resolve => {
    const timer = setTimeout(() => { requests.delete(id); resolve(null); }, 10000);
    requests.set(id, reply => { clearTimeout(timer); requests.delete(id); resolve(reply); });
    studio.webContents.send("project:menu", id, action, value);
  });
}

async function snapshot() {
  const result = await askStudio("snapshot");
  if (!result || !Number.isSafeInteger(result.revision) || typeof result.json !== "string" ||
      typeof result.actions !== "string" || Buffer.byteLength(result.json) > MAX_FILE ||
      Buffer.byteLength(result.actions) > MAX_FILE) throw new Error("Studio could not supply a project snapshot.");
  const spec = JSON.parse(result.json), actions = JSON.parse(result.actions);
  checkProject(spec, actions);
  return {spec, actions, revision: result.revision};
}

async function save(mode = "save") {
  if (!ready) return false;
  let file = mode === "save" ? currentFile : null;
  if (!file) {
    const format = mode === "yaml" ? "yaml" : "json";
    const {spec} = await snapshot();
    const base = String(spec.name || "network").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "network";
    const suggested = mode === "as" && currentFile ? currentFile : `${base}.spec.${format}`;
    const choice = testMode && process.env.OPR_TEST_DIALOG_FILE ? process.env.OPR_TEST_DIALOG_FILE :
      (await dialog.showSaveDialog(studio, {
        title: "Save Project", defaultPath: suggested,
        filters: format === "yaml" ? [{name: "YAML spec", extensions: ["yaml", "yml"]}] : filters,
      })).filePath;
    if (!choice) return false;
    file = saveName(choice, format);
  }
  const project = await snapshot();
  writeProject(file, project);
  currentFile = file;
  dirty = project.revision !== revision;
  setTitle();
  remember(file);
  return !dirty;
}

async function confirmReplace() {
  if (!dirty) return true;
  const {response} = await dialog.showMessageBox(studio, {
    type: "warning", message: "Save changes to this project?",
    detail: "Changes since the last save will be lost if you discard them.",
    buttons: ["Save", "Discard", "Cancel"], defaultId: 0, cancelId: 2, noLink: true,
  });
  return response === 1 || (response === 0 && await save());
}

async function open(file) {
  if (!ready) return;
  if (!file) {
    const result = testMode && process.env.OPR_TEST_DIALOG_FILE ? [process.env.OPR_TEST_DIALOG_FILE] :
      (await dialog.showOpenDialog(studio, {title: "Open Project", properties: ["openFile"], filters})).filePaths;
    [file] = result;
  }
  if (!file || !await confirmReplace()) return;
  const project = readProject(file);
  const opened = await askStudio("load", {...project, name: path.basename(file)});
  if (opened === true) {
    currentFile = file;
    setTitle();
    remember(file);
  } else throw new Error("Studio could not open this project.");
}

function flushFiles() {
  for (const file of pendingFiles.splice(0)) run(() => open(file));
}

function registerIPC() {
  const fromStudio = (name, callback) => {
    ipcMain.handle(name, (event, ...args) => {
      if (!trusted(event, studio, studioURL)) throw new Error("Invalid project sender.");
      return callback(...args);
    });
  };
  fromStudio("project:open", (...args) => {
    if (args.length) throw new Error("Invalid open request.");
    return enqueue(() => open());
  });
  fromStudio("project:save", (...args) => {
    if (args.length !== 1 || !["save", "as", "yaml"].includes(args[0])) throw new Error("Invalid save mode.");
    return enqueue(() => save(args[0]));
  });
  fromStudio("project:confirm-replace", (...args) => {
    if (args.length) throw new Error("Invalid replacement request.");
    return enqueue(confirmReplace);
  });

  ipcMain.on("project:ready", (event, ...args) => {
    if (!trusted(event, studio, studioURL) || args.length || ready) return;
    ready = true;
    flushFiles();
    if (pendingMenu) {
      run(pendingMenu);
      pendingMenu = null;
    }
  });
  ipcMain.on("project:changed", (event, ...args) => {
    const [next, type] = args;
    if (!trusted(event, studio, studioURL) || args.length !== 2 || !Number.isSafeInteger(next) || next <= revision ||
        !["loaded", "file", "recovered", "edited"].includes(type)) return;
    revision = next;
    if (type === "loaded" || type === "recovered") currentFile = null;
    dirty = type === "edited" || type === "recovered";
    setTitle();
  });
  ipcMain.on("project:reply", (event, ...args) => {
    const [id, value] = args;
    if (!trusted(event, studio, studioURL) || args.length !== 2 || !Number.isSafeInteger(id)) return;
    requests.get(id)?.(value);
  });

  function fromTerminal(name, count, callback) {
    ipcMain.handle(name, (event, ...args) => {
      if (!trusted(event, terminalWindow, terminalURL) || args.length !== count || !terminal) throw new Error("Invalid terminal request.");
      return callback(...args);
    });
  }
  fromTerminal("terminal:devices", 0, () => terminal.devices);
  fromTerminal("terminal:connect", 1, device => terminal.connect(device));
  fromTerminal("terminal:input", 1, line => terminal.input(line));
}

async function showTerminal() {
  if (terminalWindow) { terminalWindow.focus(); return; }
  const {spec} = await snapshot();
  terminal = projectTerminal(spec);
  const win = terminalWindow = createWindow({width: 820, height: 560, title: "OpenPacketRouter Terminal"}, true);
  win.on("closed", () => {
    terminal.close();
    terminal = null;
    terminalWindow = null;
  });
  await win.loadURL(terminalURL);
}

function showGuide(name, title) {
  const win = createWindow({width: 920, height: 740, title});
  void win.loadURL(`app://docs/?guide=${name}`).catch(report);
}

function projectMenu(action) {
  if (!studio) createStudio();
  if (ready) run(action);
  else pendingMenu = action;
}

function installMenu() {
  const items = [
    ...(mac ? [{role: "appMenu"}] : []),
    {label: "File", submenu: [
      {label: "New", id: "new", accelerator: "CmdOrCtrl+N", click: () => projectMenu(async () => { if (await confirmReplace()) await askStudio("new"); })},
      {label: "Open…", id: "open", accelerator: "CmdOrCtrl+O", click: () => projectMenu(() => open())},
      {label: "Open Recent", submenu: [
        ...recentFiles(settings.recent).map(file => ({label: file, click: () => projectMenu(() => open(file))})),
        {type: "separator"},
        {label: "Clear", enabled: !!settings.recent?.length, click: () => { settings.recent = []; persist(); installMenu(); }},
      ]},
      {type: "separator"},
      {label: "Save", id: "save", accelerator: "CmdOrCtrl+S", click: () => run(() => save())},
      {label: "Save As…", id: "save-as", accelerator: "CmdOrCtrl+Shift+S", click: () => run(() => save("as"))},
      {type: "separator"},
      mac ? {role: "close"} : {label: process.platform === "win32" ? "Exit" : "Quit", role: "quit"},
    ]},
    {role: "editMenu"},
    {label: "View", submenu: [
      {label: "Terminal", id: "terminal", click: () => run(showTerminal)},
      {type: "separator"},
      {role: "resetZoom"}, {role: "zoomIn"}, {role: "zoomOut"}, {role: "togglefullscreen"},
      ...(dev ? [{type: "separator"}, {label: "Reload", accelerator: "CmdOrCtrl+R", click: () => run(async () => {
        if (studio && await confirmReplace()) {
          if (currentFile) pendingFiles.push(currentFile);
          studio.reload();
        }
      })}, {role: "toggleDevTools"}] : []),
    ]},
    {role: "windowMenu"},
    {role: "help", submenu: [
      {label: "Studio guide", click: () => showGuide("studio-guide", "Studio guide")},
      {label: "CLI reference", click: () => showGuide("cli-reference", "CLI reference")},
      {label: "Documentation folder", click: () => void shell.openPath(docs).then(error => { if (error) report(error); }).catch(report)},
      {label: "Project repository", click: () => openExternal(repository)},
      {type: "separator"},
      mac ? {role: "about"} : {label: "About OpenPacketRouter", click: () => void dialog.showMessageBox({
        title: "About OpenPacketRouter", message: `OpenPacketRouter ${app.getVersion()}`, detail: "Apache License 2.0",
      })},
    ]},
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(items));
}

function createStudio() {
  if (studio) { if (studio.isMinimized()) studio.restore(); studio.focus(); return; }
  ready = false;
  allowClose = false;
  const geometry = windowOptions(settings.window, screen.getAllDisplays());
  studio = createWindow({...geometry, minWidth: 640, minHeight: 480, show: false, title: "OpenPacketRouter",
    icon: path.join(here, "../build/icon.png")}, true);
  const win = studio;
  win.on("page-title-updated", event => event.preventDefault());
  win.on("ready-to-show", () => win.show());
  win.webContents.on("did-start-navigation", event => {
    if (!event.isMainFrame || event.isSameDocument || !event.url.startsWith("app://studio/")) return;   // a blocked outside navigation must not reset the project
    ready = false;
    revision = 0;
    currentFile = null;
    dirty = false;
    for (const reply of requests.values()) reply(null);
    setTitle();
  });
  const rememberWindow = () => {
    if (win.isMinimized() || win.isFullScreen()) return;
    settings.window = {bounds: win.getNormalBounds(), maximized: win.isMaximized()};
    persist();
  };
  win.on("resized", rememberWindow);
  win.on("moved", rememberWindow);
  win.on("maximize", rememberWindow);
  win.on("unmaximize", rememberWindow);
  win.on("close", event => {
    if (allowClose || !dirty) { rememberWindow(); return; }
    event.preventDefault();
    run(async () => {
      if (win.isDestroyed()) return;
      if (!await confirmReplace()) { quitting = false; return; }
      allowClose = true;
      if (quitting) app.quit(); else win.close();
    });
  });
  win.on("closed", () => { studio = null; ready = false; terminalWindow?.close(); });
  if (geometry.x !== undefined && settings.window.maximized === true) win.maximize();
  void win.loadURL(studioURL).catch(report);
}

function receive(file) {
  if (file && specFormat(file)) pendingFiles.push(file);
  if (!initialized) return;
  createStudio();
  if (ready) flushFiles();
}

app.setName("OpenPacketRouter");
const profile = app.commandLine.getSwitchValue("user-data-dir");
if (profile) {
  const dir = path.resolve(profile);
  fs.mkdirSync(dir, {recursive: true});
  app.setPath("userData", dir);
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("open-file", (event, file) => { event.preventDefault(); receive(file); });
  app.on("second-instance", (_event, argv, cwd) => receive(fileArgument(argv.slice(1), cwd)));
  app.on("activate", () => { if (initialized) createStudio(); });
  app.on("before-quit", () => { quitting = true; });
  app.on("window-all-closed", () => { if (!mac) app.quit(); });
  const initial = fileArgument(process.argv.slice(process.defaultApp ? 2 : 1), process.cwd());
  if (initial) pendingFiles.push(initial);
  app.whenReady().then(() => {
    try {
      const stored = JSON.parse(fs.readFileSync(settingsFile(), "utf8"));
      if (stored && typeof stored === "object") settings = stored;
    } catch { /* first run or invalid settings */ }
    settings.recent = recentFiles(settings.recent);
    const isStudio = (contents, url) => contents === studio?.webContents && url?.split(/[?#]/, 1)[0] === studioURL;
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      callback(details.isMainFrame && isStudio(contents, details.requestingUrl) && permission === "clipboard-sanitized-write");
    });
    session.defaultSession.setPermissionCheckHandler((contents, permission, origin, details) =>
      details.isMainFrame && contents === studio?.webContents && ["app://studio", studioURL].includes(origin) &&
      permission === "clipboard-sanitized-write");
    session.defaultSession.on("will-download", (event, item, contents) => {
      if (!isStudio(contents, contents?.getURL()) || !item.getURL().startsWith("blob:")) event.preventDefault();
    });
    installProtocol(protocol, {studio: path.join(data, "studio"), terminal: path.join(here, "ui"), docs: path.join(here, "ui"),
      markdown: docs, vendor: path.join(data, "vendor")});
    registerIPC();
    app.setAboutPanelOptions({applicationName: app.name, applicationVersion: app.getVersion(), credits: "Apache License 2.0"});
    installMenu();
    initialized = true;
    createStudio();
  }).catch(report);
}
