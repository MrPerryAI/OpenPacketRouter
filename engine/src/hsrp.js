// HSRP for IPv4 Ethernet: teaching model: follows the published standard / documented behaviour, not compared frame-for-frame with real equipment.
// RFC 2281 §5 and §6 describe the v1 state machine and gateway ownership. HSRPv2 uses the same roles with a TLV envelope.
import {inSubnet, ipToInt} from "./addr.js";

export const HSRP_PORT = 1985;
export const HSRP_MULTICAST = {
  1: {ip: "224.0.0.2", mac: "01:00:5e:00:00:02"},
  2: {ip: "224.0.0.102", mac: "01:00:5e:00:00:66"},
};
export const HSRP_DEFAULTS = {priority: 100, hello: 3000, hold: 10000, auth: "cisco"};
const states = ["Initial", "Learn", "Listen", "Speak", "Standby", "Active"];
const v1States = [0, 1, 2, 4, 8, 16];
const opcodes = ["hello", "coup", "resign"];
const speaking = state => states.indexOf(state) >= 3;
const bytesOfIp = ip => ip.split(".").map(Number);
const readIp = (bytes, at) => bytes.slice(at, at + 4).join(".");
const hsrpMac = (version, group) => {
  const h = group.toString(16);
  if (version === 1) return "00:00:0c:07:ac:" + h.padStart(2, "0");
  const suffix = "f" + h.padStart(3, "0");
  return "00:00:0c:9f:" + suffix.slice(0, 2) + ":" + suffix.slice(2);
};

function encode(g, opcode, bia) {
  const state = states.indexOf(g.state), op = opcodes.indexOf(opcode);
  const auth = [...g.auth.padEnd(8, "\0")].map(c => c.charCodeAt(0));
  const ip = bytesOfIp(g.address);
  if (g.version === 1) {
    // V1 has only whole-second timer fields. Peers configured with fractional timers use their local hold time.
    const wireTimes = [g.hello, g.hold].every(t => t % 1000 === 0) ? [g.hello / 1000, g.hold / 1000] : [3, 10];
    return [0, op, v1States[state], ...wireTimes, g.effectivePriority, g.group, 0, ...auth, ...ip];
  }
  const buffer = new Uint8Array(52), view = new DataView(buffer.buffer);
  buffer.set([1, 40, 2, op, state + 1, 4], 0);
  view.setUint16(6, g.group);
  buffer.set(bia.split(":").map(b => parseInt(b, 16)), 8);
  view.setUint32(14, g.effectivePriority);
  view.setUint32(18, g.hello);
  view.setUint32(22, g.hold);
  buffer.set(ip, 26); // IPv4 occupies the first four bytes of the fixed-width address field.
  buffer.set([3, 8, ...auth], 42);
  return Array.from(buffer);
}

function decode(version, bytes) {
  if (!Array.isArray(bytes) || !bytes.every(b => Number.isInteger(b) && b >= 0 && b <= 255)) return null;
  const text = data => String.fromCharCode(...data).replace(/\0+$/, "");
  if (version === 1) {
    if (bytes.length !== 20 || bytes[0] !== 0) return null;
    return {op: opcodes[bytes[1]], state: states[v1States.indexOf(bytes[2])], hello: bytes[3] * 1000,
      hold: bytes[4] * 1000, priority: bytes[5], group: bytes[6], auth: text(bytes.slice(8, 16)), ip: readIp(bytes, 16)};
  }
  let group, auth;
  const view = new DataView(Uint8Array.from(bytes).buffer);
  for (let at = 0; at + 2 <= bytes.length;) {
    const type = bytes[at], length = bytes[at + 1], data = at + 2;
    at = data + length;
    if (at > bytes.length) return null;
    if (type === 1) {
      if (length !== 40 || bytes[data] !== 2 || bytes[data + 3] !== 4 || group) return null;
      group = {op: opcodes[bytes[data + 1]], state: states[bytes[data + 2] - 1], group: view.getUint16(data + 4),
        priority: view.getUint32(data + 12), hello: view.getUint32(data + 16), hold: view.getUint32(data + 20), ip: readIp(bytes, data + 24)};
    } else if (type === 3) {
      if (length !== 8 || auth !== undefined) return null;
      auth = text(bytes.slice(data, at));
    } else if (type === 4) return null; // MD5 requires a different authentication mode.
    if (at === bytes.length - 1) return null;
  }
  return group && {...group, auth};
}

export class Hsrp {
  constructor(node, cfg) {
    this.node = node;
    this.groups = Object.entries(cfg).flatMap(([iface, options]) => (options.groups || []).map(g => ({
      ...HSRP_DEFAULTS, ...g, ...g.timers, iface, version: options.version ?? 1, useBia: !!options.useBia,
      state: "Initial", address: g.ip ?? null, timersDue: {}, helloCount: 0,
    })));
    this.started = false;
  }
  get net() { return this.node.net; }
  _iface(g) { return this.node.ifaces[g.iface]; }
  _tag(g) { return `${g.iface} group ${g.group}`; }
  _mac(g) { return g.useBia ? this._iface(g).mac : hsrpMac(g.version, g.group); }
  _up(g) { return !!this._iface(g)?.ip && this.node.fhrpLinkUp(g.iface); }
  _higher(g, priority, ip) {
    return priority > g.effectivePriority || (priority === g.effectivePriority && ipToInt(ip) > ipToInt(this._iface(g).ip));
  }

