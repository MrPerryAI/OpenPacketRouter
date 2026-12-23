// IPsec site-to-site VPNs of a router: IKEv1 (RFC 2409) and IKEv2 (RFC 7296) with pre-shared keys, and ESP (RFC 4303), written from the RFCs.
//
// THIS IS A TEACHING MODEL. NOTHING HERE IS ENCRYPTED OR AUTHENTICATED. The negotiation runs as real packets in the right order and ESP frames
// have the right sizes, but an ESP packet simply carries the inner packet as an object that the captures, inspector and debug output never
// read, and "proof of the pre-shared key" is a plain checksum that only tells whether two configured strings are equal. No key is derived, and
// no key or checksum is ever shown. Never treat any of it as protection.
//
// Traffic is chosen in two ways, as on real routers:
//   - a crypto map on an interface: a packet leaving it that the entry's access list permits goes into ESP; a packet arriving there in the clear
//     that should have been encrypted is dropped. NAT happens first, so a translated packet no longer matches the list;
//   - tunnel protection on a GRE tunnel (gre.js): every GRE packet of the tunnel goes into ESP.
// The first packet that needs a security association (SA) starts the negotiation and is dropped.
// An IPsec SA that carried traffic is replaced a minute before its lifetime ends. An unanswered quick mode or CREATE_CHILD_SA is repeated, then
// the IKE SA is given up. A silent peer is otherwise noticed only with dead peer detection (RFC 3706, `crypto isakmp keepalive`, IKEv2 `dpd`).
// The data plane (ESP sizes, tunnel and transport mode, the MTU) follows the Linux kernel's xfrm (validate/ipsec). The negotiation states and
// what each mismatch does follow the documented behaviour of real routers; they are not compared with equipment.
//
// Spec: a router's `crypto`
//   {isakmp: {policies: {"10": {encryption, hash, authentication, group, lifetime}}, keys: {"198.51.100.1" | "0.0.0.0": "text"}},
//    ikev2: {proposals: {NAME: {encryption, integrity, group}}, policies: {NAME: {proposals: [NAME]}},
//            keyrings: {NAME: {PEER: {address, key}}}, profiles: {NAME: {remote, keyring, authLocal, authRemote}}},
//    transformSets: {NAME: {encryption, integrity, mode}},
//    maps: {NAME: {"10": {peer, transformSet, acl, ikev2Profile}}}, bind: {eth1: NAME},
//    profiles: {NAME: {transformSet, ikev2Profile}}}              // IPsec profiles, for tunnels: {Tunnel0: {protection: NAME}}
// Not modeled: certificates, NAT traversal, PFS, anti-replay, IPv6, AH, DMVPN, static and dynamic virtual tunnel interfaces.

import {ipToInt, parseCidr, inSubnet} from "./addr.js";
import {fragment, ipLength, priority} from "./gre.js";

export const IKE_PORT = 500;
export const ENCRYPTION = {des: {block: 8, iv: 8}, "3des": {block: 8, iv: 8}, aes: {block: 16, iv: 16}, "aes-192": {block: 16, iv: 16}, "aes-256": {block: 16, iv: 16}};
export const INTEGRITY = {md5: 12, sha: 12, sha256: 16};   // bytes of the integrity value ESP appends
export const GROUPS = [1, 2, 5, 14, 19, 20];
const ISAKMP_DEFAULT = {encryption: "des", hash: "sha", authentication: "rsa-sig", group: 1, lifetime: 86400};
const IKEV2_DEFAULT = [{encryption: "aes-256", integrity: "sha256", group: 14}, {encryption: "aes", integrity: "sha", group: 5}];
const RETRY = 10, RETRIES = 3, FAILED_HOLD = 60, IPSEC_LIFETIME = 3600, MTU = 1500, REKEY_BEFORE = 60, DPD_TRIES = 5;
export const DPD_MODES = ["on-demand", "periodic"];
const SIZES = {main: [168, 128, 304, 304, 108, 92], quick: [188, 188, 60], info: [92], "sa-init": [376, 376], auth: [268, 236], child: [220, 204]};
export const transformText = t => `esp-${t.encryption === "aes-192" ? "aes 192" : t.encryption === "aes-256" ? "aes 256" : t.encryption}${t.integrity ? ` esp-${t.integrity}-hmac` : ""}`;

/** A checksum standing in for the keyed hashes of IKE: equal keys give equal values. Not cryptography (see the top of this file). */
function proof(key, salt) {
  let h = 0x811c9dc5;
  for (const c of `${key}|${salt}`) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}

/** Bytes of the ESP part of a packet: SPI and sequence number, IV, the padded data with its two-byte trailer, the integrity value. */
export function espLength(esp) {
  const data = ipLength(esp.inner) - (esp.mode === "transport" ? 20 : 0), block = Math.max(4, esp.block);
  return 8 + esp.iv + Math.ceil((data + 2) / block) * block + esp.icv;
}

const selector = text => text === undefined || text === null || text === "any" ? null : (c => ({net: c.net, mask: c.mask}))(parseCidr(text.includes("/") ? text : `${text}/32`));
const within = (inner, outer) => outer === null || (inner !== null && (inner.mask & outer.mask) >>> 0 === outer.mask >>> 0 && ((inner.net & outer.mask) >>> 0) === outer.net);
const contains = (sel, ip) => sel === null || inSubnet(ip, sel.net, sel.mask);
const bits = mask => { let n = 0; for (let m = mask >>> 0; m; m = (m << 1) >>> 0) n++; return n; };
const selText = s => s === null ? "0.0.0.0/0" : `${[24, 16, 8, 0].map(b => (s.net >>> b) & 255).join(".")}/${bits(s.mask)}`;
const proxyText = p => `${selText(p.src)} -> ${selText(p.dst)}${p.proto === "ip" ? "" : ` (${p.proto})`}`;
const mirrored = p => ({src: p.dst, dst: p.src, proto: p.proto});
/** Is the pair of addresses of packet `p` inside proxy `x` (read from the local side)? */
const inProxy = (x, p) => (x.proto === "ip" || x.proto === p.proto) && contains(x.src, p.src) && contains(x.dst, p.dst);
const multicast = ip => ip === "255.255.255.255" || (ipToInt(ip) >>> 28) === 14;

