import {positionOf} from "../../engine/src/wireless.js";
import {MAP_UNITS_PER_METRE} from "./wireless.js";
import {homeRouterOfPart} from "./homeRouter.js";
import {iconHalf} from "./iconShape.js";

// Automatic layout for a spec's devices, the same for the same network every time.
// A small network gets a force-directed placement: switches and routers are pulled to the middle, hosts and servers sit around them.
// Where that would put one device over another (it has to fit a fixed box), the network is drawn as a tree instead: routers in the
// middle, their switches around them, end devices in rows next to their switch.

/** What the map calls a device: the hostname it was given, or (while it still has the factory's "Switch" or "Router") its name in the project. */
export const deviceLabel = n => n.hostname && !/^(switch|router)$/i.test(n.hostname) ? n.hostname : n.name;

/** The key address under the device name: its first address (and how many more), or what a switch runs. */
export function caption(n) {
  const ips = n.ifaces ? Object.values(n.ifaces).filter(v => typeof v === "string") : [];
  const address = ips[0] ? ips[0] + (ips.length > 1 ? ` +${ips.length - 1}` : "") : "";
  if (n.kind === "switch") return address || (n.stp ? ({rstp: "RSTP", pvst: "PVST+", "rapid-pvst": "Rapid PVST+"}[n.stp.mode] || "STP") : n.vlans ? "VLANs" : "");
  if (n.model === "FW" || n.firewall) {   // a firewall: how it judges traffic and how many zones it has, rather than an address
    const zones = new Set(Object.values(n.firewall?.zones || {})).size;
    return `${n.firewall?.stateful === false ? "stateless" : "stateful"} · ${zones === 0 ? "no zones" : `${zones} zone${zones === 1 ? "" : "s"}`}`;
  }
  return address;
}

/** The line under the address for further addresses (spec key `secondary`): the first one, and how many more. "" for most devices. */
export function furtherCaption(n) {
  if (n.firewall || n.model === "FW") return "";
  const all = Object.entries(n.secondary || {}).flatMap(([name, list]) => n.ifaces?.[name] ? list : []);
  return all.length ? all[0] + (all.length > 1 ? ` +${all.length - 1}` : "") : "";
}

/** What a device covers on the map, around its position: the icon, and under it the name (15px) and the address lines (12px). */
export function deviceBox(n) {
  const [iw, ih] = iconHalf(n), sub = caption(n), more = furtherCaption(n);
  const tw = Math.ceil(Math.max(deviceLabel(n).length * 8.3, sub.length * 7.3, more.length * 7.3) / 2);
  return {iw, ih, tw, w: Math.max(iw, tw), top: ih, bottom: ih + 36 + (more ? 15 : 0)};
}
const meets = (a, b) => Math.min(a[2], b[2]) > Math.max(a[0], b[0]) && Math.min(a[3], b[3]) > Math.max(a[1], b[1]);
const rects = (box, p) => [[p.x - box.iw, p.y - box.ih, p.x + box.iw, p.y + box.ih], [p.x - box.tw, p.y + box.ih, p.x + box.tw, p.y + box.bottom]];

export const MAX_LABEL_SCALE = 2.8;
/** How much larger than usual the names may be drawn without introducing new collisions. On a map with `saved` positions the tightest
 *  tenth of the devices does not count: two that someone put close together must not shrink the names of all the others. */
