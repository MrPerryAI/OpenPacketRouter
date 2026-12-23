// IPsec site-to-site VPNs: IKEv1 and IKEv2 with pre-shared keys, crypto maps, tunnel protection, and the faults a student has to find.
import test from "node:test";
import assert from "node:assert/strict";
import {Network, ping, validateSpec, applySpec, frameBytes} from "../src/index.js";

const KEY = "Sekret-7b-key";
const policy = {"10": {encryption: "aes", hash: "sha", authentication: "pre-share", group: 14}};
const lan = {R1: "10.1.0.0/24", R2: "10.2.0.0/24"}, wan = {R1: "203.0.113.1", R2: "198.51.100.1"}, other = {R1: "R2", R2: "R1"}, out = {R1: "eth1", R2: "eth0"};
const ts = (extra = {}) => ({TS: {encryption: "aes", integrity: "sha", ...extra}});
/** The crypto settings of one end with a crypto map on the provider-facing interface. */
const site = (r, {key = KEY, pol = policy, set = ts(), bind = out[r], acl} = {}) => ({
  crypto: {isakmp: {policies: pol, keys: {[wan[other[r]]]: key}}, transformSets: set,
    maps: {VPN: {"10": {peer: wan[other[r]], transformSet: "TS", acl: "VPN"}}}, bind: bind ? {[bind]: "VPN"} : {}},
  acl: {lists: {VPN: acl ?? [{action: "permit", src: lan[r], dst: lan[other[r]]}]}, bind: {}},
});
const nodes = (r1, r2, isp = {}) => ({version: 1, nodes: [
  {name: "H1", kind: "host", ifaces: {eth0: "10.1.0.10/24"}, gw: "10.1.0.1"},
  {name: "R1", kind: "router", ifaces: {eth0: "10.1.0.1/24", eth1: "203.0.113.1/30"}, routes: [["0.0.0.0/0", "203.0.113.2"]], ...r1},
  {name: "ISP", kind: "router", ifaces: {eth0: "203.0.113.2/30", eth1: "198.51.100.2/30"}, ...isp},
  {name: "R2", kind: "router", ifaces: {eth0: "198.51.100.1/30", eth1: "10.2.0.1/24"}, routes: [["0.0.0.0/0", "198.51.100.2"]], ...r2},
  {name: "H2", kind: "host", ifaces: {eth0: "10.2.0.10/24"}, gw: "10.2.0.1"},
], links: [["H1:eth0", "R1:eth0"], ["R1:eth1", "ISP:eth0"], ["ISP:eth1", "R2:eth0"], ["R2:eth1", "H2:eth0"]]});
const vpn = (o1 = {}, o2 = {}) => nodes(site("R1", o1), site("R2", o2));

const boot = spec => { const net = Network.fromSpec(spec); net._start(); net.run(net.time + 1); return net; };
const later = (net, s) => net.run(net.time + s);
const tap = net => { const seen = []; net.taps.add((n, i, f) => seen.push({from: `${n.name}:${i}`, f})); return seen; };
const go = net => ping(net, "H1", "10.2.0.10");
const ike = seen => seen.filter(x => x.f.ip?.udp?.payload?.ike && !x.from.startsWith("ISP")).map(x => x.f.ip.udp.payload.ike);
const isakmp = (net, r) => net.node(r).ipsec.isakmpSas().map(s => s.state);
const counters = (net, r) => net.node(r).ipsec.ipsecSas()[0];

test("the spec accepts an IPsec configuration and rejects what it cannot be", () => {
  const v = validateSpec(vpn());
  assert.ok(v.ok, JSON.stringify(v.errors)); assert.deepEqual(v.warnings, []);
  const bad = vpn();
  bad.nodes[1].crypto = {isakmp: {policies: {"0": {encryption: "rot13", hash: "crc", group: 3}}, keys: {nowhere: ""}}, transformSets: {T: {encryption: "xor", integrity: "none", mode: "x"}},
    maps: {M: {"x": {peer: "there"}}}, bind: {eth9: "M"}, colour: 1};
  const paths = validateSpec(bad).errors.map(e => e.path).join(" ");
  for (const k of ["policies.0", "encryption", "hash", "group", "keys.nowhere", "transformSets.T.mode", "maps.M.x", "peer", "bind.eth9", "colour"]) assert.ok(paths.includes(k), `${k}: ${paths}`);
});

