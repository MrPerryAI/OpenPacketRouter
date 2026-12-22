// Access lists by the protocol names gre and esp, and an access list and NAT on a tunnel interface.
import test from "node:test";
import assert from "node:assert/strict";
import {Network, ping, validateSpec} from "../src/index.js";

const net24 = (a, b) => ({[a]: b});
/** H1 - R1 - ISP - R2 - H2. The provider knows nothing of the two LANs; R1 and R2 join them with a tunnel. */
function vpn({r1 = {}, r2 = {}, t1 = {}, t2 = {}, isp = {}} = {}) {
  return {version: 1, nodes: [
    {name: "H1", kind: "host", ifaces: net24("eth0", "10.1.0.10/24"), gw: "10.1.0.1"},
    {name: "R1", kind: "router", ifaces: {eth0: "10.1.0.1/24", eth1: "203.0.113.1/30", Tunnel0: "172.16.0.1/30"},
      routes: [["0.0.0.0/0", "203.0.113.2"], ["10.2.0.0/24", "172.16.0.2"]], tunnels: {Tunnel0: {source: "eth1", destination: "198.51.100.1", ...t1}}, ...r1},
    {name: "ISP", kind: "router", ifaces: {eth0: "203.0.113.2/30", eth1: "198.51.100.2/30"}, ...isp},
    {name: "R2", kind: "router", ifaces: {eth0: "198.51.100.1/30", eth1: "10.2.0.1/24", Tunnel0: "172.16.0.2/30"},
      routes: [["0.0.0.0/0", "198.51.100.2"], ["10.1.0.0/24", "172.16.0.1"]], tunnels: {Tunnel0: {source: "198.51.100.1", destination: "203.0.113.1", ...t2}}, ...r2},
    {name: "H2", kind: "host", ifaces: net24("eth0", "10.2.0.10/24"), gw: "10.2.0.1"},
  ], links: [["H1:eth0", "R1:eth0"], ["R1:eth1", "ISP:eth0"], ["ISP:eth1", "R2:eth0"], ["R2:eth1", "H2:eth0"]]};
}

const boot = spec => { const net = Network.fromSpec(spec); net._start(); net.run(net.time + 1); return net; };
const tap = net => { const seen = []; net.taps.add((n, i, f) => seen.push({from: `${n.name}:${i}`, f})); return seen; };
const acl = (lists, bind) => ({acl: {lists, bind}});

test("a list may name gre and esp", () => {
  const spec = vpn({isp: acl({F: [{action: "deny", proto: "esp"}, {action: "permit", proto: "gre", src: "203.0.113.1", dst: "198.51.100.1"}]}, {eth0: {in: "F"}})});
  const v = validateSpec(spec);
  assert.ok(v.ok, JSON.stringify(v.errors));
  assert.equal(validateSpec(vpn({isp: acl({F: [{action: "permit", proto: "gre", dport: 80}]}, {})})).ok, false, "gre has no ports");
});

test("a provider that denies gre stops the tunnel and nothing else", () => {
  const net = boot(vpn({isp: acl({F: [{action: "deny", proto: "gre"}, {action: "permit", proto: "ip"}]}, {eth0: {in: "F"}})}));
  assert.equal(ping(net, "H1", "10.2.0.10").ok, false);
  assert.equal(ping(net, "R1", "198.51.100.1").ok, true);
  assert.ok(net.node("ISP").acl.counters().F[0].matches > 0);
});

test("a list on the tunnel filters what comes out of it, not the GRE around it", () => {
  const net = boot(vpn({r2: {routes: [["0.0.0.0/0", "198.51.100.2"], ["10.1.0.0/24", "172.16.0.1"]],
    ...acl({T: [{action: "deny", proto: "icmp", dst: "10.2.0.10"}, {action: "permit", proto: "ip"}]}, {Tunnel0: {in: "T"}})}}));
  assert.equal(ping(net, "H1", "10.2.0.10").ok, false);
  assert.equal(net.node("R2").acl.counters().T[0].matches > 0, true);
  assert.equal(ping(net, "H1", "10.2.0.1").ok, true);
});

test("a list leaving the tunnel sees the inner packet", () => {
  const net = boot(vpn({r1: {routes: [["0.0.0.0/0", "203.0.113.2"], ["10.2.0.0/24", "172.16.0.2"]],
    ...acl({T: [{action: "deny", proto: "ip", src: "10.1.0.0/24"}, {action: "permit", proto: "ip"}]}, {Tunnel0: {out: "T"}})}}));
  const seen = tap(net);
  assert.equal(ping(net, "H1", "10.2.0.10").ok, false);
  assert.ok(!seen.some(x => x.from === "R1:eth1" && x.f.ip?.gre), "nothing was wrapped");
});

test("NAT with the tunnel as the outside gives inner packets the tunnel address", () => {
  const net = boot(vpn({r1: {routes: [["0.0.0.0/0", "203.0.113.2"], ["10.2.0.0/24", "172.16.0.2"]],
    nat: {inside: ["eth0"], outside: ["Tunnel0"], overload: true}}}));
  const seen = tap(net);
  assert.equal(ping(net, "H1", "10.2.0.10").ok, true);
  assert.equal(seen.find(x => x.from === "R1:eth1" && x.f.ip?.gre).f.ip.gre.inner.src, "172.16.0.1");
});

test("NAT on the provider side leaves the router's own GRE and the tunnelled LAN addresses alone", () => {
  const net = boot(vpn({r1: {routes: [["0.0.0.0/0", "203.0.113.2"], ["10.2.0.0/24", "172.16.0.2"]],
    nat: {inside: ["eth0"], outside: ["eth1"], overload: true}}}));
  const seen = tap(net);
  assert.equal(ping(net, "H1", "10.2.0.10").ok, true);
  const outer = seen.find(x => x.from === "R1:eth1" && x.f.ip?.gre).f.ip;
  assert.equal(outer.src, "203.0.113.1");
  assert.equal(outer.gre.inner.src, "10.1.0.10");
});
