// `ipv6 address autoconfig` on a switch's VLAN interface, typed while the network runs.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {linuxCommands} from "../src/backends/linux.js";
import {uciCommands} from "../src/backends/openwrt.js";

// Never give assert.equal a device or a part of one: when it fails it prints the whole network, which takes all the memory. Compare with ===.
const lab = (model, hosts = 0, hostsFirst = false, ra) => {
  const sw = {name: "S", kind: "switch", ...(model ? {model} : {})};
  const pcs = Array.from({length: hosts}, (_, i) => ({name: `A${i}`, kind: "host", slaac: ["eth0"]}));
  const port = n => !model ? `S:p${n}` : `S:${model === "L3-24" ? "GigabitEthernet1/0/" : "FastEthernet0/"}${n}`;
  return engineBackend({version: 1, nodes: [{name: "R", kind: "router", ifaces6: {eth0: "2001:db8:1::1/64"}, ipv6UnicastRouting: true, ...(ra ? {ra: {eth0: ra}} : {})},
    ...(hostsFirst ? pcs : [sw]), {name: "PC", kind: "host", ifaces: {eth0: "dhcp"}}, ...(hostsFirst ? [sw] : pcs)],
  links: [["R:eth0", port(1)], ["PC:eth0", port(2)], ...pcs.map((h, i) => [`${h.name}:eth0`, port(i + 3)])]});
};
const at = (b, device, ...lines) => { const s = createSession(b, device, {mode: "config"}); return lines.map(line => { const out = s.exec(line).output; assert.doesNotMatch(out, /^%/m, line); return out; }).at(-1); };
const learned = (b, name = "vlan1") => at(b, "S", `do show ipv6 interface ${name}`);
const routes = sw => (sw.l3.v6?.routes || []).filter(r => r.learned).map(r => r.iface);

for (const [model, routing] of [[null, false], ["S24", false], ["L3-24", false], ["L3-24", true]]) test(`autoconfig leaves a running switch running and gets an address (${model || "no model"}${routing ? ", unicast-routing" : ""})`, () => {
  const b = lab(model), serves = model !== "S24";   // a layer 2 switch has no DHCP server
  at(b, "S", "interface vlan 1", "ip address 10.0.0.2 255.255.255.0", "no shutdown", "exit");
  if (serves) at(b, "S", "ip dhcp pool P", "network 10.0.0.0 255.255.255.0", "exit");
  if (routing) at(b, "S", "ipv6 unicast-routing");
  b.network().settle(90);
  const running = b.network().nodes.get("S"), {stp, l3} = running, macs = [...running.table.keys()];
  const leases = () => serves ? at(b, "S", "do show ip dhcp binding").split("\n").filter(line => line.includes("10.0.0.")).length : 0;
  const had = leases();
  assert.equal(had, serves ? 1 : 0);
  assert.ok(macs.length);
  const untouched = () => {
    assert.ok(b.network().nodes.get("S") === running, "the switch was not restarted");
    assert.ok(running.stp === stp, "it keeps its spanning tree");
    assert.ok(running.l3 === l3, "it keeps its Layer 3 side");
    for (const key of macs) assert.ok(running.table.has(key), "it keeps its MAC table");
    assert.equal(leases(), had);
  };
  at(b, "S", "interface vlan 1", "ipv6 address autoconfig");
  untouched();
  b.network().settle(10);
  assert.match(learned(b), /2001:db8:1:/i);
  assert.deepEqual(routes(running), ["vlan1"]);
  at(b, "S", "interface vlan 1", "no ipv6 address autoconfig");
  untouched();
  assert.doesNotMatch(at(b, "S", "do show ipv6 interface brief"), /2001:db8:1:/i);
  assert.deepEqual(routes(running), []);
});

test("a switch that starts with autoconfig gets its address once the VLAN interface is up", () => {
  const b = lab("S24");
  at(b, "S", "interface vlan 1", "ipv6 address autoconfig", "no shutdown");
  const reopened = engineBackend(structuredClone(b.spec()));
  reopened.network().settle(90);
  assert.match(learned(reopened), /2001:db8:1:/i);
});

