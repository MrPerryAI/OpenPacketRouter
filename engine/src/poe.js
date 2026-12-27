// Power over Ethernet, IEEE 802.3af and 802.3at (teaching model: follows the standards' classes and documented switch behaviour; Linux has no
// equivalent, so validate/ has nothing to compare it with).
//
// A switch model with `poe: {budget}` (models.js) powers devices on its access ports. A node's `poe` key holds the ports that are not at the
// default: {"FastEthernet0/1": {mode: "auto"|"static"|"never", max: milliwatts}}. auto (default) gives a port power when a device asks and the
// budget allows; static sets `max` aside for the port whether or not anything is plugged in, ahead of auto ports; never turns power off.
//
// Phones and access points need power. A node with `powerAdapter: false` has no supply of its own and runs only on power from its cable;
// without the key it has its own supply, so projects saved before this feature behave as they did. Without power the device is dead: every one
// of its cables is down (as if pulled), and it boots afresh when power returns.

import {MODELS, modelPorts} from "./models.js";
import {Network} from "./network.js";
import {swap} from "./live.js";

export const POE_DELAY = 3;                  // seconds from a port being able to power a device to power on it (detection and classification)
export const PORT_MAX = 30000, PORT_MIN = 4000;   // mW
export const CLASS_POWER = [15400, 4000, 7000, 15400, 30000];   // mW a switch sets aside for classes 0 to 4 (class 4 is 802.3at)
export const POWERED = {                     // models that need power, the port it arrives on and the class they ask for
  "IP-PHONE": {label: "IP phone", port: "FastEthernet0", class: 2},
  AP: {label: "Access point", port: "Ethernet0", class: 3},
  LAP: {label: "Lightweight AP", port: "Ethernet0", class: 4},
};
/** Switched off, or stopped in the boot monitor: either way the device passes nothing. */
export const switchedOff = node => !!(node?.powerOff || node?.bootMonitor);
/** Why a test cannot start at this device, or null when it is running. */
export function notRunning(net, name) {
  if (!net.nodes.get(name)?.unpowered) return null;
  const n = net.spec?.nodes.find(x => x.name === name);
  return `${name} ${n?.powerOff ? "is turned off" : n?.bootMonitor ? "is in the boot monitor" : "has no power"}`;
}
export const needsPower = node => !!POWERED[node?.model] && node.powerAdapter === false;
/** The names of the ports of a model that supply power. */
export const poePorts = model => MODELS[model]?.poe ? modelPorts(model).filter(p => p.role === "access" && p.media === "copper").map(p => p.name) : [];

const watts = mw => Math.round(mw / 100) / 10;
const text = mw => `${watts(mw).toFixed(1)} W`;

export class Power {
  constructor(net) {
    this.net = net;
    this.ports = new Map();   // "SW:port" -> {sw, port, mode, max, status: off|detecting|on|denied, hold: mW set aside, order, device, class, reason}
    this.order = 0;
    this.notes = [];          // messages not yet logged (the network has not started)
    this.active = false;      // does this network have a PoE switch or a device that needs power
  }

  /** Work out again who gets power, and mark every device that needs it and has none (`node.unpowered`). */
  update(cut) {
    const {net} = this, nodes = net.spec?.nodes;
    if (!nodes) return;
    const config = new Map(nodes.map(n => [n.name, n])), next = new Map();
    for (const n of nodes) if (!switchedOff(n) && n.kind === "switch" && MODELS[n.model]?.poe) this._allocate(n, config, cut, next);
    this.ports = next;
    let needs = false;
    for (const n of nodes) {
      const node = net.nodes.get(n.name); if (!node) continue;
      needs ||= switchedOff(n) || needsPower(n);
      node.unpowered = switchedOff(n) || needsPower(n) && ![...next.values()].some(p => p.device === n.name && p.status === "on");
    }
    this.active = needs || next.size > 0;
    if (net.started) this.flush();
  }

