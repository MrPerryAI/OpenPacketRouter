// VTP, the VLAN Trunking Protocol (teaching model: follows documented behaviour, not compared frame-for-frame with real equipment;
// Linux has no VTP, so validate/ has nothing to check it against, and a switch with no `vtp` key never sends or reads a message (with any VLAN setting it drops them; a plain one forwards them like any frame)).
//
// Spec: switch key `vtp` {mode, domain, password, version, revision, updater}. The VLANs themselves are in `vlanDb` (vlandb.js). What a switch
// learns (domain, version, revision, VLANs) is written back into the running spec, as real switches keep it in vlan.dat; a host copies it into
// its project with takeLearned().
//
// From the public descriptions of the protocol:
//   - modes server, client, transparent and off; a management domain; an optional password; versions 1 and 2 (3 is not here);
//   - messages go on trunks only, in VLAN 1 (untagged when the native VLAN is 1), to 01:00:0c:cc:cc:cc: a summary (domain, revision, who
//     changed it, digest), a subset with the VLANs, and a request for both;
//   - a summary every 300 s and at once after a change, with a subset after it;
//   - a server or client takes over a database of its own domain with a higher revision and a matching digest, whoever sent it, and passes
//     it on. So a switch brought in from elsewhere with a higher revision can wipe the VLANs of a whole domain;
//   - a switch without a domain takes the first one it hears;
//   - take-over replaces VLANs 2 to 1001; extended VLANs exist only in transparent and off;
//   - a transparent switch passes messages on (version 1: only of its own domain, or when it has none; version 2: all) and stays at revision 0;
//     an off switch passes on nothing;
//   - a new domain, or a turn through transparent, puts the revision back to 0.
//
// Choices made here without a source:
//   - messages cross a port whatever spanning tree does with it (a switch passes a given one on only once, so a loop cannot repeat it);
//   - one subset frame holds every VLAN; the digest is MD5 over password, domain, version, revision and the VLAN list, not Cisco's;
//   - a trunk that comes up gets a summary after 1 s (a client also asks); a lower revision is answered with the higher one;
//   - a client that has no domain yet asks too, with an empty domain name, and any server or client that has one answers (without this
//     a client set up last would wait up to 300 s);
//   - an equal revision with another digest changes nothing, and is logged and counted;
//   - a message that names a version is taken as that version, so a version set on a server travels with its VLANs;
//   - a VLAN's local `shutdown` is not shared and survives a take-over.
import {md5} from "./wireless-crypto.js";
import {DTP_MAC} from "./dtp.js";
import {BUILTIN_VLANS} from "./vlandb.js";

export const VTP_MAC = DTP_MAC;
export const VTP_MODES = ["server", "client", "transparent", "off"];
export const VTP_INTERVAL = 300;
/** VLANs that VTP shares. */
export const vtpShares = id => id > 1 && id < 1002;
export const vtpSettings = c => ({mode: c?.mode ?? "server", domain: c?.domain ?? "", password: c?.password ?? "", version: c?.version ?? 1, revision: c?.revision ?? 0, updater: c?.updater ?? "0.0.0.0"});
const defaultName = id => `VLAN${String(id).padStart(4, "0")}`;
const digestOf = (password, m) => md5(new TextEncoder().encode(JSON.stringify([password, m.domain, m.version, m.revision, m.vlans]))).reduce((s, b) => s + b.toString(16).padStart(2, "0"), "");

export class Vtp {
  constructor(sw, cfg) {
    this.sw = sw; this.net = sw.net; this.cfg = vtpSettings(cfg); this.ports = new Map(); this.started = false; this.periodic = null; this.pending = null;
    this.relayed = new Set(); this.sent = null;
    this.counters = {summaryReceived: 0, summarySent: 0, subsetReceived: 0, subsetSent: 0, requestReceived: 0, requestSent: 0, otherDomain: 0, digestErrors: 0, sameRevision: 0, relayed: 0};
  }
  /** Server and client keep a shared database; transparent only passes messages on; off does nothing. */
  get shares() { return this.cfg.mode === "server" || this.cfg.mode === "client"; }
  /** [{id, name, state}] of the VLANs this switch would announce. */
  vlans() {
    if (!this.sw.vlanDb) return [];
    return [...this.sw.vlanDb.map].filter(([id]) => vtpShares(id)).sort((a, b) => a[0] - b[0]).map(([id, e]) => ({id, name: e.name, state: e.state}));
  }
  _database() {
    const c = this.cfg;
    return {domain: c.domain, version: c.version, revision: c.revision, vlans: this.vlans()};
  }
  digest() { return digestOf(this.cfg.password, this._database()); }
  _stamp() { const c = this.cfg; return JSON.stringify([c.mode, c.password, this._database()]); }

