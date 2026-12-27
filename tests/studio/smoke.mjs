// Browser smoke test for the Studio (studio/, React + Vite), run against the BUILT app in studio/dist.
//   node tests/studio/smoke.mjs            (SCREENSHOT=dir to save a picture of each lab)
// Builds first (npm run studio:build) unless STUDIO_PREBUILT=1 says dist/ is already fresh (CI builds in its own step).
// Needs the `playwright` package, a Chromium it can launch, and `npm ci --prefix studio` done once.
import firstSteps from "./first-steps.mjs";
import studentLabs from "./student-labs.mjs";
import access from "./access.mjs";
import tcpLab from "../../tools/ccna-labs/itn-11-tcp-window.mjs";
import {freshBackend, applyAnswer} from "../../tools/ccna-labs/lib.mjs";
import {createRequire} from "node:module";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";

const {chromium} = createRequire(import.meta.url)("playwright");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const dist = path.join(root, "studio", "dist");
if (process.env.STUDIO_PREBUILT !== "1") {
  const b = spawnSync("npm", ["run", "studio:build"], {cwd: root, stdio: "inherit"});
  if (b.status !== 0) { console.log("FAIL the Studio build"); process.exit(1); }
}
if (!fs.existsSync(path.join(dist, "index.html"))) { console.log("FAIL studio/dist/index.html is missing: run npm run studio:build"); process.exit(1); }
const SHOTS = process.env.PDU_SHOTS || path.join(os.tmpdir(), "opr-studio-shots", "live");
fs.mkdirSync(SHOTS, {recursive: true});
let failures = 0;
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? "  (" + detail + ")" : ""}`); if (!ok) failures++; };

const TYPES = {".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".md": "text/markdown"};
function asset(url) {
  const pathname = decodeURIComponent(new URL(url, "http://localhost").pathname);
  const file = path.resolve(dist, "." + pathname + (pathname.endsWith("/") ? "index.html" : ""));
  return file.startsWith(dist + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile() ? file : null;
}
const server = http.createServer((req, res) => {
  const file = asset(req.url);
  if (!file) { res.writeHead(404); return res.end(); }
  res.writeHead(200, {"content-type": TYPES[path.extname(file)] || "application/octet-stream"});
  fs.createReadStream(file).pipe(res);
});
// Some classroom and CI sandboxes prohibit listening even on localhost. In that case Playwright
// fulfills requests from the same dist files, retaining the browser origin and real navigation.
try {
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
} catch (error) {
  if (error.code !== "EPERM") throw error;
}
const BASE = server.listening ? `http://127.0.0.1:${server.address().port}/` : "http://127.0.0.1/";