test("the address does not wait for the PCs listed before the switch to take their turns", () => {
  const b = lab("S24", 12, true);
  at(b, "S", "interface vlan 1", "no shutdown");
  b.network().settle(90);
  at(b, "S", "interface vlan 1", "ipv6 address autoconfig");
  b.network().settle(5);
  assert.match(learned(b), /2001:db8:1:/i);
});

test("a change to another VLAN interface keeps the learned address and default route, which still run out", () => {
  const b = lab("L3-24", 0, false, {interval: 30, routerLifetime: 100, validLifetime: 200, preferredLifetime: 150});
  at(b, "S", "vlan 10", "exit", "interface vlan 1", "ipv6 address autoconfig", "no shutdown");
  b.network().settle(90);
  const running = b.network().nodes.get("S");
  at(b, "S", "interface GigabitEthernet1/0/1", "shutdown");   // the router is out of reach: nothing can give the address again
  at(b, "S", "interface vlan 10", "ipv6 address 2001:db8:10::5/64");
  assert.match(learned(b), /2001:db8:1:/i);
  assert.deepEqual(routes(running), ["vlan1"]);
  b.network().settle(400);
  assert.deepEqual(routes(running), []);
  assert.doesNotMatch(learned(b), /2001:db8:1:/i);
});

test("the address arrives within seconds when many PCs autoconfigure too, and after a later no shutdown", () => {
  const b = lab("S24", 12);
  at(b, "S", "interface vlan 1", "shutdown", "ipv6 address autoconfig");
  b.network().settle(90);
  at(b, "S", "interface vlan 1", "no shutdown");
  b.network().settle(10);
  assert.match(learned(b), /2001:db8:1:/i);
  at(b, "S", "interface vlan 1", "no ipv6 address autoconfig", "ipv6 address autoconfig");
  b.network().settle(10);
  assert.match(learned(b), /2001:db8:1:/i);
});

test("turning autoconfig on or off leaves a typed address on another VLAN interface alone", () => {
  const b = lab("L3-24");
  at(b, "S", "vlan 10", "exit", "interface vlan 10", "ipv6 address 2001:db8:10::5/64", "interface vlan 1", "ipv6 address autoconfig", "no shutdown");
  b.network().settle(90);
  const running = b.network().nodes.get("S");
  at(b, "S", "interface vlan 1", "no ipv6 address autoconfig");
  assert.ok(b.network().nodes.get("S") === running, "the switch was not restarted");
  assert.match(learned(b, "vlan10"), /2001:db8:10::5/);
  assert.doesNotMatch(learned(b), /2001:db8:1:/i);
});

for (const model of [null, "S24", "L3-24"]) test(`a VLAN interface with only autoconfig is listed and shown (${model || "no model"})`, () => {
  const b = lab(model);
  at(b, "S", "vlan 10", "exit", "interface vlan 10", "ipv6 address autoconfig");
  const check = backend => {
    for (const line of ["do show ip interface brief", "do show ipv6 interface brief", "do show ipv6 interface vlan10", "do show interfaces vlan10"]) assert.match(at(backend, "S", line), /vlan10/i, line);
    assert.match(at(backend, "S", "do show running-config"), /interface vlan10\n[^!]*ipv6 address autoconfig/);
    assert.ok(backend.ports("S").includes("vlan10"));
  };
  check(b);
  check(engineBackend(structuredClone(b.spec())));
});

for (const bare of ["no ipv6 address", "no ipv6 address autoconfig"]) test(`${bare} takes autoconfig away from a switch`, () => {
  const b = lab("S24");
  at(b, "S", "interface vlan 1", "ipv6 address autoconfig", bare);
  assert.equal(b.spec().nodes.find(n => n.name === "S").slaac, undefined);
});

