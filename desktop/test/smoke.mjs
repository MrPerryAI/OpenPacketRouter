// Run with NODE_PATH set to the install containing Playwright, or with Playwright installed at the root.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {createRequire} from "node:module";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {spawn, spawnSync} from "node:child_process";

const require = createRequire(import.meta.url);
const {_electron: electron} = require("playwright");
const desktop = fileURLToPath(new URL("../", import.meta.url));
const root = path.resolve(desktop, "..");
const built = process.env.OPR_APP;
const work = await fs.mkdtemp(path.join(tmpdir(), "opr-desktop-smoke-"));
const profile = path.join(work, "profile");
const file = path.join(work, "test.opr");
const deviceNames = page => page.evaluate(() => window.studio.S.spec.nodes.map(node => node.name));
const ready = page => page.waitForFunction(() => document.body?.dataset.ready === "1");
const openMenu = (app, id) => app.evaluate(({Menu, BrowserWindow}, item) => {
  const menu = Menu.getApplicationMenu();
  const win = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith("app://studio/"));
  const entry = menu.getMenuItemById(item);
  if (!entry) throw new Error(`Missing menu item ${item}`);
  entry.click(entry, win, win.webContents);
}, id);
const windowTitle = app => app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith("app://studio/"))?.getTitle() || "");
const titleIs = async (app, test) => { for (let i = 0; i < 100; i++) { if (test(await windowTitle(app))) return; await new Promise(r => setTimeout(r, 100)); } throw new Error("window title: " + await windowTitle(app)); };
const executablePath = built && built.endsWith(".app") ? path.join(path.resolve(built), "Contents", "MacOS", "OpenPacketRouter")
  : built ? path.resolve(built) : require("electron");
const launchOptions = {
  executablePath,
  env: {...process.env, OPR_TEST: "1", OPR_TEST_DIALOG_FILE: file},
  timeout: 30000,
};
const launch = (...args) => electron.launch({...launchOptions, args: [
  ...(!built ? [desktop] : []), `--user-data-dir=${profile}`, ...args,
]});