export class Ipsec {
  constructor(node, cfg) {
    this.node = node;
    this.cfg = cfg || {};
    this.ike = [];             // IKE SAs, established or being negotiated
    this.sas = [];             // IPsec SA pairs
    this.stats = new Map();    // "interface|peer|proxy" -> {encaps, decaps, sendErrors, recvErrors}
    this.counter = 0;
  }

  get net() { return this.node.net; }
  /** Does this router have anything to do with IKE? Without it, UDP port 500 is closed. */
  get enabled() { return Object.keys(this.cfg).length > 0; }
  log(event, text) { this.node.log(event, text); }
  syslog(severity, mnemonic, text) { this.net.logbus?.emit(this.node.name, {facility: "CRYPTO", severity, mnemonic, text}); }
  number() { return ++this.counter; }
  id() {   // a repeatable 32-bit number, different on every router
    return (parseInt(proof(this.node.name, this.number()), 16) | 0x100) >>> 0;
  }

  // ---- which traffic -------------------------------------------------------------------------------------------

  /** The usable entries of the crypto map on `ifname`, in order: {name, seq, peer, transformSet, acl, ikev2Profile}. */
  entries(ifname) {
    const name = this.cfg.bind?.[ifname], map = name && this.cfg.maps?.[name];
    return Object.entries(map || {}).sort((a, b) => a[0] - b[0]).map(([seq, e]) => ({name, seq: +seq, ...e}))
      .filter(e => e.peer && e.acl && this.cfg.transformSets?.[e.transformSet]);
  }

  /** The permit and deny rules of a crypto access list, parsed (acl.js). */
  rules(name) { return (this.node.acl?.lists[name] || []).map((r, i) => ({r, i})).filter(x => x.r); }

  /** The first rule of list `name` that matches the packet, or null. `count` adds to its match counter. */
  match(name, p, count) {
    const hit = this.rules(name).find(({r}) => this.node.acl.matches(r, p));
    if (hit && count) hit.r.hits++;
    return hit ? hit.r : null;
  }

  counters(iface, peer, proxy) {
    const key = `${iface}|${peer}|${proxyText(proxy)}`;
    let s = this.stats.get(key);
    if (!s) this.stats.set(key, s = {encaps: 0, decaps: 0, sendErrors: 0, recvErrors: 0});
    return s;
  }

  /** Drop the IPsec SAs whose lifetime is over. */
  expire() { this.sas = this.sas.filter(s => this.net.time - s.created < IPSEC_LIFETIME); }

  sa(iface, peer, local, proxy) {
    this.expire();
    return this.sas.findLast(s => s.iface === iface && s.peer === peer && s.local === local && proxyText(s.proxy) === proxyText(proxy));
  }

  /** A packet is about to leave on route `r`. True when a crypto map takes it (encrypted now, or dropped while the SA is negotiated). */
  outbound(r, p) {
    if (!this.cfg.bind?.[r.iface] || p.proto === "esp" || multicast(p.dst) || (p.proto === "udp" && p.udp.dport === IKE_PORT)) return false;
    for (const e of this.entries(r.iface)) {
      const rule = this.match(e.acl, p, true);
      if (!rule || !rule.permit) continue;   // a deny line leaves the packet out of this entry
      const local = this.node.ifaces[r.iface].ip;
      this.protect({iface: r.iface, local, peer: e.peer, proxy: {src: rule.src, dst: rule.dst, proto: rule.proto}, entry: e, transformSet: e.transformSet, ikev2Profile: e.ikev2Profile}, p);
      return true;
    }
    return false;
  }

  /** A GRE packet of a protected tunnel (gre.js): always into ESP. */
  tunnel(ifname, profile, p) {
    const want = this.tunnelWant(ifname, profile, p.src, p.dst);
    if (!want) return this.log("ipsec", `${ifname}: IPsec profile ${profile} has no usable transform set, so the packet is dropped`);
    this.protect(want, p);
  }

  tunnelWant(ifname, profile, local, peer) {
    const c = this.cfg.profiles?.[profile];
    if (!c || !this.cfg.transformSets?.[c.transformSet]) return null;
    return {iface: ifname, local, peer, proxy: {src: selector(local), dst: selector(peer), proto: "gre"}, profile, transformSet: c.transformSet, ikev2Profile: c.ikev2Profile};
  }

  /** Is this packet, arriving in the clear on `ifname`, allowed? False when a crypto map entry says it should have come encrypted. */
  admit(ifname, p) {
    if (!this.cfg.bind?.[ifname] || p.proto === "esp" || multicast(p.dst) || (p.proto === "udp" && p.udp.dport === IKE_PORT)) return true;
    const port = x => x && {...x, sport: x.dport, dport: x.sport};
    const swapped = {...p, src: p.dst, dst: p.src, tcp: port(p.tcp), udp: port(p.udp)};
    for (const e of this.entries(ifname)) {
      const rule = this.match(e.acl, swapped, false);
      if (!rule || !rule.permit) continue;
      this.counters(ifname, e.peer, {src: rule.src, dst: rule.dst, proto: rule.proto}).recvErrors++;
      this.log("ipsec", `dropped ${p.src} → ${p.dst} on ${ifname}: it was not encrypted, and crypto map ${e.name} ${e.seq} says it should be`);
      this.syslog(4, "RECVD_PKT_NOT_IPSEC", `A packet from ${p.src} to ${p.dst} arrived on ${ifname} without IPsec and was dropped`);
      return false;
    }
    return true;
  }

  // ---- ESP -------------------------------------------------------------------------------------------------------

  protect(want, p) {
    const sa = this.sa(want.iface, want.peer, want.local, want.proxy);
    if (sa) return this.encapsulate(sa, p);
    this.counters(want.iface, want.peer, want.proxy).sendErrors++;
    this.log("ipsec", `no security association yet for ${proxyText(want.proxy)} to ${want.peer}: ${p.src} → ${p.dst} is dropped`);
    this.initiate(want);
  }

