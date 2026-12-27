import {sourceAddress} from "./management.js";
import {deviceOffset, deviceTime} from "./device-clock.js";
// Console logging and debug output for a running Network.
//
//   const bus = new LogBus().attach(net);
//   bus.listen("R1", msg => ...)        // every message R1 produces, as it happens (a console, a terminal monitor, a test)
//   bus.history("R1")                   // the `logging buffered` buffer
//   bus.setDebug("R1", "ip-ospf-adj", true)
//
// Two streams share the bus:
//   - event messages ("syslog"): link up/down, OSPF/RIP neighbour changes, STP state and topology changes, port-security
//     violations, err-disable, DHCP trouble, restarts, and configuration changes. Each has a facility, a severity 0-7, a short
//     mnemonic and plain text of our own. Format: "%FACILITY-SEVERITY-MNEMONIC: text".
//   - debug messages: the engine's own trace of one subsystem, shown only while `debug <thing>` is on for that device.
//
// Settings come from the device's `management.logging` in the spec (console level, buffer, timestamps, syslog hosts), read each time so a
// configuration change applies at once. Nothing here touches `net.trace` or the frames, and without a bus attached the engine does no
// extra work, so validated runs are unchanged. (Teaching model: the message identifiers follow the usual FACILITY-SEVERITY-MNEMONIC
// convention; the texts are ours and the same facts a real device reports, not compared frame-for-frame with real equipment.)

import {spiText} from "./ipsec.js";
import {syslogText} from "./apps.js";

export const LEVELS = ["emergencies", "alerts", "critical", "errors", "warnings", "notifications", "informational", "debugging"];
const ALIAS = {emergency: 0, alert: 1, critical: 2, error: 3, warning: 4, notice: 5, notification: 5, info: 6, debug: 7};
/** A level name (full, singular or abbreviated) or number 0-7 -> 0-7, or null. */
export function levelNumber(word) {
  const w = String(word).toLowerCase();
  if (/^[0-7]$/.test(w)) return +w;
  const exact = LEVELS.indexOf(w); if (exact >= 0) return exact;
  if (w in ALIAS) return ALIAS[w];
  const hit = LEVELS.map((l, i) => [l, i]).filter(([l]) => w.length >= 3 && l.startsWith(w));
  return hit.length === 1 ? hit[0][1] : null;
}
export const levelName = n => LEVELS[n] ?? String(n);

export const LOGGING_DEFAULTS = {console: 7, buffered: {size: 4096, level: 7}, timestamps: "uptime", trap: 6};
/** What `management.logging` of a device says, with defaults filled in. */
export function loggingOf(management) {
  const l = management?.logging || {};
  return {
    console: l.console === "off" ? null : l.console ?? LOGGING_DEFAULTS.console,
    buffered: l.buffered === false ? null : {size: l.buffered?.size ?? LOGGING_DEFAULTS.buffered.size, level: l.buffered?.level ?? LOGGING_DEFAULTS.buffered.level},
    timestamps: l.timestamps ?? LOGGING_DEFAULTS.timestamps,
    trap: l.trap ?? LOGGING_DEFAULTS.trap,
    debugTimestamps: l.debugTimestamps,   // debug messages are stamped like the others unless set apart
    hosts: [...(l.hosts || [])],
  };
}