  virtualMac(iface, ip) {
    const g = this.groups.find(g => g.iface === iface && g.address === ip && g.state === "Active" && this._up(g));
    return g ? this._mac(g) : null;
  }
  owns(ip) { return this.groups.some(g => this.virtualMac(g.iface, ip)); }
  accepts(iface, mac, multicast = true) {
    return this.groups.some(g => g.iface === iface && g.state !== "Initial" && this._up(g) &&
      (multicast ? mac === HSRP_MULTICAST[g.version].mac : g.state === "Active" && mac === this._mac(g)));
  }
  start() { this.started = true; this.linkChange(); }
  linkChange() {
    if (!this.started) return;
    for (const g of this.groups) {
      const old = g.effectivePriority;
      g.effectivePriority = Math.max(0, g.priority - this.node.trackPenalty(g.track));
      if (g.state === "Initial" && this._up(g)) this._begin(g);
      else if (g.state !== "Initial" && !this._up(g)) this._stop(g);
      else if (old !== g.effectivePriority && speaking(g.state)) this._send(g, "hello");
    }
  }
  // Configuration removal can send a Resign before teardown. A cable cut cannot carry it.
  stop() {
    for (const g of this.groups) {
      if (g.state === "Active" && this._up(g)) this._send(g, "resign");
      this._stop(g);
    }
  }
  _begin(g) {
    g.enabledAt = this.net.time;
    g.address = g.ip ?? null;
    g.hello = g.timers?.hello ?? HSRP_DEFAULTS.hello;
    g.hold = g.timers?.hold ?? HSRP_DEFAULTS.hold;
    this._state(g, g.address ? "Listen" : "Learn");
    if (g.address) this._waitForPeers(g);
  }
  _stop(g) {
    this._state(g, "Initial");
    g.timersDue = {};
    g.activeIp = g.standbyIp = null;
  }
  _timer(g, key, ms, fn) {
    const timer = {due: this.net.time + ms / 1000};
    g.timersDue[key] = timer;
    this.net._forDevice(this.node, () => this.net._after(ms / 1000, () => {
      if (g.timersDue[key] !== timer) return;
      delete g.timersDue[key];
      if (this._up(g)) fn();
      else this._stop(g);
    }, true));
  }
  _state(g, state) {
    if (g.state === state) return;
    this.node.log("hsrp", `${this._tag(g)}: ${g.state} → ${state}`);
    g.state = state;
    if (!speaking(state)) delete g.timersDue.hello;
    else if (!g.timersDue.hello) this._helloTimer(g);
  }
  _helloTimer(g) {
    // A small reproducible variation keeps periodic peers from staying in lockstep.
    const seed = (ipToInt(this._iface(g).ip) + g.group + ++g.helloCount * 37) % 101;
    this._timer(g, "hello", g.hello * (0.95 + seed / 1000), () => {
      this._send(g, "hello");
      this._helloTimer(g);
    });
  }
  _send(g, opcode) {
    const i = this._iface(g), dest = HSRP_MULTICAST[g.version];
    const payload = encode(g, opcode, i.mac);
    this.node.log("hsrp-send", `${this._tag(g)}: ${opcode} (${g.state}, priority ${g.effectivePriority})`);
    this.node.send(g.iface, {src: g.state === "Active" ? this._mac(g) : i.mac, dst: dest.mac, type: "ipv4",
      ip: {src: i.ip, dst: dest.ip, ttl: 1, proto: "udp", udp: {sport: HSRP_PORT, dport: HSRP_PORT, payload, size: payload.length}}});
  }
  _waitForPeers(g) {
    this._watchActive(g);
    this._watchStandby(g);
  }
  _watchActive(g, peer = null, hold = g.hold) {
    g.activeIp = peer;
    this._timer(g, "active", hold, () => {
      g.activeIp = null;
      delete g.timersDue.preempt;
      if (g.state === "Standby") this._active(g);
      else if (g.state === "Listen") this._speak(g);
    });
  }
  _watchStandby(g, peer = null, hold = g.hold) {
    g.standbyIp = peer;
    this._timer(g, "standby", hold, () => {
      g.standbyIp = null;
      if (g.state === "Listen") this._speak(g);
      else if (g.state === "Speak") this._standby(g);
    });
  }
  _speak(g) {
    this._state(g, "Speak");
    this._watchStandby(g);
    this._send(g, "hello");
  }
  _standby(g) {
    this._state(g, "Standby");
    delete g.timersDue.standby;
    g.standbyIp = this._iface(g).ip;
    if (!g.timersDue.active) this._active(g);
    else this._send(g, "hello");
  }
  _active(g, coup = false) {
    if (coup) this._send(g, "coup");
    this._state(g, "Active");
    delete g.timersDue.active;
    delete g.timersDue.preempt;
    g.activeIp = this._iface(g).ip;
    if (g.standbyIp === g.activeIp) g.standbyIp = null;
    this._send(g, "hello");
    const mac = this._mac(g);
    this.node.send(g.iface, {src: mac, dst: "ff:ff:ff:ff:ff:ff", type: "arp",
      arp: {op: "reply", sha: mac, spa: g.address, tha: "ff:ff:ff:ff:ff:ff", tpa: g.address}});
  }
  _preempt(g, priority) {
    g.activePriority = priority;
    if (!g.preempt || priority >= g.effectivePriority) {
      delete g.timersDue.preempt;
      return;
    }
    if (g.timersDue.preempt) return;
    const wait = g.enabledAt * 1000 + (g.preemptDelay ?? 0) * 1000 - this.net.time * 1000;
    if (wait <= 0) this._active(g, true);
    else this._timer(g, "preempt", wait, () => {
      if (g.activeIp && g.effectivePriority > g.activePriority) this._active(g, true);
    });
  }

