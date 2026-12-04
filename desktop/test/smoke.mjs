// Run with NODE_PATH set to the install containing Playwright, or with Playwright installed at the root.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {createRequire} from "node:module";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {spawnSync} from "node:child_process";

const require = createRequire(import.meta.url);
const {_electron: electron} = require("playwright");
const desktop = fileURLToPath(new URL("../", import.meta.url));
const root = path.resolve(desktop, "..");
const built = process.env.OPR_APP;
const work = await fs.mkdtemp(path.join(tmpdir(), "opr-desktop-smoke-"));
const profile = path.join(work, "profile");
const file = path.join(work, "test.spec.json");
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
  await page.click("#saveActions");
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
  await titleIs(app, t => t.includes("test.spec.json"));
  assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")).nodes.map(node => node.name), names);
  assert.equal(JSON.parse(await fs.readFile(path.join(work, "test.actions.json"), "utf8")).length, actions);
  const checked = spawnSync(process.execPath, [path.join(root, "engine/bin/openpacketrouter.mjs"), "check", file], {encoding: "utf8"});
  assert.equal(checked.status, 0, checked.stderr || checked.stdout);
  console.log("ok example and guide load, share compression and clipboard, blob download, project save and CLI check");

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
  await reopened.waitForFunction(() => window.studio.S.name === "test.spec.json");
  assert.deepEqual(await deviceNames(reopened), names);
  assert.equal(await reopened.evaluate(() => window.studio.S.actions.length), actions);
  assert.equal(await reopened.evaluate(() => localStorage.getItem("opr-smoke")), "persists");
  await reopened.evaluate(() => window.studio.addDevice("host"));
  await titleIs(app, t => t.startsWith("*"));
  await openMenu(app, "save");
  await titleIs(app, t => !t.startsWith("*"));
  assert.equal(JSON.parse(await fs.readFile(file, "utf8")).nodes.length, names.length + 1);
  await openMenu(app, "new");
  await reopened.waitForFunction(() => window.studio.S.name === "Untitled");
  await openMenu(app, "open");
  await reopened.waitForFunction(() => window.studio.S.name === "test.spec.json");
  assert.equal((await deviceNames(reopened)).length, names.length + 1);
  const settings = JSON.parse(await fs.readFile(path.join(profile, "desktop.json"), "utf8"));
  assert.deepEqual(settings.recent, [file]);
  console.log("ok relaunch with file argument, restored devices/actions and localStorage, dirty title, Save and recents");
} finally {
  if (app) await app.close();
  await fs.rm(work, {recursive: true, force: true});
}
