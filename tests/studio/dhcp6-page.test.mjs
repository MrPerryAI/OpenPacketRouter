// Studio: the IPv6 half of a router's DHCP page. Its forms make CLI commands; a PC gets its settings from them.
import test from "node:test";
import assert from "node:assert/strict";
import {configureDevice, fastForward, fileToProject, getState, load, moveNode, projectToFile, runCli, servicesOf, setMode, specJson} from "../../studio/src/store.js";
import {keptChoice, pool6Commands, relay6Commands, serveCommands} from "../../studio/src/dhcp6-forms.js";

setMode("sim");
const spec = {version: 1, name: "v6", nodes: [{name: "R1", kind: "router", model: "R2"}, {name: "PC", kind: "host", model: "PC"}],
  links: [["R1:GigabitEthernet0/0", "PC:FastEthernet0"]]};
const G0 = "GigabitEthernet0/0";
const run = (device, commands) => assert.equal(configureDevice(device, commands).error, "", commands.join("; "));
const sv = () => servicesOf("R1").dhcp6;
const port = () => sv().ports.find(p => p.name === G0);
const pool = (draft, was = null) => {
  const r = pool6Commands(draft, sv().pools, was);
  assert.equal(r.problem, undefined, r.problem);
  run("R1", r.commands);
};
const serve = choice => run("R1", serveCommands(choice, sv().ports.find(p => p.name === choice.iface)));
const LAN = {name: "LAN", prefix: "2001:db8:1::/64", dns: "2001:db8::53", domain: "school.lan"};
const start = () => {
  assert.equal(load(spec, [], "v6", {keepHash: true}), true);
  run("R1", [`interface ${G0}`, "no shutdown", "ipv6 address 2001:db8:1::1/64"]);
  run("PC", ["interface FastEthernet0", "ipv6 address autoconfig", "ipv6 dhcp client"]);
};
const pc = () => { fastForward(120); return runCli("PC", "show ipv6 dhcp").output; };
const reopen = () => {
  const file = projectToFile({spec: JSON.parse(specJson()), actions: [], layout: getState().pos});
  assert.equal(load(fileToProject(file).spec, [], "Reopened", {keepHash: true}), true);
};

test("a pool made and served from the page gives a PC an address and the DNS server, also after save and reopen", () => {
  start();
  assert.deepEqual(sv().pools, []);
  assert.equal(sv().routing, false);
  run("R1", ["ipv6 unicast-routing"]);
  assert.equal(sv().routing, true);
  pool(LAN);
  serve({iface: G0, pool: "LAN", managed: true, other: false});
  assert.match(pc(), /Address leased\s+2001:db8:1::1000\s+2001:db8::53/);
  assert.deepEqual(sv().pools, [LAN]);
  assert.deepEqual(port(), {name: G0, address: "2001:db8:1::1/64", serves: {mode: "pool", pool: "LAN"}, managed: true, other: false});
  const before = sv();
  reopen();
  assert.deepEqual(sv(), before);
  assert.match(pc(), /Address leased\s+2001:db8:1::1000\s+2001:db8::53/);
});

test("a pool without a prefix gives settings only", () => {
  start();
  pool({name: "INFO", prefix: "", dns: "2001:db8::53", domain: ""});
  serve({iface: G0, pool: "INFO", managed: false, other: true});
  assert.match(pc(), /DNS settings received\s+2001:db8::53/);
});

test("editing changes and clears fields, the flags follow the form, and a pool can be taken off and deleted", () => {
  start();
  pool(LAN);
  serve({iface: G0, pool: "LAN", managed: true, other: true});
  // loaded with Edit: what is emptied is removed
  pool({...LAN, dns: "2001:db8::54", domain: ""}, sv().pools[0]);
  assert.deepEqual(sv().pools, [{name: "LAN", prefix: "2001:db8:1::/64", dns: "2001:db8::54", domain: null}]);
  // typed over an existing name without Edit: empty fields stay
  pool({name: "LAN", prefix: "", dns: "", domain: "lab.lan"});
  assert.deepEqual(sv().pools, [{name: "LAN", prefix: "2001:db8:1::/64", dns: "2001:db8::54", domain: "lab.lan"}]);
  pool({name: "LAN", prefix: "", dns: "", domain: "lab.lan"}, sv().pools[0]);
  assert.deepEqual(sv().pools, [{name: "LAN", prefix: null, dns: null, domain: "lab.lan"}]);
  serve({iface: G0, pool: "LAN", managed: false, other: true});
  assert.equal(port().managed, false);
  assert.equal(port().other, true);
  serve({iface: G0, pool: "", managed: false, other: false});
  assert.deepEqual([port().serves, port().managed, port().other], [null, false, false]);
  run("R1", ["no ipv6 dhcp pool LAN"]);
  assert.deepEqual(sv().pools, []);
});

