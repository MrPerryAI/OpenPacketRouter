// Wired 802.1X (IEEE 802.1X-2010) with MAC authentication bypass: the switch's side (Dot1x) and a PC's supplicant (Supplicant).
//
// Teaching model: follows the published standards and the documented behaviour of access switches, not compared frame-for-frame with real
// equipment (Linux has no switch authenticator to compare with). The EAP method is MD5-Challenge (RFC 3748 5.4).
//
// Spec, on a switch: dot1x: {system: true, ports: {p1: {control: "auto"|"force-authorized"|"force-unauthorized", pae: "authenticator",
//   mab: true, hostMode: "single-host"|"multi-host"|"multi-domain", violation: "shutdown"|"restrict"|"protect", reauth: true,
//   reauthPeriod, txPeriod, quiet, guestVlan, authFailVlan, criticalVlan, serverAlive: true}}}
// On a PC or phone: supplicant: {username, password}. The server list is the switch's RADIUS servers and `aaa authentication dot1x`.
//
//  - An enforced port is one set to `auto` or `force-unauthorized` with 802.1X (system-auth-control and `dot1x pae authenticator`) or MAB.
//    Until a device is authorized it passes only EAPOL (and the switch's own link protocols): nothing is learned from it or sent to it.
//  - 802.1X first: an identity request when the link comes up, repeated every tx-period, three times. A MAC address that has not spoken
//    EAPOL by then is tried by MAB; with no 802.1X heard at all and no MAB success, the guest VLAN.
//  - Refused: three attempts, then the auth-fail VLAN if set, else the port waits the quiet period. No server: the critical VLAN if set.
import {BROADCAST_MAC} from "./addr.js";
import {nonce} from "./wireless-crypto.js";
import {md5Response} from "./eap.js";
import {PVST_MAC} from "./pvst.js";
import {eapRequest, mabRequest, portReply} from "./radius.js";
import {askGroup, radiusExchange, sourceAddress} from "./aaa.js";
import {dhcpLinkChange} from "./dhcp.js";

export const PAE_MAC = "01:80:c2:00:00:03";
const TX_PERIOD = 30, RETRIES = 3, QUIET = 60, REAUTH = 3600;
// While the switch's own ports are still starting, silence does not mean the server is gone: it is asked again once they are up.
// START_RETRY: how often to look; START_GRACE: how long to wait for that at most.
const START_RETRY = 5, START_GRACE = 60;
/** The switch's own link protocols, which pass an unauthorized port. */
const LINK_PROTOCOLS = new Set(["cdp", "lldp", "bpdu", "dtp", "lacpdu", "pagp"]);

export const eapol = (src, dst, type, eap) => ({src, dst, type: "eapol", size: 60, eapol: {version: 2, type, ...(eap ? {eap} : {})}});
export const describeEapol = f => `EAPOL ${f.eapol.eap ? `EAP ${[f.eapol.eap.code, f.eapol.eap.method].filter(Boolean).join(" ")}` : f.eapol.type}`;

/** Ask a device behind a port that has just been let in (or is waiting) to make itself heard, as real network cards and clients do by themselves. */
function refreshAddress(node) {
  for (const i of Object.values(node.ifaces)) if (node.dhcpClients?.has(i.name)) dhcpLinkChange(node, i.name, true);
}

