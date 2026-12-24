import {app, BrowserWindow, dialog, ipcMain, Menu, protocol, screen, session, shell} from "electron";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {fileArgument, openableFile, projectName, recentFiles, windowOptions} from "./paths.mjs";
import {installProtocol} from "./protocol.mjs";
import {MAX_FILE, readProjectFile, writeProjectFile} from "./project-files.mjs";
import {validateSpec} from "../app-dist/engine/src/spec.js";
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
const openFilters = [{name: "OpenPacketRouter project or spec", extensions: ["opr", "json", "yaml", "yml"]}];
const saveFilters = [{name: "OpenPacketRouter project", extensions: ["opr"]}];
const {repository} = JSON.parse(fs.readFileSync(path.join(data, "metadata.json"), "utf8"));
const settingsFile = () => path.join(app.getPath("userData"), "desktop.json");

let studio, terminalWindow, terminal, settings = {}, initialized = false, quitting = false, allowClose = false, closing = false;
// The project file format and every Open/Save decision live in Studio (store.js); this process only shows the dialogs and touches the disk.
// currentFile: the one-file project Save writes to. docName: the name shown in the title. chosenFile: picked in the menu, not read yet. pendingOpen: the file the last Open handed to Studio.
let dirty = false, currentFile = null, docName = null, chosenFile = null, pendingOpen = null, forceSaveAs = false, saveWaiter = null, loads = 0, ready = false;   // loads: how many projects have come on screen
let serial = 0;
const requests = new Map();
const pendingFiles = [];
let pendingMenu = null;

function report(error) {
  const message = String(error?.message || error).slice(0, 4000);
  if (studio && !studio.isDestroyed()) {
    void dialog.showMessageBox(studio, {type: "error", title: "OpenPacketRouter", message});
  } else console.error(message);
}

/** One task after another. */
function line() {
  let last = Promise.resolve();
  return task => {
    const operation = last.then(task);
    last = operation.catch(report);
    return operation;
  };
}
// Commands ask Studio for something and wait for it; Studio then calls back for the file work. Two lines, or a command would wait for
// file work that waits for the command.
const enqueue = line(), command = line();
function run(task) { void command(task).catch(() => {}); }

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
  const name = docName || "Untitled";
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

function askStudio(action, value, patience = 10000) {
  if (!ready || !studio || studio.isDestroyed() || studio.webContents.isCrashed()) return Promise.resolve(null);
  const id = ++serial;
  return new Promise(resolve => {
    const timer = setTimeout(() => { requests.delete(id); resolve(null); }, patience);
    requests.set(id, reply => { clearTimeout(timer); requests.delete(id); resolve(reply); });
    studio.webContents.send("project:menu", id, action, value);
  });
}

/** The terminal window runs on a snapshot of the spec; refuse one the engine would not accept. */
function checkSpec(spec) {
  const validation = validateSpec(spec);
  if (!validation.ok) throw new Error(validation.errors.map(e => `The network file has a problem at ${e.path}: ${e.message}`).join("\n"));
}

async function snapshot() {
  const result = await askStudio("snapshot");
  if (!result || typeof result.json !== "string" || Buffer.byteLength(result.json) > MAX_FILE) throw new Error("Could not open Terminal for this network. Check the project for errors and try again.");
  const spec = JSON.parse(result.json);
  checkSpec(spec);
  return {spec};
}

// Save: Studio builds the one-file project text and calls saveProject (its Save project button, or File > Save / Save As, which only
// ask Studio to do so). Save writes to the project file already in use; the first save, Save As and a plain spec ask for a name (file null).
// `load`: which project on screen the contents belong to.
async function saveProject(contents, file, load) {
  if (!file) {
    let base = "network";
    try { base = String(JSON.parse(contents).spec?.name || base).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || base; } catch { /* the write check below reports it */ }
    const choice = testMode && process.env.OPR_TEST_DIALOG_FILE ? process.env.OPR_TEST_DIALOG_FILE :
      (await dialog.showSaveDialog(studio, {title: "Save Project", defaultPath: `${base}.opr`, filters: saveFilters})).filePath;
    if (!choice) return false;
    file = projectName(choice);
  }
  writeProjectFile(file, contents);
  if (load !== loads) { remember(file); return true; }   // another project came on screen meanwhile; this file is not the one it is saved in
  currentFile = file;
  docName = path.basename(file);
  dirty = false;
  setTitle();
  remember(file);
  return true;
}