  // ---------------------------------------------------------------- ports and timers
  trunks() {
    return this.sw.bridgePorts().filter(p => { const i = this.sw.ifaces[p]; return !!(i?.link?.up && !this.sw.blocked.has(p) && !this.sw.vcfg(p).access); });
  }
  _after(dt, fn) {
    const tok = {};
    this.net._after(dt, () => { if (!tok.off && !this.sw.retired && this.sw.vtp === this) fn(); }, true);
    return tok;
  }
  start() { this.started = true; this.sent = this._stamp(); this.sync(); this._periodic(); }
  stop() { for (const tok of this.ports.values()) tok.off = true; this.ports.clear(); if (this.periodic) this.periodic.off = true; this.started = false; }
  _periodic() {
    this.periodic = this._after(VTP_INTERVAL, () => { for (const p of this.trunks()) this._summary(p, 0); this._periodic(); });
  }
  /** A cable, a negotiation or a setting may have made or ended a trunk. */
  sync() {
    if (!this.started) return;
    const now = new Set(this.trunks());
    for (const [port, tok] of this.ports) if (!now.has(port)) { tok.off = true; this.ports.delete(port); }
    for (const port of now) if (!this.ports.has(port)) this.ports.set(port, this._after(1, () => this._greet(port)));
  }
  _greet(port) {
    if (!this.shares) return;
    if (!this.cfg.domain) { if (this.cfg.mode === "client") this._request(port); return; }
    this._summary(port, 0);
    if (this.cfg.mode === "client") this._request(port);
  }

  // ---------------------------------------------------------------- sending
  _frame(port, message) {
    const i = this.sw.ifaces[port];
    return {type: "vtp", src: i.mac, dst: VTP_MAC, ...(this.sw.vcfg(port).pvid === 1 ? {} : {vlan: 1}), vtp: message};
  }
  _send(port, message) {
    if (!this.trunks().includes(port)) return;
    this.counters[`${message.code}Sent`]++;
    this.net.vtpSeq = (this.net.vtpSeq ?? 0) + 1;   // one count for the whole network, so a restarted switch never repeats one
    this.sw.send(port, this._frame(port, {...message, seq: this.net.vtpSeq}));
  }
  _summary(port, followers) {
    if (!this.shares || !this.cfg.domain) return;
    const c = this.cfg;
    this._send(port, {code: "summary", version: c.version, domain: c.domain, revision: c.revision, updater: c.updater, digest: this.digest(), followers});
  }
  _subset(port) {
    if (!this.shares || !this.cfg.domain) return;
    this._send(port, {code: "subset", ...this._database()});
  }
  _request(port) { if (this.cfg.domain || this.cfg.mode === "client") this._send(port, {code: "request", version: this.cfg.version, domain: this.cfg.domain}); }
  _advertise(port) { this._summary(port, 1); this._subset(port); }

  // ---------------------------------------------------------------- receiving
  receive(port, f) {
    const m = f.vtp;
    if (!m || this.cfg.mode === "off" || !this.trunks().includes(port) || m.seq <= this.net.vtpVoid) return;
    if (this.cfg.mode === "transparent") return this._relay(port, f);
    this.counters[`${m.code}Received`]++;
    if (m.code === "request" && !m.domain) return this._advertise(port);   // a new client with no domain: nothing to compare
    if (!this.cfg.domain) {
      if (m.code !== "summary" || !m.domain) return;
      this.cfg.domain = m.domain;
      this.sw.log("vtp", `${port}: had no VTP domain, joins ${m.domain}`);
      this._keep(false);
      for (const p of this.trunks()) if (p !== port) this._summary(p, 0);
    }
    if (m.domain !== this.cfg.domain) {
      this.counters.otherDomain++;
      this.sw.log("vtp", `${port}: VTP message of domain ${m.domain} ignored (this switch is in ${this.cfg.domain})`);
      return;
    }
    if (m.code === "request") return this._advertise(port);
    if (m.code === "summary") {
      if (m.revision > this.cfg.revision) {
        this.pending = {revision: m.revision, version: m.version, updater: m.updater, digest: m.digest};
        if (!m.followers) this._request(port);
      } else if (m.revision < this.cfg.revision) this._advertise(port);
      else if (m.digest !== this.digest()) {
        this.counters.sameRevision++;
        this.sw.log("vtp", `${port}: the neighbour has other VLANs (or another password) under the same VTP revision ${m.revision}: nothing changed`);
      }
      return;
    }
    if (m.revision <= this.cfg.revision || this.pending?.revision !== m.revision) return;
    const announced = this.pending; this.pending = null;
    if (digestOf(this.cfg.password, m) !== announced.digest) {
      this.counters.digestErrors++;
      this.sw.log("vtp", `${port}: VTP revision ${m.revision} refused: the password does not match`);
      return;
    }
    this._takeOver(port, m, announced.updater);
  }
  _relay(port, f) {
    const c = this.cfg, key = `${f.src}|${f.vtp.seq}`;
    if (this.relayed.has(key)) return;
    this.relayed.add(key);
    if (this.relayed.size > 1000) this.relayed.delete(this.relayed.values().next().value);
    if (c.version < 2 && c.domain && f.vtp.domain && c.domain !== f.vtp.domain) return;
    for (const p of this.trunks()) if (p !== port) {
      const g = {...f}; delete g.vlan; if (this.sw.vcfg(p).pvid !== 1) g.vlan = 1;
      this.counters.relayed++;
      this.sw.send(p, g);
    }
  }
  _takeOver(port, m, updater) {
    const db = this.sw.vlanDb, before = this.vlans().map(v => v.id), now = new Set(m.vlans.map(v => v.id));
    const next = Object.fromEntries([...(db?.map ?? [])].filter(([id]) => !vtpShares(id) && !(id in BUILTIN_VLANS)).map(([id, e]) => [id, e]));
    for (const v of m.vlans) next[v.id] = {name: v.name, state: v.state, shutdown: db?.map.get(v.id)?.shutdown};
    Object.assign(this.cfg, {revision: m.revision, version: m.version, updater});
    this.sw.applyVlanDb(next);
    const gone = before.filter(id => !now.has(id));
    this.sw.log("vtp", `${port}: took over VTP revision ${m.revision} of domain ${m.domain}${gone.length ? `; VLANs removed: ${gone.join(", ")}` : ""}`);
    this.sent = this._stamp();
    this._keep(true);
    for (const p of this.trunks()) if (p !== port) this._advertise(p);
  }