export class Supplicant {
  constructor(node, {username, password}) {
    Object.assign(this, {node, username, password, ports: new Map()});
  }
  get net() { return this.node.net; }
  state(ifname) { return this.ports.get(ifname) || this.ports.set(ifname, {status: "idle", gen: 0}).get(ifname); }
  status(ifname = this._wired()) { return this.ports.get(ifname)?.status ?? "idle"; }
  _wired() { return this.node.uplink ?? Object.values(this.node.ifaces).find(i => !i.serial && i.media !== "wireless" && !i.parent)?.name; }
  start() { const n = this._wired(); if (n && this.node.ifaces[n].link?.up) this.begin(n); }
  linkChange(ifname, up) {
    if (ifname !== this._wired()) return;
    const s = this.state(ifname); s.gen++; s.status = "idle";
    if (up) this.begin(ifname);
  }
  /** EAPOL-Start, repeated a few times; a switch that does not do 802.1X never answers, and the PC carries on. */
  begin(ifname) {
    const s = this.state(ifname), gen = ++s.gen;
    s.status = "starting";
    const send = tries => {
      if (s.gen !== gen || s.status !== "starting") return;
      if (tries === RETRIES) { s.status = "idle"; return; }
      this.send(ifname, "Start");
      this.net._after(30, () => send(tries + 1), true);
    };
    this.net._after(0.1, () => send(0), true);
  }
  send(ifname, type, eap, dst = PAE_MAC) { this.node.send(ifname, eapol(this.node.ifaces[ifname].mac, dst, type, eap)); }
  receive(ifname, f) {
    const i = this.node.ifaces[ifname], eap = f.eapol.eap;
    if (!eap || (f.dst !== PAE_MAC && f.dst !== i.mac)) return;
    const s = this.state(ifname);
    if (eap.code === "Request" && eap.method === "Identity") {
      s.status = "authenticating";
      this.send(ifname, "EAP", {code: "Response", id: eap.id, method: "Identity", identity: this.username});
    } else if (eap.code === "Request" && eap.method === "MD5-Challenge") {
      this.send(ifname, "EAP", {code: "Response", id: eap.id, method: "MD5-Challenge", response: md5Response(eap.id, this.password, eap.challenge)});
    } else if (eap.code === "Success") {
      const first = s.status !== "authorized";
      s.status = "authorized";
      this.node.log("dot1x", `${ifname}: authenticated as ${this.username}`);
      if (first) refreshAddress(this.node);
    } else if (eap.code === "Failure") {
      s.status = "failed";
      this.node.log("dot1x", `${ifname}: authentication as ${this.username} failed`);
    }
  }
}

export class Dot1x {
  constructor(sw, config) {
    Object.assign(this, {sw, config, ports: new Map(), violations: new Map(), nextId: 0, nextSession: 0});
  }
  get net() { return this.sw.net; }
  get node() { return this.sw.l3 || this.sw; }
  cfg(port) { return this.config.ports?.[port]; }
  uses8021x(port) { const c = this.cfg(port); return !!this.config.system && c?.pae === "authenticator"; }
  enforced(port) {
    const c = this.cfg(port);
    if (!c || !c.control || c.control === "force-authorized") return false;
    return this.uses8021x(port) || !!c.mab || (c.control === "force-unauthorized" && !!this.config.system);
  }
  state(port) {
    return this.ports.get(port) || this.ports.set(port, {port, gen: 0, sessions: new Map(), guest: false, heard: false, fallback: false, vlan: null}).get(port);
  }
  /** May data be sent out of (or taken from) this port at all, or (with `vid`) in that VLAN? */
  open(port, vid) {
    if (!this.enforced(port)) return true;
    const s = this.ports.get(port);
    if (!s) return false;
    const voice = this.sw.vlans?.[port]?.voice, split = vid !== undefined && this.cfg(port).hostMode === "multi-domain";
    const domain = split && voice !== undefined && vid === voice ? "voice" : "data";   // a phone being let in does not open the data VLAN, or the other way round
    if (s.guest) return !split || domain === "data";
    return [...s.sessions.values()].some(x => x.status === "authorized" && (!split || x.domain === domain));
  }
  /** The VLAN the authentication put this port in, or null for its configured one. */
  vlanOf(port) { return this.ports.get(port)?.vlan ?? null; }

