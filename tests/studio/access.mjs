// Studio for a student who works from the keyboard or with a screen reader, and printing the lab guide, in a real browser.
// smoke.mjs runs it; the parts that need no browser are in access.test.mjs.
export default async function access({browser, BASE, check, serve = async () => {}}) {
  const context = await browser.newContext({viewport: {width: 1366, height: 650}});
  await context.addInitScript(() => { window.__oprManualClock = true; window.__oprWarmStart = true; });
  const page = await context.newPage(), errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await serve(page);
  const ready = () => page.waitForFunction(() => document.body.dataset.ready === "1");
  const guide = page.locator("#guideBody"), heard = () => page.locator("#announcer").textContent();
  const later = () => page.waitForTimeout(400);
  const until = async fn => { try { await page.waitForFunction(fn, null, {timeout: 5000}); return true; } catch { return false; } };
  await page.goto(BASE + "?lab=net-02-fix-address-faults");
  await ready();
  await until(() => document.querySelector("#guideBody").children.length > 0);

  // the guide scrolls from the keyboard
  check(await page.getByRole("region", {name: "Student guide", exact: true}).count() === 1, "the guide is a named region");
  await page.locator("#guide summary").focus();
  await page.keyboard.press("Tab");
  check(await guide.and(page.locator(":focus-visible")).count() === 1, "Tab from the guide's heading reaches the guide");
  check(await page.evaluate(() => { const s = getComputedStyle(document.querySelector("#guideBody")); return s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 2; }), "the guide shows where the focus is");
  const top = () => guide.evaluate(e => e.scrollTop);
  await page.keyboard.press("PageDown");
  await later();
  const paged = await top();
  check(paged > 0, "PageDown scrolls the guide", paged);
  await page.evaluate(() => window.studio.setMode("sim"));
  await guide.focus();
  await page.keyboard.press("Space");
  await later();
  check(await top() > paged && !await page.evaluate(() => window.studio.S.playing), "in Simulation, Space on the guide scrolls it and does not start playback");
  await page.evaluate(() => window.studio.setMode("realtime"));

  // a device's spoken name has what the map writes under it
  const [device, caption] = await page.evaluate(() => { const g = [...document.querySelectorAll("#map .node")].find(n => n.querySelector(".sub")); return [g.getAttribute("aria-label"), g.querySelector(".sub").textContent]; });
  check(device.includes(caption), "a device's name includes its address line", device);
  // what a screen reader or voice control compares: the words on the map, in order, are in the name (punctuation aside)
  const words = text => text.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const onMap = await page.evaluate(() => [...document.querySelectorAll("#map .node")].filter(g => g.querySelector(".sub")).map(g => [g.getAttribute("aria-label"), g.textContent]));
  check(onMap.every(([label, shown]) => words(label).includes(words(shown))), "a device's name holds the words on the map", JSON.stringify(onMap[0]));

  // printing the page prints the whole guide
  await page.locator("#guide summary").click();   // closed on screen: still printed
  await page.evaluate(() => addEventListener("beforeprint", () => queueMicrotask(() => { window.openInPrint = document.querySelector("#guide").open; }), {once: true}));
  const pdf = await page.pdf({format: "Letter"});
  check(await page.evaluate(() => window.openInPrint === true && !document.querySelector("#guide").open), "a closed guide is opened for printing and closed again");
  check((pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) || []).length >= 2, "the printed guide runs over several pages");
  await page.locator("#guide summary").click();
  await page.emulateMedia({media: "print"});
  const printed = await page.evaluate(() => {
    const seen = s => [...document.querySelectorAll(s)].some(e => e.getClientRects().length > 0);
    const body = document.querySelector("#guideBody"), ink = [...body.querySelectorAll("p, td, th, code, pre, h2, h3")];
    return {others: [".bar", "#map", "#actions", "#badge", "#checks", "#console", ".run-cmd", "#title"].filter(seen),
      whole: body.clientHeight >= body.scrollHeight - 1 && body.getBoundingClientRect().height > 800, tables: seen("#guideBody td"),
      black: ink.length > 0 && ink.every(e => getComputedStyle(e).color === "rgb(0, 0, 0)"), wide: document.documentElement.scrollWidth <= innerWidth};
  });
  check(!printed.others.length && printed.whole && printed.tables && printed.black && printed.wide, "print: the guide in full, black, and nothing else", JSON.stringify(printed));
  await page.emulateMedia({media: null});

  // a shared copy and a restored copy keep the guide; its run buttons are read out
  await page.evaluate(() => window.studio.moveNode?.(window.studio.S.spec.nodes[0].name, {x: 150, y: 150}));
  const hash = await page.evaluate(() => window.studio.shareHash());
  await page.goto("about:blank");
  await page.goto(BASE + hash);
  await ready();
  check(await until(() => document.querySelector("#guideBody .run-cmd")) && await page.evaluate(() => window.studio.S.labValue === "" &&
    document.querySelector("#lab, .bar select").selectedOptions[0].textContent.includes("your file")), "a shared lab has its guide, and is still your file");
  check((await heard()).trim() === "", "opening a project says nothing");
  await guide.locator(".run-cmd").first().click();
  check(await until(() => document.querySelector("#announcer").textContent.trim().length > 0), "the output of a run button is read out");
  const said = await heard();
  check(await page.evaluate(() => { const a = document.querySelector("#announcer"), r = a.getBoundingClientRect(); return a.getAttribute("role") === "log" && a.getAttribute("aria-live") === "polite" && r.width <= 1 && r.height <= 1; }), "the announcements are a polite log that is not seen");

  // the console's tabs: only tabs in the tab list
  const name = await page.evaluate(() => window.studio.S.console);
  const other = await page.evaluate(n => window.studio.S.spec.nodes.find(x => x.name !== n && x.kind !== "hub").name, name);
  await page.evaluate(n => window.studio.openConsole(n), other);
  await page.getByRole("tab", {name, exact: true}).click();
  await later();
  check(await heard() === said, "opening a console and switching tabs say nothing");
  const tabs = await page.evaluate(() => {
    const list = document.querySelector("#consoleTabs [role=tablist], [role=tablist]#consoleTabs");
    const owned = [...list.children, ...(list.getAttribute("aria-owns") || "").split(" ").map(id => document.getElementById(id)).filter(Boolean)];
    return {count: owned.length, other: owned.filter(e => e.getAttribute("role") !== "tab").length, stray: list.querySelectorAll("button:not([role=tab])").length};
  });
  check(tabs.count === 2 && !tabs.other && !tabs.stray, "the console's tab list holds its tabs and no close buttons", JSON.stringify(tabs));
  await page.getByRole("tab", {name: other, exact: true}).focus();
  await page.keyboard.press("ArrowRight");
  check(await page.getByRole("tab", {selected: true}).and(page.locator(":focus")).count() === 1, "arrow keys still move between console tabs");
  await page.getByRole("button", {name: `Close console ${other}`}).click();
  check(await page.getByRole("tab", {name: other, exact: true}).count() === 0, "a console tab still closes");
  await page.locator("#consoleClose").click();

  // the Command Prompt is read out too
  const pc = await page.evaluate(() => window.studio.S.spec.nodes.find(n => n.kind === "host").name);
  await page.evaluate(n => window.studio.openDeviceWindow(n, "Desktop"), pc);
  await page.getByRole("button", {name: "Command Prompt"}).click();
  await page.getByLabel("Prompt command").fill("nonsense");
  await later();
  const before = await heard();
  await page.getByLabel("Prompt command").press("Enter");
  check(before === said && await until(() => /'nonsense' is not a command here/.test(document.querySelector("#announcer").textContent)), "a Command Prompt's answer is read out, typing is not");

  // Escape closes the window from controls behind it, but not from a list or field
  const open = () => page.locator(".dw-window").count();
  await page.locator(".quick-test select").first().focus();
  await page.keyboard.press("Escape");
  check(await open() === 1, "Escape on a list leaves the device window");
  await page.locator(`#map .node[data-node="${pc}"]`).focus();
  await page.keyboard.press("Escape");
  check(await open() === 0, "Escape on the map closes the front device window");
  await page.evaluate(n => window.studio.openDeviceWindow(n, "Physical"), pc);
  await page.locator("#guide summary").focus();
  await page.keyboard.press("Escape");
  check(await open() === 0, "Escape from the side panel closes it too");

  // one Escape closes one thing: the frame inspector first, then the window behind it
  await page.evaluate(n => { const s = window.studio; s.addPdu({src: n, dst: s.S.spec.nodes.find(x => x.kind !== "switch" && x.name !== n).name, proto: "ping"}); s.advance(2); s.setMode("sim"); s.openDeviceWindow(n, "Physical"); s.goto(s.S.sim.steps.findIndex(x => x.frame)); s.openInspector(); }, pc);
  await page.locator("#guide summary").focus();
  await page.keyboard.press("Escape");
  check(await open() === 1 && await page.evaluate(() => window.studio.S.inspect === null), "Escape with the frame inspector open closes only the inspector");
  await page.keyboard.press("Escape");
  check(await open() === 0, "the next Escape closes the device window");
  // the same from an event filter, which is a checkbox and does nothing with Escape itself
  await page.evaluate(n => { window.studio.openDeviceWindow(n, "Physical"); window.studio.openInspector(); }, pc);
  await page.locator("input[data-kind]").first().focus();
  await page.keyboard.press("Escape");
  check(await open() === 1 && await page.evaluate(() => window.studio.S.inspect === null), "Escape on an event filter closes the frame inspector, not the window behind it");
  await page.keyboard.press("Escape");
  check(await open() === 0, "the next Escape on the event filter closes the device window");
  // also with a console open: the inspector, then the console
  await page.evaluate(n => { window.studio.openConsole(n); window.studio.openInspector(); }, pc);
  await page.locator("#guide summary").focus();
  await page.keyboard.press("Escape");
  check(await page.evaluate(() => window.studio.S.inspect === null && window.studio.S.console !== null), "Escape with the inspector and a console open closes only the inspector");
  await page.keyboard.press("Escape");
  check(await page.evaluate(() => window.studio.S.console === null), "the next Escape closes the console");
  await page.evaluate(() => window.studio.setMode("realtime"));

  // nothing to print: the page prints as before
  await page.evaluate(n => window.studio.closeDeviceWindow(n), pc);
  await page.locator("#newBlank").click();
  await until(() => window.studio.S.replacement || document.querySelector("#guideBox").hidden);
  const goOn = await page.evaluate(() => window.studio.S.replacement?.label);
  if (goOn) await page.getByRole("alertdialog").getByRole("button", {name: goOn, exact: true}).click();
  await until(() => document.querySelector("#guideBox").hidden);
  await page.emulateMedia({media: "print"});
  check(await page.evaluate(() => document.querySelector("#map").getClientRects().length > 0 && document.querySelector(".bar").getClientRects().length > 0), "with no guide, the page prints as it did");
  check(!errors.length, "no page errors in the access checks", errors.join(" | "));
  await context.close();
}