  /** The settings or the VLANs changed (a command, or an edit of the project). */
  configure(cfg) {
    const was = this.cfg;
    this.cfg = vtpSettings(cfg);
    if (!this.started) return;
    this.sync();
    // a number that went back (a reset, or an edit that was undone): what was on the cables before this change is of the old database and is
    // not taken. `vtpMark` is from before it, so that what other switches have just sent with their new settings still arrives.
    if (this.cfg.revision < was.revision) this.net.vtpVoid = this.net.vtpMark;
    const stamp = this._stamp();
    if (stamp === this.sent) return;
    this.sent = stamp; this.pending = null;
    for (const p of this.trunks()) {
      this._advertise(p);
      if (this.cfg.mode === "client" && (was.mode !== "client" || was.password !== this.cfg.password || was.domain !== this.cfg.domain)) this._request(p);
    }
  }

  /** Write what was learned into the running spec. */
  _keep(vlans) {
    const spec = this.net.spec, at = spec?.nodes.findIndex(n => n.name === this.sw.name) ?? -1;
    if (at < 0) return;
    const node = {...spec.nodes[at]}, c = this.cfg, old = node.vtp ?? {};
    const vtp = {...old, domain: c.domain};
    for (const [key, none] of [["version", 1], ["revision", 0], ["updater", "0.0.0.0"]]) if (c[key] !== none || old[key] !== undefined) vtp[key] = c[key];
    node.vtp = vtp;
    if (vlans) {
      const db = Object.fromEntries(Object.entries(node.vlanDb ?? {}).filter(([id]) => !vtpShares(+id)));
      for (const [id, e] of this.sw.vlanDb.map) if (vtpShares(id))
        db[id] = {...(e.name !== defaultName(id) ? {name: e.name} : {}), ...(e.state === "suspend" ? {state: "suspend"} : {}), ...(e.shutdown ? {shutdown: true} : {})};
      node.vlanDb = db;
      delete node.vlanNames; delete node.vlanIds;
    }
    this.net.spec = {...spec, nodes: spec.nodes.map((n, i) => i === at ? node : n)};
    (this.net.vtpLearned ||= new Set()).add(this.sw.name);
  }

  describe() {
    return {...this.cfg, vlans: this.vlans().length, digest: this.digest(), trunks: this.trunks(), counters: {...this.counters}};
  }
}

/** The project `spec` with what the switches of `net` have learned since the last call, or null when there is nothing new. */
export function takeLearned(net, spec) {
  if (!net?.vtpLearned?.size || !net.spec) return null;
  const names = new Set(net.vtpLearned);
  net.vtpLearned.clear();
  return {...spec, nodes: spec.nodes.map(n => {
    const live = names.has(n.name) && net.spec.nodes.find(x => x.name === n.name);
    if (!live?.vtp || !n.vtp) return n;
    const next = {...n, vtp: structuredClone(live.vtp)};
    if (live.vlanDb) { next.vlanDb = structuredClone(live.vlanDb); delete next.vlanNames; delete next.vlanIds; }
    return next;
  })};
}