  _allocate(n, config, cut, next) {
    const sw = this.net.nodes.get(n.name); if (!sw) return;
    const ports = poePorts(n.model).map(name => {
      const set = n.poe?.[name], mode = set?.mode ?? "auto", max = set?.max ?? PORT_MAX, i = sw.ifaces[name], link = i?.link;
      let device = null, pd = null;
      if (link && mode !== "never" && !cut.has(link.id) && !link.pulled && !link.noPower && !i.adminDown && !sw.errdisabled.has(name)) {
        const far = config.get(i.peer.node.name);
        if (!switchedOff(far) && needsPower(far) && POWERED[far.model].port === i.peer.name) { device = far.name; pd = POWERED[far.model]; }
      }
      const was = this.ports.get(`${n.name}:${name}`);
      const order = device && was?.device === device ? was.order : device ? ++this.order : 0;
      return {was, row: {sw: n.name, port: name, mode, max, status: "off", hold: 0, order, device, class: pd?.class ?? null, reason: null}};
    });
    let left = MODELS[n.model].poe.budget * 1000;
    const wants = ({row}) => row.mode === "static" || !!row.device;
    const held = ({was, row}) => was?.hold > 0 && was.device === row.device && was.mode === row.mode;
    // Ports that already hold power keep it; then static ports, in port order; then the rest, in the order they asked.
    const first = ports.filter(p => wants(p) && held(p));
    const fresh = ports.filter(p => wants(p) && !held(p));
    const queue = [...first, ...fresh.filter(p => p.row.mode === "static"), ...fresh.filter(p => p.row.mode !== "static").sort((a, b) => a.row.order - b.row.order)];
    for (const {was, row} of queue) {
      const need = row.class === null ? 0 : CLASS_POWER[row.class], amount = row.mode === "static" ? row.max : need;
      if (need > row.max) { row.status = "denied"; row.reason = `the device needs ${text(need)}, more than the port's maximum of ${text(row.max)}`; continue; }
      if (amount > left) { row.status = "denied"; row.reason = `not enough left in the power budget (${text(amount)} needed, ${text(left)} left)`; continue; }
      left -= amount; row.hold = amount;
      if (!row.device) continue;
      if (was?.device === row.device && (was.status === "on" || was.status === "detecting")) { row.status = was.status; row.token = was.token; }
      else if (!this.net.started) row.status = "on";
      else this._detect(row);
    }
    for (const {was, row} of ports) {
      next.set(`${row.sw}:${row.port}`, row);
      if (row.status === "on" && was?.status !== "on") this._note(row, 5, "GRANTED", `Power on ${row.port}: ${text(CLASS_POWER[row.class])} to ${row.device} (class ${row.class})`);
      else if (row.status === "denied" && was?.status !== "denied") this._note(row, 4, "DENIED", `No power on ${row.port}: ${row.reason}`);
      else if (was?.status === "on" && row.status !== "on") this._note(row, 5, "REMOVED", `Power off on ${row.port}`);
    }
  }

  _detect(row) {
    const token = row.token = {}, key = `${row.sw}:${row.port}`;
    row.status = "detecting";
    this.net._forDevice(null, () => this.net._after(POE_DELAY, () => {
      const now = this.ports.get(key);
      if (now?.token !== token || now.status !== "detecting") return;
      now.status = "on";
      this._note(now, 5, "GRANTED", `Power on ${now.port}: ${text(CLASS_POWER[now.class])} to ${now.device} (class ${now.class})`);
      this.net.syncAdmin(this.net.cut, true);
    }, true));
  }

  _note(row, severity, mnemonic, message) { this.notes.push({device: row.sw, severity, mnemonic, message}); }
  flush() {
    for (const n of this.notes.splice(0)) {
      this.net.log(n.device, "poe", n.message);
      this.net.logbus?.emit(n.device, {facility: "POE", severity: n.severity, mnemonic: n.mnemonic, text: n.message});
    }
  }

