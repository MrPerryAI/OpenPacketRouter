// DHCP and DNS end to end (teaching model, not compared with Linux frame for frame): clients start by themselves, leases are kept,
// renewed, rebound, expired and released; a router serves one pool per attached LAN and can relay another; names are resolved with real DNS queries.
import test from "node:test";
import assert from "node:assert/strict";
import {Network, loadSpec, runActions, validateSpec, validateActions, dhcpBindings, dhcpClientInfo, resolve, ACTIONS} from "../src/index.js";

const lan = (over = {}) => ({version: 1, name: "t", nodes: [
  {name: "SW", kind: "switch"},
  {name: "SRV", kind: "server", ifaces: {eth0: "10.0.0.2/24"}, services: {dhcp: {range: ["10.0.0.100", "10.0.0.110"], lease: 60, router: "10.0.0.1", dns: "10.0.0.2", ...over}, dns: {"www.lan": "10.0.0.2"}}},
  {name: "PC1", kind: "host", ifaces: {eth0: "dhcp"}},
  {name: "PC2", kind: "host", ifaces: {eth0: "dhcp"}},
], links: [["SRV:eth0", "SW:p1"], ["PC1:eth0", "SW:p2"], ["PC2:eth0", "SW:p3"]]});
const live = spec => { const net = loadSpec(spec); net.run(5); return net; };

test("a client in DHCP mode gets its lease by itself: no action, two clients, different addresses, router and DNS kept", () => {
  assert.ok(validateSpec(lan()).ok);
  const net = live(lan());
  const [a, b] = ["PC1", "PC2"].map(n => dhcpClientInfo(net.node(n))[0]);
  assert.equal(a.state, "bound"); assert.equal(b.state, "bound");
  assert.notEqual(a.ip, b.ip);
  assert.equal(a.router, "10.0.0.1"); assert.equal(a.dns, "10.0.0.2");
  assert.deepEqual(net.node("PC1").nameServers(), ["10.0.0.2"]);
  assert.equal(dhcpBindings(net.node("SRV")).length, 2);
});

test("a run with no dhcp action waits for the leases; one that scripts dhcp is left alone", () => {
  const [r] = runActions(lan(), [{do: "ping", src: "PC1", dst: "10.0.0.2"}]);
  assert.equal(r.result.ok, true);
  const [d] = runActions(lan(), [{do: "dhcp", src: "PC1"}]);
  assert.equal(d.result.ok, true);                      // the scripted exchange is the only one: PC2 did not take an address by itself
  assert.equal(d.frames["PC2:eth0>SW:p3"], undefined);
});

test("renew at T1 (unicast REQUEST), rebind at T2 (broadcast) when the server is gone, expiry at the end of the lease", () => {
  const net = live(lan());
  const c = net.node("PC1"), lease = () => dhcpClientInfo(c)[0];
  const first = lease().bound;
  net.run(first + 31);                                   // past T1 = 30 s
  assert.equal(lease().state, "bound"); assert.ok(lease().bound > first, "renewed");
  assert.ok(net.trace.some(e => e.node === "PC1" && /renewing/.test(e.detail)));
  net.setLink("SRV:eth0", false);                        // the server disappears
  const at = lease().bound; net.run(at + 53);            // T2 = 52.5 s
  assert.equal(lease().state, "rebinding");
  assert.ok(net.trace.some(e => e.node === "PC1" && /rebinding/.test(e.detail)));
  net.run(at + 61);                                      // lease over
  assert.equal(c.ifaces.eth0.ip, undefined); assert.equal(lease().state, "discovering");
  assert.deepEqual(c.nameServers(), []);
  assert.ok(!c.routes.some(r => r.dhcp));
  net.setLink("SRV:eth0", true); net.run(net.time + 8);  // carrier is back: a new lease
  assert.equal(lease().state, "bound");
});