test("relay, and a server typed straight on the port, are read back and can be removed", () => {
  start();
  run("R1", relay6Commands({iface: G0, server: "2001:db8:12::1", out: ""}).commands);
  assert.deepEqual(port().serves, {mode: "relay", destination: "2001:db8:12::1", out: null});
  run("R1", [`interface ${G0}`, "no ipv6 dhcp relay destination"]);
  run("R1", relay6Commands({iface: G0, server: "fe80::1", out: "GigabitEthernet0/1"}).commands);
  assert.deepEqual(port().serves, {mode: "relay", destination: "fe80::1", out: "GigabitEthernet0/1"});
  run("R1", [`interface ${G0}`, "no ipv6 dhcp relay destination", "ipv6 dhcp server information dns-server 2001:db8::9"]);
  assert.deepEqual(port().serves, {mode: "information", dns: "2001:db8::9"});
  serve({iface: G0, pool: "", managed: false, other: false});
  assert.equal(port().serves, null);
});

test("wrong input gets one sentence that says what to type, and no command", () => {
  const pools = [LAN];
  const bad = (draft, says) => {
    const r = pool6Commands({name: "A", prefix: "", dns: "", domain: "", ...draft}, pools, null);
    assert.equal(r.commands, undefined);
    assert.match(r.problem, says);
    assert.equal(r.problem.match(/\.(\s|$)/g)?.length, 1, r.problem);
  };
  bad({name: ""}, /pool name/i);
  bad({name: "two words"}, /pool name/i);
  bad({name: "address"}, /pool name/i);
  bad({}, /prefix.*2001:db8:1::\/64.*DNS/i);
  bad({prefix: "10.0.0.0/24"}, /2001:db8:1::\/64/);
  bad({prefix: "2001:db8:1::"}, /2001:db8:1::\/64/);
  bad({prefix: "2001:db8:1::/120"}, /\/112/);
  bad({dns: "10.0.0.53"}, /2001:db8::53/);
  bad({prefix: LAN.prefix, domain: "-x y"}, /school\.lan/);
  assert.match(relay6Commands({iface: G0, server: "10.0.0.1", out: ""}).problem, /2001:db8/);
  assert.match(relay6Commands({iface: G0, server: "fe80::1", out: ""}).problem, /fe80/);
});

test("a new name in Edit renames the pool, also on the interface that serves it", () => {
  start();
  run("R1", ["ipv6 unicast-routing"]);
  pool(LAN);
  serve({iface: G0, pool: "LAN", managed: true, other: false});
  const r = pool6Commands({...LAN, name: "STAFF", domain: ""}, sv().pools, sv().pools[0], sv().ports);
  assert.equal(r.problem, undefined);
  run("R1", r.commands);
  assert.deepEqual(sv().pools.map(p => p.name), ["STAFF"]);
  assert.equal(sv().pools[0].prefix, LAN.prefix);
  assert.deepEqual(port().serves, {mode: "pool", pool: "STAFF"});
  assert.match(pc(), /Address leased\s+2001:db8:1::1000/);
  pool({name: "INFO", prefix: "", dns: "2001:db8::53", domain: ""});
  assert.match(pool6Commands({...LAN, name: "INFO"}, sv().pools, sv().pools.find(p => p.name === "STAFF"), sv().ports).problem, /already a pool named INFO/);
});

test("a pool's prefix and DNS server must be addresses a computer can use", () => {
  start();
  for (const prefix of ["::/0", "fe80::/64", "ff02::/64"]) assert.match(pool6Commands({...LAN, prefix}, [], null, []).problem || "", /^Type .*2001:db8/, prefix);
  for (const dns of ["::", "ff02::1"]) assert.match(pool6Commands({...LAN, dns}, [], null, []).problem || "", /^Type .*2001:db8/, dns);
  assert.equal(pool6Commands({...LAN, prefix: "fd00:1::/64"}, [], null, []).problem, undefined);
});

test("a flag ticked before the pool was renamed is applied with the pool's new name", () => {
  const changed = {pool: "LAN", managed: true, other: true}, now = {pool: "STAFF", managed: true, other: false};
  assert.deepEqual(keptChoice(changed, now, [{name: "STAFF"}]), {pool: "STAFF", managed: true, other: true});
  assert.deepEqual(keptChoice(changed, now, [{name: "LAN"}]), changed);
  assert.deepEqual(keptChoice({...changed, pool: ""}, now, []), {...changed, pool: ""});
  assert.deepEqual(keptChoice(null, now, []), now);
});

test("moving a device makes the map one that someone arranged", () => {
  start();
  assert.equal(getState().savedPositions, false);
  moveNode("PC", {x: 300, y: 300});
  assert.equal(getState().savedPositions, true);
});