  /** The largest packet that still fits the 1500-byte MTU once it is inside ESP. */
  mtu(sa) {
    const block = Math.max(4, ENCRYPTION[sa.transform.encryption]?.block ?? 4), iv = ENCRYPTION[sa.transform.encryption]?.iv ?? 0;
    const data = Math.floor((MTU - 20 - 8 - iv - (INTEGRITY[sa.transform.integrity] ?? 0)) / block) * block - 2;
    return data + (sa.mode === "transport" ? 20 : 0);
  }

  encapsulate(sa, p) {
    const mtu = this.mtu(sa);
    if (ipLength(p) > mtu) {
      if (p.df) {
        this.log("drop", `${p.src} → ${p.dst}: ${ipLength(p)} bytes do not fit the ${mtu} bytes IPsec can carry and the packet may not be fragmented`);
        return this.node.icmpError(p, 3, 4, null, {mtu});
      }
      for (const f of fragment(p, mtu, this.net._fragId = (this.net._fragId || 0) + 1)) this.encapsulate(sa, f);
      return;
    }
    const stats = this.counters(sa.iface, sa.peer, sa.proxy);
    stats.encaps++;
    sa.used = true;
    const ike = this.established(sa.version, sa.local, sa.peer), dpd = ike && this.dpdOf(ike);
    if (dpd && dpd.mode !== "periodic" && this.net.time - ike.heard >= dpd.interval) this.probe(ike, dpd);
    const enc = ENCRYPTION[sa.transform.encryption] || {block: 4, iv: 0};
    this.log("esp", `${p.src} → ${p.dst} is encrypted into ESP to ${sa.peer} (SPI ${spiText(sa.spiOut)})`);
    // transport mode keeps the original IP header, so its TTL too (validate/ipsec); tunnel mode writes a new one
    this.node.sendIp({src: sa.local, dst: sa.peer, ttl: sa.mode === "transport" ? p.ttl : 64, ...priority(p), proto: "esp", ...(p.df ? {df: true} : {}),
      esp: {spi: sa.spiOut, seq: ++sa.seq, mode: sa.mode, block: enc.block, iv: enc.iv, icv: INTEGRITY[sa.transform.integrity] ?? 0, inner: p}});
  }

  /** An ESP packet addressed to this router. */
  receive(ifname, p) {
    const e = p.esp, sa = this.sas.find(s => s.spiIn === e.spi && s.peer === p.src && s.local === p.dst);
    if (!sa) {
      this.log("ipsec", `ESP from ${p.src} with SPI ${spiText(e.spi)}: no security association has it, so it is dropped`);
      this.syslog(4, "RECVD_PKT_INV_SPI", `ESP from ${p.src} with unknown SPI ${spiText(e.spi)} was dropped`);
      return;
    }
    const stats = this.counters(sa.iface, sa.peer, sa.proxy), inner = e.inner;
    if (!inProxy(mirrored(sa.proxy), inner) && !inner.frag) {
      stats.recvErrors++;
      return this.log("ipsec", `dropped ${inner.src} → ${inner.dst}: it is not part of the traffic this security association was agreed for`);
    }
    stats.decaps++;
    sa.used = true;
    this.heard(sa.version, sa.local, sa.peer);
    this.log("esp", `ESP from ${p.src} (SPI ${spiText(e.spi)}) is decrypted: ${inner.src} → ${inner.dst}`);
    this.node.onIp(ifname, inner, true);
  }

  // ---- negotiation -----------------------------------------------------------------------------------------------

  sendIke(sa, exchange, message, body = {}) {
    // msgid: the message ID of the header, which is read even on an encrypted message
    const ike = {version: sa.version, exchange, message, ...(body.id !== undefined && (exchange === "quick" || exchange === "child") ? {msgid: body.id} : {}), ispi: sa.ispi, ...(sa.rspi ? {rspi: sa.rspi} : {}), ...body};
    const size = SIZES[exchange]?.[message - 1] ?? 92;
    const p = {src: sa.local, dst: sa.peer, ttl: 64, proto: "udp", udp: {sport: IKE_PORT, dport: IKE_PORT, size, payload: {ike}}};
    this.log(sa.version === 2 ? "ikev2" : "isakmp", `sent ${ikeName(ike)} to ${sa.peer}`);
    this.node.sendIp(p);
    return p;
  }

  /** Send a message that expects an answer, and send it again every 10 seconds until something else is sent or the SA is done. */
  ask(sa, exchange, message, body) {
    const p = this.sendIke(sa, exchange, message, body), step = sa.step = (sa.step || 0) + 1;
    let tries = 0;
    const again = () => {
      if (sa.step !== step || !this.ike.includes(sa)) return;
      if (++tries > RETRIES) return this.fail(sa, `no answer from ${sa.peer} after ${RETRIES} retransmissions`);
      this.log(sa.version === 2 ? "ikev2" : "isakmp", `no answer yet: retransmitting to ${sa.peer} (${tries} of ${RETRIES})`);
      this.node.sendIp(p);
      this.net._after(RETRY, again, true);
    };
    this.net._after(RETRY, again, true);
  }

  /** The negotiation is over: the SA stays listed as dead for a minute, then goes. */
  fail(sa, why) {
    if (!this.ike.includes(sa)) return;
    sa.step = (sa.step || 0) + 1;
    sa.failed = true; sa.state = sa.version === 2 ? "DELETE" : "MM_NO_STATE"; sa.queue = [];
    this.log(sa.version === 2 ? "ikev2" : "isakmp", `negotiation with ${sa.peer} failed: ${why}`);
    this.syslog(4, "IKE_FAILED", `IKE${sa.version === 2 ? "v2" : ""} negotiation with ${sa.peer} failed: ${why}`);
    this.net._after(FAILED_HOLD, () => { this.ike = this.ike.filter(x => x !== sa); }, true);
  }