test("the server expires bindings and frees the address; a release frees it at once", () => {
  const net = live(lan({lease: 20, range: ["10.0.0.100", "10.0.0.100"]}));
  assert.equal(dhcpClientInfo(net.node("PC1"))[0].state, "bound");
  assert.equal(dhcpClientInfo(net.node("PC2"))[0].state, "discovering");   // a one-address pool: PC2 waits
  net.run(net.time + 40);
  assert.ok(["PC1", "PC2"].some(n => dhcpClientInfo(net.node(n))[0].state === "bound"));
  assert.equal(dhcpBindings(net.node("SRV")).length, 1);
  const holder = dhcpClientInfo(net.node("PC1"))[0].state === "bound" ? "PC1" : "PC2", rel = ACTIONS.dhcpRelease.run(net, {src: holder});
  assert.equal(rel.ok, true); assert.equal(rel.released, "10.0.0.100");
  assert.equal(dhcpBindings(net.node("SRV")).length, 0);
});

test("ipconfig /release then /renew actions", () => {
  const net = live(lan());
  const r = ACTIONS.dhcpRelease.run(net, {src: "PC1"});
  assert.equal(r.ok, true);
  assert.equal(net.node("PC1").ifaces.eth0.ip, undefined);
  assert.equal(dhcpBindings(net.node("SRV")).length, 1);
  const n = ACTIONS.dhcpRenew.run(net, {src: "PC1"});
  assert.equal(n.ok, true); assert.ok(net.node("PC1").ifaces.eth0.ip);
  const again = ACTIONS.dhcpRenew.run(net, {src: "PC1"});
  assert.equal(again.renewed, true);
});

test("per-pool lease is honoured (a relayed or second pool no longer takes the first pool's)", () => {
  const spec = lan({pools: [{range: ["10.0.1.100", "10.0.1.110"], lease: 120, name: "B"}], name: "A"});
  spec.nodes[1].ifaces.eth1 = "10.0.1.2/24"; spec.nodes.push({name: "PC3", kind: "host", ifaces: {eth0: "dhcp"}}); spec.links.push(["SRV:eth1", "SW:p4"], ["PC3:eth0", "SW:p5"]);
  assert.ok(validateSpec(spec).ok, JSON.stringify(validateSpec(spec).errors));
  // same switch, two subnets: a client's broadcast reaches both server interfaces; each answers from its own pool
  const net = live(spec);
  const rows = dhcpBindings(net.node("SRV"));
  assert.ok(rows.some(b => b.pool === "A" && b.lease === 60));
});

test("a router serves two LANs with one pool each, chosen by the interface the request arrived on", () => {
  const spec = {version: 1, name: "two", nodes: [
    {name: "R", kind: "router", ifaces: {a: "10.0.1.1/24", b: "10.0.2.1/24"}, services: {dhcp: {name: "LAN-A", range: ["10.0.1.50", "10.0.1.60"], router: "10.0.1.1", dns: "10.0.1.1", lease: 300,
      pools: [{name: "LAN-B", range: ["10.0.2.50", "10.0.2.60"], router: "10.0.2.1", lease: 900}]}}},
    {name: "SA", kind: "switch"}, {name: "SB", kind: "switch"},
    {name: "PA", kind: "host", ifaces: {eth0: "dhcp"}}, {name: "PB", kind: "host", ifaces: {eth0: "dhcp"}},
  ], links: [["R:a", "SA:p1"], ["PA:eth0", "SA:p2"], ["R:b", "SB:p1"], ["PB:eth0", "SB:p2"]]};
  assert.ok(validateSpec(spec).ok, JSON.stringify(validateSpec(spec).errors));
  const net = live(spec);
  const pa = dhcpClientInfo(net.node("PA"))[0], pb = dhcpClientInfo(net.node("PB"))[0];
  assert.match(pa.ip, /^10\.0\.1\.5/); assert.match(pb.ip, /^10\.0\.2\.5/);
  assert.equal(pa.lease, 300); assert.equal(pb.lease, 900); assert.equal(pb.router, "10.0.2.1");
  assert.deepEqual(dhcpBindings(net.node("R")).map(b => b.pool).sort(), ["LAN-A", "LAN-B"]);
  const [r] = runActions(spec, [{do: "ping", src: "PA", dst: "10.0.2.1"}]);
  assert.equal(r.result.ok, true);
});

