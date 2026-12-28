// The automatic map layout: a network without saved positions must be readable, also a big one, and labs that look right keep their positions.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {autoLayout, deviceBox, forceLayout, labelRoom, compactStations, COMPACT_STATION} from "../../studio/src/layout.js";
import {homeRouterOfPart, snapParts} from "../../studio/src/homeRouter.js";

// What a device covers on the map, measured here on its own: the icon, and under it the name (15px bold) and address line (12px mono).
function rects(n, p) {
  const [w, h] = n.kind === "switch" ? [27, 10] : n.kind === "router" ? [27, 13] : [27, 20];
  const ips = Object.values(n.ifaces || {}).filter(v => typeof v === "string");
  const sub = ips[0] ? ips[0] + (ips.length > 1 ? ` +${ips.length - 1}` : "") : "";
  const tw = Math.max((n.hostname || n.name).length * 8.3, sub.length * 7.2) / 2;
  return [[p.x - w, p.y - h, p.x + w, p.y + h], [p.x - tw, p.y + h, p.x + tw, p.y + h + (sub ? 36 : 20)]];
}
const hit = (a, b) => Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > 1 && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > 1;
const visible = spec => spec.nodes.filter(n => !homeRouterOfPart(spec, n.name));
function overlaps(spec, pos) {
  const shown = visible(spec), r = shown.map(n => rects(n, pos[n.name]));
  // two devices the network itself places (radios, in metres) stay where it says
  const given = n => Array.isArray(n.pos) || Number.isFinite(n.x);
  let count = 0;
  for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++)
    if (!(given(shown[i]) && given(shown[j])) && r[i].some(a => r[j].some(b => hit(a, b)))) count++;
  return count;
}
/** Pairs of cables (with no device in common) that cross as straight lines. */
function crossings(spec, pos) {
  const links = spec.links.map(l => l.map(e => e.split(":")[0]));
  const side = (a, b, c) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  let count = 0;
  for (let i = 0; i < links.length; i++) for (let j = i + 1; j < links.length; j++) {
    if (links[i].some(n => links[j].includes(n))) continue;
    const [a, b] = links[i].map(n => pos[n]), [c, d] = links[j].map(n => pos[n]);
    if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) count++;
  }
  return count;
}

function network() {
  const nodes = [], links = [], used = {};
  const add = (name, kind, extra = {}) => { nodes.push({name, kind, ...extra}); return name; };
  const port = n => `${n}:p${used[n] = (used[n] || 0) + 1}`;
  const join = (a, b) => links.push([port(a), port(b)]);
  const sw = (name, up) => { add(name, "switch"); if (up) join(up, name); return name; };
  const router = (name, up) => { add(name, "router", {ifaces: {g0: "192.168.100.1/24", g1: "10.0.0.1/8"}}); if (up) join(up, name); return name; };
  const pcs = (up, count, prefix) => { for (let i = 1; i <= count; i++) join(up, add(`${prefix}${i}`, "host", {ifaces: {eth0: `192.168.100.${i}/24`}})); };
  return {spec: {version: 1, name: "t", nodes, links}, add, join, sw, router, pcs};
}
const shapes = {
  "a star of 12": () => { const t = network(); t.sw("S"); t.pcs("S", 12, "PC"); return t.spec; },
  "a tree of three levels": () => { const t = network(); t.router("R"); t.sw("CORE", "R");
    for (let d = 1; d <= 3; d++) { t.sw(`D${d}`, "CORE"); for (let a = 1; a <= 3; a++) { t.sw(`A${d}${a}`, `D${d}`); t.pcs(`A${d}${a}`, 6, `P${d}${a}-`); } } return t.spec; },
  "a ring of routers with branches": () => { const t = network(); for (let i = 1; i <= 6; i++) t.router(`R${i}`, i > 1 ? `R${i - 1}` : null); t.join("R6", "R1");
    for (let i = 1; i <= 6; i++) { t.sw(`S${i}`, `R${i}`); t.pcs(`S${i}`, 5, `P${i}-`); } return t.spec; },
  "one switch with 48 computers": () => { const t = network(); t.sw("S"); t.pcs("S", 48, "PC"); return t.spec; },
  "two parts that are not connected": () => { const t = network(); t.router("R1"); t.sw("S1", "R1"); t.pcs("S1", 20, "A");
    t.sw("S2"); t.pcs("S2", 20, "B"); t.add("alone", "host"); return t.spec; },
  "212 devices": () => { const t = network(); t.router("R1"); t.sw("CORE", "R1"); for (let i = 1; i <= 10; i++) { t.sw(`S${i}`, "CORE"); t.pcs(`S${i}`, 20, `P${i}x`); } return t.spec; },
  "500 devices": () => { const t = network(); t.router("R1"); t.sw("CORE", "R1"); for (let i = 1; i <= 20; i++) t.sw(`S${i}`, "CORE");
    for (let i = 1; i <= 20; i++) t.pcs(`S${i}`, i <= 18 ? 24 : 23, `P${i}x`); return t.spec; },
  "200 switches in a chain": () => { const t = network(); t.sw("S1"); for (let i = 2; i <= 200; i++) t.sw(`S${i}`, `S${i - 1}`); return t.spec; },
};

