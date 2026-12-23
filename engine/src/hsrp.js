// HSRP (Hot Standby Router Protocol, versions 1 and 2) on a router: a teaching model of the Cisco first-hop redundancy protocol.
// Linux has no HSRP, so there is no validator against a real daemon; engine/test/hsrp.test.js and the hsrp-gateway lab cover it.
//
//   - A router joins a group per interface: `group` number, the shared virtual address `ip`, `priority` (default 100, 0-255),
//     `preempt` (default false) with an optional `preemptDelay`, `hello`/`hold` seconds (default 3 and 10) and `track`: a list of
//     {iface, decrement} whose carrier loss lowers the priority (decrement default 10).
//   - States: init, listen, speak, standby, active. A new router listens for the hold time. If it has heard no active router (or no
//     standby router) it moves to speak and announces itself. A speaker that outranks every speaker it hears (priority, then the
//     higher interface address) and hears no standby router becomes standby, and a standby router that stops hearing the active one
//     for the hold time becomes active. Each step waits one hello interval. The active router answers ARP for the virtual address
//     with the virtual MAC, accepts frames sent to it, and sends hellos. On becoming active it sends a gratuitous ARP.
//   - Preempt: a standby (or speaking) router with preempt on that hears an active router of lower priority sends a coup after the
//     preempt delay and becomes active; the old active router hears the coup and resigns to speak. Without preempt the lower
//     priority active router keeps the role until it fails.
//   - Version 1: hellos to 224.0.0.2, virtual MAC 00:00:0c:07:ac:GG (GG is the group in hex, groups 0-255).
//     Version 2: hellos to 224.0.0.102, virtual MAC 00:00:0c:9f:fG:GG (groups 0-4095).
//     Hellos are UDP port 1985 with TTL 1; here they are carried as `hsrp` payloads on IP.
//   - Carrier loss on the interface: the group goes to init; when carrier returns it listens again.
//
// Not modeled: authentication, IPv6 (HSRP for IPv6), several virtual addresses per group, MAC refresh, BFD, interface-specific
// timer learning from the active router (`standby timers ... msec`), and the exact Cisco start-up timing.

export const HSRP_PORT = 1985, HSRP_GROUP_V1 = "224.0.0.2", HSRP_GROUP_V2 = "224.0.0.102";
export const HSRP_MAC_V1 = "01:00:5e:00:00:02", HSRP_MAC_V2 = "01:00:5e:00:00:66";
export const HSRP_DEFAULTS = {version: 1, priority: 100, preempt: false, preemptDelay: 0, hello: 3, hold: 10};
const ipNum = ip => ip.split(".").reduce((a, b) => a * 256 + +b, 0);
const hex2 = n => n.toString(16).padStart(2, "0");
export const hsrpVirtualMac = (version, group) => version === 2 ? `00:00:0c:9f:f${((group >> 8) & 15).toString(16)}:${hex2(group & 255)}` : `00:00:0c:07:ac:${hex2(group & 255)}`;