  start() { for (const port of Object.keys(this.config.ports || {})) if (this.sw.ifaces[port]?.link?.up) this.linkUp(port); }
  linkChange(port, up) {
    if (!this.cfg(port)) return;
    this.reset(port);
    if (up) this.linkUp(port);
  }
  /** Forget everything learned about a port: its sessions, the VLAN it was given and the addresses seen on it. */
  reset(port) {
    const s = this.ports.get(port);
    if (!s) return;
    s.gen++;
    for (const session of s.sessions.values()) session.gen++;
    this.ports.delete(port);
    this.sw.flushPort(port);
    if (s.vlan !== null) this.vlanChanged();
    this.sync();
  }
  /** A port opened or closed to traffic: the VLAN interfaces (and the gateways and routing protocols on them) follow. */
  sync() { this.sw.syncSvis?.(); }
  /** Install changed settings: ports whose settings changed start over. */
  configure(config) {
    const before = this.config, ports = new Set([...Object.keys(before.ports || {}), ...Object.keys(config.ports || {})]);
    const changed = [...ports].filter(p => before.system !== config.system || JSON.stringify(before.ports?.[p]) !== JSON.stringify(config.ports?.[p]));
    for (const p of changed) this.reset(p);
    this.config = config;
    if (changed.length) this.sync();
    if (this.net.started) for (const p of changed) if (this.sw.ifaces[p]?.link?.up) this.linkUp(p);
  }
  vlanChanged() {
    this.sw._vc.clear();
    if (this.sw.stp?.perVlan) this.sw.stp.syncMembership();
  }

  linkUp(port) {
    if (!this.enforced(port) || this.cfg(port).control === "force-unauthorized") return;
    const s = this.state(port), gen = s.gen, period = this.cfg(port).txPeriod ?? TX_PERIOD;
    // whatever else happens on the port (a PC behind a phone), a MAC address that never spoke EAPOL is tried by MAB once this time is up
    const request = tries => {
      if (s.gen !== gen) return;
      if (tries === RETRIES) return this.noSupplicant(s);
      if (!s.heard) this.sendEap(port, PAE_MAC, {code: "Request", id: ++this.nextId & 255, method: "Identity"});
      this.net._after(period, () => request(tries + 1), true);
    };
    // the request follows the link by a moment, so the far end is listening
    this.net._after(0.2, () => this.uses8021x(port) ? request(0) : this.noSupplicant(s), true);
    this.prompt(s, gen);
  }
  /** A device with no supplicant says nothing on a quiet link; real ones announce themselves, so this one does too, until it is let in. */
  prompt(s, gen) {
    const iface = this.sw.ifaces[s.port], peer = iface?.peer, host = peer?.node;
    if (!host || host.kind !== "host" || host.supplicant || host.isPhone) return;
    const say = tries => {
      if (s.gen !== gen || this.open(s.port) || tries > 20) return;
      if (peer.ip && !peer.dhcp) host.send(peer.name, {src: peer.mac, dst: BROADCAST_MAC, type: "arp", arp: {op: "request", sha: peer.mac, spa: peer.ip, tha: "00:00:00:00:00:00", tpa: peer.ip}});
      else refreshAddress(host);
      this.net._after(this.cfg(s.port)?.txPeriod ?? TX_PERIOD, () => say(tries + 1), true);
    };
    this.net._after(1, () => say(0), true);
  }
  /** Three identity requests went unanswered (or the port only does MAB). */
  noSupplicant(s) {
    s.fallback = true;
    const c = this.cfg(s.port);
    if (c.mab) {
      for (const session of s.sessions.values()) if (session.status === "waiting") this.startMab(s, session);
      if (!s.sessions.size && c.guestVlan !== undefined && !s.heard) {
        const gen = s.gen;   // give a silent device a moment to announce itself before the guest VLAN
        this.net._after(c.txPeriod ?? TX_PERIOD, () => { if (s.gen === gen && !s.sessions.size && !s.heard) this.openGuest(s); }, true);
      }
    } else if (c.guestVlan !== undefined && !s.heard) this.openGuest(s);
  }
  openGuest(s) {
    if (s.guest) return;
    const vlan = this.cfg(s.port).guestVlan;
    if (!this.sw.vlanActive(vlan)) { this.sw.log("dot1x", `${s.port}: guest VLAN ${vlan} is not in the VLAN database`); return; }
    s.sessions.clear();
    s.guest = true;
    this.setVlan(s, vlan);
    this.sync();
    this.sw.log("dot1x", `${s.port}: no 802.1X supplicant, port moved to guest VLAN ${vlan}`);
  }
  setVlan(s, vlan) {
    if (s.vlan === vlan) return;
    this.sw.flushPort(s.port);
    s.vlan = vlan;
    this.vlanChanged();
  }