  newSa(version, local, peer, initiator) {
    this.ike = this.ike.filter(x => !(x.failed && x.peer === peer && x.local === local && x.version === version));
    const sa = {version, local, peer, initiator, state: version === 2 ? "IN-NEG" : "MM_NO_STATE", connId: 1000 + this.number(), created: this.net.time, queue: [], children: new Map()};
    this.ike.push(sa);
    return sa;
  }

  established(version, local, peer) { return this.ike.find(x => x.up && x.version === version && x.local === local && x.peer === peer && this.net.time - x.created < x.lifetime); }

  initiate(want) {
    const version = want.ikev2Profile ? 2 : 1, {local, peer} = want;
    const up = this.established(version, local, peer);
    if (up) return version === 2 ? this.createChild(up, want) : this.quick(up, want);
    const pending = this.ike.find(x => x.version === version && x.local === local && x.peer === peer && !x.up && !x.failed);
    if (pending) {
      if (!pending.queue.some(w => w.iface === want.iface && proxyText(w.proxy) === proxyText(want.proxy))) pending.queue.push(want);
      return;
    }
    const sa = this.newSa(version, local, peer, true);
    sa.queue.push(want);
    sa.ispi = this.id();
    if (version === 1) return this.ask(sa, "main", 1, {proposals: this.isakmpPolicies()});
    const profile = this.cfg.ikev2?.profiles?.[want.ikev2Profile];
    sa.profile = want.ikev2Profile;
    if (!profile) return this.fail(sa, `IKEv2 profile ${want.ikev2Profile} does not exist`);
    this.ask(sa, "sa-init", 1, {proposals: this.ikev2Proposals()});
  }

  isakmpPolicies() {
    return Object.entries(this.cfg.isakmp?.policies || {}).sort((a, b) => a[0] - b[0]).map(([priority, p]) => ({priority: +priority, ...ISAKMP_DEFAULT, ...p}));
  }

  ikev2Proposals() {
    const k = this.cfg.ikev2 || {}, named = Object.values(k.policies || {}).flatMap(p => p.proposals || []).map(n => k.proposals?.[n]).filter(x => x?.encryption && x.integrity && x.group);
    return Object.keys(k.policies || {}).length ? named : IKEV2_DEFAULT;
  }

  /** The pre-shared key IKEv1 uses with this peer. */
  isakmpKey(peer) { const keys = this.cfg.isakmp?.keys || {}; return keys[peer] ?? keys["0.0.0.0"]; }
  ikev2Key(profile, peer) {
    const ring = this.cfg.ikev2?.keyrings?.[this.cfg.ikev2?.profiles?.[profile]?.keyring] || {};
    return Object.values(ring).find(x => x.address === peer)?.key;
  }

  /** Is there a map or protected tunnel that would accept a connection at this local address from this peer? */
  ifaceAt(address) { return Object.values(this.node.ifaces).find(i => !i.tunnel && i.ip === address)?.name; }

  /** A packet on UDP port 500. */
  ikeInput(ifname, p) {
    const m = p.udp.payload.ike, tag = m.version === 2 ? "ikev2" : "isakmp";
    this.log(tag, `received ${ikeName(m)} from ${p.src}`);
    let sa = this.ike.find(x => x.version === m.version && x.peer === p.src && x.local === p.dst && x.ispi === m.ispi);
    const first = !m.reply && (m.exchange === "main" || m.exchange === "sa-init") && m.message === 1;
    if (first && !sa) { sa = this.newSa(m.version, p.dst, p.src, false); sa.ispi = m.ispi; sa.rspi = this.id(); }
    if (!sa) return this.log(tag, `nothing here matches this message from ${p.src}: ignored`);
    sa.heard = this.net.time;
    if (m.rspi) sa.rspi = m.rspi;
    if (m.exchange === "info") return this.info(sa, m);
    if (sa.failed) return;
    if (m.version === 2) return this.ikev2(sa, m);
    if (m.exchange === "main") return this.main(sa, m);
    if (m.exchange === "quick") return this.quickInput(sa, m);
  }

  notify(sa, notify, body = {}) { this.sendIke(sa, "info", 1, {notify, ...body, ...(sa.up ? {encrypted: true} : {})}); }

  info(sa, m) {
    const tag = sa.version === 2 ? "ikev2" : "isakmp";
    if (m.notify === "R-U-THERE") return sa.up ? this.notify(sa, "R-U-THERE-ACK") : undefined;
    if (m.notify === "R-U-THERE-ACK") return;
    if (m.notify === "delete") {
      if (!sa.up) { sa.step = (sa.step || 0) + 1; this.ike = this.ike.filter(x => x !== sa); return this.log(tag, `${sa.peer} gave up the negotiation`); }
      if (m.ike) {
        this.ike = this.ike.filter(x => x !== sa);
        if (sa.version === 2) this.forgetSas(sa);   // the child associations go with the IKE one (RFC 7296)
        return this.log(tag, `${sa.peer} deleted the ${sa.version === 2 ? "IKEv2" : "ISAKMP"} security association`);
      }
      this.sas = this.sas.filter(s => !(s.peer === sa.peer && s.local === sa.local && m.spis.includes(s.spiOut)));
      return this.log("ipsec", `${sa.peer} deleted its security association`);
    }
    if (m.notify === "NO_PROPOSAL_CHOSEN" && !sa.up) return this.fail(sa, `${sa.peer} accepted none of the proposals (NO_PROPOSAL_CHOSEN)`);
    this.log(tag, `${sa.peer} refused: ${m.notify}${m.reason ? ` (${m.reason})` : ""}`);
    this.log("ipsec", `${sa.peer} refused the IPsec security association: ${m.notify}`);
    sa.children.clear(); sa.step = (sa.step || 0) + 1;
  }