export class Hsrp {
  /** cfg: [{iface, group, ip, version?, priority?, preempt?, preemptDelay?, hello?, hold?, track?: [{iface, decrement?}], name?}] */
  constructor(node, cfg = []) {
    this.node = node; this.net = node.net;
    this.groups = cfg.map(g => ({...HSRP_DEFAULTS, ...g, track: (g.track || []).map(t => ({decrement: 10, ...t})), state: "init", timer: null, activeTimer: null, preemptTimer: null, peers: new Map(), since: 0, lastPrio: null}));
    this.started = false;
  }
  log(ev, d) { this.node.log(ev, d); }
  _after(dt, fn) { const tok = {}; this.net._after(dt, () => { if (!this.retired && !tok.off) fn(); }, true); return tok; }
  _off(tok) { if (tok) tok.off = true; return null; }
  _iface(g) { return this.node.ifaces[g.iface]; }
  _hasCarrier(name) {
    if (this.node.bridge && !this.node.ifaces[name]?.parent) return this.node.carrier(name);   // a switch: a VLAN interface, a routed port or a switch port
    const i = this.node.ifaces[name], port = i?.parent ? this.node.ifaces[i.parent] : i;
    return !!(port?.link?.up && this.node.linkUp(i));
  }
  _up(g) { return !!this._iface(g)?.ip && this._hasCarrier(g.iface); }
  _tag(g) { return `${g.iface} group ${g.group}`; }
  _addr(g) { return g.version === 2 ? HSRP_GROUP_V2 : HSRP_GROUP_V1; }
  _mcmac(g) { return g.version === 2 ? HSRP_MAC_V2 : HSRP_MAC_V1; }
  vmac(g) { return hsrpVirtualMac(g.version, g.group); }
  /** The priority in use: the configured one minus the decrement of every tracked interface that has no carrier. */
  priorityOf(g) {
    let p = g.priority;
    for (const t of g.track) if (!this._hasCarrier(t.iface)) p -= t.decrement;
    return Math.max(0, p);
  }
  _rank(prio, ip) { return prio * 2 ** 32 + ipNum(ip); }
  _mine(g) { return this._rank(this.priorityOf(g), this._iface(g).ip); }
  _fresh(g) {   // peers heard within their hold time
    const now = this.net.time;
    for (const [ip, p] of g.peers) if (now - p.t > p.hold) g.peers.delete(ip);
    return [...g.peers].map(([ip, p]) => ({ip, ...p}));
  }
  _peer(g, state) { return this._fresh(g).filter(p => p.state === state).sort((a, b) => this._rank(b.priority, b.ip) - this._rank(a.priority, a.ip))[0] || null; }

  masterOf(ifname, ip) { return this.groups.find(g => g.state === "active" && g.iface === ifname && g.ip === ip) || null; }
  macOf(g) { return this.vmac(g); }
  owns(ip) { return this.groups.some(g => g.state === "active" && g.ip === ip); }
  joined(ifname, dst) { return this.groups.some(g => g.iface === ifname && g.state !== "init" && (dst === undefined || dst === this._addr(g))); }
  accepts(ifname, mac) {
    return this.groups.some(g => g.iface === ifname && g.state !== "init" && (mac === this._mcmac(g) || (g.state === "active" && mac === this.vmac(g))));
  }

