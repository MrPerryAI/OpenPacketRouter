// IP phone (teaching model: follows documented behaviour of a desk IP phone, not compared frame-for-frame with real equipment; Linux has no such device,
// so validate/ has nothing to check it against, and no existing scenario contains one). It registers with a call manager and places calls (phonecall.js).
//
// A phone is a host with the model "IP-PHONE" (models.js) and two ports: FastEthernet0 toward the switch, FastEthernet1 for a PC behind it
// (an internal three-port switch: the uplink, the PC port, and the phone itself).
//   - The PC's frames pass through untouched and untagged, in whatever VLAN the switch port gives them (the access VLAN).
//   - The phone's own frames go out the uplink tagged with its voice VLAN. It learns that VLAN from the switch's CDP frame (a switch access port with
//     `switchport voice vlan N` advertises N, as a Cisco switch does). Before it has learned one it is untagged: after 5 s without hearing a voice VLAN it
//     asks for an address untagged (a switch with no voice VLAN never says one). If the switch later says one, or stops saying it, the phone moves.
//   - It gets its address by DHCP (the engine's DHCP client) on the voice VLAN subinterface, FastEthernet0.<vlan>.
//   - It sends CDP itself (device id, port, platform "IP phone", capabilities host and phone), so `show cdp neighbors` on the switch lists it.
//   - Frames tagged with a VLAN other than its voice VLAN are dropped. Link-local protocol frames (CDP, LLDP, DTP, STP) from the uplink are the phone's own
//     and are not passed to the PC.
// A phone takes no `ifaces` in the spec (its address always comes from DHCP).

import {Cdp} from "./cdp.js";
import {BROADCAST_MAC} from "./addr.js";
import {eapol, PAE_MAC} from "./dot1x.js";
import {startDhcpClients, dhcpLinkChange} from "./dhcp.js";
import {PhoneCalls} from "./phonecall.js";
import {CS3, EF} from "./telephony.js";

export const PHONE_MODEL = "IP-PHONE";
export const PHONE_GRACE = 5;   // seconds without a voice VLAN in CDP before the phone asks for an address untagged
const LINK_LOCAL = new Set(["cdp", "lldp", "dtp", "bpdu", "lacpdu"]);

/** A phone's MAC address comes from its name, so that it is the same after the project is edited and reopened: the call manager names phones by it. */
export function phoneMac(name, port = 0) {
  let h = 0x811c9dc5;
  for (const ch of name) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193) >>> 0;
  return [2, 0x50 + port, h >>> 24, h >>> 16 & 255, h >>> 8 & 255, h & 255].map(x => x.toString(16).padStart(2, "0")).join(":");
}

class PhoneCdp extends Cdp {
  _ports() { const p = this.node.uplink; return this.node.ifaces[p]?.link ? [p] : []; }
  capabilities() { return ["host", "phone"]; }
  address() { return this.node.ownAddress(); }
}