  /** A frame arriving on an enforced port: true lets the switch handle it. */
  admit(port, f) {
    if (!this.enforced(port)) return true;
    if (LINK_PROTOCOLS.has(f.type)) return this.consumes(f) || this.letIn(port, f.src);   // one the switch does not run would be flooded on
    const c = this.cfg(port);
    if (c.control === "force-unauthorized") return false;
    const s = this.state(port), mine = s.sessions.get(f.src);
    if (mine?.status === "authorized") return true;
    if (s.guest) return true;
    const mode = c.hostMode ?? "single-host", authorized = [...s.sessions.values()].filter(x => x.status === "authorized");
    if (mode === "multi-host" && authorized.length) return true;
    if (f.src === BROADCAST_MAC) return false;
    if (mode !== "multi-host") {
      const voice = this.sw.vlans?.[port]?.voice, domain = mode === "multi-domain" && voice !== undefined && f.vlan === voice ? "voice" : "data";
      if (authorized.some(x => mode === "single-host" || x.domain === domain)) { this.violation(s, f.src); return false; }
    }
    if (!mine) {
      this.newSession(s, f.src, s.fallback && c.mab);
      // the requests sent when the link came up are over: a device first seen now (another one behind a hub) is asked by itself
      if (s.fallback && this.uses8021x(port)) this.sendEap(port, f.src, {code: "Request", id: ++this.nextId & 255, method: "Identity"});
    }
    return false;
  }
  /** Does the switch take this link protocol's frame itself? */
  consumes(f) {
    const sw = this.sw;
    if (f.type === "cdp") return !!sw.cdp;
    if (f.type === "bpdu") return !!sw.stp && (sw.stp.perVlan || f.dst !== PVST_MAC);
    if (f.type === "lldp") return !sw.forwardLldp;
    if (f.type === "dtp") return !!sw.dtp;
    return true;
  }
  /** Is this device already allowed through the port? */
  letIn(port, mac) {
    const s = this.ports.get(port);
    return !!s && (s.guest || s.sessions.get(mac)?.status === "authorized" || (this.cfg(port).hostMode === "multi-host" && this.open(port)));
  }
  newSession(s, mac, mab) {
    const session = {mac, username: null, method: null, status: "waiting", domain: "data", vlan: null, via: null, gen: 0, fails: 0, id: (++this.nextSession).toString(16).toUpperCase().padStart(8, "0")};
    s.sessions.set(mac, session);
    if (mab) this.startMab(s, session);
    return session;
  }
  violation(s, mac) {
    const action = this.cfg(s.port).violation ?? "shutdown";
    if (s.lastViolation === mac && action !== "shutdown") return;
    s.lastViolation = mac;
    this.violations.set(s.port, (this.violations.get(s.port) ?? 0) + 1);
    this.sw.log("dot1x", `${s.port}: security violation, a second device (${mac}) on an authenticated port (${action})`);
    if (action === "shutdown") this.sw.errdisable(s.port, "security-violation");
  }

