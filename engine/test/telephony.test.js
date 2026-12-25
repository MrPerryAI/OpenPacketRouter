// Call manager on a router, phones that register, and calls between them (engine/src/telephony.js, phonecall.js).
import test from "node:test";
import assert from "node:assert/strict";
import {Network, validateSpec, ACTIONS, applySpec, newPhoneMac} from "../src/index.js";

const phoneMac = name => newPhoneMac(name);
const clone = o => JSON.parse(JSON.stringify(o));

function lab({option150 = "10.0.20.1", macs = ["PH1", "PH2"], acl, voice = 20} = {}) {
  const pool = {name: "VOICE", range: ["10.0.20.100", "10.0.20.110"], router: "10.0.20.1", ...(option150 ? {option150} : {})};
  return {
    version: 1,
    nodes: [
      {name: "SW1", kind: "switch", cdp: true, vlanDb: {"20": {}, "30": {}}, vlans: {p1: {access: 1, voice}, p2: {access: 1, voice}, p3: {access: 1, voice}, up: {trunk: [1, 20, 30], native: 1}}},
      {name: "R1", kind: "router", ifaces: {"eth0.20": "10.0.20.1/24"}, ...(acl ? {acl} : {}), services: {dhcp: pool},
        telephony: {maxEphones: 4, maxDn: 8, sourceAddress: "10.0.20.1", lines: {1: "1001", 2: "1002", 3: "1003"},
          phones: Object.fromEntries(macs.map((n, i) => [i + 1, {mac: phoneMac(n), buttons: {1: i + 1}}]))}},
      {name: "PH1", kind: "host", model: "IP-PHONE", mac: phoneMac("PH1")},
      {name: "PH2", kind: "host", model: "IP-PHONE", mac: phoneMac("PH2")},
      {name: "PH3", kind: "host", model: "IP-PHONE", mac: phoneMac("PH3")},
    ],
    links: [["PH1:FastEthernet0", "SW1:p1"], ["PH2:FastEthernet0", "SW1:p2"], ["PH3:FastEthernet0", "SW1:p3"], ["R1:eth0", "SW1:up"]],
  };
}
const start = spec => { const net = Network.fromSpec(spec); net.run(8); return net; };
const status = (net, n) => net.node(n).phoneStatus();
const op = (net, src, what, number) => { const r = ACTIONS.phone.run(net, {do: "phone", src, op: what, number}); net.run(net.time + 1); return r; };
const after = (net, s) => net.run(net.time + s);
const talk = (net, s = 3) => { op(net, "PH1", "call", "1002"); op(net, "PH2", "answer"); after(net, s); };

test("a spec with a call manager and option 150 is valid", () => {
  assert.deepEqual(validateSpec(lab()).errors, []);
});

test("phones register once they have an address; show as registered with their numbers", () => {
  const net = start(lab());
  assert.equal(status(net, "PH1").registered, true);
  assert.equal(status(net, "PH1").number, "1001");
  assert.equal(status(net, "PH2").number, "1002");
  assert.equal(net.node("PH1").ifaces["FastEthernet0.20"].dhcpLease.tftp, "10.0.20.1");
  const list = net.node("R1").telephony.describe();
  assert.equal(list.phones.filter(p => p.registered).length, 3);
});

test("without option 150 a phone does not register, and says so", () => {
  const net = start(lab({option150: null}));
  assert.equal(status(net, "PH1").registered, false);
  assert.match(status(net, "PH1").registration, /option 150/);
});

test("wrong MAC on the ephone: the phone registers with no number", () => {
  const net = start(lab({macs: ["NOBODY", "PH2"]}));
  assert.equal(status(net, "PH1").registered, true);
  assert.equal(status(net, "PH1").number, null);
  assert.equal(op(net, "PH1", "call", "1002").ok, false);
});

test("auto registration off: an unknown phone is refused", () => {
  const s = lab({macs: ["PH2"]}); s.nodes[1].telephony.autoReg = false;
  const net = start(s);
  assert.equal(status(net, "PH2").registered, true);
  assert.equal(status(net, "PH1").registered, false);
  assert.match(status(net, "PH1").registration, /refused/i);
});

test("max-ephones limits how many phones register", () => {
  const s = lab({macs: ["PH1", "PH2", "PH3"]}); s.nodes[1].telephony.maxEphones = 2;
  const net = start(s);
  assert.equal(["PH1", "PH2", "PH3"].filter(n => status(net, n).registered).length, 2);
});

