// What a student meets in two labs at 1366x650: running a lab's failed uploads again, reading frame sizes and the TCP window, and
// changing a cable's type with everything in view. smoke.mjs runs it.
export default async function studentLabs({browser, BASE, check, serve = async () => {}, spec}) {
  const context = await browser.newContext({viewport: {width: 1366, height: 650}});
  await context.addInitScript(() => { window.__oprManualClock = true; });
  const page = await context.newPage(), errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await serve(page);
  const open = async id => {
    await page.goto(`${BASE}?lab=${id}`);
    await page.waitForFunction(() => document.body.dataset.ready === "1" && window.studio.S.guide !== null);
  };

  await open("itn-11-tcp-window");
  await page.evaluate(() => window.studio.fastForward(20));
  check(await page.locator("#runAgain").count() === 1, "a lab whose uploads failed offers to run the actions again");
  await page.evaluate(([s, a]) => { window.studio.load(s, a); window.studio.fastForward(20); window.studio.setMode("sim"); }, spec);
  check(await page.locator("#runAgain").count() === 0, "uploads that worked are not offered again");
  // The same network with its addresses, after the uploads of the unaddressed one have failed: the button runs the uploads.
  await open("itn-11-tcp-window");
  await page.evaluate(() => window.studio.fastForward(20));
  await page.evaluate(([s, a]) => window.studio.load(s, a), spec);
  await page.evaluate(() => window.studio.setMode("sim"));
  await page.evaluate(() => window.studio.fastForward(20));
  const resend = await page.evaluate(() => window.studio.S.sim.steps.findIndex(s => s.state?.PC?.tcp?.[0]?.retransmits > 0));
  check(resend >= 0, "the second upload still loses its segment");
  await page.evaluate(i => { window.studio.browse(i); window.studio.select("PC"); }, resend);
  const rows = await page.locator("#simEvents .compact-summary").allInnerTexts().catch(() => []);
  check(rows.some(r => /TCP · 1448 B/.test(r)), "a frame row says how much data a TCP frame carries", rows.slice(0, 4).join(" | "));
  const table = page.locator('#device h4:has-text("TCP congestion window") + table');
  const shown = await table.count() ? await table.evaluate(t => ({over: t.scrollWidth - t.clientWidth, text: t.innerText})) : null;
  check(shown && shown.over <= 0 && /44/.test(shown.text) && /22/.test(shown.text), "the congestion window is read without sideways scrolling", JSON.stringify(shown));

  await open("net-33-patch-room");
  const link = await page.evaluate(() => window.studio.S.spec.links.findIndex(l => l[1] === "WEST:GigabitEthernet0/1"));
  const at = await page.locator(`.cable-group[data-link="${link}"] .cable-hit`).evaluate(e => { const p = e.getPointAtLength(e.getTotalLength() / 2).matrixTransform(e.getScreenCTM()); return [p.x, p.y]; });
  await page.mouse.click(...at);
  check(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle) === "none", "clicking a cable draws no frame around the map");
  await page.click('.cable-card [data-details="open"]');
  const card = await page.evaluate(() => {
    const body = document.querySelector(".cable-card .cc-body"), b = body.getBoundingClientRect();
    const within = q => { const r = document.querySelector(q).getBoundingClientRect(); return r.top >= b.top - 1 && r.bottom <= b.bottom + 1; };
    return {scrolls: body.scrollHeight - body.clientHeight, apply: within(".cable-card [data-details=set]"), state: within(".cable-card dd.cc-state")};
  });
  check(card.apply && card.state && card.scrolls <= 0, "Type and length shows the state and a whole Apply button at once", JSON.stringify(card));
  check(!errors.length, "no page errors in the student labs", errors.join("; "));
  await context.close();
}