  // IKEv1 main mode: policy, key exchange, identity (encrypted with keys made from the pre-shared key).
  main(sa, m) {
    if (!sa.initiator) {
      if (m.message === 1) {
        const mine = this.isakmpPolicies(), usable = this.isakmpKey(sa.peer) !== undefined;
        const chosen = mine.find(a => a.authentication === "pre-share" && usable &&
          m.proposals.some(b => ["encryption", "hash", "authentication", "group"].every(k => a[k] === b[k])));
        if (!chosen) {
          const why = !mine.length ? "no ISAKMP policy is configured here" : !usable ? `no ISAKMP policy can be used: there is no pre-shared key for ${sa.peer}` :
            "no ISAKMP policy here matches the peer's (encryption, hash, authentication and group must all be the same)";
          this.notify(sa, "NO_PROPOSAL_CHOSEN");
          return this.fail(sa, why);
        }
        const offered = m.proposals.find(b => ["encryption", "hash", "authentication", "group"].every(k => chosen[k] === b[k]));
        sa.policy = chosen; sa.lifetime = Math.min(chosen.lifetime, offered.lifetime); sa.state = "MM_SA_SETUP";
        this.log("isakmp", `policy ${chosen.priority} matches the peer's proposal`);
        return this.sendIke(sa, "main", 2, {chosen});
      }
      if (m.message === 3) { sa.state = "MM_KEY_EXCH"; return this.sendIke(sa, "main", 4, {group: sa.policy.group}); }
      if (m.message === 5) {
        const key = this.isakmpKey(sa.peer);
        if (m.auth !== proof(key, sa.ispi)) {
          this.log("isakmp", `cannot read the encrypted message from ${sa.peer}: the pre-shared keys are not the same`);
          return this.syslog(4, "IKE_BAD_MESSAGE", `An IKE message from ${sa.peer} could not be read. Check the pre-shared key on both routers`);
        }
        this.up(sa);
        return this.sendIke(sa, "main", 6, {encrypted: true, auth: proof(key, sa.ispi)});
      }
      return;
    }
    if (m.message === 2) {
      if (this.isakmpKey(sa.peer) === undefined) return this.fail(sa, `there is no pre-shared key for ${sa.peer}`);
      sa.policy = m.chosen; sa.lifetime = m.chosen.lifetime; sa.state = "MM_SA_SETUP";
      return this.ask(sa, "main", 3, {group: m.chosen.group});
    }
    if (m.message === 4) { sa.state = "MM_KEY_EXCH"; return this.ask(sa, "main", 5, {encrypted: true, auth: proof(this.isakmpKey(sa.peer), sa.ispi)}); }
    if (m.message === 6) {
      this.up(sa);
      for (const want of sa.queue.splice(0)) this.quick(sa, want);
    }
  }

  up(sa) {
    sa.up = true; sa.step = (sa.step || 0) + 1;
    sa.state = sa.version === 2 ? "READY" : "QM_IDLE";
    sa.lifetime ||= 86400;
    sa.heard = this.net.time;
    this.watch(sa);
    // two routers that start at the same moment end up with two SAs, as real ones do; only older ones are replaced
    this.ike = this.ike.filter(x => x === sa || !(x.peer === sa.peer && x.local === sa.local && x.version === sa.version && x.created < sa.created - RETRY));
    this.log(sa.version === 2 ? "ikev2" : "isakmp", `the ${sa.version === 2 ? "IKEv2" : "ISAKMP"} security association with ${sa.peer} is up`);
  }

  /** What the initiator offers for one child SA. */
  offer(sa, want) {
    const id = this.number(), spi = this.id();
    sa.children.set(id, {want, spi});
    return {id, spi, transform: this.cfg.transformSets[want.transformSet], proxy: want.proxy, encrypted: true};
  }

  quick(sa, want) {
    if (this.asked(sa, want)) return;
    const body = this.offer(sa, want);
    this.log("ipsec", `asking ${sa.peer} for a security association for ${proxyText(want.proxy)}`);
    this.askChild(sa, "quick", body);
  }

  /** Is a request for this traffic already waiting for its answer? */
  asked(sa, want) { return [...sa.children.values()].some(c => c.want.iface === want.iface && proxyText(c.want.proxy) === proxyText(want.proxy)); }

  /** Quick mode or CREATE_CHILD_SA: send, send again while there is no answer, then give the IKE association up as gone. */
  askChild(sa, exchange, body) {
    this.retryChild(sa, body.id, this.sendIke(sa, exchange, 1, body));
  }

  retryChild(sa, key, p) {
    const pending = sa.children.get(key);
    let tries = 0;
    const again = () => {
      if (!this.ike.includes(sa) || sa.children.get(key) !== pending) return;
      if (++tries > RETRIES) {
        // The initiator installs before sending Quick Mode message 3. Deleting
        // IKEv1 alone leaves that IPsec association usable until it expires.
        if (sa.version === 1 && String(key).startsWith("r")) {
          this.notify(sa, "delete", {spis: [pending.spiIn]});
          this.notify(sa, "delete", {ike: true, spis: []});
        }
        return this.lost(sa, `no answer from ${sa.peer} after ${RETRIES} retransmissions`);
      }
      this.log(sa.version === 2 ? "ikev2" : "isakmp", `no answer yet: retransmitting to ${sa.peer} (${tries} of ${RETRIES})`);
      this.node.sendIp(p);
      this.net._after(RETRY, again, true);
    };
    this.net._after(RETRY, again, true);
  }

  /** The peer no longer answers on this IKE association: forget it and, unless a newer one is up, what was agreed with that peer. */
  lost(sa, why) {
    if (!this.ike.includes(sa)) return;
    this.ike = this.ike.filter(x => x !== sa);
    if (!this.established(sa.version, sa.local, sa.peer)) this.forgetSas(sa);
    this.log(sa.version === 2 ? "ikev2" : "isakmp", `the security association with ${sa.peer} is given up: ${why}`);
    this.syslog(4, "PEER_LOST", `${sa.peer} does not answer: its security associations are deleted`);
  }

  forgetSas(ike) { this.sas = this.sas.filter(s => !(s.peer === ike.peer && s.local === ike.local && s.version === ike.version)); }

  // Dead peer detection (RFC 3706; an empty INFORMATIONAL exchange in IKEv2). On demand: ask when traffic goes to a peer not heard from
  // for the interval. Periodic: ask whenever it has been silent that long.
  dpdOf(sa) {
    if (sa.version === 2) return this.cfg.ikev2?.profiles?.[sa.profile]?.dpd ?? null;
    const k = this.cfg.isakmp?.keepalive;
    return k ? {interval: k.seconds, retry: k.retry ?? 2, mode: k.periodic ? "periodic" : "on-demand"} : null;
  }