const labs = fs.readdirSync(path.join(root, "examples")).filter(d => fs.existsSync(path.join(root, "examples", d, "spec.json"))).sort();
const shots = process.env.SCREENSHOT;
const browser = await chromium.launch({args: process.platform === "darwin" ? ["--single-process"] : []});
try {
  const context = await browser.newContext({viewport: {width: 1440, height: 950}});
  const seam = () => { if (!/[?&]realclock/.test(location.search)) window.__oprManualClock = true; window.__oprWarmStart = !/[?&]cold/.test(location.search); };   // checks that are not about start-up open a project settled (the test seam in store.js); the lab loop below and the cold-start checks open it as a learner does   // the live network moves only when a check advances it: deterministic (the realtime clock has its own checks at the end)
  await context.addInitScript(seam);
  const page = await context.newPage();
  let placedCount = 0;   // palette devices go where the map is clicked: spread the clicks over empty canvas
  const addDev = async kind => { await page.click(`[data-add="${kind}"]`); const i = placedCount++; await page.click("#map", {position: {x: 70 + 110 * (i % 6), y: 40 + 90 * Math.floor(i / 6)}}); };
  const serve = async p => { if (!server.listening) await p.route(BASE + "**", route => {
    const file = asset(route.request().url());
    return file ? route.fulfill({path: file, contentType: TYPES[path.extname(file)] || "application/octet-stream"})
      : route.fulfill({status: 404, body: ""});
  }); };
  for (const height of [657, 768]) {
    const p = await browser.newPage(); await p.addInitScript(seam);
    await serve(p);
    await p.setViewportSize({width: 1366, height});
    await p.goto(BASE + "?lab=dhcp-router");
    await p.waitForFunction(() => document.body.dataset.ready === "1");
    await p.evaluate(() => {
      studio.load({version: 1, name: "Routed ping", nodes: [
        {name: "PC1", kind: "host", ifaces: {eth0: "10.0.0.2/24"}, gw: "10.0.0.1"},
        {name: "R", kind: "router", ifaces: {eth0: "10.0.0.1/24", eth1: "10.1.0.1/24"}},
        {name: "PC2", kind: "host", ifaces: {eth0: "10.1.0.2/24"}, gw: "10.1.0.1"},
      ], links: [["PC1:eth0", "R:eth0"], ["R:eth1", "PC2:eth0"]]},
      [{do: "ping", src: "PC1", dst: "10.1.0.2"}]);
      studio.setMode("sim");
    });
    const fits = () => p.evaluate(() => { const d = document.querySelector("#simDetail").getBoundingClientRect(); return d.height >= 150 && d.bottom <= innerHeight; });
    for (let k = 0; k < 10; k++) if (await p.locator("#simTaller").isEnabled()) await p.locator("#simTaller").click();
    check(await fits(), `1366×${height}: a list made as tall as it goes leaves the step details on the screen`);
    const tall = await p.evaluate(() => +document.querySelector(".sim-grip").getAttribute("aria-valuenow"));
    await p.locator("#simShorter").click();
    check(await p.evaluate(() => Math.round(document.querySelector(".sim-split").getBoundingClientRect().height)) === tall - 40, `1366×${height}: one press makes the tallest list shorter`);
    await p.evaluate(() => scrollTo(0, 400));
    check(await p.evaluate(() => { const m = document.querySelector("#map").getBoundingClientRect(); return scrollY > 0 && m.top >= 0 && m.bottom <= innerHeight; }), `1366×${height}: the map stays in view while the page scrolls`);
    await p.evaluate(() => scrollTo(0, 0));
    while (await p.evaluate(() => document.querySelector(".sim-grip").getAttribute("aria-valuenow") > 250)) await p.locator("#simShorter").click();
    await p.locator("#first").click();
    const count = await p.evaluate(() => studio.S.sim.steps.length);
    check(count >= 8, "Routed ping records ARP and ICMP", count);
    const map = await p.locator("#map").boundingBox();
    for (let j = 0; j < 2 * count - 1; j++) {
      const button = j < count ? "#step" : "#back";
      await p.locator(button).click();
      const i = j < count ? j : 2 * count - 2 - j;
      const result = await p.evaluate(({i, button, map}) => {
        const rect = s => document.querySelector(s)?.getBoundingClientRect();
        const row = rect(".sim-ev.current"), detail = rect("#simDetail"), svg = rect("#map");
        const visible = r => r && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth && r.height > 0;
        return !scrollY && visible(svg) && visible(rect("#map .packet-token")) && svg.height === map.height && visible(row) &&
          row.top >= rect(".sim-th").bottom && row.bottom <= rect("#simEvents").bottom &&
          visible(detail) && rect(".sd-sec h4").top >= detail.top && rect(".sd-sec h4").bottom <= detail.bottom &&
          document.activeElement.matches(button) && document.querySelector(".sim-ev.current").dataset.step === String(i) &&
          document.querySelector("#simDetail .desc").textContent.includes(studio.S.sim.steps[i].desc)
          || JSON.stringify([scrollY, svg.top, svg.bottom, row?.top, detail.top, detail.bottom]);
      }, {i, button, map});
      check(result === true, `1366×${height} frame ${i + 1} keeps map, row, details and focus together`, result === true ? "" : result);
    }
    await p.close();
  }
  await firstSteps({browser, BASE, check, serve});
  await access({browser, BASE, check, serve});
  const finished = freshBackend(tcpLab);
  applyAnswer(tcpLab, finished);
  await studentLabs({browser, BASE, check, serve, spec: [finished.exportSpec(), tcpLab.actions]});
  await serve(page);
  const errors = [];
  const watch = p => {
    p.on("pageerror", e => errors.push(String(e)));
    p.on("console", m => { if (m.type() === "error" && !/favicon|404/.test(m.text())) errors.push(m.text()); });
  };
  watch(page);
  /** Open every lab of `ids` and call each(page, id), three labs side by side. Each page has a context of its own, so they share no storage. */
  const eachLab = async (ids, viewport, each) => {
    const left = [...ids];
    await Promise.all([1, 2, 3].map(async () => {
      const own = await browser.newContext({viewport}); await own.addInitScript(seam);
      const p = await own.newPage(); await serve(p); watch(p);
      for (let id; (id = left.shift());) {
        await p.goto(BASE + "?lab=" + id); await p.waitForFunction(() => document.body.dataset.ready === "1");
        await each(p, id);
      }
      await own.close();
    }));
  };
  await page.goto(BASE+"?lab=srwe-02-vlans");
  await page.waitForFunction(()=>document.body.dataset.ready);
  for (const [width,height] of [[911,438],[1366,657]]) {
    await page.setViewportSize({width,height});
    await page.evaluate(()=>{document.querySelector("#restore").hidden=false});   // an autosave adds this button to the bar: the map keeps its room with it
    await page.waitForTimeout(250);
    const map = await page.locator("#map").boundingBox();
    const readable = await page.evaluate(() => {
      const ports = [...document.querySelectorAll("#map .port-tag text")];
      const labels = ports.concat([...document.querySelectorAll("#map .node .name")]);
      const boxes = labels.map(el => el.getBoundingClientRect());
      return ports.length === 2 * studio.S.spec.links.length && labels.every((el,i) => {
        const a = boxes[i];
        return parseFloat(getComputedStyle(el).fontSize) * el.getScreenCTM().a >= 11 &&
          boxes.slice(i+1).every(b => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
      });
    });
    check(readable, "every device and port label is readable at " + width);
    check(map.height >= (width===911?210:360) && map.y+map.height<=height, "map fits "+width,JSON.stringify(map));
  }
  await page.locator(".export-menu summary").click();
  const [picture] = await Promise.all([page.waitForEvent("download"), page.click("#saveMap")]);
  const svg = fs.readFileSync(await picture.path(), "utf8");
  check(/\.svg$/.test(picture.suggestedFilename()) && svg.startsWith("<svg") && await page.evaluate(()=>studio.S.spec.nodes.length) === (svg.match(/class="name"/g)||[]).length && !svg.includes("var(--"),
    "the saved picture names every device and needs no style sheet", picture.suggestedFilename());
  await page.locator(".export-menu summary").click();
  await page.evaluate(()=>{window.print=()=>{window.printed=!!document.querySelector("#printedMap")}});
  await page.click("#printMap");
  check(await page.evaluate(()=>window.printed && !document.querySelector("#printedMap")),"print prints the map and leaves the page as it was");
  await page.locator('[data-annotate="note"]').press("Enter");
  await page.locator('[data-annotate="note"]').press("Enter");
  check(await page.evaluate(()=>document.activeElement.tagName==="TEXTAREA" && studio.S.annotations.length===1),"a note from the keyboard, ready for typing");
  await page.keyboard.press("Escape");
  await page.click('[data-annotate="note"]');
  check(await page.evaluate(()=>studio.S.tool==="note"),"wait for note location");
  await page.click("#map",{position:{x:300,y:120}});
  check(await page.evaluate(()=>document.activeElement.tagName==="TEXTAREA"),"note ready for typing");
  const noted = await page.evaluate(()=>{const n=studio.S.annotations.at(-1), at=new DOMPoint(n.x,n.y).matrixTransform(document.querySelector("#map .viewport").getScreenCTM()), m=document.querySelector("#map").getBoundingClientRect(); return [at.x-m.x, at.y-m.y]});
  check(Math.abs(noted[0]-300)<2 && Math.abs(noted[1]-120)<2, "the note is where the map was clicked", JSON.stringify(noted));
  await page.evaluate(()=>{studio.load({version:1,nodes:[],links:[]},[],"test"); studio.addDevice("router")});
  await page.locator("#newBlank").focus();
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+v");
  check(await page.evaluate(()=>studio.S.spec.nodes.length===2),"paste device");
  await page.keyboard.press("Delete");
  check(await page.evaluate(()=>studio.S.spec.nodes.length===1),"delete copy");
  await page.keyboard.press("Control+z");
  check(await page.evaluate(()=>studio.S.spec.nodes.length===2),"undo device deletion");
  await page.keyboard.press("Control+y");
  check(await page.evaluate(()=>studio.S.spec.nodes.length===1),"redo device deletion");
  await page.click('[data-history="undo"]');
  check(await page.evaluate(()=>studio.S.spec.nodes.length===2),"the Undo button");
  await page.click('[data-history="redo"]');
  await page.evaluate(()=>{const name=studio.S.spec.nodes[0].name; studio.select(name); studio.openDeviceWindow(name,"Physical")});
  const pane = await page.locator(".dw-window").boundingBox();
  await page.mouse.click(pane.x+pane.width/2, pane.y+pane.height-12);   // a blank part of the window: the focus stays on the page
  await page.keyboard.press("Delete");
  check(await page.evaluate(()=>studio.S.spec.nodes.length===1),"Delete after a click in a device window leaves the device");
  await page.locator(".dw-window button, [role=dialog] button").first().focus();
  await page.keyboard.press("Delete");
  check(await page.evaluate(()=>studio.S.spec.nodes.length===1),"Delete inside a device window leaves the device");
  await page.evaluate(()=>studio.closeDeviceWindow(studio.S.spec.nodes[0].name));
  await page.evaluate(()=>studio.openConsole(studio.S.spec.nodes[0].name));
  const paste = (field, text) => field.evaluate((el, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    el.dispatchEvent(new ClipboardEvent("paste", {clipboardData, bubbles:true, cancelable:true}));
  }, text);
  await paste(page.locator("#consoleInput"), "enable\r\nconf t\nunknowncommand\nend");
  check(/config.*unknowncommand[\s\S]*%[\s\S]*config.*end/.test(await page.textContent("#consoleOut")),"paste continues after an error");
  await page.setViewportSize({width:1366,height:657});
  await page.goto(BASE+"?lab=routed-lan-dns"); await page.waitForFunction(()=>document.body.dataset.ready);
  await page.evaluate(()=>{studio.setMode("sim"); studio.advance(30); studio.goto(1)});
  await page.locator(".sim-ev.current").first().evaluate(el=>el.scrollIntoView({block:"center"}));
  await page.waitForTimeout(300);
  const together = await page.evaluate(()=>[".sim-ev.current","#map .packet-token",".map-event"].map(sel=>{const el=document.querySelector(sel); if(!el) return sel+" missing"; const r=el.getBoundingClientRect(); return r.top>=0 && r.bottom<=innerHeight && r.height>0 ? "seen" : sel+" "+Math.round(r.top)+".."+Math.round(r.bottom)}));
  check(together.every(x=>x==="seen"), "the moving packet and its row are on the screen together", JSON.stringify(together));
  // the bars may wrap to more lines (a wide font, the autosave button after a change): the map gives up the height
  await page.goto(BASE+"?lab=srwe-02-vlans"); await page.waitForFunction(()=>document.body.dataset.ready);
  await page.addStyleTag({content:'*{font-family:"Liberation Sans","DejaVu Sans"!important;letter-spacing:.02em}'});
  await page.evaluate(()=>studio.addDevice("host")); await page.waitForTimeout(300);
  check(await page.evaluate(()=>[...document.querySelectorAll(".map-controls button")].every(b=>{const r=b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})),
    "the zoom buttons stay clear of the playback bar when the bars above wrap");
  // a text field keeps Delete and Ctrl+Z to itself
  await page.goto(BASE+"?lab=net-02-fix-address-faults"); await page.waitForFunction(()=>document.body.dataset.ready);
  await page.locator("#map .node").first().click();
  const field = page.locator("input[data-f=name]"), was = await field.inputValue();
  const devices = () => page.evaluate(()=>studio.S.spec.nodes.map(n=>n.name).join());
  const all = await devices();
  await field.click(); await page.keyboard.press("End"); await page.keyboard.type("x");
  await page.keyboard.press("Home"); await page.keyboard.press("Delete");
  check(await field.inputValue()===was.slice(1)+"x" && await devices()===all, "Delete in a text field edits the text");
  await page.keyboard.press("Control+z");
  check(await field.inputValue()===was+"x" && await devices()===all, "Ctrl+Z in a text field is text undo");
  // undo while Realtime runs
  await field.fill(was);
  await page.goto(BASE+"?lab=net-02-fix-address-faults"); await page.waitForFunction(()=>document.body.dataset.ready);
  await page.locator("#map .node").first().click();
  await page.evaluate(()=>studio.setMode("realtime"));
  await page.keyboard.press("Delete"); await page.keyboard.press("Control+z");
  check(await devices()===all && await page.evaluate(()=>studio.S.mode==="realtime" && !studio.S.errors.length), "undo while Realtime runs", await devices());
  await page.setViewportSize({width:1440,height:950});
  await page.evaluate(()=>localStorage.clear());
  await page.goto(BASE); await page.waitForFunction(() => document.body.dataset.ready);
  await page.goto(BASE + "?lab=net-02-fix-address-faults"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  check(labs.every(id => !fs.existsSync(path.join(dist, "examples", id, "answer.cfg"))), "teacher solutions are excluded from Studio");
  check(await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", {cancelable:true}))), "a clean project can close without a warning");
  const originalSize = page.viewportSize();
  for (const height of [768, 650]) {
    await page.setViewportSize({width:1366, height});
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));   // the map takes its new height in the frame after the resize
    check(await page.locator(".map-controls button").evaluateAll(bs => bs.length === 3 && bs.every(b => {
      const r = b.getBoundingClientRect();
      return b.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2));
    })), `map controls clickable at 1366x${height}`);
  }
  await page.setViewportSize(originalSize);
  await page.goto(BASE); await page.waitForFunction(() => document.body.dataset.ready);
  check(await page.evaluate(() => document.body.dataset.ready) === "1", "studio starts");

  const indexed = JSON.parse(fs.readFileSync(path.join(root, "examples", "index.json"), "utf8")).labs.map(l => l.id);
  check(indexed.length === labs.length && indexed.every(id => labs.includes(id)), "examples/index.json lists exactly the lab folders", `${indexed.length} vs ${labs.length}`);
  const listed = await page.$$eval("#examples option[value]:not([value=''])", o => o.length);
  check(listed === labs.length, "every lab in examples/ is in the dropdown", `${listed} listed, ${labs.length} folders`);
  const labGroups = await page.$$eval("#examples optgroup", g => g.map(x => x.label));
  check(labGroups.length >= 5 && !labGroups.includes("Other") && await page.$$eval("#examples optgroup option", o => o.length) === labs.length, "the lab picker groups every lab by topic (none left under Other)", labGroups.join(","));
  {   // the Lab list can also be grouped by the sections of the task list (labs name their tasks in examples/index.json)
    const index = JSON.parse(fs.readFileSync(path.join(root, "examples", "index.json"), "utf8"));
    const before = await page.inputValue("#examples");
    await page.selectOption("#labGrouping", "tasks");
    const byTask = await page.$$eval("#examples optgroup", g => g.map(x => x.label));
    const inTask = await page.$$eval("#examples optgroup option", o => o.length);
    check(index.taskSections.every(s => s.name) && byTask.includes("Network Technologies") && byTask.includes("Security Fundamentals") && byTask.includes("Network Tools and Troubleshooting") && !byTask.includes("Other") && inTask === labs.length,
      "grouping the lab list by task-list section keeps every lab and uses the section names", byTask.join(","));
    check(await page.inputValue("#examples") === before, "changing the grouping keeps the chosen lab");
    await page.selectOption("#labGrouping", "course");
    check((await page.$$eval("#examples optgroup", g => g.map(x => x.label))).join() === labGroups.join(), "grouping by course again restores the course groups");
  }

  // Use a seeded lab to exercise both CLI windows without a pointer or programmatic focus.
  await page.goto(BASE + "?lab=routed-lan-dns"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  const tabTo = async (target, key = "Tab") => {
    for (let i = 0; i < 160; i++) {
      if (await target.and(page.locator(":focus")).count()) return;
      await page.keyboard.press(key);
    }
    throw new Error(`Could not reach ${target} with ${key}`);
  };
  const controlContrast = locator => locator.evaluate(el => {
    const rgb = color => color.match(/[\d.]+/g).map(Number);
    const luminance = color => rgb(color).slice(0, 3).map(c => c / 255)
      .map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4)
      .reduce((sum, c, i) => sum + c * [.2126, .7152, .0722][i], 0);
    const contrast = (a, b) => {
      const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (lighter + .05) / (darker + .05);
    };
    const css = getComputedStyle(el);
    const halo = el.querySelector(".halo, .packet-hit");
    let backdrop = el;
    while (rgb(getComputedStyle(backdrop).backgroundColor)[3] === 0) backdrop = backdrop.parentElement;
    const bg = getComputedStyle(backdrop).backgroundColor;
    if (halo) {
      const stroke = getComputedStyle(halo).stroke;
      const {width, height} = halo.getBoundingClientRect();
      const envelope = el.querySelector(".envelope rect:last-of-type");
      return {focus: contrast(stroke, bg), width, height, border: envelope && contrast(getComputedStyle(envelope).stroke, bg)};
    }
    return {text: contrast(css.color, bg), border: contrast(css.borderTopColor, bg),
      focus: contrast(css.outlineColor, bg), ring: el.matches(":focus-visible") && css.outlineStyle !== "none" && parseFloat(css.outlineWidth) >= 2,
      width: el.offsetWidth, height: el.offsetHeight};
  });
  const checkEventControl = async (button, label) => {
    const style = await controlContrast(button);
    check(style.ring && style.width >= 24 && style.height >= 24 && style.text >= 4.5 && style.focus >= 3,
      `${label} meets target size and text and focus contrast`, JSON.stringify(style));
  };
  const keyboardDevice = page.getByRole("button", {name: /^router R1[.,]/});
  const simulation = page.getByRole("radio", {name: "Simulation"});
  const realtime = page.getByRole("radio", {name: "Realtime"});
  await tabTo(realtime);
  check(await simulation.getAttribute("tabindex") === "-1" && await realtime.getAttribute("tabindex") === "0", "the mode switch is one tab stop (the checked radio)");
  await page.keyboard.press("ArrowRight");
  check(await simulation.getAttribute("aria-checked") === "true" && await simulation.and(page.locator(":focus")).count() === 1, "ArrowRight switches to Simulation and keeps focus on the mode radio");
  await tabTo(keyboardDevice, "Shift+Tab"); await page.keyboard.press("Enter"); await page.keyboard.press("c");
  const floating = page.getByRole("dialog", {name: "Console: R1", exact: true});
  const floatingInput = floating.getByRole("textbox", {name: "Command", exact: true});
  check(await floatingInput.and(page.locator(":focus")).count() === 1, "C opens and focuses the named floating CLI");
  const forward = page.getByRole("group", {name: "Step through the run"}).getByRole("button", {name: "Forward", exact: true});
  const keyboardCli = async (dialog, input, label) => {
    const complete = dialog.getByRole("button", {name: "Complete", exact: true});
    const hint = dialog.getByText("Type ? for help. Ctrl+Space completes commands.", {exact: true});
    check(await hint.isVisible() && (await input.getAttribute("aria-describedby")) === (await hint.getAttribute("id")) &&
      await input.getAttribute("aria-keyshortcuts") === "Control+Space", `${label}: named command field exposes its visible completion hint`);
    const hintColor = await controlContrast(hint);
    check(hintColor.text >= 4.5, `${label}: hint text meets 4.5:1 contrast`, hintColor.text.toFixed(2));
    const inputColor = await controlContrast(input);
    check(inputColor.ring && inputColor.text >= 4.5 && inputColor.border >= 3 && inputColor.focus >= 3,
      `${label}: input has a visible focus ring and meets text, boundary and focus contrast`, JSON.stringify(inputColor));
    await page.keyboard.type("ena"); await page.keyboard.press("Control+Space");
    check(await input.inputValue() === "enable ", `${label}: Ctrl+Space completes the command`);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("ena"); await page.keyboard.press("Tab");
    check(await input.inputValue() === "enable ", `${label}: Tab completes a unique command`);
    await input.fill("s"); await input.press("Tab");
    check(await input.inputValue() === "s" && await input.evaluate(el => el === document.activeElement), `${label}: ambiguity keeps text and focus`);
    await input.fill(""); await input.press("Tab");
    check(await complete.and(page.locator(":focus")).count() === 1, `${label}: Tab leaves an empty command`);
    const buttonColor = await controlContrast(complete);
    check(buttonColor.width >= 24 && buttonColor.height >= 24 && buttonColor.ring && buttonColor.text >= 4.5 && buttonColor.border >= 3 && buttonColor.focus >= 3,
      `${label}: Complete meets target size, text, boundary and focus contrast`, JSON.stringify(buttonColor));
    await input.fill("ena");
    await complete.focus();
    await page.keyboard.press("Enter");
    check(await input.inputValue() === "enable " && await complete.and(page.locator(":focus")).count() === 1,
      `${label}: Enter on Complete fills the command without submitting it or moving focus`);
    await page.keyboard.press("Shift+Tab");
    check(await input.and(page.locator(":focus")).count() === 1, `${label}: Shift+Tab returns to the command field`);
    await tabTo(forward, "Shift+Tab");
    check(await forward.evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    }), `${label}: the focused Simulation control is visible with the CLI open`);
    const step = await page.evaluate(() => window.studio.S.step);
    await page.keyboard.press("Enter");
    check(await page.evaluate(() => window.studio.S.step) > step, `${label}: keyboard reaches and operates Simulation Forward`);
    await tabTo(input);
    check(await input.inputValue() === "enable ", `${label}: keyboard returns from Simulation with the command intact`);
  };
  await keyboardCli(floating, floatingInput, "floating CLI");
  await page.keyboard.press("Escape");
  check(!(await floating.isVisible()) && await keyboardDevice.and(page.locator(":focus")).count() === 1, "Escape closes the floating CLI and restores focus to its map device");

  const deviceOpener = page.getByRole("button", {name: "Open device", exact: true});
  await tabTo(deviceOpener); await page.keyboard.press("Enter");
  const deviceDialog = page.getByRole("dialog", {name: "R1 device window", exact: true});
  const closeDevice = deviceDialog.getByRole("button", {name: "Close R1", exact: true});
  check(await closeDevice.and(page.locator(":focus")).count() === 1, "Open device moves focus into the named device window");
  const cliTab = deviceDialog.getByRole("tab", {name: "CLI", exact: true});
  const physicalTab = deviceDialog.getByRole("tab", {name: "Physical", exact: true});
  await tabTo(physicalTab);
  check(await cliTab.getAttribute("tabindex") === "-1" && await physicalTab.getAttribute("tabindex") === "0" && await physicalTab.getAttribute("aria-selected") === "true", "device tabs use roving tabindex (one tab stop)");
  await page.keyboard.press("End");
  check(await cliTab.getAttribute("aria-selected") === "true", "End selects the last enabled device tab");
  await page.keyboard.press("Home");
  check(await physicalTab.getAttribute("aria-selected") === "true", "Home selects the first device tab");
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  const tabNames = await deviceDialog.getByRole("tab").allTextContents();
  check(await cliTab.getAttribute("aria-selected") === "true" && await cliTab.and(page.locator(":focus")).count() === 1, "arrow keys move through the device tabs and select", tabNames.join());
  const devPanel = deviceDialog.getByRole("tabpanel");
  check(await devPanel.getAttribute("aria-labelledby") === await cliTab.getAttribute("id") && await cliTab.getAttribute("aria-controls") === await devPanel.getAttribute("id"), "the selected tab and the panel reference each other");
  const deviceInput = deviceDialog.getByRole("tabpanel", {name: "CLI", exact: true}).getByRole("textbox", {name: "CLI command", exact: true});
  await tabTo(deviceInput);
  await keyboardCli(deviceDialog, deviceInput, "device CLI");
  await page.keyboard.press("Escape");
  check(!(await deviceDialog.isVisible()) && await deviceOpener.and(page.locator(":focus")).count() === 1, "Escape closes the device window and restores focus to Open device");
  await page.keyboard.press("Enter"); await page.keyboard.press("Enter");
  check(!(await deviceDialog.isVisible()) && await deviceOpener.and(page.locator(":focus")).count() === 1, "activating Close also restores focus to Open device");
  await tabTo(page.getByRole("radio", {name: "Simulation"}), "Shift+Tab"); await page.keyboard.press("ArrowLeft");
  check(await page.getByRole("radio", {name: "Realtime"}).getAttribute("aria-checked") === "true" && await page.getByRole("radio", {name: "Realtime"}).and(page.locator(":focus")).count() === 1, "ArrowLeft returns to Realtime with focus on the radio");

  // From an empty project, build and cable a network using only the keyboard.
  {
    await tabTo(page.getByRole("button", {name: "New", exact: true}));
    await page.keyboard.press("Enter");
    const editor = page.getByRole("toolbar", {name: "Topology editor"});
    const host = editor.getByRole("button", {name: "+ Host", exact: true});
    const map = page.getByRole("region", {name: "Network map", exact: true});
    const placement = editor.getByRole("status");
    await tabTo(host);
    const paletteStyle = await controlContrast(host);
    check(paletteStyle.width >= 24 && paletteStyle.height >= 24 && paletteStyle.ring && paletteStyle.text >= 4.5 &&
      paletteStyle.border >= 3 && paletteStyle.focus >= 3, "the Host palette button meets target size and contrast", JSON.stringify(paletteStyle));
    check(await host.getAttribute("aria-describedby") === "placement-help" &&
      /place at the next free position/.test(await editor.locator("#placement-help").textContent()), "the Host button exposes its keyboard placement instructions");
    await page.keyboard.press("Enter");
    const pc1 = map.getByRole("button", {name: /^host PC1[.,]/});
    check(await pc1.and(page.locator(":focus-visible")).count() === 1 && await placement.textContent() === "PC1 placed on the map.",
      "Enter places PC1, visibly focuses its named map device and announces it");
    await tabTo(host, "Shift+Tab");
    await page.keyboard.press("Space");
    const pc2 = map.getByRole("button", {name: /^host PC2[.,]/});
    check(await pc2.and(page.locator(":focus-visible")).count() === 1 && await placement.textContent() === "PC2 placed on the map.",
      "Space places PC2, visibly focuses it and announces it");
    const mapFocus = await controlContrast(pc2);
    check(mapFocus.focus >= 3 && mapFocus.width >= 24 && mapFocus.height >= 24, "the focused map device meets target size and focus contrast", JSON.stringify(mapFocus));
    check(await page.evaluate(() => {
      const {PC1, PC2} = window.studio.S.pos;
      return Math.hypot(PC1.x - PC2.x, PC1.y - PC2.y) >= 90;
    }), "keyboard placement leaves free space between the two devices");

    const topologyToggle = page.getByText("Topology devices and ports", {exact: true});
    await tabTo(topologyToggle);
    const toggleStyle = await controlContrast(topologyToggle);
    check(toggleStyle.width >= 24 && toggleStyle.height >= 24 && toggleStyle.ring && toggleStyle.text >= 4.5 &&
      toggleStyle.focus >= 3, "the topology disclosure meets target size and contrast", JSON.stringify(toggleStyle));
    await page.keyboard.press("Space");
    const connectForm = page.getByRole("form", {name: "Connect ports"});
    await connectForm.waitFor();
    const portsOfPc = n => page.getByRole("list", {name: `Ports of ${n}`, exact: true});
    check(await page.getByRole("list", {name: "Topology devices", exact: true}).getByRole("heading", {name: "PC1 (PC)", exact: true}).count() === 1 &&
      /No cable/.test(await portsOfPc("PC1").textContent()), "the topology lists the named device and its uncabled port");
    for (const [label, key] of [["Device A", "p"], ["Port A", "f"], ["Device B", "p"], ["Port B", "f"]]) {
      const choice = connectForm.getByRole("combobox", {name: label, exact: true});
      await tabTo(choice);
      const style = await controlContrast(choice);
      check(style.width >= 24 && style.height >= 24 && style.ring && style.text >= 4.5 && style.border >= 3 && style.focus >= 3,
        `${label} meets target size and contrast`, JSON.stringify(style));
      await page.keyboard.press(key);
      await page.keyboard.press("Tab");
    }
    const connect = connectForm.getByRole("button", {name: "Connect", exact: true});
    await tabTo(connect);
    const connectStyle = await controlContrast(connect);
    check(connectStyle.width >= 24 && connectStyle.height >= 24 && connectStyle.ring && connectStyle.text >= 4.5 &&
      connectStyle.border >= 3 && connectStyle.focus >= 3, "Connect meets target size and contrast", JSON.stringify(connectStyle));
    await page.keyboard.press("Enter");
    const connected = await page.evaluate(() => window.studio.S.spec.links[0]?.slice(0, 2));
    check(connected?.length === 2 && connected[0].startsWith("PC1:") && connected[1].startsWith("PC2:") &&
      await connectForm.getByRole("status").textContent() === `Connected ${connected[0]} to ${connected[1]}.` &&
      (await portsOfPc("PC1").textContent()).includes(`Cable to ${connected[1]} (up)`) &&
      (await portsOfPc("PC2").textContent()).includes(`Cable to ${connected[0]} (up)`),
      "Enter connects the chosen ports, announces the link and lists it at both devices", JSON.stringify(connected));
    check(await connect.and(page.locator(":focus")).count() === 1 && await connect.getAttribute("aria-disabled") === "true" &&
      /No compatible free ports/.test(await connectForm.getByRole("combobox", {name: "Port A", exact: true}).textContent()),
      "Connect keeps focus and the occupied host port is no longer offered");
  }

  await page.goto(BASE + "?cold"); await page.waitForFunction(() => document.body.dataset.ready === "1");   // (the first lab is the one the page opened with: open it cold from the start, not warm and then flagged cold)
  await page.evaluate(() => { window.__oprWarmStart = false; });   // every lab opens COLD (t = 0, devices just powered on), then the check waits for it to come up and run its script
  const indexedStart = new Set(JSON.parse(fs.readFileSync(path.join(root, "examples", "index.json"), "utf8")).labs.filter(l => l.project).map(l => l.id));
  for (const [i, lab] of (await page.evaluate(() => window.studio.S.examples.map(e => e.id))).entries()) {
    if (await page.inputValue("#examples") !== String(i)) await page.selectOption("#examples", String(i));
    await page.waitForFunction(id => window.studio.S.name === id, lab);
    const cold = await page.evaluate(() => { const S = window.studio.S; return {t: S.clock.t, ran: S.sim.actions.length, scheduled: S.sim.scheduled, want: S.actions.length}; });
    check(cold.t === 0 && cold.ran === 0 && cold.scheduled === cold.want, `${lab}: opens at t = 0 with its ${cold.want} scripted action(s) scheduled, none run yet`, JSON.stringify(cold));
    await page.evaluate(() => window.studio.advance(window.studio.S.sim.scriptStart + 150));   // the lab comes up and its script runs on the live network
    check(await page.evaluate(()=>studio.S.past.length === 0), lab+": running the network makes no undo step");
    check(await page.evaluate(()=>studio.S.sim.steps.every(st=>st.notes.every(n=>
      (n.node===st.from || n.node===st.to) && (st.kind!=="bpdu" || !/IPv4|IPv6|ARP|ping/.test(n.detail))))), lab+": each frame carries only its own two ends' work on it");
    const r = await page.evaluate(() => { const S = window.studio.S, names = new Set(S.spec.nodes.map(n => n.name));
      const hidden = x => /-(LAN|AP)$/.test(x) && names.has(x.replace(/-(LAN|AP)$/, "")) && names.has(x.replace(/-(LAN|AP)$/, "") + "-LAN") && names.has(x.replace(/-(LAN|AP)$/, "") + "-AP");   // a home router's switch and radio are not drawn
      const group = x => hidden(x) ? x.replace(/-(LAN|AP)$/, "") : names.has(x + "-LAN") && names.has(x + "-AP") ? x : null; return {
      nodes: document.querySelectorAll("#map .node").length, cables: document.querySelectorAll("#map path.cable").length,
      specNodes: S.spec.nodes.filter(n => !hidden(n.name)).length, specLinks: S.spec.links.filter(l => group(l[0].split(":")[0]) !== group(l[1].split(":")[0]) || !group(l[0].split(":")[0])).length, steps: S.sim.steps.length, actions: document.querySelectorAll("#actions li[data-action]").length,
      wantActions: S.actions.length, errors: document.querySelector("#errors").hidden ? "" : document.querySelector("#errors").textContent}; });
    const blankStart = indexedStart.has(lab);   // the guided CCNA labs start cabled and unconfigured: nothing may be on the wire until the student configures it
    check(r.nodes === r.specNodes && r.cables === r.specLinks && r.actions === r.wantActions && (r.steps > 0 || blankStart) && (!r.errors || ((lab === "cables-lab" || lab === "ensa-09-wan-serial-and-ospf") && /^Warning: The network file has a problem at .*stays down\)$/.test(r.errors))),   // the cables lab deliberately has a wrong cable: a warning, shown
      `${lab}: draws ${r.nodes} devices, ${r.cables} cables, runs ${r.actions} actions`, `${r.steps} frames${r.errors ? "; " + r.errors : ""}`);
    const q = await page.evaluate(() => { const st = window.studio.S.sim.steps; const filt = [...document.querySelectorAll("#filters input[data-kind]")].map(x => x.dataset.kind);
      return {badDesc: st.filter(x => /undefined|NaN|\[object|\?\?/.test(x.desc || "")).map(x => x.desc).slice(0, 2), noDesc: st.filter(x => !x.desc).length,
        noFilter: [...new Set(st.map(x => x.kind))].filter(k => !filt.includes(k))}; });
    await page.evaluate(() => { const st = window.studio; st.goto(st.S.sim.steps.length - 1); for (const nd of st.S.spec.nodes) st.select(nd.name); });   // every device panel at the last frame: a throw lands in "no page errors"
    check(!q.badDesc.length && !q.noDesc && !q.noFilter.length, `${lab}: every frame is described and has a filter`, JSON.stringify(q).slice(0, 200));
    if (shots) { fs.mkdirSync(shots, {recursive: true}); await page.screenshot({path: path.join(shots, `${lab}.png`)}); }
  }

  await page.evaluate(() => { window.__oprWarmStart = true; });
  // NTP, syslog and HTTP frames are named and have their own filter
  await page.goto(BASE + "?lab=services-lab"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  const svc = await page.evaluate(() => { const st = window.studio.S.sim.steps; return {kinds: [...new Set(st.map(x => x.kind))], ntp: st.some(x => x.kind === "ntp" && /\(NTP\)/.test(x.desc)), sys: st.some(x => x.kind === "syslog" && /\(syslog\)/.test(x.desc)),
    filters: [...document.querySelectorAll("#filters input[data-kind]")].map(x => x.dataset.kind)}; });
  check(svc.ntp && svc.sys && ["ntp", "syslog"].every(k => svc.filters.includes(k)), "services-lab: NTP and syslog frames are named and filterable", svc.kinds.join(","));

  // loop with spanning tree: one port blocks at rest
  await page.goto(BASE + "?lab=loop-with-stp"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  check(await page.$$eval(".port-dot.blocking", d => d.length) === 1, "loop-with-stp: one port drawn blocking after convergence");
  check(await page.locator("#storm").count() === 0 && await page.evaluate(() => window.studio.S.an.storm.regime) === "TREE", "loop-with-stp: no storm notice on a loop-free network");

  // STP guards: guard column in the spanning-tree panel
  await page.goto(BASE + "?lab=stp-guards"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.click('#map .node[data-node="SW1"]');
  const guardTxt = await page.textContent("#device");
  check(/guard/.test(guardTxt) && /root guard: blocked/.test(guardTxt) && /BPDU guard: port disabled/.test(guardTxt), "stp-guards: panel shows root guard blocking and BPDU guard disabling a port", guardTxt.replace(/\s+/g, " ").slice(-200));

  // playback: step, reasons, play/pause
  await page.goto(BASE + "?lab=routed-lan-dns"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.click("#step");
  const reason = await page.textContent("#reason");
  check(/PC1:eth0 → SW1:p1/.test(reason) && /who has 10\.0\.0\.1/.test(reason), "step 1: the first frame and the engine's reason", reason.replace(/\s+/g, " ").slice(0, 120));
  check(await page.$$eval("path.cable.active", l => l.length) === 1 && await page.$$eval(".packet-token", c => c.length) === 1, "step 1: the cable lights up and a packet moves");
  await page.click("#step"); await page.click("#back");
  check(await page.evaluate(() => window.studio.S.step) === 0, "step back");
  await page.click("#modeSim");   // Simulation mode auto-plays the captured frames at its own interval (Realtime's play button runs and freezes the network clock)
  await page.fill("#simInterval", "100"); await page.dispatchEvent("#simInterval", "input");
  await page.click("#play"); await page.waitForTimeout(600); await page.click("#play");
  const at = await page.evaluate(() => window.studio.S.step);
  check(at > 2, "play advances and pause stops", `at frame ${at + 1}`);
  await page.waitForTimeout(300);
  check(await page.evaluate(() => window.studio.S.step) === at, "paused stays put");
  await page.click("#modeRealtime");

  // device panel
  await page.evaluate(() => window.studio.goto(window.studio.S.sim.actions[0].last));
  await page.click('#map .node[data-node="R1"]');
  const dev = await page.textContent("#device");
  check(/Routing table/.test(dev) && /10\.1\.0\.0\/24/.test(dev) && /ARP cache/.test(dev) && /10\.0\.0\.10/.test(dev), "router panel: routing table and ARP cache");
  await page.click('#map .node[data-node="SW1"]');
  check(/MAC address table/.test(await page.textContent("#device")) && await page.$$eval("#device table", t => t[0].rows.length) > 1, "switch panel: learned MAC addresses");

  // storm badge + cable cut on the loop
  await page.goto(BASE + "?lab=loop-no-stp"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  check(await page.getAttribute("#storm", "data-regime") === "CIRCULATING" && await page.textContent("#storm") === "Loop: a broadcast keeps circulating", "loop-no-stp: notice says a broadcast keeps circulating", await page.textContent("#storm"));
  const before = await page.evaluate(() => window.studio.S.sim.steps.length);
  await page.click('g.cable-group[data-link="0"] path.cable-hit');   // a click only selects the cable...
  await page.waitForSelector(".cable-card");
  check(await page.evaluate(() => window.studio.S.cut.size) === 0 && await page.evaluate(() => window.studio.S.sim.steps.length) === before, "clicking a cable selects it and unplugs nothing");
  await page.click('.cable-card [data-act="unplug"]');   // ...Unplug on its card cuts it
  await page.waitForFunction(() => window.studio.S.cut.has(0));
  const after = await page.evaluate(() => window.studio.S.sim.steps.length);
  await page.evaluate(() => window.studio.advance(5));
  const later = await page.evaluate(() => window.studio.S.sim.steps.length + window.studio.S.sim.dropped);
  check(await page.locator("#storm").count() === 0 && await page.evaluate(() => window.studio.S.an.storm.regime) === "TREE" && after >= before && later - after - await page.evaluate(() => window.studio.S.sim.dropped) < 200 && await page.$$eval("path.cable.cut", l => l.length) === 1,
    "cutting a ring cable is applied to the running network: the loop ends and the frame count stops growing", `${before} → ${after} frames, +${later - after} in the next 5 s`);
  check((await page.textContent('.cable-card [data-act="unplug"]')) === "Replug", "the info card of an unplugged cable offers Replug");
  await page.click('.cable-card [data-act="unplug"]');
  await page.waitForFunction(() => !window.studio.S.cut.has(0));
  check(await page.getAttribute("#storm", "data-regime") === "CIRCULATING", "plugging it back in brings the loop back");

  // DHCP leases
  await page.goto(BASE + "?lab=dhcp-router"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.evaluate(() => window.studio.goto(window.studio.S.sim.actions[0].last));
  await page.click('#map .node[data-node="DHCP"]');
  check(/DHCP leases/.test(await page.textContent("#device")) && /10\.0\.0\.100/.test(await page.textContent("#device")), "DHCP server panel lists the lease");

  // console: the project's CLI (cli/) per device; config changes re-run the network
  await page.goto(BASE + "?lab=routed-lan-dns"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.dblclick('#map .node[data-node="R1"]');
  check(await page.isVisible('[role=dialog][aria-label="R1 device window"]') && await page.$eval('[aria-label="R1 device window"] [role=tab][aria-selected=true]', t => t.textContent) === "CLI", "double-clicking a router opens its device window on the CLI tab");
  await page.dblclick('#map .node[data-node="PC1"]');
  check(await page.$eval('[aria-label="PC1 device window"] [role=tab][aria-selected=true]', t => t.textContent) === "Desktop", "double-clicking a host opens its device window on the Desktop tab");
  const wins = await page.$$eval(".dw-window", w => w.map(e => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight]; }));
  check(wins.length === 2 && wins.every(w => w[2]) && (wins[0][0] !== wins[1][0] || wins[0][1] !== wins[1][1]), "device windows open on screen and cascade instead of stacking", JSON.stringify(wins));
  await page.click('[aria-label="Close PC1"]'); await page.click('[aria-label="Close R1"]');
  // the console stays reachable: from the device window's CLI tab (above) and from the device panel
  await page.evaluate(() => window.studio.select("R1"));
  await page.click(".open-console");
  check(await page.isVisible("#console") && await page.textContent("#consolePrompt") === "R1>", "the device panel opens the console at R1>");
  const type = async line => { await page.fill("#consoleInput", line); await page.press("#consoleInput", "Enter"); };
  await type("en"); await type("conf t");
  await page.fill("#consoleInput", "interface e"); await page.press("#consoleInput", "Tab");
  check(await page.inputValue("#consoleInput") === "interface e", "ambiguous Tab leaves even the common prefix unchanged");
  await page.fill("#consoleInput", "int eth"); await page.press("#consoleInput", "?");
  check(/eth0/.test(await page.textContent("#consoleOut")) && /eth1/.test(await page.textContent("#consoleOut")), "? lists the interfaces");
  await page.fill("#consoleInput", "interface eth1"); await page.press("#consoleInput", "Enter");
  check(await page.textContent("#consolePrompt") === "R1(config-if)#", "prompt follows the mode", await page.textContent("#consolePrompt"));
  await page.fill("#consoleInput", "shut"); await page.press("#consoleInput", "Control+Space");
  check(await page.inputValue("#consoleInput") === "shutdown ", "Ctrl+Space completes a word");
  await page.press("#consoleInput", "Enter");
  check(await page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", {cancelable:true}))), "unsaved console edits warn before leaving");
  await type("do ping 10.1.0.53");   // the network is live: a ping now shows the effect of the shutdown (the earlier results stay as they were)
  const failed = await page.evaluate(() => window.studio.S.sim.actions.map(a => !!a.result.ok));
  const shutState = await page.evaluate(() => ({spec: window.studio.S.spec.nodes.find(n => n.name === "R1").shutdown, cut: window.studio.S.cut.size, shut: window.studio.S.shut.size}));
  check(await page.$$eval("path.cable.admin", l => l.length) === 1 && await page.$$eval("path.cable.cut", l => l.length) === 0 && await page.$$eval("#map .shutmark", l => l.length) === 1 && failed.at(-1) === false && failed[0] === true && shutState.spec?.join() === "eth1" && shutState.cut === 0 && shutState.shut === 1,
    "shutdown is saved in the spec and drawn as shut down (not unplugged), and the ping fails", JSON.stringify({failed, shutState}));
  await type("no shutdown"); await type("end"); await type("ping 10.1.0.53");
  check(/5 sent, 5 answered/.test(await page.textContent("#consoleOut")) && await page.evaluate(() => window.studio.S.actions.length) === 14,
    "ping from the console succeeds and joins the playback");
  await page.press("#consoleInput", "ArrowUp");
  check(await page.inputValue("#consoleInput") === "ping 10.1.0.53", "↑ recalls history");
  await page.fill("#consoleInput", ""); const coreId = await page.evaluate(() => window.studio.S.console);
  await type("conf t"); await type("hostname CORE");
  check(await page.textContent("#consolePrompt") === "CORE(config)#" && await page.$$eval(`#map .node[data-node="${coreId}"] text.name`, n => n.map(t => t.textContent).join()) === "CORE" &&
    await page.evaluate(id => window.studio.S.spec.nodes.some(n => n.name === id && n.hostname === "CORE"), coreId), "hostname relabels the device on the map and keeps its id");
  await type("ip route 10.9.0.0 255.255.255.0 10.1.0.99"); await type("do show ip route");
  check(/S  10\.9\.0\.0\/24 via 10\.1\.0\.99/.test(await page.textContent("#consoleOut")), "static route added and shown");
  await type("interface eth1"); await type("ip address 10.1.0.0 255.255.255.0"); await type("exit");
  check(/is the network itself, not a host address/.test(await page.textContent("#consoleOut")), "an invalid change is refused with the engine's reason");
  await type("do show ip interface brief | json");
  check(/"address": "10\.0\.0\.1\/24"/.test(await page.textContent("#consoleOut")), "| json prints the show output as JSON");
  await page.evaluate(() => window.studio.goto(window.studio.S.sim.actions[0].last)); await type("do show arp");
  check(/10\.0\.0\.10/.test((await page.textContent("#consoleOut")).split("show arp").pop()), "show arp reads the live tables");
  await page.evaluate(() => window.studio.goto(-1)); await type("do show arp");
  check(/10\.0\.0\.10/.test((await page.textContent("#consoleOut")).split("show arp").pop()), "… and rewinding the frame list does not empty them: the console reads the running network, not a snapshot");
  await page.click("#consoleClose");


  // several consoles in tabs
  await page.evaluate(id => window.studio.openConsole(id), coreId);
  const other = await page.evaluate(id => window.studio.S.spec.nodes.find(n => n.name !== id && n.kind !== "switch").name, coreId);
  await page.evaluate(n => window.studio.openConsole(n), other);
  check(await page.$$eval("#consoleTabs .tab", t => t.length) >= 2 && await page.$eval("#consoleTabs .tab.on", t => t.dataset.tab) === other, "each opened device gets a console tab");
  await page.click(`#consoleTabs .tab[data-tab="${coreId}"] span`);
  check(/^CORE/.test(await page.textContent("#consolePrompt")) && /hostname CORE/.test(await page.textContent("#consoleOut")), "clicking a tab switches to that console and keeps its history");
  await page.locator(`#consoleTabs [data-tab="${coreId}"] [role=tab]`).focus();
  await page.keyboard.press("ArrowRight");
  const otherTab = page.locator(`#consoleTabs [data-tab="${other}"] [role=tab]`);
  check(await otherTab.getAttribute("aria-selected") === "true" && await otherTab.getAttribute("tabindex") === "0" && await otherTab.and(page.locator(":focus")).count() === 1 &&
    await page.locator(`#consoleTabs [data-tab="${coreId}"] [role=tab]`).getAttribute("tabindex") === "-1", "ArrowRight in the console tab strip selects the next console and keeps focus on the tab");
  check(await page.locator("#consoleOut").getAttribute("aria-labelledby") === await otherTab.getAttribute("id") && await otherTab.getAttribute("aria-controls") === "consoleOut", "the console output is the tab panel of the selected console");
  await page.keyboard.press("Home");
  check(await page.evaluate(() => window.studio.S.console) === coreId, "Home selects the first console tab");
  await type("conf t"); await type("hostname EDGE");
  check(await page.$$eval(`#consoleTabs .tab[data-tab="${coreId}"]`, t => t.length) === 1 && await page.$$eval(`#map .node[data-node="${coreId}"] text.name`, n => n.map(t => t.textContent).join()) === "EDGE", "configuring in a tab relabels the device; the tab and the cables keep its id");
  await page.getByRole("button", {name: `Close console ${other}`, exact: true}).click();
  check(await page.$$eval("#consoleTabs .tab", t => t.length) === 1 && await page.isVisible("#console"), "closing a tab leaves the others open");
  await page.getByRole("button", {name: `Close console ${coreId}`, exact: true}).click();
  check(!(await page.isVisible("#console")), "closing the last tab closes the console window");
  await page.goto(BASE + "?lab=device-security"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.evaluate(() => window.studio.openConsole("SW1"));
  for (const command of ["enable", "conf t", "banner motd ^Training sign-in^", "enable secret elevate-lab",
    "username student secret remote-lab", "line console 0", "password console-lab", "login", "exit",
    "ip domain-name lab.test", "crypto key generate rsa", "ip ssh version 2", "line vty 0 4", "login local",
    "transport input ssh", "end", "write", "conf t", "banner motd ^Unsaved banner^", "end", "reload"]) await type(command);
  check((await page.textContent("#consolePrompt")).trim() === "Save? [yes/no]:" && /System configuration has been modified/.test(await page.textContent("#consoleOut")), "reload offers to save changed settings in the console");
  await type("no");
  check((await page.textContent("#consolePrompt")).trim() === "Proceed with reload? [confirm]", "reload then asks to confirm");
  await type("");
  check(await page.getAttribute("#consoleInput", "type") === "password" &&
    (await page.textContent("#consolePrompt")).trim() === "Password:" &&
    /Reloaded SW1.\nTraining sign-in/.test(await page.textContent("#consoleOut")), "reload restores the saved banner and masks console sign-in");
  await page.getByRole("button", {name: "Close console SW1", exact: true}).click();
  await page.evaluate(() => window.studio.openConsole("SW1"));
  await type("console-lab"); await type("enable"); await type("elevate-lab");
  check(await page.textContent("#consolePrompt") === "SW1#" &&
    !/console-lab|elevate-lab/.test(await page.textContent("#consoleOut")), "console and enable passwords stay out of the transcript");
  await page.evaluate(() => window.studio.openConsole("PC1"));
  await type("ssh -l student 192.0.2.2");
  check(await page.getAttribute("#consoleInput", "type") === "password", "SSH prompts for a masked password");
  await type("remote-lab");
  check(await page.textContent("#consolePrompt") === "SW1>" &&
    !/remote-lab/.test(await page.textContent("#consoleOut")) &&
    await page.evaluate(() => window.studio.S.sim.steps.some(s => s.frame.ip?.tcp?.dport === 22 && Array.isArray(s.frame.ip.tcp.data))),
    "SSH opens the remote CLI after TCP carries opaque bytes");
  await type("exit");
  check(await page.textContent("#consolePrompt") === "PC1>", "exiting the remote CLI returns to the originating console");
  await page.evaluate(() => window.studio.openConsole("SW1"));
  await type("enable"); await type("elevate-lab");
  await type("terminal length 5"); await type("show running-config");
  check((await page.textContent("#consolePrompt")).trim() === "--More--" && !/\nend\n/.test(await page.textContent("#consoleOut")), "terminal length pages a long console output with --More--");
  await type(""); await type("q");
  check((await page.textContent("#consolePrompt")).trim() === "SW1#", "q ends the paged output");
  await type("terminal length 0");

  // topology editor: build a small network from the palette, validate, edit, delete
  await page.evaluate(() => window.studio.load({version: 1, name: "Empty", nodes: [], links: []}));
  placedCount = 0;
  await page.click("#newBlank");
  check(await page.evaluate(() => window.studio.S.spec.nodes.length === 0 && window.studio.S.spec.links.length === 0) && /Blank project/.test(await page.textContent("#toolHint")), "New starts an empty project in one click");
  await page.click('[data-add="router"]'); await page.keyboard.press("Escape");
  check(await page.evaluate(() => window.studio.S.tool === "select" && !window.studio.S.placing) && await page.$$eval("#map .node", n => n.length) === 0, "choosing a device places nothing until the map is clicked; Esc cancels");
  await page.click('[data-add="router"]');
  check(/Click the map where the router goes/.test(await page.textContent("#toolHint")), "the hint says to click the map");
  await page.click("#map", {position: {x: 150, y: 80}});
  const pos1 = await page.evaluate(() => window.studio.S.pos.R1);
  check(await page.$$eval("#map .node", n => n.length) === 1 && pos1 && pos1.x < 450 && pos1.y < 280 && await page.evaluate(() => window.studio.S.tool) === "select", "a click on the map places the device there (up and left of the default spot) and returns to Select", JSON.stringify(pos1));
  await page.evaluate(() => window.studio.load({version: 1, name: "Empty", nodes: [], links: []})); placedCount = 0;
  await addDev("switch"); await addDev("host"); await addDev("host");
  check(await page.$$eval("#map .node", n => n.length) === 3, "palette adds a switch and two hosts");
  check(/PC2 starts at factory defaults/.test(await page.textContent("#toolHint")) &&
    await page.evaluate(() => window.studio.S.spec.nodes[2].ifaces.FastEthernet0 === "dhcp"),
    "the palette explains factory defaults and the PC starts in DHCP mode before cabling");
  await page.click('[data-cable="auto"]');
  await page.dispatchEvent('#map .node[data-node="PC1"]', "pointerdown"); await page.dispatchEvent('#map .node[data-node="SW1"]', "pointerdown");
  await page.dispatchEvent('#map .node[data-node="PC2"]', "pointerdown"); await page.dispatchEvent('#map .node[data-node="SW1"]', "pointerdown");
  check(await page.evaluate(() => JSON.stringify(window.studio.S.spec.links)) === '[["PC1:FastEthernet0","SW1:FastEthernet0/1"],["PC2:FastEthernet0","SW1:FastEthernet0/2"]]', "Auto cabling joins two model devices (S2960 and PC, the palette's defaults) on the next free ports");
  await page.click('[data-tool="select"]'); await page.evaluate(() => window.studio.select("PC1"));
  await page.fill('[data-f=addr][data-iface=FastEthernet0]', "10.0.0.1/24"); await page.press('[data-f=addr][data-iface=FastEthernet0]', "Enter");
  await page.evaluate(() => window.studio.select("PC2"));
  await page.fill('[data-f=addr][data-iface=FastEthernet0]', "10.0.0.2/24"); await page.press('[data-f=addr][data-iface=FastEthernet0]', "Enter");
  check(await page.evaluate(() => window.studio.S.spec.nodes[2].ifaces.FastEthernet0) === "10.0.0.2/24", "interface address edited in the form");
  await page.fill('[data-f=addr][data-iface=FastEthernet0]', "banana"); await page.press('[data-f=addr][data-iface=FastEthernet0]', "Enter");
  check(/not an address/.test(await page.textContent("#errors")) && await page.evaluate(() => window.studio.S.spec.nodes[2].ifaces.FastEthernet0) === "10.0.0.2/24", "an invalid address is refused with the validator's message");
  await page.evaluate(() => window.studio.select("SW1"));
  await page.fill('[data-f=vlan][data-port="FastEthernet0/1"]', "10"); await page.press('[data-f=vlan][data-port="FastEthernet0/1"]', "Enter");
  check(await page.evaluate(() => JSON.stringify(window.studio.S.spec.nodes[0].vlans)) === '{"FastEthernet0/1":{"access":10}}', "switch port VLAN edited in the form");
  await page.fill('[data-f=name]', "CORE"); await page.press('[data-f=name]', "Enter");
  check(await page.evaluate(() => window.studio.S.spec.links[0][1]) === "CORE:FastEthernet0/1", "renaming a device renames its cable ends");
  await page.evaluate(() => window.studio.S.actions = []);
  check(await page.evaluate(() => { const S = window.studio.S; return window.studio.edit({...S.spec, nodes: S.spec.nodes.map(n => ({...n}))}); }), "edit accepts a valid spec");
  await page.click('[data-tool="delete"]');
  await page.dispatchEvent('#map .cable-hit >> nth=0', "click");
  check(await page.evaluate(() => window.studio.S.spec.links.length) === 1, "delete tool removes a cable");
  await page.dispatchEvent('#map .node[data-node="PC2"]', "pointerdown");
  check(await page.evaluate(() => window.studio.S.spec.nodes.length + "/" + window.studio.S.spec.links.length) === "2/0", "delete tool removes a device and its cables");
  await page.click('[data-tool="select"]');
  // cable palette, port picker, cable selection (no surprise rewiring)
  const net = {version: 1, name: "Cables", nodes: [{name: "SW1", kind: "switch"}, {name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24"}},
    {name: "PC1", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}, {name: "PC2", kind: "host", ifaces: {eth0: "10.0.0.3/24"}}], links: [["PC2:eth0", "SW1:p1"]]};
  await page.evaluate(n => window.studio.load(n), net);
  const links = () => page.evaluate(() => JSON.stringify(window.studio.S.spec.links));
  check(await page.$$eval("#tools [data-cable]", b => b.map(x => x.dataset.cable).join()) === "auto,straight,crossover,fiber,serial,console" && await page.$$eval("#tools .cable-btn img", i => i.length) === 6, "the palette offers Auto, Straight, Crossover, Fiber, Serial and Console, each with an icon");
  await page.click('[data-cable="straight"]');
  check(await page.evaluate(() => window.studio.S.tool + "/" + window.studio.S.cableType) === "cable/straight" && await page.$$eval("#map.cabling", m => m.length) === 1, "choosing Straight enters cable mode");
  await page.keyboard.press("Escape");
  check(await page.evaluate(() => window.studio.S.tool) === "select" && await page.$$eval(".cable-btn.on", b => b.length) === 0, "Esc cancels cable mode");
  await page.click('[data-cable="straight"]');
  await page.click('#map .node[data-node="PC1"]');
  await page.waitForSelector(".portpick");
  check(await page.$$eval(".portpick [role=menuitem][data-port]", r => r.map(x => x.dataset.port).join()) === "eth0", "the picker lists every port of a PC");
  await page.click('.portpick [data-port="eth0"]');
  check(await page.$$eval(".portpick", p => p.length) === 0 && await page.evaluate(() => JSON.stringify(window.studio.S.pending)) === '{"node":"PC1","port":"eth0"}', "picking the first port starts the cable");
  await page.mouse.move(600, 300); await page.mouse.move(640, 320);
  check(await page.$$eval("#map .rubber-line", l => l.length) === 1, "a rubber-band line follows the mouse from the first port");
  await page.click('#map .node[data-node="SW1"]');
  await page.waitForSelector(".portpick");
  const sw = await page.$$eval(".portpick [data-port]", r => r.map(x => [x.dataset.port, x.getAttribute("aria-disabled"), x.dataset.peer || ""]));
  check(sw.length >= 8 && sw[0].join("|") === "p1|true|PC2:eth0" && sw[1][1] === null && await page.$$eval(".portpick .pp-row.add", a => a.length) === 1, "a switch picker lists p1-p8 (the used one greyed with its peer) and an add-port row", JSON.stringify(sw.slice(0, 2)));
  check(/PC2:eth0/.test(await page.textContent('.portpick [data-port="p1"]')), "a used port shows what it connects to");
  await page.click('.portpick [data-port="p3"]');
  check(await links() === '[["PC2:eth0","SW1:p1"],["PC1:eth0","SW1:p3",1,{"cable":"straight"}]]', "Straight, picked from both pickers: the exact ports and cable: straight in the spec", await links());
  check(await page.evaluate(() => window.studio.S.tool) === "cable" && await page.evaluate(() => window.studio.S.pending) === null, "cable mode stays on for the next cable, with nothing pending");
  // wrong media: a fiber cable cannot take copper ports
  await page.click('[data-cable="fiber"]'); await page.click('#map .node[data-node="R1"]'); await page.waitForSelector(".portpick");
  check(await page.getAttribute('.portpick [data-port="eth0"]', "aria-disabled") === "true" && /copper/.test(await page.getAttribute('.portpick [data-port="eth0"]', "title")) && /Add fiber interface/.test(await page.textContent(".portpick .pp-row.add")),
    "a copper port is disabled for a fiber cable (with a tooltip) and there is an add-fiber-port row");
  await page.keyboard.press("Escape");
  check(await page.$$eval(".portpick", p => p.length) === 0 && await page.evaluate(() => window.studio.S.tool) === "cable", "Esc closes an open picker first");
  await page.keyboard.press("Escape");
  check(await page.evaluate(() => window.studio.S.tool) === "select", "… and a second Esc leaves cable mode");
  // clicking a cable selects it: nothing is unplugged, nothing moves
  const snap = await links();
  await page.click('g.cable-group[data-link="1"] path.cable-hit');
  await page.waitForSelector(".cable-card");
  check(await page.evaluate(() => window.studio.S.cut.size) === 0 && await links() === snap && await page.$$eval(".cable-group.selected", g => g.length) === 1 && /PC1:eth0/.test(await page.textContent(".cable-card")) && /Straight-through/.test(await page.textContent(".cable-card")),
    "clicking a cable selects it and shows its card (ends, type, state) without unplugging it");
  check(await page.$$eval(".cable-card [data-act]", b => b.map(x => x.dataset.act).join()) === "unplug,change,delete", "the card has Unplug, Change cable type and Delete");
  await page.click('.cable-card [data-act="unplug"]');
  check(await page.evaluate(() => [...window.studio.S.cut].join()) === "1" && await page.$$eval("path.cable.cut", c => c.length) === 1 && await links() === snap, "Unplug on the card cuts the cable (and nothing else changes)");
  await page.click('.cable-card [data-act="unplug"]');
  await page.click('.cable-card [data-act="change"]'); await page.click('.cable-card [data-type="crossover"]');
  check(await links() === '[["PC2:eth0","SW1:p1"],["PC1:eth0","SW1:p3",1,{"cable":"crossover"}]]', "Change cable type rewrites only that cable's type");
  await page.click('.cable-card [data-act="change"]');
  check(await page.getAttribute('.cable-card [data-type="fiber"]', "aria-disabled") === "true", "Change cable type disables a type the ports can't take");
  await page.click('.cable-card .cc-x'); check(await page.$$eval(".cable-card", c => c.length) === 0, "the card closes");
  // no surprise rewiring: dragging a device and adding cables leave other cables alone; parallel cables don't jump
  const keep = await links();
  const pb = await (await page.$('#map .node[data-node="PC1"]')).boundingBox();
  await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2); await page.mouse.down(); await page.mouse.move(pb.x + 90, pb.y + 60, {steps: 5}); await page.mouse.up();
  check(await links() === keep, "dragging a device changes no cable and no port");
  await page.click('[data-cable="auto"]');
  const dOf = i => page.getAttribute(`g.cable-group[data-link="${i}"] path.cable`, "d");
  for (const _ of [0, 1]) { await page.click('#map .node[data-node="R1"]'); await page.click('#map .node[data-node="SW1"]'); }
  const d3 = await dOf(3);
  await page.click('#map .node[data-node="R1"]'); await page.click('#map .node[data-node="SW1"]');
  check(await dOf(3) === d3 && await dOf(2) !== d3, "a new parallel cable does not move the ones already drawn", `${await page.evaluate(() => window.studio.S.spec.links.length)} links`);
  check((await links()).startsWith(keep.slice(0, -1)) && await page.evaluate(() => window.studio.S.spec.links.slice(2).map(l => l.length).join()) === "2,2,2", "Auto leaves the cable out of the spec and picks the next free ports without touching the rest");
  await page.keyboard.press("Escape");
  // serial: pick the DCE end and optionally set its clock rate
  await page.evaluate(() => window.studio.load({version: 1, name: "WAN", nodes: [{name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24"}}, {name: "R2", kind: "router", ifaces: {eth0: "10.0.1.1/24"}}], links: []}));
  await page.click('[data-cable="serial"]'); await page.click('#map .node[data-node="R1"]');
  check(await page.getAttribute('.portpick [data-port="eth0"]', "aria-disabled") === "true" && /Add serial interface/.test(await page.textContent(".portpick .pp-row.add")), "a serial cable disables a router's copper port and offers a new serial one");
  await page.click(".portpick .pp-row.add"); await page.click('#map .node[data-node="R2"]'); await page.click(".portpick .pp-row.add");
  await page.waitForSelector(".serial-ask");
  check(await page.$eval('.serial-ask input[value="a"]', r => r.checked), "the serial question defaults the DCE to the first end clicked");
  check(await page.inputValue('.serial-ask input[name="clock"]') === "", "the serial question starts with no clock rate");
  await page.click('.serial-ask input[value="b"]'); await page.fill('.serial-ask input[name="clock"]', "128000"); await page.click('.serial-ask [data-act="connect"]');
  const wan = await page.evaluate(() => window.studio.S.spec);
  check(JSON.stringify(wan.links) === '[["R1:s0/0/0","R2:s0/0/0",1,{"cable":"serial","dce":"R2:s0/0/0"}]]' &&
    wan.nodes[1].clockRate["s0/0/0"] === 128000 && !wan.nodes[0].clockRate &&
    wan.nodes.every(n => n.media["s0/0/0"] === "serial" && n.ifaces["s0/0/0"] === null && n.shutdown.includes("s0/0/0")) &&
    await page.evaluate(() => !window.studio.S.errors.length && !window.studio.S.an.links[0].up),
    "a serial cable records its DCE and the entered clock rate while leaving new interfaces shut down and unaddressed", JSON.stringify(wan.links));
  check(await page.$$eval("path.cable.t-serial", p => p.length) === 1 && await page.$$eval(".shutmark", p => p.length) === 1, "a serial cable is drawn red; with its ports shut down it shows the shut-down mark instead of the zig-zag");
  await page.click('#map .node[data-node="R1"]'); await page.click(".portpick .pp-row.add");
  await page.click('#map .node[data-node="R2"]'); await page.click(".portpick .pp-row.add");
  check(await page.inputValue('.serial-ask input[name="clock"]') === "", "a later serial dialog clears the previously entered rate");
  await page.click('.serial-ask [data-act="connect"]');
  check(await page.evaluate(() => {
    const {spec, an} = window.studio.S;
    return spec.links[1]?.[3]?.dce === "R1:s0/0/1" && !spec.nodes[0].clockRate && !an.links[1].up;
  }), "a blank rate attaches a down serial cable without configuring a clock");
  await page.evaluate(() => { window.studio.changeCable(1, "auto"); window.studio.changeCable(1, "serial"); });
  check(await page.evaluate(() => window.studio.S.spec.links[1][3].cable === "serial" && !window.studio.S.spec.nodes[0].clockRate),
    "changing the cable type back to serial leaves its clock unset");
  await page.keyboard.press("Escape");
  // console cables and the Terminal tool
  await page.evaluate(() => window.studio.load({version: 1, name: "Console", nodes: [{name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24"}}, {name: "PC1", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}, {name: "PC2", kind: "host", ifaces: {eth0: "10.0.0.3/24"}}], links: []}));
  await page.click('[data-cable="console"]'); await page.click('#map .node[data-node="PC1"]'); await page.click('#map .node[data-node="R1"]');
  check(await page.evaluate(() => JSON.stringify(window.studio.S.spec.consoles)) === '[["PC1","R1"]]' && await page.$$eval("path.cable-console", p => p.length) === 1 && await page.evaluate(() => window.studio.S.spec.links.length) === 0, "a console cable goes into consoles, drawn as a console line, and is not a link");
  await page.keyboard.press("Escape");
  const winOf = async name => { await page.evaluate(n => window.studio.openDeviceWindow(n, "Desktop"), name); return page.getByRole("dialog", {name: name + " device window"}); };
  const pc = await winOf("PC1");
  check(await pc.getByRole("button", {name: "Terminal"}).getAttribute("aria-disabled") === null, "a PC with a console cable has an enabled Terminal tool");
  await pc.getByRole("button", {name: "Terminal"}).click();
  const tm = pc.locator(".dw-terminal", {hasText: "Console cable to R1"});
  check(/R1>/.test(await tm.locator("b").innerText()), "the Terminal opens the target device's CLI");
  await pc.getByRole("tab", {name: "Physical"}).click();
  check(/Console cable/.test(await pc.innerText()), "the Physical tab shows the console cable");
  await pc.getByRole("button", {name: "Close PC1"}).click();
  const pc2 = await winOf("PC2");
  check(await pc2.getByRole("button", {name: "Terminal"}).getAttribute("aria-disabled") === "true" && /console cable/.test(await pc2.getByRole("button", {name: "Terminal"}).getAttribute("title")), "Terminal is disabled with a tooltip when the PC has no console cable");
  await pc2.getByRole("button", {name: "Close PC2"}).click();
  await page.goto(BASE + "?lab=wifi-wpa2"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.evaluate(() => window.studio.advance(4));
  const guest = await winOf("Guest");
  await guest.getByRole("button", {name: "Wireless", exact: true}).click();
  check(await guest.getByRole("status").filter({hasText: "Wrong passphrase"}).count() === 1 &&
    await guest.getByRole("button", {name: "Classroom Wi-Fi", exact: true}).count() === 1, "Wireless lists the network and explains a wrong passphrase");
  await guest.getByLabel("Passphrase").fill("classroom-26");
  await guest.getByRole("button", {name: "Connect", exact: true}).click();
  await page.evaluate(() => window.studio.advance(0.25));
  check(await guest.getByRole("status").filter({hasText: "Connected"}).count() === 1 &&
    await page.locator("#map .wireless-link:not(.down)").count() === 2, "Guest can join from the Wireless tool and both links show as connected");
  await guest.getByRole("button", {name: "Close Guest"}).click();
  await page.evaluate(() => window.studio.select("AP1"));
  check(await page.locator("#map .wireless-range").count() === 1, "The map shows range for the selected AP");
  await page.evaluate(() => window.studio.moveNode("Guest", {x: 750, y: 490}));
  check(await page.locator('#map .wireless-link.down[aria-label*="Guest"]').count() === 1, "Moving Guest out of range changes the link state");
  await page.goto(BASE + "?lab=srwe-15-wireless-lan"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  check(await page.evaluate(() => { const p = window.studio.S.pos; return Math.hypot(p.AP1.x - p.LT1.x, p.AP1.y - p.LT1.y) / 4 < 40; }), "the wireless CCNA lab opens with the laptop inside the access point's range");
  await page.goto(BASE + "?lab=ap-on-vlan"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.evaluate(() => window.studio.advance(8));
  check(await page.locator("#map .wireless-link:not(.down)").count() === 1 && await page.evaluate(() => (window.studio.liveNetwork().nodes.get("Laptop").ifaces.Wlan0.ip || "").startsWith("10.0.20.")), "AP on a VLAN: Laptop joins Staff and gets a VLAN 20 address");
  await page.goto(BASE); await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.click('[data-add="homerouter"]');
  check(await page.evaluate(() => ["WRT1", "WRT1-LAN", "WRT1-AP"].every(n => window.studio.S.spec.nodes.some(x => x.name === n)) && window.studio.S.spec.links.length >= 2), "+ Home router adds a router, a LAN switch and an access point");
  await page.evaluate(() => window.studio.openDeviceWindow("WRT1", "Setup"));
  const wrt = page.getByRole("dialog", {name: "WRT1 device window"});
  await wrt.getByLabel("Network name (SSID)").fill("Flat 2"); await wrt.getByLabel("Security").selectOption("wpa2"); await wrt.getByLabel("Passphrase").fill("flat-two-wifi");
  await wrt.getByLabel("Router address and prefix").fill("10.5.5.1/24"); await wrt.getByLabel("First address").fill("10.5.5.50"); await wrt.getByLabel("Last address").fill("10.5.5.80");
  await wrt.getByRole("button", {name: "Save settings"}).click();
  check(await wrt.getByRole("status").filter({hasText: "Settings saved"}).count() === 1 && await page.evaluate(() => { const n = window.studio.S.spec.nodes; return n.find(x => x.name === "WRT1-AP").wlan.ssid === "Flat 2" && n.find(x => x.name === "WRT1").ifaces["GigabitEthernet0/1"] === "10.5.5.1/24"; }), "the home router Setup page changes the LAN address, DHCP range and wireless network");
  await wrt.getByLabel("First address").fill("192.168.9.50"); await wrt.getByRole("button", {name: "Save settings"}).click();
  check(await wrt.getByRole("alert").count() === 1, "a DHCP range outside the LAN is refused with a message");
  // the router's MQTT broker is on its Setup page too, and saving the other settings keeps it
  const brokerOf = () => page.evaluate(() => window.studio.S.spec.nodes.find(x => x.name === "WRT1").services?.mqtt ?? null);
  const turnOn = wrt.getByRole("button", {name: "Turn on the broker"});
  check(await turnOn.count() === 1, "the home router Setup page offers the MQTT broker");
  if (await turnOn.count()) {
    await turnOn.click();
    const users = wrt.getByRole("form", {name: "Add a user"});
    await users.getByLabel("User name").fill("lamp"); await users.getByLabel("Password").fill("Zz9-hidden"); await users.getByRole("button", {name: "Save user"}).click();
    await wrt.getByLabel("First address").fill("10.5.5.50"); await wrt.getByRole("button", {name: "Save settings"}).click();
    check((await brokerOf())?.users?.lamp === "Zz9-hidden", "a broker and its user added on the home router stay when the other settings are saved", JSON.stringify(await brokerOf()));
    check(/mqtt user lamp ••••/.test(await wrt.innerText()) && !/Zz9-hidden/.test(await wrt.innerText()), "the commands shown for the broker hide the password");
    await wrt.getByRole("button", {name: "Turn off the broker"}).click();
    check(await brokerOf() === null, "the home router's broker can be turned off");
  }
  await page.goto(BASE + "?lab=home-wireless-router"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.evaluate(() => window.studio.advance(8));
  check(await page.locator('#map .node[data-node="WRT1-LAN"], #map .node[data-node="WRT1-AP"]').count() === 0 && await page.locator('#map .node[data-node="WRT1"]').count() === 1, "a home router is one device on the map");
  const separated = await page.evaluate(() => {
    const port = [...document.querySelectorAll("#map .port-tag")].find(tag => tag.textContent === "LAN1");
    const address = document.querySelector('#map [data-node="WRT1"] .sub');
    const a = address?.getBoundingClientRect(), b = port?.getBoundingClientRect();
    return address?.textContent === "dhcp +1" && a && b &&
      (a.bottom < b.top || b.bottom < a.top || a.left > b.right || b.left > a.right);
  });
  check(separated, "LAN1 and the home router address caption do not overlap");
  await page.evaluate(() => window.studio.openDeviceWindow("WRT1", "Physical"));
  const home = page.getByRole("dialog", {name: "WRT1 device window"});
  check(await home.getByRole("tab").allInnerTexts().then(t => t.join() === "Physical,Setup,CLI") && await home.getByRole("button", {name: /^LAN1: /}).count() === 1 && await home.getByRole("button", {name: /^Internet: connected/}).count() === 1 && /1 station connected/.test(await home.innerText()), "the home router window shows Internet, LAN1 to LAN4 and the radio on one front panel");
  check(/Home wireless router/i.test(await home.locator(".dw-title").innerText()) &&
    await home.locator('.dw-title [data-icon="wrt"]').count() === 1, "the home router window identifies the model and uses the home router icon");
  await home.getByRole("button", {name: "Close WRT1"}).click();
  // new wireless devices from the palette, and the access point's settings tab
  await page.goto(BASE); await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.evaluate(() => window.studio.newBlankProject());
  await page.selectOption('select[data-model="host"]', "AP"); await page.click('[data-add="host"]'); await page.click("#map", {position: {x: 300, y: 200}});
  await page.selectOption('select[data-model="host"]', "WLAPTOP"); await page.click('[data-add="host"]'); await page.click("#map", {position: {x: 380, y: 260}});
  const newAp = await page.evaluate(() => window.studio.S.spec.nodes.find(n => n.model === "AP")), newSta = await page.evaluate(() => window.studio.S.spec.nodes.find(n => n.model === "WLAPTOP"));
  check(newAp?.wlan?.security === "open" && newSta?.wifi && newSta.ifaces?.Wlan0 === "dhcp", "the Host model menu adds an access point with an open SSID and a wireless laptop on DHCP", JSON.stringify([newAp, newSta]));
  await page.evaluate(n => window.studio.openDeviceWindow(n, "Physical"), newAp.name);
  const apPhys = page.getByRole("dialog", {name: newAp.name + " device window"});
  check(await apPhys.getByRole("group", {name: /front panel/}).count() === 1 && /No power\./.test(await apPhys.innerText()) && /Radio: off/.test(await apPhys.innerText()) &&
    await page.locator(`#map .node.unpowered[data-node="${newAp.name}"]`).count() === 1, "a newly placed access point with no cable and no supply of its own says it has no power");
  await apPhys.getByLabel("Own power supply plugged in").check();
  check(await apPhys.getByRole("group", {name: /front panel/}).count() === 1 && /Radio: .*0 stations connected/.test(await apPhys.innerText()), "an access point's Physical tab shows its Ethernet socket and a radio light with the station count");
  check(await apPhys.locator('.dw-title [data-icon="ap"]').count() === 1 &&
    (await apPhys.getByRole("tab").allInnerTexts()).join() === "Physical,Wireless,CLI", "the access point uses its own icon and only offers Physical, Wireless, and CLI");
  await page.evaluate(n => window.studio.openDeviceWindow(n, "Wireless"), newAp.name);
  const apWin = page.getByRole("dialog", {name: newAp.name + " device window"});
  await apWin.getByLabel("SSID").fill("Office"); await apWin.getByLabel("Channel").selectOption("11");
  await apWin.getByLabel("Security").selectOption("wpa2"); await apWin.getByLabel("Passphrase").fill("office-pass-1"); await apWin.getByLabel("VLAN").fill("20");
  await apWin.getByRole("button", {name: "Apply", exact: true}).click();
  const apSpec = await page.evaluate(n => window.studio.S.spec.nodes.find(x => x.name === n).wlan, newAp.name);
  check(JSON.stringify(apSpec) === JSON.stringify({ssid: "Office", channel: 11, security: {wpa2psk: "office-pass-1"}, vlan: 20}), "the access point's Wireless tab sets SSID, channel, WPA2 passphrase and VLAN", JSON.stringify(apSpec));
  await apWin.getByLabel("Passphrase").fill("short"); await apWin.getByRole("button", {name: "Apply", exact: true}).click();
  check(await page.evaluate(n => window.studio.S.spec.nodes.find(x => x.name === n).wlan.security.wpa2psk, newAp.name) === "office-pass-1", "a passphrase that is too short is not applied");
  await page.goto(BASE + "?lab=wlc-join"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.evaluate(() => window.studio.advance(1));
  await page.locator('#map [data-node="LAP1"] .device-icon').dblclick();
  const lapWin = page.getByRole("dialog", {name: "LAP1 device window"});
  check(await lapWin.getByRole("status").innerText() === "Joined", "the lightweight AP joins and opens on the Controller tab");
  await lapWin.getByLabel("Controller IPv4 address").fill("10.55.0.9");
  await lapWin.getByRole("button", {name: "Apply"}).click();
  check(await lapWin.getByRole("status").innerText() === "Looking for controller", "the AP searches for a new controller after its address changes");
  await lapWin.getByLabel("Controller IPv4 address").fill("10.55.0.2");
  await lapWin.getByRole("button", {name: "Apply"}).click();
  await page.evaluate(() => window.studio.advance(1));
  check(await lapWin.getByRole("status").innerText() === "Joined", "the AP rejoins after restoring the correct controller address");
  await lapWin.getByRole("button", {name: "Close LAP1"}).click();
  await page.locator('#map [data-node="WLC1"] .device-icon').dblclick();
  const controller = page.getByRole("dialog", {name: "WLC1 device window"});
  await controller.getByLabel("SSID", {exact: true}).fill("Guest");
  await controller.getByLabel("VLAN", {exact: true}).fill("30");
  await controller.getByRole("button", {name: "Add WLAN"}).click();
  check(await controller.getByRole("row").filter({hasText: /Guest.*Open.*30.*Enabled/}).count() === 1 &&
    await page.evaluate(() => window.studio.liveNetwork().wireless.aps().some(ap => ap.node === "LAP1" && ap.ssid === "Guest" && ap.vlan === 30)),
    "the controller page applies the WLAN VLAN to the joined AP");
  await controller.getByLabel("Enabled", {exact: true}).uncheck();
  await controller.getByRole("button", {name: "Save WLAN"}).click();
  check(await controller.getByRole("row").filter({hasText: /Guest.*Disabled/}).count() === 1 &&
    await page.evaluate(() => window.studio.liveNetwork().wireless.aps().length === 0), "disabling a WLAN from the page stops its BSS");
  await controller.getByRole("button", {name: "Close WLC1"}).click();
  check(await page.locator("#device").getByText("Lightweight access points", {exact: true}).count() === 1,
    "the device inspector shows the controller's access points");
  await page.goto(BASE); await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.evaluate(() => window.studio.newBlankProject());
  await page.selectOption('select[data-model="host"]', "LAP");
  await page.click('[data-add="host"]'); await page.click("#map", {position: {x: 245, y: 220}});
  await page.selectOption('select[data-model="server"]', "WLC");
  await page.click('[data-add="server"]'); await page.click("#map", {position: {x: 420, y: 220}});
  check(await page.locator('#map [data-node="LAP1"] [data-icon="ap"]').count() === 1 &&
    await page.locator('#map [data-node="WLC1"] [data-icon="wlc"]').count() === 1,
    "the Host and Server model menus place a lightweight AP and a WLAN controller");

  await page.goto(BASE + "?lab=wlc-enterprise"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.evaluate(() => window.studio.advance(3));
  await page.evaluate(() => window.studio.openDeviceWindow("AAA", "Services"));
  const aaa = page.getByRole("dialog", {name: "AAA device window"});
  await aaa.getByRole("button", {name: "RADIUS", exact: true}).click();
  check(await aaa.getByRole("button", {name: "Remove client 10.55.0.2"}).count() === 1 &&
    await aaa.getByRole("button", {name: "Remove user bob"}).count() === 1, "the RADIUS server page lists its controller and users");
  await aaa.getByLabel("Username", {exact: true}).fill("bob");
  await aaa.getByLabel("User password").fill("revised-class-password");
  await aaa.getByRole("button", {name: "Save user"}).click();
  check(await aaa.getByRole("alert").count() === 0, "the RADIUS page saves a user's new password");
  await aaa.getByRole("button", {name: "Close AAA"}).click();
  const bob = await winOf("Bob");
  await bob.getByRole("button", {name: "Wireless", exact: true}).click();
  check(await bob.getByRole("status").filter({hasText: "Username or password rejected"}).count() === 1, "the Wireless tool shows the rejected login");
  await bob.getByRole("button", {name: "Staff", exact: true}).click();
  await bob.getByLabel("Username", {exact: true}).fill("bob");
  await bob.getByLabel("Password", {exact: true}).fill("revised-class-password");
  await bob.getByRole("button", {name: "Connect", exact: true}).click();
  await page.evaluate(() => window.studio.advance(1));
  check(await bob.getByRole("status").filter({hasText: "Connected"}).count() === 1 &&
    await page.evaluate(() => window.studio.S.sim.steps.some(step => step.kind === "radius" && step.desc.includes("Access-Accept"))),
    "a valid enterprise login opens the wireless link and records the RADIUS decision");
  await bob.getByRole("button", {name: "Close Bob"}).click();
  // engine labs: a wrong cable shows red port lights with the engine's reason; the serial line is drawn with its DCE mark
  await page.goto(BASE + "?lab=cables-lab"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  check(await page.$$eval(".port-dot.fault", d => d.length) === 2 && /wrong cable: .*needs straight-through/.test(await page.$eval(".port-dot.fault title", t => t.textContent)), "a link down for a wrong cable has red port lights with the engine's reason");
  await page.goto(BASE + "?lab=serial-wan"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  check(await page.$$eval(".serial-mark", d => d.length) === 1 && await page.$$eval(".dce-mark", d => d.length) === 1 && await page.$$eval("path.cable-console", d => d.length) === 1 && await page.$$eval(".port-dot.fault", d => d.length) === 0, "serial-wan: serial cable with zig-zag and DCE mark, a console line, no faults");
  const hd = await page.evaluate(() => { const i = window.studio.S.sim.steps.findIndex(x => x.frame && x.frame.type === "hdlc"); if (i >= 0) { window.studio.goto(i); window.studio.openInspector(); } return i; });
  check(hd >= 0 && /HDLC frame/.test(await page.textContent('.pdu .layer[data-layer="2"]')) && /no MAC/.test(await page.textContent('.pdu .layer[data-layer="2"]')), "the inspector shows an HDLC card for a frame on the serial line", String(hd));
  await page.click(".pdu-close");
  const serialPing = await page.evaluate(() => {
    const s = window.studio, port = "Serial0/0/0";
    s.load({version: 1, name: "Serial IPv6", nodes: [1, 2].map(i => ({
      name: "R" + i, kind: "router", model: "R1941", ifaces6: {[port]: "2001:db8::" + i + "/64"},
      ...(i === 1 ? {clockRate: {[port]: 64000}} : {})
    })), links: [["R1:" + port, "R2:" + port, 1, {cable: "serial", dce: "R1:" + port}]]});
    s.advance(5);
    s.runCli("R1", "enable");
    const output = s.runCli("R1", "ping 2001:db8::2").output;
    const index = s.S.sim.steps.findIndex(x => x.frame?.type === "hdlc" && x.frame.ip6?.icmp?.type === 128);
    if (index >= 0) { s.goto(index); s.openInspector(); }
    return {output, index};
  });
  check(/100% success/.test(serialPing.output) && serialPing.index >= 0 &&
    /HDLC frame/.test(await page.textContent('.pdu .layer[data-layer="2"]')) &&
    /IPv6/.test(await page.textContent('.pdu .layer[data-layer="3"]')), "serial IPv6 ping and frame inspector", JSON.stringify(serialPing));
  if (serialPing.index >= 0) await page.click(".pdu-close");
  // the adapter: linkState reads the engine's own report of each link
  const cab = await import("../../studio/src/cables.js");
  const lk = (spec, status, cut = false) => cab.linkState(cab.linkView({spec, cut: new Set(cut ? [0] : []), an: {links: [status]}}, 0));
  const ps = {version: 1, nodes: [{name: "PC1", kind: "host", ifaces: {eth0: "dhcp"}}, {name: "SW1", kind: "switch"}], links: [["PC1:eth0", "SW1:p1", 1, {cable: "crossover"}]]};
  const w = lk(ps, {up: false, reason: "wrong cable: PC1:eth0–SW1:p1 needs straight-through (host to switch); crossover used"});
  check(!w.up && w.state === "wrong-cable" && /needs straight-through/.test(w.reason) && lk(ps, {up: true, reason: null}).up && lk(ps, {up: true}, true).state === "cut", "linkState: a link the engine reports down carries its reason; unplugged and up are told apart");
  // hardware models: the palette's model menus (S2960 and R4331 by default, "Generic" for the old dynamic ports), and the front panel of the Physical tab
  await page.evaluate(() => window.studio.load({version: 1, name: "Empty", nodes: [], links: []}));
  check(await page.$eval('[data-model=switch]', e => e.value) === "S2960" && await page.$eval('[data-model=router]', e => e.value) === "R4331", "the palette offers S2960 and R4331 by default");
  const course = await page.$$eval('[data-model=router] optgroup[label="Course"] option', o => o.map(x => x.value));
  check(course.join() === "R4321,R4331,R1941,R2911", "all four course routers are listed under Course", course.join());
  await addDev("switch");
  await page.selectOption('[data-model=switch]', "S8"); await addDev("switch");
  await page.selectOption('[data-model=router]', ""); await addDev("router");
  check(await page.evaluate(() => JSON.stringify(window.studio.S.spec.nodes.map(n => [n.name, n.model ?? null]))) === '[["SW1","S2960"],["SW2","S8"],["R1",null]]', "the model menu decides what the + button adds; Generic adds a device with no model");
  check(await page.$eval('[data-model=switch] option[value=""]', e => e.textContent) === "Linux virtual switch" && await page.$eval('[data-model=router] option[value=""]', e => e.textContent) === "Generic", "the generic switch is called Linux virtual switch in the model menu (other kinds stay Generic)");
  check(/Linux bridge/.test(await page.$eval('[data-model=switch] option[value=""]', e => e.title)), "the Linux virtual switch menu entry says what it is");
  await page.evaluate(() => window.studio.load({version: 1, name: "Bridge", nodes: [{name: "LB", kind: "switch"}, {name: "CAT", kind: "switch", model: "S24"}], links: []}));
  await page.evaluate(() => window.studio.openDeviceWindow("LB", "Physical"));
  check(/Linux virtual switch/.test(await page.$eval('[aria-label="LB device window"]', e => e.textContent)) && /behaves like a Linux bridge/.test(await page.$eval('[aria-label="LB device window"]', e => e.textContent)), "the device window of a generic switch says Linux virtual switch");
  check(await page.$eval('[aria-label="LB device window"] .dw-title small', e => getComputedStyle(e).textTransform) === "none", "the Linux virtual switch label is shown exactly, not title-cased");
  await page.evaluate(() => window.studio.closeDeviceWindow("LB"));
  await page.evaluate(() => window.studio.load({version: 1, name: "Panel", stp: {}, nodes: [{name: "SW1", kind: "switch", model: "S24", stp: {}, autoMdix: false, blocked: ["FastEthernet0/7"]},
    {name: "PC1", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.1/24"}}, {name: "PC2", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.2/24"}},
    {name: "R1", kind: "router", model: "R2", ifaces: {"GigabitEthernet0/1": "10.0.0.254/24"}}],
    links: [["PC1:FastEthernet0", "SW1:FastEthernet0/1"], ["PC2:FastEthernet0", "SW1:FastEthernet0/5", 1, {cable: "crossover"}], ["R1:GigabitEthernet0/1", "SW1:FastEthernet0/24"]]}));
  await page.evaluate(() => window.studio.openDeviceWindow("SW1", "Physical"));
  const fpanel = page.locator('.dw-window[aria-label="SW1 device window"] .fp');
  await fpanel.waitFor();
  check(await fpanel.locator("[data-port]").count() === 26, "the S24's front panel draws all 26 ports");
  const led = name => fpanel.locator(`[data-port="${name}"]`).getAttribute("data-led");
  check(await led("FastEthernet0/1") === "green" && await led("FastEthernet0/24") === "green" && await led("FastEthernet0/2") === "off" && await led("FastEthernet0/7") === "off", "connected ports are green, empty and shut-down ports are off");
  check(await led("FastEthernet0/5") === "red" && await fpanel.locator('[data-port="FastEthernet0/5"]').getAttribute("data-status") === "notconnect", "a wrong cable is a red light on a notconnect port");
  await fpanel.locator('[data-port="FastEthernet0/24"]').hover();
  check(/Plugged into R1 Gi0\/1/.test(await page.locator(".fp-tip").innerText()) && /100 Mbit\/s/.test(await page.locator(".fp-tip").innerText()), "hovering a port says what is plugged in and the speed");
  await fpanel.locator('[data-port="FastEthernet0/5"]').click();
  check(/wrong cable.*needs straight-through/.test(await page.locator(".fp-details").innerText()), "clicking a port shows its details and why it is down");
  await fpanel.locator('[data-port="FastEthernet0/9"]').click();
  check(/nothing/.test(await page.locator(".fp-details").innerText()), "an empty port says nothing is plugged in");
  await page.evaluate(() => window.studio.closeDeviceWindow("SW1"));
  await page.evaluate(() => window.studio.runInConsole("SW1", "show interfaces status"));
  await page.waitForFunction(() => /Fa0\/24\s+connected/.test(document.querySelector("#consoleOut")?.textContent || ""));
  check(/Fa0\/5\s+notconnect[\s\S]*Fa0\/7\s+disabled/.test(await page.textContent("#consoleOut")), "show interfaces status in the Studio console lists all the ports with their state");
  await page.click("#console .console-head button, #console button[aria-label='Close']").catch(() => {});
  // the cable palette on model devices: the picker lists every fixed port from the model, and Auto uses the first free compatible one
  await page.evaluate(() => window.studio.load({version: 1, name: "Models", nodes: [], links: []}));
  await page.selectOption("[data-model=switch]", "S24"); await page.selectOption("[data-model=router]", "R2");   // (an earlier check left the menus on S8 and Generic)
  placedCount = 0; for (const k of ["switch", "router", "host", "host"]) await addDev(k);
  await page.click('[data-cable="straight"]'); await page.click('#map .node[data-node="SW1"]'); await page.waitForSelector(".portpick");
  const s24 = await page.$$eval(".portpick [data-port]", r => r.map(x => [x.dataset.port, x.querySelector(".pp-media").textContent]));
  check(s24.length === 26 && s24[0].join() === "FastEthernet0/1,copper" && s24[24].join() === "GigabitEthernet0/1,fiber" && await page.$$eval(".portpick .pp-row.add", a => a.length) === 0 && /Fa0\/1/.test(await page.textContent(".portpick")),
    "a model switch's picker lists all 26 fixed ports (24 Fa + 2 Gi SFP) and has no add-port row", JSON.stringify([s24.length, s24.slice(23)]));
  await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
  await page.click('[data-cable="auto"]');
  for (const [a, b] of [["PC1", "SW1"], ["SW1", "R1"]]) { await page.click(`#map .node[data-node="${a}"]`); await page.click(`#map .node[data-node="${b}"]`); }
  check(await page.evaluate(() => JSON.stringify(window.studio.S.spec.links)) === '[["PC1:FastEthernet0","SW1:FastEthernet0/1"],["SW1:FastEthernet0/2","R1:GigabitEthernet0/0"]]', "Auto picks the first free compatible port on a model device (PC-switch, switch-router)");
  await page.keyboard.press("Escape");
  // save and export: download the spec, reopen it, autosave and restore
  await page.evaluate(() => { window.studio.load({version: 1, name: "Saved net", nodes: [{name: "SW1", kind: "switch"}, {name: "PC1", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}], links: [["PC1:eth0", "SW1:p1"]]}); });
  check(await page.evaluate(() => !window.studio.S.dirty && !window.studio.S.autosaves.some(a => a.label === "Saved net")), "a plain load does not create an autosave");
  await page.evaluate(() => { const c = URL.createObjectURL; URL.createObjectURL = b => { window.lastBlob = b; return c.call(URL, b); };
    document.addEventListener("click", e => { if (e.target.download) window.lastName = e.target.download; }, true); });
  await page.locator(".export-menu summary").click();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", {name: "Download network (JSON)", exact: true}).click()]);
  const saved = await page.evaluate(() => window.lastBlob.text());
  check(dl.suggestedFilename() === "saved-net.spec.json" && JSON.parse(saved).nodes.length === 2, "Network file (JSON) downloads the network as JSON", dl.suggestedFilename());
  await page.evaluate(() => window.studio.load({version: 1, name: "Other", nodes: [], links: []}));
  await page.setInputFiles("#specFile", {name: "saved.json", mimeType: "application/json", buffer: Buffer.from(saved)});
  await page.waitForFunction(() => window.studio.S.spec.nodes.length === 2);
  check(await page.evaluate(() => window.studio.specJson()) === saved, "reopening the saved file gives the same spec back");
  // Project save/open includes actions and coordinates, and checks for unsaved work.
  const replace = page.getByRole("alertdialog", {name: "Replace unsaved project?"});
  const recovery = page.getByRole("dialog", {name: "Restore autosave"});
  const snapshot = () => page.evaluate(() => {
    const st = window.studio;
    return {spec: JSON.parse(st.specJson()), actions: st.S.actions, layout: st.S.pos};
  });
  await page.evaluate(() => {
    window.studio.moveNode("PC1", {x: 203, y: 331});
    window.studio.addPdu({src: "PC1", dst: "10.0.0.2", proto: "ping"});
  });
  const project = await snapshot();
  const share = await page.evaluate(async () => {
    const hash = await window.studio.shareHash();
    history.replaceState(null, "", hash);
    return hash;
  });
  await page.locator("#newBlank").focus();
  await page.keyboard.press("Enter");
  await replace.waitFor();
  check(await replace.getByRole("button", {name: "Cancel"}).evaluate(el => document.activeElement === el), "replacement dialog opens with keyboard focus on Cancel");
  await page.keyboard.press("Escape");
  await replace.waitFor({state: "hidden"});
  check(JSON.stringify(await snapshot()) === JSON.stringify(project) &&
    await page.evaluate(() => document.activeElement.id === "newBlank") && new URL(page.url()).hash === share,
    "Escape cancels New, preserves work and the share link, and restores focus");

  const labBefore = await page.inputValue("#examples");
  await page.selectOption("#examples", "0");
  await replace.getByRole("button", {name: "Open example"}).waitFor();
  await replace.getByRole("button", {name: "Cancel"}).click();
  check(await page.inputValue("#examples") === labBefore && JSON.stringify(await snapshot()) === JSON.stringify(project), "cancelling an example switch preserves the project and lab selection");

  await page.setInputFiles("#specFile", {name: "replacement.json", mimeType: "application/json", buffer: Buffer.from(saved)});
  await replace.getByRole("button", {name: "Open network file"}).waitFor();
  await replace.getByRole("button", {name: "Cancel"}).click();
  check(JSON.stringify(await snapshot()) === JSON.stringify(project), "cancelling Open network file preserves actions and layout");

  await page.click("#restore");
  await recovery.waitFor();
  const savedNetHistory = recovery.getByRole("button", {name: /^Saved net · .+ · \d+ devices?$/});
  check(await savedNetHistory.count() === 2 && (await savedNetHistory.allTextContents()).every(label => label.endsWith("2 devices")),
    "the recovery list shows multiple timestamped autosaves with device counts");
  await savedNetHistory.last().click();
  await replace.getByRole("button", {name: "Restore autosave"}).waitFor();
  await replace.getByRole("button", {name: "Cancel"}).click();
  check(JSON.stringify(await snapshot()) === JSON.stringify(project), "cancelling recovery keeps unsaved work");

  const [projectDownload] = await Promise.all([page.waitForEvent("download"), page.click("#saveProject")]);
  const contents = await page.evaluate(() => window.lastBlob.text());
  const {format, version, id, ...payload} = JSON.parse(contents);
  check(projectDownload.suggestedFilename() === "saved-net.opr" && format === "opr-project" && version === 1 && typeof id === "string" &&
    JSON.stringify(payload) === JSON.stringify(project) && await page.evaluate(() => !window.studio.S.dirty),
    "Save project downloads a versioned file containing the spec, actions, and coordinates and clears dirty");

  await page.click("#newBlank");
  await page.waitForFunction(() => window.studio.S.spec.nodes.length === 0);
  check(await replace.count() === 0 && new URL(page.url()).hash === "", "New opens a clean blank project without prompting and clears the share hash");
  await page.setInputFiles("#projectFile", {name: projectDownload.suggestedFilename(), mimeType: "application/json", buffer: Buffer.from(contents)});
  await page.waitForFunction(() => window.studio.S.spec.name === "Saved net");
  check(JSON.stringify(await snapshot()) === JSON.stringify(project), "Open project restores the original spec, actions, and map layout");

  await page.evaluate(() => window.studio.deleteLink(0));
  check(await page.evaluate(() => window.studio.S.spec.links.length === 0), "deleting a cable removes it");
  await page.keyboard.press("Control+z");
  check(JSON.stringify(await snapshot()) === JSON.stringify(project), "Ctrl+Z restores the deleted cable");
  await page.evaluate(() => window.studio.deleteNode("PC1"));
  check(await page.evaluate(() => window.studio.S.spec.nodes.length === 1 && window.studio.S.actions.length === 0),
    "deleting a device also removes its actions");
  await page.getByRole("button", {name: "Undo delete"}).click();
  check(JSON.stringify(await snapshot()) === JSON.stringify(project), "Undo delete restores the device, cable, action and coordinates");

  await page.evaluate(hash => history.replaceState(null, "", hash), share);
  await page.setInputFiles("#projectFile", {name: "plain.json", mimeType: "application/json", buffer: Buffer.from(saved)});
  await page.waitForFunction(() => window.studio.S.name === "plain.json");
  check(new URL(page.url()).hash === "" && await page.evaluate(() => window.studio.S.actions.length === 0),
    "Open project accepts a plain JSON spec and clears the share hash");

  for (let i = 0; i < 7; i++) await page.evaluate(x => window.studio.moveNode("PC1", {x, y: 300}), 300 + i);
  await page.click("#restore");
  const groups = await page.evaluate(() => {
    const entries = window.studio.S.autosaves.filter(a => a.label === "Saved net");
    return [...new Set(entries.map(a => a.id))].map(id => entries.filter(a => a.id === id).length);
  });
  check(await savedNetHistory.count() === 10 && groups.join() === "5,5",
    "reopening the saved bundle continues its recovery history and a separately opened spec has its own five-version limit", JSON.stringify(groups));
  await savedNetHistory.first().click();
  await replace.getByRole("button", {name: "Restore autosave"}).click();
  await page.waitForFunction(() => !window.studio.S.dirty);
  check(await page.evaluate(() => window.studio.S.pos.PC1.x === 306), "confirming a recovery opens the most recent autosave");

  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw new Error("quota"); };
    try { window.studio.moveNode("PC1", {x: 421, y: 300}); }
    finally { Storage.prototype.setItem = setItem; }
  });
  check(await page.evaluate(() => window.studio.S.dirty && window.studio.S.pos.PC1.x === 421), "full browser storage leaves editing and dirty tracking available");

  // Native Open and Save exchange the same string as the browser.
  await page.evaluate(text => {
    window.oprDesktop = {
      saveProject: contents => { window.desktopContents = contents; return false; },
      openProject: () => text
    };
  }, contents);
  await page.click("#saveProject");
  check(await page.evaluate(() => window.studio.S.dirty && JSON.parse(window.desktopContents).layout.PC1.x === 421), "native Save gets the project text and cancellation keeps edits dirty");
  await page.click("#openProject");
  await replace.getByRole("button", {name: "Open project"}).click();
  check(JSON.stringify(await snapshot()) === JSON.stringify(project), "native Open uses the same decoder and replacement dialog");
  await page.evaluate(() => {
    window.oprDesktop.saveProject = () => new Promise(resolve => { window.finishDesktopSave = resolve; });
  });
  await page.click("#saveProject");
  await page.evaluate(() => { window.studio.moveNode("PC1", {x: 477, y: 330}); window.finishDesktopSave(); });
  await page.waitForFunction(() => !window.studio.S.savingProject);
  check(await page.evaluate(() => window.studio.S.dirty), "a native save that completes after another edit keeps the newer edit dirty");
  await page.evaluate(() => { delete window.oprDesktop; });

  await page.evaluate(spec => localStorage.setItem("studio-autosave", JSON.stringify({spec: {...spec, name: "Legacy recovery"}, actions: []})), project.spec);
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.click("#restore");
  await recovery.getByRole("button", {name: /^Legacy recovery · .+ · 2 devices$/}).click();
  await page.waitForFunction(() => window.studio.S.spec.name === "Legacy recovery");
  check(await page.evaluate(() => !localStorage.getItem("studio-autosave")), "the legacy single autosave migrates into the recovery list");
  await page.evaluate(() => { localStorage.setItem("studio-autosave", "{not json"); window.__oprWarmStart = true; });
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.ready === "1");
  check(await page.evaluate(() => window.studio.S.autosaves.filter(a => a.label === "Legacy recovery").length === 1), "corrupt legacy storage leaves existing recovery history available");
  await page.evaluate(() => { const c = URL.createObjectURL; URL.createObjectURL = b => { window.lastBlob = b; return c.call(URL, b); }; });
  // YAML: save the network as YAML and open it again
  await page.evaluate(() => { window.studio.load({version: 1, name: "Yaml net", nodes: [{name: "SW1", kind: "switch"}, {name: "PC1", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}], links: [["PC1:eth0", "SW1:p1"]]}); });
  await page.locator(".export-menu summary").click();
  const [dly] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", {name: "Download network (YAML)", exact: true}).click()]);
  const ytext = await page.evaluate(() => window.lastBlob.text());
  check(dly.suggestedFilename() === "yaml-net.spec.yaml" && /"name": "SW1"/.test(ytext), "Network file (YAML) downloads the network as YAML", dly.suggestedFilename());
  await page.evaluate(() => window.studio.load({version: 1, name: "Other", nodes: [], links: []}));
  await page.setInputFiles("#specFile", {name: "net.yaml", mimeType: "text/yaml", buffer: Buffer.from(ytext)});
  await page.waitForFunction(() => window.studio.S.spec.nodes.length === 2);
  check(await page.evaluate(() => window.studio.S.spec.nodes[1].ifaces.eth0) === "10.0.0.1/24", "a YAML spec opens like a JSON one");

  // Import a script into a cold live run through the toolbar, then advance it through playback.
  await page.evaluate(() => { window.__oprWarmStart = false; });
  const importSpec = {
    version: 1, name: "Actions import",
    nodes: [{name: "PC1", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "PC2", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}],
    links: [["PC1:eth0", "PC2:eth0"]]
  };
  const importYaml = await page.evaluate(spec => window.studio.dumpYaml(spec), importSpec);
  const script = [{do: "ping", src: "PC1", dst: "10.0.0.2", count: 1, at: 2}, {do: "wait", seconds: 1}];
  for (const [format, specText] of [["json", JSON.stringify(importSpec)], ["yaml", importYaml]]) {
    const name = `import.${format}`;
    await page.setInputFiles("#specFile", {name, mimeType: `text/${format}`, buffer: Buffer.from(specText)});
    if (format === "yaml") await replace.getByRole("button", {name: "Open network file"}).click();
    await page.waitForFunction(name => window.studio.S.name === name, name);
    await page.setInputFiles("#actionsFile", {name: "ping.actions.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(script))});
    await page.waitForFunction(() => window.studio.S.actions.length === 2);
    check(await page.locator('#actionsMsg[role="status"]').textContent() === "2 actions loaded" &&
      await page.locator('[data-scheduled="2"]').getByText("2 actions waiting to start.", {exact: true}).count() === 1 &&
      !/No actions yet/.test(await page.locator("#actions").locator("..").textContent()),
      `${format}: Open actions file announces the count and lists both scheduled actions`);
    await page.click("#ff60");
    check(await page.locator("#actions li[data-action]").count() === 2 &&
      await page.evaluate(() => window.studio.S.sim.steps.some(s =>
        s.action === 0 && s.kind === "icmp" && s.from === "PC2" && s.to === "PC1" && /echo reply/.test(s.desc))),
      `${format}: advancing the clock runs both imported actions and records the ping reply`);
  }
  await page.evaluate(() => { window.__oprWarmStart = true; });

  // panels for newer engine features
  // Student guides open for every lab, and command buttons reach the console.
  const safe = await page.evaluate(() => window.studio.renderGuide("<script>x</script> [a](javascript:alert(1)) [b](https://x.test) [ok](other.md) `show ip route`", ["R"], "R"));
  check(!/<script|href="javascript|href="https/.test(safe) && /href="other.md"/.test(safe) && /data-device="R"/.test(safe), "the guide renderer escapes HTML and keeps only relative links");
  let guideButtons = 0, guideBad = [];
  await eachLab(labs, {width: 1440, height: 950}, async (page, lab) => {
    await page.waitForFunction(() => !document.querySelector("#guideBox").hidden, null, {timeout: 5000}).catch(() => guideBad.push(lab + ": no guide"));
    const guide = await page.textContent("#guideBody");
    if (!guide?.includes("On a device console") || /Run it from a terminal|opr-cli\.mjs|openpacketrouter\.mjs|spec\.json|\|\s*json|--text/i.test(guide)) {
      guideBad.push(lab + ": student console steps missing or terminal recipe shown");
    }
    const n = await page.$$eval(".run-cmd", b => b.length);
    for (let i = 0; i < n; i++) {
      await page.evaluate(k => document.querySelectorAll(".run-cmd")[k].click(), i);
      const out = await page.textContent("#consoleOut");
      if (/undefined|\[object|TypeError/.test(out)) guideBad.push(lab + ": " + out.slice(-80));
      guideButtons++;
    }
  });
  check(labs.length > 0 && guideBad.length === 0, `every lab guide hides developer instructions and its command buttons reach the console (${labs.length} labs, ${guideButtons} buttons)`, guideBad.join("; ").slice(0, 200));
  // Full guide from docs/labs and the Linux comparisons.
  for (const [lab, feat] of [["acl-lab", /Access lists \(Linux firewall rules\)/], ["loop-with-stp", /Spanning tree \(Linux bridge\)/]]) {
    await page.goto(BASE + "?lab=" + lab); await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.waitForFunction(() => !document.querySelector("#guideBox").hidden, null, {timeout: 5000}).catch(() => {});
    check(/What it shows/.test(await page.textContent("#guideBody")), `${lab}: the full docs/labs guide is in the guide box`);
    const bt = await page.textContent("#badge");
    check(await page.isVisible("#badge") && /Behaviour checked against real Linux/.test(bt) && feat.test(bt), `${lab}: badge names what it was checked against`, bt.slice(0, 120));
  }
  const badgeOf = async lab => { await page.goto(BASE + "?lab=" + lab); await page.waitForFunction(() => document.body.dataset.ready === "1"); return page.textContent("#badge"); };
  await badgeOf("srwe-18-ipv6-link-local");
  check(!await page.isVisible("#badge p"), "validation details stay out of the course instructions");
  await badgeOf("dhcp-dns-web");
  check(/automatically/.test(await page.locator("#actions").locator("..").textContent()), "the actions panel explains the automatic run");
  await badgeOf("net-24-iot");
  check(!/automatically/.test(await page.locator("#actions").locator("..").textContent()), "a lab that only waits does not say it runs by itself");
  await page.evaluate(() => window.studio.openDeviceWindow("AP1", "Wireless"));
  check(await page.locator(".dw-window label").filter({hasText: /^Channel/}).locator("select").inputValue() === "1", "an unset AP starts on the same channel as the CLI");
  await badgeOf("home-wireless-router");
  await page.evaluate(() => window.studio.openDeviceWindow("WRT1", "Setup"));
  check(/optional/i.test(await page.locator(".home-broker").innerText()), "the home router labels the optional broker");
  check(/Link capacity and queues \(Linux traffic shaping\)/.test(await badgeOf("bottleneck")), "bottleneck: comparison names Linux traffic shaping");
  check(/Link delay and loss \(Linux network emulation\)/.test(await badgeOf("link-loss")), "link-loss: comparison names Linux network emulation");
  check(/Storm control \(Linux traffic rate limiting\)/.test(await badgeOf("storm-control")), "storm-control: comparison names Linux traffic rate limiting");
  check(/IPv4 addresses, static routes, ARP and ICMP \(Linux IPv4 networking\)/.test(await badgeOf("routed-lan-dns")), "routed-lan-dns: comparison names Linux IPv4 networking");
  check(guideButtons > 0, "at least one guide has a run-in-console button");

  const ug = fs.readFileSync(path.join(root, "docs", "studio-guide.md"), "utf8");
  const missingImgs = [...ug.matchAll(/\]\((img\/studio\/[^)]+)\)/g)].map(m => m[1]).filter(f => !fs.existsSync(path.join(root, "docs", f)));
  check(/img\/studio\//.test(ug) && missingImgs.length === 0, "the Studio user guide's pictures all exist", missingImgs.join(", "));
  const panel = async (lab, dev) => { await page.goto(BASE + "?lab=" + lab); await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.evaluate(d => window.studio.select(d), dev); return page.textContent("#device"); };
  check(/RIP routes/.test(await panel("rip-chain", "R2")) && /192\.168|10\./.test(await page.textContent("#device")), "RIP table panel on a RIP router");
  check(/EIGRP neighbors/.test(await panel("eigrp-failover", "R1")) && /EIGRP topology/.test(await page.textContent("#device")), "EIGRP neighbor and topology panels on an EIGRP router");
  check(/BGP neighbors/.test(await panel("bgp-paths", "R4")) && /BGP table/.test(await page.textContent("#device")), "BGP neighbor and table panels on a BGP router");
  const nat = await panel("nat-lab", "R"); check(/NAT translations/.test(nat), "NAT translations panel");
  check(/ACL/.test(await panel("acl-lab", "R")), "ACL panel lists the rules");
  // the FW device: palette entry, firewall icon, map label, device panel tables, and the Desktop port scanner
  const fwLab = JSON.parse(fs.readFileSync(path.join(root, "validate/firewall/firewall-lab.json"), "utf8"));
  await page.evaluate(spec => window.studio.load(spec), fwLab);
  check(await page.$$eval("[data-model=router] option", o => o.map(x => x.value)).then(v => v.includes("FW")), "the palette's router menu offers the FW firewall");
  check(await page.$eval('#map .node[data-node="FW"] svg[data-icon]', e => e.dataset.icon) === "firewall", "an FW is drawn with the firewall icon");
  check(await page.$eval('#map .node[data-node="FW"] .sub', e => e.textContent) === "stateful · 3 zones", "the map label of an FW says how it judges traffic and how many zones it has");
  await page.evaluate(() => window.studio.select("FW"));
  const fwPanel = await page.textContent("#device");
  check(/Zones/.test(fwPanel) && /From outside to dmz/.test(fwPanel) && /permit tcp any → 10\.2\.0\.10:80/.test(fwPanel) && /Stateful/.test(fwPanel), "the device panel of an FW lists its zones and the rules from one zone to another", fwPanel.replace(/\s+/g, " ").slice(0, 200));
  await page.evaluate(() => window.studio.openDeviceWindow("OUT", "Desktop"));
  const scanWin = page.getByRole("dialog", {name: "OUT device window"});
  await scanWin.locator('[data-tool="Port Scanner"]').click();
  await scanWin.getByRole("textbox", {name: "Host", exact: true}).fill("10.2.0.10"); await scanWin.getByRole("textbox", {name: "Ports", exact: true}).fill("20-25,80");
  await scanWin.getByRole("button", {name: "Scan", exact: true}).click();
  await scanWin.getByRole("status").waitFor();
  check(/7 ports tried on 10\.2\.0\.10: 1 open, 0 closed, 6 filtered/.test(await scanWin.getByRole("status").innerText()) && /80\s+open/.test(await scanWin.innerText()), "the Desktop port scanner shows open and filtered ports through the firewall", (await scanWin.getByRole("status").innerText()).replace(/\s+/g, " "));
  await page.evaluate(() => window.studio.closeDeviceWindow("OUT"));
  check(/ACL/.test(await panel("acl-lab", "R")), "back on the ACL lab after the firewall checks");
  await page.evaluate(() => window.studio.goto(window.studio.S.sim.steps.length - 1));
  const aclHits = await page.evaluate(() => Object.values(window.studio.S.sim.steps.at(-1).state.R.aclHits || {}).reduce((a, b) => a + b, 0));
  check(aclHits > 0 && /<td>[1-9]\d*<\/td>/.test(await page.innerHTML("#device")), "ACL hit counts grow as packets are filtered", String(aclHits));
  check(/Port-channels \(LACP\)/.test(await panel("lacp-channel", "SW1")), "LACP bundle panel on a switch with a port-channel");
  await panel("mac-aging", "SW1"); await page.evaluate(() => window.studio.goto(window.studio.S.sim.actions[0].last));
  check(/expires in/.test(await page.textContent("#device")) && /Aging time 5 s/.test(await page.textContent("#device")), "MAC table shows aging time and time left");
  await page.evaluate(() => window.studio.load({version: 1, name: "OSPF+LLDP", nodes: [
    {name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24"}, ospf: {networks: ["10.0.0.0/24"]}, lldp: {}},
    {name: "R2", kind: "router", ifaces: {eth0: "10.0.0.2/24"}, ospf: {networks: ["10.0.0.0/24"]}, lldp: {}}], links: [["R1:eth0", "R2:eth0"]]}));
  await page.evaluate(() => window.studio.select("R1"));
  const op = await page.textContent("#device");
  check(/OSPF neighbors/.test(op) && /Full/.test(op) && /LLDP neighbors/.test(op) && /R2/.test(op), "OSPF neighbors (Full) and LLDP neighbors are listed at rest");
  // playback filters and the event list (routing protocol frames included)
  await page.evaluate(() => window.studio.load({version: 1, name: "Proto mix", nodes: [
    {name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24"}, ospf: {networks: ["10.0.0.0/24"]}, rip: {networks: ["10.0.0.0/24"]}, lldp: {}},
    {name: "R2", kind: "router", ifaces: {eth0: "10.0.0.2/24"}, ospf: {networks: ["10.0.0.0/24"]}, rip: {networks: ["10.0.0.0/24"]}, lldp: {}}],
    links: [["R1:eth0", "R2:eth0"]]}, [{do: "ping", src: "R1", dst: "10.0.0.2"}]));
  const kinds = await page.$$eval("#filters input", i => i.map(x => x.dataset.kind));
  check(["arp", "icmp", "ospf", "rip", "lldp"].every(k => kinds.includes(k)), "a filter for each protocol that appears (incl. OSPF, RIP, LLDP)", kinds.join(","));
  // teaching accuracy: OSPF rides directly in IP (layer 3 payload, not "Application"); ICMP is a layer 3 protocol carried in IP
  for (const [kind, want, bad] of [["ospf", /OSPF.*carried directly in IP/, /Application/], ["icmp", /ICMP.*carried in an IP packet/, /Layer 4|^L4/]]) {
    const idx = await page.evaluate(k => window.studio.S.sim.steps.findIndex(st => st.frame && st.frame.ip && st.frame.ip[k]), kind);
    check(idx >= 0, `the run has a ${kind} frame to inspect`);
    if (idx < 0) continue;
    await page.evaluate(i => { window.studio.goto(i); window.studio.openInspector(); }, idx);
    await page.waitForSelector(".pdu .layer");
    const cards = await page.$$eval(".pdu .layer", c => c.map(x => ({layer: x.dataset.layer, text: x.querySelector("h4").textContent})));
    const card = cards.find(c => want.test(c.text));
    check(card && card.layer === "3" && !cards.some(c => bad.test(c.text)), `the inspector shows ${kind.toUpperCase()} as a layer 3 payload carried in IP`, JSON.stringify(cards.map(c => c.text)));
    await page.click(".pdu-close");
  }
  const total = await page.$$eval("#events .ev", r => r.length);
  check(total === await page.evaluate(() => window.studio.S.sim.steps.length) && /OSPF hello/.test(await page.textContent("#events")), "the event list has one row per frame");
  for (const k of kinds.filter(k => k !== "icmp")) await page.uncheck(`#filters input[data-kind="${k}"]`);
  const only = await page.$$eval("#events .ev", r => r.length);
  check(only > 0 && only < total && /shown/.test(await page.textContent("#counter")), "unchecking protocols shortens the list", `${only} of ${total}`);
  await page.click("#first"); await page.click("#step");
  check(await page.evaluate(() => window.studio.S.sim.steps[window.studio.S.step].kind) === "icmp", "stepping skips frames of hidden protocols");
  await page.click("#events .ev >> nth=1");
  check(await page.evaluate(() => window.studio.S.step) === +(await page.getAttribute("#events .ev >> nth=1", "data-step")) && await page.$$eval("#events .ev.current", r => r.length) === 1, "clicking an event jumps to that frame");
  const actionJump = page.locator("#actions").getByRole("button", {name: /ping R1/});
  await tabTo(actionJump);
  await checkEventControl(actionJump, "Action jump");
  check(await actionJump.locator(".action-number").innerText() === "1" &&
    /Started at .* · .*frames/.test(await actionJump.innerText()) && !/[✔✘•]/.test(await actionJump.innerText()),
    "the Actions row contains its number and frame count without outcome glyphs");
  await page.keyboard.press("Space");
  check(await actionJump.getAttribute("aria-current") === "step" &&
    await page.evaluate(() => window.studio.S.step === window.studio.S.sim.actions[0].first), "Space jumps to the action's first frame");
  const realtimeFrame = page.getByRole("group", {name: "Frames on the wire"}).getByRole("button", {name: /^Frame \d+, .*ICMP.*R[12]/}).nth(1);
  await tabTo(realtimeFrame);
  await checkEventControl(realtimeFrame, "Realtime frame");
  await page.keyboard.press("Enter");
  check(await realtimeFrame.getAttribute("aria-current") === "step" &&
    await page.evaluate(() => document.querySelector("#reason .frame").textContent.includes(window.studio.S.sim.steps[window.studio.S.step].desc)),
    "Enter selects the Realtime frame and shows its detail");
  await page.check('#filters input[data-kind="ospf"]');
  check(/OSPF/.test(await page.textContent("#events")), "checking a protocol brings its frames back");
  const eventProtocol = realtimeFrame.locator(".proto");
  check((await controlContrast(eventProtocol)).text >= 4.5, "Realtime protocol names have readable text contrast");
  await realtimeFrame.hover();
  check((await controlContrast(eventProtocol)).text >= 4.5, "Realtime protocol names have readable hover contrast");
  // Simulation mode: event table, jump, filters that hide rows and make stepping skip them, persisted choice
  await page.goto(BASE + "?lab=dhcp-router"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  check(await page.evaluate(() => window.studio.S.mode) === "realtime" && await page.$("#simEvents") === null, "Realtime is the default mode and has no simulation panel");
  await page.click("#modeSim"); await page.waitForSelector("#simEvents");
  const nSteps = await page.evaluate(() => window.studio.S.sim.steps.length);
  check(await page.getAttribute("#simEvents", "data-rows") === String(nSteps) && await page.$("#events") === null, "Simulation shows the event list: one row per recorded step", `${nSteps} steps`);
  check(await page.evaluate(() => !!localStorage.getItem("studio-mode")) && (await page.reload(), await page.waitForSelector("#simEvents"), true), "the mode choice persists across a reload");
  await page.click("#first");
  await page.click("#simEvents .sim-ev >> nth=2");
  check(await page.evaluate(() => window.studio.S.step) === 2 && /frame 3 \/ \d+/i.test(await page.textContent("#counter")), "clicking a row moves the frame counter", await page.textContent("#counter"));
  check(await page.$$eval("#simEvents .sim-ev.current", r => r.length) === 1 && /At device/.test(await page.textContent("#simDetail")), "the current row is highlighted and the step card names the device");
  await page.click("#inspectBtn");
  check(await page.$$eval(".pdu", d => d.length) === 1 && await page.getAttribute(".pdu", "data-step") === "2" && await page.evaluate(() => !!window.studio.S.inspect), "Inspect PDU opens the map's inspector on the current step (one state.inspect)");
  await page.click(".pdu-close");
  check(await page.evaluate(() => window.studio.S.inspect) === null && await page.$$eval(".pdu", d => d.length) === 0, "closing the inspector clears state.inspect");
  await page.click("#first");
  const recorded = page.getByRole("table", {name: "Recorded frames"});
  const entryFrame = recorded.getByRole("button", {name: /^Frame \d+, .* → /}).and(page.locator('button[tabindex="0"]'));
  check(await recorded.getByRole("columnheader", {name: "Frame", exact: true}).count() === 1 &&
    await entryFrame.locator("..").getAttribute("role") === "cell", "Simulation exposes named column headers and frame buttons inside cells");
  await tabTo(entryFrame);
  await checkEventControl(entryFrame, "Simulation frame");
  await page.keyboard.press("Enter");
  check(await entryFrame.getAttribute("aria-current") === "step" &&
    await page.locator("#simDetail").getByRole("heading", {name: "Current step", exact: true}).count() === 1 &&
    await page.evaluate(() => document.querySelector("#simDetail .desc").textContent.includes(window.studio.S.sim.steps[window.studio.S.step].desc)),
    "Tab and Enter select a Simulation frame and show its detail");
  await page.keyboard.press("End");
  const lastFrame = recorded.getByRole("button", {name: new RegExp(`^Frame ${nSteps},`)}).and(page.locator(":focus"));
  check(await lastFrame.count() === 1 && await lastFrame.evaluate(el => {
    const table = el.closest('[role="table"]'), rect = el.getBoundingClientRect();
    return rect.top >= table.querySelector(".sim-th").getBoundingClientRect().bottom &&
      rect.bottom <= table.getBoundingClientRect().bottom;
  }), "End reaches the last event and scrolls it below the sticky column headers");
  await page.keyboard.press("Home");
  const groupButton = recorded.getByRole("button", {expanded: true, name: /\d+ frames?$/}).and(page.locator(":focus"));
  check(await groupButton.count() === 1 && await groupButton.locator("..").getAttribute("aria-colspan") === "6", "Home reaches a named group disclosure in a spanning cell");
  await checkEventControl(groupButton, "Simulation group");
  const expandedCount = await recorded.getAttribute("aria-rowcount");
  await page.keyboard.press("Space");
  const collapsedGroup = recorded.getByRole("button", {expanded: false, name: /\d+ frames?$/}).and(page.locator(":focus"));
  check(await collapsedGroup.count() === 1 && +(await recorded.getAttribute("aria-rowcount")) < +expandedCount,
    "Space collapses the group and keeps focus on its button");
  await page.keyboard.press("Enter");
  check(await groupButton.count() === 1 && await recorded.getAttribute("aria-rowcount") === expandedCount, "Enter expands the group again");
  await page.keyboard.press("ArrowDown");
  check(await recorded.getByRole("button", {name: /^Frame \d+,/}).and(page.locator(":focus")).count() === 1, "Down moves from a group to its first frame");
  await page.keyboard.press("Tab");
  check(await recorded.locator(":focus").count() === 0, "Tab leaves the Simulation table");
  const arpN = await page.evaluate(() => window.studio.S.sim.steps.filter(x => x.kind === "arp").length);
  check(arpN > 0 && await page.$$eval("#simEvents .sim-ev .proto", r => r.some(x => /ARP/.test(x.textContent))), "ARP rows are listed before filtering", `${arpN} ARP frames`);
  await page.uncheck('#simFilters input[data-kind="arp"]');
  check(await page.getAttribute("#simEvents", "data-rows") === String(nSteps - arpN) && await page.$$eval("#simEvents .sim-ev .proto", r => !r.some(x => /ARP/.test(x.textContent))), "unchecking ARP removes its rows", `${nSteps - arpN} left`);
  check(await page.$eval('#filters input[data-kind="arp"], #simFilters input[data-kind="arp"]', i => !i.checked), "the chip is the same filter state as the Show checkbox");
  await page.click("#first"); let skipped = true;
  for (let i = 0; i < nSteps - arpN; i++) { await page.click("#step"); if (await page.evaluate(() => window.studio.S.sim.steps[window.studio.S.step].kind) === "arp") skipped = false; }
  check(skipped && await page.evaluate(() => window.studio.S.step) >= 0, "Forward skips the hidden protocol");
  await page.click("#showNone");
  check(await page.getAttribute("#simEvents", "data-rows") === "0", "Show none hides every row");
  await page.click("#showAll");
  check(await page.getAttribute("#simEvents", "data-rows") === String(nSteps), "Show all brings them back");
  await page.click("#first"); await page.selectOption("#jumpKind", "icmp"); await page.click("#jumpNext");
  check(await page.evaluate(() => window.studio.S.sim.steps[window.studio.S.step].kind) === "icmp", "Jump to the next frame of a protocol");
  await page.click("#modeRealtime"); await page.waitForSelector("#events");
  check(await page.$("#simEvents") === null, "switching back to Realtime restores the classic event list");

  // keyboard and accessibility basics
  await page.goto(BASE + "?lab=routed-lan-dns"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.focus('.node[data-node="R1"]');
  check(/router R1/.test(await page.getAttribute('.node[data-node="R1"]', "aria-label")), "devices are focusable with a label");
  await page.keyboard.press("Enter");
  check(await page.evaluate(() => window.studio.S.selected) === "R1" && await page.evaluate(() => document.activeElement.dataset.node) === "R1", "Enter selects the focused device and keeps focus");
  const x0 = await page.evaluate(() => window.studio.S.pos.R1.x);
  await page.keyboard.press("ArrowRight"); await page.keyboard.press("Shift+ArrowRight");
  check(await page.evaluate(() => window.studio.S.pos.R1.x) === x0 + 50 && await page.evaluate(() => document.activeElement.dataset.node) === "R1", "arrow keys move a device (Shift: bigger steps)");
  await page.keyboard.press("c");
  check(await page.isVisible("#console"), "C opens the console on the focused device");
  await page.keyboard.press("Escape");
  await page.focus('#console input'); await page.keyboard.press("Escape");
  check(!(await page.isVisible("#console")), "Escape closes the console");
  await page.focus('.cable-hit >> nth=0'); await page.keyboard.press("Enter");
  check(await page.$$eval("path.cable.cut", l => l.length) === 0 && await page.isVisible(".cable-card"), "Enter on a focused cable selects it (shows its card) and unplugs nothing");
  await page.click('.cable-card [data-act="unplug"]');
  check(await page.$$eval("path.cable.cut", l => l.length) === 1, "the card's Unplug cuts it");
  await page.click('.cable-card [data-act="unplug"]');
  check(await page.$$eval("path.cable.cut", l => l.length) === 0, "… and Replug plugs it back in");
  await page.keyboard.press("Escape");
  check(await page.getAttribute("#play", "aria-label") === await page.evaluate(() => window.studio.S.playing ? "Pause" : "Play") && await page.$("a.skip") !== null, "the play button names the available action and the skip link is present");
  // a phone-width screen
  await page.setViewportSize({width: 390, height: 800});
  await page.goto(BASE + "?lab=bottleneck"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  const phoneMap = page.getByRole("region", {name: "Network map", exact: true});
  const addToggle = page.getByRole("button", {name: "Add device", exact: true});
  const hostModel = page.getByRole("combobox", {name: "Host model", exact: true});
  const zoomIn = page.getByRole("button", {name: "Zoom in", exact: true});
  const fit = page.getByRole("button", {name: "Fit", exact: true});
  const viewOf = () => phoneMap.evaluate(svg => {
    const {left, right, top, height} = svg.getBoundingClientRect();
    const bottom = document.querySelector(".map-controls").getBoundingClientRect().top;
    const bounds = el => {
      const {x, y, width, height} = el.getBBox(), matrix = el.getScreenCTM();
      const a = new DOMPoint(x, y).matrixTransform(matrix), b = new DOMPoint(x + width, y + height).matrixTransform(matrix);
      return a.x >= left && a.y >= top && b.x <= right && b.y <= bottom;
    };
    return {height, top, fits: bounds(svg.querySelector(".network")),
      hiddenNodes: [...svg.querySelectorAll(".node")].filter(n => !bounds(n)).map(n => n.dataset.node)};
  });
  check(!(await hostModel.isVisible()) && await addToggle.getAttribute("aria-expanded") === "false" &&
    await phoneMap.getAttribute("aria-describedby") === "map-help", "phone map has a short name and starts with the device palette closed");
  await tabTo(addToggle); await page.keyboard.press("Space");
  await tabTo(hostModel);
  const modelTarget = await controlContrast(hostModel);
  check(modelTarget.width >= 24 && modelTarget.height >= 24 && modelTarget.text >= 4.5 && modelTarget.focus >= 3 && modelTarget.ring,
    "the phone Add device disclosure exposes a keyboard-reachable model menu", JSON.stringify(modelTarget));
  await page.keyboard.press("Escape");
  check(!(await hostModel.isVisible()) && await addToggle.and(page.locator(":focus-visible")).count() === 1, "Escape closes Add device and returns focus to it");

  const savedPositions = () => page.evaluate(() => JSON.stringify(window.studio.S.pos));
  const phonePositions = await savedPositions();
  for (const mode of ["realtime", "sim"]) {
    await page.evaluate(mode => { window.studio.setMode(mode); scrollTo(0, 0); }, mode);
    const view = await viewOf();
    check(view.height >= 320 && view.top < 300 && view.fits, `390 px ${mode}: the map starts above 300 px, is at least 320 px tall, and the network fits above the zoom buttons`, JSON.stringify(view));
  }
  const tools = page.locator('#tools button:visible, .map-controls button');
  const toolSizes = await tools.evaluateAll(els => els.map(el => [el.textContent.trim(), el.offsetWidth, el.offsetHeight]));
  check(toolSizes.length === 14 && toolSizes.every(([, w, h]) => w >= 24 && h >= 24), "the phone selection, cabling, and map controls all meet the 24 px target size", JSON.stringify(toolSizes));
  await tabTo(zoomIn);
  for (let i = 0; i < 4; i++) await page.keyboard.press("Enter");
  const zoomed = await viewOf();
  const farNode = phoneMap.locator(`.node[data-node="${zoomed.hiddenNodes.at(-1)}"]`);
  check(zoomed.hiddenNodes.length > 0, "zooming in can move devices outside the viewport");
  if (zoomed.hiddenNodes.length) {
    await tabTo(farNode, "Shift+Tab");
    const halo = await farNode.locator(".halo").evaluate(el => {
      const r = el.getBoundingClientRect();
      return {width: r.width, height: r.height, stroke: getComputedStyle(el).stroke};
    });
    check(!(await viewOf()).hiddenNodes.includes(zoomed.hiddenNodes.at(-1)) && halo.width >= 24 && halo.height >= 24 &&
      await farNode.and(page.locator(":focus-visible")).count() === 1, "tabbing to an offscreen device reveals its focused 24 px target at working zoom", JSON.stringify(halo));
    const cable = phoneMap.locator(".cable-hit").first();
    await tabTo(cable, "Shift+Tab");
    const cableFocus = await cable.evaluate(el => {
      const mid = el.getPointAtLength(el.getTotalLength() / 2).matrixTransform(el.getScreenCTM());
      const map = el.ownerSVGElement.getBoundingClientRect(), controls = document.querySelector(".map-controls").getBoundingClientRect();
      const style = getComputedStyle(el), casing = getComputedStyle(el.parentElement.querySelector(".cable-case"));
      return mid.x > map.left && mid.x < map.right && mid.y > map.top && mid.y < controls.top &&
        style.vectorEffect === "non-scaling-stroke" && parseFloat(style.strokeWidth) >= 24 &&
        parseFloat(casing.strokeWidth) === 8 && casing.vectorEffect === "non-scaling-stroke";
    });
    check(cableFocus && await cable.and(page.locator(":focus-visible")).count() === 1, "tabbing to a cable reveals its midpoint and shows a focus ring on its 24 px target");
  }
  await fit.click();
  await page.setViewportSize({width: 430, height: 800});
  await page.waitForFunction(() => document.querySelector("#map").viewBox.baseVal.width === document.querySelector("#map").clientWidth);
  check((await viewOf()).fits && await savedPositions() === phonePositions, "Fit and viewport resizing keep the whole network visible without moving saved devices");
  await page.setViewportSize({width: 390, height: 800});

  const touch = await context.newCDPSession(page);
  try {
    await touch.send("Emulation.setTouchEmulationEnabled", {enabled: true});
    await page.evaluate(() => scrollTo(0, 0));
    const rect = await phoneMap.boundingBox();
    const x = Math.floor(rect.x / 2), y = Math.floor(rect.y + 220);
    const move = (type, y) => touch.send("Input.dispatchTouchEvent", {type, touchPoints: type === "touchEnd" ? [] : [{x, y}]});
    await move("touchStart", y);
    for (let d = 20; d <= 160; d += 20) await move("touchMove", y - d);
    await move("touchEnd");
    await page.waitForFunction(() => scrollY > 30, {}, {timeout: 3000});
    check(await savedPositions() === phonePositions, "a touch swipe beside the map scrolls the page without moving devices");
  } finally {
    await touch.send("Emulation.setTouchEmulationEnabled", {enabled: false});
    await touch.detach();
  }
  const topology = page.getByText("Topology devices and ports", {exact: true});
  await topology.click();
  const selectPc = page.getByRole("button", {name: "Select PC", exact: true});
  await selectPc.press("Enter");
  check(await selectPc.getAttribute("aria-pressed") === "true" && await page.getByRole("form", {name: "Connect ports"}).isVisible(),
    "the phone topology disclosure provides exact device selection and port connection");

  await page.evaluate(() => window.studio.setMode("realtime"));
  await page.goto(BASE + "?lab=vlans"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  const m = await page.evaluate(() => ({sw: document.documentElement.scrollWidth, w: innerWidth, map: document.querySelector("#map").getBoundingClientRect().width, cols: getComputedStyle(document.querySelector("main")).gridTemplateColumns.split(" ").length}));
  check(m.sw <= m.w && m.map > 300 && m.cols === 1, "phone width: one column, no sideways scrolling, map fills the screen", JSON.stringify(m));
  await page.evaluate(() => window.studio.openConsole("SW1"));
  const c = await page.evaluate(() => { const r = document.querySelector("#console").getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; });
  check(c, "the console fits a phone screen");
  // every lab at phone width: no sideways scrolling, every powered device's console prints its running-config, a console rename reaches the map
  const audit = [];
  await eachLab(await page.evaluate(() => window.studio.S.examples.map(e => e.id)), page.viewportSize(), async (page, id) => {
    const r = await page.evaluate(() => { const st = window.studio, bad = [];
      const consoles = st.S.spec.nodes.filter(nd => nd.kind !== "hub");   // a hub has no console
      const locked = nd => !!nd.management?.console?.login;   // a console that asks for a password prints no configuration (lab net-23 starts that way)
      for (const nd of consoles) { st.runInConsole(nd.name, "enable"); st.runInConsole(nd.name, "show running-config");
        const tail = document.querySelector("#consoleOut").textContent.split("show running-config").pop(); const dead = !!document.querySelector('#map .node.unpowered[data-node="' + nd.name + '"]');   // a phone or access point with no power says so and nothing else
        if (locked(nd)) { if (/interface |hostname /.test(tail)) bad.push(nd.name); }
        else if (dead ? !tail.includes("% " + nd.name + " has no power.") : !tail.trim() || /% /.test(tail)) bad.push(nd.name); }
      const n0 = consoles.find(nd => !locked(nd)).name; st.runInConsole(n0, "conf t"); st.runInConsole(n0, "hostname ZZ9");
      return {over: document.documentElement.scrollWidth > innerWidth, bad, renamed: [...document.querySelectorAll('#map .node[data-node="' + n0 + '"] text.name')].map(t => t.textContent).join() === "ZZ9"}; });
    if (r.over || r.bad.length || !r.renamed) audit.push(id + ": " + JSON.stringify(r));
  });
  check(!audit.length, "every lab at phone width: no sideways scroll, consoles work on every device, rename reaches the map", audit.join("; "));
  await page.setViewportSize({width: 1440, height: 950});

  // features merged later: IPv6, DHCP snooping, lossy cables, HTTP, OSPF areas (the engine's own validation specs and examples)
  const vfile = f => JSON.parse(fs.readFileSync(path.join(root, "validate", f)));
  const vload = async (specFile, actionsFile) => page.evaluate(([sp, ac]) => { const ok = window.studio.load(sp, ac, "t"); return {ok, errors: document.querySelector("#errors").hidden ? "" : document.querySelector("#errors").textContent}; },
    [vfile(specFile), actionsFile ? vfile(actionsFile) : []]);
  let r6 = await vload("ipv6/ipv6-lab.json", "ipv6/ipv6-lab.actions.json");
  check(r6.ok && !/The network file has a problem at/.test(r6.errors), "IPv6 lab loads and runs", r6.errors.slice(0, 120));
  const kinds6 = await page.$$eval("#filters input[data-kind]", i => i.map(x => x.dataset.kind));
  check(kinds6.includes("icmp6") && kinds6.includes("ndp"), "IPv6 frames get their own filters (ICMPv6, IPv6 ND)", kinds6.join(","));
  check((await page.$$eval("#events li", l => l.map(x => x.textContent)).catch(() => [])).some(t => /neighbor solicitation/.test(t)) ||
        (await page.evaluate(() => window.studio.S.sim.steps.some(st => /neighbor solicitation/.test(st.desc)))), "IPv6 neighbor solicitation shows in playback");
  await page.evaluate(() => window.studio.select("A"));
  const dev6 = await page.textContent("#device");
  check(/IPv6 addresses/.test(dev6) && /2001:db8:1::a/.test(dev6) && /IPv6 neighbors/.test(dev6), "device panel lists IPv6 addresses and neighbors");
  // IPv6 router advertisements and SLAAC (validate/ipv6/ipv6-ra)
  r6 = await vload("ipv6/ipv6-ra.json", "ipv6/ipv6-ra.actions.json");
  check(r6.ok && !/The network file has a problem at/.test(r6.errors), "IPv6 RA/SLAAC lab loads and runs", r6.errors.slice(0, 120));
  check((await page.$$eval("#filters input[data-kind]", i => i.map(x => x.dataset.kind))).includes("ra"), "RS/RA frames get their own filter");
  check(await page.evaluate(() => window.studio.S.sim.steps.some(st => /router advertisement: prefix/.test(st.desc)) && window.studio.S.sim.steps.some(st => /router solicitation/.test(st.desc))), "router solicitation and advertisement are named in playback");
  const slaacHost = await page.evaluate(() => { const S = window.studio.S; return S.spec.nodes.find(n => n.slaac).name; });
  await page.evaluate(n => { window.studio.select(n); window.studio.goto(window.studio.S.sim.steps.length - 1); }, slaacHost);
  const devRa = await page.textContent("#device");
  check(/from a router advertisement/.test(devRa) && /learned from a router advertisement/.test(devRa), "the SLAAC host shows its learned address and default router", devRa.slice(0, 80));

  await page.goto(BASE + "?lab=dhcp-snooping"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  const swName = await page.evaluate(() => window.studio.S.spec.nodes.find(n => n.dhcpSnooping).name);
  await page.evaluate(n => window.studio.select(n), swName);
  const snoop = await page.textContent("#device");
  check(/DHCP snooping/.test(snoop) && /trusted/.test(snoop) && /server messages dropped/.test(snoop), "switch panel shows DHCP snooping trusted ports and drop counts");

  const rl = await vload("netem/loss.json", "netem/loss.actions.json");
  check(rl.ok && !/The network file has a problem at/.test(rl.errors), "lossy-cable spec loads", rl.errors.slice(0, 120));
  check(await page.$$eval("#map path.cable.lossy", l => l.length) >= 1, "a lossy cable is drawn dotted");
  check((await page.$$eval("#actions li small", l => l.map(x => x.textContent))).some(t => /\d+ lost on arrival/.test(t)), "the action list counts frames lost on arrival");

  const rh = await vload("tcp/tcp-http.json", "tcp/tcp-http.actions.json");
  check(rh.ok && !/The network file has a problem at/.test(rh.errors), "HTTP spec loads", rh.errors.slice(0, 120));
  check(await page.evaluate(() => window.studio.S.sim.steps.some(st => /\(GET \//.test(st.desc))), "an HTTP GET request is named in the frame description");

  const rs = await vload("services/syslog-lan.json", "services/syslog-lan.actions.json");
  check(rs.ok && !/The network file has a problem at/.test(rs.errors), "syslog lab loads", rs.errors.slice(0, 120));
  await page.evaluate(() => { window.studio.select("LOG"); });
  const svcPanel = await page.textContent("#device");
  check(/Services/.test(svcPanel) && /Syslog receiver/.test(svcPanel), "a server's panel lists its syslog receiver", svcPanel.slice(0, 80));

  const rn = await vload("services/ntp-lan.json", "services/ntp-lan.actions.json");
  check(rn.ok && !/The network file has a problem at/.test(rn.errors), "NTP lab loads", rn.errors.slice(0, 120));
  await page.evaluate(() => { window.studio.select("LOG"); window.studio.goto && window.studio.goto(window.studio.S.sim.steps.length); });
  const ntpPanel = await page.textContent("#device");
  const nm = /NTP server \(UDP 123\) at stratum (\d+): (\d+) client quer/.exec(ntpPanel);
  check(nm && +nm[2] > 0, "the NTP server's panel shows its stratum and a query count above 0", ntpPanel.slice(0, 120));

  const rw = await vload("tcp/tcp-window.json", "tcp/tcp-window.actions.json");
  check(rw.ok && !/The network file has a problem at/.test(rw.errors), "TCP window spec loads", rw.errors.slice(0, 120));
  check(await page.evaluate(() => window.studio.S.sim.steps.some(st => /window \d+ B/.test(st.desc))), "TCP segments name the receiver's advertised window");
  check(await page.evaluate(() => window.studio.S.sim.steps.some(st => /window 0 B \(full/.test(st.desc))), "a zero window is called out in the frame description");
  const tcpSpec = JSON.parse(fs.readFileSync(path.join(root, "examples/tcp/spec.json"), "utf8"));
  const recRuns = await page.evaluate(async spec => {
    const {simulate} = window.studio.sim, acts = [{do: "tcp", src: "CLIENT", dst: "10.2.0.10", port: 7, size: 3000}];
    const n = r => r.steps.filter(s => /retransmission|duplicate ACK/.test(s.desc)).length;
    const clean = simulate(spec, acts);
    spec.links[0].push(5, {loss: {toBad: 1, toGood: 1, inBad: 1, inGood: 0}});
    return {hops: clean.steps.length, clean: n(clean), lossy: n(simulate(spec, acts))};
  }, tcpSpec);
  check(recRuns.hops > 20 && recRuns.clean === 0, "a multi-hop TCP transfer without loss has no retransmission or duplicate-ACK flags", JSON.stringify(recRuns));
  check(recRuns.lossy > 0, "the same transfer over a lossy cable is flagged", JSON.stringify(recRuns));
  const rec = await page.evaluate(async () => {
    const {tcpRecovery} = window.studio.sim; const st = new Map();
    const fr = (flags, seq, ack, len) => ({type: "ipv4", ip: {src: "a", dst: "b", proto: "tcp", tcp: {sport: 1, dport: 2, flags, seq, ack, len, win: 100}}});
    return [fr("PA", 1, 1, 10), fr("PA", 11, 1, 10), fr("PA", 1, 1, 10), fr("A", 1, 11, 0), fr("A", 1, 11, 0), fr("A", 1, 11, 0), fr("A", 1, 11, 0)].map(f => tcpRecovery(st, f));
  });
  check(rec[0] === "" && rec[1] === "" && /retransmission/.test(rec[2]), "a repeated sequence number is flagged as a retransmission", rec[2].slice(0, 40));
  check(rec[3] === "" && /duplicate ACK #1/.test(rec[4]) && /duplicate ACK #3.*fast-retransmit/.test(rec[6]), "repeated ACK numbers are numbered duplicate ACKs, the third names fast retransmit");
  const again = await page.evaluate(() => {
    const {tcpRecovery} = window.studio.sim; const st = new Map();
    const fr = (flags, seq, len) => ({type: "ipv4", ip: {src: "a", dst: "b", proto: "tcp", tcp: {sport: 1, dport: 2, flags, seq, ack: 1, len, win: 100}}});
    return [fr("PA", 1, 10), fr("S", 0, 0), fr("PA", 1, 10)].map(f => tcpRecovery(st, f));
  });
  check(again.every(note => note === ""), "a new connection on the same ports is not flagged as a retransmission", again.join("|"));
  const tcpDev = await page.evaluate(() => { const st = window.studio.S.sim.steps.find(x => Object.values(x.state).some(d => d.tcp && d.tcp.length)); return st ? Object.keys(st.state).find(n => st.state[n].tcp) : null; });
  check(!!tcpDev, "a host with a TCP connection has it in its snapshot", String(tcpDev));
  if (tcpDev) {
    await page.evaluate(n => { const S = window.studio.S; S.step = S.sim.steps.findIndex(x => x.state[n] && x.state[n].tcp); window.studio.select(n); }, tcpDev);
    const tp = await page.textContent("#device");
    check(/TCP connections/.test(tp) && /ESTABLISHED|SYN|FIN/.test(tp), "the device panel shows a TCP connections table", tp.slice(0, 120));
  }

  { const hs = JSON.parse(fs.readFileSync(path.join(root, "examples/hsrp-gateway/spec.json"), "utf8")), ha = JSON.parse(fs.readFileSync(path.join(root, "examples/hsrp-gateway/actions.json"), "utf8"));
    const hv = await page.evaluate(([sp, ac]) => { const ok = window.studio.load(sp, ac, "t"); return {ok, errors: document.querySelector("#errors").hidden ? "" : document.querySelector("#errors").textContent}; }, [hs, ha.slice(0, 2)]);
    check(hv.ok && !/The network file has a problem at/.test(hv.errors), "HSRP spec loads", hv.errors.slice(0, 120));
    await page.evaluate(() => { window.studio.select("R1"); window.studio.goto(window.studio.S.sim.steps.length - 1); });
    check(await page.evaluate(() => window.studio.S.sim.steps.some(st => /HSRP v1 hello/.test(st.desc))), "HSRP hellos are named in playback");
    check(await page.$$eval("#filters input[data-kind]", i => i.some(x => x.dataset.kind === "hsrp")), "HSRP frames get a filter checkbox"); }
  const rv = await page.evaluate(([sp, ac]) => { const ok = window.studio.load(sp, ac, "t"); return {ok, errors: document.querySelector("#errors").hidden ? "" : document.querySelector("#errors").textContent}; },
    [vfile("vrrp/vrrp-preempt.net"), [{do: "wait", seconds: 8}, {do: "ping", src: "H1", dst: "10.0.0.254"}, {do: "link", end: "R1:eth0", up: false}, {do: "wait", seconds: 8}, {do: "ping", src: "H1", dst: "10.0.0.254"}]]);
  check(rv.ok && !/The network file has a problem at/.test(rv.errors), "VRRP spec loads", rv.errors.slice(0, 120));
  await page.evaluate(() => { window.studio.select("R1"); window.studio.goto(window.studio.S.sim.steps.length - 1); });
  check(await page.evaluate(() => window.studio.S.sim.steps.some(st => /VRRP advert vrid/.test(st.desc))), "VRRP adverts are named in playback");
  check(await page.$$eval("#filters input[data-kind]", i => i.some(x => x.dataset.kind === "vrrp")), "VRRP frames get a filter checkbox");
  check(await page.$eval("#legend", l => /VRRP/.test(l.textContent)), "the legend lists VRRP");
  check(await page.$eval("#legend", l => !/Spanning tree|DHCP|TCP/.test(l.textContent)), "the legend lists only protocols present in the run");
  check(await page.getByRole("button", {name: "First frame", exact: true}).count() === 1, "the jump-to-start button is named First frame");
  const badWait = await page.$$eval("#actions .action-jump", rows => rows.filter(row =>
    /^(wait|cable)\b/i.test(row.children[1].textContent) && /failed|timed out/i.test(row.textContent)).length);
  check(badWait === 0, "wait and cable actions are not marked as failures", String(badWait));
  await page.evaluate(() => { window.studio.select("R2"); });
  const vp = await page.textContent("#device");
  check(/VRRP/.test(vp) && /MASTER/.test(vp), "after the master is cut, the backup router shows MASTER; a VRRP router's panel shows its group state", vp.slice(0, 100));
  const rng = await page.evaluate(sp => { const ok = window.studio.load(sp, [{do: "wait", seconds: 45}], "t"); return {ok, errors: document.querySelector("#errors").hidden ? "" : document.querySelector("#errors").textContent}; }, vfile("ripng/ripng-chain.json"));
  check(rng.ok && !/The network file has a problem at/.test(rng.errors), "RIPng spec loads", rng.errors.slice(0, 120));
  await page.evaluate(() => { window.studio.select("R2"); window.studio.goto(window.studio.S.sim.steps.length - 1); });
  check(await page.evaluate(() => window.studio.S.sim.steps.some(st => /RIPng response, \d+ route/.test(st.desc))), "RIPng messages are named in playback");
  check(await page.$$eval("#filters input[data-kind]", i => i.some(x => x.dataset.kind === "ripng")), "RIPng frames get a filter checkbox");
  check(/RIPng routes/.test(await page.textContent("#device")), "RIPng routes panel on a RIPng router");

  const ro = await vload("ospf/ospf-areas.net");
  check(ro.ok && !/The network file has a problem at/.test(ro.errors), "OSPF areas spec loads", ro.errors.slice(0, 120));
  await page.evaluate(() => window.studio.select("R2"));
  const osp = await page.textContent("#device");
  check(/Area border router/.test(osp) && /inter-area/.test(osp) && /0\.0\.0\.1/.test(osp), "OSPF panel marks the ABR, shows areas and inter-area routes");
  const rg = await vload("ospf/ospf-ranges.net");
  check(rg.ok && !/The network file has a problem at/.test(rg.errors), "OSPF ranges spec loads", rg.errors.slice(0, 120));
  const abr = await page.evaluate(() => window.studio.S.spec.nodes.find(n => n.ospf && n.ospf.ranges && n.ospf.ranges.length).name);
  await page.evaluate(n => window.studio.select(n), abr);
  check(/area range \(discard\)/.test(await page.textContent("#device")), "OSPF panel shows the area range's discard route on the ABR");
  const rr = await page.evaluate(sp => { const ok = window.studio.load(sp, [{do: "wait", seconds: 60}], "t"); return {ok, errors: document.querySelector("#errors").hidden ? "" : document.querySelector("#errors").textContent}; }, vfile("ospf/ospf-redist.net"));
  check(rr.ok && !/The network file has a problem at/.test(rr.errors), "OSPF redistribution spec loads", rr.errors.slice(0, 120));
  await page.evaluate(() => { window.studio.goto(window.studio.S.sim.steps.length - 1); window.studio.select("R1"); });
  const o1 = await page.textContent("#device");
  check(/OSPF database, area 0\.0\.0\.1/.test(o1) && /OSPF database, AS external/.test(o1), "an OSPF router's panel groups its database by area and lists external LSAs", o1.slice(0, 80));
  check(/asbr-summary/.test(o1) && /summary/.test(o1) && /external E[12]/.test(o1), "the database has summary and ASBR-summary LSAs and routes show their external type");
  await page.evaluate(() => window.studio.select("R3"));
  check(/ASBR/.test(await page.textContent("#device")), "a redistributing router is marked ASBR");

  // lose one segment: the control arms a dropOnce before the first tcp action, the lost frame is marked, retransmission is counted
  await page.goto(BASE + "?lab=tcp"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.click("#lossBox summary");
  await page.selectOption("#lossCable", "CLIENT:eth0"); await page.fill("#lossN", "1"); await page.click("#lossAdd");
  const acts = await page.evaluate(() => window.studio.S.actions);
  check(acts[0].do === "dropOnce" && acts[0].cable === "CLIENT:eth0" && acts[0].dataSegment === 1, "the loss control puts a dropOnce before the first tcp action");
  const lostAt = await page.evaluate(() => window.studio.S.sim.steps.findIndex(s => s.lost));
  check(lostAt >= 0, "playback marks the lost segment");
  await page.evaluate(i => window.studio.goto(i), lostAt);
  check(/Lost on arrival/.test(await page.textContent("#reason")), "the frame description says the segment was lost");
  await page.evaluate(() => { window.studio.select("CLIENT"); window.studio.goto(window.studio.S.sim.steps.length - 1); });
  const tcpTable = await page.textContent("#device");
  check(/fast retx/.test(tcpTable), "the TCP table has a fast retransmit column");

  // share link: the network and actions travel in the URL hash and open again on a fresh page load
  await page.goto(BASE + "?lab=dhcp-router"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  const shHash = await page.evaluate(() => window.studio.shareHash());
  const shBefore = await page.evaluate(() => ({nodes: window.studio.S.spec.nodes.length, actions: window.studio.S.actions.length, steps: window.studio.S.sim.steps.length}));
  check(shHash.startsWith("#share=") && shHash.length < 32000, "a share hash is made and is short enough", String(shHash.length));
  await page.goto(BASE + shHash); await page.reload(); await page.waitForFunction(() => document.body.dataset.ready === "1");
  const shAfter = await page.evaluate(() => ({nodes: window.studio.S.spec.nodes.length, actions: window.studio.S.actions.length, steps: window.studio.S.sim.steps.length, errors: document.querySelector("#errors").hidden}));
  check(shAfter.nodes === shBefore.nodes && shAfter.actions === shBefore.actions && shAfter.steps === shBefore.steps && shAfter.errors, "opening the share link restores the network, its actions and the run", JSON.stringify([shBefore, shAfter]));
  await page.goto(BASE + "#share=garbage"); await page.reload(); await page.waitForFunction(() => document.body.dataset.ready === "1");
  check(/could not be opened/.test(await page.textContent("#errors")), "a broken share link is reported, not thrown");
  await page.goto(BASE + "?lab=dhcp-router"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  const bigHash = await page.evaluate(() => { const st = window.studio, keep = st.S.spec.nodes[0].name;   // a huge spec still gives a hash (chunked base64), not a RangeError
    const big = JSON.parse(JSON.stringify(st.S.spec)); big.note = Array.from({length: 400000}, (_, i) => (i * 2654435761 >>> 0).toString(36)).join(" "); const was = st.S.spec; st.S.spec = big;
    return st.shareHash().then(h => { st.S.spec = was; return h.length; }, e => String(e)); });
  check(typeof bigHash === "number" && bigHash > 32000, "a very large network still makes a hash (so the size message can show)", String(bigHash));
  await page.click("#share"); await page.waitForFunction(() => document.querySelector("#shareMsg").textContent);
  check(/Link copied|Copy the link/.test(await page.textContent("#shareMsg")) && (await page.evaluate(() => location.hash)).startsWith("#share="), "the Share link button puts the link in the address bar");

  // map visuals: icons, port lights, envelopes and the PDU inspector
  await page.goto(BASE + "?lab=routed-lan-dns"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  const mv = await page.evaluate(() => ({nodes: document.querySelectorAll("#map .node").length, icons: document.querySelectorAll("#map .node svg.device-icon").length, lights: document.querySelectorAll("#map .port-light").length, links: window.studio.S.spec.links.length}));
  check(mv.icons === mv.nodes && mv.nodes > 0, "every device draws its SVG icon", `${mv.icons}/${mv.nodes}`);
  check(mv.lights === 2 * mv.links, "every cable end has a port light", `${mv.lights} lights for ${mv.links} cables`);
  await page.click("#step");
  await page.click(".packet-token.current", {force: true});
  check(await page.$$eval(".pdu", d => d.length) === 1 && /Ethernet/.test(await page.textContent('.pdu .layer[data-layer="2"]')), "clicking an envelope opens the inspector with an Ethernet layer card");
  check(await page.$$eval(".pdu .layer", d => d.length) >= 3 && /Raw frame \(JSON\)/.test(await page.textContent(".pdu")), "the inspector shows its layers and the raw fields");
  await page.click(".pdu-close");
  check(await page.$$eval(".pdu", d => d.length) === 0, "the inspector closes");
  const token = page.getByRole("button", {name: /^Inspect frame 1, .+/}).and(page.locator(".packet-token.current"));
  check(await token.and(page.locator(":focus")).count() === 1, "closing the inspector returns focus to the envelope that opened it");
  await page.evaluate(() => document.activeElement.blur());
  await tabTo(token);
  const tokenStyle = await token.evaluate(el => {
    const hit = getComputedStyle(el.querySelector(".packet-hit"));
    const min = getComputedStyle(el.querySelector(".packet-hit-min"));
    return {ring: el.matches(":focus-visible") && parseFloat(hit.strokeWidth) >= 3,
      minimumTarget: min.vectorEffect === "non-scaling-stroke" && parseFloat(min.strokeWidth) >= 24};
  });
  const tokenContrast = await controlContrast(token);
  check(tokenStyle.ring && tokenContrast.focus >= 3 && tokenContrast.border >= 3 && tokenStyle.minimumTarget,
    "the packet token meets boundary and focus contrast and keeps a 24 px hit target when zoomed", JSON.stringify({...tokenStyle, focus: tokenContrast.focus, border: tokenContrast.border}));
  await page.keyboard.press("Enter");
  const inspector = page.getByRole("dialog", {name: "Frame inspector"});
  check(await inspector.getAttribute("data-step") === "0", "Enter on the packet token opens its named inspector");
  check(await inspector.getByRole("button", {name: "Close the inspector"}).and(page.locator(":focus")).count() === 1, "opening the inspector moves focus into it");
  await page.keyboard.press("Escape");
  check(!(await inspector.isVisible().catch(() => false)) && await token.and(page.locator(":focus")).count() === 1, "Escape closes the inspector and returns focus to the packet token");
  await page.keyboard.press("Space");
  check(await inspector.getAttribute("data-step") === "0" && await page.evaluate(() => !window.studio.S.playing), "Space on the packet token opens the inspector without starting playback");
  await page.keyboard.press("Escape");
  await page.click("#reason .frame");
  check(await page.$$eval(".pdu", d => d.length) === 1, "the frame line in the step text opens the inspector");
  await page.click(".pdu-close");
  await page.click("#fit");


  await page.goto(BASE + "?lab=routed-lan-dns");
  await page.waitForFunction(() => document.body.dataset.ready === "1");
  const openDevice = async name => {
    await page.evaluate(name => { if (window.studio.S.selected !== name) window.studio.select(name); }, name);   // select() on the selected device would clear it
    await page.getByRole("button", {name: "Open device", exact: true}).click();
    return page.getByRole("dialog", {name: name + " device window"});
  };
  const captureWindow = async file => {
    if (!process.env.DEVICE_SHOTS) return;
    fs.mkdirSync(process.env.DEVICE_SHOTS, {recursive:true});
    await page.evaluate(() => window.scrollTo(0,0));
    await page.screenshot({path:path.join(process.env.DEVICE_SHOTS,file)});
  };
  await page.setViewportSize({width:1600,height:1000});
  const router = await openDevice("R1");
  check(await router.getByRole("tab").count() === 4 && await router.getByRole("tab", {name: "Services"}).count() === 1, "router has four device tabs (Physical, Config, Services, CLI)");
  await router.getByRole("tab", {name:"Config"}).click();
  await router.getByRole("button", {name:"Interfaces",exact:true}).click();
  await router.getByLabel("IPv4 address / prefix").fill("10.0.0.1/25");
  await router.getByRole("button",{name:"Apply",exact:true}).click();
  check((await router.locator(".dw-log").innerText()).includes("ip address 10.0.0.1/25") &&
    await page.evaluate(() => window.studio.S.spec.nodes.find(n=>n.name==="R1").ifaces.eth0==="10.0.0.1/25"), "Equivalent commands show the applied CLI change");
  await captureWindow("router-config.png");
  await router.getByRole("button",{name:"Close R1"}).click();
  const host = await openDevice("PC1");
  await host.getByRole("tab",{name:"Desktop"}).click();
  await host.getByLabel("IPv4 address / prefix").fill("10.0.0.11/24");
  await host.getByRole("button",{name:"Apply settings"}).click();
  check((await page.locator("#device").innerText()).includes("10.0.0.11"), "Desktop address change updates device panel");
  await host.getByRole("button",{name:"Command Prompt"}).click();
  await paste(host.getByLabel("Prompt command"), "unknowncommand\nipconfig");
  check(/PC1> unknowncommand[\s\S]*not a command[\s\S]*PC1> ipconfig[\s\S]*10\.0\.0\.11/.test(await host.innerText()), "Desktop paste runs each command and prints errors");
  await host.getByLabel("Prompt command").fill("ping 10.0.0.1");
  await host.getByLabel("Prompt command").press("Enter");
  check((await host.innerText()).includes("Reply from 10.0.0.1"), "Desktop ping prints the engine reply");
  {
    const sim = await page.evaluate(() => { const S = window.studio.S, a = S.sim.actions[S.sim.actions.length - 1];
      return {n: S.actions.length, ping: a && /ping/.test(a.title || a.do || JSON.stringify(a)), frames: a ? a.last - a.first + 1 : 0, step: S.step, kinds: S.sim.steps.slice(a.first, a.last + 1).map(x => x.kind), first: a.first}; });
    check(sim.frames >= 2 && sim.kinds.includes("icmp") && sim.step >= sim.first, "a Desktop ping adds its frames to the simulation and selects the first", JSON.stringify(sim));
    check(await page.$$eval("#map .packet-token", t => t.length) >= 1, "the Desktop ping's frame animates on the map (envelope on a cable)");
    await page.click("#modeSim"); await page.waitForSelector("#simEvents");
    check(await page.$$eval("#simEvents .sim-ev .proto", r => r.filter(x => /ICMP/i.test(x.textContent)).length) >= 2, "the Simulation event list shows the Desktop ping's ICMP frames");
    await page.click("#modeRealtime");
  }
  await captureWindow("host-command-prompt.png");
  await host.getByRole("button",{name:"Close PC1"}).click();
  // ftp and nslookup in the Command Prompt: the window shows the prompt the computer is really at, and comes back when they end.
  {
    const open = async () => { const w = await openDevice("PC1"); await w.getByRole("tab", {name: "Desktop"}).click(); await w.getByRole("button", {name: "Command Prompt"}).click(); return w; };
    let w = await open();
    const field = w.locator(".dw-terminal:visible input"), shown = () => w.locator(".dw-terminal:visible pre").innerText(),
      title = () => w.locator(".dw-terminal:visible header").innerText(), at = () => w.locator(".dw-terminal:visible form b").innerText(),
      run = async line => { await field.fill(line); await field.press("Enter"); };
    await run("nslookup");
    check(/Command Prompt/.test(await title()) && !/Remote session/.test(await title()) && (await at()).trim() === ">", "Desktop: nslookup asks at its own prompt in the Command Prompt", (await title()).replace(/\s+/g, " "));
    const back = w.getByRole("button", {name: "Back to Command Prompt"});
    const look = await back.evaluate(el => { const s = getComputedStyle(el); return {ink: s.color, fill: s.backgroundColor}; });
    check(/rgba\(0, 0, 0, 0\)|transparent/.test(look.fill), "Desktop: the Back button's words show on the dark header", JSON.stringify(look));
    await page.getByRole("button", {name: "Close PC1"}).click();
    w = await open();
    check((await at()).trim() === ">", "Desktop: a window closed at nslookup's prompt opens at that prompt again", await at());
    await paste(field, "ftp 10.0.0.1\nann\nSekr3t77\n");
    const kept = await page.evaluate(() => JSON.stringify(window.studio.S.actions) + document.body.innerText);
    check(!kept.includes("Sekr3t77") && /rest of the paste was not run/.test(await shown()), "Desktop: a sign-in pasted at nslookup's prompt is not run", (await shown()).slice(-160));
    await run("quit");
    check((await at()).trim() === "PC1>" && /Default server|No DNS server|no name server/i.test(await shown()), "Desktop: quit returns to the Command Prompt, with what was said still there", await at());
    await page.evaluate(() => window.studio.configureDevice("R1", ["line vty 0 4", "password Vty77x", "login", "transport input telnet"]));
    await run("tel 10.0.0.1");
    check(/Remote session/.test(await title()) && await field.getAttribute("type") === "password", "Desktop: a shortened telnet shows the session and hides the password", (await title()).replace(/\s+/g, " "));
    await run("Vty77x");
    check((await at()).trim() === "R1>" && !(await shown()).includes("Vty77x"), "Desktop: a shortened telnet signs in", await at());
    await run("exit");
    await w.getByRole("button", {name: "Back to Command Prompt"}).click();
    await w.getByRole("tab", {name: "CLI"}).click();
    await w.locator('input[aria-label="CLI command"]:visible').fill("enable"); await w.locator('input[aria-label="CLI command"]:visible').press("Enter");
    await w.locator('input[aria-label="CLI command"]:visible').fill("configure terminal"); await w.locator('input[aria-label="CLI command"]:visible').press("Enter");
    await w.getByRole("tab", {name: "Desktop"}).click(); await w.getByRole("button", {name: "Command Prompt"}).click();
    await run("ftp 10.0.0.1");
    check((await at()).trim() === "PC1>" && /ftp 10\.0\.0\.1\s*\n%/.test(await shown()) && !/Invalid input/.test(await shown()), "Desktop: a failed ftp is answered in the Command Prompt, even after the CLI tab was left in configuration", (await shown()).slice(-160));
    check(!/configure terminal[\s\S]*configure terminal/.test(await shown()) && !/> quit[\s\S]*PC1>enable/.test(await shown()), "Desktop: what is typed in the CLI tab stays out of the Command Prompt", (await shown()).slice(-300));
    await run("ipconfig");
    await field.press("ArrowUp"); await field.press("ArrowUp");
    check(await field.inputValue() === "ftp 10.0.0.1", "Desktop: Up recalls the ftp line", await field.inputValue());
    await field.fill("");
    await page.getByRole("button", {name: "Close PC1"}).click();
  }
  await page.goto(BASE + "?lab=vlans");
  await page.waitForFunction(() => document.body.dataset.ready === "1");
  const swWindow = await openDevice("SW1");
  check(await swWindow.getByRole("tab").count() === 3, "switch has three device tabs");
  await captureWindow("switch-physical.png");

  const httpSpec = JSON.parse(fs.readFileSync(path.join(root,"validate/tcp/tcp-http.json"),"utf8"));
  await page.evaluate(spec => window.studio.load(spec),httpSpec);
  const client = await openDevice("C");
  await client.getByRole("tab",{name:"Desktop"}).click();
  await client.getByRole("button",{name:"Web Browser"}).click();
  await client.getByLabel("Address",{exact:true}).fill("http://10.0.0.2/");
  await client.getByRole("button",{name:"Fetch"}).click();
  check((await client.innerText()).includes("HTTP 200") && (await client.innerText()).includes("hello from S"),"browser receives the simulated HTTP page");
  {
  // ---- Studio forms (fix/studio-forms): console truth, Services tab, config forms, Desktop, authoring, shutdown vs unplug, capture accuracy
  const fixShots = process.env.FIX_SHOTS;
  const fxShot = async name => { if (!fixShots) return; fs.mkdirSync(fixShots, {recursive: true}); await page.screenshot({path: path.join(fixShots, name)}); };
  const fxLab = async id => { await page.goto(BASE + "?lab=" + id); await page.waitForFunction(() => document.body.dataset.ready === "1"); };
  const consoleLog = (dev, cmd) => page.evaluate(([d, c]) => { window.studio.runInConsole(d, c); const log = window.studio.S.sessions.get(d).log; return log.slice(log.lastIndexOf("> " + c) >= 0 ? log.lastIndexOf("> " + c) : log.lastIndexOf(c)); }, [dev, cmd]);
  const specNode = n => page.evaluate(n => JSON.parse(JSON.stringify(window.studio.S.spec.nodes.find(x => x.name === n))), n);
  const fxWin = async name => { await page.evaluate(n => window.studio.openDeviceWindow(n), name); return page.getByRole("dialog", {name: name + " device window"}); };
  const closeWin = name => page.evaluate(n => window.studio.closeDeviceWindow(n), name);
  await page.setViewportSize({width: 1600, height: 1000});

  // console truth: the console reads the same frame as the device panel
  await fxLab("services-lab");
  await page.evaluate(() => window.studio.goto(window.studio.S.sim.steps.length - 1));
  const ntp = await consoleLog("SRV", "show ntp"), sysl = await consoleLog("SRV", "show syslog");
  check(/stratum 2/.test(ntp) && /1 client quer/.test(ntp) && !/not running|off/i.test(ntp), "console: show ntp on services-lab agrees with the traffic (NTP on, one query)", ntp.trim().split("\n")[1] || ntp);
  check(/netmon|<13>/.test(sysl), "console: show syslog on services-lab lists the received message", sysl.trim().split("\n")[1] || sysl);
  await page.evaluate(() => window.studio.goto(-1));
  check(/1 client quer/.test(await consoleLog("SRV", "show ntp")), "console: show ntp reads the running network: rewinding the frame list does not unsend the query");
  await fxLab("l3-switch");
  const route4 = await consoleLog("SW1", "show ip route");
  check(/vlan10/.test(route4) && /vlan30/.test(route4) && /10\.9\.0\.0\/24/.test(route4), "console: show ip route on the L3 switch lists its SVI and static routes");
  await fxLab("ipv6-basics");
  const route6 = await consoleLog("A", "show ipv6 route");
  check(/2001:db8:1::\/64/.test(route6) && !/not configured/i.test(route6), "console: show ipv6 route on an addressed host lists its routes", route6.trim().split("\n")[0]);
  await fxLab("ospf-areas");
  await page.evaluate(() => window.studio.goto(window.studio.S.sim.steps.length - 1));
  check(/Neighbor|Full|FULL/i.test(await consoleLog("R1", "show ip ospf neighbor")), "console: show ip ospf neighbor reads the engine's OSPF state");
  await fxLab("nat-lab");
  await page.evaluate(() => window.studio.goto(window.studio.S.sim.steps.length - 1));
  const nat = await consoleLog("R", "show ip nat translations");
  check(/\d+\.\d+\.\d+\.\d+/.test(nat) && !/^%/m.test(nat), "console: show ip nat translations lists the engine's NAT table at the selected frame", nat.split("\n").slice(1, 3).join(" | "));

  // Services tab: server DHCP, DNS, HTTP; router DHCP relay; read and written through the CLI
  await fxLab("dhcp-router");
  let w = await fxWin("DHCP");
  await w.getByRole("tab", {name: "Services"}).click();
  check((await w.innerText()).includes("10.0.0.100") && (await w.innerText()).includes("10.0.0.110"), "Services: the DHCP pool of the server is shown with its range");
  await w.locator("[data-pool]").first().getByRole("button", {name: "Edit"}).click(); await w.getByLabel("Lease (s)").fill("7200");
  await w.getByRole("button", {name: "Save pool"}).click();
  check((await specNode("DHCP")).services.dhcp.lease === 7200 || (await specNode("DHCP")).services.dhcp.pools?.some(p => p.lease === 7200), "Services: editing a pool goes through the CLI and lands in the spec");
  await w.getByLabel("First", {exact: true}).fill("10.0.0.100"); await w.getByLabel("Last (optional)").fill("10.0.0.105");
  await w.getByRole("button", {name: "Exclude"}).click();
  check(JSON.stringify((await specNode("DHCP")).services.dhcpExcluded) === '[["10.0.0.100","10.0.0.105"]]' && /ip dhcp excluded-address 10\.0\.0\.100 10\.0\.0\.105/.test(await w.locator(".dw-log:visible").innerText()), "Services: excluded addresses are written and the equivalent command is shown");
  await fxShot("services-dhcp-server.png");
  await w.getByRole("button", {name: "HTTP", exact: true}).click();
  await w.getByLabel("Listen on port").fill("8080"); await w.getByRole("button", {name: "Start listener"}).click();
  await w.getByLabel("Page text").fill("Hello class"); await w.getByRole("button", {name: "Save page"}).click();
  const dh = await specNode("DHCP");
  check(dh.services.tcp && dh.services.tcp["8080"] === "http" && dh.services.http && dh.services.http["/"] === "Hello class", "Services: HTTP listener and page are written");
  await fxShot("services-http.png");
  await w.getByRole("button", {name: "Time and logs"}).click();
  await w.getByRole("button", {name: "Turn on"}).first().click();
  check((await specNode("DHCP")).services.ntp === 2, "Services: NTP server on at stratum 2");
  await fxShot("services-time-logs.png");
  await closeWin("DHCP");
  w = await fxWin("WEB");
  await w.getByRole("tab", {name: "Services"}).click(); await w.getByRole("button", {name: "DNS", exact: true}).click();
  await w.getByLabel("Name", {exact: true}).fill("intranet.school.lan"); await w.getByLabel("IPv4 address", {exact: true}).fill("10.1.0.53");
  await w.getByRole("button", {name: "Add record"}).click();
  check((await specNode("WEB")).services.dns["intranet.school.lan"] === "10.1.0.53", "Services: a DNS record is added");
  await fxShot("services-dns.png");
  await closeWin("WEB");
  w = await fxWin("R1");
  await w.getByRole("tab", {name: "Services"}).click();
  await w.getByLabel("DHCP server address").fill("10.0.0.2"); await w.getByRole("button", {name: "Add helper"}).click();
  check((await specNode("R1")).services?.dhcpRelay?.server === "10.0.0.2", "Services: a router's ip helper-address per interface is written");
  await w.getByLabel("Network (sets the range)").fill("10.1.0.0/24"); await w.getByLabel("Pool name").fill("LAN2");
  await w.getByRole("button", {name: "Save pool"}).click();
  check(!!(await specNode("R1")).services?.dhcp, "Services: a router DHCP pool is created from its network");
  await fxShot("services-router-dhcp.png");
  await closeWin("R1");

  // Config forms: SVI, subinterface, static route distance on an L3 switch, native VLAN, atomic VLAN form, IPv6, prefix-based OSPF
  await fxLab("l3-switch");
  w = await fxWin("SW1");
  await w.getByRole("tab", {name: "Config"}).click(); await w.getByRole("button", {name: "VLAN interfaces"}).click();
  await w.getByLabel("VLAN id").fill("40"); await w.getByLabel("IPv4 address / prefix").fill("10.0.40.1/24");
  await w.getByRole("button", {name: "Create"}).click();
  check((await specNode("SW1")).ifaces.vlan40 === "10.0.40.1/24", "Config: an SVI is created (interface vlan40 and its address)");
  await fxShot("config-svi.png");
  await w.getByRole("button", {name: "Static routes"}).click();
  await w.getByLabel("Destination prefix").fill("10.7.0.0/24"); await w.getByLabel("Next hop").fill("10.0.40.9"); await w.getByLabel("Distance (optional)").fill("200");
  await w.getByRole("button", {name: "Add", exact: true}).click();
  check(JSON.stringify((await specNode("SW1")).routes.at(-1)) === '["10.7.0.0/24","10.0.40.9",200]', "Config: a static route with an administrative distance on an L3 switch");
  await fxShot("config-static-routes.png");
  await w.getByRole("button", {name: "Interfaces", exact: true}).click();
  await w.getByLabel("Interface").selectOption("tr0");
  await w.getByLabel("Port mode").selectOption("Trunk");
  await w.getByLabel("Allowed VLANs").fill("10,20"); await w.getByLabel("Native VLAN (untagged)").fill("10");
  await w.getByRole("button", {name: "Apply", exact: true}).click();
  check((await specNode("SW1")).vlans.tr0.native === 10, "Config: the native VLAN is set in the device window");
  await fxShot("config-native-vlan.png");
  const atomic = await page.evaluate(() => { const before = JSON.stringify(window.studio.S.spec.nodes.find(n => n.name === "SW1"));
    const r = window.studio.configureDevice("SW1", ["interface tr0", "switchport mode access", "switchport access vlan notanumber"]);
    return {err: !!r.error, same: JSON.stringify(window.studio.S.spec.nodes.find(n => n.name === "SW1")) === before}; });
  check(atomic.err && atomic.same, "Config: a refused second command undoes the first (the VLAN form is all or nothing)");
  await closeWin("SW1");
  await fxLab("intervlan-roas");
  w = await fxWin("R");
  await w.getByRole("tab", {name: "Config"}).click(); await w.getByRole("button", {name: "Subinterfaces"}).click();
  await w.getByLabel("VLAN id").fill("30"); await w.getByLabel("IPv4 address / prefix").fill("10.0.30.1/24");
  await w.getByRole("button", {name: "Create"}).click();
  check((await specNode("R")).ifaces["eth0.30"] === "10.0.30.1/24", "Config: a router subinterface is created from a VLAN id");
  await fxShot("config-subinterface.png");
  await w.getByRole("button", {name: "Interfaces", exact: true}).click();
  await w.getByLabel("IPv6 address / prefix").fill("2001:db8:30::1/64"); await w.getByRole("button", {name: "Apply IPv6"}).click();
  check((await specNode("R")).ifaces6?.eth0 === "2001:db8:30::1/64", "Config: an IPv6 address on an interface");
  await fxShot("config-ipv6.png");
  await w.getByRole("button", {name: "Static routes"}).click();
  await w.getByLabel("IPv6 destination").fill("::/0");
  await w.getByLabel("IPv6 gateway").fill("fe80::1");
  await w.getByLabel("Exit interface").selectOption("eth0");
  await w.getByLabel("IPv6 distance").fill("20");
  await w.getByRole("button", {name: "Add IPv6 route"}).click();
  check(JSON.stringify((await specNode("R")).routes6) === '[["::/0","fe80::1",20,"eth0"]]', "Config: IPv6 floating default via a link-local gateway");
  await w.getByRole("row").filter({hasText: "fe80::1"}).getByRole("button", {name: "Remove"}).click();
  check(!(await specNode("R")).routes6, "Config: remove the scoped IPv6 default");
  await closeWin("R");
  await fxLab("ospf-areas");
  w = await fxWin("R1");
  await w.getByRole("tab", {name: "Config"}).click(); await w.getByRole("button", {name: "Routing protocols"}).click();
  const prot = await w.innerText();
  check(/OSPF running through network 10\.0\.0\.0\/8/.test(prot) && /Remove network 10\.0\.0\.0\/8 on eth0/.test(prot), "Config: OSPF shows as running through a prefix statement that covers the interface");
  await fxShot("config-routing-protocols.png");
  await w.getByRole("button", {name: /Remove network 10\.0\.0\.0\/8 on eth0/}).click();
  check(!(await specNode("R1")).ospf?.networks?.some(x => (x.network || x) === "10.0.0.0/8"), "Config: removing it removes the prefix statement");
  await closeWin("R1");

  // PC Desktop: DHCP status, Renew, Command Prompt through the CLI, browser with a port
  await fxLab("dhcp-router");
  w = await fxWin("PC1");
  await w.getByRole("tab", {name: "Desktop"}).click();
  const st0 = await w.getByRole("status", {name: "DHCP status"}).innerText();
  check(/address acquired/i.test(st0) && /10\.0\.0\.100/.test(st0), "Desktop: this lab scripts its own dhcp action; the network is live, so the lease it obtained is shown", st0.replace(/\s+/g, " ").slice(0, 160));
  await fxShot("desktop-dhcp-status-none.png");
  await w.getByRole("button", {name: "Renew"}).click();
  const bound = await w.locator(".dw-status").innerText();
  check(await w.locator('[data-dhcp="bound"]').count() === 1 && /10\.0\.0\.100/.test(bound) && /Gateway\s*10\.0\.0\.1/.test(bound) && /DNS server\s*10\.1\.0\.53/.test(bound) && /lease 3600 s/.test(bound), "Desktop: Renew acquires a lease and shows address, gateway, DNS server and lease", bound.replace(/\s+/g, " ").slice(0, 160));
  await fxShot("desktop-dhcp-status-bound.png");
  check(await w.getByRole("button", {name: "Release"}).isEnabled() && await w.getByRole("button", {name: "Details"}).isEnabled(), "Desktop: Release and Details are enabled (the merged CLI has ipconfig /release and /all)");
  const actsBefore = await page.evaluate(() => window.studio.S.sim.actions.map(a => a.action.do));
  check(actsBefore.filter(d => d === "dhcp").length === 1 && actsBefore.filter(d => d === "dhcpRenew").length === 1, "Desktop: Renew uses ipconfig /renew (one dhcpRenew action; the lab's own dhcp action is the only DORA)", actsBefore.join(","));
  await w.getByRole("button", {name: "Details"}).click();
  const details = await w.locator(".dw-pre").last().innerText();
  check(/Lease expires in/.test(details) && /DNS servers: 10\.1\.0\.53/.test(details), "Desktop: Details (ipconfig /all) shows the lease timers and the DNS server");
  await w.getByRole("button", {name: "Release"}).click();
  await page.evaluate(() => window.studio.goto(window.studio.S.sim.steps.length - 1));
  const relPing = await page.evaluate(() => window.studio.runCli("PC1", "ping 10.1.0.53").output);
  check(/No answer/.test(relPing), "Desktop: after ipconfig /release the address is gone and ping fails (nothing silently asks again)", relPing);
  await w.getByRole("button", {name: "Renew"}).click();
  await w.getByRole("button", {name: "Command Prompt"}).click();
  await w.getByLabel("Prompt command").fill("ipconfig"); await w.getByLabel("Prompt command").press("Enter");
  await w.getByLabel("Prompt command").fill("ping 10.1.0.53"); await w.getByLabel("Prompt command").press("Enter");
  await w.getByLabel("Prompt command").fill("tracert 10.1.0.53"); await w.getByLabel("Prompt command").press("Enter");
  const pr = await w.locator(".dw-terminal pre").last().innerText();
  check(/eth0/.test(pr) && /Reply from|answered/.test(pr) && /10\.0\.0\.1/.test(pr), "Desktop: Command Prompt routes ipconfig, ping and tracert to the device CLI", pr.replace(/\s+/g, " ").slice(-90));
  await fxShot("desktop-command-prompt.png");
  await closeWin("PC1");
  // PC Command Prompt: ssh opens a remote session on the router, with a masked password, and Back returns to the prompt
  await fxLab("device-security");
  await page.evaluate(() => window.studio.configureDevice("SW1", ["username student secret remote-lab", "ip domain-name lab.test", "crypto key generate rsa", "ip ssh version 2", "line vty 0 4", "login local", "transport input ssh"]));
  w = await fxWin("PC1");
  await w.getByRole("tab", {name: "Desktop"}).click();
  await w.getByRole("button", {name: "Command Prompt"}).click();
  await w.getByLabel("Prompt command").fill("ssh -l student 192.0.2.2"); await w.getByLabel("Prompt command").press("Enter");
  check(await w.getByLabel("CLI command").getAttribute("type") === "password", "Desktop: ssh at the Command Prompt asks for a masked password", (await w.locator(".dw-terminal").last().innerText()).slice(-200));
  await w.getByLabel("CLI command").fill("remote-lab"); await w.getByLabel("CLI command").press("Enter");
  check(/SW1>/.test(await w.locator(".dw-terminal b").last().innerText()), "Desktop: after the password the Command Prompt holds the router's session");
  await w.getByRole("button", {name: "Back to Command Prompt"}).click();
  check(await w.getByLabel("Prompt command").count() === 1, "Desktop: Back to Command Prompt leaves the remote session");
  await closeWin("PC1");
  await fxLab("dhcp-router");
  await page.evaluate(() => { const s = JSON.parse(JSON.stringify(window.studio.S.spec)); const sv = s.nodes.find(n => n.name === "WEB"); sv.services = {...sv.services, tcp: {"8080": "http"}, http: {"/": "web on 8080\n"}}; window.studio.load(s); });
  w = await fxWin("PC1");
  await w.getByRole("tab", {name: "Desktop"}).click(); await w.getByRole("button", {name: "Web Browser"}).click();
  await w.getByLabel("Address", {exact: true}).fill("http://10.1.0.53:8080/");
  await w.getByRole("button", {name: "Fetch"}).click();
  check(/HTTP 200/.test(await w.innerText()) || /No route|failed|no/i.test(await w.locator(".dw-page").innerText()), "Desktop: the browser accepts a port in the URL and reports the result");
  await w.getByLabel("Address", {exact: true}).fill("http://www.school.lan:8080/");
  await w.getByRole("button", {name: "Fetch"}).click();
  const hostPage = await w.locator(".dw-page").innerText();
  check(/HTTP 200/.test(hostPage) && /www\.school\.lan is 10\.1\.0\.53/.test(hostPage) && /web on 8080/.test(hostPage), "Desktop: a host name is resolved by a real DNS query (nslookup) and the page is fetched", hostPage.replace(/\s+/g, " ").slice(0, 120));
  await fxShot("desktop-browser-hostname.png");
  await closeWin("PC1");
  // an HTML page is drawn, not shown as text, and a script in it does not run
  await page.evaluate(() => { const s = JSON.parse(JSON.stringify(window.studio.S.spec)); const sv = s.nodes.find(n => n.name === "WEB"); sv.services.http = {"/": "<h1>Welcome</h1><p>Class server</p>"}; window.studio.load(s); });
  w = await fxWin("PC1");
  await w.getByRole("tab", {name: "Desktop"}).click(); await w.getByRole("button", {name: "Web Browser"}).click();
  await w.getByLabel("Address", {exact: true}).fill("http://10.1.0.53:8080/");
  await w.getByRole("button", {name: "Fetch"}).click();
  const frame = w.frameLocator("iframe.dw-render");
  check(/Welcome/.test(await frame.locator("h1").innerText()) && await page.locator("iframe.dw-render").getAttribute("sandbox") === "", "Desktop: an HTML page is rendered in a frame that runs no scripts");
  await closeWin("PC1");

  // FTP and Email use the same network as the other Desktop tools.
  await page.evaluate(spec => {
    const server = spec.nodes.find(n => n.name === "S");
    server.services = {...server.services, ftp: {users: {student: "practice"}, files: {"lesson.txt": "File from S"}},
      mail: {users: {"student@lab.test": "practice"}}};
    window.studio.load(spec);
  }, httpSpec);
  w = await fxWin("C");
  await w.getByRole("tab", {name: "Desktop"}).click();
  await w.getByRole("button", {name: "FTP", exact: true}).click();
  await w.getByLabel("Server", {exact: true}).fill("10.0.0.2");
  await w.getByLabel("Username", {exact: true}).fill("student");
  await w.getByLabel("Password", {exact: true}).fill("practice");
  await w.getByLabel("Mode", {exact: true}).selectOption("active");
  await w.getByLabel("Action", {exact: true}).selectOption("get");
  await w.getByLabel("File name", {exact: true}).fill("lesson.txt");
  await w.getByRole("button", {name: "Get file"}).click();
  check(/File from S/.test(await w.innerText()), "Desktop FTP retrieves a file in active mode");
  await w.getByRole("button", {name: "Email", exact: true}).click();
  await w.getByLabel("Outgoing server (SMTP)", {exact: true}).fill("10.0.0.2");
  await w.getByLabel("Incoming server (POP3)", {exact: true}).fill("10.0.0.2");
  await w.getByLabel("Email address", {exact: true}).fill("student@lab.test");
  await w.getByLabel("Password", {exact: true}).fill("practice");
  await w.getByLabel("To", {exact: true}).fill("student@lab.test");
  await w.getByLabel("Subject", {exact: true}).fill("Lab message");
  await w.getByLabel("Message", {exact: true}).fill("Hello from the PC.");
  await w.getByRole("button", {name: "Send", exact: true}).click();
  check(/Message sent/.test(await w.innerText()), "Desktop Email sends through SMTP");
  await w.getByRole("button", {name: "Receive", exact: true}).click();
  const message = w.getByText("Lab message — student@lab.test", {exact: true});
  await message.click();
  check(/Hello from the PC/.test(await w.innerText()), "Desktop Email retrieves the message through POP3");
  await closeWin("C");

  // Lab net-32 in the browser window and with Check my work, by mouse and by keyboard only; the text editor keeps a student's text.
  {
    const answer = {};
    let device = null;
    for (const l of fs.readFileSync(path.join(root, "examples/net-32-http-and-https/answer.cfg"), "utf8").split("\n")) {
      const m = /^! ===== (\S+)/.exec(l);
      if (m) { device = m[1]; answer[device] = []; } else if (device && l.trim() && !l.startsWith("!")) answer[device].push(l);
    }
    const solve = async () => {
      await fxLab("net-32-http-and-https");
      for (const [name, lines] of Object.entries(answer)) await page.evaluate(([n, ls]) => window.studio.configureDevice(n, ls), [name, lines]);
      await page.evaluate(() => window.studio.advance(60));
    };
    /** Tab (or Shift+Tab) until `target` has the focus, without the mouse. */
    const tabTo = async (target, key = "Tab") => {
      for (let i = 0; i < 200; i++) { if (await target.evaluate(e => e === document.activeElement)) return true; await page.keyboard.press(key); }
      return false;
    };
    const fetched = async (win, url) => (await win.locator(".dw-page").innerText()).replace(/\s+/g, " ");
    await solve();
    w = await fxWin("PC1");
    await w.getByRole("tab", {name: "Desktop"}).click(); await w.locator('[data-tool="Web Browser"]').click();
    await w.getByLabel("Address", {exact: true}).fill("https://www.school.lan");
    await w.getByRole("button", {name: "Fetch"}).click();
    const byMouse = await fetched(w);
    check(/HTTPS 200/.test(byMouse) && /Certificate: www\.school\.lan/.test(byMouse) && /Locker code 4821/.test(byMouse), "net-32: the browser window opens the page over HTTPS with the mouse", byMouse.slice(0, 160));
    await closeWin("PC1");
    await page.locator("#checkRun").click();
    await page.getByText("All checks pass.", {exact: false}).waitFor({timeout: 30000}).catch(() => {});
    check(await page.getByText("All checks pass.", {exact: false}).count() === 1, "net-32: Check my work passes the finished lab, clicked");

    await solve();
    w = await fxWin("PC1");
    let reached = await tabTo(w.getByRole("tab", {name: "Physical"})) || await tabTo(w.getByRole("tab", {name: "Physical"}), "Shift+Tab");
    for (let i = 0; i < 8 && reached && await w.getByRole("tab", {name: "Desktop"}).getAttribute("aria-selected") !== "true"; i++) await page.keyboard.press("ArrowRight");
    reached = reached && await tabTo(w.locator('[data-tool="Web Browser"]')); await page.keyboard.press("Enter");
    reached = reached && await tabTo(w.getByLabel("Address", {exact: true})); await page.keyboard.press("ControlOrMeta+a"); await page.keyboard.type("https://www.school.lan"); await page.keyboard.press("Enter");
    const byKeys = await fetched(w);
    check(reached && /HTTPS 200/.test(byKeys) && /Locker code 4821/.test(byKeys), "net-32: the browser window opens the page over HTTPS with the keyboard only", byKeys.slice(0, 160));
    await page.keyboard.press("Escape");
    const onCheck = await tabTo(page.locator("#checkRun")) || await tabTo(page.locator("#checkRun"), "Shift+Tab");
    await page.keyboard.press("Enter");
    await page.getByText("All checks pass.", {exact: false}).waitFor({timeout: 30000}).catch(() => {});
    check(onCheck && await page.getByText("All checks pass.", {exact: false}).count() === 1, "net-32: Check my work runs from the keyboard");

    // Unsaved text in the editor is lost with the project, so replacing the project asks, also when nothing else has changed.
    await fxLab("net-32-http-and-https");
    w = await fxWin("PC1");
    await w.getByRole("tab", {name: "Desktop"}).click(); await w.locator('[data-tool="Text Editor"]').click();
    await w.locator("textarea").fill("only here");
    await page.evaluate(() => window.studio.newBlankProject());
    check(await page.getByRole("alertdialog", {name: "Replace unsaved project?"}).count() === 1, "text editor: New asks before it drops unsaved text");
    check(/Text Editor on PC1/.test(await page.locator("#projectDialogDescription").innerText()), "text editor: the question names the computer");
    await page.keyboard.press("Escape");
    check(await w.count() === 1 && await w.locator("textarea").inputValue() === "only here", "text editor: cancelling New keeps the text");
    await w.locator("textarea").fill("");
    await closeWin("PC1");

    // The text editor never writes an old copy over a newer file without asking.
    const asked = []; let answerWith = false;
    const onDialog = d => { asked.push(d.message()); return answerWith ? d.accept() : d.dismiss(); };
    page.on("dialog", onDialog);
    const prompt = line => page.evaluate(l => window.studio.runCli("PC1", l).output, line);
    w = await fxWin("PC1");
    await w.getByRole("tab", {name: "Desktop"}).click(); await w.locator('[data-tool="Text Editor"]').click();
    const form = w.getByRole("form", {name: "Text file"}), box = form.locator("textarea"), saveAs = form.getByLabel("Save as");
    const save = () => form.getByRole("button", {name: "Save", exact: true}).click();
    const notice = w.getByRole("alert").filter({hasText: "after you opened it"});
    await saveAs.fill("n.txt"); await box.fill("first"); await save();
    check(await notice.count() === 0 && await prompt("type n.txt") === "first", "text editor: saving a new file raises no notice");
    await prompt("echo from the prompt > n.txt");
    check(await notice.count() === 1 && /n\.txt changed/.test(await notice.innerText()), "text editor: says so when the open file changed at the Command Prompt");
    await box.fill("mine"); await save();
    check(await prompt("type n.txt") === "from the prompt", "text editor: Save does not overwrite the newer file before the student has chosen");
    await notice.getByRole("button", {name: "Load the new text"}).click();
    check(await box.inputValue() === "from the prompt" && await notice.count() === 0, "text editor: Load the new text shows the newer file");
    await box.fill("my version");
    await prompt("echo newer still > n.txt");
    await notice.getByRole("button", {name: "Keep my text"}).click();
    check(await box.inputValue() === "my version" && await notice.count() === 0, "text editor: Keep my text keeps the student's text");
    check(await box.evaluate(e => e === document.activeElement), "text editor: after the choice the keyboard is in the text");
    await save();
    check(await prompt("type n.txt") === "my version", "text editor: after choosing, Save writes the student's text");
    await prompt("ren n.txt moved.txt");
    check(await notice.count() === 1 && /deleted or renamed/.test(await notice.innerText()), "text editor: says so when the open file was renamed or deleted");
    await notice.getByRole("button", {name: "Keep my text"}).click();
    await save();
    check(await prompt("type n.txt") === "my version" && await prompt("type moved.txt") === "my version", "text editor: kept text can be saved again under its name");

    // Closing a window with unsaved text asks first.
    await box.fill("not saved yet");
    await w.getByRole("button", {name: "Close PC1"}).click();
    check(asked.length === 1 && await w.count() === 1 && await box.inputValue() === "not saved yet", "text editor: the close button asks first and Cancel keeps the window and the text", asked.join(" | "));
    await box.focus(); await page.keyboard.press("Escape");
    check(asked.length === 2 && await w.count() === 1, "text editor: Escape asks first too");
    answerWith = true;
    await page.keyboard.press("Escape");
    check(asked.length === 3 && await w.count() === 0, "text editor: OK closes the window");
    w = await fxWin("PC1");
    await w.getByRole("button", {name: "Close PC1"}).click();
    check(asked.length === 3 && await w.count() === 0, "text editor: a window with nothing unsaved closes without a question");
    page.off("dialog", onDialog);

    // The same notice after FTP fetches over the open file, and after Undo takes a save back.
    await solve();
    await page.evaluate(() => window.studio.configureDevice("SRV", ["service ftp", "ftp user ana Secret1"]));
    w = await fxWin("PC1");
    await w.getByRole("tab", {name: "Desktop"}).click(); await w.locator('[data-tool="Text Editor"]').click();
    await saveAs.fill("n.txt"); await box.fill("sent to the server"); await save();
    const transfer = operation => page.evaluate(o => window.studio.runCli("PC1", `ftp 10.32.0.2 passive ana Secret1 ${o} n.txt`).output, operation);
    await transfer("put");
    await box.fill("changed here"); await save();
    await transfer("get");
    check(await notice.count() === 1, "text editor: says so when FTP fetched over the open file");
    await notice.getByRole("button", {name: "Load the new text"}).click();
    check(await box.inputValue() === "sent to the server", "text editor: the fetched text is what Load shows");
    await box.fill("saved after the fetch"); await save();
    await saveAs.fill("u.txt"); await box.fill("one"); await save();
    await box.fill("two"); await save();
    await page.getByRole("button", {name: "Undo", exact: true}).evaluate(e => e.click());   // the window covers the toolbar
    check(await notice.count() === 1 && await prompt("type u.txt") === "one", "text editor: says so when Undo took a save back");
    await closeWin("PC1");

    // A certificate name the server cannot take is explained in plain words.
    w = await fxWin("SRV");
    await w.getByRole("tab", {name: "Services"}).click(); await w.getByRole("button", {name: "HTTP", exact: true}).click();
    await w.getByLabel("Name on the certificate").fill("my school"); await w.getByRole("button", {name: "Save name"}).click();
    const panel = await w.locator(".dw-content", {hasText: "Listening on:"}).innerText();
    check(/letters, numbers, dots and dashes/.test(panel) && !/Invalid input/.test(panel), "Services: a bad certificate name is explained in plain words", (panel.match(/[^\n]*(Invalid|letters)[^\n]*/) || [""])[0]);
    check(!/encrypted/.test(panel), "Services: the HTTPS description does not call the model encryption");
    await closeWin("SRV");
  }

  // Simulation authoring
  await fxLab("routed-lan-dns");
  await page.locator("#pduBox summary").click();
  check(await page.locator("#pduAdd").isEnabled(), "Send a packet is enabled when two devices have addresses");
  const nBefore = await page.evaluate(() => window.studio.S.actions.length);
  await page.selectOption("#pduSrc", "PC1"); await page.selectOption("#pduProto", "udp"); await page.fill("#pduPort", "53");
  await page.click("#pduAdd");
  const added = await page.evaluate(() => window.studio.S.actions.at(-1));
  check(await page.evaluate(() => window.studio.S.actions.length) === nBefore + 1 && added.do === "udp" && added.src === "PC1" && added.port === 53, "Send a packet appends a UDP action", JSON.stringify(added));
  await page.selectOption("#pduProto", "http"); await page.click("#pduAdd");
  check((await page.evaluate(() => window.studio.S.actions.at(-1))).http === "/", "Send a packet: HTTP appends a TCP action with a GET");
  await fxShot("authoring-add-pdu.png");
  await page.locator("#eventBox summary").click();
  await page.selectOption("#evKind", "down"); await page.fill("#evAt", "30"); await page.click("#evAdd");
  const evs = await page.evaluate(() => window.studio.S.actions.slice(-2));
  check(evs[0].do === "wait" && evs[1].do === "link" && evs[1].up === false, "Scheduled event: link down at t = 30 s adds a wait and a link action", JSON.stringify(evs));
  await page.selectOption("#evKind", "wait"); await page.fill("#evSecs", "5"); await page.click("#evAdd");
  check((await page.evaluate(() => window.studio.S.actions.at(-1))).do === "wait", "Scheduled event: a plain wait is added");
  await page.selectOption("#evKind", "up"); await page.fill("#evAt", "1"); await page.click("#evAdd");
  check(await page.evaluate(() => /already passed/.test(document.querySelector("#errors").textContent)), "Scheduled event: a time in the past is refused with the reason");
  await fxShot("authoring-scheduled-event.png");
  await fxLab("vlans");
  await page.locator("#lossBox summary").click();
  check(await page.locator("#lossAdd").isDisabled() && /no TCP action|TCP/.test(await page.locator("#lossWhy").innerText()), "Lose one segment is disabled with its reason when there is no TCP action");

  // shutdown is not unplugging; the cable card edits delay
  await fxLab("routed-lan-dns");
  w = await fxWin("R1");
  await w.getByRole("tab", {name: "Config"}).click(); await w.getByRole("button", {name: "Interfaces", exact: true}).click();
  await w.getByRole("button", {name: "Shut down"}).click();
  const sd = await page.evaluate(() => ({shut: [...window.studio.S.shut], cut: [...window.studio.S.cut]}));
  check(sd.shut.length === 1 && sd.cut.length === 0, "Shutdown on a router is recorded as a shutdown, not an unplugged cable", JSON.stringify(sd));
  await closeWin("R1");
  await page.evaluate(i => window.studio.selectCable({kind: "link", i}), sd.shut[0]);
  await page.waitForSelector(".cable-card");
  check(/Shut down/.test(await page.locator(".cable-card dd.warn").innerText()) && await page.locator('.cable-card [data-act="unplug"]').innerText() === "Bring up", "Cable card: a shut-down cable reads \"Shut down\" and offers Bring up");
  check(await page.locator("#map .port-dot.admin").count() >= 1 && await page.locator("#map .shutmark").count() === 1, "Map: a shut-down cable has its own mark and its port lights are distinct from unplugged");
  await fxShot("shutdown-vs-unplug-shutdown.png");
  await page.click('.cable-card [data-act="unplug"]');
  await page.evaluate(() => window.studio.toggleCut(1)); await page.evaluate(() => window.studio.selectCable({kind: "link", i: 1}));
  await page.waitForSelector(".cable-card");
  check(/Unplugged/.test(await page.locator(".cable-card dd.bad").innerText()) && await page.evaluate(() => window.studio.S.shut.size) === 0 && await page.locator("#map .shutmark").count() === 0, "Cable card: an unplugged cable reads Unplugged and is not a shutdown");
  await fxShot("shutdown-vs-unplug-unplugged.png");
  await page.evaluate(() => window.studio.toggleCut(1)); await page.evaluate(() => window.studio.selectCable({kind: "link", i: 0}));
  await page.waitForSelector(".cable-card");
  await page.fill('.cable-card input[name="delay"]', "7"); await page.click('.cable-card [data-delay="set"]');
  check(await page.evaluate(() => window.studio.S.spec.links[0][2]) === 7, "Cable card: the delay can be edited");
  await fxShot("cable-card-delay.png");

  // capture accuracy
  const specHttp = JSON.parse(JSON.stringify(httpSpec)); specHttp.nodes[2].services.tcp = {"80": "echo", "8080": "http"};
  await page.evaluate(([s, a]) => window.studio.load(s, a), [specHttp, [{do: "tcp", src: "C", dst: "10.0.0.2", port: 80}, {do: "tcp", src: "C", dst: "10.0.0.2", port: 8080, http: "/"}]]);
  const kinds = await page.evaluate(() => { const S = window.studio.S; return S.sim.actions.map(a => S.sim.steps.slice(a.first, a.last + 1).map(s => s.kind)); });
  check(!kinds[0].includes("http") && kinds[1].includes("http"), "Capture: HTTP is labelled by its payload (an echo on port 80 is not HTTP; HTTP on 8080 is)", JSON.stringify(kinds.map(k => [...new Set(k)])));
  await fxLab("tcp-recovery");
  const lostStep = await page.evaluate(() => window.studio.S.sim.steps.findIndex(s => s.lost));
  await page.evaluate(i => { window.studio.goto(i); window.studio.openInspector(i); }, lostStep);
  await page.waitForSelector(".pdu");
  check(/Lost on arrival at/.test(await page.locator(".pdu").innerText()) && !/Received on/.test(await page.locator(".pdu").innerText()), "Capture: a lost frame says Lost on arrival, not Received on");
  await page.click(".pdu-close");
  await fxLab("loop-no-stp");
  await page.evaluate(() => window.studio.advance(4));   // the storm keeps going: the ring buffer drops its oldest frames and says so
  for (const mode of ["realtime", "sim"]) {
    await page.evaluate(mode => window.studio.setMode(mode), mode);
    const expected = await page.evaluate(() => {
      const {dropped, steps} = window.studio.S.sim;
      return `${dropped.toLocaleString("en-US")} earlier frames are no longer listed. The newest ${steps.length.toLocaleString("en-US")} are available.`;
    });
    const notice = page.getByText(expected, {exact: true});
    check(await page.evaluate(() => window.studio.S.sim.dropped > 0 && window.studio.S.sim.steps.length <= 10000) &&
      await notice.count() === 1 && await notice.getAttribute("id") === "capNotice" &&
      await page.locator('[role="status"]').filter({hasText: /^Earlier frames are no longer listed\.$/}).count() === 1 &&
      !/earlier frames/.test(await page.locator("#actions").locator("..").innerText()),
      `${mode}: playback displays the retained history count once and announces expiry without repeating the count`);
  }
  await page.evaluate(() => window.studio.setMode("realtime"));
  check(await page.locator("#events .ev").count() === 1500 &&
    await page.getByText("Showing the newest 1,500 matching frames. Filter by protocol to find earlier frames.", {exact: true}).count() === 1,
    "Realtime still limits the list to 1,500 matching frames");
  await fxShot("capture-cap-notice.png");
  // a tiny quiet network: after a successful ping nothing is pending, so a very short wait puts no frame on a cable
  // (a longer wait, or one after a failed ping, would catch the network's own frames: it keeps running while it waits)
  await page.evaluate(() => window.studio.load({version: 1, name: "Quiet pair", nodes: [{name: "H1", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "H2", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}], links: [["H1:eth0", "H2:eth0"]]}, [{do: "ping", src: "H1", dst: "10.0.0.2"}]));
  await page.evaluate(() => { window.studio.addEvent({kind: "wait", seconds: 0.001}); window.studio.setMode("sim"); });
  await page.waitForSelector("#simEvents");
  await page.evaluate(() => { const b = document.querySelector("#simEvents"); b.scrollTop = b.scrollHeight; b.dispatchEvent(new Event("scroll")); });
  await page.waitForSelector('#simEvents .sim-group[data-action="1"]');
  check(await page.locator('#simEvents .sim-group[data-action]').last().innerText().then(t => /wait 0\.001 s/.test(t) && /no frames/.test(t)), "Capture: an action with zero frames still has a row in the Simulation table");
  await page.evaluate(() => window.studio.setMode("realtime"));

  }
  // console logging and debug in the Studio console: messages appear as the live network runs
  {
    await page.goto(BASE + "?lab=ospf-areas"); await page.waitForFunction(() => document.body.dataset.ready === "1");
    const R = await page.evaluate(() => window.studio.S.spec.nodes.find(n => n.kind === "router" && n.ospf).name);
    const eth = await page.evaluate(r => Object.keys(window.studio.S.spec.nodes.find(n => n.name === r).ifaces)[0], R);
    await page.evaluate(r => window.studio.openConsole(r), R);
    const say = async line => { await page.fill("#consoleInput", line); await page.press("#consoleInput", "Enter"); };
    for (const l of ["enable", "debug ip ospf adj", "show debugging", "configure terminal", `interface ${eth}`, "shutdown", "end"]) await say(l);
    const out1 = await page.textContent("#consoleOut");
    check(/%LINK-5-CHANGED: Interface \S+ is now administratively down/.test(out1) && /%LINEPROTO-5-UPDOWN/.test(out1) && /%SYS-5-CONFIG_I: Configured from console by console/.test(out1), "console: link, line-protocol and configuration messages appear as the change is made");
    check(/OSPF adjacency events debugging is on/.test(out1) && /OSPF-ADJ: neighbor .* Full → Down/.test(out1) && /%OSPF-5-ADJCHG: Neighbor .* went from Full to Down/.test(out1), "console: debug ip ospf adj and the OSPF neighbour change message show up while the interface is shut");
    await say("configure terminal"); await say(`interface ${eth}`); await say("no shutdown"); await say("end");
    await page.evaluate(() => window.studio.advance(40));
    const out2 = await page.textContent("#consoleOut");
    check(/%OSPF-5-ADJCHG: Neighbor .* to Full/.test(out2.split("no shutdown").pop()), "console: the adjacency coming back is reported as the network runs (advanced 40 s)");
    await say("undebug all"); await say("show logging");
    const out3 = await page.textContent("#consoleOut");
    check(/Log buffer, oldest first:/.test(out3) && /%LINK-5-CHANGED/.test(out3.split("show logging").pop()), "console: show logging lists the buffered messages");
    await say("configure terminal"); await say("no logging console"); await say("interface " + eth); await say("shutdown"); await say("end");
    const len = (await page.textContent("#consoleOut")).length;
    await page.evaluate(() => window.studio.advance(5));
    check((await page.textContent("#consoleOut")).length === len && !/administratively down/.test((await page.textContent("#consoleOut")).split("no logging console").pop()), "console: no logging console silences the messages");
    await page.evaluate(r => window.studio.closeTab(r), R);
  }
  // the live network: the real clock (this page has no manual-clock flag), pause / step in Simulation, state across a mode switch
  {
    const live = page;
    await live.goto(BASE + "?lab=loop-with-stp&realclock=1"); await live.waitForFunction(() => document.body.dataset.ready === "1");
    await live.evaluate(() => window.studio.setSpeed(3));   // 8x, so a short wait covers several spanning-tree hellos
    const t0 = await live.evaluate(() => ({t: window.studio.S.clock.t, steps: window.studio.S.sim.steps.length, running: window.studio.S.clock.running}));
    await live.waitForTimeout(1500);
    const t1 = await live.evaluate(() => ({t: window.studio.S.clock.t, steps: window.studio.S.sim.steps.length}));
    check(t0.running && t1.t - t0.t > 5 && t1.steps > t0.steps, "Realtime: the network keeps running on the wall clock (timers advance, BPDUs and other background frames keep arriving)", `t ${t0.t.toFixed(1)} → ${t1.t.toFixed(1)}, frames ${t0.steps} → ${t1.steps}`);
    check(await live.evaluate(() => window.studio.S.sim.steps.slice(t0 => 0).some(x => x.action === -1)) && /t = \d/.test(await live.textContent("#netClock")), "Realtime: background frames belong to no action and the clock readout shows the network's time");
    await live.click("#play");   // freeze
    const f1 = await live.evaluate(() => window.studio.S.clock.t); await live.waitForTimeout(500);
    check(!await live.evaluate(() => window.studio.S.clock.running) && await live.evaluate(() => window.studio.S.clock.t) === f1, "Realtime: pause freezes the network clock");
    await live.click("#play");
    await live.click("#modeSim");
    const frozen = await live.evaluate(() => ({t: window.studio.S.clock.t, n: window.studio.S.sim.steps.length, running: window.studio.S.clock.running, mode: window.studio.S.mode}));
    await live.waitForTimeout(400);
    check(!frozen.running && frozen.mode === "sim" && await live.evaluate(() => window.studio.S.sim.steps.length) === frozen.n, "Simulation: the same network is paused (nothing arrives on its own)");
    await live.evaluate(() => window.studio.S.step = window.studio.S.sim.steps.length - 1);
    await live.click("#step");
    check(await live.evaluate(() => window.studio.S.sim.steps.length) > frozen.n && await live.evaluate(() => window.studio.S.clock.t) >= frozen.t, "Simulation: Forward at the newest frame moves the paused network to its next event and shows it", `${frozen.n} → ${await live.evaluate(() => window.studio.S.sim.steps.length)} frames`);
    await live.click("#modeRealtime");
    const after = await live.evaluate(() => ({n: window.studio.S.sim.steps.length, t: window.studio.S.clock.t, running: window.studio.S.clock.running}));
    check(after.running && after.n >= frozen.n && after.t >= frozen.t, "switching back to Realtime keeps the history and the network's time and resumes the clock");
    await live.evaluate(() => { window.studio.goto(window.studio.S.sim.steps.findIndex(s => s.frame)); window.studio.openInspector(); });
    await live.waitForSelector(".pdu");
    check(await live.locator('.pdu [data-side="out"]').count() === 1 && await live.locator('.pdu [data-side="in"] [data-layer="2"]').count() === 1 && /Layer 1|L1/.test(await live.locator(".pdu .osi-proc").innerText()), "the inspector shows what the sender and the receiver do at each layer");
  }
  // a lab opens COLD: at t = 0 the spanning tree ports are not forwarding yet; the student watches them come up
  await page.goto(BASE + "?lab=loop-with-stp&cold"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  const c0 = await page.evaluate(() => { const S = window.studio.S, ports = Object.values(S.an.ports); return {t: S.clock.t, ports, ran: S.sim.actions.length, dots: [...document.querySelectorAll(".port-dot")].map(d => d.getAttribute("class"))}; });
  check(c0.t === 0 && c0.ports.length > 0 && !c0.ports.includes("blocking") && c0.ports.some(p => p !== "forwarding"), "a lab opens cold: at t = 0 spanning tree ports are listening, not forwarding", `${c0.ports.join(",")}`);
  await page.evaluate(() => window.studio.advance(5));
  const c1 = await page.evaluate(() => Object.values(window.studio.S.an.ports));
  check(c1.some(p => p === "learning" || p === "listening"), "...and a few seconds later they are still on their way (listening / learning)", c1.join(","));
  await page.evaluate(() => window.studio.advance(40));
  check(await page.$$eval(".port-dot.blocking", d => d.length) === 1 && await page.evaluate(() => Object.values(window.studio.S.an.ports).includes("forwarding")), "...and after the timers have run one port blocks and the rest forward");
  await page.screenshot({path: path.join(SHOTS, "cold-stp-converged.png")});

  {
    // WP8: send from the mode controls, follow a cold probe through its timeout, then retry.
    await page.goto(BASE + "?lab=loop-with-stp&cold"); await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.click("#modeSim");
    const quick = page.getByRole("form", {name: "Quick ping"});
    const send = quick.getByRole("button", {name: "Send test packet"});
    await quick.getByLabel("From").selectOption({label: "PC1"});
    await quick.getByLabel("To").selectOption({label: "PC2 (10.0.0.2)"});
    await quick.getByLabel("To").focus();
    await page.keyboard.press("Tab");
    check(await send.evaluate(el => document.activeElement === el), "WP8: the quick ping is reachable from the destination by keyboard");
    await page.keyboard.press("Enter");
    const coldTest = page.locator("#actions li").filter({hasText: "ping PC1"}).first();
    const follow = coldTest.getByRole("button", {name: "Follow this test"});
    await follow.click();
    const forward = page.getByRole("button", {name: "Forward", exact: true});
    const coldStep = await page.evaluate(() => window.studio.S.step);
    await forward.click();
    const blocked = await page.evaluate(() => {
      const {sim, step, followedTest} = window.studio.S;
      return {step, error: followedTest.result?.error, control: sim.steps.some(s => s.i > step && s.kind === "bpdu")};
    });
    check(blocked.step === coldStep && blocked.error === "timeout" && blocked.control, "WP8: following skips intervening STP and stops at the test timeout", JSON.stringify(blocked));
    check(/Timed out/.test(await coldTest.innerText()) && /Ports were still starting\. Try again in about [1-9]\d* s/.test(await coldTest.innerText()), "WP8: a cold switch timeout explains the startup delay");
    await coldTest.getByRole("button", {name: "Retry test"}).click();
    for (let i = 0; i < 24 && await page.evaluate(() => window.studio.S.followedTest.pending); i++) await forward.click();
    check(await page.evaluate(() => {
      const rec = window.studio.S.followedTest;
      return rec.start > 2 && rec.result?.ok && rec.action.dst === "10.0.0.2";
    }), "WP8: one click waits for startup and resends the IPv4 ping successfully");
    const rows = page.locator(".sim-ev[data-step]");
    const only = page.getByRole("button", {name: "Only this test"});
    check(await page.locator(".sim-ev .test-badge").count() > 0, "WP8: the timeline badges frames of the followed test");
    await only.focus();
    await page.keyboard.press("Space");
    await page.getByRole("button", {name: "Only this test", pressed: true}).waitFor();
    await rows.first().waitFor();
    check(await rows.count() > 0 && await rows.evaluateAll(els => els.every(el => el.querySelector(".test-badge")?.textContent === "This test")),
      "WP8: Only this test hides every unrelated timeline frame");
    await page.click("#first");
    await forward.click();
    check(await page.evaluate(() => {
      const {sim, step, followedTest} = window.studio.S;
      return step > 0 && sim.steps.findIndex(s => s.action === followedTest.k) === step;
    }), "WP8: Forward jumps directly to the next recorded test frame");
    await page.click("#inspectBtn");
    check(await page.locator(".pdu .test-badge").innerText() === "This test", "WP8: the inspector identifies a followed test frame");
    await page.click(".pdu-close");
    await page.getByRole("button", {name: "Stop following"}).click();
    await page.click("#first");
    check(await rows.evaluateAll(els => els.some(el => !el.querySelector(".test-badge"))), "WP8: stopping follow restores background frames");

    await page.goto(BASE + "?lab=ipv6-basics&cold"); await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.click("#modeSim");
    await quick.getByLabel("From").selectOption({label: "A"});
    await quick.getByLabel("To").selectOption({label: "B (2001:db8:1::b)"});
    await send.click();
    await page.getByRole("button", {name: "Follow this test"}).click();
    for (let i = 0; i < 20 && await page.evaluate(() => window.studio.S.followedTest.pending); i++) await forward.click();
    check(await page.evaluate(() => {
      const {followedTest: rec, sim} = window.studio.S;
      const echo = sim.steps.filter(s => s.action === rec.k && s.kind === "icmp6").map(s => s.frame.ip6.icmp.type);
      return rec.result?.ok && rec.action.dst === "2001:db8:1::b" && echo.includes(128) && echo.includes(129);
    }), "WP8: the IPv6-only lab sends and receives an ICMPv6 echo through quick ping");
    await page.click("#modeRealtime");
    await page.getByRole("button", {name: "Only this test"}).click();
    check(await page.locator("#events .ev").count() > 0 && await page.locator("#events .ev").evaluateAll(els => els.every(el => el.querySelector(".test-badge"))),
      "WP8: the Realtime event list also badges and filters the followed test");

    await page.evaluate(() => {
      const {load, advance} = window.studio;
      load({
        nodes: [
          {name: "Left", kind: "host", ifaces: {eth0: "10.8.0.1/24"}},
          {name: "Right", kind: "host", ifaces: {eth0: "10.8.0.2/24"}},
        ],
        links: [["Left:eth0", "Right:eth0"]],
      }, [
        {do: "link", end: "Left:eth0", up: false, at: 0},
        {do: "link", end: "Left:eth0", up: true, at: 4},
      ], "pending-link");
      advance(0);
    });
    await send.click();
    const pendingLinkTest = page.locator("#actions li").filter({hasText: "ping Left"});
    check(/Ports were still starting\. Try again in about 4 s/.test(await pendingLinkTest.innerText()), "WP8: a link scheduled to come up explains the failed test");
    await pendingLinkTest.getByRole("button", {name: "Retry test"}).click();
    await page.evaluate(() => window.studio.advance(1));
    check(await page.evaluate(() => window.studio.S.sim.actions.at(-1).result?.ok), "WP8: retry brings the scheduled link up and sends the ping");
  }

  // Simulation: an injected PDU stays on the paused network, one step moves it, its result is recorded when it ends
  await page.goto(BASE + "?lab=rip-chain&cold"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  check(await page.evaluate(() => window.studio.S.clock.t === 0 && window.studio.S.sim.actions.length === 0 && window.studio.S.sim.scheduled > 0), "rip-chain opens cold with its script scheduled, not run");
  await page.click("#modeSim");
  await page.evaluate(() => window.studio.advance(200));   // it comes up and its script runs on the live network
  check(await page.evaluate(() => window.studio.S.sim.scheduled === 0 && window.studio.S.sim.actions.every(a => !a.pending)), "the scripted actions ran on the live network, at their turn");
  const n0 = await page.evaluate(() => window.studio.S.sim.actions.length);
  await page.evaluate(() => window.studio.addPdu({src: "H1", dst: "10.3.0.10", proto: "ping"}));
  const p0 = await page.evaluate(n => { const S = window.studio.S, a = S.sim.actions[n]; return {pending: a.pending, result: a.result, row: document.querySelector(`#actions li[data-action="${n}"]`).textContent, t: S.clock.t, running: S.clock.running}; }, n0);
  check(p0.pending === true && p0.result === null && /In progress/.test(p0.row) && !p0.running, "Send a packet in Simulation: the action says In progress and the network stays paused");
  const reached = () => page.evaluate(n => window.studio.S.sim.steps.some(s => s.action === n && s.to === "H3"), n0);
  await page.click("#step");
  check(await page.evaluate(n => window.studio.S.sim.actions[n].pending, n0) && !await reached(), "after one Forward the PDU has not reached its destination");
  await page.screenshot({path: path.join(SHOTS, "pdu-mid-flight.png")});
  let k = 0; while (await page.evaluate(n => window.studio.S.sim.actions[n].pending, n0) && k++ < 400) {
    await page.click("#step");
    if (k === 3) { await page.screenshot({path: path.join(SHOTS, "pdu-mid-flight-2.png")}); }
  }
  const pf = await page.evaluate(n => { const a = window.studio.S.sim.actions[n]; return {pending: a.pending, ok: a.result && a.result.ok, summary: a.summary, count: a.count, sawH3: window.studio.S.sim.steps.some(s => s.action === n && s.to === "H3")}; }, n0);
  check(!pf.pending && pf.ok === true && pf.sawH3 && pf.count >= 6 && /ping H1/.test(pf.summary) && !/in flight/.test(pf.summary), "after enough Forwards the PDU has reached its destination and its result is recorded only then", `${k} Forwards: ${pf.summary}`);
  await page.evaluate(() => window.studio.S.step = window.studio.S.sim.steps.length - 1);
  await page.screenshot({path: path.join(SHOTS, "pdu-delivered.png")});
  // a PDU left in flight finishes at clock speed when the learner switches to Realtime
  await page.evaluate(() => window.studio.addPdu({src: "H3", dst: "10.1.0.10", proto: "ping"}));
  const n1 = await page.evaluate(() => window.studio.S.sim.actions.length - 1);
  check(await page.evaluate(n => window.studio.S.sim.actions[n].pending, n1), "a second PDU is in flight");
  await page.click("#modeRealtime");
  await page.evaluate(() => window.studio.advance(3));   // (the test's manual clock stands in for a few seconds of real time)
  check(await page.evaluate(n => !window.studio.S.sim.actions[n].pending && window.studio.S.sim.actions[n].result.ok, n1), "switching to Realtime lets the PDU in flight finish");
  // === p2b: topology edits apply live; a console ping does not block in Simulation; a scripted action may carry a start time (`at`) ===
  const SHOTS_B = path.join(process.env.PDU_SHOTS || path.join(os.tmpdir(), "opr-studio-shots"), "ring"); fs.mkdirSync(SHOTS_B, {recursive: true});
  // adding a cable to a converged ring: the clock does not reset, the MAC tables survive, the new port goes listening -> learning -> forwarding / blocking
  await page.goto(BASE + "?lab=loop-with-stp&cold"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.evaluate(() => {
    const full = JSON.parse(window.studio.specJson()), line = JSON.parse(JSON.stringify(full));
    line.links = line.links.filter(l => !(l[0] === "SW3:p2" && l[1] === "SW1:p2")); window.__full = full;
    window.studio.load(line, []);
  });
  await page.evaluate(() => window.studio.advance(40));
  await page.evaluate(() => { window.studio.addPdu({src: "PC1", dst: "10.0.0.2", proto: "ping"}); window.studio.advance(5); });
  const live0 = await page.evaluate(() => { const net = window.studio.liveNetwork(); window.__net = net; return {t: net.time, macs: net.node("SW1").table.size, ports: Object.values(window.studio.S.an.ports)}; });
  check(live0.macs > 0 && live0.ports.every(p => p === "forwarding" || p === "blocking"), "a converged line of three switches with MAC entries learned", JSON.stringify(live0));
  await page.screenshot({path: path.join(SHOTS_B, "ring-before-cable.png")});
  await page.evaluate(() => window.studio.edit(window.__full, [], true));   // the cable SW3:p2 - SW1:p2 is plugged in
  const live1 = await page.evaluate(() => { const net = window.studio.liveNetwork(); return {same: net === window.__net, t: net.time, macs: net.node("SW1").table.size, st: net.node("SW3").stp.ports.get("p2").state, tick: window.studio.S.clock.t}; });
  check(live1.same && live1.t === live0.t && live1.tick === live0.t, "adding a cable does not restart the network: same network, the clock did not reset", JSON.stringify(live1));
  check(live1.macs >= live0.macs, "...and the switches keep their MAC tables", `${live0.macs} -> ${live1.macs}`);
  const seen = new Set(); for (let i = 0; i < 12; i++) { await page.evaluate(() => window.studio.advance(1)); seen.add(await page.evaluate(() => window.studio.liveNetwork().node("SW3").stp.ports.get("p2").state)); if (i === 1) await page.screenshot({path: path.join(SHOTS_B, "ring-new-port-listening.png")}); }
  check(seen.has("listening") && seen.has("learning") && (seen.has("forwarding") || seen.has("blocking")), "...the new port goes through listening and learning to forwarding or blocking", [...seen].join(","));
  await page.evaluate(() => window.studio.advance(20));
  const bl = await page.evaluate(() => ({dots: document.querySelectorAll(".port-dot.blocking").length, ports: window.studio.S.an.ports, t: window.studio.S.clock.t}));
  check(Object.values(bl.ports).filter(p => p === "blocking").length === 1, "...and once settled the ring has exactly one blocking port", JSON.stringify(bl));
  await page.screenshot({path: path.join(SHOTS_B, "ring-after-cable.png")});
  // removing a cable goes down like a pull; removing and adding a device keep the rest running
  const idx = await page.evaluate(() => window.studio.S.spec.links.findIndex(l => l[0] === "SW1:p1"));
  await page.evaluate(i => window.studio.deleteLink(i), idx);
  const live2 = await page.evaluate(() => { const net = window.studio.liveNetwork(); return {same: net === window.__net, links: net.links.length, spec: window.studio.S.spec.links.length, up: net.node("SW1").ifaces.p1.link === null}; });
  check(live2.same && live2.up && live2.links === live2.spec, "deleting a cable pulls it on the running network (no restart)", JSON.stringify(live2));
  await page.evaluate(() => window.studio.deleteNode("PC2"));
  check(await page.evaluate(() => { const net = window.studio.liveNetwork(); return net === window.__net && !net.nodes.has("PC2") && net.nodes.has("PC1"); }), "deleting a device powers it off on the running network");
  const added = await page.evaluate(() => window.studio.addDevice("host"));
  check(await page.evaluate(n => { const net = window.studio.liveNetwork(); return net === window.__net && net.nodes.has(n); }, added), "adding a device boots it on the running network", added);
  await page.screenshot({path: path.join(SHOTS_B, "ring-after-edits.png")});

  // a console ping in Simulation does not block: lines appear as the learner steps Forward
  await page.goto(BASE + "?lab=rip-chain&cold"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.click("#modeSim"); await page.evaluate(() => window.studio.advance(200));
  const cp0 = await page.evaluate(() => { const t = window.studio.S.clock.t; window.studio.runInConsole("H1", "ping 10.3.0.10 repeat 2"); return {t, t1: window.studio.S.clock.t, log: window.studio.S.sessions.get("H1").log}; });
  check(cp0.t === cp0.t1 && /Sending 2 ICMP echo requests to 10\.3\.0\.10/.test(cp0.log) && !/Reply from/.test(cp0.log), "Simulation: a console ping returns at once, the network stays paused, no reply yet", cp0.log.slice(-90));
  await page.screenshot({path: path.join(SHOTS_B, "console-ping-sim-start.png")});
  const logOf = () => page.evaluate(() => window.studio.S.sessions.get("H1").log);
  let kk = 0, mid = null; while (!/2 sent, 2 answered/.test(await logOf()) && kk++ < 400) { await page.click("#step"); if (mid === null && /Reply from/.test(await logOf())) { mid = await logOf(); await page.screenshot({path: path.join(SHOTS_B, "console-ping-sim-first-reply.png")}); } }
  const done = await logOf();
  check(mid !== null && !/2 sent/.test(mid) && (done.match(/Reply from 10\.3\.0\.10/g) || []).length === 2 && /ping 10\.3\.0\.10: 2 sent, 2 answered/.test(done), "...the replies appear one by one as Forward steps, then the summary", `${kk} Forwards`);
  const cp1 = await page.evaluate(() => { const n = window.studio.S.sim.actions.length; return {n, pending: window.studio.S.sim.actions.filter(a => a.pending).length}; });
  check(cp1.pending === 0, "...and both echo requests are recorded as actions that have ended");
  const tr = await page.evaluate(() => { window.studio.runInConsole("H1", "traceroute 10.3.0.10"); return window.studio.S.sessions.get("H1").log; });
  check(/Route to 10\.3\.0\.10/.test(tr) && !/Destination/.test(tr), "traceroute in Simulation does not block either");
  let kt = 0; while (!/Destination 10\.3\.0\.10 reached/.test(await logOf()) && kt++ < 600) await page.click("#step");
  check(/Destination 10\.3\.0\.10 reached/.test(await logOf()) && /\n\s+1  /.test(await logOf()), "...its hop lines and verdict arrive as the network is stepped", `${kt} Forwards`);
  // the console is busy while a ping runs: typed lines are not run; Ctrl-Shift-6 stops it with a partial summary and the prompt returns
  await page.evaluate(() => window.studio.runInConsole("H1", "ping 10.3.0.10 repeat 4"));
  const ls = () => page.evaluate(() => ({busy: window.studio.S.sessions.get("H1").cli.busy, log: window.studio.S.sessions.get("H1").log, prompt: document.querySelector("#consolePrompt").textContent, ro: document.querySelector("#consoleInput").readOnly, stop: !!document.querySelector("#consoleAbort")}));
  const b0 = await ls();
  check(b0.busy && b0.ro && b0.prompt === "" && b0.stop, "a Simulation ping holds the console: no prompt, the input is read-only, a Stop button shows");
  await page.focus("#consoleInput"); await page.keyboard.type("show clock"); await page.keyboard.press("Enter");
  const b1 = await ls();
  check(b1.busy && b1.log === b0.log && await page.inputValue("#consoleInput") === "", "a typed command is not run, not echoed and leaves no text behind while the ping runs");
  await page.click("#step");
  const abortActs = () => page.evaluate(() => { const S = window.studio.S; return {live: S.sim.actions.length, project: S.actions.length, pending: S.sim.actions.filter(a => a.pending).length, ks: S.sim.actions.map((a, i) => a.k === i), maxStep: Math.max(-1, ...S.sim.steps.map(s => s.action)), inList: document.querySelectorAll("#actions li").length}; });
  const a0 = await abortActs();
  check(a0.pending === 1, "the ping in flight shows as one pending action", JSON.stringify(a0));
  await page.focus("#consoleInput"); await page.keyboard.press("Control+Shift+6");
  const a1 = await abortActs();
  check(a1.pending === 0 && a1.live === a0.live - 1 && a1.project === a0.project - 1 && a1.ks.every(Boolean) && a1.maxStep < a1.live, "Ctrl-Shift-6 removes the cancelled in-flight probe from the actions list (and from the project's actions), no step points at a removed action", JSON.stringify([a0, a1]));
  const b2 = await ls();
  check(!b2.busy && !b2.ro && /^H1/.test(b2.prompt) && !b2.stop && /ping 10\.3\.0\.10: stopped by Ctrl-Shift-6 .* of 4 sent, \d+ answered/.test(b2.log), "Ctrl-Shift-6 aborts: a partial summary is printed and the prompt returns", b2.log.slice(-160));
  await page.screenshot({path: path.join(SHOTS_B, "console-ping-aborted.png")});
  for (let i = 0; i < 40; i++) await page.click("#step");
  check(!/ping 10\.3\.0\.10: 4 sent/.test((await ls()).log), "...and the cancelled probes are not sent afterwards");
  { const a2 = await abortActs(); check(a2.live === a1.live && a2.pending === 0 && a2.maxStep < a2.live, "...and the frames the cancelled probe still causes join no action", JSON.stringify([a1, a2])); }
  await type("show clock");
  check(/\d{4}-\d\d-\d\dT/.test((await ls()).log.split("show clock").pop()), "...and the console takes commands again");
  await page.evaluate(() => window.studio.runInConsole("H1", "traceroute 10.3.0.10"));
  await page.click("#consoleAbort");
  check(!(await ls()).busy && /Route to 10\.3\.0\.10: stopped by Ctrl-Shift-6/.test((await ls()).log), "the Stop button aborts a traceroute the same way");
  await page.click("#modeRealtime");
  const rt = await page.evaluate(() => { window.studio.runInConsole("H1", "ping 10.3.0.10"); const log = window.studio.S.sessions.get("H1").log; return log.slice(log.lastIndexOf("ping 10.3.0.10\n")); });
  check(/Reply from 10\.3\.0\.10: time/.test(rt) && /4 sent, 4 answered/.test(rt), "Realtime: the console ping still runs to completion at once", rt.slice(-160));

  // a scripted action with a start time: the list says when, the Start times box edits it
  await page.goto(BASE + "?lab=vlans&cold"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.evaluate(() => { window.studio.load({version: 1, nodes: [{name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}], links: [["A:eth0", "B:eth0"]]},
    [{do: "ping", src: "A", dst: "10.0.0.2", at: 30}, {do: "ping", src: "A", dst: "10.0.0.2"}]); });
  check(await page.evaluate(() => window.studio.S.clock.t === 0 && window.studio.S.sim.scheduled === 2 && /at 30 s/.test(document.querySelector("[data-scheduled]").textContent) && !document.querySelector("#actions [data-scheduled]")), "a cold lab shows a scheduled start time outside the numbered actions");
  await page.locator("#startBox summary").click();
  check(await page.inputValue("#at0") === "30" && await page.inputValue("#at1") === "", "the Start times box shows each action's time (empty = after the previous one)");
  await page.screenshot({path: path.join(SHOTS_B, "actions-start-times.png")});
  await page.fill("#at0", "12"); await page.press("#at0", "Enter");
  check(await page.evaluate(() => window.studio.S.actions[0].at === 12 && /at 12 s/.test(document.querySelector("[data-scheduled]").textContent)), "editing the time moves the action that has not started yet");
  await page.evaluate(() => window.studio.advance(12.5));
  check(await page.evaluate(() => window.studio.S.sim.actions.length === 1 && Math.abs(window.studio.S.sim.actions[0].start - 12) < 0.05), "the action starts at the time it was given", await page.evaluate(() => String(window.studio.S.sim.actions[0]?.start)));
  await page.fill("#at1", "-3"); await page.press("#at1", "Enter");
  check(/Start time is a number of seconds/.test(await page.textContent("#errors")), "an invalid start time is refused with a reason");

  // IP phone (engine/src/phone.js, teaching model): its own palette button, no interfaces in the spec, a device window with the voice VLAN and address
  await page.goto(BASE + "?lab=voice-vlan"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.evaluate(() => window.studio.openDeviceWindow("PHONE1", "Physical"));
  const phoneWin = page.getByRole("dialog", {name: "PHONE1 device window"}), phoneText = await phoneWin.locator("[data-phone]").textContent();
  check(/State:ready/.test(phoneText) && /10\.0\.20\.100\/24/.test(phoneText) && /20, learned from CDP/.test(phoneText) && /SW1, port p1/.test(phoneText) && /MAC address[0-9a-f.]{14}/.test(phoneText), "IP phone window: state, address, voice VLAN learned from CDP, switch, and the MAC address", phoneText.slice(0, 120));
  check(await page.evaluate(() => document.querySelector('#map .node[data-node="PHONE1"] svg.device-icon')?.dataset.icon) === "phone", "the IP phone has its own icon on the map");
  await page.goto(BASE); await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.click('[data-add="phone"]'); await page.click("#map", {position: {x: 300, y: 250}});
  const ph = await page.evaluate(() => window.studio.S.spec.nodes.find(n => n.model === "IP-PHONE"));
  check(ph && ph.kind === "host" && ph.name === "PH1" && ph.ifaces === undefined, "the + IP phone button adds a phone with no interfaces", JSON.stringify(ph));
  check(!(await page.$$eval('select[data-model="host"] option', o => o.map(x => x.value))).includes("IP-PHONE"), "the Host model menu does not list the phone (it has its own button)");

  // A PC can finish soliciting before the router has any addresses.
  {
    await page.goto(BASE + "?lab=itn-07-ipv6-slaac");
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    const answer = fs.readFileSync(path.join(root, "examples/itn-07-ipv6-slaac/answer.cfg"), "utf8");
    for (const [, name, block] of [...answer.matchAll(/^! ===== (\S+) =====\n([^!]*)/gm)].reverse()) {
      const error = await page.evaluate(([d, lines]) => {
        const result = window.studio.configureDevice(d, lines);
        window.studio.advance(20);
        return result.error;
      }, [name, block.trim().split("\n")]);
      check(!error, "SLAAC configuration on " + name, error);
    }
    const result = await page.evaluate(async () => {
      const s = window.studio, run = cmd => s.runCli("EDIT", cmd).output;
      const address = run("show ipv6 autoconfig"), ping = run("ping 2001:db8:70:2::20");
      const hash = await s.shareHash();
      await s.loadShareHash(hash);
      return {address, ping, enabled: s.S.spec.nodes.find(n => n.name === "R1").ipv6UnicastRouting};
    });
    check(/2001:db8:70:1:/.test(result.address) && /fe80:/.test(result.address), "EDIT learns its address and gateway live", result.address);
    check(/[1-9]\d* answered/.test(result.ping), "EDIT reaches ARCHIVE over IPv6", result.ping);
    check(result.enabled, "The SLAAC share link keeps IPv6 routing enabled");
  }

  // Serve one LAN directly and relay the other through R2.
  {
    await page.goto(BASE + "?lab=srwe-21-dhcpv6");
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    const answer = fs.readFileSync(path.join(root, "examples/srwe-21-dhcpv6/answer.cfg"), "utf8");
    for (const [, name, block] of answer.matchAll(/^! ===== (\S+) =====\n([^!]*)/gm)) {
      const error = await page.evaluate(([d, lines]) => window.studio.configureDevice(d, lines).error,
        [name, block.trim().split("\n")]);
      check(!error, "DHCPv6 configuration on " + name, error);
    }
    const [office, press] = await page.evaluate(() => {
      window.studio.advance(120);
      return ["OFFICE", "PRESS"].map(d => window.studio.runCli(d, "show ipv6 dhcp").output);
    });
    check(/DNS settings received\s+2001:db8:21::53/.test(office), "OFFICE receives stateless DNS settings", office);
    check(/Address leased\s+2001:db8:21:2::1000\s+2001:db8:21::53/.test(press), "PRESS receives a lease through R2", press);
  }

  // Calls by keyboard: the focus follows the call, because the button that had it goes away. And a phone's address stays through a share link.
  await page.goto(BASE + "?lab=net-19-ip-phones"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  const phoneConfig = {}; let phoneDevice;
  for (const l of fs.readFileSync(path.join(root, "examples/net-19-ip-phones/answer.cfg"), "utf8").split("\n")) {
    const m = l.match(/^! ===== (\S+)/);
    if (m) phoneConfig[phoneDevice = m[1]] = []; else if (phoneDevice && l.trim() && !l.startsWith("!")) phoneConfig[phoneDevice].push(l.trim());
  }
  for (const [d, lines] of Object.entries(phoneConfig)) await page.evaluate(([d, lines]) => window.studio.configureDevice(d, lines), [d, lines]);
  await page.evaluate(() => window.studio.advance(130));
  const focused = () => page.evaluate(() => `${document.activeElement?.tagName} ${document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent}`);
  const dialOn = async name => { await page.evaluate(n => window.studio.openDeviceWindow(n, "Phone"), name); return page.getByRole("dialog", {name: `${name} device window`}); };
  const ph1 = await dialOn("PH1");
  await ph1.getByLabel("Number to call").fill("1002"); await page.keyboard.press("Enter");
  await page.evaluate(() => window.studio.advance(1));
  check(await focused() === "BUTTON Hang up", "after Enter on a number the focus is on Hang up", await focused());
  const ph2 = await dialOn("PH2");
  await ph2.getByRole("button", {name: "Answer"}).focus(); await page.keyboard.press("Enter");
  await page.evaluate(() => window.studio.advance(2));
  check(await focused() === "BUTTON Hang up", "after Enter on Answer the focus is on Hang up", await focused());
  await page.keyboard.press("Enter");
  await page.evaluate(() => window.studio.advance(2));
  check(await focused() === "INPUT Number to call", "after Enter on Hang up the focus is on the number", await focused());
  for (const n of ["PH1", "PH2"]) await page.evaluate(n => window.studio.closeDeviceWindow(n), n);
  await page.click('[data-add="phone"]'); await page.click("#map", {position: {x: 80, y: 220}});
  const phoneAddresses = () => page.evaluate(() => window.studio.S.spec.nodes.filter(n => n.model === "IP-PHONE").map(n => [n.name, n.mac, window.studio.S.an.devices[n.name].phone.mac]));
  const beforeShare = await phoneAddresses();
  await page.evaluate(async () => window.studio.loadShareHash(await window.studio.shareHash()));
  check(beforeShare.length === 3 && beforeShare.every(([, stored, live]) => stored === live) && JSON.stringify(await phoneAddresses()) === JSON.stringify(beforeShare),
    "a phone added to a running network has the same address after a share link", JSON.stringify(beforeShare));
  const releasedPhones = JSON.parse(fs.readFileSync(path.join(root, "engine/test/fixtures/phones-0.9.0-beta.json"), "utf8"));
  await page.evaluate(spec => window.studio.load(spec), releasedPhones.project.spec);
  check(JSON.stringify((await phoneAddresses()).map(([, stored]) => stored)) === JSON.stringify([releasedPhones.macs.PH1[0], releasedPhones.macs.PH2[0]]) &&
    await page.evaluate(() => /"mac": "02:00:00:00:00:1d"/.test(window.studio.specJson())), "a 0.9.0-beta project opens with its phones' old addresses, and they are saved", JSON.stringify(await phoneAddresses()));

  // Layout for laptops and phones (WP7): the controls stay on screen, nothing overflows the page, touch targets are big enough.
  for (const [w, h] of [[1280, 720], [1366, 768]]) {
    const lp = page; await lp.setViewportSize({width: w, height: h});
    await lp.goto(BASE + "?lab=routed-lan-dns"); await lp.waitForFunction(() => document.body.dataset.ready === "1");
    const onScreen = sel => lp.locator(sel).evaluate(el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth && r.width > 0; });
    for (const mode of ["realtime", "sim"]) {
      if (mode === "sim") await lp.evaluate(() => window.studio.setMode("sim"));
      await lp.evaluate(() => scrollTo(0, 0));
      const seen = await Promise.all([onScreen('[role=radio][aria-checked=true]'), onScreen("#play"), onScreen('form[aria-label="Quick ping"]'), onScreen("#testPacket")]);
      check(seen.every(Boolean), `${w}x${h} ${mode}: the mode switch, playback controls and the one quick-ping control (From, To, Send test packet) are on screen without scrolling`, seen.join());
      check(await lp.locator('form[aria-label="Quick ping"]').count() === 1 && await lp.getByRole("button", {name: /Test connectivity/}).count() === 0, `${w}x${h} ${mode}: there is exactly one quick-ping control`);
    }
    const before = await lp.evaluate(() => window.studio.S.actions.length);
    await lp.click("#testPacket");
    check(await lp.evaluate(() => window.studio.S.actions.length) === before + 1 && await lp.evaluate(() => window.studio.S.actions.at(-1).do) === "ping", `${w}x${h}: Send test packet adds one ping to the actions`);
  }
  for (const [w, h] of [[390, 844], [320, 640]]) {
    const ph = page; await ph.setViewportSize({width: w, height: h});
    await ph.goto(BASE + "?lab=switch-hardware"); await ph.waitForFunction(() => document.body.dataset.ready === "1");
    const overflow = () => ph.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    check(await overflow() <= 0 && await ph.locator(".project-menu").getByText("Project", {exact: true}).isVisible(), `${w} px: the project buttons fold into one Project menu and the page does not scroll sideways`, String(await overflow()));
    await ph.evaluate(() => window.studio.setMode("sim")); await ph.waitForSelector("#simEvents");
    const compact = ph.getByRole("table", {name: "Recorded frames"});
    await ph.waitForFunction(() => document.querySelector("#simEvents").getAttribute("aria-colcount") === "3");
    check(await overflow() <= 0 && await compact.evaluate(el => el.scrollWidth === el.clientWidth) &&
      (await compact.getByRole("columnheader").allTextContents()).join(",") === "Frame,Time (ms),Summary",
      `${w} px: the Simulation table has three matching columns and does not scroll sideways`, String(await overflow()));
    const frame = compact.getByRole("button", {name: /^Frame \d+,/}).first();
    await frame.focus();
    await ph.keyboard.press("End");
    await ph.keyboard.press("Enter");
    check(await compact.locator('.frame-jump[aria-current="step"]:focus-visible').count() === 1 &&
      await compact.locator(".sim-ev.current").evaluate(el => el.children.length === 3 && el.offsetHeight === 28 &&
        el.querySelector(".compact-summary").textContent.includes("→") && !!el.querySelector(".compact-summary .proto")),
      `${w} px: keyboard selection retains focus and the compact row shows the route and protocol`);
    await ph.evaluate(() => window.studio.setMode("realtime"));
    await ph.evaluate(() => window.studio.openDeviceWindow("SW1", "Physical")); await ph.waitForTimeout(200);
    const win = ph.getByRole("dialog", {name: "SW1 device window"});
    const ports = await win.locator(".port-g .hit").evaluateAll(els => els.map(e => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }));
    check(ports.length > 0 && ports.every(([pw, phh]) => pw >= 24 && phh >= 24), `${w} px: every front-panel port is at least 24 x 24 CSS px`, JSON.stringify(ports.slice(0, 3)));
    await win.getByRole("tab", {name: "Config"}).click();
    const wb = await win.evaluate(el => { const r = el.getBoundingClientRect(); return [...el.querySelectorAll("*")].filter(e => !e.closest("pre, table, .fp-scroll") && e.getBoundingClientRect().width && e.getBoundingClientRect().right > r.right + 1).length; });
    check(wb === 0 && await overflow() <= 0, `${w} px: the device window form wraps inside the window`, String(wb));
  }
  await page.setViewportSize({width: 1440, height: 950});
  // the event list height: buttons and arrow keys, not only the drag handle
  await page.goto(BASE + "?lab=routed-lan-dns"); await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.evaluate(() => window.studio.setMode("sim")); await page.waitForSelector("#simEvents");
  const splitH = () => page.locator(".sim-split").evaluate(el => Math.round(el.getBoundingClientRect().height));
  const h0 = await splitH();
  await page.locator("#simTaller").click();
  const h1 = await splitH();
  await page.locator("#simShorter").click(); await page.locator("#simShorter").click();
  const h2 = await splitH();
  check(h1 > h0 && h2 < h0, "the + and - buttons resize the event list", `${h2} < ${h0} < ${h1}`);
  const grip = page.getByRole("separator", {name: "Height of the event list"});
  await grip.focus(); await page.keyboard.press("ArrowDown");
  check(await splitH() > h2 && +await grip.getAttribute("aria-valuenow") === await splitH(), "ArrowDown on the separator under the event list makes the event list taller and reports its height");
  await page.evaluate(() => window.studio.setMode("realtime"));

  // Contrast, colour independence and messages (WP9)
  {
    await page.goto(BASE + "?lab=loop-with-stp"); await page.waitForFunction(() => document.body.dataset.ready === "1");
    const lum = hex => { const c = hex.trim().replace("#", "").match(/../g).map(x => parseInt(x, 16) / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]; };
    const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + .05) / (lo + .05); };
    const vars = await page.evaluate(() => Object.fromEntries(["--opr-forwarding", "--opr-blocked", "--opr-learning", "--opr-disabled", "--opr-focus", "--opr-focus-halo"].map(v => [v, getComputedStyle(document.documentElement).getPropertyValue(v)])));
    const lows = ["--opr-forwarding", "--opr-blocked", "--opr-learning", "--opr-disabled"].filter(v => ratio(vars[v], "#ffffff") < 3);
    check(!lows.length, "port state colours reach 3:1 against the white map", lows.map(v => `${v} ${ratio(vars[v], "#ffffff").toFixed(2)}`).join() || "all >= 3");
    check(ratio(vars["--opr-focus"], "#ffffff") >= 7 && ratio(vars["--opr-focus"], "#f3f6f6") >= 7, "the focus ring colour is dark enough for light surfaces (two-tone: dark outline, white inner halo)", ratio(vars["--opr-focus"], "#ffffff").toFixed(1));
    await page.focus("#newBlank"); await page.keyboard.press("Shift+Tab"); await page.keyboard.press("Tab");
    check(await page.evaluate(() => { const c = getComputedStyle(document.activeElement); return c.outlineStyle === "solid" && parseFloat(c.outlineWidth) >= 2 && /255, 255, 255/.test(c.boxShadow); }), "a keyboard-focused control has a dark outline with a white inner ring");
    const glyphs = await page.evaluate(() => ({blocked: document.querySelectorAll(".port-dot.blocking").length, mark: document.querySelectorAll(".port-glyph.blocking").length, fwd: document.querySelectorAll(".port-glyph.forwarding").length}));
    check(glyphs.blocked > 0 && glyphs.mark === glyphs.blocked && glyphs.fwd === 0, "a blocked port light carries a cross mark, not only a colour", JSON.stringify(glyphs));
    check(await page.getAttribute("#errors", "role") === "alert", "the error strip is an alert");
    // a refused edit in the side panel says so next to the field
    await page.evaluate(() => window.studio.select("PC1"));
    const addr = page.locator('input[data-f="addr"]').first();
    if (await addr.count()) {
      await addr.fill("999.1.1.1"); await addr.press("Enter");
      const field = page.locator('input[data-f="addr"]').first(), msg = page.locator(".field-err");
      check(await msg.count() === 1 && await msg.getAttribute("role") === "alert" && (await msg.textContent()).length > 5, "a refused address says why, next to the field", await msg.textContent().catch(() => ""));
      check(await field.getAttribute("aria-invalid") === "true" && await field.getAttribute("aria-describedby") === await msg.getAttribute("id"), "the refused field is aria-invalid and described by that message");
    } else check(false, "the device panel shows an address field to edit");
    await page.goto(BASE + "?lab=routed-lan-dns"); await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.click("#step"); await page.click(".packet-token.current", {force: true});
    const kind = await page.locator(".pdu-kind").evaluate(el => { const c = getComputedStyle(el); return {fg: c.color, bg: c.backgroundColor}; });
    const toRgb = col => { const m = col.match(/[\d.]+/g).map(Number); return col.startsWith("color(") ? m.slice(0, 3).map(v => v * 255) : m.slice(0, 3); };
    const L = c => { const v = c.map(x => x / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * v[0] + .7152 * v[1] + .0722 * v[2]; };
    const kr = (() => { const [hi, lo] = [L(toRgb(kind.fg)), L(toRgb(kind.bg))].sort((x, y) => y - x); return (hi + .05) / (lo + .05); })();
    check(kr >= 4.5, "the protocol badge in the inspector has text contrast of 4.5:1 or better", `${kr.toFixed(2)} ${kind.fg} on ${kind.bg}`);
    await page.click(".pdu-close");
    // autoplay does not chatter: the counter and step text are silent while it runs, and one line says where it stopped
    await page.evaluate(() => window.studio.setMode("sim")); await page.waitForSelector("#simDetail");
    await page.click("#play");
    check(await page.getAttribute("#counter", "aria-live") === "off" && await page.getAttribute("#simDetail", "aria-live") === "off", "while auto-play runs, the frame counter and step text are not live regions");
    await page.click("#play"); await page.waitForFunction(() => /Paused/.test(document.querySelector("#pauseNote").textContent)).catch(() => {});
    check(await page.getAttribute("#counter", "aria-live") === "polite" && /^Paused at frame \d+ of \d+/.test(await page.textContent("#pauseNote")), "when it stops, one status line says where it stopped", await page.textContent("#pauseNote"));
    await page.evaluate(() => window.studio.setMode("realtime"));
  }

  // Drive the same live consoles as the guide buttons, including the time for STP to converge.
  {
    const dir = path.join(root, "examples", "net-13-port-mirroring");
    const lab = JSON.parse(fs.readFileSync(path.join(dir, "spec.json"), "utf8"));
    const answer = fs.readFileSync(path.join(dir, "answer.cfg"), "utf8");
    const result = await page.evaluate(({lab, answer}) => {
      const t = window.studio;
      const configure = (device, lines) => {
        for (const line of ["enable", "configure terminal", ...lines, "end"]) t.runInConsole(device, line);
      };
      const ping = device => {
        t.runInConsole(device, "ping 192.0.2.2");
        t.advance(12);
        return t.S.sim.actions.at(-1)?.result?.ok;
      };
      t.load({...lab, nodes: lab.nodes.filter(n => ["S1", "EAST"].includes(n.name)), links: [lab.links[0]]});
      configure("S1", ["ip default-gateway 192.0.2.254", "interface vlan 1", "ip address 192.0.2.2 255.255.255.0"]);
      configure("EAST", ["interface fa0", "ip address 192.0.2.1 255.255.255.0"]);
      t.advance(40);
      const management = ping("EAST");
      t.load(lab);
      const parts = answer.split(/! ===== (\w+) =====/);
      for (let i = 1; i < parts.length; i += 2) configure(parts[i], parts[i + 1].trim().split("\n"));
      t.advance(45);
      const across = ping("EAST");
      const copies = t.S.sim.steps.filter(s => s.to === "WATCH" && s.desc.startsWith("Monitor copy")).map(s => s.desc);
      return {management, across, isolated: ping("WATCH") === false, copies};
    }, {lab, answer});
    check(result.management, "a PC pings a new switch addressed before any port settings");
    check(result.across && result.isolated && ["echo request", "echo reply"].every(text => result.copies.some(c => c.includes(text))),
      "the monitoring PC sees both sides of a ping across the trunk but cannot inject traffic");
  }

  // practice checks: the result line, and an editor that Escape cannot leave half closed
  await page.goto(BASE + "?lab=srwe-02-vlans");
  await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.click("#checkRun");
  await page.locator("#checkScope").waitFor();
  check(/every device freshly started/.test(await page.locator("#checkScope").innerText()), "the results say what was checked");
  await page.click("#checkEdit");
  check((await page.locator(".check-editor").innerText()).includes("built-in guide"), "lab editor explains when instructions appear");
  await page.locator(".check-editor summary").first().click();
  await page.locator(".check-editor .check-fields input").first().fill("A changed sentence");
  for (let i = 0; i < 3; i++) await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  if (!await page.locator(".check-editor").count()) await page.click("#checkEdit");
  check(await page.locator(".check-editor").isVisible(), "Edit checks still opens after Escape is pressed several times");
  await page.click("#checkCancel");

  // Teacher and student views of the same file.
  await page.setViewportSize({width:1366, height:768});
  await page.evaluate(() => window.studio.load({nodes: [
    {kind:"host", name:"PC1", ifaces:{eth0:"10.0.1.2/24"}, gw:"10.0.1.1"},
    {kind:"host", name:"PC2", ifaces:{eth0:"10.0.2.2/24"}, gw:"10.0.2.1"},
    {kind:"router", name:"R", ifaces:{eth0:"10.0.1.1/24",eth1:"10.0.2.1/24"}}
  ], links: [["PC1:eth0","R:eth0"],["PC2:eth0","R:eth1"]]}));
  await page.locator(".export-menu summary").press("Enter");
  await page.locator("#editChecks").press("Enter");
  const pendingActivity = () => page.evaluate(() =>
    !window.dispatchEvent(new Event("beforeunload", {cancelable:true})));
  check(!await pendingActivity(), "opening the editor leaves the file clean");
  await page.getByLabel("Instructions", {exact:true}).fill("On PC1 `ping PC2` [read](a.md)");
  check(await pendingActivity(), "unsaved instructions warn on close");
  await page.keyboard.press("Escape");
  await page.locator("#checkSave").press("Enter");
  check(await page.evaluate(() => window.studio.S.autosaves.some(a => JSON.parse(a.contents).spec.instructions === window.studio.S.spec.instructions)),
    "instructions are in autosave");
  await page.evaluate(() => window.studio.deleteLink(0));
  await page.keyboard.press("Control+z");
  check(await page.evaluate(() => window.studio.S.spec.links.length === 2 && window.studio.S.spec.instructions.includes("ping PC2")),
    "undo restores the cable and keeps instructions");
  const [activity] = await Promise.all([page.waitForEvent("download"), page.click("#saveProject")]);
  await page.locator("#newBlank").press("Enter");
  await page.waitForFunction(() => !window.studio.S.spec.nodes.length);
  await page.setInputFiles("#projectFile", {name:"activity.opr", mimeType:"application/json", buffer:fs.readFileSync(await activity.path())});
  await page.waitForFunction(() => document.querySelector("#guide summary").textContent === "Instructions");
  check(await page.locator("#guideBody .run-cmd").count() === 1 && !await page.locator("#guideBody a").count(), "project instructions reopen with a command and plain link text");

  await page.locator(".export-menu summary").press("Enter");
  await page.locator("#editChecks").press("Enter");
  await page.getByRole("button", {name:"Suggest checks"}).press("Enter");
  await page.getByRole("button", {name:"Cancel suggestions"}).press("Enter");
  check(!await page.locator("[data-check]").count(), "cancelling leaves the draft list empty");
  await page.getByRole("button", {name:"Suggest checks"}).press("Enter");
  const pingOffer = page.locator(".suggestions input").first();
  for (const width of [390, 1366]) {
    await page.setViewportSize({width, height:768});
    check(await page.locator(".check-editor").evaluate(d => d.scrollWidth <= d.clientWidth && d.offsetWidth <= innerWidth), "activity editor fits at " + width);
  }
  await pingOffer.waitFor();
  check(await page.locator(".suggestions [role=status]").innerText() === "1 check suggested.", "suggestion count announced");
  await pingOffer.press("Space");
  check(!await pingOffer.isChecked() && !await page.locator("[data-check]").count(), "no drafts added by suggesting");
  await pingOffer.press("Space");
  await page.getByRole("button", {name:"Add selected"}).press("Enter");
  check(await pendingActivity(), "unsaved drafts warn on close");
  await page.getByRole("button", {name:"Suggest checks"}).press("Enter");
  await page.waitForFunction(() => !document.querySelector(".suggestions [role=status]").textContent.startsWith("Trying"));
  check(await page.locator(".suggestions [role=status]").innerText() === "No new checks found." && !await page.locator(".suggestions input").count(), "added drafts are not offered again");
  await page.locator("#checkSave").press("Enter");
  await page.locator("#checkRun").press("Enter");
  await page.locator("#checkScope").waitFor();
  check(await page.locator(".check-state").first().innerText() === "Done", "student runs the saved ping");

  check(await page.evaluate(async () => {
    const s = window.studio, text = s.S.spec.instructions;
    return await s.loadShareHash(await s.shareHash()) && s.S.spec.instructions === text && s.S.spec.checks.length === 1;
  }), "instructions and checks survive a share link");

  // a spec with an error is reported, not thrown
  const bad = await page.evaluate(() => { const ok = window.studio.load({nodes: [{name: "X", kind: "toaster"}], links: []});
    return {ok, text: document.querySelector("#errors").textContent}; });
  check(!bad.ok && /kind must be one of/.test(bad.text), "an invalid spec shows its errors");

  check(!errors.length, "no page errors", errors.join(" | "));
} finally {
  await browser.close(); server.close();
}
console.log(failures ? `\n${failures} check(s) failed` : "\nall studio checks passed");
process.exit(failures ? 1 : 0);