  start() { this.started = true; for (const g of this.groups) this._begin(g); }
  /** Take changed groups without restarting: a group keeps its state, as on a real router. A new virtual address starts the group over. */
  reconfigure(next) {
    const id = g => `${g.iface}|${g.group}|${g.version}|${g.ip}`, old = new Map(this.groups.map(g => [id(g), g])), fresh = [], kept = [];
    this.groups = next.groups.map(n => {
      const g = old.get(id(n));
      if (!g) { fresh.push(n); return n; }
      old.delete(id(n));
      const {state, timer, activeTimer, preemptTimer, peers, since, lastPrio, ...cfg} = n;
      kept.push({g, hello: g.hello, hold: g.hold});
      delete g.name; delete g.preemptDelay;
      return Object.assign(g, {preemptDelay: 0}, cfg);
    });
    for (const g of old.values()) this._leave(g);
    if (!this.started) return true;
    for (const g of fresh) this._begin(g);
    for (const {g, hello, hold} of kept) {
      if (g.state === "init") continue;
      if (g.hello !== hello) { this._off(g.timer); this._tick(g); }
      if (g.hello !== hello || g.hold !== hold) this._hello(g);
      this._priorityChanged(g);
    }
    return true;
  }
  shutdown() { for (const g of this.groups) this._leave(g); }
  /** The group is being removed: an active router resigns so the standby takes over at once. */
  _leave(g) {
    if (g.state === "active") this._send(g, "resign");
    if (g.state !== "init") this._reset(g, "removed");
  }
  linkChange(ifname, up) {
    if (!this.started) return;
    const affected = name => name === ifname || this.node.ifaces[name]?.parent === ifname;
    for (const g of this.groups) {
      if (g.iface === ifname) {   // (a subinterface is told by itself)
        if (up) this._begin(g);
        else if (g.state !== "init") this._reset(g, "carrier lost");
      } else if (g.track.some(t => affected(t.iface)) && g.state !== "init") this._priorityChanged(g);
    }
  }
  /** A tracked interface changed (or `shutdown` was applied): tell the group about its new priority. */
  _priorityChanged(g) {
    const p = this.priorityOf(g);
    if (p === g.lastPrio) return;
    this.log("hsrp", `${this._tag(g)}: priority is now ${p}`);
    g.lastPrio = p;
    if (g.state === "speak" || g.state === "standby" || g.state === "active") this._hello(g);
  }
  _reset(g, why) {
    for (const k of ["timer", "activeTimer", "preemptTimer"]) g[k] = this._off(g[k]);
    this.log("hsrp", `${this._tag(g)}: init (${why})`);
    g.state = "init"; g.peers.clear();
  }
  _set(g, state, why) {
    if (g.state === state) return;
    this.log("hsrp", `${this._tag(g)}: ${g.state} -> ${state} (${why})`);
    g.state = state; g.since = this.net.time;
    if (state !== "standby") g.activeTimer = this._off(g.activeTimer);
    if (state !== "speak" && state !== "standby") g.preemptTimer = this._off(g.preemptTimer);
  }
  _begin(g) {
    if (!this._up(g)) { g.state = "init"; return; }
    for (const k of ["timer", "activeTimer", "preemptTimer"]) g[k] = this._off(g[k]);
    g.peers.clear(); g.lastPrio = this.priorityOf(g);
    this._set(g, "listen", "starting");
    g.since = this.net.time;
    this._tick(g);
  }
  _tick(g) {
    g.timer = this._after(g.hello, () => { if (g.state === "init") return; this._step(g); this._tick(g); });
  }
  /** Once per hello interval: send a hello and take the next state step. */
  _step(g) {
    if (!this._up(g)) return;
    this._priorityChanged(g);
    const now = this.net.time, act = this._peer(g, "active"), stb = this._peer(g, "standby");
    if (g.state === "listen") {
      if (now - g.since >= g.hold - 1e-9 && (!act || !stb)) { this._set(g, "speak", act ? "no standby router heard" : "no active router heard"); this._hello(g); }
      return;
    }
    this._hello(g);
    if (g.state === "speak") {
      const better = this._fresh(g).some(p => p.state === "speak" && this._rank(p.priority, p.ip) > this._mine(g));
      if (!stb && !better && now - g.since >= g.hello - 1e-9) {
        this._set(g, "standby", "no standby router heard");
        if (act) this._armActive(g, act);
        else { g.activeTimer = this._after(g.hello, () => { if (g.state === "standby" && !this._peer(g, "active")) this._toActive(g, "no active router heard"); }); }
      }
    }
  }
  _armActive(g, active = this._peer(g, "active")) {
    g.activeTimer = this._off(g.activeTimer);
    const remaining = active ? Math.max(0, active.t + active.hold - this.net.time) : g.hold;
    g.activeTimer = this._after(remaining, () => { if (g.state === "standby") this._toActive(g, "active router timed out"); });
  }
  _toActive(g, why, coup = false) {
    g.preemptTimer = this._off(g.preemptTimer);
    if (coup) this._send(g, "coup");
    this._set(g, "active", why);
    g.peers.delete([...g.peers].find(([, p]) => p.state === "active")?.[0]);
    this._hello(g);
    const mac = this.vmac(g);
    this.node.send(g.iface, {src: mac, dst: "ff:ff:ff:ff:ff:ff", type: "arp", arp: {op: "request", sha: mac, spa: g.ip, tha: "ff:ff:ff:ff:ff:ff", tpa: g.ip}});
  }
  _hello(g) { if (g.state === "speak" || g.state === "standby" || g.state === "active") this._send(g, "hello"); }
  _send(g, op) {
    const i = this._iface(g); if (!this._up(g)) return;
    this.node.send(g.iface, {src: g.state === "active" ? this.vmac(g) : i.mac, dst: this._mcmac(g), type: "ipv4", ip: {src: i.ip, dst: this._addr(g), ttl: 1, proto: "hsrp", sport: HSRP_PORT, dport: HSRP_PORT,
      hsrp: {version: g.version, op, state: g.state, hello: g.hello, hold: g.hold, priority: this.priorityOf(g), group: g.group, ip: g.ip}}});
  }