  heard(version, local, peer) { for (const x of this.ike) if (x.version === version && x.local === local && x.peer === peer) x.heard = this.net.time; }

  probe(sa, dpd) {
    if (sa.probing) return;
    sa.probing = true;
    const since = this.net.time;
    let tries = 0;
    const ask = () => {
      if (!this.ike.includes(sa)) return;
      if (sa.heard > since) { sa.probing = false; return; }
      if (tries++ >= DPD_TRIES) return this.lost(sa, `no answer to ${DPD_TRIES} dead peer detection messages`);
      this.notify(sa, "R-U-THERE");
      this.net._after(dpd.retry, ask, true);
    };
    ask();
  }

  /** Periodic detection on an established association; started again when the settings change. */
  watch(sa) {
    const run = sa.watch = (sa.watch || 0) + 1, dpd = this.dpdOf(sa);
    if (dpd?.mode !== "periodic") return;
    const tick = () => {
      if (sa.watch !== run || !this.ike.includes(sa)) return;
      if (this.net.time - sa.heard >= dpd.interval - 0.5) this.probe(sa, dpd);
      this.net._after(dpd.interval, tick, true);
    };
    this.net._after(dpd.interval, tick, true);
  }

  quickInput(sa, m) {
    if (!sa.up) return;
    if (m.message === 1) {
      const sent = sa.children.get(`r${m.id}`);
      if (sent) return this.sendIke(sa, "quick", 2, {id: m.id, spi: sent.spiIn, encrypted: true});   // a retransmission
      const answer = this.accept(sa, m);
      if (answer.refused) return this.notify(sa, answer.refused, {reason: answer.reason});
      sa.children.set(`r${m.id}`, answer);
      return this.retryChild(sa, `r${m.id}`, this.sendIke(sa, "quick", 2, {id: m.id, spi: answer.spiIn, encrypted: true}));
    }
    if (m.message === 2) {
      const child = sa.children.get(m.id);
      if (child) {
        sa.children.delete(m.id);
        this.install(sa, child, m.spi);
        // A repeat of message 2 needs another acknowledgement, never a second install.
        sa.acks ??= new Map();
        sa.acks.set(m.id, m.spi);
        this.net._after(RETRY * (RETRIES + 1), () => sa.acks.delete(m.id), true);
      } else if (!sa.acks?.has(m.id) || sa.acks.get(m.id) !== m.spi) return;
      return this.sendIke(sa, "quick", 3, {id: m.id, encrypted: true});
    }
    if (m.message === 3) {
      const child = sa.children.get(`r${m.id}`); if (!child) return;
      sa.children.delete(`r${m.id}`);
      this.addSa(sa, child);
    }
  }

  /** The responder's side of a proposal: find the map entry or tunnel it belongs to and check the transform set and the traffic. */
  accept(sa, m) {
    const theirs = m.proxy, proxy = mirrored(theirs), candidates = [];
    const iface = this.ifaceAt(sa.local);
    for (const e of this.entries(iface)) if (e.peer === sa.peer) candidates.push({want: {iface, local: sa.local, peer: sa.peer, entry: e, transformSet: e.transformSet}, map: e});
    if (theirs.proto === "gre") for (const t of Object.values(this.node.ifaces)) {
      const cfg = t.tunnel?.cfg;
      if (cfg?.protection && cfg.destination === sa.peer && this.node.tunnels.sourceAddress(cfg) === sa.local) {
        const want = this.tunnelWant(t.name, cfg.protection, sa.local, sa.peer);
        if (want) candidates.push({want});
      }
    }
    const refuse = (refused, reason) => { this.log("ipsec", `refusing ${sa.peer}'s request for ${proxyText(theirs)}: ${reason}`); return {refused, reason}; };
    if (!candidates.length) return refuse("NO_PROPOSAL_CHOSEN", iface && this.cfg.bind?.[iface] ? `no crypto map entry here has ${sa.peer} as its peer` : `there is no crypto map on the interface with address ${sa.local}`);
    const covering = candidates.filter(c => !c.map || this.rules(c.map.acl).some(({r}) => r.permit && (r.proto === "ip" || r.proto === proxy.proto) && within(proxy.src, r.src) && within(proxy.dst, r.dst)));
    if (!covering.length) return refuse("INVALID_ID_INFORMATION", `the access lists do not mirror each other: nothing in ${candidates.map(c => c.map.acl).join(", ")} permits ${proxyText(proxy)}`);
    const same = c => { const t = this.cfg.transformSets[c.want.transformSet]; return ["encryption", "integrity"].every(k => (t[k] ?? null) === (m.transform[k] ?? null)) && (t.mode || "tunnel") === (m.transform.mode || "tunnel"); };
    const hit = covering.find(same);
    if (!hit) return refuse("NO_PROPOSAL_CHOSEN", `no transform set here matches the peer's (${transformText(m.transform)}, ${m.transform.mode || "tunnel"} mode)`);
    return {want: {...hit.want, proxy}, spiIn: this.id(), spiOut: m.spi, transform: m.transform};
  }

  /** The initiator got the answer: install both directions. */
  install(sa, child, spiOut) {
    const pair = this.addSa(sa, {want: child.want, spiIn: child.spi, spiOut, transform: this.cfg.transformSets[child.want.transformSet]});
    if (pair) this.net._after(IPSEC_LIFETIME - REKEY_BEFORE, () => this.rekey(pair, child.want), true);
  }

  /** Shortly before an association that carried traffic ends, the side that asked for it asks for the next one, so nothing is lost. */
  rekey(pair, want) {
    const newest = this.sas.findLast(s => s.iface === pair.iface && s.peer === pair.peer && proxyText(s.proxy) === proxyText(pair.proxy));
    if (newest === pair && pair.used) this.initiate(want);
  }