for (const [title, make] of Object.entries(shapes)) test(`no device covers another: ${title}`, () => {
  const spec = make(), pos = autoLayout(spec);
  for (const n of spec.nodes) assert.ok(Number.isInteger(pos[n.name]?.x) && Number.isInteger(pos[n.name]?.y), `${n.name} has a position`);
  assert.equal(overlaps(spec, pos), 0);
});

test("trees have no crossing cables", () => {
  for (const title of ["a star of 12", "a tree of three levels", "one switch with 48 computers", "two parts that are not connected", "212 devices"]) {
    const spec = shapes[title]();
    assert.equal(crossings(spec, autoLayout(spec)), 0, title);
  }
});

test("the map is wider than it is tall", () => {
  for (const title of ["a tree of three levels", "212 devices", "500 devices"]) {
    const p = Object.values(autoLayout(shapes[title]()));
    const w = Math.max(...p.map(q => q.x)) - Math.min(...p.map(q => q.x)), h = Math.max(...p.map(q => q.y)) - Math.min(...p.map(q => q.y));
    assert.ok(w > h * 1.3 && w < h * 4.5, `${title}: ${w} x ${h}`);
  }
});

test("computers sit next to their own switch", () => {
  const spec = shapes["212 devices"](), pos = autoLayout(spec);
  for (const [a, b] of spec.links.map(l => l.map(e => e.split(":")[0]))) if (b.startsWith("P")) {
    const own = Math.hypot(pos[a].x - pos[b].x, pos[a].y - pos[b].y);
    for (let i = 1; i <= 10; i++) if (`S${i}` !== a) assert.ok(own < Math.hypot(pos[`S${i}`].x - pos[b].x, pos[`S${i}`].y - pos[b].y), `${b} is nearer to S${i} than to ${a}`);
  }
});

test("a wireless computer in a big network stays in range of its access point", () => {
  const t = network(); t.sw("S");
  for (let i = 1; i <= 8; i++) { t.join("S", t.add(`AP${i}`, "host", {model: "AP", wlan: {ssid: `room${i}`, security: "open"}}));
    for (let j = 1; j <= 8; j++) t.add(`L${i}-${j}`, "host", {model: "WLAPTOP", wifi: {ssid: `room${i}`}}); }
  const pos = autoLayout(t.spec);
  assert.equal(overlaps(t.spec, pos), 0);
  for (let i = 1; i <= 8; i++) for (let j = 1; j <= 8; j++) assert.ok(Math.hypot(pos[`L${i}-${j}`].x - pos[`AP${i}`].x, pos[`L${i}-${j}`].y - pos[`AP${i}`].y) <= 160, `L${i}-${j} is within the 40 m an access point reaches`);
});

test("a home router's parts stay under its icon", () => {
  const t = network(); t.sw("S"); t.pcs("S", 70, "PC"); t.router("HOME", "S"); t.sw("HOME-LAN"); t.join("HOME", "HOME-LAN");
  t.add("HOME-AP", "host", {model: "AP", wlan: {ssid: "HOME", security: "open"}}); t.join("HOME-LAN", "HOME-AP");
  for (const n of t.spec.nodes) if (n.name.startsWith("HOME")) n.about = "Home router: part.";
  const pos = autoLayout(t.spec);
  assert.equal(overlaps(t.spec, snapParts(t.spec, pos)), 0);
  assert.deepEqual(pos["HOME-LAN"], pos.HOME);
  assert.deepEqual(pos["HOME-AP"], pos.HOME);
});

test("positions the network itself gives are kept", () => {
  const spec = shapes["212 devices"]();
  spec.layout = {R1: {x: 10, y: 20}};
  assert.deepEqual(autoLayout(spec).R1, {x: 40, y: 80});
});

test("the same network gets the same positions every time", () => {
  for (const make of Object.values(shapes)) assert.deepEqual(autoLayout(make()), autoLayout(make()));
});