test("a router serves one LAN and relays another, with two helper targets on the relayed interface", () => {
  const spec = {version: 1, name: "mixed", nodes: [
    {name: "R", kind: "router", ifaces: {a: "10.0.1.1/24", b: "10.0.2.1/24", up: "10.0.9.1/24"},
      services: {dhcp: {range: ["10.0.1.50", "10.0.1.60"], router: "10.0.1.1"}, dhcpRelay: {helpers: {b: ["10.0.9.2", "10.0.9.3"]}}}},
    {name: "SA", kind: "switch"}, {name: "SB", kind: "switch"}, {name: "SU", kind: "switch"},
    {name: "PA", kind: "host", ifaces: {eth0: "dhcp"}}, {name: "PB", kind: "host", ifaces: {eth0: "dhcp"}},
    {name: "S1", kind: "server", ifaces: {eth0: "10.0.9.2/24"}, gw: "10.0.9.1", services: {dhcp: {range: ["10.0.9.100", "10.0.9.110"], pools: [{range: ["10.0.2.100", "10.0.2.110"], mask: "255.255.255.0", router: "10.0.2.1"}]}}},
    {name: "S2", kind: "server", ifaces: {eth0: "10.0.9.3/24"}, gw: "10.0.9.1", services: {dhcp: {range: ["10.0.9.120", "10.0.9.130"], pools: [{range: ["10.0.2.120", "10.0.2.130"], router: "10.0.2.1"}]}}},
  ], links: [["R:a", "SA:p1"], ["PA:eth0", "SA:p2"], ["R:b", "SB:p1"], ["PB:eth0", "SB:p2"], ["R:up", "SU:p1"], ["S1:eth0", "SU:p2"], ["S2:eth0", "SU:p3"]]};
  const v = validateSpec(spec); assert.ok(v.ok, JSON.stringify(v.errors));
  const net = live(spec);
  assert.match(dhcpClientInfo(net.node("PA"))[0].ip, /^10\.0\.1\./);          // served by R itself
  assert.match(dhcpClientInfo(net.node("PB"))[0].ip, /^10\.0\.2\.1[0-3]/);     // relayed to the servers behind R
  assert.ok(net.trace.filter(e => e.event === "dhcp-relay" && /DISCOVER/.test(e.detail)).length >= 2, "both helpers were asked");
  assert.ok(!net.trace.some(e => e.node === "R" && e.event === "dhcp-relay" && /on a/.test(e.detail)), "the served LAN is not relayed");
});

test("DNS: a static name server, a name server from DHCP, ping and http by name send a real UDP 53 query first", () => {
  const spec = {version: 1, name: "dns", nodes: [
    {name: "SW", kind: "switch"},
    {name: "SRV", kind: "server", ifaces: {eth0: "10.0.0.2/24"}, services: {dhcp: {range: ["10.0.0.100", "10.0.0.110"], router: "10.0.0.1", dns: "10.0.0.3"}}},
    {name: "NS", kind: "server", ifaces: {eth0: "10.0.0.3/24"}, services: {dns: {"web.lan": "10.0.0.4"}}},
    {name: "WEB", kind: "server", ifaces: {eth0: "10.0.0.4/24"}, services: {tcp: {"80": "http"}, http: {"/": "hello from web"}}},
    {name: "PC", kind: "host", ifaces: {eth0: "dhcp"}},
    {name: "ST", kind: "host", ifaces: {eth0: "10.0.0.50/24"}, nameServer: "10.0.0.3"},
    {name: "NONE", kind: "host", ifaces: {eth0: "10.0.0.51/24"}},
  ], links: [["SRV:eth0", "SW:p1"], ["NS:eth0", "SW:p2"], ["WEB:eth0", "SW:p3"], ["PC:eth0", "SW:p4"], ["ST:eth0", "SW:p5"], ["NONE:eth0", "SW:p6"]]};
  assert.ok(validateSpec(spec).ok, JSON.stringify(validateSpec(spec).errors));
  const out = runActions(spec, [
    {do: "ping", src: "PC", dst: "web.lan"}, {do: "ping", src: "ST", dst: "WEB.LAN"}, {do: "tcp", src: "PC", dst: "web.lan", port: 80, http: "/", body: true},
    {do: "ping", src: "ST", dst: "nope.lan"}, {do: "ping", src: "NONE", dst: "web.lan"}, {do: "nslookup", src: "ST", name: "web.lan"}, {do: "dns", src: "NONE", name: "web.lan"},
  ], {trace: true});
  assert.deepEqual([out[0].result.ok, out[0].result.address, out[0].result.server], [true, "10.0.0.4", "10.0.0.3"]);
  assert.ok(out[0].trace.findIndex(e => e.event === "dns") < out[0].trace.findIndex(e => e.event === "echo-reply"), "the DNS query comes before the ping");
  assert.equal(out[1].result.ok, true);
  assert.deepEqual([out[2].result.ok, out[2].result.status, out[2].result.body, out[2].result.name], [true, 200, "hello from web", "web.lan"]);
  assert.equal(out[3].result.ok, false); assert.match(out[3].result.error, /unknown host/);
  assert.equal(out[4].result.ok, false); assert.match(out[4].result.error, /no name server configured/);
  assert.ok(!out[4].trace.some(e => e.event === "dns"), "nothing is sent when no name server is known");
  assert.equal(out[5].result.address, "10.0.0.4");
  assert.match(out[6].result.error, /no name server/);
  assert.equal(validateSpec({...spec, nodes: spec.nodes.map(n => n.name === "ST" ? {...n, nameServer: "x"} : n)}).ok, false);
});