  receive(iface, p) {
    if (p.ttl !== 1 || p.proto !== "udp" || p.udp?.sport !== HSRP_PORT || p.udp.dport !== HSRP_PORT) return;
    const version = p.dst === HSRP_MULTICAST[1].ip ? 1 : 2;
    const m = decode(version, p.udp.payload), i = this.node.ifaces[iface];
    if (!m?.op || !m.state || !inSubnet(p.src, i.net, i.mask) || p.src === i.ip || m.priority > 255) return;
    const g = this.groups.find(g => g.iface === iface && g.version === version && g.group === m.group);
    if (!g || g.state === "Initial" || !this._up(g) || !inSubnet(m.ip, i.net, i.mask) || m.ip === i.ip) return;
    if (g.auth !== m.auth) { this.node.log("hsrp-drop", `${this._tag(g)}: authentication mismatch from ${p.src}`); return; }
    if (g.address && g.address !== m.ip) return;
    const higher = this._higher(g, m.priority, p.src);
    if (m.op === "resign") {
      if (g.activeIp !== p.src) return;
      if (g.state === "Standby") this._active(g);
      else {
        if (g.state === "Listen") this._speak(g);
        this._watchActive(g);
        delete g.timersDue.preempt;
      }
      return;
    }
    if (m.op === "coup") {
      if (g.state === "Active" && higher) {
        this._send(g, "resign");
        this._speak(g);
        this._watchActive(g, p.src);
      }
      return;
    }
    if (!speaking(m.state) || !m.hello || m.hold <= m.hello) return;
    const hold = version === 1 && g.timers && (g.hello % 1000 || g.hold % 1000) ? g.hold : m.hold;
    if (m.state === "Active") {
      if (g.state === "Active") {
        if (higher) this._speak(g);
        else { this._send(g, "coup"); return; }
      }
      const learning = g.state === "Learn";
      if (!g.timers) { g.hello = m.hello; g.hold = m.hold; }
      if (learning) {
        g.address = m.ip;
        this._state(g, "Listen");
        this._watchStandby(g);
      }
      this._watchActive(g, p.src, hold);
      if (!learning) this._preempt(g, m.priority);
      return;
    }
    if (g.state === "Learn") return;
    if (g.state === "Active") {
      if (m.state === "Standby") this._watchStandby(g, p.src, hold);
    } else if (higher && (g.state === "Speak" || g.state === "Standby" || m.state === "Standby")) {
      this._state(g, "Listen");
      this._watchStandby(g, m.state === "Standby" ? p.src : null, hold);
    } else if (m.state === "Standby" && !higher) {
      if (g.state === "Listen") this._speak(g);
      else if (g.state === "Speak") this._standby(g);
    }
  }

  describe() {
    return this.groups.map(g => ({iface: g.iface, group: g.group, version: g.version, name: g.name ?? null, state: g.state,
      ip: g.address, learned: !!g.address && !g.ip, mac: this._mac(g), useBia: g.useBia, priority: g.priority, effectivePriority: g.effectivePriority,
      preempt: !!g.preempt, preemptDelay: g.preemptDelay ?? 0, hello: g.hello, hold: g.hold, authConfigured: g.auth !== HSRP_DEFAULTS.auth,
      active: g.activeIp ?? null, standby: g.standbyIp ?? null,
      activeExpires: g.activeIp && g.timersDue.active ? Math.max(0, g.timersDue.active.due - this.net.time) : null,
      standbyExpires: g.standbyIp && g.timersDue.standby ? Math.max(0, g.timersDue.standby.due - this.net.time) : null,
      tracking: this.node.trackState(g.track)}));
  }
}
