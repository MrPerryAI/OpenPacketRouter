// `ipv6 enable`: an interface with a link-local address made from its MAC address, and no other.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {linuxCommands} from "../src/backends/linux.js";
import {uciCommands} from "../src/backends/openwrt.js";

const net = () => engineBackend({nodes: [{name: "A", kind: "router"}, {name: "B", kind: "router"}], links: [["A:eth0", "B:eth0"]]});
const node = (b, n) => b.spec().nodes.find(x => x.name === n);
const run = (s, ...lines) => { for (const l of lines) assert.equal(s.exec(l).output, "", l); };
const running = s => s.exec("do show running-config").output;
const linkLocal = s => s.exec("do show ipv6 interface brief | json").json.find(r => r.interface === "eth0")?.linkLocal;

test("ipv6 enable makes a link-local address that a neighbor can ping", () => {
  const b = net(), a = createSession(b, "A", {mode: "config"}), c = createSession(b, "B", {mode: "config"});
  for (const s of [a, c]) run(s, "interface eth0", "ipv6 enable");
  assert.deepEqual(node(b, "A").ipv6Enable, ["eth0"]);
  assert.match(running(a), /interface eth0\n ipv6 enable/);
  assert.match(linkLocal(a), /^fe80::/);
  for (const from of [" source eth0", ""]) assert.match(a.exec(`do ping ${linkLocal(c)}${from}`).output, /5 sent, 5 answered/);
});

test("OSPFv3, a filter and a static route with a link-local next hop work over it", () => {
  const b = net(), a = createSession(b, "A", {mode: "config"}), c = createSession(b, "B", {mode: "config"});
  run(c, "interface Loopback0", "ipv6 address 2001:db8:b::1/64", "exit");
  for (const [s, id] of [[a, "1.1.1.1"], [c, "2.2.2.2"]]) run(s, "ipv6 unicast-routing", "ipv6 router ospf 1", `router-id ${id}`, "exit",
    "interface eth0", "ipv6 enable", "ipv6 ospf 1 area 0", "ipv6 traffic-filter F in", "exit");
  run(c, "interface Loopback0", "ipv6 ospf 1 area 0");
  b.advance?.(60000);
  assert.match(a.exec("do show ipv6 route").output, /O\s+2001:db8:b::/);
  run(a, "ipv6 route 2001:db8:c::/64 eth0 fe80::1");
});

test("no ipv6 enable, saved projects and pasting back", () => {
  const b = net(), a = createSession(b, "A", {mode: "config"});
  run(a, "interface eth0", "ipv6 enable", "ipv6 address 2001:db8::1/64", "no ipv6 address");
  assert.deepEqual(node(b, "A").ipv6Enable, ["eth0"]);
  run(a, "ipv6 address 2001:db8::1/64", "no ipv6 enable");
  assert.equal(node(b, "A").ipv6Enable, undefined);
  assert.equal(node(b, "A").ifaces6.eth0, "2001:db8::1/64");
  run(a, "ipv6 enable", "no ipv6 address");
  const saved = engineBackend(JSON.parse(JSON.stringify(b.spec())));
  assert.match(running(createSession(saved, "A", {mode: "config"})), /ipv6 enable/);
  const fresh = net(), p = createSession(fresh, "A", {mode: "config"});
  for (const line of running(a).split("\n")) if (line && !/^(!|Building|Current|end)/.test(line)) p.exec(line.trim());
  assert.deepEqual(node(fresh, "A").ipv6Enable, ["eth0"]);
});

test("the Linux and OpenWrt exports keep IPv6 on for the interface", () => {
  const b = net(), a = createSession(b, "A", {mode: "config"});
  run(a, "interface eth0", "ipv6 enable");
  const options = {kind: "router", ports: b.ports("A")};
  assert.ok(!linuxCommands(b.getConfig("A"), {...options, labParity: true}).some(l => /eth0\.disable_ipv6=1/.test(l)));
  assert.match(String(uciCommands(b.getConfig("A"), options)), /network\.eth0\.proto='static'/);
});

test("on a switch it goes on a VLAN interface or a routed port", () => {
  const b = engineBackend({nodes: [{name: "S", kind: "switch", vlans: {p2: {access: 1}}}, {name: "P", kind: "host"}, {name: "Q", kind: "host"}], links: [["S:p1", "P:eth0"], ["S:p2", "Q:eth0"]]});
  const s = createSession(b, "S", {mode: "config"});
  assert.match(s.exec("interface p1").output + s.exec("ipv6 enable").output, /no switchport/);
  run(s, "no switchport", "ipv6 enable", "exit", "interface vlan 1", "ipv6 enable");
  assert.deepEqual(node(b, "S").ipv6Enable.slice().sort(), ["p1", "vlan1"]);
});