export function labelRoom(spec, pos, compact = compactStations(spec, pos), saved = false) {
  const all = drawn(spec).filter(n => pos[n.name]).map(n => {
    const box = deviceBox(n), small = compact.has(n.name);
    if (small) for (const key of Object.keys(box)) box[key] *= COMPACT_STATION;
    return {...box, ...pos[n.name], small};
  });
  const rooms = all.map(() => MAX_LABEL_SCALE);   // per device
  let room = MAX_LABEL_SCALE;
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const [a, b] = all[i].y <= all[j].y ? [all[i], all[j]] : [all[j], all[i]];   // a is the upper one
    if (a.small && b.small) continue;   // both have fixed-size names
    const dx = Math.abs(a.x - b.x), dy = b.y - a.y;
    if (dx <= a.iw + b.iw && dy <= a.ih + b.ih) continue;   // the icons themselves touch
    if (dx >= (a.tw + b.tw) * room + b.iw + a.iw || dy >= b.ih + a.bottom * room) continue;
    // the two name blocks meet once they are both wide and tall enough; the upper name meets the lower icon the same way
    const names = Math.max(dx / (a.tw + b.tw), (dy - (b.ih - a.ih)) / (a.bottom - a.ih));
    const icon = Math.max((dx - b.iw) / a.tw, (dy - b.ih - a.ih) / (a.bottom - a.ih));
    // A pair already overlapping at normal size cannot be fixed by limiting every other name.
    const limit = Math.min(names, icon);
    if (limit < 1) continue;
    if (saved) for (const k of [i, j]) rooms[k] = Math.min(rooms[k], limit);
    else room = Math.min(room, limit);
  }
  if (saved && all.length) room = rooms.sort((a, b) => a - b)[Math.floor(all.length / 10)];
  return Math.max(1, Math.floor(room * 100) / 100);
}

/** The devices placed so far, to ask whether another one would cover any of them. A grid of cells keeps the question cheap. */
function occupancy() {
  const cells = new Map(), CELL = 200;
  const keys = ([x0, y0, x1, y1]) => { const out = [];
    for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++) for (let j = Math.floor(y0 / CELL); j <= Math.floor(y1 / CELL); j++) out.push(`${i},${j}`);
    return out; };
  return {
    covers: (box, p) => rects(box, p).some(a => keys(a).some(k => cells.get(k)?.some(b => meets(a, b)))),
    add: (box, p) => { for (const a of rects(box, p)) for (const k of keys(a)) cells.has(k) ? cells.get(k).push(a) : cells.set(k, [a]); },
  };
}

/** The devices the map draws: a home router's switch and radio are inside its one icon. */
const drawn = spec => spec.nodes.filter(n => !homeRouterOfPart(spec, n.name));

function covered(spec, pos) {
  const taken = occupancy();
  return drawn(spec).some(n => { const box = deviceBox(n); if (taken.covers(box, pos[n.name])) return true; taken.add(box, pos[n.name]); return false; });
}

/** Above this many devices they cannot all fit the fixed box, so the force placement is not even tried. */
const BIG_NETWORK = 60;

// ---------------------------------------------------------------- the tree placement

const GAP = 26, ROW_GAP = 24, VIEW_W = 920, VIEW_H = 460;   // the map on a 1366 x 768 laptop, which the shape aims to fill
const COLUMNS = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32];

/** A block is a set of placed devices around its own top device at (0, 0), with the room it takes. */
const single = (name, box) => ({at: [[name, 0, 0]], l: -box.w, r: box.w, t: -box.top, b: box.bottom});
function put(into, block, dx, dy) {
  for (const [name, x, y] of block.at) into.at.push([name, x + dx, y + dy]);
  into.l = Math.min(into.l, block.l + dx); into.r = Math.max(into.r, block.r + dx);
  into.t = Math.min(into.t, block.t + dy); into.b = Math.max(into.b, block.b + dy);
}
const empty = () => ({at: [], l: 0, r: 0, t: 0, b: 0});
/** The same block with its devices mirrored top to bottom; each label stays under its device. */
function turned(block, boxes) {
  const out = empty(); out.t = Infinity; out.b = -Infinity; out.l = block.l; out.r = block.r;
  for (const [name, x, y] of block.at) { const box = boxes.get(name); out.at.push([name, x, -y]); out.t = Math.min(out.t, -y - box.top); out.b = Math.max(out.b, -y + box.bottom); }
  return out;
}
function bounds(block) {
  return {w: block.r - block.l, h: block.b - block.t};
}
/** How large the block would be drawn when Fit shows all of it. */
const fitScale = block => Math.min(VIEW_W / (bounds(block).w + 60), VIEW_H / (bounds(block).h + 60));

