// Switching and routing: OSPF changes on a running router, DHCP address conflicts, NAT timers, static EtherChannel
// mistakes, equal-cost paths and a few command line details.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {validateSpec} from "../../engine/src/spec.js";

function lab(spec) {
  const b = engineBackend(spec), sessions = {};
  const session = d => sessions[d] ||= createSession(b, d, {mode: "priv"});
  /** Run commands on a device; a refused one fails the test. */
  const cfg = (d, ...lines) => { for (const l of ["configure terminal", ...lines, "end"]) { const o = session(d).exec(l).output; assert.ok(!/^%|\^/m.test(o), `${d}# ${l}: ${o}`); } };
  const exec = (d, line) => session(d).exec(line).output;
  const run = seconds => { const n = b.network(), end = n.time + seconds; n.run(end); if (n.time < end) n.time = end; };
  const node = d => b.network().nodes.get(d);
  const trace = () => { const seen = [], n = b.network(), log = n.log.bind(n); n.log = (who, event, detail) => { seen.push({who, event, detail}); return log(who, event, detail); }; return seen; };
  return {b, cfg, exec, run, node, trace, session};
}
const host = (name, ip, extra = {}) => ({name, kind: "host", ifaces: {e: ip}, ...extra});
const addresses = (l, d) => Object.values(l.node(d).ifaces).map(i => i.ip);
const conflicts = (l, d) => JSON.parse(l.exec(d, "show ip dhcp conflict | json")).map(r => r.ip);

// ---------------------------------------------------------------- OSPF

const router = (name, ifaces, ospf = {networks: ["10.0.0.0/8"]}) => ({name, kind: "router", ifaces, ospf});
const vee = ospf => ({version: 1, nodes: [router("R1", {a: "10.12.0.1/24", b: "10.13.0.1/24"}, ospf), router("R2", {a: "10.12.0.2/24"}), router("R3", {b: "10.13.0.3/24"})],
  links: [["R1:a", "R2:a"], ["R1:b", "R3:b"]]});
const neighbors = (l, d) => l.node(d).ospf.neighbors().map(n => `${n.address} ${n.state}`).sort();
const changes = (seen, who) => seen.filter(x => x.who === who && x.event === "ospf-nbr" && /→/.test(x.detail)).map(x => x.detail);

function md5Lab() {
  const l = lab(vee()); l.run(60);
  for (const d of ["R1", "R2"]) l.cfg(d, "interface a", "ip ospf authentication message-digest", "ip ospf message-digest-key 1 md5 secret");
  l.run(90);
  assert.deepEqual(neighbors(l, "R1"), ["10.12.0.2 Full", "10.13.0.3 Full"]);
  return l;
}

test("adding and removing MD5 keys in turn keeps every neighbor up", () => {
  const l = md5Lab(), seen = l.trace();
  l.cfg("R1", "interface a", "ip ospf message-digest-key 2 md5 newer"); l.run(120);
  assert.deepEqual(changes(seen, "R1"), [], "R1 keeps its neighbors while R2 has only the old key");
  assert.deepEqual(changes(seen, "R2"), []);
  l.cfg("R2", "interface a", "ip ospf message-digest-key 2 md5 newer"); l.run(120);
  l.cfg("R1", "interface a", "no ip ospf message-digest-key 1"); l.run(60);
  l.cfg("R2", "interface a", "no ip ospf message-digest-key 1"); l.run(120);
  assert.deepEqual(changes(seen, "R1"), []);
  assert.deepEqual(changes(seen, "R2"), []);
  assert.deepEqual(changes(seen, "R3"), []);
  assert.deepEqual(neighbors(l, "R1"), ["10.12.0.2 Full", "10.13.0.3 Full"]);
});