test("with ipv6 unicast-routing the port advertises itself as a gateway, with no prefix", () => {
  const b = engineBackend({nodes: [{name: "R", kind: "router", ipv6UnicastRouting: true, ipv6Enable: ["eth0"]}, {name: "PC", kind: "host", slaac: ["eth0"]}], links: [["R:eth0", "PC:eth0"]]});
  b.advance(30);
  const state = b.state("PC");
  assert.ok(state.routes6.some(r => r.prefix === "::/0" && r.nextHop.startsWith("fe80::")), JSON.stringify(state.routes6));
  assert.ok(!state.addresses6.some(i => i.addresses.length));
});

test("no ipv6 enable works on a cabled router port with nothing else on it, and on a VLAN interface", () => {
  for (const model of [{}, {model: "R4321"}]) {
    const port = model.model ? "GigabitEthernet0/0/0" : "eth0";
    const b = engineBackend({nodes: [{name: "A", kind: "router", ...model}, {name: "B", kind: "router"}], links: [["A:" + port, "B:eth0"]]}), s = createSession(b, "A", {mode: "config"});
    run(s, "interface " + port, "ipv6 enable", "no ipv6 enable");
    assert.equal(node(b, "A").ipv6Enable, undefined);
    assert.doesNotMatch(running(s), /ipv6 enable/);
  }
});

test("a setting that still needs IPv6 is named when the last of it would go", () => {
  for (const unicast of [false, true]) for (const [lines, why] of [
    [["ipv6 traffic-filter F out"], /eth0.*ipv6 traffic-filter F out/],
    [["ipv6 ospf 1 area 0"], /eth0.*ipv6 ospf 1 area 0/],
    [["exit", "ipv6 route 2001:db8:9::/64 eth0 fe80::1", "interface eth0"], /eth0.*ipv6 route 2001:db8:9::\/64 eth0 fe80::1/]]) {
    const b = net(), s = createSession(b, "A", {mode: "config"});
    if (unicast) run(s, "ipv6 unicast-routing");
    run(s, "ipv6 router ospf 1", "router-id 1.1.1.1", "exit", "interface eth0", "ipv6 enable", ...lines);
    assert.match(s.exec("no ipv6 enable").output, why);
    assert.deepEqual(node(b, "A").ipv6Enable, ["eth0"]);
  }
});

test("a switch names the setting in the way on a VLAN interface or a routed port", () => {
  const net = () => engineBackend({nodes: [{name: "S", kind: "switch", vlans: {p2: {access: 1}}}, {name: "P", kind: "host"}, {name: "Q", kind: "host"}], links: [["S:p1", "P:eth0"], ["S:p2", "Q:eth0"]]});
  const places = [["vlan1", ["interface vlan 1"]], ["p1", ["interface p1", "no switchport"]]];
  for (const unicast of [false, true]) for (const [port, enter] of places) for (const last of ["ipv6 enable", "ipv6 address 2001:db8::1/64"]) {
    const b = net(), s = createSession(b, "S", {mode: "config"});
    if (unicast) run(s, "ipv6 unicast-routing");
    run(s, ...enter, last, "ipv6 traffic-filter F in");
    const undo = last === "ipv6 enable" ? "no ipv6 enable" : "no ipv6 address";
    assert.match(s.exec(undo).output, new RegExp(`${port} still uses IPv6.*no ipv6 traffic-filter F in`), `${port} ${undo}`);
    run(s, "no ipv6 traffic-filter F in", undo);
    assert.equal(b.spec().nodes[0].ipv6Enable, undefined);
    assert.equal(b.spec().nodes[0].ifaces6, undefined);
  }
});

test("no interface removes a subinterface that runs ipv6 enable and OSPFv3", () => {
  const port = "GigabitEthernet0/0/0", sub = port + ".5";
  const b = engineBackend({nodes: [{name: "A", kind: "router", model: "R4321"}, {name: "B", kind: "router"}], links: [["A:" + port, "B:eth0"]]}), a = createSession(b, "A", {mode: "config"});
  run(a, "ipv6 unicast-routing", "ipv6 router ospf 1", "router-id 1.1.1.1", "exit", "interface " + sub, "encapsulation dot1q 5", "ipv6 enable",
    "ipv6 ospf 1 area 0", "ipv6 traffic-filter F in", "exit", "no interface " + sub);
  assert.doesNotMatch(running(a), /0\/0\/0\.5/);
  assert.equal(node(b, "A").ipv6Enable, undefined);
  assert.doesNotMatch(running(createSession(engineBackend(JSON.parse(JSON.stringify(b.spec()))), "A", {mode: "config"})), /0\/0\/0\.5/);
});

