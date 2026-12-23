// The provider's access network and the modems that connect a home or a branch to it. A TEACHING MODEL (no Linux equivalent): frames are
// Ethernet frames end to end, and a modem's speed and delay are applied by the same token bucket as any shaped link (link.js).
import {shape} from "./link.js";
import {modemRates, MODEM_TYPES} from "./wan-line.js";
import {BROADCAST_MAC} from "./addr.js";

/** Queue in front of a modem's slow side, and a bucket small enough that the rate shows on a short transfer yet passes a full frame. */
const QUEUE = 256000, MIN_BURST = 3200;
const bucket = rate => ({rate, burst: MIN_BURST, limit: QUEUE});

/**
 * Put the modem's speeds and delay on its two ports: download leaves the Ethernet port, upload leaves the Line port, and the line's cable
 * carries the delay. Call after the cables exist. `spec` supplies each line cable's options.
 */
export function applyModems(net, spec) {
  for (const node of spec.nodes) {
    if (node.kind !== "modem") continue;
    const entry = spec.links.find(l => l[0] === `${node.name}:Line0` || l[1] === `${node.name}:Line0`);
    const device = net.node(node.name), rates = modemRates(node, entry?.[3] || {});
    device.rates = rates;
    const line = device.ifaces.Line0.link, ethernet = device.ifaces.Ethernet0;
    if (!line) continue;
    line.delay = ((entry[2] ?? 1) + rates.delay) / 1000;
    shape(net, `${node.name}:Line0`, bucket(rates.up));
    if (ethernet.link) shape(net, `${node.name}:Ethernet0`, bucket(rates.down));
  }
}

/** What the lights on a modem show. line: "on" (in step with the provider), "blinking" (a cable, but no service) or "off". */
export function modemStatus(net, name) {
  const device = net.node(name);
  if (device.kind !== "modem") return null;
  const line = device.ifaces.Line0.link, lan = device.ifaces.Ethernet0.link, powered = !device.unpowered;
  const provider = line?.up && (device.ifaces.Line0.peer?.node.kind === "cloud" || device.ifaces.Line0.peer?.node.kind === "modem");
  return {power: powered ? "on" : "off", line: !powered || !line ? "off" : provider ? "on" : "blinking", ethernet: powered && lan?.up ? "on" : "off",
    type: MODEM_TYPES[device.model]?.name ?? "modem", reason: line?.reason ?? null, ...device.rates};
}

/** A modem: two ports and nothing to configure from a console. */
export function makeBoxes(Device) {
  class Modem extends Device {
    constructor(net, name, {ports = [], model} = {}) { super(net, name, "modem"); this.model = model; for (const p of ports) this.addIface(p.name, {fixed: true, media: p.media}); }
    receive(ifname, f) {
      const other = ifname === "Line0" ? "Ethernet0" : "Line0";
      if (this.ifaces[other]?.link) this.send(other, f);
    }
  }
  /** The provider's access network: customers reach the Uplink, never each other. */
  class Cloud extends Device {
    constructor(net, name, {ports = []} = {}) { super(net, name, "cloud"); this.heard = new Map(); for (const p of ports) this.addIface(p.name, {fixed: true, media: p.media}); }
    flush() { this.heard.clear(); }
    receive(ifname, f) {
      if (ifname !== "Uplink1") { this.heard.set(f.src, ifname); this.send("Uplink1", f); return; }
      const known = f.dst !== BROADCAST_MAC && this.heard.get(f.dst);
      for (const port of known ? [known] : Object.keys(this.ifaces).filter(p => p !== "Uplink1")) this.send(port, f);
    }
  }
  return {Modem, Cloud};
}