test("while a neighbor lacks the newest key, packets go out with each key; afterwards only with the newest", () => {
  const l = md5Lab();
  const net = l.b.network(), sent = [], send = net._transmit.bind(net);
  net._transmit = (node, ifname, f) => { if (node.name === "R1" && ifname === "a" && f.ip?.ospf?.type === "hello") sent.push(f.ip.ospf.auth.keyId); return send(node, ifname, f); };
  l.cfg("R1", "interface a", "ip ospf message-digest-key 2 md5 newer"); l.run(30);
  assert.deepEqual([...new Set(sent)].sort(), [1, 2]);
  l.cfg("R2", "interface a", "ip ospf message-digest-key 2 md5 newer"); l.run(30);
  sent.length = 0; l.run(40);
  assert.deepEqual([...new Set(sent)], [2]);
});

test("the newest key is the one added last, also when its number is lower, and running-config keeps that", () => {
  const l = lab(vee()); l.run(60);
  for (const d of ["R1", "R2"]) l.cfg(d, "interface a", "ip ospf authentication message-digest", "ip ospf message-digest-key 5 md5 secret");
  l.run(90);
  const seen = l.trace();
  for (const d of ["R1", "R2"]) { l.cfg(d, "interface a", "ip ospf message-digest-key 3 md5 newer"); l.run(60); }
  const text = l.exec("R1", "show running-config");
  assert.ok(text.indexOf("message-digest-key 5 md5") < text.indexOf("message-digest-key 3 md5"), text);
  for (const d of ["R1", "R2"]) { l.cfg(d, "interface a", "no ip ospf message-digest-key 5"); l.run(60); }
  assert.deepEqual(changes(seen, "R1"), []);
  assert.deepEqual(changes(seen, "R2"), []);
});

test("an authentication change on one link leaves the neighbor on the other link alone", () => {
  const l = lab(vee()); l.run(60);
  const seen = l.trace();
  l.cfg("R1", "interface a", "ip ospf authentication", "ip ospf authentication-key pass"); l.run(90);
  assert.deepEqual(changes(seen, "R3"), []);
  assert.ok(changes(seen, "R1").every(x => x.includes("10.12.0.2")), changes(seen, "R1").join("\n"));
  l.cfg("R2", "interface a", "ip ospf authentication", "ip ospf authentication-key pass"); l.run(90);
  assert.deepEqual(neighbors(l, "R1"), ["10.12.0.2 Full", "10.13.0.3 Full"]);
});

test("making one area a stub area resets only that area's neighbors, and matches a fresh network", () => {
  const ospf = {networks: [{network: "10.12.0.0/24", area: 0}, {network: "10.13.0.0/24", area: 1}]};
  const spec = vee(ospf); spec.nodes[2].ospf = {networks: [{network: "10.0.0.0/8", area: 1}]};
  const l = lab(spec); l.run(90);
  const seen = l.trace();
  l.cfg("R1", "router ospf 1", "area 1 stub"); l.run(5);
  l.cfg("R3", "router ospf 1", "area 1 stub"); l.run(120);
  assert.deepEqual(changes(seen, "R2"), []);
  assert.ok(changes(seen, "R1").every(x => x.includes("10.13.0.3")), changes(seen, "R1").join("\n"));
  assert.deepEqual(neighbors(l, "R1"), ["10.12.0.2 Full", "10.13.0.3 Full"]);
  const fresh = lab(l.b.spec()); fresh.run(180);
  for (const d of ["R1", "R2", "R3"]) assert.equal(l.exec(d, "show ip route"), fresh.exec(d, "show ip route"), d);
});

test("an area written as 1 in a project is the same area on the command line", () => {
  const spec = vee({networks: [{network: "10.0.0.0/8", area: 1}], areas: {"1": {type: "stub"}}});
  const l = lab(spec);
  assert.match(l.exec("R1", "show running-config"), /area 1 stub|area 0\.0\.0\.1 stub/);
  l.cfg("R1", "router ospf 1", "no area 1 stub");
  assert.doesNotMatch(l.exec("R1", "show running-config"), /stub/);
});

