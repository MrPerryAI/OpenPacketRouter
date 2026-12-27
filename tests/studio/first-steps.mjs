// What a student does first, in a real browser: copy, cut and paste devices from the keyboard, then add and cable a router and a switch.
// smoke.mjs runs it; by itself (after npm run build in studio/): node tests/studio/first-steps.mjs
import {createRequire} from "node:module";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

export default async function firstSteps({browser, BASE, check, serve = async () => {}}) {
  for (const [width, height] of [[1366, 768], [1366, 650], [390, 844]]) await run({browser, BASE, serve, size: {width, height},
    check: (ok, what, detail) => check(ok, `${what} at ${width}x${height}`, detail)});
}

async function run({browser, BASE, serve, size, check}) {
  const context = await browser.newContext({viewport: size});
  await context.addInitScript(() => { window.__oprManualClock = true; window.__oprWarmStart = true; });
  const page = await context.newPage(), errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await serve(page);
  await page.goto(BASE);
  await page.waitForFunction(() => document.body.dataset.ready === "1");
  const empty = () => page.evaluate(() => window.studio.load({version: 1, name: "First", nodes: [], links: []}));
  const names = () => page.evaluate(() => window.studio.S.spec.nodes.map(n => n.name).sort().join());
  const links = () => page.evaluate(() => window.studio.S.spec.links.length);
  const marked = () => page.$$eval("#map .node.selected", list => list.map(e => e.dataset.node).sort().join());
  const node = name => page.locator(`#map .node[data-node="${name}"]`);
  const focus = name => node(name).focus();
  const click = async (name, held) => {   // on the middle of the device's picture, where a student clicks
    await still();
    const at = await node(name).evaluate(e => { const m = e.getScreenCTM(); return {x: m.e, y: m.f}; });
    if (held) await page.keyboard.down(held);
    await page.mouse.click(at.x, at.y);
    if (held) await page.keyboard.up(held);
  };
  // The bar above the map comes and goes with an edit, and the map then changes height and fits itself a frame or two later:
  // measure and click only once it has stood still for ten frames.
  const still = () => page.evaluate(() => new Promise((resolve, reject) => {
    let old = "", same = 0, frames = 0;
    const look = () => {
      const map = document.querySelector("#map"), r = map.getBoundingClientRect();
      const now = [r.x, r.y, r.width, r.height, map.getAttribute("viewBox"), map.querySelector(".viewport").getAttribute("transform")].join();
      same = now === old ? same + 1 : 0; old = now;
      if (same === 10) resolve(); else if (++frames === 300) reject(new Error(`the map does not come to rest: ${now}`)); else requestAnimationFrame(look);
    };
    look();
  }));
  const press = key => page.keyboard.press(key);
  const add = async (kind, x, y) => {
    const count = () => page.evaluate(() => window.studio.S.spec.nodes.length), before = await count();
    await still();
    await page.click(`[data-add="${kind}"]`); await page.click("#map", {position: {x, y}});
    if (await count() > before) return;   // seen once on GitHub, 26 Dec: the device was not there; say what took the click
    const seen = await page.evaluate(([x, y]) => { const m = document.querySelector("#map").getBoundingClientRect(), S = window.studio.S;
      return JSON.stringify({tool: S.tool, placing: S.placing, selected: S.selected, nodes: S.spec.nodes.map(n => n.name), under: document.elementFromPoint(m.x + x, m.y + y)?.outerHTML.slice(0, 200)}); }, [x, y]);
    throw new Error(`a click on the map did not add the ${kind}: ${seen}`);
  };
  for (const selector of ["[data-annotation]", "[data-wall]"]) {
    await page.evaluate(() => {
      window.studio.load({version: 1, nodes: [{name: "A", kind: "host"}, {name: "B", kind: "host"}], links: [], walls: [{x: 1, y: 1, w: 10, h: 10}]});
      window.studio.addAnnotation("note", {x: 120, y: 120});
    });
    if (selector === "[data-annotation]") {
      const field = page.locator(".note-card textarea");
      await field.fill("Keep the devices");
      await field.press("Control+a");
      await field.press("Delete");
      check(await field.inputValue() === "" && await names() === "A,B", "delete edits only the note text");
      await field.fill("Keep this note");
      await field.press("Escape");
      await press("Delete");
      check(await page.locator(selector).count() === 0 && await names() === "A,B", "delete a note alone");
      await press("Control+z");
    }
    await click("B");
    const target = page.locator(selector === "[data-wall]" ? ".wall-hit" : selector).first();
    const point = await target.evaluate(el => {
      const r = el.getBoundingClientRect();
      return [r.x + r.width / 2, r.y + (el.matches(".wall-hit") ? 0 : r.height / 2)];
    });
    await page.mouse.click(...point);
    await press("Delete");
    check(await names() === "A,B" && await page.locator(selector).count() === 0, "delete only the last clicked " + selector);
    await press("Control+z");
    await page.locator(selector).first().focus();
    await press("Control+a");
    check(await marked() === "A,B", "select both from " + selector);
    await press("Delete");
    check(await names() === "" && await page.locator(selector).count() === 1, "delete highlighted devices from " + selector);
    await press("Control+z");
    check(await names() === "A,B", "one undo from " + selector);
  }
  const open = () => page.evaluate(() => window.studio.S.console);
  await page.evaluate(() => {
    const nodes = Array.from({length: 12}, (_, i) => ({name: "PC" + (i+1), kind: "host", model: "PC"}));
    const layout = Object.fromEntries(nodes.map(({name}, i) => [name, {x: 120 + i%4*210, y: 90 + Math.floor(i/4)*180}]));
    window.studio.load({version: 1, name: "Group", nodes, links: []}, [], "Group", {layout});
  });
  await page.locator("#fit").click();
  await focus("PC1"); await press("Control+a");
  const positions = () => page.evaluate(() => window.studio.S.pos);
  const before = await positions();
  await press("ArrowRight");
  const after = await positions();
  check(Object.keys(before).every(n => after[n].x === before[n].x + 10), "arrows move the group");
  const center = await node("PC2").evaluate(e => e.getScreenCTM().e);
  const y = await node("PC2").evaluate(e => e.getScreenCTM().f);
  await page.mouse.move(center, y); await page.mouse.down(); await page.mouse.move(center+20, y+10); await page.mouse.up();
  const dragged = await positions(), dx = dragged.PC2.x - after.PC2.x;
  check(dx && Object.keys(before).every(n => dragged[n].x === after[n].x + dx), "drag moves the group");
  await page.locator("#zoomIn").click(); await page.locator("#zoomIn").click();   // a view the student set: the copies must still come into it
  await focus("PC2");
  await press("Control+d");
  const visible = () => page.evaluate(() => {
    const map = document.querySelector("#map").getBoundingClientRect();
    const copies = [...document.querySelectorAll("#map .node.selected")];
    return copies.length === 12 && copies.every(e => {
      const b = e.getBoundingClientRect();
      return b.left >= map.left && b.right <= map.right && b.top >= map.top && b.bottom <= map.bottom;
    });
  });
  check(await visible(), "all duplicates fit");
  await press("Control+c"); await press("Control+v");
  check(await visible(), "all pasted devices fit");
  await page.locator("#device button.del").click();
  check((await names()).split(",").length === 24, "group button deletes all twelve copies");
  // into an empty project, from places far outside the usual canvas
  await page.evaluate(() => {
    const nodes = ["PC1", "PC2", "PC3"].map(name => ({name, kind: "host", model: "PC"}));
    window.studio.load({version: 1, name: "Wide", nodes, links: []}, [], "Wide", {layout: {PC1: {x: -265, y: 60}, PC2: {x: 1169, y: 80}, PC3: {x: 450, y: 900}}});
  });
  await focus("PC1"); await press("Control+a"); await press("Control+c");
  await empty();
  await page.click("#map", {position: {x: 30, y: 40}});
  await press("Control+v");
  const seen = await page.evaluate(() => {
    const map = document.querySelector("#map").getBoundingClientRect();
    return [...document.querySelectorAll("#map .node")].filter(e => {
      const b = e.getBoundingClientRect();
      return b.left >= map.left && b.right <= map.right && b.top >= map.top && b.bottom <= map.bottom;
    }).length;
  });
  check(seen === 3, "a wide group pasted into an empty project is all on the map", String(seen));
  if (size.width === 390) {
    check(!errors.length, "no phone page errors", errors.join());
    await context.close();
    return;
  }


  // one device
  await empty();
  await add("host", 150, 100);
  await click("PC1");
  if (await marked() !== "PC1") await click("PC1");   // placing a device selects it, and a click on the selected one lets it go
  await page.locator("#zoomOut").click();
  await focus("PC1");
  const transform = () => page.locator("#map .viewport").getAttribute("transform");
  const view = await transform();
  await press("Control+c");
  check(await open() === null, "Ctrl+C on a device opens no console");
  await press("Control+v");
  check(await transform() === view, "a visible copy keeps the view still");
  check(await names() === "PC1,PC2", "Ctrl+C and Ctrl+V copy a clicked device", await names());
  await press("Meta+c"); await press("Meta+v");
  check(await names() === "PC1,PC2,PC3", "Cmd+C and Cmd+V copy it too", await names());
  await press("Control+d");
  check(await names() === "PC1,PC2,PC3,PC4", "Ctrl+D duplicates", await names());
  await press("Control+x");
  check(await names() === "PC1,PC2,PC3", "Ctrl+X cuts", await names());
  await press("Control+v");
  check(await names() === "PC1,PC2,PC3,PC4", "the cut device can be pasted back", await names());
  await page.evaluate(() => window.studio.select(null));
  await focus("PC1"); await press("Control+c"); await press("Control+v");
  check(await names() === "PC1,PC2,PC3,PC4,PC5", "a focused device that is not selected can be copied", await names());
  check(await open() === null, "no console was opened by the shortcuts");
  await focus("PC1"); await press("Alt+c");
  check(await open() === null, "Alt+C leaves the console closed");
  await press("c");
  check(await open() === "PC1", "plain C opens the console");

  // several devices
  await empty();
  await add("host", 120, 100); await add("switch", 300, 100); await add("host", 480, 100);
  await page.click('[data-cable="auto"]'); await click("PC1"); await click("SW1");
  await press("Escape");
  await focus("PC1"); await press("Control+a");
  check(await marked() === "PC1,PC2,SW1", "Ctrl+A selects every device", await marked());
  await press("Control+c"); await press("Control+v");
  check(await names() === "PC1,PC2,PC3,PC4,SW1,SW2" && await links() === 2, "several devices are copied with the cables between them", `${await names()} ${await links()}`);
  check(await marked() === "PC3,PC4,SW2", "the copies are selected", await marked());
  const apart = await page.evaluate(() => { const p = Object.values(window.studio.S.pos); return p.every((a, i) => p.slice(i + 1).every(b => Math.hypot(a.x - b.x, a.y - b.y) >= 60)); });
  check(apart, "no copy lies on another device");
  await press("Delete");
  check(await names() === "PC1,PC2,SW1", "Delete removes the selected devices", await names());
  await press("Control+z");
  check(await names() === "PC1,PC2,PC3,PC4,SW1,SW2", "one Undo brings them back", await names());
  await press("Control+y");
  await focus("PC1"); await press("Control+a"); await press("Control+d");
  check(await names() === "PC1,PC2,PC3,PC4,SW1,SW2" && await links() === 2, "Ctrl+D duplicates several", await names());
  await press("Control+x");
  check(await names() === "PC1,PC2,SW1", "Ctrl+X cuts several", await names());
  await press("Control+v");
  check(await names() === "PC1,PC2,PC3,PC4,SW1,SW2" && await links() === 2, "and they paste back from the keyboard", await names());
  await press("Escape");
  await click("PC1"); await click("PC2", "Shift");
  check(await marked() === "PC1,PC2", "Shift+click selects another device too", await marked());
  await focus("SW1"); await press("Shift+Enter");
  check(await marked() === "PC1,PC2,SW1", "Shift+Enter adds the focused device", await marked());
  await click("PC1");
  check(await marked() === "PC1", "a plain click selects one device again", await marked());
  const mapTop = () => page.locator("#map").evaluate(e => e.getBoundingClientRect().top);
  const top = await mapTop();
  await click("PC2", "Shift");
  check(await mapTop() === top, "adding a device keeps the map still");
  await click("SW1", "Shift"); await click("SW1", "Shift");
  const panel = await page.innerText("#device");
  check(["2 devices selected", "PC1", "PC2", "Delete 2 devices"].every(s => panel.includes(s)) &&
    await page.locator("#device button").count() === 1, "one group panel and delete button");
  const topology = page.locator(".topology summary");
  await topology.click();
  await page.locator(".topology-devices").waitFor();
  check(await page.locator('[aria-label^="Select PC"][aria-pressed=true]').count() === 2, "Topology marks both PCs");
  await topology.click();
  await focus("SW1");
  await press("Delete");
  check(await names() === "PC3,PC4,SW1,SW2", "Delete skips the device toggled off");
  await empty();
  await add("host", 150, 100);
  await click("PC1", "Shift"); await press("Delete");
  check(await names() === "PC1", "last device toggled off stays safe");
  await empty();
  await add("host", 150, 100);
  await press("Escape"); await press("Delete");
  check(await names() === "PC1", "Escape drops the keyboard target");
  await empty();
  await add("host", 150, 100);
  await focus("PC1"); await press("Escape"); await press("Delete"); await press("Control+x");
  check(await names() === "PC1", "Escape on a device leaves it alone");
  check(await page.evaluate(() => document.activeElement?.dataset.node) === "PC1", "and keeps the keyboard on it");
  await press("Enter"); await press("Enter"); await press("Backspace");
  check(await names() === "PC1", "Enter twice lets it go again");
  await empty();
  await add("host", 150, 100);
  // Text the student selects takes the focus off the map, as a click on the title does; the device stays selected.
  await page.evaluate(() => { document.activeElement.blur(); getSelection().selectAllChildren(document.querySelector(".bar button")); });
  await press("Control+x");
  check(await names() === "PC1", "cutting text leaves the device");
  // Text left selected somewhere on the page does not stop a cut from the device itself.
  await focus("PC1"); await press("Control+x");
  check(await names() === "", "a cut from the device works while text is selected elsewhere");
  await page.evaluate(() => getSelection().removeAllRanges());
  await empty();
  await add("host", 150, 100); await add("host", 350, 100);
  await page.click("#map", {position: {x: 30, y: 40}});
  await press("Control+a"); await press("Escape");
  check(await marked() === "", "Escape clears select all from the map");
  await press("Control+a"); await page.click("#map", {position: {x: 30, y: 40}});
  check(await marked() === "", "empty click clears all");
  await focus("PC1"); await press("Tab"); await press("Control+c"); await press("Delete");
  check(await names() === "PC1", "Tab reaches a device for copy and delete");
  await page.evaluate(() => window.studio.select(null));
  await press("Control+v");
  check(await names() === "PC1,PC2", "and what it copied pastes", await names());


  // a new router and switch have the course's port names
  await empty();
  await add("router", 150, 100); await add("switch", 400, 100);
  await page.click('[data-cable="auto"]'); await click("R1"); await click("SW1");
  const cable = await page.evaluate(() => JSON.stringify(window.studio.S.spec.links));
  check(cable === '[["R1:GigabitEthernet0/0/0","SW1:GigabitEthernet0/1"]]', "a new router cables to a new switch: G0/0/0 to G0/1", cable);
  await press("Escape");
  // a click on a cable places the device too: the map fits itself, so a cable can lie where the student clicks
  await still();
  const cableMiddle = () => page.locator("#map .cable-hit").first().evaluate(e => {
    const p = e.getPointAtLength(e.getTotalLength() / 2).matrixTransform(e.getScreenCTM()), m = document.querySelector("#map").getBoundingClientRect();
    return {x: p.x - m.x, y: p.y - m.y, under: document.elementFromPoint(p.x, p.y)?.getAttribute("class")};
  });
  const middle = await cableMiddle();
  check(middle.under === "cable-hit", "the middle of the cable takes the click", middle.under);
  await page.click('[data-add="host"]'); await page.click("#map", {position: middle});
  check(await names() === "PC1,R1,SW1" && await links() === 1, "a click on a cable places the device", await names());
  await press("Delete");
  check(await names() === "R1,SW1" && await links() === 1, "Delete then removes the placed device, not the cable", `${await names()}, ${await links()} cables`);
  await page.evaluate(() => window.studio.edit({...window.studio.S.spec, walls: [{x: 1, y: 20, w: 10, h: 5}]}));
  await still();
  const edge = await page.locator(".wall-line").evaluate(e => {
    const m = e.getScreenCTM(), r = document.querySelector("#map").getBoundingClientRect(), p = new DOMPoint(e.width.baseVal.value / 2, 0).matrixTransform(m);
    return {x: p.x - r.x, y: p.y - r.y, under: document.elementFromPoint(p.x, p.y)?.getAttribute("class")};
  });
  check(edge.under === "wall-hit", "the wall's edge takes the click", edge.under);
  const wall = () => page.evaluate(() => JSON.stringify(window.studio.S.spec.walls));
  const stood = await wall();
  await page.click('[data-add="host"]'); await page.click("#map", {position: edge});
  await press("ArrowRight");
  check((await names()).includes("PC") && await wall() === stood, "a click on a wall's edge places the device, and the arrows leave the wall", `${await names()} ${await wall()}`);
  await press("Delete");
  check(await names() === "R1,SW1" && await wall() === stood, "Delete then leaves the wall", await names());
  await page.evaluate(() => { const {walls, ...spec} = window.studio.S.spec; window.studio.edit(spec); });
  await press("Escape");
  await page.evaluate(() => window.studio.setTool("note"));
  await still();   // the map may have moved since the device was placed: find the cable again
  await page.click("#map", {position: await cableMiddle()});
  check(await page.evaluate(() => window.studio.S.annotations.length) === 1, "a click on a cable places a note");
  await press("Escape"); await page.evaluate(() => window.studio.undoAnnotations());
  await add("router", 620, 100);
  await page.click('[data-cable="auto"]'); await click("SW1"); await click("R2");
  const second = await page.evaluate(() => JSON.stringify(window.studio.S.spec.links[1]));
  check(second === '["SW1:GigabitEthernet0/2","R2:GigabitEthernet0/0/0"]', "Auto uses the second copper uplink when starting from the switch", second);
  await press("Escape");
  await focus("R1"); await press("c");
  for (const line of ["enable", "configure terminal", "interface g0/0/0"]) { await page.fill("#consoleInput", line); await page.press("#consoleInput", "Enter"); }
  const prompt = await page.textContent("#consolePrompt");
  check(prompt === "Router(config-if)#", "interface g0/0/0 works on a new router", `${prompt} ${(await page.textContent("#consoleOut")).slice(-160)}`);
  check(errors.length === 0, "no page errors in the first steps", errors.join("; "));
  await context.close();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const {chromium} = createRequire(import.meta.url)("playwright");
  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "studio", "dist");
  const TYPES = {".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".md": "text/markdown"};
  const server = http.createServer((req, res) => {
    let file = path.join(dist, path.normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)));
    if (file.startsWith(dist) && fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
    if (!file.startsWith(dist) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, {"content-type": TYPES[path.extname(file)] || "application/octet-stream"});
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch();
  let failures = 0;
  try {
    await firstSteps({browser, BASE: `http://127.0.0.1:${server.address().port}/`, check: (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail && !ok ? "  (" + detail + ")" : ""}`); if (!ok) failures++; }});
  } finally { await browser.close(); server.close(); }
  console.log(failures ? `${failures} FAILED` : "all passed");
  process.exit(failures ? 1 : 0);
}