  sendEap(port, dst, eap) {
    const iface = this.sw.ifaces[port];
    if (iface?.link?.up) this.sw.send(port, eapol(iface.mac, dst, "EAP", eap));
  }
  /** EAPOL from the device on `port`. */
  receive(port, f) {
    if (!this.uses8021x(port) || this.cfg(port).control !== "auto") {
      if (this.cfg(port)?.control === "force-unauthorized" && f.eapol.type === "Start") this.sendEap(port, f.src, {code: "Failure", id: 0});
      return;
    }
    const s = this.state(port), mode = this.cfg(port).hostMode ?? "single-host";
    let session = s.sessions.get(f.src);
    if (f.eapol.type === "Logoff") {
      if (!session) return;
      session.gen++;
      s.sessions.delete(f.src);
      this.sw.log("dot1x", `${port}: ${session.username ?? f.src} logged off`);
      this.ended(s, session);
      return;
    }
    // multi-host authenticates the first device only; the others ride on it and cannot move or break the port
    if (mode === "multi-host" && [...s.sessions.values()].some(x => x !== session && x.status === "authorized")) return;
    s.heard = true;
    if (s.guest) { s.guest = false; this.setVlan(s, null); this.sync(); }
    const others = [...s.sessions.values()].filter(x => x !== session && x.status === "authorized" && x.domain === "data");
    if (!session && mode === "single-host" && others.length) return this.violation(s, f.src);
    session ||= this.newSession(s, f.src, false);
    if (session.method === "mab" && session.status === "authorized") { session.gen++; }
    session.method = "dot1x";
    const eap = f.eapol.eap;
    if (f.eapol.type === "Start") return this.askIdentity(s, session);
    if (eap?.code !== "Response") return;
    if (eap.method === "Identity") {
      session.username = eap.identity;
      session.gen++;
      session.server = null; session.state = null;
    } else if (session.state === null || session.state === undefined) return;
    if (session.status !== "authorized") session.status = "authenticating";
    this.askServer(s, session, eap);
  }
  askIdentity(s, session) {
    const gen = ++session.gen, period = this.cfg(s.port).txPeriod ?? TX_PERIOD;
    if (session.status !== "authorized") session.status = "authenticating";
    const send = tries => {
      if (session.gen !== gen || s.sessions.get(session.mac) !== session) return;
      if (tries === RETRIES) {   // the supplicant went quiet
        s.sessions.delete(session.mac);
        this.ended(s, session);
        return;
      }
      this.sendEap(s.port, session.mac, {code: "Request", id: ++this.nextId & 255, method: "Identity"});
      this.net._after(period, () => send(tries + 1), true);
    };
    send(0);
  }
  startMab(s, session) {
    session.method = "mab";
    session.username = session.mac.replace(/:/g, "");
    session.status = "authenticating";
    this.askServer(s, session, null);
  }

  /** Is another port of this switch still on its way to forwarding, so that the server may be behind it? */
  pathStarting(port) {
    const stp = this.sw.stp;
    const trees = !stp ? [] : stp.perVlan ? [...stp.inst.values()] : [stp];
    return trees.some(t => [...t.ports.values()].some(p => p.name !== port &&
      (p.state === "listening" || p.state === "learning" || p.state === "blocking" && p.role === "designated")));
  }

  /** One round with the RADIUS server: the supplicant's EAP packet, or the MAB request. */
  askServer(s, session, eap) {
    session.noServer = false;
    session.askedWhileStarting = this.pathStarting(s.port);
    const node = this.node, methods = node.management?.aaa?.dot1x?.default, gen = session.gen;
    const current = () => session.gen === gen && s.sessions.get(session.mac) === session;
    if (!methods) {
      session.status = "unauthorized";
      this.sw.log("dot1x", `${s.port}: no "aaa authentication dot1x default" list, ${session.mac} cannot be checked`);
      return this.later(s, session);
    }
    const ask = (n, type, server, request, done) => {
      const src = sourceAddress(n, server);
      if (!src || !server.key) return done(undefined);
      const authenticator = nonce(16), common = {nasAddress: src, mac: session.mac, secret: server.key, authenticator};
      radiusExchange(n, server, server.authPort, src, id => eap ? eapRequest({...common, id, username: session.username ?? "", eap, state: session.state}) : mabRequest({...common, id}),
        (wire, sent) => !!portReply(wire, sent.charCodeAt(1), authenticator, server.key), (wire, sent) => {
          if (!wire) return done(undefined);
          const reply = portReply(wire, sent.charCodeAt(1), authenticator, server.key);
          done({status: reply.code === "accept" ? "pass" : reply.code === "reject" ? "fail" : "challenge", reply, server: server.name});
        });
    };
    this.sw.log("dot1x", `${s.port}: asking RADIUS about ${session.username ?? session.mac}`);
    const got = result => {
      if (!current() || this.sw.dot1x !== this) return;
      if (!result) return this.serverDead(s, session);
      delete session.startingUntil;
      const {reply} = result;
      if (reply.code === "challenge" && reply.eap) {
        session.server = result.server; session.state = reply.state ?? null;
        return this.sendEap(s.port, session.mac, reply.eap);
      }
      if (reply.code === "accept") return this.accept(s, session, reply);
      this.reject(s, session, eap);
    };
    if (!node.route) return got(undefined);   // a switch with no address of its own reaches no server
    askGroup(node, "radius", {only: eap && eap.method !== "Identity" ? session.server : undefined}, ask, got, true);
  }