test("dial, ring, answer, voice both ways, hang up: the caller's end", () => {
  const net = start(lab());
  op(net, "PH1", "call", "1002");
  assert.equal(status(net, "PH1").call.state, "calling");
  assert.equal(status(net, "PH2").call.state, "ringing");
  assert.equal(status(net, "PH2").call.number, "1001");
  op(net, "PH2", "answer");
  assert.equal(status(net, "PH1").call.state, "connected");
  assert.equal(status(net, "PH2").call.state, "connected");
  after(net, 4);
  op(net, "PH1", "hangup"); after(net, 2);
  for (const n of ["PH1", "PH2"]) {
    const s = status(net, n);
    assert.equal(s.call, null);
    assert.ok(s.lastCall.received > 15, `${n} received ${s.lastCall.received}`);
    assert.equal(s.lastCall.received, s.lastCall.expected);
    assert.equal(s.lastCall.lossPercent, 0);
    assert.ok(s.lastCall.delayMs > 0 && s.lastCall.delayMs < 20);
    assert.ok(s.lastCall.jitterMs >= 0);
  }
});

test("hang up from the called side ends both", () => {
  const net = start(lab()); talk(net);
  op(net, "PH2", "hangup"); after(net, 2);
  assert.equal(status(net, "PH1").call, null);
  assert.match(status(net, "PH1").lastCall.reason, /ended/i);
});

test("decline, busy, no answer, wrong number", () => {
  const net = start(lab({macs: ["PH1", "PH2", "PH3"]}));
  op(net, "PH1", "call", "1002"); op(net, "PH2", "decline");
  assert.match(status(net, "PH1").lastCall.reason, /declined/i);
  assert.equal(status(net, "PH2").call, null);
  talk(net, 1);
  op(net, "PH3", "call", "1002");
  assert.match(status(net, "PH3").lastCall.reason, /busy/i);
  op(net, "PH1", "hangup"); after(net, 1);
  op(net, "PH1", "call", "1002"); after(net, 25);
  assert.match(status(net, "PH1").lastCall.reason, /no answer/i);
  assert.equal(status(net, "PH2").call, null);
  op(net, "PH1", "call", "9999");
  assert.match(status(net, "PH1").lastCall.reason, /not found|wrong number/i);
});

test("voice is RTP over UDP straight between the phones, marked EF and tagged with priority 5; signalling is CS3 on TCP 2000", () => {
  const net = start(lab());
  const seen = [];
  (net.taps ||= new Set()).add((node, ifname, f) => seen.push({from: node.name, ifname, f}));
  talk(net);
  const rtp = seen.filter(x => x.f.type === "ipv4" && x.f.ip.udp?.payload?.rtp);
  assert.ok(rtp.length > 10);
  for (const {f} of rtp) { assert.equal(f.ip.dscp, 46); assert.notEqual(f.ip.src, "10.0.20.1"); assert.notEqual(f.ip.dst, "10.0.20.1"); }
  const out = rtp.filter(x => x.from === "PH1");
  assert.ok(out.every(x => x.f.vlan === 20 && x.f.pcp === 5));
  const sig = seen.filter(x => x.f.type === "ipv4" && x.f.ip.proto === "tcp" && (x.f.ip.tcp.dport === 2000 || x.f.ip.tcp.sport === 2000));
  assert.ok(sig.length > 3);
  assert.ok(sig.every(x => x.f.ip.dscp === 24));
  assert.ok(sig.filter(x => x.from === "PH1").every(x => x.f.pcp === 3));
  assert.ok(!seen.some(x => x.from === "R1" && x.f.ip?.udp?.payload?.rtp), "voice does not go through the call manager on one VLAN");
});

const inbound = rule => ({lists: {B: [rule, {action: "permit"}]}, bind: {"eth0.20": {in: "B"}}});

test("an access list that blocks signalling stops registration", () => {
  const net = start(lab({acl: inbound({action: "deny", proto: "tcp", dport: 2000})}));
  assert.equal(status(net, "PH1").registered, false);
});

test("voice between two VLANs that an access list blocks: the call connects and reports total loss", () => {
  const s = lab();
  s.nodes[0].vlans.p2.voice = 30;
  const r = s.nodes[1];
  r.ifaces["eth0.30"] = "10.0.30.1/24";
  r.services.dhcp.pools = [{name: "V2", range: ["10.0.30.100", "10.0.30.110"], router: "10.0.30.1", option150: "10.0.20.1"}];
  r.acl = inbound({action: "deny", proto: "udp"});
  r.acl.lists.B[0] = {action: "deny", proto: "udp", dport: "16384-32767"};
  const net = start(s); talk(net);
  op(net, "PH1", "hangup"); after(net, 2);
  assert.equal(status(net, "PH2").lastCall.lossPercent, 100);
  assert.equal(status(net, "PH1").lastCall.lossPercent, 0);
});