// The debug switches: flag -> {text for show debugging, the trace events that feed it}
export const DEBUGS = {
  "ip-icmp": {show: "ICMP packet debugging is on", events: ["icmp-rx", "icmp-tx", "ttl-expired", "port-closed"], tag: "ICMP"},
  "ip-packet": {show: "IP packet debugging is on", events: ["ip-rcvd", "ip-sent", "ip-fwd"], tag: "IP"},
  "ip-ospf-adj": {show: "OSPF adjacency events debugging is on", events: ["ospf-nbr", "ospf-dr", "ospf-dead"], tag: "OSPF-ADJ"},
  "ip-ospf-events": {show: "OSPF events debugging is on", events: ["ospf", "ospf-drop", "ospf-spf", "ospf-lsa"], tag: "OSPF"},
  "ip-rip": {show: "RIP protocol debugging is on", events: ["rip", "rip-send", "rip-learn", "rip-timeout", "rip-garbage", "rip-drop"], tag: "RIP"},
  "ip-dhcp-server-events": {show: "DHCP server event debugging is on", events: ["dhcp-server", "dhcp-relay"], tag: "DHCPD"},
  "spanning-tree-events": {show: "Spanning tree event debugging is on", events: ["stp"], tag: "STP"},
  "aaa-authentication": {show: "AAA authentication debugging is on", events: ["aaa"], tag: "AAA"},
  "dot1x": {show: "802.1X debugging is on", events: ["dot1x"], tag: "DOT1X"},
  "crypto-isakmp": {show: "IKEv1 (ISAKMP) debugging is on", events: ["isakmp"], tag: "ISAKMP"},
  "crypto-ikev2": {show: "IKEv2 debugging is on", events: ["ikev2"], tag: "IKEv2"},
  "crypto-ipsec": {show: "IPsec debugging is on", events: ["ipsec"], tag: "IPSEC"},
  "ip-nat": {show: "IP NAT debugging is on", events: ["nat"], tag: "NAT"},
  "arp": {show: "ARP packet debugging is on", events: ["arp-request", "arp-reply", "arp-failed"], tag: "ARP"},
};
const FLAG_OF = {}; for (const [flag, d] of Object.entries(DEBUGS)) for (const e of d.events) (FLAG_OF[e] ||= []).push(flag);
// DHCP trace events from the client side ("dhcp" events begin with these) are not server events
const DHCP_CLIENT = /^(DISCOVER \(try|OFFER .* requesting|no offer|no ACK|NAK from|ACK: |renewing |rebinding |releasing |.* removed from )/;

const two = n => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ipSummary = p => `${p.src} → ${p.dst} ${p.proto === "icmp" ? `ICMP ${{0: "echo reply", 8: "echo request", 3: "destination unreachable", 11: "time exceeded"}[p.icmp.type] || "type " + p.icmp.type}` : p.proto === "tcp" ? `TCP ${p.tcp.sport}→${p.tcp.dport}` : p.proto === "udp" ? `UDP ${p.udp.sport}→${p.udp.dport}` : p.proto === "gre" ? (p.gre.inner ? `GRE carrying ${p.gre.inner.src} → ${p.gre.inner.dst}` : "GRE keepalive") : p.proto === "esp" ? `ESP SPI ${spiText(p.esp.spi)} sequence ${p.esp.seq}` : p.proto}, TTL ${p.ttl}`;

export class LogBus {
  constructor() {
    this.net = null; this.subs = new Map(); this.buffers = new Map(); this.debug = new Map(); this.counts = new Map(); this.seq = 0;
    this.lastRoot = new Map(); this.silent = 0;
  }
  attach(net) {
    if (this.net && this.net !== net) { this.buffers.clear(); this.counts.clear(); this.lastRoot.clear(); }
    this.net = net; net.logbus = this; return this;
  }
  detach() { if (this.net && this.net.logbus === this) this.net.logbus = null; this.net = null; }

  // ---- settings
  node(device) { return this.net?.spec?.nodes?.find(n => n.name === device); }
  settings(device) { return loggingOf(this.node(device)?.management); }
  /** Routers and switches log (hosts and servers keep to their own syslog service). */
  logs(device) { const k = this.net?.nodes.get(device)?.kind; return k === "router" || k === "switch"; }

  // ---- subscribers
  /** device "*" hears every device (a console that follows its session from one device to another). */
  listen(device, fn) {
    if (!this.subs.has(device)) this.subs.set(device, new Set());
    this.subs.get(device).add(fn);
    return () => this.subs.get(device)?.delete(fn);
  }

  // ---- debug switches (runtime state: not saved in the configuration, as on real gear)
  setDebug(device, flag, on) {
    const set = this.debug.get(device) || new Set();
    if (on) set.add(flag); else set.delete(flag);
    this.debug.set(device, set);
  }
  clearDebug(device) { this.debug.delete(device); }
  debugFlags(device) { return [...(this.debug.get(device) || [])]; }

  // ---- formatting
  stamp(device, t = this.net?.time ?? 0, debug = false) {
    const set = this.settings(device), mode = (debug && set.debugTimestamps) || set.timestamps;
    if (mode === "none") return "";
    const ms = Math.floor((t % 1) * 1000), s = Math.floor(t);
    if (mode === "datetime") {
      const node = this.net?.nodes.get(device), d = new Date(deviceTime(node?.l3 || node || {}, t));
      return `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2)} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}.${String(d.getUTCMilliseconds()).padStart(3, "0")}: `;
    }
    return `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}.${String(ms).padStart(3, "0")}: `;
  }
  /** One message as a console line. */
  format(msg) { return `${this.stamp(msg.device, msg.t, msg.debug)}${msg.debug ? msg.text : `%${msg.facility}-${msg.severity}-${msg.mnemonic}: ${msg.text}`}`; }

  // ---- producing messages
  /** A syslog-style event message from `device`. */
  emit(device, {facility, severity, mnemonic, text, debug = false}) {
    if (this.silent || !this.net || !this.logs(device)) return null;
    const msg = {seq: ++this.seq, t: this.net.time, device, facility, severity, mnemonic, text, debug};
    msg.line = this.format(msg);
    this._deliver(msg);
    return msg;
  }
  _deliver(msg) {
    const cfg = this.settings(msg.device);
    const count = this.counts.get(msg.device) || {all: 0, console: 0, buffered: 0, trap: 0}; this.counts.set(msg.device, count);
    count.all++;
    if (cfg.buffered && msg.severity <= cfg.buffered.level) {
      const buf = this.buffers.get(msg.device) || {lines: [], bytes: 0}; this.buffers.set(msg.device, buf);
      buf.lines.push(msg); buf.bytes += msg.line.length + 1; count.buffered++;
      while (buf.lines.length > 1 && buf.bytes > cfg.buffered.size) buf.bytes -= buf.lines.shift().line.length + 1;
    }
    msg.toConsole = cfg.console !== null && msg.severity <= cfg.console;
    if (msg.toConsole) count.console++;
    for (const fn of [...(this.subs.get(msg.device) || []), ...(this.subs.get("*") || [])]) fn(msg, cfg);
    if (!msg.debug && msg.severity <= cfg.trap && cfg.hosts.length) { count.trap++; this._toHosts(msg, cfg); }
  }
  /** `logging host`: the same message goes to each syslog server as a UDP datagram on port 514. */
  _toHosts(msg, cfg) {
    const node = this.net.node(msg.device), stack = node.l3 === null ? null : node.l3 || node;
    if (!stack) return;
    const src = sourceAddress(stack, stack.management?.loggingSource);
    const sev = ["emerg", "alert", "crit", "err", "warning", "notice", "info", "debug"][msg.severity];
    this.silent++;
    try {
      for (const dst of cfg.hosts) {
        const payload = syslogText(msg.device, msg.t, {message: `%${msg.facility}-${msg.severity}-${msg.mnemonic}: ${msg.text}`, tag: msg.facility, facility: "local7", severity: sev}, deviceOffset(stack));
        this.net._forDevice(stack, () => stack.sendIp({...(src ? {src} : {}), dst, ttl: 64, proto: "udp", udp: {sport: stack.nextPort++, dport: 514, payload}}));
      }
    } finally { this.silent--; }
  }
  history(device) { return (this.buffers.get(device)?.lines || []).slice(); }
  clearHistory(device) { this.buffers.delete(device); const c = this.counts.get(device); if (c) c.buffered = 0; }
  counters(device) { return {...(this.counts.get(device) || {all: 0, console: 0, buffered: 0, trap: 0})}; }

  // ---- hooks called by the engine (all of them are no-ops until a bus is attached)
  /** Network.log: classify the engine's trace into event messages and, where a debug switch is on, debug output. */
  onTrace(device, event, detail) {
    if (this.silent) return;
    const d = event === "dhcp" ? (DHCP_CLIENT.test(detail) ? "dhcp" : "dhcp-server") : event;
    this._debug(device, d, detail);
    this._event(device, event, detail);
  }
  _debug(device, event, detail) {
    const on = this.debug.get(device); if (!on || !on.size) return;
    for (const flag of FLAG_OF[event] || []) if (on.has(flag)) this._debugMsg(device, flag, detail);
  }
  _debugMsg(device, flag, text) {
    if (!this.logs(device)) return;
    this.emit(device, {facility: "DEBUG", severity: 7, mnemonic: flag, text: `${DEBUGS[flag].tag}: ${text}`, debug: true});
  }
  /** A packet a node sent or received (debug ip packet / debug ip icmp). dir: rcvd | sent | fwd | icmp-rx | icmp-tx */
  packet(node, dir, ifname, p) {
    const on = this.debug.get(node.name); if (!on || !on.size || this.silent) return;
    const name = node.name;
    if ((dir === "icmp-rx" || dir === "icmp-tx") && on.has("ip-icmp") && p.proto === "icmp")
      this._debugMsg(name, "ip-icmp", `${dir === "icmp-rx" ? "received" : "sent"} ${ipSummary(p)}${ifname ? ` ${dir === "icmp-rx" ? "on" : "via"} ${ifname}` : ""}`);
    if (["rcvd", "sent", "fwd"].includes(dir) && on.has("ip-packet"))
      this._debugMsg(name, "ip-packet", `${{rcvd: "received", sent: "sent", fwd: "forwarded"}[dir]} ${ipSummary(p)}${ifname ? ` ${dir === "rcvd" ? "on" : "via"} ${ifname}` : ""}`);
  }
  /** Network.setLink changed a cable's state. */
  linkState(link, was) {
    if (this.silent || was === link.up) return;
    for (const end of [link.a, link.b]) this._linkEnd(end, link);
  }
  _linkEnd(end, link) {
    const node = end.node, up = link.up !== false; if (!this.logs(node.name) || node.retired) return;
    const name = end.name, adminDown = node.kind === "switch" ? node.blocked?.has(name) : !!end.adminDown;
    const err = node.errdisabled?.get(name);
    if (!up && adminDown) {
      this.emit(node.name, {facility: "LINK", severity: 5, mnemonic: "CHANGED", text: `Interface ${name} is now administratively down`});
      this.emit(node.name, {facility: "LINEPROTO", severity: 5, mnemonic: "UPDOWN", text: `Line protocol on ${name} is now down`});
    } else if (!up && err) {
      this.emit(node.name, {facility: "LINK", severity: 3, mnemonic: "UPDOWN", text: `Interface ${name} is now down (err-disabled: ${err.cause})`});
      this.emit(node.name, {facility: "LINEPROTO", severity: 5, mnemonic: "UPDOWN", text: `Line protocol on ${name} is now down`});
    } else {
      this.emit(node.name, {facility: "LINK", severity: 3, mnemonic: "UPDOWN", text: `Interface ${name} is now ${up ? "up" : "down"}`});
      this.emit(node.name, {facility: "LINEPROTO", severity: 5, mnemonic: "UPDOWN", text: `Line protocol on ${name} is now ${up ? "up" : "down"}`});
    }
  }
  /** OSPF neighbour state change: a message when an adjacency reaches Full, leaves it, or the neighbour goes down. */
  ospfNeighbor(node, n, old, state, why = "") {
    if (state === "Down" && this.debug.get(node.name)?.has("ip-ospf-adj")) this._debugMsg(node.name, "ip-ospf-adj", `neighbor ${n.rid} (${n.ip}) on ${n.i.name}: ${old} → Down${why ? ` (${why})` : ""}`);
    if (state === "Full" || old === "Full" || state === "Down") {
      if (old === state) return;
      this.emit(node.name, {facility: "OSPF", severity: 5, mnemonic: "ADJCHG", text: `Neighbor ${n.rid} (${n.ip}) on ${n.i.name} went from ${old} to ${state}${why ? `: ${why}` : ""}`});
    }
  }
  /** RIP: a neighbour was heard for the first time, or went silent. */
  ripNeighbor(node, gw, up, ifname) {
    this.emit(node.name, {facility: "RIP", severity: 6, mnemonic: "NEIGHBOR", text: `Neighbor ${gw} on ${ifname} is now ${up ? "up (first update heard)" : "down (its routes timed out)"}`});
  }
  /** A new configuration is in place on `device` (the console says who changed it). */
  configured(device, by = "console") {
    this.emit(device, {facility: "SYS", severity: 5, mnemonic: "CONFIG_I", text: `Configured from ${by}`});
  }
  restarted(device, saved = true) { this.emit(device, {facility: "SYS", severity: 5, mnemonic: "RESTART", text: `System restarted with ${saved ? "the" : "no"} saved configuration`}); }

  // ---- classification of trace events into event messages
  _event(device, event, detail) {
    if (!this.logs(device)) return;
    let m;
    if (event === "acl-log") return void this.emit(device, {facility: "ACL", severity: 6, mnemonic: "MATCH", text: detail});
    if (event === "firewall-drop") return void this.emit(device, {facility: "FIREWALL", severity: 6, mnemonic: "DROP", text: detail});
    if (event === "ids-alert") return void this.emit(device, {facility: "IDS", severity: 4, mnemonic: /blocked for/.test(detail) ? "BLOCKED" : "ALERT", text: detail});
    if (event === "port-security") {
      const node = this.net.nodes.get(device), port = /on (\S+) \(/.exec(detail)?.[1], mode = /\((\w+)\)$/.exec(detail)?.[1] ?? "shutdown";
      const mac = /: (\S+) is not one/.exec(detail)?.[1] ?? "?";
      if (mode !== "protect") this.emit(device, {facility: "PORT_SECURITY", severity: mode === "shutdown" ? 2 : 5, mnemonic: "PSECURE_VIOLATION", text: `Security violation on ${port ?? "a port"} from ${mac}${mode === "shutdown" ? ": port is being shut down (err-disabled)" : ": frame dropped (restrict)"}`});
      void node; return;
    }
    if (event === "stp") {
      if ((m = /^port (\S+): (\w+) → (\w+)$/.exec(detail))) {
        this.emit(device, {facility: "SPANTREE", severity: 6, mnemonic: "PORTSTATE", text: `Port ${m[1]} moved from ${m[2]} to ${m[3]}`});
        this._rootCheck(device);
      } else if (/^topology change( \(|:| detected)/.test(detail) && !/over/.test(detail)) this.emit(device, {facility: "SPANTREE", severity: 5, mnemonic: "TOPOTRAP", text: "Topology change seen by this bridge"});
      else if (/root guard/.test(detail)) this.emit(device, {facility: "SPANTREE", severity: 2, mnemonic: "ROOTGUARD_BLOCK", text: detail});
      else if (/guarded port/.test(detail)) this.emit(device, {facility: "SPANTREE", severity: 2, mnemonic: "BLOCK_BPDUGUARD", text: detail});
      return;
    }
    if (event === "dhcp" && !DHCP_CLIENT.test(detail) && /no address available|not available|no pool/.test(detail))
      this.emit(device, {facility: "DHCPD", severity: 4, mnemonic: /no pool/.test(detail) ? "NOPOOL" : "CONFLICT", text: detail});
    if (event === "rip-timeout") this.emit(device, {facility: "RIP", severity: 6, mnemonic: "TIMEOUT", text: detail});
  }
  _rootCheck(device) {
    const sw = this.net.nodes.get(device), root = sw?.stp?.rootId && JSON.stringify(sw.stp.rootId);
    if (!root) return;
    const last = this.lastRoot.get(device); this.lastRoot.set(device, root);
    if (last && last !== root) this.emit(device, {facility: "SPANTREE", severity: 5, mnemonic: "ROOTCHANGE", text: `The root bridge is now ${sw.stp.isRoot() ? "this switch" : JSON.stringify(sw.stp.rootId).replace(/"/g, "")}`});
  }
  /** Port-security / err-disable bookkeeping the engine reports directly. */
  errdisabled(device, port, cause) { this.emit(device, {facility: "PM", severity: 4, mnemonic: "ERR_DISABLE", text: `${cause} error detected on ${port}: port is err-disabled`}); }
  errdisableRecovered(device, port, cause) { this.emit(device, {facility: "PM", severity: 4, mnemonic: "ERR_RECOVER", text: `Recovering ${port} from the ${cause} err-disable state`}); }
}