test("no ipv6 address takes autoconfig away from a PC too; removing one typed address does not", () => {
  const b = lab(null, 1), pc = () => b.spec().nodes.find(n => n.name === "A0");
  const type = line => { const s = createSession(b, "A0", {mode: "config"}); s.exec("interface eth0"); return s.exec(line).output; };
  for (const line of ["no ipv6 address", "no ipv6 address autoconfig"]) {
    assert.equal(type(line), "");
    assert.equal(pc().slaac, undefined);
    assert.equal(pc().ifaces.eth0, null);
    assert.equal(type("ipv6 address autoconfig"), "");
  }
  assert.equal(type("ipv6 address 2001:db8:1::50/64"), "");
  assert.equal(type("no ipv6 address 2001:db8:1::50/64"), "");
  assert.deepEqual(pc().slaac, ["eth0"]);
  assert.equal(type("ipv6 address 2001:db8:1::50/64"), "");
  assert.equal(type("no ipv6 address"), "");
  assert.equal(pc().slaac, undefined);
  assert.equal(pc().ifaces6, undefined);
});

test("no ipv6 address takes both away from a PC that never had anything else", () => {
  const b = lab(null, 1);
  at(b, "A0", "interface eth0", "ipv6 address 2001:db8:1::50/64", "no ipv6 address");
  const pc = b.spec().nodes.find(n => n.name === "A0");
  assert.equal(pc.slaac, undefined);
  assert.equal(pc.ifaces6, undefined);
});