test("labs and examples that had no covered device keep their positions", () => {
  const root = new URL("../../examples/", import.meta.url);
  let kept = 0;
  for (const id of fs.readdirSync(root)) {
    const file = new URL(`${id}/spec.json`, root);
    if (!fs.existsSync(file)) continue;
    const spec = JSON.parse(fs.readFileSync(file)), before = forceLayout(spec);
    assert.equal(overlaps(spec, snapParts(spec, autoLayout(spec))), 0, id);
    if (overlaps(spec, snapParts(spec, before))) continue;
    assert.deepEqual(autoLayout(spec), before, id);
    kept++;
  }
  assert.ok(kept > 100, `${kept} unchanged`);
});

test("quick enough for a big network", () => {
  autoLayout(shapes["212 devices"]());   // warm up
  for (const [title, limit] of [["212 devices", 200], ["500 devices", 1000]]) {
    const spec = shapes[title](), start = performance.now();
    autoLayout(spec);
    const ms = performance.now() - start;
    assert.ok(ms < limit, `${title}: ${Math.round(ms)} ms`);
  }
});

// Names are drawn larger as the map is drawn smaller; they may grow only as far as there is room.
test("names grown to the room there is do not cover another device", () => {
  for (const [title, make] of Object.entries(shapes)) {
    const spec = make(), pos = autoLayout(spec), s = labelRoom(spec, pos);
    assert.ok(s >= 1 && s <= 2.8, `${title}: ${s}`);
    const grown = spec.nodes.map(n => { const [icon, [x0, y0, x1, y1]] = rects(n, pos[n.name]), mid = (x0 + x1) / 2;
      return [icon, [mid - (x1 - x0) * s / 2, y0, mid + (x1 - x0) * s / 2, y0 + (y1 - y0) * s]]; });
    for (let i = 0; i < grown.length; i++) for (let j = i + 1; j < grown.length; j++)
      assert.ok(!grown[i].some(a => grown[j].some(b => hit(a, b))), `${title}: ${spec.nodes[i].name} and ${spec.nodes[j].name} at ${s}`);
  }
});

test("with room around them names may grow all the way", () => {
  const spec = shapes["a star of 12"](), pos = autoLayout(spec);
  assert.equal(labelRoom(spec, Object.fromEntries(Object.entries(pos).map(([n, p]) => [n, {x: p.x * 10, y: p.y * 10}]))), 2.8);
});

test("one touching pair leaves the other names alone", () => {
  const t = network(), pos = {};
  for (let i = 0; i < 31; i++) pos[t.add("PC" + i, "host")] = {x: i % 7 * 200, y: Math.floor(i / 7) * 180};
  const before = labelRoom(t.spec, pos);
  pos.PC1 = {x: 10, y: 5};
  assert.equal(labelRoom(t.spec, pos), before);
  pos.PC1 = {x: 50, y: 0};   // only the icons meet
  assert.equal(labelRoom(t.spec, pos), before);
});

for (const [count, ring] of [[30, true], [40, true], [40, false]]) test(`switch ${ring ? "ring" : "chain"} of ${count} fills the map`, () => {
  const t = network();
  for (let i = 0; i < count; i++) t.sw("S" + i, i ? "S" + (i - 1) : null);
  if (ring) t.join("S0", "S" + (count - 1));
  const pos = autoLayout(t.spec), span = key => {
    const values = Object.values(pos).map(p => p[key]);
    return Math.max(...values) - Math.min(...values);
  };
  assert.equal(overlaps(t.spec, pos), 0);
  assert.equal(crossings(t.spec, pos), 0);
  assert.ok(span("x") > span("y"));
  const fit = Math.min(920 / (span("x") + 120), 460 / (span("y") + 120));
  assert.ok(15 * fit * (count > 30 ? labelRoom(t.spec, pos) : 2.8) >= 11);
});

for (const [count, minimum] of [[28, 28], [30, 30], [40, 40], [70, 46]]) test(`${count} laptops keep their wireless coverage`, () => {
  const t = network();
  t.join(t.sw("S"), t.add("AP1", "host", {model: "AP", wlan: {ssid: "room"}}));
  for (let i = 1; i <= count; i++) t.add("L1-" + i, "host", {model: "WLAPTOP", wifi: {ssid: "room"}});
  const pos = autoLayout(t.spec);
  const inRange = t.spec.nodes.filter(n => n.wifi && Math.hypot(pos[n.name].x - pos.AP1.x, pos[n.name].y - pos.AP1.y) <= 160);
  assert.ok(inRange.length >= minimum, String(inRange.length));
  const compact = compactStations(t.spec, pos);
  const boxes = t.spec.nodes.map(n => {
    const {x, y} = pos[n.name], scale = compact.has(n.name) ? COMPACT_STATION : 1;
    return rects(n, {x: 0, y: 0}).map(([l, top, r, bottom]) =>
      [x + l * scale, y + top * scale, x + r * scale, y + bottom * scale]);
  });
  for (let i = 0; i < boxes.length; i++) for (let j = 0; j < i; j++)
    assert.ok(!boxes[i].some(a => boxes[j].some(b => hit(a, b))), `${t.spec.nodes[i].name} covers ${t.spec.nodes[j].name}`);
});