  addSa(ike, {want, spiIn, spiOut, transform}) {
    if (!transform) return;
    const proxy = want.proxy, host = (s, ip) => s && bits(s.mask) === 32 && s.net === ipToInt(ip);
    // transport mode needs the traffic to be between the two routers themselves; otherwise tunnel mode is used
    const mode = transform.mode === "transport" && host(proxy.src, ike.local) && host(proxy.dst, ike.peer) ? "transport" : "tunnel";
    // the previous pair for this traffic stays for receiving (both ends may have negotiated at once); the newest one sends
    const older = this.sas.filter(s => s.iface === want.iface && s.peer === ike.peer && proxyText(s.proxy) === proxyText(proxy)).slice(0, -1);
    this.sas = this.sas.filter(s => !older.includes(s));
    const pair = {iface: want.iface, local: ike.local, peer: ike.peer, proxy, spiIn, spiOut, transform: {...transform}, mode, seq: 0, created: this.net.time, version: ike.version, entry: want.entry, profile: want.profile};
    this.sas.push(pair);
    this.counters(want.iface, ike.peer, proxy);
    this.log("ipsec", `IPsec security associations with ${ike.peer} are up for ${proxyText(proxy)} (${transformText(transform)}, ${mode} mode)`);
    this.syslog(5, "SESSION_STATUS", `IPsec is up with ${ike.peer} on ${want.iface}`);
    return pair;
  }

  // IKEv2: IKE_SA_INIT (algorithms and key exchange), then IKE_AUTH (identity and the first child SA), CREATE_CHILD_SA for more.
  ikev2(sa, m) {
    const same = (a, b) => ["encryption", "integrity", "group"].every(k => a[k] === b[k]);
    if (m.exchange === "sa-init") {
      if (!sa.initiator) {
        const chosen = this.ikev2Proposals().find(a => m.proposals.some(b => same(a, b)));
        if (!chosen) { this.notify(sa, "NO_PROPOSAL_CHOSEN", {reply: true}); return this.fail(sa, "no IKEv2 proposal here matches the peer's"); }
        return this.sendIke(sa, "sa-init", 2, {chosen, reply: true});
      }
      const want = sa.queue.shift(), key = this.ikev2Key(sa.profile, sa.peer);
      if (!want) return;
      if (key === undefined) return this.fail(sa, `the keyring of profile ${sa.profile} has no pre-shared key for ${sa.peer}`);
      return this.ask(sa, "auth", 1, {...this.offer(sa, want), auth: proof(key, sa.ispi)});
    }
    if (m.exchange === "auth" && !sa.initiator) {
      const profile = Object.entries(this.cfg.ikev2?.profiles || {}).find(([, p]) => p.remote === sa.peer);
      const key = profile && this.ikev2Key(profile[0], sa.peer);
      if (!profile || key === undefined || !profile[1].authLocal || !profile[1].authRemote || m.auth !== proof(key, sa.ispi)) {
        const why = !profile ? `no IKEv2 profile here matches ${sa.peer}` : !profile[1].authLocal || !profile[1].authRemote ? `profile ${profile[0]} does not say how to authenticate` :
          key === undefined ? `the keyring of profile ${profile[0]} has no key for ${sa.peer}` : "the pre-shared keys are not the same";
        this.sendIke(sa, "auth", 2, {notify: "AUTHENTICATION_FAILED", reply: true, encrypted: true});
        return this.fail(sa, `authentication failed: ${why}`);
      }
      sa.profile = profile[0];
      this.up(sa);
      const answer = this.accept(sa, m);
      if (answer.refused) return this.sendIke(sa, "auth", 2, {auth: proof(key, sa.ispi), id: m.id, notify: answer.refused, reply: true, encrypted: true});
      this.addSa(sa, answer);
      return this.sendIke(sa, "auth", 2, {auth: proof(key, sa.ispi), id: m.id, spi: answer.spiIn, reply: true, encrypted: true});
    }
    if (m.exchange === "auth") {
      if (m.notify === "AUTHENTICATION_FAILED") return this.fail(sa, "authentication failed: the peer did not accept this router's identity or key");
      if (m.auth !== proof(this.ikev2Key(sa.profile, sa.peer), sa.ispi)) return this.fail(sa, "authentication failed: the peer's key is not the same");
      this.up(sa);
      this.childAnswer(sa, m);
      for (const want of sa.queue.splice(0)) this.createChild(sa, want);
      return;
    }
    if (m.exchange === "child") {
      if (m.reply) return this.childAnswer(sa, m);
      const sent = (sa.answered ||= new Map()).get(m.id);
      if (sent) return this.sendIke(sa, "child", 2, sent);   // a retransmission
      const answer = this.accept(sa, m);
      if (answer.refused) return this.sendIke(sa, "child", 2, {id: m.id, notify: answer.refused, reply: true, encrypted: true});
      this.addSa(sa, answer);
      const reply = {id: m.id, spi: answer.spiIn, reply: true, encrypted: true};
      sa.answered.set(m.id, reply);
      return this.sendIke(sa, "child", 2, reply);
    }
  }

  createChild(sa, want) {
    if (this.asked(sa, want)) return;
    this.askChild(sa, "child", this.offer(sa, want));
  }

  childAnswer(sa, m) {
    const child = sa.children.get(m.id); if (!child) return;
    sa.children.delete(m.id);
    if (m.notify) return this.log("ipsec", `${sa.peer} refused the IPsec security association: ${m.notify}`);
    this.install(sa, child, m.spi);
  }

  // ---- clearing and changing -------------------------------------------------------------------------------------

  /** Delete IPsec SAs that `gone` picks, and tell each peer. */
  drop(gone) {
    const dead = this.sas.filter(gone);
    this.sas = this.sas.filter(s => !dead.includes(s));
    for (const peer of new Set(dead.map(s => s.peer))) {
      const mine = dead.filter(s => s.peer === peer), ike = this.ike.find(x => x.up && x.peer === peer && x.local === mine[0].local);
      if (ike) this.notify(ike, "delete", {spis: mine.map(s => s.spiIn), encrypted: true});
    }
    return dead.length;
  }