// Open: Studio asks for the project (its Open project button, or File > Open / Open Recent, which only ask Studio to do so).
// `chosenFile` is the file the menu already chose (Open Recent, a file argument); otherwise the dialog picks one.
async function openProject() {
  let file = chosenFile;
  chosenFile = pendingOpen = null;
  if (!file) {
    const picked = testMode && process.env.OPR_TEST_DIALOG_FILE ? [process.env.OPR_TEST_DIALOG_FILE] :
      (await dialog.showOpenDialog(studio, {title: "Open Project", properties: ["openFile"], filters: openFilters})).filePaths;
    [file] = picked;
  }
  if (!file) return null;
  const {bundled, text, actionsText} = readProjectFile(file);
  pendingOpen = {file, bundled};
  return actionsText === undefined ? {text, name: path.basename(file)} : {text, name: path.basename(file), actionsText};
}

/** File > Open Recent and file arguments: remember the choice, then have Studio run its own Open (which confirms replacing unsaved work). */
function openFile(file) {
  chosenFile = file;
  return askStudio("open");
}

/** The window is closing or the app is quitting with unsaved changes: Save asks Studio to save and waits for the file to be written. */
async function saveFromStudio() {
  let saved = false, timer, writing = null, written;
  // Studio answers once it has noted the save, so its page no longer holds the window. The file dialog may stay open for a while,
  // but a page that does not even begin, or does not come back after the file work, has crashed or hangs: the app must still close.
  const lost = new Promise(resolve => {
    const patience = () => { clearTimeout(timer); timer = setTimeout(resolve, 10000, null); };
    saveWaiter = {begin: () => { clearTimeout(timer); writing = new Promise(done => { written = done; }); },
      end: ok => { saved = ok; written(); patience(); }};
    patience();
  });
  try {
    const reply = await Promise.race([askStudio("save", undefined, 600000), lost]);
    await writing;   // the page may have crashed while the file dialog was open
    if (reply === null && !saved)
      report("The project could not be saved because its window does not respond. To leave without saving, close it again and choose Discard.");
  } finally { clearTimeout(timer); saveWaiter = null; }
  return saved;
}

/** "save", "discard" or "cancel": what to do with the unsaved changes. A save that failed or was cancelled counts as "cancel". */
async function confirmClose() {
  const {response} = await dialog.showMessageBox(studio, {
    type: "warning", message: "Save changes to this project?",
    detail: "Changes since the last save will be lost if you discard them.",
    buttons: ["Save", "Discard", "Cancel"], defaultId: 0, cancelId: 2, noLink: true,
  });
  if (response === 0) return await saveFromStudio() ? "save" : "cancel";
  return response === 1 ? "discard" : "cancel";
}

