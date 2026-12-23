// A MAC address belongs to the hardware, so the project keeps it: adding or removing devices and ports must not change one (port security,
// MAC sign-in and the call manager know a device by it).
//   - an IP phone: `mac` on its node; the PC port's address is the one after it;
//   - every other device but a hub (its ports have none): `macs` on its node, {where: address}. `where` is a port name, "p1..24" for numbered
//     ports with consecutive addresses, ":bridge" (a switch's own address, used by its VLAN interfaces), ":stp" (its spanning tree ID, unless
//     stp.mac sets one), "routed:PORT" (a switch port with an IP address) or "radio:PORT" (an access point radio that also holds the next 16).
// A node with neither (a project from before they were stored, or written by hand) is numbered in the order of the devices (network.js), and
// pinMacs (pinmacs.js) then writes those addresses into the project.
//
// A device put where a deleted one was is a stranger to port security, so an address the project has given out is never given out again.
// `macsUsed` on the spec remembers those nobody holds any more: the highest port and radio address (new blocks go after it) and every
// deleted phone's. It is left out when there is nothing to remember.

const MAC = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i;
const RANGE = /^(.*?)([1-9]\d*|0)\.\.([1-9]\d*|0)$/;
const PHONE = "IP-PHONE";
const RADIO_SIZE = 17;   // the radio's own address and one for each network name it can broadcast (wireless.js bssidFor)

const number = mac => parseInt(mac.replace(/:/g, ""), 16);
const text = n => n.toString(16).padStart(12, "0").match(/../g).join(":");
export const nextMac = mac => text((number(mac) + 1) % 2 ** 48);
const span = (mac, size) => Array.from({length: size}, (_, i) => text((number(mac) + i) % 2 ** 48));
const sizeOf = where => where.startsWith("radio:") ? RADIO_SIZE : 1;

/** [where, address] for every place a `macs` object names, ranges written out. */
export function* expandMacs(macs = {}) {
  for (const [key, mac] of Object.entries(macs)) {
    const range = key.match(RANGE);
    if (!range) yield [key, mac.toLowerCase()];
    else for (let i = +range[2]; i <= +range[3]; i++) yield [range[1] + i, text((number(mac) + i - +range[2]) % 2 ** 48)];
  }
}

/** The short form of a Map where -> address: numbered ports with consecutive addresses share one line. */
export function compressMacs(table) {
  const split = where => where.match(/^(.*?)([1-9]\d*|0)$/) ?? [where, where, null];
  const entries = [...table].map(([where, mac]) => { const [, prefix, n] = split(where); return {where, mac, prefix, n: n === null ? null : +n}; });
  const order = new Map(); for (const e of entries) if (!order.has(e.prefix)) order.set(e.prefix, order.size);
  entries.sort((a, b) => order.get(a.prefix) - order.get(b.prefix) || a.n - b.n);
  const out = {};
  for (let i = 0, j; i < entries.length; i = j) {
    const first = entries[i];
    for (j = i + 1; first.n !== null && sizeOf(first.where) === 1 && j < entries.length; j++)
      if (entries[j].prefix !== first.prefix || entries[j].n !== first.n + j - i || number(entries[j].mac) !== number(first.mac) + j - i) break;
    out[j - i > 1 ? `${first.where}..${entries[j - 1].n}` : first.where] = first.mac;
  }
  return out;
}

/** Every address the nodes of a spec hold. */
export function storedMacs(nodes = []) {
  const all = new Set();
  for (const n of nodes) {
    if (n.model === PHONE && MAC.test(n.mac ?? "")) for (const mac of span(n.mac, 2)) all.add(mac);
    for (const [where, mac] of expandMacs(n.macs)) for (const each of span(mac, sizeOf(where))) all.add(each);
  }
  return all;
}

/** Every address a spec's new devices must stay clear of: those its nodes hold and those it remembers. */
export const reservedMacs = spec => new Set([...storedMacs(spec.nodes), ...(Array.isArray(spec.macsUsed) ? spec.macsUsed : [])]);

/** The `macsUsed` of `spec`, an edit of `previous`: undefined when every address this project has given out is still accounted for. */
export function usedMacs(previous, spec) {
  const all = new Set([...reservedMacs(previous), ...reservedMacs(spec)]), held = storedMacs(spec.nodes), out = [];
  const within = (set, base) => [...set].filter(mac => number(mac) >= base && number(mac) < base + PART).sort();
  for (const base of [NEW, RADIOS]) {   // fixed-width lower-case addresses sort in number order
    const top = within(all, base).at(-1);
    if (top && !(within(held, base).at(-1) >= top)) out.push(top);
  }
  out.push(...within(all, PHONES).filter(mac => number(mac) % 2 === 0 && !held.has(mac)));
  return out.length ? out : undefined;
}