/** Blocks side by side, their top devices `drop` below or above (0, 0). */
function row(into, blocks, drop, boxes, up = false) {
  const total = blocks.reduce((sum, b) => sum + b.r - b.l + GAP, -GAP);
  let x = -total / 2;
  for (const block of blocks) {
    const b = up ? turned(block, boxes) : block;
    put(into, b, x - block.l, up ? -drop : drop);
    x += block.r - block.l + GAP;
  }
}

/** End devices in rows, every other row half a place to the side so that cables to the lower rows pass between. */
function grid(names, columns, boxes) {
  const all = names.map(n => boxes.get(n));
  const cw = 2 * Math.max(...all.map(b => b.w)) + GAP, ch = Math.max(...all.map(b => b.top + b.bottom)) + ROW_GAP;
  const cols = Math.min(columns, names.length), rows = Math.ceil(names.length / cols);
  const out = empty(); out.t = Infinity; out.b = -Infinity;
  names.forEach((name, i) => {
    const r = Math.floor(i / cols), inRow = r === rows - 1 ? names.length - r * cols : cols;
    const x = (i % cols - (inRow - 1) / 2) * cw + (rows > 1 ? (r % 2 ? cw / 4 : -cw / 4) : 0);
    put(out, single(name, boxes.get(name)), x, r * ch);
  });
  return out;
}

// A full-size laptop and its name take more space than a large class
// can share within radio range. Keep map distances in metres unchanged.
export const COMPACT_STATION = 0.5;

const CROWD = 20;   // an access point with more wireless devices than this has them packed close

// Re-evaluate after a move or reload. Only stations in a crowd whose full
// boxes intersect another device need the smaller drawing.
export function compactStations(spec, pos) {
  const result = new Set();
  if (!spec?.nodes.some(n => n.wifi)) return result;
  const {stations} = neighbours(spec), counts = new Map();
  for (const ap of stations.values()) counts.set(ap, (counts.get(ap) || 0) + 1);
  if (![...counts.values()].some(c => c > CROWD)) return result;
  const boxes = drawn(spec).filter(n => pos[n.name]).map(n => ({n, parts: rects(deviceBox(n), pos[n.name])}));
  for (const {n, parts} of boxes) {
    if (counts.get(stations.get(n.name)) > CROWD && boxes.some(other => other.n !== n && parts.some(a => other.parts.some(b => meets(a, b)))))
      result.add(n.name);
  }
  return result;
}

/** Wireless devices around their access point, nearest places first: a radio reaches only so far. None straight above it, where its cable is. */
function cluster(hub, stations, boxes) {
  const all = stations.map(n => boxes.get(n)), own = boxes.get(hub);
  const scale = stations.length > CROWD ? COMPACT_STATION : 1;
  const width = Math.max(...all.map(b => b.w));
  const cw = scale === 1 ? Math.max(2 * width, own.w + width) + 6 : Math.ceil(2 * width * scale) + 4;
  const ch = Math.ceil(Math.max(own.top + own.bottom, ...all.map(b => b.top + b.bottom)) * scale) + 4;
  const reach = Math.ceil(Math.sqrt(stations.length)) + 1, places = [];
  const clearance = own.w + width * scale + 2;
  const below = own.bottom + Math.max(...all.map(b => b.top)) * scale + 2;
  const above = own.top + Math.max(...all.map(b => b.bottom)) * scale + 2;
  for (let i = -reach; i <= reach; i++) for (let j = -reach; j <= reach; j++) {
    const x = i * cw, y = j * ch;
    if (!i && j <= 0) continue;
    if (scale < 1 && Math.abs(x) < clearance && y < below && y > -above) continue;
    places.push({x, y});
  }
  places.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y) || b.y - a.y || a.x - b.x);
  const out = single(hub, own);
  stations.forEach((name, i) => put(out, single(name, boxes.get(name)), places[i].x, places[i].y));
  return out;
}