function flushFiles() {
  for (const file of pendingFiles.splice(0)) run(() => openFile(file));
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
    return enqueue(openProject);
  });
  fromStudio("project:save", (...args) => {
    if (args.length !== 1 || typeof args[0] !== "string") throw new Error("Invalid save request.");
    // Where it goes is settled now: the save may wait behind an open dialog while the menu or the project on screen changes.
    const file = forceSaveAs ? null : currentFile, load = loads, waiter = saveWaiter;
    forceSaveAs = false;
    waiter?.begin();
    return enqueue(async () => {
      let ok = false;
      try { ok = await saveProject(args[0], file, load); }
      finally { waiter?.end(ok); }
      return ok;
    });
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
  ipcMain.on("project:document", (event, ...args) => {
    const [state] = args;
    if (!trusted(event, studio, studioURL) || args.length !== 1 || !state || typeof state !== "object") return;
    if (state.loaded === true) {
      loads++;
      // A new project is on screen. Save may write back only to a one-file project that was just opened from disk.
      const opened = state.fromFile === true ? pendingOpen : null;
      currentFile = opened?.bundled ? opened.file : null;
      docName = opened ? path.basename(opened.file) : null;
      pendingOpen = null;
      if (opened) remember(opened.file);
    }
    if (typeof state.dirty === "boolean") dirty = state.dirty;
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
      {label: "New", id: "new", accelerator: "CmdOrCtrl+N", click: () => projectMenu(() => askStudio("new"))},
      {label: "Open…", id: "open", accelerator: "CmdOrCtrl+O", click: () => projectMenu(() => askStudio("open"))},
      {label: "Open Recent", submenu: [
        ...recentFiles(settings.recent).map(file => ({label: file, click: () => projectMenu(() => openFile(file))})),
        {type: "separator"},
        {label: "Clear", enabled: !!settings.recent?.length, click: () => { settings.recent = []; persist(); installMenu(); }},
      ]},
      {type: "separator"},
      {label: "Save", id: "save", accelerator: "CmdOrCtrl+S", click: () => run(() => askStudio("save"))},
      {label: "Save As…", id: "save-as", accelerator: "CmdOrCtrl+Shift+S", click: () => run(async () => { forceSaveAs = true; if (await askStudio("save") !== null) forceSaveAs = false; })},
      {type: "separator"},
      mac ? {role: "close"} : {label: process.platform === "win32" ? "Exit" : "Quit", role: "quit"},
    ]},
    {role: "editMenu"},
    {label: "View", submenu: [
      {label: "Terminal", id: "terminal", click: () => run(showTerminal)},
      {type: "separator"},
      {role: "resetZoom"}, {role: "zoomIn"}, {role: "zoomOut"}, {role: "togglefullscreen"},
      ...(dev ? [{type: "separator"}, {label: "Reload", accelerator: "CmdOrCtrl+R", click: () => run(async () => {
        if (studio && (!dirty || await confirmClose() !== "cancel")) {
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
    currentFile = null;
    docName = null;
    chosenFile = pendingOpen = null;
    dirty = false;
    for (const reply of requests.values()) reply(null);
    setTitle();
  });
  win.webContents.on("render-process-gone", () => { for (const reply of [...requests.values()]) reply(null); });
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
    if (closing) return;   // already asking
    closing = true;
    // Not in the queue of file operations: Save has to run there while this waits for it.
    void confirmClose().then(answer => {
      closing = false;
      if (win.isDestroyed()) return;
      if (answer === "cancel") { quitting = false; return; }
      allowClose = answer === "discard";   // after a save, text in a computer's editor is still asked about below
      if (quitting) app.quit(); else win.close();
      if (allowClose) setTimeout(() => { if (!win.isDestroyed()) win.destroy(); }, 3000);   // a page that hangs never agrees to go
    }).catch(error => { closing = false; quitting = false; report(error); });
  });
  // Studio holds the page while something is not saved. Electron then keeps the window without a word, so the question is asked here.
  win.webContents.on("will-prevent-unload", event => {
    if (!allowClose && dialog.showMessageBoxSync(win, {
      type: "warning", message: "Discard work that is not saved?",
      detail: dirty ? "Changes since the last save will be lost." : "Text in the Text Editor of a computer is not saved in a file and will be lost.",
      buttons: ["Discard", "Cancel"], defaultId: 1, cancelId: 1, noLink: true,
    }) !== 0) { quitting = false; return; }
    event.preventDefault();   // let the page go
  });
  win.on("closed", () => { studio = null; ready = false; terminalWindow?.close(); });
  if (geometry.x !== undefined && settings.window.maximized === true) win.maximize();
  void win.loadURL(studioURL).catch(report);
}

function receive(file) {
  if (openableFile(file)) pendingFiles.push(file);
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