const hash = s => {
  let h = 0x811c9dc5;
  for (const ch of s) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193) >>> 0;
  return h;
};
// Addresses given out after a project started keeping them: 02:50:... for phones, 02:60:... for ports, 02:61:... for radios.
const PHONES = 0x025000000000, NEW = 0x026000000000, RADIOS = 0x026100000000, PART = 2 ** 32, BLOCK = 256, RADIO_BLOCK = 32;

/** The first free address from `start` on, in steps of `step`, with `size` free addresses; they are marked taken. */
function claim(start, step, size, taken) {
  for (let n = start; ; n += step) {
    const block = span(text(n), size);
    if (block.some(mac => taken.has(mac))) continue;
    for (const mac of block) taken.add(mac);
    return block[0];
  }
}


/**
 * An address for a place that has none yet on a device whose addresses are stored (`own`: where -> address). Each new device gets a block
 * of consecutive addresses after all the blocks in use, so ports of a group follow each other and share one line in the file, and devices
 * are numbered in the order they were added. A device that already has a block takes the next free address from its start, past the end
 * of the block if need be; an address another device holds is never given out.
 */
export function newMac(own, where, taken) {
  const radio = sizeOf(where) > 1, base = radio ? RADIOS : NEW, block = radio ? RADIO_BLOCK : BLOCK, inPart = n => n >= base && n < base + PART;
  let start = Math.min(...Object.entries(own).filter(([w]) => (sizeOf(w) > 1) === radio).map(([, mac]) => number(mac)).filter(inPart));
  if (start === Infinity) {
    let last = base - 1;
    for (const mac of taken) { const n = number(mac); if (n > last && inPart(n)) last = n; }
    start = base + Math.ceil((last + 1 - base) / block) * block;
  }
  return claim(start, radio ? block : 1, sizeOf(where), taken);
}

/** An address for a phone being created: from its name, moved on until neither it nor the next one is taken or was ever used (`used`: macsUsed). */
export function newPhoneMac(name, nodes = [], used) {
  const h = hash(name);
  return claim(PHONES + h - h % 2, 2, 2, reservedMacs({nodes, macsUsed: used}));
}

/** Problems with the `mac` and `macs` keys of a spec's nodes, reported with err(path, message). */
export function checkMacs(nodes, err, used) {
  if (used !== undefined && !(Array.isArray(used) && used.every(mac => typeof mac === "string" && MAC.test(mac)))) err("$.macsUsed", "macsUsed lists MAC addresses the project has used before");
  const owner = new Map();
  nodes.forEach((n, i) => {
    const addressProblem = mac => typeof mac !== "string" || !MAC.test(mac) || /^(00:){5}00$/.test(mac) ? "is a MAC address written like 02:00:00:00:00:01"
      : parseInt(mac.slice(0, 2), 16) & 1 ? "is a group address: a device's own address has an even first byte" : null;
    const hold = (path, block, key) => {
      const used = block.map(mac => owner.get(mac)).find(x => x !== undefined);
      if (used !== undefined) return err(path, `node "${n.name}": its address is already ${used}'s. Delete the "${key}" line to give it a new one`);
      for (const mac of block) owner.set(mac, n.name);
    };
    if (n?.mac !== undefined) {
      const path = `$.nodes[${i}].mac`, problem = n.model !== PHONE ? "only an IP phone keeps a mac" : addressProblem(n.mac);
      if (problem) err(path, `node "${n.name}": ${n.model === PHONE ? "mac " : ""}${problem}`);
      else hold(path, span(n.mac.toLowerCase(), 2), "mac");   // a phone uses its mac and the next one, for the PC port
    }
    if (n?.macs === undefined) return;
    const path = `$.nodes[${i}].macs`, say = m => err(path, `node "${n.name}": ${m}`);
    if (n.model === PHONE) return say("an IP phone keeps one mac, not macs");
    if (n.kind === "hub") return say("a hub has no MAC addresses");
    if (n.macs === null || typeof n.macs !== "object" || Array.isArray(n.macs)) return say("macs lists port names and their MAC addresses");
    const seen = new Set();
    for (const [key, mac] of Object.entries(n.macs)) {
      const range = key.match(RANGE), problem = addressProblem(mac);
      if (problem) { say(`macs "${key}" ${problem}`); continue; }
      if (range && !(+range[3] > +range[2] && +range[3] - +range[2] < 1024) || !range && key.includes("..") || range && key.startsWith("radio:")) { say(`macs "${key}" is not a port or a range of ports like "p1..24"`); continue; }
      for (const [where, first] of expandMacs({[key]: mac})) {
        if (seen.has(where)) say(`macs lists ${where} twice`);
        else hold(path, span(first, sizeOf(where)), "macs");
        seen.add(where);
      }
    }
  });
}