/** Who is joined to whom: cables, console cables, and each wireless device to an access point of its network. */
function neighbours(spec) {
  const shown = name => homeRouterOfPart(spec, name) || name;
  const links = new Map(drawn(spec).map(n => [n.name, new Set()]));
  const join = (a, b) => { if (a !== b && links.has(a) && links.has(b)) { links.get(a).add(b); links.get(b).add(a); } };
  for (const [a, b] of spec.links) join(shown(a.split(":")[0]), shown(b.split(":")[0]));
  for (const [a, b] of spec.consoles || []) join(shown(a), shown(b));
  const points = spec.nodes.filter(n => n.wlan || n.model === "LAP"), turns = new Map(), stations = new Map();
  for (const n of spec.nodes) {
    if (!n.wifi || links.get(n.name)?.size) continue;
    let near = points.filter(p => p.wlan?.ssid === n.wifi.ssid);
    if (!near.length) near = points.filter(p => !p.wlan);
    if (!near.length) continue;
    const turn = turns.get(n.wifi.ssid) || 0, ap = shown(near[turn % near.length].name);
    turns.set(n.wifi.ssid, turn + 1); join(ap, n.name); stations.set(n.name, ap);
  }
  return {links, stations};
}

/** The device of a connected part that leaves the smallest pieces when taken away: its middle. */
function middleOf(part, links, rank) {
  const parent = new Map([[part[0], null]]), order = [part[0]];
  for (const n of order) for (const m of links.get(n)) if (!parent.has(m)) { parent.set(m, n); order.push(m); }
  const size = new Map(order.map(n => [n, 1])), largest = new Map();
  for (const n of order.slice().reverse()) { const p = parent.get(n); if (p === null) continue;
    size.set(p, size.get(p) + size.get(n)); largest.set(p, Math.max(largest.get(p) || 0, size.get(n))); }
  const piece = n => Math.max(largest.get(n) || 0, part.length - size.get(n));
  return part.reduce((best, n) => piece(n) - piece(best) < 0 || (piece(n) === piece(best) && rank(n) < rank(best)) ? n : best);
}

/** The routers of a part that are cabled to each other, in the order along their chain or ring; [] when one router is the hub of the others. */
function backbone(part, links, isRouter) {
  const seen = new Set();
  let best = [];
  const near = n => [...links.get(n)].filter(isRouter);
  for (const first of part) {
    if (!isRouter(first) || seen.has(first)) continue;
    const group = [first]; seen.add(first);
    for (const n of group) for (const m of near(n)) if (!seen.has(m)) { seen.add(m); group.push(m); }
    if (group.length > best.length) best = group;
  }
  if (best.length < 2) return [];
  if (best.some(n => near(n).length > 2) && best.reduce((sum, n) => sum + near(n).length, 0) === 2 * (best.length - 1)) return [];
  const start = best.reduce((a, n) => near(n).length < near(a).length ? n : a), order = [], done = new Set(), stack = [start];
  while (stack.length) { const n = stack.pop(); if (done.has(n)) continue; done.add(n); order.push(n); stack.push(...near(n).reverse()); }
  return order;
}

/** One connected part as trees hanging from `roots`: each device belongs to the root nearest to it. */
function trees(roots, links) {
  const kids = new Map(roots.map(n => [n, []])), queue = [...roots];
  for (const n of queue) for (const m of links.get(n)) if (!kids.has(m)) { kids.set(m, []); kids.get(n).push(m); queue.push(m); }
  return {kids, queue};
}