test("manager removed during a call: the voice goes on, phones are no longer registered, and come back", () => {
  const spec = lab(); const net = start(spec); talk(net);
  const without = clone(spec); delete without.nodes[1].telephony;
  assert.equal(applySpec(net, without, {cut: new Set()}).ok, true);
  after(net, 40);
  assert.equal(status(net, "PH1").registered, false);
  assert.equal(status(net, "PH1").call.state, "connected");
  const received = status(net, "PH1").call.received;
  after(net, 5);
  assert.ok(status(net, "PH1").call.received > received);
  assert.equal(applySpec(net, spec, {cut: new Set()}).ok, true);
  after(net, 15);
  assert.equal(status(net, "PH1").registered, true);
  op(net, "PH1", "hangup"); after(net, 8);
  assert.equal(status(net, "PH2").call, null);
});

test("a changed number reaches a registered phone at once", () => {
  const spec = lab(); const net = start(spec);
  const next = clone(spec); next.nodes[1].telephony.lines[1] = "2001";
  applySpec(net, next, {cut: new Set()}); after(net, 1);
  assert.equal(status(net, "PH1").number, "2001");
});

test("cable pulled during a call: that phone ends at once, the other is released, and it registers again when plugged back", () => {
  const net = start(lab()); talk(net);
  net.setLink("PH2:FastEthernet0", false); after(net, 1);
  assert.equal(status(net, "PH2").registered, false);
  assert.equal(status(net, "PH2").call, null);
  assert.equal(status(net, "PH2").lastCall.reason, "Cable unplugged");
  after(net, 40);
  assert.equal(status(net, "PH1").call, null);
  net.setLink("PH2:FastEthernet0", true); after(net, 15);
  assert.equal(status(net, "PH2").registered, true);
});

test("a router reload brings the phones back by themselves", () => {
  const spec = lab(); const net = start(spec);
  net.reload("R1", undefined); after(net, 60);
  assert.equal(status(net, "PH1").registered, true);
});

test("wrong voice VLAN on the port: no address for the phone, so no registration", () => {
  const net = start(lab({voice: 30}));
  assert.equal(status(net, "PH1").registered, false);
});

test("a phone MAC does not change when another device is removed", () => {
  const spec = lab(); const mac = start(spec).node("PH2").ifaces.FastEthernet0.mac;
  spec.nodes.splice(2, 1); spec.links.splice(0, 1);
  assert.equal(start(spec).node("PH2").ifaces.FastEthernet0.mac, mac);
});

// ------------------------------------------------------------------ phones behind other features

const works = net => {
  talk(net);
  assert.equal(status(net, "PH1").call?.state, "connected", status(net, "PH1").registration);
  op(net, "PH1", "hangup"); after(net, 2);
  for (const n of ["PH1", "PH2"]) assert.ok(status(net, n).lastCall.received > 5, `${n} heard voice`);
};

test("phones powered by a PoE switch", () => {
  const s = lab();
  Object.assign(s.nodes[0], {model: "S8-PoE", vlans: {"FastEthernet0/1": {access: 1, voice: 20}, "FastEthernet0/2": {access: 1, voice: 20}, "GigabitEthernet0/1": {trunk: [1, 20], native: 1}}});
  for (const n of s.nodes) if (n.model === "IP-PHONE") n.powerAdapter = false;
  s.links = [["PH1:FastEthernet0", "SW1:FastEthernet0/1"], ["PH2:FastEthernet0", "SW1:FastEthernet0/2"], ["R1:eth0", "SW1:GigabitEthernet0/1"]];
  s.nodes = s.nodes.filter(n => n.name !== "PH3");
  const net = Network.fromSpec(s); net.run(30);
  works(net);
});

test("a layer 3 switch is the phones' gateway and DHCP server; the call manager is a routed hop away", () => {
  const s = lab();
  s.nodes[0] = {name: "SW1", kind: "switch", model: "L3-24", cdp: true, vlanDb: {"20": {}},
    vlans: {"GigabitEthernet1/0/1": {access: 1, voice: 20}, "GigabitEthernet1/0/2": {access: 1, voice: 20}},
    ifaces: {vlan20: "10.0.20.1/24", "GigabitEthernet1/0/24": "10.0.99.2/30"},
    services: {dhcp: {range: ["10.0.20.100", "10.0.20.110"], router: "10.0.20.1", option150: "10.0.99.1"}}};
  const r = s.nodes[1];
  delete r.services;
  r.ifaces = {eth0: "10.0.99.1/30"};
  r.routes = [["10.0.20.0/24", "10.0.99.2"]];
  r.telephony.sourceAddress = "10.0.99.1";
  s.nodes = s.nodes.filter(n => n.name !== "PH3");
  s.links = [["PH1:FastEthernet0", "SW1:GigabitEthernet1/0/1"], ["PH2:FastEthernet0", "SW1:GigabitEthernet1/0/2"], ["R1:eth0", "SW1:GigabitEthernet1/0/24"]];
  assert.deepEqual(validateSpec(s).errors, []);
  const net = Network.fromSpec(s); net.run(30);
  works(net);
});