test("validation: relay and pool checks", () => {
  const bad = relay => { const s = lan(); s.nodes[1].services.dhcpRelay = relay; return validateSpec(s); };
  assert.match(bad({server: "10.0.0.9"}).errors[0].message, /serves DHCP and relays it/);
  assert.equal(bad({server: "10.0.0.9", clients: ["eth0"]}).ok, true);
  assert.equal(bad({helpers: {eth0: ["10.0.0.9", "10.0.0.8"]}}).ok, true);
  assert.equal(bad({helpers: {nope: ["10.0.0.9"]}}).ok, false);
  const s = lan({lease: 0}); assert.equal(validateSpec(s).ok, false);
});

test("a Layer 3 switch: an SVI asks DHCP for its address, and relays DHCP for another SVI", () => {
  const spec = {version: 1, name: "l3sw", nodes: [
    {name: "SW", kind: "switch", vlans: {p1: {access: 10}, p2: {access: 20}, p3: {access: 30}, p4: {access: 30}},
      ifaces: {vlan10: "dhcp", vlan20: "10.0.20.1/24", vlan30: "10.0.30.1/24"}, services: {dhcpRelay: {helpers: {vlan20: ["10.0.30.2"]}}}},
    {name: "SRV", kind: "server", ifaces: {eth0: "10.0.30.2/24"}, gw: "10.0.30.1", services: {dhcp: {range: ["10.0.30.100", "10.0.30.110"], router: "10.0.30.1", pools: [{range: ["10.0.20.100", "10.0.20.110"], router: "10.0.20.1"}]}}},
    {name: "UP", kind: "router", ifaces: {a: "10.0.10.1/24"}, services: {dhcp: {range: ["10.0.10.50", "10.0.10.60"], router: "10.0.10.1"}}},
    {name: "PC", kind: "host", ifaces: {eth0: "dhcp"}},
  ], links: [["UP:a", "SW:p1"], ["PC:eth0", "SW:p2"], ["SRV:eth0", "SW:p3"]]};
  const v = validateSpec(spec); assert.ok(v.ok, JSON.stringify(v.errors));
  const net = live(spec);
  const svi = dhcpClientInfo(net.node("SW").l3)[0];
  assert.equal(svi.state, "bound"); assert.match(svi.ip, /^10\.0\.10\.5/);
  assert.match(dhcpClientInfo(net.node("PC"))[0].ip, /^10\.0\.20\.10/);   // relayed by the switch from VLAN 20 to the server in VLAN 30
  assert.equal(validateSpec({...spec, nodes: spec.nodes.map(n => n.name === "SW" ? {...n, services: {dhcp: {range: ["10.0.1.1", "10.0.1.2"]}}} : n)}).ok, false);
});