/** Lay out one connected part with its end devices in rows of at most `columns`, on one side of its middle or on both. */
function arrange(roots, tree, context, columns, sides) {
  const {boxes, stations, isRouter} = context, {kids, queue} = tree;
  const ends = n => !kids.get(n).length && !isRouter(n);
  const wireless = n => kids.get(n).filter(m => stations.get(m) === n && ends(m));
  const blocks = new Map(), routed = new Map();   // per device: its block, and whether a router is in it
  const branch = (n, names) => {
    const radio = wireless(n);
    const own = radio.length ? cluster(n, radio, boxes) : single(n, boxes.get(n));
    const wired = names.filter(m => !radio.includes(m)), leaves = wired.filter(ends), items = wired.filter(m => !ends(m)).map(m => blocks.get(m));
    if (leaves.length) items.splice(Math.ceil(items.length / 2), 0, grid(leaves, columns, boxes));
    return {own, items, fan: wired.length};
  };
  // the further down the longer the cables of a device with many of them, for their port names
  const dropFor = (own, fan) => Math.max(own.b + ROW_GAP + 40, 120 + Math.min(fan, 48) * 3);
  for (let i = queue.length - 1; i >= 0; i--) {
    const n = queue[i];
    routed.set(n, isRouter(n) || kids.get(n).some(m => routed.get(m)));
    if (roots.includes(n)) continue;
    const {own, items, fan} = branch(n, kids.get(n));
    if (items.length) row(own, items, dropFor(own, fan) + Math.max(...items.map(b => -b.t - 30), 0), boxes);
    blocks.set(n, own);
  }
  if (roots.length === 1) {
    const root = roots[0], names = kids.get(root), radio = wireless(root);
    const own = radio.length ? cluster(root, radio, boxes) : single(root, boxes.get(root));
    const wired = names.filter(m => !radio.includes(m)), leaves = wired.filter(ends);
    const items = wired.filter(m => !ends(m)).map(m => ({block: blocks.get(m), router: routed.get(m)}));
    let up = [], down = [];
    if (sides === 2) {
      // routers go on top; the rest goes to the side that is narrower so far
      const width = list => list.reduce((sum, b) => sum + b.r - b.l + GAP, 0);
      const half = Math.ceil(leaves.length / 2);
      for (const item of items) if (item.router && !isRouter(root)) up.push(item.block);
      for (const item of items) if (!item.router || isRouter(root)) (width(up) < width(down) ? up : down).push(item.block);
      const split = leaves.length > 1 && !up.length ? half : 0;
      if (split) up.push(grid(leaves.slice(0, split), columns, boxes));
      if (leaves.length) down.push(grid(leaves.slice(split), columns, boxes));
    } else {
      for (const item of items) (item.router && !isRouter(root) ? up : down).push(item.block);
      if (leaves.length) down.splice(Math.ceil(down.length / 2), 0, grid(leaves, columns, boxes));
    }
    const drop = dropFor(own, sides === 2 ? wired.length / 2 : wired.length);
    if (down.length) row(own, down, drop + Math.max(...down.map(b => -b.t - 30), 0), boxes);
    if (up.length) row(own, up, drop + Math.max(...up.map(b => -b.t - 30), 0), boxes, true);
    return own;
  }
  // several routers: a row, or the two long sides of a ring, with what hangs on each one above or below it
  const top = roots.length < 4 ? [] : roots.slice(0, Math.ceil(roots.length / 2));
  const bottom = roots.slice(top.length).reverse();
  const sidesOf = list => list.map(n => { const {own, items, fan} = branch(n, kids.get(n)); if (items.length) row(own, items, dropFor(own, fan), boxes); return own; });
  const above = sidesOf(top).map(b => turned(b, boxes)), below = sidesOf(bottom), out = empty();
  let x = 0;
  for (let i = 0; i < Math.max(above.length, below.length); i++) {
    const pair = [above[i], below[i]].filter(Boolean);
    const left = Math.min(...pair.map(b => b.l)), right = Math.max(...pair.map(b => b.r));
    if (above[i]) put(out, above[i], x - left, -80);
    if (below[i]) put(out, below[i], x - left, 80);
    x += right - left + Math.max(GAP, 110);   // room for the port names on the cables between routers
  }
  return out;
}