test("traceroute to a link-local address takes source IFNAME, and without one says what ping says", () => {
  const b = engineBackend({nodes: [{name: "A", kind: "router"}, {name: "B", kind: "router"}, {name: "C", kind: "router"}], links: [["A:eth0", "B:eth0"], ["A:eth1", "C:eth0"]]});
  const [a, p, q] = ["A", "B", "C"].map(n => createSession(b, n, {mode: "config"}));
  run(a, "interface eth0", "ipv6 enable", "interface eth1", "ipv6 enable");
  for (const s of [p, q]) run(s, "interface eth0", "ipv6 enable");
  const far = linkLocal(p), hint = "No answer (add source INTERFACE to say which link)";
  assert.ok(a.exec(`do ping ${far}`).output.includes(hint));
  assert.equal(a.exec(`do traceroute ${far}`).output, `Route to ${far}:\n${hint}`);
  assert.equal(a.exec(`do traceroute ${far} source eth0`).output, `Route to ${far}:\n  1  ${far}  (destination reached)\nDestination ${far} reached.`);
  assert.match(a.exec(`do traceroute ${far} source eth1`).output, /was not reached/);
});

test("traceroute to a global IPv6 address takes source IFNAME as ping does", () => {
  const b = net(), a = createSession(b, "A", {mode: "config"}), c = createSession(b, "B", {mode: "config"});
  run(a, "interface eth0", "ipv6 address 2001:db8::1/64");
  run(c, "interface eth0", "ipv6 address 2001:db8::2/64");
  assert.match(a.exec("do traceroute 2001:db8::2 source eth0").output, /Destination 2001:db8::2 reached/);
});

test("ipv6 enable and its undo take effect at once on a running router, also on a loopback and a subinterface", () => {
  for (const port of ["eth0", "Loopback1", "eth0.5"]) {
    const b = net(), a = createSession(b, "A", {mode: "config"}), c = createSession(b, "B", {mode: "config"});
    run(a, "interface eth0", "ip address 10.0.0.1/24", ...(port === "eth0.5" ? ["interface eth0.5", "encapsulation dot1q 5", "ip address 10.0.5.1/24"] : port === "Loopback1" ? ["interface Loopback1", "ip address 1.1.1.1/32"] : []));
    run(c, "interface eth0", "ip address 10.0.0.2/24");
    assert.match(a.exec("do ping 10.0.0.2").output, /100% success/);
    run(a, `interface ${port}`, "ipv6 enable");
    assert.match(a.exec(`do show ipv6 interface ${port}`).output, /Link-local address: fe80::/, port);
    run(a, "no ipv6 enable");
    assert.doesNotMatch(a.exec(`do show ipv6 interface ${port}`).output, /fe80::/, port);
    assert.match(a.exec("do ping 10.0.0.2").output, /100% success/);
  }
});

test("ipv6 enable beside an IPv6 address changes nothing on the wire, so a running router keeps its DHCP leases", () => {
  const b = engineBackend({nodes: [{name: "R", kind: "router"}, {name: "X", kind: "router", ifaces: {eth0: "10.0.9.2/24"}}, {name: "P", kind: "host", ifaces: {eth0: "dhcp"}}], links: [["R:eth0", "X:eth0"], ["R:eth1", "P:eth0"]]});
  const r = createSession(b, "R", {mode: "config"});
  run(r, "interface eth0", "ip address 10.0.9.1 255.255.255.0", "ipv6 address 2001:db8::1/64", "interface eth1", "ip address 10.0.1.1 255.255.255.0", "exit", "ip dhcp pool L", "network 10.0.1.0 255.255.255.0", "exit");
  b.advance(120);
  const leases = () => r.exec("do show ip dhcp binding").output;
  assert.match(leases(), /10\.0\.1\.\d+/);
  for (const line of ["ipv6 enable", "no ipv6 enable"]) { run(r, "interface eth0", line); assert.match(leases(), /10\.0\.1\.\d+/, line); }
});
