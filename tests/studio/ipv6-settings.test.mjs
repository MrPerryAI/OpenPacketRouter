// The IPv6 part of a PC's IP Configuration: what it reads from the device, the commands it runs, and that they survive save and reload.
import test from "node:test";
import assert from "node:assert/strict";
import {cliState, configureDevice, fastForward, fileToProject, getState, load, projectToFile, setMode, specJson} from "../../studio/src/store.js";
import {ipv6Commands, ipv6Now, ipv6Problem, ipv6Settings} from "../../studio/src/ipv6-settings.js";

setMode("sim");
const spec = {version: 1, nodes: [
  {name: "PC", kind: "host", ifaces: {eth0: "10.0.0.10/24"}},
  {name: "S", kind: "server", ifaces: {eth0: "10.0.0.20/24"}},
], links: [["PC:eth0", "S:eth0"]]};
const pc = () => getState().spec.nodes.find(n => n.name === "PC");
const apply = settings => assert.equal(configureDevice("PC", ipv6Commands(pc(), "eth0", settings)).error, "", JSON.stringify(settings));
const reload = () => {
  const file = projectToFile({spec: JSON.parse(specJson()), actions: [], layout: getState().pos});
  assert.equal(load(fileToProject(file).spec, [], "", {keepHash: true}), true);
};

test("static, automatic and off are applied, read back, and kept by the project file", () => {
  assert.equal(load(spec, [], "", {keepHash: true}), true);
  assert.deepEqual(ipv6Settings(pc(), "eth0"), {mode: "off", address: "", gateway: ""});
  for (const settings of [
    {mode: "static", address: "2001:db8::10/64", gateway: "2001:db8::1"},
    {mode: "static", address: "2001:db8::11/64", gateway: "fe80::1"},
    {mode: "static", address: "2001:db8::12/64", gateway: ""},
    {mode: "auto", address: "", gateway: ""},
    {mode: "static", address: "2001:db8::13/64", gateway: "2001:db8::1"},
    {mode: "off", address: "", gateway: ""},
  ]) {
    apply(settings);
    assert.deepEqual(ipv6Settings(pc(), "eth0"), settings);
    reload();
    assert.deepEqual(ipv6Settings(pc(), "eth0"), settings, "after save and reload");
  }
});

test("a bad address changes nothing", () => {
  assert.equal(load(spec, [], "", {keepHash: true}), true);
  const before = specJson();
  assert.notEqual(configureDevice("PC", ipv6Commands(pc(), "eth0", {mode: "static", address: "hello", gateway: ""})).error, "");
  assert.equal(specJson(), before);
});

// The lab shape: a computer with IPv6 only, cabled.
const only6 = {version: 1, nodes: [
  {name: "PC", kind: "host", ifaces6: {eth0: "2001:db8:1::a/64"}, gw6: "2001:db8:1::1"},
  {name: "S", kind: "server", ifaces6: {eth0: "2001:db8:1::1/64"}},
], links: [["PC:eth0", "S:eth0"]]};

test("an IPv6-only computer takes Automatic, Off and a new static address, in any order", () => {
  const states = [
    {mode: "auto", address: "", gateway: ""},
    {mode: "off", address: "", gateway: ""},
    {mode: "static", address: "2001:db8:5::a/64", gateway: "2001:db8:5::1"},
    {mode: "off", address: "", gateway: ""},
    {mode: "auto", address: "", gateway: ""},
    {mode: "static", address: "2001:db8:1::b/64", gateway: "fe80::1"},
  ];
  assert.equal(load(only6, [], "", {keepHash: true}), true);
  for (const settings of states) {
    apply(settings);
    assert.deepEqual(ipv6Settings(pc(), "eth0"), settings);
    reload();
  }
});

test("routes that only work with the old address go with it", () => {
  assert.equal(load({version: 1, nodes: [
    {name: "PC", kind: "host", ifaces6: {eth0: "2001:db8:2::c/64"}, routes6: [["2001:db8:1::/64", "2001:db8:2::1"]]},
    {name: "S", kind: "server", ifaces6: {eth0: "2001:db8:2::1/64"}},
  ], links: [["PC:eth0", "S:eth0"]]}, [], "", {keepHash: true}), true);
  apply({mode: "auto", address: "", gateway: ""});
  assert.equal(pc().routes6, undefined);
});

test("each port shows and removes only its own gateway", () => {
  assert.equal(load({version: 1, nodes: [
    {name: "PC", kind: "host", ifaces6: {eth0: "2001:db8:1::10/64", eth1: "2001:db8:2::10/64"}, gw6: "2001:db8:1::1"},
    {name: "B", kind: "host", ifaces6: {eth0: "2001:db8:1::1/64"}}, {name: "C", kind: "host", ifaces6: {eth0: "2001:db8:2::1/64"}},
  ], links: [["PC:eth0", "B:eth0"], ["PC:eth1", "C:eth0"]]}, [], "", {keepHash: true}), true);
  assert.equal(ipv6Settings(pc(), "eth1").gateway, "");
  assert.equal(ipv6Settings(pc(), "eth0").gateway, "2001:db8:1::1");
  assert.equal(configureDevice("PC", ipv6Commands(pc(), "eth1", {mode: "off", address: "", gateway: ""})).error, "");
  assert.equal(pc().gw6, "2001:db8:1::1");
});