  /** A switch restarts: it stops supplying power until it is back. */
  forget(sw) { for (const [key, row] of this.ports) if (row.sw === sw) this.ports.delete(key); }

  /** Start the devices that have just got power. */
  boot() {
    const {net} = this; if (!net.started) return false;
    let changed = false;
    for (const node of net.nodes.values()) if (node.off && !node.unpowered) {
      node.off = false; node.bootTime = net.time; changed = true;
      net._forDevice(node, () => node.start());
    }
    return changed;
  }
  /** Replace the devices that have just lost power with ones that have not started: their timers, leases and tables are gone. */
  kill() {
    const {net} = this; if (!net.started) return false;
    const dead = [...net.nodes.values()].filter(node => node.unpowered && !node.off);
    if (!dead.length) return false;
    const template = Network.fromSpec(net.spec, {autoDhcp: net.autoDhcp});
    for (const node of dead) swap(net, template, node.name, net.spec, {fresh: true});
    return true;
  }

  /** What a PoE switch supplies: {budget, used, remaining, ports: [...]} in watts, or null for a switch without PoE. */
  describe(sw) {
    const n = this.net.spec?.nodes.find(x => x.name === sw), poe = MODELS[n?.model]?.poe;
    if (!poe) return null;
    const rows = [...this.ports.values()].filter(r => r.sw === sw);
    const used = rows.reduce((sum, r) => sum + r.hold, 0);
    return {budget: poe.budget, used: watts(used), remaining: watts(poe.budget * 1000 - used), ports: rows.map(r => ({
      port: r.port, mode: r.mode, max: watts(r.max), status: r.status === "detecting" ? "off" : r.status, watts: watts(r.hold),
      class: r.class, neighbor: r.device, device: r.device ? POWERED[this.net.spec.nodes.find(x => x.name === r.device)?.model]?.label ?? null : null,
      ...(r.status === "detecting" ? {reason: "Power is reserved while the switch checks the device."} : r.reason ? {reason: r.reason} : {})}))};
  }
}

/** Validation of a node's `poe` and `powerAdapter` keys (spec.js). */
export function checkPower(n, path, err) {
  if (n.powerAdapter !== undefined) {
    if (typeof n.powerAdapter !== "boolean") err(`${path}.powerAdapter`, `node "${n.name}": powerAdapter is true or false`);
    else if (!POWERED[n.model]) err(`${path}.powerAdapter`, `node "${n.name}": powerAdapter is for phones and access points (the models ${Object.keys(POWERED).join(", ")})`);
  }
  if (n.poe === undefined) return;
  if (!MODELS[n.model]?.poe) return err(`${path}.poe`, `node "${n.name}": this switch has no PoE (the PoE models are ${Object.keys(MODELS).filter(m => MODELS[m].poe).join(", ")})`);
  if (!n.poe || typeof n.poe !== "object" || Array.isArray(n.poe)) return err(`${path}.poe`, `node "${n.name}": poe is a map of port -> {mode, max}`);
  const ports = poePorts(n.model);
  for (const [port, set] of Object.entries(n.poe)) {
    const at = `${path}.poe.${port}`;
    if (!ports.includes(port)) err(at, `node "${n.name}": ${port} does not supply power`);
    else if (!set || typeof set !== "object" || Object.keys(set).some(k => k !== "mode" && k !== "max")) err(at, `node "${n.name}": ${port}: use {mode, max}`);
    else if (!["auto", "static", "never"].includes(set.mode)) err(at, `node "${n.name}": ${port}: mode is auto, static or never`);
    else if (set.max !== undefined && (!Number.isInteger(set.max) || set.max < PORT_MIN || set.max > PORT_MAX)) err(at, `node "${n.name}": ${port}: max is ${PORT_MIN} to ${PORT_MAX} milliwatts`);
  }
}