test("phones on multi-domain 802.1X ports register and call", () => {
  const s = lab();
  s.nodes = s.nodes.filter(n => n.name !== "PH3");
  s.links = s.links.filter(l => !l[0].startsWith("PH3:"));
  const macs = ["PH1", "PH2"].map(n => phoneMac(n).replace(/:/g, ""));
  const port = {control: "auto", pae: "authenticator", txPeriod: 2, hostMode: "multi-domain", mab: true};
  s.nodes[0].ifaces = {vlan1: "10.0.1.2/24"};
  s.nodes[0].management = {aaa: {newModel: true, dot1x: {default: ["radius"]}}, radius: {timeout: 1, retransmit: 0, servers: [{name: "S", address: "10.0.1.10", key: "Shared1Key"}]}};
  s.nodes[0].dot1x = {system: true, ports: {p1: port, p2: port}};
  s.nodes[0].vlans.p4 = {access: 1};
  s.nodes.push({name: "SRV", kind: "server", ifaces: {eth0: "10.0.1.10/24"}, services: {radius: {clients: {"10.0.1.2": "Shared1Key"},
    users: Object.fromEntries(macs.map(m => [m, m])), voice: Object.fromEntries(macs.map(m => [m, true]))}}});
  s.links.push(["SRV:eth0", "SW1:p4"]);
  assert.deepEqual(validateSpec(s).errors, []);
  const net = Network.fromSpec(s); net.run(60);
  assert.equal(net.node("SW1").dot1x.sessions().filter(x => x.domain === "voice" && x.status === "authorized").length, 2);
  works(net);
});

test("a hub between phone and switch, a mirrored port and fiber uplinks carry calls", () => {
  const s = lab();
  s.nodes[0].monitor = {1: {destination: "p9", sources: {p1: "both"}}};
  s.nodes[0].media = {p8: "fiber"};
  s.nodes.push({name: "SW2", kind: "switch", cdp: true, media: {p8: "fiber"}, vlanDb: {"20": {}}, vlans: {p8: {trunk: [1, 20], native: 1}, p2: {access: 1, voice: 20}}},
    {name: "HUB", kind: "hub", model: "HUB"}, {name: "PROBE", kind: "host", ifaces: {eth0: "10.9.9.9/24"}});
  s.nodes[0].vlans.p8 = {trunk: [1, 20], native: 1};
  s.nodes[0].vlans.p9 = {access: 1};
  s.links = [["PH1:FastEthernet0", "HUB:Ethernet0/1"], ["HUB:Ethernet0/2", "SW1:p1"], ["PH2:FastEthernet0", "SW2:p2"],
    ["SW1:p8", "SW2:p8", 1, {cable: "fiber"}], ["R1:eth0", "SW1:up"], ["PROBE:eth0", "SW1:p9"]];
  s.nodes = s.nodes.filter(n => n.name !== "PH3");
  assert.deepEqual(validateSpec(s).errors, []);
  const net = Network.fromSpec(s); net.run(40);
  works(net);
});

test("a saved copy of the network registers the same phones with the same numbers", () => {
  const first = start(lab()), again = start(clone(lab()));
  for (const n of ["PH1", "PH2", "PH3"]) assert.equal(status(again, n).number, status(first, n).number);
});

test("a phone that dials while it is being rung is told the line is busy, and then sees the call", () => {
  for (const second of ["1001", "1003"]) {
    const net = start(lab());
    for (const [src, number] of [["PH1", "1002"], ["PH2", second]]) ACTIONS.phone.run(net, {do: "phone", src, op: "call", number});
    after(net, 3);
    assert.equal(status(net, "PH2").call?.state, "ringing", `PH2 dialled ${second}`);
    assert.equal(status(net, "PH2").call.number, "1001");
    assert.equal(status(net, "PH1").call?.state, "calling");
    after(net, 40);
    for (const n of ["PH1", "PH2", "PH3"]) assert.equal(status(net, n).call, null, `${n} with ${second}`);
  }
});

test("two ephone-dns cannot have the same number", () => {
  const s = lab(); s.nodes[1].telephony.lines = {1: "1001", 2: "1001", 3: ""};
  assert.match(validateSpec(s).errors.map(e => e.message).join("; "), /1001.*already/);
});

test("a voice packet heard just before hangup counts among the packets sent", () => {
  const net = start(lab());
  op(net, "PH1", "call", "1002");
  op(net, "PH2", "answer");
  after(net, 42.04);
  op(net, "PH1", "hangup");
  after(net, 2);
  const call = status(net, "PH1").lastCall;
  assert.ok(call.received > 200);
  assert.equal(call.expected, call.received);
});
