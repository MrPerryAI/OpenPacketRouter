// An IP phone's MAC address belongs to the phone and is kept in the project (`mac` on its node): the call manager, port security and MAC
// sign-in name phones by it, so adding, renaming or removing devices must not change it. The PC port's address is the one after it.
// A node without `mac` (a project from before it was stored, or written by hand) gets the next address in the order of the devices.

const MAC = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i;
const PHONE = "IP-PHONE";
const text = n => n.toString(16).padStart(12, "0").match(/../g).join(":");
export const nextMac = mac => text((parseInt(mac.replace(/:/g, ""), 16) + 1) % 2 ** 48);

/** Every address the stored phones of these nodes hold: both ports of each. */
export function storedPhoneMacs(nodes = []) {
  const all = new Set();
  for (const n of nodes) if (n.model === PHONE && MAC.test(n.mac ?? "")) { const mac = n.mac.toLowerCase(); all.add(mac); all.add(nextMac(mac)); }
  return all;
}

/** An address for a phone being created: from its name, moved on until no stored phone holds it. */
export function newPhoneMac(name, nodes = []) {
  let h = 0x811c9dc5;
  for (const ch of name) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193) >>> 0;
  const taken = storedPhoneMacs(nodes);
  for (let n = 0x025000000000 + h - h % 2; ; n += 2) if (!taken.has(text(n)) && !taken.has(text(n + 1))) return text(n);
}

/** Problems with the `mac` keys of a spec's nodes, reported with err(path, message). */
export function checkPhoneMacs(nodes, err) {
  const owner = new Map();
  nodes.forEach((n, i) => {
    if (n?.mac === undefined) return;
    const say = m => err(`$.nodes[${i}].mac`, `node "${n.name}": ${m}`);
    if (n.model !== PHONE) return say("only an IP phone keeps a mac");
    if (typeof n.mac !== "string" || !MAC.test(n.mac) || /^(00:){5}00$/.test(n.mac)) return say("mac is a MAC address written like 02:00:00:00:00:01");
    const mac = n.mac.toLowerCase();
    if (parseInt(mac.slice(0, 2), 16) & 1) return say("mac is a group address: a device's own address has an even first byte");
    const used = owner.get(mac) ?? owner.get(nextMac(mac));
    if (used !== undefined) return say(`its address is already ${used}'s (a phone uses its mac and the next one, for the PC port). Delete the "mac" line to give it a new one`);
    owner.set(mac, n.name); owner.set(nextMac(mac), n.name);
  });
}
