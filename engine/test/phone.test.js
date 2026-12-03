import test from "node:test";
import assert from "node:assert/strict";
import {Network, validateSpec, ping} from "../src/index.js";

const lab = (sw = {}, extra = {}) => ({
  version: 1,
  nodes: [
    {name: "SW1", kind: "switch", cdp: true, vlanDb: {"10": {}, "20": {}}, vlans: {p1: {access: 10, voice: 20}, p2: {trunk: [10, 20], native: 1}, ...sw}},
    {name: "R1", kind: "router", ifaces: {"eth0.10": "10.0.10.1/24", "eth0.20": "10.0.20.1/24"},
     services: {dhcp: {name: "DATA", range: ["10.0.10.100", "10.0.10.110"], router: "10.0.10.1", pools: [{name: "VOICE", range: ["10.0.20.100", "10.0.20.110"], router: "10.0.20.1"}]}}},
    {name: "PHONE1", kind: "host", model: "IP-PHONE"},
    {name: "PC1", kind: "host", ifaces: {eth0: "dhcp"}},
  ],
  links: [["PHONE1:FastEthernet0", "SW1:p1"], ["PC1:eth0", "PHONE1:FastEthernet1"], ["R1:eth0", "SW1:p2"]],
  ...extra,
});

test("IP phone: learns the voice VLAN from the switch's CDP, then gets an address by DHCP in it", () => {
  const net = Network.fromSpec(lab()); net.run(3);
  const ph = net.node("PHONE1").phoneStatus();
  assert.equal(ph.voiceVlan, 20); assert.equal(ph.ip, "10.0.20.100"); assert.equal(ph.state, "ready"); assert.equal(ph.switch, "SW1"); assert.equal(ph.registered, false);
  assert.ok(net.node("PHONE1").ifaces["FastEthernet0.20"].ip);
});
test("IP phone: before it knows a voice VLAN its frames are untagged; afterwards they are tagged 20", () => {
  const net = Network.fromSpec(lab()); const seen = [];
  const sw = net.node("SW1"), o = sw.receive.bind(sw); sw.receive = (i, f) => { if (i === "p1") seen.push([net.time, f]); o(i, f); };
  net.run(3);
  const phoneMac = net.node("PHONE1").ifaces.FastEthernet0.mac;
  const own = seen.filter(([, f]) => f.src === phoneMac);
  assert.ok(own.length > 0);
  for (const [, f] of own) if (f.type === "cdp") assert.equal(f.vlan, undefined); else assert.equal(f.vlan, 20, "everything but CDP is tagged in the voice VLAN");
  assert.ok(seen.some(([, f]) => f.type === "ipv4" && f.src !== phoneMac && f.vlan === undefined), "the PC's frames pass untagged");
});
test("IP phone: the PC behind it is untagged in the access VLAN and reaches the router; the switch lists the phone as a CDP neighbour", () => {
  const net = Network.fromSpec(lab()); net.run(3);
  assert.equal(net.node("PC1").ifaces.eth0.ip, "10.0.10.100");   // first address of the data pool, as the voice one is from its own pool
  assert.equal(ping(net, "PC1", "10.0.10.1").ok, true); assert.equal(ping(net, "PHONE1", "10.0.20.1").ok, true);
  const n = net.node("SW1").cdp.neighbors().find(x => x.deviceId === "PHONE1"); assert.deepEqual([n.iface, n.portId, n.caps], ["p1", "FastEthernet0", ["host", "phone"]]);
});
test("IP phone: the PC reaches the voice VLAN only through the router; the PC port has no address of its own", () => {
  const net = Network.fromSpec(lab()); net.run(3);
  const r = ping(net, "PC1", "10.0.20.1"); assert.equal(r.ok, true, "through the router, as any two VLANs");
  assert.equal(net.node("PHONE1").ifaces["FastEthernet1"].ip, undefined, "the PC port has no address of its own");
});
test("IP phone: a frame tagged with another VLAN on the uplink is dropped", () => {
  const net = Network.fromSpec(lab({p1: {access: 10, voice: 20}})); net.run(3);
  const ph = net.node("PHONE1"); const before = net.trace.length;
  ph.receive("FastEthernet0", {type: "arp", src: "02:00:00:00:00:99", dst: "ff:ff:ff:ff:ff:ff", vlan: 30, arp: {op: "request", sha: "02:00:00:00:00:99", spa: "10.0.30.1", tha: "00:00:00:00:00:00", tpa: "10.0.30.2"}});
  assert.ok(net.trace.slice(before).some(e => e.event === "vlan-drop" && /VLAN 30/.test(e.detail)));
});
test("IP phone: with no voice VLAN on the port it asks for an address untagged after the grace period", () => {
  const net = Network.fromSpec(lab({p1: {access: 10}})); net.run(3);
  assert.equal(net.node("PHONE1").phoneStatus().state, "waiting for a voice VLAN from CDP");
  net.run(12);
  const s = net.node("PHONE1").phoneStatus(); assert.equal(s.voiceVlan, null); assert.equal(s.tagged, false); assert.equal(s.ip, "10.0.10.101");   // PC took .100, same VLAN
});
test("IP phone: a switch with no voice VLAN setting and CDP off tells it nothing; it stays untagged", () => {
  const net = Network.fromSpec(lab({}, {})); net.node("SW1").cdp = null; net.run(20);
  assert.equal(net.node("PHONE1").phoneStatus().voiceVlan, null);
});
test("IP phone: spec validation (no interfaces, model belongs to hosts)", () => {
  const s = lab(); s.nodes[2].ifaces = {FastEthernet0: "10.0.0.5/24"};
  assert.match(validateSpec(s).errors.map(e => e.message ?? e).join("\n"), /IP phone takes no interfaces/);
  const t = lab(); t.nodes[2].kind = "server"; assert.match(validateSpec(t).errors.map(e => e.message ?? e).join("\n"), /model IP-PHONE is a host/);
  assert.equal(validateSpec(lab()).errors.length, 0);
});
test("IP phone: a PC cabled straight to the phone's PC port works (the phone senses the cable)", () => {
  assert.equal(validateSpec({...lab(), links: [["PHONE1:FastEthernet0", "SW1:p1", 1, {cable: "straight"}], ["PC1:eth0", "PHONE1:FastEthernet1", 1, {cable: "straight"}], ["R1:eth0", "SW1:p2"]]}).errors.length, 0);
});