test("exports of a switch with autoconfig write it or say it is left out", () => {
  const b = lab("L3-24");
  at(b, "S", "vlan 10", "exit", "interface vlan 10", "ipv6 address autoconfig");
  const opts = {kind: "switch", ports: b.ports("S")}, model = b.getConfig("S");
  assert.match(linuxCommands(model, opts).join("\n"), /# vlan10 .*autoconfig.*left out/i);
  assert.match(uciCommands(model, opts).join("\n"), /set network\.vlan10\.proto='dhcpv6'/);
  at(b, "S", "interface vlan 10", "shutdown");
  assert.match(uciCommands(b.getConfig("S"), opts).join("\n"), /set network\.vlan10\.disabled='1'/);
  at(b, "S", "interface vlan 10", "ipv6 address 2001:db8:10::5/64");
  assert.match(uciCommands(b.getConfig("S"), opts).join("\n"), /# vlan10 .*autoconfig.*left out/i);
});

for (const kind of ["host", "server"]) for (const client of [false, true]) test(`clear cabled ${kind} autoconfig, DHCPv6 ${client}`, () => {
  const b = engineBackend({version: 1, nodes: [{name: "D", kind, slaac: ["eth0"], ...(client ? {dhcp6: {eth0: {mode: "client"}}} : {})},
    {name: "R", kind: "router", ifaces: {eth0: null}}], links: [["D:eth0", "R:eth0"]]});
  at(b, "D", "interface eth0", ...(client ? ["ipv6 address 2001:db8::77/64"] : []), "no ipv6 address");
  for (const backend of [b, engineBackend(structuredClone(b.spec()))]) {
    const d = backend.spec().nodes[0];
    assert.equal(d.ifaces.eth0, null);
    for (const key of ["slaac", "ifaces6", "dhcp6"]) assert.equal(d[key], undefined);
  }
});

test("replacing switch IPv6 does not report a false expiry", () => {
  const b = lab("S24", 0, false, {interval: 30, routerLifetime: 100});
  at(b, "S", "interface vlan 1", "ipv6 address autoconfig", "no shutdown");
  b.network().settle(90);
  assert.deepEqual(routes(b.network().nodes.get("S")), ["vlan1"]);
  at(b, "S", "interface vlan 1", "ipv6 address 2001:db8:1::5/64");
  b.network().settle(120);
  assert.deepEqual(routes(b.network().nodes.get("S")), ["vlan1"]);
  assert.ok(!b.network().trace.some(e => e.node === "S" && /route removed/.test(e.detail)));
});

test("shutdown clears learned switch IPv6 until advertisements resume", () => {
  const b = lab("S24");
  at(b, "S", "interface vlan 1", "ipv6 address autoconfig", "no shutdown");
  for (const up of [true, false, true]) {
    if (up) b.network().settle(90);
    assert.equal(/2001:db8:1:/i.test(at(b, "S", "do show ipv6 interface brief")), up);
    assert.equal(/::\/0/.test(at(b, "S", "do show ipv6 route")), up);
    at(b, "S", "interface vlan 1", up ? "shutdown" : "no shutdown");
  }
});

test("remote DHCP range does not restrict listening to the local LAN", () => {
  const b = lab(null);
  at(b, "R", "interface eth0", "ip address 10.0.0.1 255.255.255.0", "exit", "ip dhcp pool A", "network 10.0.0.0 255.255.255.0", "exit", "ip dhcp pool B", "network 10.1.0.0 255.255.0.0");
  const line = linuxCommands(b.getConfig("R"), {kind: "router", ports: b.ports("R")}).find(x => x.includes("--dhcp-range"));
  assert.match(line, /--dhcp-range=set:pool2,10\.1\.[^ ]+,255\.255\.0\.0,/);
  assert.doesNotMatch(line, /--interface/);
});

test("unfinished standby settings survive reopening a subinterface", () => {
  const b = lab(null);
  const show = backend => at(backend, "R", "do show running-config");
  at(b, "R", "interface eth0.5", "encapsulation dot1q 5", "standby version 2");
  assert.match(show(b), /standby version 2/);
  assert.equal(show(engineBackend(structuredClone(b.spec()))), show(b));
  at(b, "R", "interface eth0.5", "standby 1 preempt", "standby 1 track eth0 20", "standby 1 timers 2 8");
  assert.match(show(b), /standby 1 preempt/);
  assert.match(show(b), /standby 1 track eth0 decrement 20/);
  assert.match(show(b), /standby 1 timers/);
  assert.equal(show(engineBackend(structuredClone(b.spec()))), show(b));
});

test("a DHCP pool without a DNS server or domain exports neither, and only an empty router option", () => {
  const b = lab(null);
  at(b, "R", "interface eth0", "ip address 10.1.0.1 255.255.255.0", "exit", "ip dhcp pool P1", "network 10.1.0.0 255.255.255.0", "dns-server 10.1.0.2", "lease 600", "exit",
    "ip dhcp pool P2", "network 10.2.0.0 255.255.255.0");
  const args = linuxCommands(b.getConfig("R"), {kind: "router"}).join(" ").split(" ");
  assert.deepEqual(args.filter(a => a.startsWith("--dhcp-option=tag:pool2")), ["--dhcp-option=tag:pool2,3"]);
  assert.ok(args.includes("--dhcp-range=set:pool2,10.2.0.1,10.2.0.254,255.255.255.0,600"));   // the lease follows the first pool, as in the engine
});

test("each local and relayed DHCP range carries its own options", () => {
  const b = lab(null);
  at(b, "R", "interface eth0", "ip address 10.1.0.1 255.255.255.0");
  for (const i of [1, 2]) at(b, "R", "ip dhcp pool P" + i, `range 10.${i}.0.10 10.${i}.0.20`, `default-router 10.${i}.0.1`, `dns-server 10.${i}.0.2`, `domain-name p${i}.test`, "lease " + i * 600);
  const args = linuxCommands(b.getConfig("R"), {kind: "router"}).join(" ").split(" ");
  for (const i of [1, 2]) {
    assert.ok(args.includes(`--dhcp-range=set:pool${i},10.${i}.0.10,10.${i}.0.20,255.255.255.0,${i * 600}`));
    for (const option of [`3,10.${i}.0.1`, `6,10.${i}.0.2`, `15,p${i}.test`]) assert.ok(args.includes(`--dhcp-option=tag:pool${i},${option}`));
  }
});

for (const [name, port] of [["R", "eth0"], ["S", "vlan 1"]]) test("unfinished standby on " + port, () => {
  const b = lab("L3-24");
  at(b, name, "interface " + port, "standby version 2", "standby 1 preempt");
  const show = x => at(x, name, "do show running-config");
  assert.match(show(b), /standby 1 preempt/);
  assert.equal(show(engineBackend(structuredClone(b.spec()))), show(b));
});

for (const kind of ["host", "server"]) for (const line of ["no ipv6 address", "no ipv6 address 2001:db8::2/64"]) test(`${line} on a ${kind} takes the stranded global gateway with it and says so`, () => {
  const b = engineBackend({version: 1, nodes: [{kind, name: "A", ifaces6: {eth0: "2001:db8::2/64"}, gw6: "2001:db8::1"}], links: []});
  assert.match(at(b, "A", "interface eth0", line), /default gateway 2001:db8::1 was removed/);
  assert.equal(b.spec().nodes[0].gw6, undefined);
});

test("a link-local gateway, and a gateway another port still reaches, stay", () => {
  for (const [gw6, ifaces6] of [["fe80::1", {eth0: "2001:db8::2/64"}], ["2001:db8:2::1", {eth0: "2001:db8::2/64", eth1: "2001:db8:2::2/64"}]]) {
    const b = engineBackend({version: 1, nodes: [{kind: "server", name: "A", ifaces6, gw6}], links: []});
    assert.equal(at(b, "A", "interface eth0", "no ipv6 address"), "");
    assert.equal(b.spec().nodes[0].gw6, gw6);
  }
});

// No time for a periodic advertisement to pass: the PC has to ask for one, as Linux does when a link comes up.
test("a shut PC port drops the learned address and route at once, and asks again after no shutdown", () => {
  const b = lab(null, 1), v = () => b.network().nodes.get("A0").v6;
  const has = () => [v().addrs.some(a => a.slaac), v().routes.some(r => r.learned)];
  b.network().settle(30);
  assert.deepEqual(has(), [true, true]);
  at(b, "A0", "interface eth0", "shutdown");
  assert.deepEqual(has(), [false, false]);
  b.network().settle(30);
  assert.deepEqual(has(), [false, false]);
  const reopened = engineBackend(structuredClone(b.spec())), there = () => reopened.network().nodes.get("A0").v6.addrs.some(a => a.slaac);
  assert.equal(there(), false);
  at(reopened, "A0", "interface eth0", "no shutdown");
  reopened.network().settle(5);
  assert.equal(there(), true);
  at(b, "A0", "interface eth0", "no shutdown");
  b.network().settle(5);
  assert.deepEqual(has(), [true, true]);
});

test("a shut PC port drops its DHCPv6 address, and leases it again after no shutdown", () => {
  const b = engineBackend({version: 1, nodes: [
    {name: "R", kind: "router", ipv6UnicastRouting: true, ifaces6: {eth0: "2001:db8:1::1/64"}, ra: {eth0: {managed: true}}, dhcp6: {eth0: {mode: "address", start: "2001:db8:1::100", end: "2001:db8:1::1ff", dns: "2001:db8:1::1"}}},
    {name: "PC", kind: "host", dhcp6: {eth0: {mode: "client"}}},
  ], links: [["R:eth0", "PC:eth0"]]});
  const v = () => b.network().nodes.get("PC").v6, has = () => [v().addrs.some(a => a.dhcp6), v().routes.some(r => r.learned), v().dhcp.status()[0].state === "bound"];
  b.network().settle(30);
  assert.deepEqual(has(), [true, true, true]);
  at(b, "PC", "interface eth0", "shutdown");
  assert.deepEqual(has(), [false, false, false]);
  b.network().settle(2000);   // past every renewal of the old lease: nothing brings it back
  assert.deepEqual(has(), [false, false, false]);
  at(b, "PC", "interface eth0", "no shutdown");
  b.network().settle(15);
  assert.deepEqual(has(), [true, true, true]);
});