/** Build the Phone class on top of IpNode (network.js passes it in, which keeps the imports one way). */
export function phoneClass(IpNode) {
  return class Phone extends IpNode {
    constructor(net, name, opts = {}) {
      super(net, name, "host", {...opts, ifaces: {}, cdp: null});
      const ports = (opts.ports || []).map(p => p.name);
      this.isPhone = true; this.uplink = ports[0]; this.pcPort = ports[1];
      ports.forEach((port, k) => { this.ifaces[port].mac = phoneMac(name, k); });
      this.calls = new PhoneCalls(this);
      this.voice = null;          // the voice VLAN learned from CDP, or null (untagged)
      this.seenSwitch = false;    // has a switch's CDP frame been heard
      this.cdp = new PhoneCdp(this, {timer: 60, holdtime: 180, hostname: opts.hostname ?? name, platform: "IP phone (OpenPacketRouter teaching model)", version: "OpenPacketRouter IP phone, teaching model", ...(opts.cdp && typeof opts.cdp === "object" ? opts.cdp : {})});
      this.cdp.onFrame = (port, d) => this._heard(d);
    }
    /** The interface the phone's own traffic uses: the voice VLAN subinterface, or the uplink while untagged. */
    ownIface() { return this.ifaces[this.voice !== null ? `${this.uplink}.${this.voice}` : this.uplink]; }
    ownAddress() { return this.ownIface()?.ip ?? null; }
    start() {
      super.start();
      this.calls.start();
      if (this.net.autoDhcp) this.net._after(PHONE_GRACE, () => { if (this.voice === null && !this.untaggedStarted) this._useIface(this.uplink); }, true);
    }
    /** CDP from the switch: the voice VLAN it advertises (null: none). */
    _heard(d) {
      if (!(d.caps || []).includes("switch")) return;
      this.seenSwitch = true;
      const v = d.voiceVlan ?? null;
      if (v !== this.voice) this._setVoice(v);
    }
    _setVoice(v) {
      const old = this.ownIface();
      if (old) this._drop(old, v === null ? "the switch no longer advertises a voice VLAN" : `moving to voice VLAN ${v}`);
      this.voice = v;
      this.log("phone", v === null ? "no voice VLAN from CDP: untagged" : `voice VLAN ${v} learned from CDP`);
      if (v === null) { this.untaggedStarted = false; if (this.net.autoDhcp) this._useIface(this.uplink); return; }
      const name = `${this.uplink}.${v}`;
      if (!this.ifaces[name]) this.addAddr(name, "dhcp");
      if (this.net.autoDhcp) this._useIface(name);
    }
    _useIface(name) {
      const i = this.ifaces[name]; if (!i) return;
      if (name === this.uplink) this.untaggedStarted = true;
      i.dhcp = true; startDhcpClients(this);
      const c = this.dhcpClients?.get(name);
      if (c && !c.tellsCdp) { c.tellsCdp = true; const bind = c.bind.bind(c); c.bind = p => { bind(p); this.cdp._send(this.uplink); }; }   // a phone tells the switch its address as soon as it has one
    }
    _drop(i, why) {
      const c = this.dhcpClients?.get(i.name);
      if (c) { c.gen++; c.leaseGen++; c.deconfigure(why); this.dhcpClients.delete(i.name); }
      i.dhcp = false; i.dhcpLease = null; for (const k of ["ip", "prefix", "net", "mask"]) delete i[k];
      this.routes = this.routes.filter(r => r.dhcp !== i.name);
      if (i.parent) delete this.ifaces[i.name];
    }
    linkChange(ifname, up) {
      // 802.1X: the phone logs off the PC behind it when that cable goes (the switch cannot see it happen)
      if (ifname === this.pcPort && !up && this.pcMac) super.send(this.uplink, eapol(this.pcMac, PAE_MAC, "Logoff"));
      super.linkChange(ifname, up);
      if (ifname === this.uplink && !up) this.calls.linkDown();
      if (ifname === this.uplink && this.voice !== null) dhcpLinkChange(this, `${this.uplink}.${this.voice}`, up);
    }
    /** The phone's own tagged frames carry a priority (802.1p): 5 for voice, 3 for signalling. */
    send(ifname, f) {
      if (f.type === "ipv4" && f.ip.dscp !== undefined && this.ifaces[ifname]?.parent) f = {...f, pcp: f.ip.dscp === EF ? 5 : f.ip.dscp === CS3 ? 3 : 0};
      super.send(ifname, f);
    }
    /** Out the PC port (carrier permitting). */
    _toPc(f) { const g = {...f}; delete g.vlan; super.send(this.pcPort, g); }
    receive(ifname, f) {
      if (ifname === this.pcPort) {   // from the PC: through to the switch untouched; the phone itself only listens here while it is untagged (same VLAN as the PC)
        this.pcMac = f.src;
        super.send(this.uplink, f);
        if (this.voice === null && (f.dst === BROADCAST_MAC || f.dst === this.ifaces[this.uplink].mac)) super.receive(this.uplink, f);
        return;
      }
      if (ifname !== this.uplink) return;
      if (f.type === "eapol") { this.supplicant?.receive(this.uplink, f); return this._toPc(f); }
      if (f.vlan !== undefined) {   // tagged: only the voice VLAN, and it is the phone's own
        if (f.vlan === this.voice) return super.receive(this.uplink, f);
        this.log("vlan-drop", `tagged VLAN ${f.vlan} on the uplink: the phone's voice VLAN is ${this.voice ?? "not learned yet"}, dropped`); return;
      }
      if (LINK_LOCAL.has(f.type)) return super.receive(this.uplink, f);
      const mine = f.dst === this.ifaces[this.uplink].mac;
      if (mine) { if (this.voice === null) super.receive(this.uplink, f); return; }
      this._toPc(f);                                                   // data VLAN traffic goes to the PC
      if (f.dst === BROADCAST_MAC && this.voice === null) super.receive(this.uplink, f);
    }
    /** {model, ip, voiceVlan, state, uplink, pcPort, switch, mac, registered, registration, number, call, lastCall} for the CLI and Studio. */
    phoneStatus() {
      const up = this.ifaces[this.uplink], i = this.ownIface();
      const nb = this.cdp.neighbors()[0] || null;
      const linked = !!(up?.link && up.link.up !== false);
      const state = this.unpowered ? "no power" : !linked ? "no link" : i?.ip ? "ready" : this.voice !== null ? "requesting an address in the voice VLAN" : this.untaggedStarted ? "requesting an address (untagged)" : "waiting for a voice VLAN from CDP";
      return {model: PHONE_MODEL, state, ip: i?.ip ?? null, prefix: i?.prefix ?? null, voiceVlan: this.voice, tagged: this.voice !== null, uplink: this.uplink, pcPort: this.pcPort,
        switch: nb?.deviceId ?? null, switchPort: nb?.portId ?? null, mac: up?.mac ?? null, ...this.calls.status()};
    }
  };
}