test("a refused setting is explained in plain words, never with command line text", () => {
  assert.equal(load(only6, [], "", {keepHash: true}), true);
  const say = s => ipv6Problem(pc(), "eth0", s);
  assert.match(say({mode: "static", address: "hello", gateway: ""}), /address.*2001:db8/i);
  assert.match(say({mode: "static", address: "2001:db8:1::a/64", gateway: "nope"}), /gateway/i);
  assert.match(say({mode: "static", address: "2001:db8:1::a", gateway: "2001:db8:1::1"}), /prefix length/);
  assert.match(say({mode: "static", address: "2001:db8:1::a/64", gateway: "2001:db8:9::1"}), /gateway.*same network/i);
  assert.equal(say({mode: "static", address: "2001:db8:1::a/64", gateway: "fe80::1"}), "");
  assert.equal(say({mode: "off", address: "", gateway: ""}), "");
});

// ---------------------------------------------------------------- DHCPv6 on the computer

const router = (flags, pool) => {
  assert.equal(load({version: 1, nodes: [{name: "R1", kind: "router", model: "R2"}, {name: "PC", kind: "host", model: "PC"}, {name: "S", kind: "server", model: "SERVER"}, {name: "SW", kind: "switch"}],
    links: [["R1:GigabitEthernet0/0", "SW:p1"], ["PC:FastEthernet0", "SW:p2"], ["S:GigabitEthernet0", "SW:p3"]]}, [], "", {keepHash: true}), true);
  assert.equal(configureDevice("R1", ["ipv6 unicast-routing", "interface GigabitEthernet0/0", "no shutdown", "ipv6 address 2001:db8:1::1/64",
    "ipv6 dhcp pool LAN", ...pool, "exit", "interface GigabitEthernet0/0", "ipv6 dhcp server LAN", ...flags]).error, "");
};
const managed = () => router(["ipv6 nd managed-config-flag"], ["address prefix 2001:db8:1::/64", "dns-server 2001:db8::53", "domain-name school.lan"]);
const F = "FastEthernet0";
const port = name => name === "S" ? "GigabitEthernet0" : F;
const set = (name, mode, address = "", gateway = "") => assert.equal(configureDevice(name, ipv6Commands(node(name), port(name), {mode, address, gateway})).error, "", `${name} ${mode}`);
const node = name => getState().spec.nodes.find(n => n.name === name);
const now = name => { fastForward(120); return ipv6Now(cliState(name), port(name)); };
/** Everything the project keeps about the port's IPv6 settings. */
const kept = name => { const n = node(name); return {slaac: (n.slaac || []).includes(F), typed: n.ifaces6?.[F] ?? null, client: n.dhcp6?.[F]?.mode ?? null, routes: [...(n.gw6 ? [n.gw6] : []), ...(n.routes6 || [])].length}; };
const WANT = {off: {slaac: false, typed: null, client: null, routes: 0}, auto: {slaac: true, typed: null, client: null, routes: 0},
  dhcp: {slaac: true, typed: null, client: "client", routes: 0}, static: {slaac: false, typed: "2001:db8:1::a/64", client: null, routes: 1}};
const go = (name, mode) => mode === "static" ? set(name, mode, "2001:db8:1::a/64", "2001:db8:1::1") : set(name, mode);

test("DHCPv6 chosen on a PC and a server gets a leased address and the DNS server, also after save and reopen", () => {
  managed();
  for (const name of ["PC", "S"]) {
    set(name, "dhcp");
    assert.equal(ipv6Settings(node(name), port(name)).mode, "dhcp");
    const got = now(name);
    assert.match(got?.addresses.join(", ") ?? "", /2001:db8:1::100\d\/128 \(DHCPv6\)/);
    assert.equal(got.dns, "2001:db8::53");
    assert.equal(got.domain, "school.lan");
    assert.match(got.gateway, /^fe80:/);
    assert.match(got.linkLocal, /^fe80:/);
  }
  reload();
  assert.equal(ipv6Settings(node("PC"), F).mode, "dhcp");
  assert.equal(now("PC").dns, "2001:db8::53");
});

test("a pool that gives settings only: the same choice gets the DNS server, and no leased address", () => {
  router(["ipv6 nd other-config-flag"], ["dns-server 2001:db8::53"]);
  set("PC", "dhcp");
  const got = now("PC");
  assert.equal(got?.dns, "2001:db8::53");
  assert.match(got.addresses.join(", "), /^2001:db8:1:[0-9a-f:]+\/64$/);
});

test("Automatic asks no DHCPv6 server, and leaving DHCPv6 drops the lease and the DNS server", () => {
  managed();
  set("PC", "auto");
  assert.equal(now("PC")?.dns, null);
  assert.doesNotMatch(now("PC").addresses.join(", "), /DHCPv6/);
  set("PC", "dhcp");
  assert.equal(now("PC").dns, "2001:db8::53");
  set("PC", "auto");
  assert.equal(now("PC").dns, null);
  assert.doesNotMatch(now("PC").addresses.join(", "), /DHCPv6/);
});

test("every change between Off, Automatic, DHCPv6 and Static leaves no old setting behind", () => {
  managed();
  const modes = Object.keys(WANT);
  for (const from of modes) for (const to of modes) {
    go("PC", from);
    go("PC", to);
    assert.deepEqual(kept("PC"), WANT[to], `${from} to ${to}`);
    assert.equal(ipv6Settings(node("PC"), F).mode, to, `${from} to ${to}`);
  }
});

test("a computer set up with commands shows DHCPv6, and can be changed to any choice", () => {
  managed();
  for (const before of [["ipv6 dhcp client"], ["ipv6 address autoconfig", "ipv6 dhcp client"], ["ipv6 address 2001:db8:1::77/64", "ipv6 dhcp client"]]) {
    for (const to of Object.keys(WANT)) {
      go("PC", "off");
      assert.equal(configureDevice("PC", [`interface ${F}`, ...before]).error, "", before.join("; "));
      assert.equal(ipv6Settings(node("PC"), F).mode, "dhcp", before.join("; "));
      go("PC", to);
      assert.deepEqual(kept("PC"), WANT[to], `${before.join("; ")} to ${to}`);
    }
  }
});
