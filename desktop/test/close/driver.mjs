// Runs inside Electron for ../close.mjs: starts the app, leaves work unsaved, closes, quits or reloads, and writes what happened.
import {app, dialog, BrowserWindow, Menu} from "electron";
import fs from "node:fs";
let {how, work, answer, result} = JSON.parse(process.env.OPR_CLOSE_CASE), asked = [];
const reply = (...args) => { const o = args.at(-1), i = (o.buttons ?? []).indexOf(answer); asked.push(o.message); return i < 0 ? o.cancelId : i; };
dialog.showMessageBox = async (...args) => ({response: reply(...args)});
dialog.showMessageBoxSync = reply;
const write = gone => fs.writeFileSync(result, JSON.stringify({asked, gone}));
app.on("will-quit", () => write(true));
await import("../../src/main.mjs");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
// Not awaited: the app only becomes ready once this file has loaded.
app.whenReady().then(async () => {
  let win; while (!(win = BrowserWindow.getAllWindows()[0])) await wait(50);
  const js = code => win.webContents.executeJavaScript(code, true);
  const until = async code => { for (let i = 0; i < 400; i++) { if (await js(`!!(${code})`).catch(() => false)) return; await wait(50); } throw new Error(`Timed out: ${code}`); };
  await until(`document.body?.dataset.ready === "1"`);
  await js(`{ const s = document.querySelector("#examples"); s.value = String(window.studio.S.examples.findIndex(e => e.id === "routed-lan-dns")); s.dispatchEvent(new Event("change", {bubbles: true})); }`);
  await until(`window.studio.S.name === "routed-lan-dns"`);
  if (work.includes("text")) {
    await js(`window.studio.openDeviceWindow(window.studio.S.spec.nodes.find(n => n.kind === "host").name, "Desktop"); 1`);
    await until(`document.querySelector('[data-tool="Text Editor"]')`);
    await js(`document.querySelector('[data-tool="Text Editor"]').click()`);
    const box = `document.querySelector('form[aria-label="Text file"] textarea')`;
    await until(box);
    await js(`Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(${box}, "only here"); ${box}.dispatchEvent(new Event("input", {bubbles: true})); 1`);
    await until(`document.querySelector("[data-unsaved]")`);
  }
  if (work.includes("project")) { await js(`window.studio.addDevice("host"); 1`); await until("window.studio.S.dirty"); }
  await wait(300);   // the window hears of the change
  if (how.startsWith("slow")) {
    // The file dialogs themselves: each takes its time (seconds) and gives a file or is cancelled.
    const file = process.env.OPR_TEST_DIALOG_FILE, menu = id => Menu.getApplicationMenu().getMenuItemById(id).click();
    delete process.env.OPR_TEST_DIALOG_FILE;
    const answers = [], next = async (_win, o) => { asked.push(o.title); const [seconds, chosen] = answers.shift(); await wait(seconds * 1000); return chosen ? {filePath: file, filePaths: [file]} : {filePath: "", filePaths: []}; };
    dialog.showSaveDialog = dialog.showOpenDialog = next;
    if (how === "slow open, close") {
      answers.push([11, false], [0, true]);
      menu("open"); await wait(300); win.close(); await wait(15000);
    } else if (how === "slow open, save as") {
      answers.push([0, true], [22, false], [0, false]);
      menu("save"); await wait(1000);
      await js(`window.studio.addDevice("host"); 1`); await wait(300);
      menu("open"); await wait(300); menu("save-as"); await wait(24000);
    } else {
      answers.push([12, true], [0, false]);
      menu("save-as"); await wait(300); menu("new"); await wait(13500);
      await js(`window.studio.addDevice("host"); 1`); await wait(300);
      menu("save"); await wait(1000);
    }
    write(false); process.exit();
  }
  if (how === "crash" || how === "hang") {
    if (how === "crash") win.webContents.forcefullyCrashRenderer(); else void js("for (;;);").catch(() => {});
    await wait(500);
    win.close(); await wait(how === "crash" ? 1500 : 11500);   // a page that hangs gets ten seconds to begin
    answer = "Discard"; win.close(); await wait(5000);
    write(false); process.exit();
  }
  if (how === "reload") win.webContents.reload(); else if (how === "quit") app.quit(); else win.close();
  await wait(3000);
  write(how === "reload" && !await js(`!!document.querySelector("[data-unsaved]")`));
  process.exit();
}).catch(error => { console.error(error); process.exit(1); });