  clearSas(peer) { return this.drop(s => !peer || s.peer === peer); }
  clearIke(version) {
    const gone = this.ike.filter(x => x.version === version);
    for (const sa of gone) if (!sa.failed) {
      this.notify(sa, "delete", {ike: true, spis: []});
      if (version === 2) this.forgetSas(sa);
    }
    this.ike = this.ike.filter(x => !gone.includes(x));
    return gone.length;
  }
  clearCounters() { this.stats.clear(); }

  /** Take changed settings on a running router. Established SAs outlive key and policy changes (as on a router); those whose map entry,
   *  transform set, access list or tunnel protection changed are deleted. Half-done negotiations start over with the new settings. */
  reconfigure(cfg) {
    this.cfg = cfg || {};
    for (const sa of this.ike) if (!sa.up && !sa.failed) this.notify(sa, "delete", {spis: []});   // or the peer keeps waiting for this negotiation
    this.ike = this.ike.filter(x => x.up);
    for (const sa of this.ike) { sa.children.clear(); this.watch(sa); }
    this.check();
  }

  check() {
    this.drop(s => {
      const now = s.profile ? this.cfg.profiles?.[s.profile] : this.entries(s.iface).find(e => e.name === s.entry.name && e.seq === s.entry.seq && e.peer === s.peer);
      if (!now) return true;
      if (s.profile) { const t = this.node.ifaces[s.iface]?.tunnel?.cfg; if (t?.protection !== s.profile || t.destination !== s.peer) return true; }
      const t = this.cfg.transformSets?.[now.transformSet];
      if (!t || t.encryption !== s.transform.encryption || t.integrity !== s.transform.integrity || (t.mode || "tunnel") !== (s.transform.mode || "tunnel")) return true;
      return !s.profile && !this.rules(now.acl).some(({r}) => r.permit && proxyText(r) === proxyText(s.proxy));
    });
  }

  // ---- what show and the Studio read -----------------------------------------------------------------------------

  isakmpSas() {
    return this.ike.filter(x => x.version === 1).map(x => ({dst: x.initiator ? x.peer : x.local, src: x.initiator ? x.local : x.peer, state: x.state, connId: x.connId, status: x.failed ? "ACTIVE (deleted)" : "ACTIVE"}));
  }

  ikev2Sas() {
    return this.ike.filter(x => x.version === 2 && !x.failed).map(x => ({id: x.connId, local: x.local, remote: x.peer, state: x.state}));
  }

  /** One row for every protected flow: each permit line of each map entry, and each protected tunnel, whether or not an SA exists. */
  ipsecSas() {
    this.expire();
    const flows = [];
    for (const iface of Object.keys(this.cfg.bind || {})) for (const e of this.entries(iface)) for (const {r} of this.rules(e.acl)) if (r.permit)
      flows.push({iface, tag: e.name, local: this.node.ifaces[iface]?.ip, peer: e.peer, proxy: {src: r.src, dst: r.dst, proto: r.proto}});
    for (const t of Object.values(this.node.ifaces)) {
      const cfg = t.tunnel?.cfg; if (!cfg?.protection || !cfg.destination) continue;
      const local = this.node.tunnels.sourceAddress(cfg);
      if (local && this.cfg.profiles?.[cfg.protection]) flows.push({iface: t.name, tag: `${t.name}-head-0`, local, peer: cfg.destination, proxy: {src: selector(local), dst: selector(cfg.destination), proto: "gre"}});
    }
    for (const s of this.sas) if (!flows.some(f => f.iface === s.iface && f.peer === s.peer && proxyText(f.proxy) === proxyText(s.proxy)))
      flows.push({iface: s.iface, tag: s.entry?.name ?? s.profile, local: s.local, peer: s.peer, proxy: s.proxy});   // narrower traffic the peer asked for
    return flows.map(f => ({iface: f.iface, tag: f.tag, local: f.local, peer: f.peer, localIdent: selText(f.proxy.src), remoteIdent: selText(f.proxy.dst), proto: f.proxy.proto,
      ...this.counters(f.iface, f.peer, f.proxy),
      sas: this.sas.filter(s => s.iface === f.iface && s.peer === f.peer && proxyText(s.proxy) === proxyText(f.proxy)).slice(-1)
        .map(s => ({spiIn: s.spiIn, spiOut: s.spiOut, transform: transformText(s.transform), mode: s.mode, remaining: Math.max(0, Math.round(IPSEC_LIFETIME - (this.net.time - s.created)))}))}));
  }
}

export const spiText = spi => `0x${spi.toString(16).padStart(8, "0").toUpperCase()}`;

/** An IKE message as someone on the cable reads it: an encrypted one shows its header only. */
export const onWire = m => !m.encrypted ? m : Object.fromEntries(["version", "exchange", "message", "msgid", "reply", "ispi", "rspi", "encrypted"].filter(k => m[k] !== undefined).map(k => [k, m[k]]));

/** A JSON.stringify replacer that turns a frame into what a capture can show: nothing from inside ESP or an encrypted IKE message.
 *  Every front end copies frames through this before showing them. */
export function wireReplacer(key, value) {
  if (key === "esp" && value?.inner) return {spi: value.spi, seq: value.seq, encryptedBytes: espLength(value) - 8 - value.icv, integrityBytes: value.icv};
  if (key === "ike" && value?.encrypted) return onWire(value);
  return value;
}

/** One line naming an IKE message, for debug output and captures. */
export function ikeName(m) {
  if (m.exchange === "info") return `${m.version === 2 ? "IKEv2" : "ISAKMP"} ${m.notify ? `notification ${m.notify}` : "informational message (encrypted)"}`;
  if (m.version === 2) {
    const name = {"sa-init": "IKE_SA_INIT", auth: "IKE_AUTH", child: "CREATE_CHILD_SA"}[m.exchange];
    return `IKEv2 ${name} ${m.reply ? "response" : "request"}${m.notify ? ` (${m.notify})` : ""}`;
  }
  return `ISAKMP ${m.exchange === "main" ? "main mode" : "quick mode"} message ${m.message}`;
}