test("interesting traffic brings up main mode, quick mode and then ESP", () => {
  const net = boot(vpn()), seen = tap(net);
  assert.equal(go(net).ok, false, "the packet that starts the negotiation is dropped");
  later(net, 5);
  assert.equal(ping(net, "H1", "10.2.0.10", {size: 56}).ok, true);
  assert.deepEqual(ike(seen).map(m => `${m.exchange} ${m.message}`), ["main 1", "main 2", "main 3", "main 4", "main 5", "main 6", "quick 1", "quick 2", "quick 3"]);
  assert.deepEqual(isakmp(net, "R1"), ["QM_IDLE"]); assert.deepEqual(isakmp(net, "R2"), ["QM_IDLE"]);
  const esp = seen.find(x => x.from === "R1:eth1" && x.f.ip?.proto === "esp").f;
  assert.equal(esp.ip.src, "203.0.113.1"); assert.equal(esp.ip.dst, "198.51.100.1");
  assert.ok(!seen.some(x => x.from === "R1:eth1" && x.f.ip?.src === "10.1.0.10"), "nothing leaves in the clear");
  // 20 outer + 8 ESP + 16 IV + the 84-byte ping padded with its 2-byte trailer to 96 + 12 ICV, after 14 of Ethernet
  assert.equal(frameBytes(esp), 14 + 20 + 8 + 16 + 96 + 12);
  assert.equal(counters(net, "R1").encaps, 1); assert.equal(counters(net, "R1").decaps, 1);
  assert.equal(counters(net, "R2").sas.length, 1);
  assert.equal(counters(net, "R1").sas[0].spiOut, counters(net, "R2").sas[0].spiIn);
});

test("traffic the list does not permit goes in the clear", () => {
  const net = boot(vpn()), seen = tap(net);
  assert.equal(ping(net, "R1", "198.51.100.1").ok, true);
  assert.equal(ike(seen).length, 0);
});

test("different pre-shared keys stop at the fifth main-mode message", () => {
  const net = boot(vpn({}, {key: "another"})), seen = tap(net);
  go(net); later(net, 1);
  assert.deepEqual(isakmp(net, "R1"), ["MM_KEY_EXCH"]);
  assert.ok(!ike(seen).some(m => m.message === 6), "there is no sixth message");
  later(net, 60);
  assert.deepEqual(isakmp(net, "R1"), ["MM_NO_STATE"]);
  assert.equal(go(net).ok, false);
  assert.equal(counters(net, "R1").encaps, 0); assert.ok(counters(net, "R1").sendErrors >= 2);
  assert.match(net.trace.filter(t => t.node === "R2" && t.event === "isakmp").map(t => t.detail).join("\n"), /pre-shared key/);
});

test("phase 1 policies must have something in common", () => {
  const net = boot(vpn({}, {pol: {"10": {...policy["10"], group: 5}}}));
  go(net); later(net, 1);
  assert.deepEqual(isakmp(net, "R1"), ["MM_NO_STATE"]);
  assert.match(net.trace.filter(t => t.node === "R2").map(t => t.detail).join("\n"), /no ISAKMP policy/i);
});

test("a second policy that matches is enough", () => {
  const net = boot(vpn({pol: {"5": {...policy["10"], group: 5}, ...policy}}));
  go(net); later(net, 1);
  assert.equal(go(net).ok, true);
});

test("different transform sets pass phase 1 and fail phase 2", () => {
  const net = boot(vpn({}, {set: ts({integrity: "sha256"})}));
  go(net); later(net, 1);
  assert.deepEqual(isakmp(net, "R1"), ["QM_IDLE"]);
  assert.equal(go(net).ok, false);
  assert.equal(counters(net, "R1").sas.length, 0); assert.equal(counters(net, "R1").encaps, 0);
  assert.match(net.trace.filter(t => t.node === "R2" && t.event === "ipsec").map(t => t.detail).join("\n"), /transform set/);
});