test("a router only in stub areas warns about redistribution and originates no external routes", () => {
  const spec = vee({networks: [{network: "10.0.0.0/8", area: 1}], areas: {"0.0.0.1": {type: "stub"}}});
  const l = lab(spec); l.run(60);
  l.session("R1").exec("configure terminal"); l.session("R1").exec("router ospf 1");
  assert.match(l.session("R1").exec("default-information originate always").output, /stub area/i);
  l.session("R1").exec("end"); l.run(30);
  assert.doesNotMatch(l.exec("R1", "show ip ospf database"), /external|\b5\b.*0\.0\.0\.0/i);
  assert.equal([...l.node("R1").ospf.lsdb.values()].filter(x => x.type === 5).length, 0);
});

test("with maximum-paths 1, show ip ospf route lists one path", () => {
  const both = {a: "10.1.0.1/24", b: "10.2.0.1/24"};
  const spec = {version: 1, nodes: [router("R1", both), router("R2", {a: "10.1.0.2/24", b: "10.2.0.2/24", c: "10.9.0.1/24"}), host("H", "10.9.0.5/24")],
    links: [["R1:a", "R2:a"], ["R1:b", "R2:b"], ["R2:c", "H:e"]]};
  const l = lab(spec); l.run(60);
  const via = () => JSON.parse(l.exec("R1", "show ip ospf route | json")).find(r => r.network === "10.9.0.0/24").via.length;
  assert.equal(via(), 2);
  l.cfg("R1", "router ospf 1", "maximum-paths 1"); l.run(10);
  assert.equal(via(), 1);
});

test("equal-cost paths are shared by related flows", () => {
  const spec = {version: 1, nodes: [router("R1", {l: "10.1.0.1/24", a: "10.12.0.1/24", b: "10.21.0.1/24"}), router("R2", {a: "10.12.0.2/24", b: "10.21.0.2/24", c: "10.3.0.1/24"}), host("H", "10.3.0.5/24")],
    links: [["R1:a", "R2:a"], ["R1:b", "R2:b"], ["R2:c", "H:e"]]};
  const l = lab(spec); l.run(60);
  const r = l.node("R1"), counts = {};
  for (let i = 2; i < 92; i++) { const h = r.route(`10.3.0.${i}`, false, {src: `10.1.0.${i}`, proto: "icmp"}); counts[h.iface] = (counts[h.iface] || 0) + 1; }
  assert.ok(counts.a >= 25 && counts.b >= 25, JSON.stringify(counts));
});

// ---------------------------------------------------------------- DHCP

const dhcpRouter = (extra = {}) => ({name: "R", kind: "router", ifaces: {g0: "10.0.0.1/24"}, ...extra});
const startPool = (l, d = "R") => l.cfg(d, "ip dhcp pool L", "network 10.0.0.0 255.255.255.0", "default-router 10.0.0.1");
/** `taken` holds 10.0.0.2 somewhere on the client's network: the client must get another address. */
function skips(l, client = "PC") {
  assert.deepEqual(addresses(l, client), ["10.0.0.3"]);
  assert.deepEqual(conflicts(l, "R"), ["10.0.0.2"]);
}

test("conflict: a static address across a static EtherChannel", () => {
  const l = lab({version: 1, nodes: [dhcpRouter(), {name: "A", kind: "switch"}, {name: "B", kind: "switch"}, host("BAD", "10.0.0.2/24"), host("PC", "dhcp")],
    links: [["R:g0", "A:p9"], ["A:p1", "B:p1"], ["A:p2", "B:p2"], ["BAD:e", "B:p3"], ["PC:e", "A:p4"]]});
  for (const d of ["A", "B"]) l.cfg(d, "interface range p1 - 2", "channel-group 1 mode on");
  l.run(30); startPool(l); l.run(90);
  skips(l);
});