  receive(ifname, p) {
    const h = p.hsrp; if (!h) return;
    if (p.ttl !== 1) { this.log("hsrp-drop", `hello from ${p.src}: TTL ${p.ttl}, must be 1`); return; }
    const g = this.groups.find(x => x.iface === ifname && x.group === h.group && x.version === h.version);
    if (!g || g.state === "init") return;
    if (h.ip !== g.ip) { this.log("hsrp-drop", `${this._tag(g)}: hello from ${p.src} names virtual address ${h.ip}, ours is ${g.ip}`); return; }
    const mine = this._iface(g).ip; if (p.src === mine) return;
    const myPrio = this.priorityOf(g), theirs = this._rank(h.priority, p.src), mineRank = this._rank(myPrio, mine);
    if (h.op === "resign") { g.peers.delete(p.src); if (g.state === "standby" && h.state === "active") this._toActive(g, `${p.src} resigned`); return; }
    if (h.op === "coup") {
      if (g.state === "active" && theirs > mineRank) { this._set(g, "speak", `${p.src} sent a coup with priority ${h.priority}`); this._send(g, "resign"); g.peers.set(p.src, {state: "active", priority: h.priority, hold: h.hold, t: this.net.time}); }
      return;
    }
    g.peers.set(p.src, {state: h.state, priority: h.priority, hold: h.hold, t: this.net.time});
    if (h.state === "active") {
      if (g.state === "active") { if (theirs > mineRank) { this._set(g, "speak", `${p.src} is active with a higher rank`); g.peers.set(p.src, {state: "active", priority: h.priority, hold: h.hold, t: this.net.time}); } else this._hello(g); return; }
      if (g.state === "standby") this._armActive(g);
      if ((g.state === "standby" || g.state === "speak") && g.preempt && myPrio > h.priority) this._preempt(g);
    } else if (h.state === "standby") {
      if (g.state === "standby" && theirs > mineRank) this._set(g, "speak", `${p.src} is standby with a higher rank`);
      else if (g.state === "speak" && mineRank > theirs) { this._set(g, "standby", `outranks standby ${p.src}`); this._armActive(g); }
    }
  }
  _preempt(g) {
    if (g.preemptTimer) return;
    const go = () => {
      g.preemptTimer = null;
      const act = this._peer(g, "active");
      if ((g.state !== "standby" && g.state !== "speak") || !g.preempt || !act || this.priorityOf(g) <= act.priority) return;
      this._toActive(g, `preempting ${act.ip} (priority ${act.priority} < ${this.priorityOf(g)})`, true);
    };
    if (g.preemptDelay > 0) g.preemptTimer = this._after(g.preemptDelay, go); else go();
  }

  describe() {
    return this.groups.map(g => {
      const act = g.state === "active" ? this._iface(g).ip : this._peer(g, "active")?.ip ?? null;
      const stb = g.state === "standby" ? this._iface(g).ip : this._peer(g, "standby")?.ip ?? null;
      return {iface: g.iface, group: g.group, ip: g.ip, version: g.version, priority: g.priority, effectivePriority: this.priorityOf(g), preempt: g.preempt, preemptDelay: g.preemptDelay,
        hello: g.hello, hold: g.hold, name: g.name ?? null, virtualMac: this.vmac(g), state: g.state, activeIp: act, standbyIp: stb,
        track: g.track.map(t => ({iface: t.iface, decrement: t.decrement, up: this._hasCarrier(t.iface)}))};
    });
  }
}