test("lists that do not mirror each other give no IPsec SA", () => {
  const net = boot(vpn({}, {acl: [{action: "permit", src: "10.2.0.0/24", dst: "10.9.0.0/24"}]}));
  go(net); later(net, 1);
  assert.deepEqual(isakmp(net, "R1"), ["QM_IDLE"]);
  assert.equal(counters(net, "R1").sas.length, 0);
  assert.match(net.trace.filter(t => t.node === "R2" && t.event === "ipsec").map(t => t.detail).join("\n"), /mirror/);
});

test("a crypto map on the LAN interface protects nothing", () => {
  const net = boot(vpn({bind: "eth0"})), seen = tap(net);
  assert.equal(go(net).ok, false);
  assert.ok(seen.some(x => x.from === "R1:eth1" && x.f.ip?.src === "10.1.0.10"), "sent unencrypted to the provider");
  assert.deepEqual(isakmp(net, "R1"), []);
  // the other end can still finish phase 1, but R1 has no map on the address it is reached at
  ping(net, "H2", "10.1.0.10"); later(net, 1);
  assert.deepEqual(isakmp(net, "R2"), ["QM_IDLE"]);
  assert.match(net.trace.filter(t => t.node === "R1" && t.event === "ipsec").map(t => t.detail).join("\n"), /no crypto map/);
});

test("NAT translates the traffic before the crypto map sees it, until the NAT list exempts it", () => {
  const nat = rules => ({...site("R1"), nat: {inside: ["eth0"], outside: ["eth1"], overload: {acl: "NAT", interface: "eth1"}},
    acl: {lists: {...site("R1").acl.lists, NAT: rules}, bind: {}}});
  const caught = boot(nodes(nat([{action: "permit", src: lan.R1}]), site("R2"))), seen = tap(caught);
  go(caught); later(caught, 1);
  assert.equal(go(caught).ok, false);
  assert.ok(seen.some(x => x.from === "R1:eth1" && x.f.ip?.src === "203.0.113.1" && x.f.ip.dst === "10.2.0.10"));
  assert.equal(ike(seen).length, 0);
  const exempt = boot(nodes(nat([{action: "deny", src: lan.R1, dst: lan.R2}, {action: "permit", src: lan.R1}]), site("R2")));
  go(exempt); later(exempt, 1);
  assert.equal(go(exempt).ok, true);
  assert.equal(ping(exempt, "H1", "198.51.100.1").ok, true, "other traffic is still translated");
});

test("cleartext that should have been encrypted is refused", () => {
  const net = boot(nodes(site("R1", {bind: null}), site("R2"), {routes: [["10.2.0.0/24", "198.51.100.1"]]}));
  assert.equal(go(net).ok, false);
  assert.ok(net.trace.some(t => t.node === "R2" && t.event === "ipsec" && /not encrypted/.test(t.detail)));
});

test("a fix applied to a running network works without restarting anything", () => {
  const net = boot(vpn({}, {key: "another"}));
  go(net); later(net, 40);
  assert.equal(applySpec(net, vpn()).ok, true);
  go(net); later(net, 1);
  assert.equal(go(net).ok, true);
  // established security associations outlive a key change, as on a router, and go when the map comes off
  assert.equal(applySpec(net, vpn({}, {key: "third"})).ok, true);
  assert.equal(go(net).ok, true);
  assert.equal(applySpec(net, vpn({bind: null}, {key: "third"})).ok, true);
  later(net, 1);
  assert.equal(counters(net, "R2").sas.length, 0, "R1 told R2 to delete them");
});

test("clearing the SAs makes them negotiate again", () => {
  const net = boot(vpn());
  go(net); later(net, 1);
  const before = counters(net, "R1").sas[0].spiOut;
  net.node("R1").ipsec.clearSas(); later(net, 1);
  assert.equal(counters(net, "R2").sas.length, 0);
  go(net); later(net, 1);
  assert.equal(go(net).ok, true);
  assert.notEqual(counters(net, "R1").sas[0].spiOut, before);
});

test("the keys never appear in packets, the trace or the state shown", () => {
  const net = boot(vpn()), seen = tap(net);
  go(net); later(net, 1); go(net);
  const all = JSON.stringify([seen, net.trace, net.node("R1").ipsec.ipsecSas(), net.node("R1").ipsec.isakmpSas()]);
  assert.ok(!all.includes(KEY));
});