test("conflict: a static address behind a hub and across a trunk on a layer 3 switch", () => {
  const l = lab({version: 1, nodes: [{name: "R", kind: "switch", ifaces: {vlan10: "10.0.0.1/24"}, vlans: {p1: {trunk: [10]}}},
    {name: "A", kind: "switch", vlans: {p1: {trunk: [10]}, p2: {access: 10}, p3: {access: 10}}}, {name: "HUB", kind: "hub", model: "HUB"}, host("BAD", "10.0.0.2/24"), host("PC", "dhcp")],
    links: [["R:p1", "A:p1"], ["A:p2", "HUB:Ethernet0/1"], ["HUB:Ethernet0/2", "BAD:e"], ["PC:e", "A:p3"]]});
  l.run(30); startPool(l); l.run(90);
  skips(l);
});

test("conflict: after the server restarts and forgets its leases, a held address is not handed out again", () => {
  const l = lab({version: 1, nodes: [dhcpRouter(), {name: "A", kind: "switch"}, host("P1", "dhcp"), host("P2", "dhcp")], links: [["R:g0", "A:p9"], ["P1:e", "A:p1"], ["P2:e", "A:p2"]]});
  l.b.network().setLink("P2:e", false);
  startPool(l); l.exec("R", "write memory"); l.run(60);
  assert.deepEqual(addresses(l, "P1"), ["10.0.0.2"]);
  l.exec("R", "reload"); l.exec("R", "y"); l.run(30);
  l.b.network().setLink("P2:e", true); l.run(90);
  assert.deepEqual(addresses(l, "P1"), ["10.0.0.2"]);
  assert.deepEqual(addresses(l, "P2"), ["10.0.0.3"]);
});

test("conflict: behind a relay, a static host with no gateway is found by the client, which declines", () => {
  const spec = {version: 1, nodes: [{name: "R", kind: "router", ifaces: {g0: "10.0.0.1/24", g1: "10.9.0.1/24"}, services: {dhcpRelay: {helpers: {g0: ["10.9.0.2"]}}}},
    {name: "S", kind: "router", ifaces: {g1: "10.9.0.2/24"}, routes: [["10.0.0.0/24", "10.9.0.1"]], services: {dhcp: {range: ["10.9.0.10", "10.9.0.20"], pools: [{range: ["10.0.0.2", "10.0.0.20"], router: "10.0.0.1"}]}}},
    {name: "A", kind: "switch"}, host("BAD", "10.0.0.2/24"), host("PC", "dhcp")], links: [["R:g0", "A:p9"], ["R:g1", "S:g1"], ["BAD:e", "A:p1"], ["PC:e", "A:p2"]]};
  const l = lab(spec); l.run(60);
  assert.deepEqual(addresses(l, "PC"), ["10.0.0.3"]);
  assert.deepEqual(conflicts(l, "S"), ["10.0.0.2"]);
});

test("conflict: behind a relay the server's own check finds a host that can answer it", () => {
  const spec = {version: 1, nodes: [{name: "R", kind: "router", ifaces: {g0: "10.0.0.1/24", g1: "10.9.0.1/24"}, services: {dhcpRelay: {helpers: {g0: ["10.9.0.2"]}}}},
    {name: "S", kind: "router", ifaces: {g1: "10.9.0.2/24"}, routes: [["10.0.0.0/24", "10.9.0.1"]], services: {dhcp: {range: ["10.9.0.10", "10.9.0.20"], pools: [{range: ["10.0.0.2", "10.0.0.20"], router: "10.0.0.1"}]}}},
    {name: "A", kind: "switch"}, host("BAD", "10.0.0.2/24", {gw: "10.0.0.1"}), host("PC", "dhcp")], links: [["R:g0", "A:p9"], ["R:g1", "S:g1"], ["BAD:e", "A:p1"], ["PC:e", "A:p2"]]};
  const l = lab(spec), seen = l.trace(); l.run(60);
  assert.deepEqual(addresses(l, "PC"), ["10.0.0.3"]);
  assert.deepEqual(conflicts(l, "S"), ["10.0.0.2"]);
  assert.ok(!seen.some(x => x.event === "dhcp" && /DECLINE/.test(x.detail)));
});