// Follow the cables back and forth across the map. An even number of rows
// leaves both ends on the left, with a clear column for the closing cable.
function switchRows(order, boxes, ring) {
  const all = order.map(name => boxes.get(name));
  const dx = Math.max(100, ...all.map(b => 2 * b.w + GAP));
  const dy = Math.max(104, ...all.map(b => b.top + b.bottom + ROW_GAP));
  const rows = 2 * Math.max(1, Math.round(Math.sqrt(order.length * dx * VIEW_H / (dy * VIEW_W)) / 2));
  const cols = Math.ceil(order.length / rows), out = empty();
  let i = 0;
  for (let r = 0; r < rows; r++) {
    const count = Math.ceil((order.length - i) / (rows - r));
    for (let j = 0; j < count; j++) {
      const name = order[i++];
      let x = r % 2 ? cols - 1 - j : j;
      if (ring && (i === 1 || i === order.length)) x = -1;
      put(out, single(name, boxes.get(name)), x * dx, r * dy);
    }
  }
  return out;
}

/** The arrangement of one connected part that Fit can draw largest. */
function arrangePart(part, context) {
  const {links, boxes, isRouter, rank} = context;
  if (part.length === 1) return single(part[0], boxes.get(part[0]));
  // Count only switch neighbours along the chain. Put short branches
  // outside the folded rows, near their switch and clear of the return cable.
  const switches = part.filter(context.isSwitch);
  const leaves = part.filter(n => !context.isSwitch(n));
  const degree = n => [...links.get(n)].filter(context.isSwitch).length;
  if (switches.length >= 20 && switches.every(n => degree(n) <= 2) &&
      leaves.length <= switches.length / 4 && leaves.every(n => links.get(n).size === 1)) {
    const out = switchRows(backbone(switches, links, context.isSwitch), boxes, switches.every(n => degree(n) === 2));
    if (!leaves.length) return out;
    const step = Math.max(120, ...leaves.map(n => 3 * boxes.get(n).w + GAP));
    const top = out.t - 110, bottom = out.b + 80;
    for (const name of leaves) {
      const [, x, y] = out.at.find(([n]) => links.get(name).has(n));
      const rowY = y - top < bottom - y ? top : bottom;
      let at = x;
      for (let i = 1; out.at.some(([, px, py]) => py === rowY && Math.abs(px - at) < step); i++)
        at = x + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * step;
      put(out, single(name, boxes.get(name)), at, rowY);
    }
    return out;
  }
  const spine = backbone(part, links, isRouter), middle = [middleOf(part, links, rank)];
  let best = null, score = 0;
  // the routers' own shape is kept unless hanging everything from the middle draws the devices a good deal larger
  for (const [roots, weight] of spine.length ? [[spine, 1], [middle, 0.7]] : [[middle, 1]]) {
    const tree = trees(roots, links);
    for (const sides of roots.length === 1 ? [1, 2] : [1]) for (const columns of COLUMNS) {
      const block = arrange(roots, tree, context, columns, sides);
      const value = fitScale(block) * weight * (sides === 2 ? 0.92 : 1);
      if (value > score * 1.001) { best = block; score = value; }
    }
  }
  return best;
}

