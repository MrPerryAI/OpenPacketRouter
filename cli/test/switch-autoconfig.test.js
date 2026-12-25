// `ipv6 address autoconfig` on a switch's VLAN interface, typed while the network runs.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {linuxCommands} from "../src/backends/linux.js";
import {uciCommands} from "../src/backends/openwrt.js";

const lab = (model, hosts = 0) => engineBackend({version: 1, nodes: [
  {name: "R", kind: "router", ifaces6: {eth0: "2001:db8:1::1/64"}, ipv6UnicastRouting: true}, {name: "S", kind: "switch", ...(model ? {model} : {})},
  {name: "PC", kind: "host", ifaces: {eth0: "dhcp"}}, ...Array.from({length: hosts}, (_, i) => ({name: `A${i}`, kind: "host", slaac: ["eth0"]}))],
links: [["R:eth0", model ? "S:FastEthernet0/1" : "S:p1"], ["PC:eth0", model ? "S:FastEthernet0/2" : "S:p2"], ...Array.from({length: hosts}, (_, i) => [`A${i}:eth0`, model ? `S:FastEthernet0/${i + 3}` : `S:p${i + 3}`])]
  .map(l => model === "L3-24" ? l.map(x => x.replace("FastEthernet0/", "GigabitEthernet1/0/")) : l)});
const at = (b, device, ...lines) => { const s = createSession(b, device, {mode: "config"}); return lines.map(line => { const out = s.exec(line).output; assert.doesNotMatch(out, /^%/m, line); return out; }).at(-1); };
const learned = (b, name = "vlan1") => at(b, "S", `do show ipv6 interface ${name}`);
const routes = sw => (sw.l3.v6?.routes || []).filter(r => r.learned).map(r => r.iface);

for (const [model, routing] of [[null, false], ["S24", false], ["L3-24", false], ["L3-24", true]]) test(`autoconfig leaves a running switch running and gets an address (${model || "no model"}${routing ? ", unicast-routing" : ""})`, () => {
  const b = lab(model);
  at(b, "S", "interface vlan 1", "ip address 10.0.0.2 255.255.255.0", "no shutdown", "exit", "ip dhcp pool P", "network 10.0.0.0 255.255.255.0", "exit");
  if (routing) at(b, "S", "ipv6 unicast-routing");
  b.network().settle(90);
  const running = b.network().nodes.get("S"), {stp, l3} = running, macs = [...running.table.keys()];
  const leases = at(b, "S", "do show ip dhcp binding");
  assert.match(leases, /10\.0\.0\./);
  assert.ok(macs.length);
  at(b, "S", "interface vlan 1", "ipv6 address autoconfig");
  assert.equal(b.network().nodes.get("S"), running, "the switch was not restarted");
  assert.equal(running.stp, stp);
  assert.equal(running.l3, l3);
  for (const key of macs) assert.ok(running.table.has(key), "it keeps its MAC table");
  assert.equal(at(b, "S", "do show ip dhcp binding").split("\n").length, leases.split("\n").length);
  b.network().settle(10);
  assert.match(learned(b), /2001:db8:1:/i);
  assert.deepEqual(routes(running), ["vlan1"]);
  at(b, "S", "interface vlan 1", "no ipv6 address autoconfig");
  assert.equal(b.network().nodes.get("S"), running);
  assert.match(at(b, "S", "do show ip dhcp binding"), /10\.0\.0\./);
  assert.doesNotMatch(at(b, "S", "do show ipv6 interface brief"), /2001:db8:1:/i);
  assert.deepEqual(routes(running), []);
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
  const running = b.network().nodes.get("S"), v6 = running.l3.v6;
  at(b, "S", "interface vlan 1", "no ipv6 address autoconfig");
  assert.equal(running.l3.v6, v6);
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

test("no ipv6 address takes autoconfig away from a PC that has another way to be addressed; removing one typed address does not", () => {
  const b = lab(null, 1), pc = () => b.spec().nodes.find(n => n.name === "A0");
  at(b, "A0", "interface eth0", "ipv6 address 2001:db8:1::50/64");
  at(b, "A0", "interface eth0", "no ipv6 address 2001:db8:1::50/64");
  assert.deepEqual(pc().slaac, ["eth0"]);
  assert.match(createSession(b, "A0", {mode: "config"}).exec("interface eth0").output, /^$/);
  const s = createSession(b, "A0", {mode: "config"});
  s.exec("interface eth0");
  assert.match(s.exec("no ipv6 address").output, /^%.*needs an address on every cabled interface/);   // as `no ipv6 address autoconfig` says
  at(b, "A0", "interface eth0", "ip address 10.0.0.9 255.255.255.0", "no ipv6 address");
  assert.equal(pc().slaac, undefined);
});

test("exports of a switch with autoconfig write it or say it is left out", () => {
  const b = lab("L3-24");
  at(b, "S", "vlan 10", "exit", "interface vlan 10", "ipv6 address autoconfig");
  const opts = {kind: "switch", ports: b.ports("S")}, model = b.getConfig("S");
  assert.match(linuxCommands(model, opts).join("\n"), /# vlan10 .*autoconfig.*left out/i);
  assert.match(uciCommands(model, opts).join("\n"), /set network\.vlan10\.proto='dhcpv6'/);
  at(b, "S", "interface vlan 10", "ipv6 address 2001:db8:10::5/64");
  assert.match(uciCommands(b.getConfig("S"), opts).join("\n"), /# vlan10 .*autoconfig.*left out/i);
});