  accept(s, session, reply) {
    const c = this.cfg(s.port), domain = reply.voice && c.hostMode === "multi-domain" ? "voice" : "data";
    let vlan = null;
    if (reply.vlan !== undefined && domain === "data") {
      vlan = /^\d+$/.test(reply.vlan) ? +reply.vlan : +(Object.entries(this.config.names ?? {}).find(([, name]) => name === reply.vlan)?.[0] ?? NaN);   // by number or by name
      if (!(vlan >= 1 && vlan <= 4094) || !this.sw.vlanActive(vlan)) {
        this.sw.log("dot1x", `${s.port}: the server assigned VLAN ${reply.vlan}, which this switch does not have: ${session.username} refused`);
        return this.reject(s, session, {});
      }
    }
    this.authorize(s, session, {domain, vlan, via: "server"});
  }
  authorize(s, session, {domain = "data", vlan = null, via}) {
    const mode = this.cfg(s.port).hostMode ?? "single-host";
    if (mode === "multi-host" && [...s.sessions.values()].some(x => x !== session && x.status === "authorized")) { session.gen++; s.sessions.delete(session.mac); return; }   // it was checked at the same time as the first, which won
    const taken = [...s.sessions.values()].some(x => x !== session && x.status === "authorized" && x.domain === domain);
    if (taken) return this.violation(s, session.mac);
    const first = session.status !== "authorized";
    Object.assign(session, {status: "authorized", domain, via, fails: 0, vlan: domain === "voice" ? this.sw.vlans?.[s.port]?.voice ?? null : vlan});
    if (domain === "data") this.setVlan(s, vlan);
    if (session.vlan === null) session.vlan = this.sw.vlans ? this.sw.vcfg(s.port).pvid : 1;
    this.sync();
    this.sw.log("dot1x", `${s.port}: ${session.username ?? session.mac} authorized (${via === "server" ? session.method : via}), VLAN ${session.vlan}`);
    if (session.method === "dot1x") this.sendEap(s.port, session.mac, {code: "Success", id: this.nextId & 255});
    else if (first) { const host = this.sw.ifaces[s.port]?.peer?.node; if (host?.kind === "host") refreshAddress(host); }
    if (via === "critical" && this.cfg(s.port).serverAlive) this.later(s, session);
    else if (via === "server" && this.cfg(s.port).reauth) this.later(s, session, this.cfg(s.port).reauthPeriod ?? REAUTH);
  }
  /** Try again (or re-authenticate) after a while. */
  later(s, session, seconds = this.cfg(s.port).quiet ?? QUIET) {
    const gen = session.gen;
    this.net._after(seconds, () => { if (session.gen === gen && s.sessions.get(session.mac) === session) this.reauthenticate(s, session); }, true);
  }
  reauthenticate(s, session) {
    session.gen++;
    if (session.method === "mab") return this.askServer(s, session, null);
    this.askIdentity(s, session);
  }
  reject(s, session, eap) {
    const c = this.cfg(s.port);
    session.gen++;
    session.state = null;
    session.fails++;
    const was = session.status === "authorized";
    session.status = "unauthorized";
    this.sw.log("dot1x", `${s.port}: ${session.username ?? session.mac} refused`);
    if (was) this.ended(s, session, true);
    if (eap) this.sendEap(s.port, session.mac, {code: "Failure", id: eap.id ?? 0});
    if (session.method === "dot1x" && c.authFailVlan !== undefined) {
      if (session.fails >= RETRIES && this.sw.vlanActive(c.authFailVlan)) return this.authorize(s, session, {vlan: c.authFailVlan, via: "auth-fail"});
      if (session.fails < RETRIES) return this.later(s, session, 1);
    }
    if (session.method === "mab" && c.guestVlan !== undefined && !s.heard) return this.openGuest(s);
    this.later(s, session);
  }
  serverDead(s, session) {
    const c = this.cfg(s.port);
    session.gen++;
    this.sw.log("dot1x", `${s.port}: no RADIUS server answered for ${session.username ?? session.mac}`);
    if (session.status === "authorized" && session.via === "server") return this.later(s, session);   // a re-authentication: keep what was granted
    if (c.criticalVlan !== undefined && session.status !== "authorized" && (session.askedWhileStarting || this.pathStarting(s.port)) &&
      this.net.time < (session.startingUntil ??= this.net.time + START_GRACE)) {
      session.status = "unauthorized";
      session.noServer = true;
      return this.askWhenStarted(s, session);
    }
    delete session.startingUntil;
    if (c.criticalVlan !== undefined && this.sw.vlanActive(c.criticalVlan)) return this.authorize(s, session, {vlan: c.criticalVlan, via: "critical"});
    session.status = "unauthorized";
    session.noServer = true;
    this.later(s, session);
  }
  /** Ask again once the ports are up (or the time allowed for that is over). */
  askWhenStarted(s, session) {
    const gen = session.gen;
    this.net._after(START_RETRY, () => {
      if (session.gen !== gen || s.sessions.get(session.mac) !== session) return;
      if (this.pathStarting(s.port) && this.net.time < session.startingUntil) return this.askWhenStarted(s, session);
      this.reauthenticate(s, session);
    }, true);
  }
  /** The VLAN database changed: a port that was given a VLAN which is gone starts over, as the server's answer no longer works. */
  checkVlans() {
    for (const s of [...this.ports.values()]) if (s.vlan !== null && !this.sw.vlanActive(s.vlan)) this.clear(s.port);
  }
  /** A session is gone: give the port its own VLAN back and forget what was learned. */
  ended(s, session) {
    if (![...s.sessions.values()].some(x => x.status === "authorized" && x.domain === "data") && session.domain === "data") this.setVlan(s, null);
    this.sw.flushPort(s.port);
    this.sync();
    if (!s.sessions.size) { s.heard = false; s.lastViolation = null; }
  }