test("conflict: clear one address or all of them, and turn the server's check off", () => {
  const l = lab({version: 1, nodes: [dhcpRouter(), {name: "A", kind: "switch"}, host("BAD", "10.0.0.2/24"), host("BAD2", "10.0.0.3/24"), host("PC", "dhcp")],
    links: [["R:g0", "A:p9"], ["BAD:e", "A:p1"], ["BAD2:e", "A:p3"], ["PC:e", "A:p2"]]});
  startPool(l); l.run(90);
  assert.deepEqual(conflicts(l, "R"), ["10.0.0.2", "10.0.0.3"]);
  assert.equal(l.exec("R", "clear ip dhcp conflict 10.0.0.2"), "");
  assert.deepEqual(conflicts(l, "R"), ["10.0.0.3"]);
  assert.match(l.exec("R", "clear ip dhcp conflict 10.0.0.77"), /^%/);
  assert.equal(l.exec("R", "clear ip dhcp conflict *"), "");
  assert.deepEqual(conflicts(l, "R"), []);
  l.cfg("R", "ip dhcp ping packets 0");
  assert.match(l.exec("R", "show running-config"), /^ip dhcp ping packets 0$/m);
  l.cfg("R", "no ip dhcp ping packets");
  assert.doesNotMatch(l.exec("R", "show running-config"), /ping packets/);
});

test("a server set to ping ten times still gives an address to a PC that asks", () => {
  const l = lab({version: 1, nodes: [dhcpRouter(), {name: "A", kind: "switch"}, host("PC", "dhcp")], links: [["R:g0", "A:p9"], ["PC:e", "A:p2"]]});
  startPool(l); l.cfg("R", "ip dhcp ping packets 10"); l.run(20);
  l.exec("PC", "ipconfig /release"); l.exec("R", "clear ip dhcp binding *");
  assert.match(l.exec("PC", "ipconfig /renew"), /^Renewed: 10\.0\.0\.\d+/);
});

// ---------------------------------------------------------------- NAT

test("NAT: tcp-timeout and udp-timeout leave the SYN, closing and DNS timers alone", async () => {
  const {timeoutOf} = await import("../../engine/src/nat.js");
  const set = {tcp: 3600, udp: 3600};
  assert.equal(timeoutOf({proto: "tcp", replied: false}, set), 120);
  assert.equal(timeoutOf({proto: "tcp", replied: true, closing: "F"}, set), 120);
  assert.equal(timeoutOf({proto: "tcp", replied: true, closing: "R"}, set), 10);
  assert.equal(timeoutOf({proto: "udp", replied: true, orig: {dport: 53}}, set), 120);
  assert.equal(timeoutOf({proto: "udp", replied: false, orig: {dport: 53}}, set), 30);
  assert.equal(timeoutOf({proto: "tcp", replied: true}, set), 3600);
  assert.equal(timeoutOf({proto: "udp", replied: true, orig: {dport: 9}}, set), 3600);
});

test("NAT: a timeout can be removed by naming its value", () => {
  const l = lab({version: 1, nodes: [dhcpRouter(), host("H", "10.0.0.5/24")], links: [["R:g0", "H:e"]]});
  l.cfg("R", "ip nat translation icmp-timeout 5", "no ip nat translation icmp-timeout 5");
  assert.doesNotMatch(l.exec("R", "show running-config"), /icmp-timeout/);
});

// ---------------------------------------------------------------- EtherChannel, spanning tree, LLDP

const pairLab = (stpA, stpB) => lab({version: 1, nodes: [{name: "A", kind: "switch", ...(stpA ? {stp: {mode: "rstp"}} : {})}, {name: "B", kind: "switch", ...(stpB ? {stp: {mode: "rstp"}} : {})}, host("H1", "10.0.0.1/24"), host("H2", "10.0.0.2/24")],
  links: [["A:p1", "B:p1"], ["A:p2", "B:p2"], ["H1:e", "A:p10"], ["H2:e", "B:p10"]]});