function treeLayout(spec, w, h) {
  const nodes = drawn(spec), byName = new Map(nodes.map((n, i) => [n.name, {n, i}]));
  const {links, stations} = neighbours(spec);
  const isRouter = name => byName.get(name).n.kind === "router";
  const context = {links, stations, isRouter, isSwitch: name => byName.get(name).n.kind === "switch", boxes: new Map(nodes.map(n => [n.name, deviceBox(n)])),
    rank: name => (byName.get(name).n.kind === "switch" ? 0 : isRouter(name) ? 1 : 2) * nodes.length + byName.get(name).i};
  const seen = new Set(), parts = [];
  for (const n of nodes) {
    if (seen.has(n.name)) continue;
    const part = [n.name]; seen.add(n.name);
    for (const a of part) for (const b of links.get(a)) if (!seen.has(b)) { seen.add(b); part.push(b); }
    parts.push(arrangePart(part, context));
  }
  // the parts in rows, the tallest first
  parts.sort((a, b) => bounds(b).h - bounds(a).h || bounds(b).w - bounds(a).w);
  const area = parts.reduce((sum, p) => sum + (bounds(p).w + 2 * GAP) * (bounds(p).h + 2 * GAP), 0);
  const wide = Math.max(...parts.map(p => bounds(p).w), Math.sqrt(area * VIEW_W / VIEW_H));
  const all = {at: [], l: Infinity, r: -Infinity, t: Infinity, b: -Infinity};
  let x = 0, y = 0, tall = 0;
  for (const part of parts) {
    const size = bounds(part);
    if (x && x + size.w > wide) { x = 0; y += tall + 3 * ROW_GAP; tall = 0; }
    put(all, part, x - part.l, y - part.t);
    x += size.w + 2 * GAP; tall = Math.max(tall, size.h);
  }
  return Object.fromEntries(all.at.map(([name, px, py]) => [name, {x: Math.round(w / 2 + px - (all.l + all.r) / 2), y: Math.round(h / 2 + py - (all.t + all.b) / 2)}]));
}

// ---------------------------------------------------------------- the choice

/** Devices the network does not place are moved, the shortest way found, off the devices it does. */
function offEachOther(spec, pos) {
  const taken = occupancy(), free = [];
  for (const n of drawn(spec)) if (positionOf(spec, n)) taken.add(deviceBox(n), pos[n.name]); else free.push(n);
  for (const n of free) {
    const box = deviceBox(n), from = pos[n.name];
    let at = from;
    for (let r = 1; taken.covers(box, at) && r < 400; r++) for (let a = 0; a < 16 && taken.covers(box, at); a++)
      at = {x: Math.round(from.x + r * 20 * Math.cos(a * Math.PI / 8)), y: Math.round(from.y + r * 20 * Math.sin(a * Math.PI / 8))};
    taken.add(box, at); pos[n.name] = at;
  }
  return pos;
}

/** Positions the network itself gives (a `layout`, or a radio's place in metres) win over the placement. */
function givenPositions(spec, pos) {
  for (const node of spec.nodes) {
    const point = positionOf(spec, node);
    if (point) pos[node.name] = {x: point.x * MAP_UNITS_PER_METRE, y: point.y * MAP_UNITS_PER_METRE};
  }
  return pos;
}
const partsUnderRouter = (spec, pos) => {
  for (const n of spec.nodes) { const home = homeRouterOfPart(spec, n.name); if (home && pos[home]) pos[n.name] = pos[home]; }
  return pos;
};

/** positions: {name: {x, y}}, around the middle of a w × h box; a big network reaches beyond it. */
export function autoLayout(spec, w = 900, h = 560) {
  if (drawn(spec).length <= BIG_NETWORK) {
    const force = forceLayout(spec, w, h), shown = partsUnderRouter(spec, {...force});
    if (!covered(spec, shown)) return force;
    if (spec.nodes.some(n => positionOf(spec, n))) return offEachOther(spec, shown);
  }
  const pos = givenPositions(spec, treeLayout(spec, w, h));
  return partsUnderRouter(spec, spec.nodes.some(n => positionOf(spec, n)) ? offEachOther(spec, partsUnderRouter(spec, pos)) : pos);
}