test("renew: when the leasing server has moved, the client asks again; with no server at all it keeps its lease", () => {
  const net = live(lan({lease: 600})), pc = net.node("PC1"), before = pc.ifaces.eth0.ip;
  net.setLink("SRV:eth0", false);
  assert.equal(ACTIONS.dhcpRenew.run(net, {src: "PC1"}).ok, false);
  assert.equal(pc.ifaces.eth0.ip, before);
  assert.equal(dhcpClientInfo(pc)[0].state, "bound");
  const moved = live(lan({lease: 600}));
  moved.node("PC1").ifaces.eth0.dhcpLease.server = "10.0.0.9";   // the address it leased from no longer answers
  const r = ACTIONS.dhcpRenew.run(moved, {src: "PC1"});
  assert.equal(r.ok, true);
  assert.equal(r.server, "10.0.0.2");
  assert.equal(dhcpClientInfo(moved.node("PC1"))[0].state, "bound");
});

test("renew: an unanswered renew leaves the lease and its renew, rebind and expiry times as they were", () => {
  const events = net => net.trace.filter(e => e.node === "PC1" && /^(renewing|rebinding)|lease expired/.test(e.detail)).map(e => `${Math.round(e.t)} ${e.detail}`);
  for (const at of [100, 400, 560]) {   // bound, renewing (past T1) and rebinding (past T2) of a 600 s lease
    const [asked, left] = [live(lan({lease: 600})), live(lan({lease: 600}))];
    for (const net of [asked, left]) { net.setLink("SRV:eth0", false); net.run(at); }
    const before = dhcpClientInfo(asked.node("PC1"))[0];
    assert.equal(ACTIONS.dhcpRenew.run(asked, {src: "PC1"}).ok, false);
    assert.equal(dhcpClientInfo(asked.node("PC1"))[0].ip, before.ip);
    if (at !== 100) assert.equal(dhcpClientInfo(asked.node("PC1"))[0].state, before.state, `state at ${at}`);
    for (const net of [asked, left]) net.run(590);
    const kinds = net => new Set(events(net).map(e => e.replace(/^\d+ /, "").split(" ")[0]));
    assert.deepEqual(kinds(asked), kinds(left), `at ${at}`);
    const last = net => events(net).filter(e => e.includes("rebinding")).length;
    assert.ok(last(asked) >= last(left), `at ${at}: rebinding goes on`);
    // the server is back before the lease ends: the client keeps its address by itself
    asked.setLink("SRV:eth0", true);
    asked.run(603);
    assert.equal(dhcpClientInfo(asked.node("PC1"))[0].ip, before.ip);
    for (const net of [left]) { net.run(700); assert.equal(net.node("PC1").ifaces.eth0.ip, undefined, "expires"); }
  }
});

test("renew: a new address from another server replaces the old one, its route and its timers", () => {
  const spec = lan({lease: 600});
  spec.nodes.push({name: "SRV2", kind: "server", ifaces: {eth0: "10.0.0.3/24"}, services: {dhcp: {range: ["10.0.0.150", "10.0.0.160"], lease: 600, router: "10.0.0.3"}}});
  spec.links.push(["SRV2:eth0", "SW:p4"]);
  const net = loadSpec(spec);
  net.setLink("SRV2:eth0", false); net.run(5);
  const pc = net.node("PC1"), old = pc.ifaces.eth0.ip;
  net.setLink("SRV:eth0", false); net.setLink("SRV2:eth0", true); net.run(40);
  const r = ACTIONS.dhcpRenew.run(net, {src: "PC1"});
  assert.equal(r.ok, true);
  assert.notEqual(r.ip, old);
  assert.equal(pc.ifaces.eth0.ip, r.ip);
  assert.deepEqual(pc.routes.filter(x => x.dhcp === "eth0").map(x => x.via), ["10.0.0.3"]);
  net.run(net.time + 250);
  assert.equal(pc.ifaces.eth0.ip, r.ip, "the old lease's timers do not take the new address away");
});