test("static EtherChannel: a far end that is not bundled is reported by spanning tree", () => {
  const l = pairLab(true, true);
  l.cfg("A", "interface range p1 - 2", "channel-group 1 mode on"); l.run(60);
  const log = l.exec("A", "show logging");
  assert.match(log, /channel-misconfig.*Po1/i);
  assert.equal(log.match(/channel-misconfig/g).length, 1);
});

test("static EtherChannel: a far end with spanning tree off is reported", () => {
  const l = pairLab(true, false);
  l.cfg("A", "interface range p1 - 2", "channel-group 1 mode on"); l.run(60);
  assert.match(l.exec("A", "show logging"), /Po1.*own BPDU came back/i);
});

test("static EtherChannel: two matching ends log nothing and stay up", () => {
  const l = pairLab(true, true);
  for (const d of ["A", "B"]) l.cfg(d, "interface range p1 - 2", "channel-group 1 mode on");
  l.run(120);
  for (const d of ["A", "B"]) assert.doesNotMatch(l.exec(d, "show logging"), /misconfig|BPDU came back|flapping|suspended|err-disable/i);
});

test("removing root guard leaves loop guard", () => {
  const l = pairLab(true, true);
  l.cfg("A", "interface p1", "spanning-tree guard loop", "no spanning-tree root-guard");
  assert.match(l.exec("A", "show running-config"), /spanning-tree guard loop/);
  l.cfg("A", "interface p1", "no spanning-tree guard");
  assert.doesNotMatch(l.exec("A", "show running-config"), /spanning-tree guard/);
});

test("loop guard blocking is in show logging", () => {
  const l = pairLab(true, true);
  for (const p of ["p1", "p2"]) l.cfg("B", `interface ${p}`, "spanning-tree guard loop");
  l.run(30);
  const receive = l.node("B").receive.bind(l.node("B"));
  l.node("B").receive = (port, f) => f.type === "bpdu" ? undefined : receive(port, f);
  l.run(60);
  assert.match(l.exec("B", "show logging"), /loop guard is blocking/i);
});

test("a switch port keeps every LLDP neighbor it hears", () => {
  const l = lab({version: 1, nodes: [{name: "A", kind: "switch", forwardLldp: false}, {name: "HUB", kind: "hub", model: "HUB"}, host("H1", "10.0.0.1/24", {lldp: {}}), host("H2", "10.0.0.2/24", {lldp: {}})],
    links: [["A:p1", "HUB:Ethernet0/1"], ["H1:e", "HUB:Ethernet0/2"], ["H2:e", "HUB:Ethernet0/3"]]});
  l.cfg("A", "lldp run"); l.run(90);
  const names = JSON.parse(l.exec("A", "show lldp neighbors | json")).map(r => r.sysName ?? r.name ?? r.deviceId).sort();
  assert.deepEqual(names, ["H1", "H2"]);
});

// ---------------------------------------------------------------- messages

test("refused settings are explained in plain words", () => {
  const load = change => { const s = vee(); change(s.nodes[0]); return validateSpec(s).errors.map(e => e.message).join("\n"); };
  const key = load(n => { n.ospf.interfaces = {a: {authenticationKey: "waytoolongpassword"}}; });
  assert.match(key, /1 to 8 characters/); assert.doesNotMatch(key, /authenticationKey/);
  const md = load(n => { n.ospf.interfaces = {a: {messageDigestKeys: {"1": "a".repeat(20)}}}; });
  assert.match(md, /1 to 16 characters/); assert.doesNotMatch(md, /messageDigestKeys|\{/);
  assert.match(load(n => { n.ospf.areas = {"0.0.0.0": {type: "stub"}}; }), /area 0 .*cannot be a stub area/i);
  const lldp = load(n => { n.lldpPorts = {zz: ["transmit"]}; });
  assert.doesNotMatch(lldp, /List disabled LLDP directions/);
});