test("on a saved map a pair 95 units apart leaves the names of all others as they were", () => {
  const t = network(), pos = {};
  for (let i = 0; i < 31; i++) pos[t.add("PC" + i, "host", {ifaces: {eth0: "10.0.0.1/24"}})] =
    {x: i % 7 * 200, y: Math.floor(i / 7) * 180};
  const before = labelRoom(t.spec, pos, new Set(), true);
  pos.PC1 = {x: 95, y: 4};
  assert.equal(labelRoom(t.spec, pos, new Set(), true), before);
  const fit = Math.min(920 / (6 * 200 + 120), 460 / (4 * 180 + 120));
  assert.ok(before * fit >= 1, "names are drawn at their full 15 px at Fit");
});

test("only laptops crowded at their own positions shrink", () => {
  const t = network(), pos = {};
  t.join(t.sw("S"), t.add("AP", "host", {model: "AP", wlan: {ssid: "room"}}));
  t.pcs("S", 10, "PC");
  for (let i = 0; i < 21; i++) {
    pos[t.add("L" + i, "host", {model: "WLAPTOP", wifi: {ssid: "room"}})] =
      {x: i % 7 * 130, y: Math.floor(i / 7) * 110};
    assert.equal(compactStations(t.spec, pos).size, 0);
  }
  pos.L1.x = 34;
  assert.deepEqual(compactStations(t.spec, pos), new Set(["L0", "L1"]));
});

for (const count of [30, 40]) for (const ring of [true, false]) test(`${count} switches with leaves, ring=${ring}`, () => {
  const t = network();
  for (let i = 0; i < count; i++) t.sw("S" + i, i ? "S" + (i - 1) : null);
  if (ring) t.join("S0", "S" + (count - 1));
  t.pcs("S4", 2, "PC");
  t.router("R", "S10");
  const pos = autoLayout(t.spec), span = key => {
    const values = Object.values(pos).map(p => p[key]);
    return Math.max(...values) - Math.min(...values);
  };
  assert.equal(overlaps(t.spec, pos), 0);
  assert.ok(span("x") > span("y"));
  assert.ok(15 * Math.min(920 / (span("x") + 120), 460 / (span("y") + 120)) * labelRoom(t.spec, pos) >= 11);
});

test("laptops keep their size in every shipped example, also where two are close", () => {
  const root = new URL("../../examples/", import.meta.url);
  for (const dir of fs.readdirSync(root)) {
    const file = new URL(`${dir}/spec.json`, root);
    if (!fs.existsSync(file)) continue;
    const spec = JSON.parse(fs.readFileSync(file));
    assert.deepEqual([...compactStations(spec, autoLayout(spec))], [], dir);
  }
});

test("a map saved as the program laid it out keeps the name size it had, so names do not run into each other", () => {
  for (const title of ["212 devices", "500 devices"]) {
    const spec = shapes[title](), pos = autoLayout(spec);
    assert.equal(labelRoom(spec, pos, undefined, true), labelRoom(spec, pos), title);
  }
});

test("a further address has its own label line, and the automatic layout keeps room for it", () => {
  const one = {name: "R", kind: "router", ifaces: {g0: "10.0.1.1/24"}}, two = {...one, secondary: {g0: ["192.168.100.200/24"]}};
  assert.equal(deviceBox(two).bottom, deviceBox(one).bottom + 15, "one line taller");
  assert.ok(deviceBox(two).tw > deviceBox(one).tw, "as wide as the longer address");
  const t = network();
  t.sw("CORE"); for (let i = 1; i <= 40; i++) t.router(`R${i}`, "CORE");
  for (const n of t.spec.nodes) if (n.kind === "router") n.secondary = {g0: ["192.168.200.1/24", "192.168.201.1/24"]};
  const pos = autoLayout(t.spec), boxes = t.spec.nodes.map(n => { const b = deviceBox(n), p = pos[n.name];
    return [[p.x - b.iw, p.y - b.ih, p.x + b.iw, p.y + b.ih], [p.x - b.tw, p.y + b.ih, p.x + b.tw, p.y + b.bottom]]; });
  let hits = 0;
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (boxes[i].some(a => boxes[j].some(b => hit(a, b)))) hits++;
  assert.equal(hits, 0);
});