  /** `clear authentication sessions` / `dot1x re-authenticate`. */
  clear(port) { for (const p of port ? [port] : [...this.ports.keys()]) { this.reset(p); if (this.sw.ifaces[p]?.link?.up) this.linkUp(p); } }
  reauthenticatePort(port) {
    const s = this.ports.get(port);
    for (const session of s?.sessions.values() ?? []) if (session.method) this.reauthenticate(s, session);
  }
  /** [{interface, mac, username, method, status, domain, vlan, via, sessionId}] */
  sessions() {
    return [...this.ports.values()].sort((a, b) => a.port.localeCompare(b.port, "en", {numeric: true})).flatMap(s => [...s.sessions.values()].filter(x => x.method).map(x => ({interface: s.port, mac: x.mac, username: x.username,
      method: x.method, status: x.status, domain: x.domain, vlan: x.status === "authorized" ? this.liveVlan(s, x) : null, via: x.via, sessionId: x.id, ...(x.noServer && x.status !== "authorized" ? {noServer: true} : {})})));
  }
  /** The VLAN the session's traffic is in now (the port's own settings may have changed since it signed in). */
  liveVlan(s, session) {
    if (!this.sw.vlans) return session.vlan;
    return (session.domain === "voice" ? this.sw.vlans[s.port]?.voice : this.sw.vcfg(s.port).pvid) ?? session.vlan;
  }
  describePorts() {
    return Object.entries(this.config.ports || {}).map(([port, c]) => {
      const s = this.ports.get(port);
      return {interface: port, ...c, enforced: this.enforced(port), authorized: this.open(port), guest: !!s?.guest, violations: this.violations.get(port) ?? 0};
    });
  }
}