let app;
try {
  if (!built) {
    const prepared = spawnSync(process.execPath, [path.join(desktop, "tools/prepare.mjs"), "--studio-prebuilt"], {stdio: "inherit"});
    if (prepared.status !== 0) throw new Error("Desktop asset preparation failed. Build Studio first.");
  }
  app = await launch();
  const page = await app.firstWindow();
  const remote = [];
  page.on("request", request => { if (/^https?:/.test(request.url())) remote.push(request.url()); });
  await ready(page);
  assert.deepEqual(await page.evaluate(() => ({
    desktop: window.oprDesktop?.isDesktop, require: typeof window.require, process: typeof window.process,
  })), {desktop: true, require: "undefined", process: "undefined"});
  const policy = await page.evaluate(async () => (await fetch(location.href)).headers.get("content-security-policy"));
  for (const directive of ["default-src 'self'", "script-src 'self'", "connect-src 'self'", "object-src 'none'"]) {
    assert.ok(policy?.includes(directive), `Missing CSP directive ${directive}`);
  }
  assert.equal(await page.evaluate(async () => (await fetch("app://studio/%2e%2e%2fmetadata.json")).status), 404);
  console.log("ok offline Studio, sandboxed preload, CSP and asset traversal guard");

  const lab = "routed-lan-dns";
  const example = await page.evaluate(id => String(window.studio.S.examples.findIndex(e => e.id === id)), lab);
  assert.notEqual(example, "-1");
  await page.selectOption("#examples", example);
  await page.waitForFunction(id => window.studio.S.name === id && window.studio.S.guide, lab);
  const names = await deviceNames(page);
  assert.ok(names.includes("R1"));
  const actions = await page.evaluate(() => window.studio.S.actions.length);
  assert.ok(actions > 0);
  await page.click("#share");
  await page.waitForFunction(() => document.querySelector("#shareMsg").textContent === "Link copied.");
  assert.match(new URL(page.url()).hash, /^#share=./);
  const downloadFile = path.join(work, "download.actions.json");
  await app.evaluate(({session}, destination) => {
    session.defaultSession.once("will-download", (_event, item) => item.setSavePath(destination));
  }, downloadFile);
  await page.locator(".export-menu summary").click();
  await page.getByRole("button", {name: "Download actions (JSON)", exact: true}).click();
  await app.evaluate(async (_electron, destination) => {
    const fs = process.getBuiltinModule("node:fs/promises");
    for (let attempt = 0; attempt < 100; attempt++) {
      try { return JSON.parse(await fs.readFile(destination, "utf8")); }
      catch { await new Promise(resolve => setTimeout(resolve, 50)); }
    }
    throw new Error("Blob download did not finish.");
  }, downloadFile);
  assert.equal(JSON.parse(await fs.readFile(downloadFile, "utf8")).length, actions);
  await page.evaluate(() => localStorage.setItem("opr-smoke", "persists"));
  await openMenu(app, "save");
  await titleIs(app, t => t.includes("test.opr"));
  // File > Save writes ONE project file (the Studio one-file format): spec, actions and layout together, no actions sidecar.
  const saved = JSON.parse(await fs.readFile(file, "utf8"));
  assert.equal(saved.format, "opr-project");
  assert.deepEqual(saved.spec.nodes.map(node => node.name), names);
  assert.equal(saved.actions.length, actions);
  assert.deepEqual(Object.keys(saved.layout).sort(), [...names].sort());
  assert.deepEqual((await fs.readdir(work)).filter(name => name.endsWith(".actions.json")), ["download.actions.json"]);
  const exported = path.join(work, "exported.spec.json");
  await fs.writeFile(exported, JSON.stringify(saved.spec));
  const checked = spawnSync(process.execPath, [path.join(root, "engine/bin/openpacketrouter.mjs"), "check", exported], {encoding: "utf8"});
  assert.equal(checked.status, 0, checked.stderr || checked.stdout);
  console.log("ok example and guide load, share compression and clipboard, blob download, one-file project save and CLI check of its spec");

  await page.evaluate(() => { window.location.href = "https://example.com/blocked"; });
  await page.waitForFunction(() => location.protocol === "app:");
  assert.equal(await page.evaluate(() => window.open("https://example.com/popup") === null), true);
  assert.equal(await page.evaluate(() => window.open("file:///etc/passwd") === null), true);
  const external = await app.evaluate(() => globalThis.oprTestExternal);
  assert.deepEqual(external, ["https://example.com/blocked", "https://example.com/popup"]);
  assert.deepEqual(remote, []);
  assert.equal(app.windows().length, 1);
  console.log("ok external navigation and popup blocked in-app, HTTP(S) handed off, no remote requests");

  const terminalPage = app.waitForEvent("window");
  await openMenu(app, "terminal");
  const consolePage = await terminalPage.catch(async e => { console.log("windows:", await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().map(w => w.getTitle() + " " + w.webContents.getURL()))); throw e; });
  await consolePage.selectOption("#device", "R1");
  await consolePage.click("#connect");
  await consolePage.waitForFunction(() => document.querySelector("#prompt").textContent === "R1>");
  await consolePage.fill("#line", "show ip route");
  await consolePage.press("#line", "Enter");
  await consolePage.waitForFunction(() => /10\.0\.0\.0\/24/.test(document.querySelector("#output").textContent));
  console.log("ok xterm opens a real device session and runs show ip route");

  await app.close();
  app = await launch(file);
  const reopened = await app.firstWindow();
  await ready(reopened);
  await reopened.waitForFunction(() => window.studio.S.name === "test.opr");
  assert.deepEqual(await deviceNames(reopened), names);
  assert.equal(await reopened.evaluate(() => window.studio.S.actions.length), actions);
  assert.equal(await reopened.evaluate(() => localStorage.getItem("opr-smoke")), "persists");
  await reopened.evaluate(() => window.studio.addDevice("host"));
  await titleIs(app, t => t.startsWith("*"));
  const quickly = async (what, act) => { const from = Date.now(); await act(); const took = Date.now() - from; assert.ok(took < 4000, `File > ${what} took ${took} ms`); };
  await quickly("Save", async () => { await openMenu(app, "save"); await titleIs(app, t => !t.startsWith("*")); });
  assert.equal(JSON.parse(await fs.readFile(file, "utf8")).spec.nodes.length, names.length + 1);
  await quickly("New", async () => { await openMenu(app, "new"); await reopened.waitForFunction(() => window.studio.S.name === "Untitled"); });
  await quickly("Open", async () => { await openMenu(app, "open"); await reopened.waitForFunction(() => window.studio.S.name === "test.opr"); });
  assert.equal((await deviceNames(reopened)).length, names.length + 1);
  const settings = JSON.parse(await fs.readFile(path.join(profile, "desktop.json"), "utf8"));
  assert.deepEqual(settings.recent, [file]);
  console.log("ok relaunch with file argument, restored devices/actions and localStorage, dirty title, Save and recents");

  // The toolbar's Save project / Open project buttons use the same one file as the menu.
  await reopened.evaluate(() => window.studio.addDevice("host"));
  await titleIs(app, t => t.startsWith("*"));
  await reopened.click("#saveProject");
  await titleIs(app, t => !t.startsWith("*"));
  assert.equal(JSON.parse(await fs.readFile(file, "utf8")).spec.nodes.length, names.length + 2);
  await openMenu(app, "new");
  await reopened.waitForFunction(() => window.studio.S.name === "Untitled");
  await reopened.click("#openProject");
  await reopened.waitForFunction(() => window.studio.S.name === "test.opr");
  assert.equal((await deviceNames(reopened)).length, names.length + 2);

  // A file that cannot be opened must not take the place of the one the student is still being asked about: Save would overwrite it.
  const newer = path.join(work, "newer.opr"), newerText = JSON.stringify({...JSON.parse(await fs.readFile(file, "utf8")), version: 2});
  await fs.writeFile(newer, newerText);
  const choose = destination => app.evaluate((_electron, f) => { process.env.OPR_TEST_DIALOG_FILE = f; }, destination);
  const question = reopened.getByRole("alertdialog", {name: "Replace unsaved project?"});
  await reopened.evaluate(() => window.studio.addDevice("host"));
  await openMenu(app, "open");
  await question.waitFor();
  await choose(newer);
  await openMenu(app, "open");
  await reopened.waitForFunction(() => window.studio.S.errors.some(e => /version/.test(e)));
  assert.equal(await question.count(), 0, "the earlier question is gone");
  await choose(file);
  await openMenu(app, "save");
  await titleIs(app, t => !t.startsWith("*"));
  assert.equal(await fs.readFile(newer, "utf8"), newerText);
  await openMenu(app, "open");
  await titleIs(app, t => t.includes("test.opr"));

  // Save As asks for a new file and Save then keeps writing to that one.
  const second = path.join(work, "copy.opr");
  await app.evaluate((_electron, destination) => { process.env.OPR_TEST_DIALOG_FILE = destination; }, second);
  await openMenu(app, "save-as");
  await titleIs(app, t => t.includes("copy.opr"));
  assert.equal(JSON.parse(await fs.readFile(second, "utf8")).spec.nodes.length, names.length + 3);
  await reopened.evaluate(() => window.studio.addDevice("host"));
  await titleIs(app, t => t.startsWith("*"));
  await openMenu(app, "save");
  await titleIs(app, t => !t.startsWith("*"));
  assert.equal(JSON.parse(await fs.readFile(second, "utf8")).spec.nodes.length, names.length + 4);
  assert.equal(JSON.parse(await fs.readFile(file, "utf8")).spec.nodes.length, names.length + 3);
  console.log("ok Save project / Open project buttons and Save As use the one-file project");

  // Open still accepts a plain spec (YAML here) with the actions file beside it. Save then asks for a project file instead of overwriting the spec.
  const plain = path.join(work, "plain.spec.yaml");
  const plainSpec = {version: 1, name: "Plain", nodes: [{name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}], links: [["A:eth0", "B:eth0"]]};
  await fs.writeFile(plain, JSON.stringify(plainSpec));   // JSON is YAML; the extension is what the desktop app keys on
  await fs.writeFile(path.join(work, "plain.actions.json"), JSON.stringify([{do: "ping", src: "A", dst: "10.0.0.2", at: 2}]));
  await app.evaluate((_electron, destination) => { process.env.OPR_TEST_DIALOG_FILE = destination; }, plain);
  await openMenu(app, "open");
  await reopened.waitForFunction(() => window.studio.S.spec?.name === "Plain");
  assert.equal(await reopened.evaluate(() => window.studio.S.actions.length), 1);
  const converted = path.join(work, "plain.opr");
  await app.evaluate((_electron, destination) => { process.env.OPR_TEST_DIALOG_FILE = destination; }, converted);
  await openMenu(app, "save");
  await titleIs(app, t => t.includes("plain.opr"));
  assert.equal(JSON.parse(await fs.readFile(converted, "utf8")).actions.length, 1);
  assert.equal(JSON.parse(await fs.readFile(plain, "utf8")).format, undefined);   // the spec file is untouched
  console.log("ok Open accepts a plain spec with its sibling actions file and Save writes a project file beside it");

  // Double-clicking a .opr file while the app runs starts a second process that forwards the path (second-instance), and the
  // existing Open path (with its unsaved-changes prompt) handles it.
  await openMenu(app, "new");
  await reopened.waitForFunction(() => window.studio.S.name === "Untitled");
  const forward = args => new Promise((resolve, reject) => {
    const child = spawn(executablePath, [...(!built ? [desktop] : []), `--user-data-dir=${profile}`, ...args], {stdio: "ignore", env: {...process.env, OPR_TEST: "1"}});
    child.on("error", reject);
    child.on("exit", resolve);
  });
  await forward([second]);
  await reopened.waitForFunction(() => window.studio.S.name === "copy.opr");
  assert.equal((await deviceNames(reopened)).length, names.length + 4);
  await titleIs(app, t => t.includes("copy.opr"));
  console.log("ok a .opr path forwarded by a second launch opens in the running app");

  // An older .opr-project.json still opens through the same path.
  const legacy = path.join(work, "legacy.opr-project.json");
  await fs.copyFile(second, legacy);
  await openMenu(app, "new");
  await reopened.waitForFunction(() => window.studio.S.name === "Untitled");
  await forward([legacy]);
  await reopened.waitForFunction(() => window.studio.S.name === "legacy.opr-project.json");
  console.log("ok an older .opr-project.json opens too");
} finally {
  if (app) await app.close();
  await fs.rm(work, {recursive: true, force: true});
}