const v2 = (r, {key = KEY, proposals, set = ts()} = {}) => {
  const base = site(r, {set});
  base.crypto.isakmp = undefined; delete base.crypto.isakmp;
  base.crypto.ikev2 = {...(proposals ? {proposals, policies: {POL: {proposals: Object.keys(proposals)}}} : {}),
    keyrings: {KR: {OTHER: {address: wan[other[r]], key}}}, profiles: {PROF: {remote: wan[other[r]], keyring: "KR", authLocal: true, authRemote: true}}};
  base.crypto.maps.VPN["10"].ikev2Profile = "PROF";
  return base;
};

test("IKEv2 uses four messages and then ESP", () => {
  const net = boot(nodes(v2("R1"), v2("R2"))), seen = tap(net);
  go(net); later(net, 1);
  assert.equal(go(net).ok, true);
  assert.deepEqual(ike(seen).map(m => `${m.version} ${m.exchange} ${m.message}`), ["2 sa-init 1", "2 sa-init 2", "2 auth 1", "2 auth 2"]);
  assert.deepEqual(net.node("R1").ipsec.ikev2Sas().map(s => s.state), ["READY"]);
  assert.deepEqual(isakmp(net, "R1"), []);
});

test("IKEv2 refuses a wrong key and a proposal it does not have", () => {
  const key = boot(nodes(v2("R1"), v2("R2", {key: "another"})));
  go(key); later(key, 1);
  assert.equal(go(key).ok, false);
  assert.match(key.trace.filter(t => t.event === "ikev2").map(t => t.detail).join("\n"), /authentication failed/i);
  const prop = boot(nodes(v2("R1", {proposals: {A: {encryption: "aes-256", integrity: "sha256", group: 14}}}), v2("R2", {proposals: {B: {encryption: "aes-256", integrity: "sha256", group: 19}}})));
  go(prop); later(prop, 1);
  assert.match(prop.trace.filter(t => t.event === "ikev2").map(t => t.detail).join("\n"), /no IKEv2 proposal/i);
  assert.equal(go(prop).ok, false);
});

/** R1 and R2 joined by GRE with OSPF, the tunnel protected by an IPsec profile. */
function protectedTunnel(k2 = KEY) {
  const end = (r, n, key) => ({
    ifaces: {eth0: r === "R1" ? "10.1.0.1/24" : "198.51.100.1/30", eth1: r === "R1" ? "203.0.113.1/30" : "10.2.0.1/24", Tunnel0: `172.16.0.${n}/30`},
    tunnels: {Tunnel0: {source: out[r], destination: wan[other[r]], protection: "PROT"}},
    ospf: {routerId: `${n}.${n}.${n}.${n}`, networks: ["172.16.0.0/30", lan[r]]},
    crypto: {isakmp: {policies: policy, keys: {[wan[other[r]]]: key}}, transformSets: ts({mode: "transport"}), profiles: {PROT: {transformSet: "TS"}}},
  });
  return nodes(end("R1", 1, KEY), end("R2", 2, k2));
}

test("OSPF forms a neighbor over a protected tunnel and the provider sees only ESP", () => {
  const spec = protectedTunnel();
  assert.ok(validateSpec(spec).ok, JSON.stringify(validateSpec(spec).errors));
  const net = boot(spec), seen = tap(net);
  later(net, 60);
  assert.equal(go(net).ok, true);
  assert.ok(seen.some(x => x.f.ip?.proto === "esp"));
  assert.ok(!seen.some(x => x.f.ip?.proto === "gre"), "no GRE in the clear");
  assert.equal(net.node("R1").ipsec.ipsecSas()[0].iface, "Tunnel0");
  assert.equal(seen.find(x => x.from === "R1:eth1" && x.f.ip?.esp).f.ip.ttl, 255, "transport mode keeps the GRE packet's own IP header");
  const bad = boot(protectedTunnel("another"));
  later(bad, 60);
  assert.equal(go(bad).ok, false);
  assert.ok(!bad.node("R1").ospf.table.some(r => r.net === "10.2.0.0"));
});