/** The force-directed placement, fitted into a w × h box. */
export function forceLayout(spec, w = 900, h = 560) {
  const nodes = spec.nodes.map(n => n.name), kind = Object.fromEntries(spec.nodes.map(n => [n.name, n.kind]));
  const edges = spec.links.map(l => [l[0].split(":")[0], l[1].split(":")[0]]).filter(([a, b]) => kind[a] && kind[b]);
  const core = nodes.filter(n => kind[n] === "switch" || kind[n] === "router"), edge = nodes.filter(n => !core.includes(n));
  const pos = {}, cx = w / 2, cy = h / 2;
  core.forEach((n, i) => { const a = 2 * Math.PI * i / Math.max(1, core.length) - Math.PI / 2;
    const r = core.length > 1 ? Math.min(w, h) * 0.22 : 0; pos[n] = {x: cx + r * Math.cos(a), y: cy + r * Math.sin(a)}; });
  edge.forEach((n, i) => { const a = 2 * Math.PI * (i + 0.5) / Math.max(1, edge.length) - Math.PI / 2;
    pos[n] = {x: cx + Math.min(w, h) * 0.42 * Math.cos(a), y: cy + Math.min(w, h) * 0.42 * Math.sin(a)}; });
  // a host starts next to its first neighbour, pushed outwards
  for (const n of edge) { const e = edges.find(([a, b]) => a === n || b === n); if (!e) continue;
    const m = e[0] === n ? e[1] : e[0]; const p = pos[m]; const dx = p.x - cx, dy = p.y - cy, d = Math.hypot(dx, dy) || 1;
    pos[n] = {x: p.x + (dx / d) * 140 + (pos[n].x - cx) * 0.2, y: p.y + (dy / d) * 140 + (pos[n].y - cy) * 0.2}; }

  const L = 150, kRep = 9000;
  for (let it = 0; it < 400; it++) {
    const f = Object.fromEntries(nodes.map(n => [n, {x: 0, y: 0}]));
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = pos[nodes[i]], b = pos[nodes[j]]; let dx = a.x - b.x, dy = a.y - b.y; let d2 = dx * dx + dy * dy;
      if (d2 < 1) { dx = 1; dy = 0.5; d2 = 1.25; }
      const d = Math.sqrt(d2), s = kRep / d2;
      f[nodes[i]].x += s * dx / d; f[nodes[i]].y += s * dy / d; f[nodes[j]].x -= s * dx / d; f[nodes[j]].y -= s * dy / d;
    }
    for (const [a, b] of edges) { if (a === b) continue;
      const p = pos[a], q = pos[b], dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy) || 1, s = 0.05 * (d - L);
      f[a].x += s * dx / d; f[a].y += s * dy / d; f[b].x -= s * dx / d; f[b].y -= s * dy / d; }
    const cool = 1 - it / 400;
    for (const n of nodes) {
      const g = core.includes(n) ? 0.02 : 0.004;                       // gravity to the middle
      f[n].x += (cx - pos[n].x) * g; f[n].y += (cy - pos[n].y) * g;
      const m = Math.hypot(f[n].x, f[n].y), lim = 20 * cool + 0.5;
      if (m > lim) { f[n].x *= lim / m; f[n].y *= lim / m; }
      pos[n].x += f[n].x; pos[n].y += f[n].y;
    }
  }
  // fit into the box with a margin
  const xs = nodes.map(n => pos[n].x), ys = nodes.map(n => pos[n].y), M = 70;
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const s = Math.min((w - 2 * M) / Math.max(1, x1 - x0), (h - 2 * M) / Math.max(1, y1 - y0), 1.4);
  for (const n of nodes) pos[n] = {x: Math.round(w / 2 + (pos[n].x - (x0 + x1) / 2) * s), y: Math.round(h / 2 + (pos[n].y - (y0 + y1) / 2) * s)};
  return givenPositions(spec, pos);
}
