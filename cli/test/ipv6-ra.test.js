// Router advertisements and autoconfiguration from the CLI: ipv6 nd ... on a router, ipv6 address autoconfig on a host, and what the host learns.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {ROOT} from "./helpers.js";
import {validateSpec} from "../../engine/src/index.js";

// (the validator spec has duplicate address detection on, which delays the first solicitation by a second: these tests are about the commands)
const lab = () => { const s = JSON.parse(fs.readFileSync(path.join(ROOT, "validate/ipv6/ipv6-ra.json"), "utf8")); for (const n of s.nodes) delete n.dad; return s; };
const node = (b, n) => b.spec().nodes.find(x => x.name === n);

test("ipv6 nd on a router builds the ra key; ipv6 address autoconfig on a host builds slaac; undo removes them", () => {
  const b = engineBackend(lab()), r = createSession(b, "R", {mode: "config"}), h = createSession(b, "A", {mode: "config"});
  r.exec("interface eth1"); assert.equal(r.exec("ipv6 nd interval 30").output, "");   // may be typed before the prefix
  assert.equal(r.exec("ipv6 nd prefix 2001:db8:2::/64").output, "");
  for (const c of ["ipv6 nd interval 30", "ipv6 nd router-lifetime 0", "ipv6 nd valid-lifetime 7200", "ipv6 nd preferred-lifetime 3600"]) assert.equal(r.exec(c).output, "", c);
  assert.deepEqual(node(b, "R").ra.eth1, {prefix: "2001:db8:2::/64", interval: 30, routerLifetime: 0, validLifetime: 7200, preferredLifetime: 3600});
  assert.match(r.exec("ipv6 nd prefix 2001:db8:2::/48").output, /^%.*64/);
  assert.equal(r.exec("no ipv6 nd").output, ""); assert.equal(node(b, "R").ra.eth1, undefined);
  h.exec("interface eth0"); assert.deepEqual(node(b, "A").slaac, ["eth0"]);
  assert.equal(h.exec("no ipv6 address autoconfig").output, "");
  assert.equal(node(b, "A").ifaces.eth0, null);
  assert.equal(node(b, "A").slaac, undefined);
  assert.equal(h.exec("ipv6 address autoconfig").output, "");
  assert.equal(h.exec("ipv6 address 2001:db8:1::50/64").output, ""); assert.equal(h.exec("no ipv6 address autoconfig").output, "");
  assert.equal(node(b, "A").slaac, undefined); assert.equal(node(b, "A").ifaces6.eth0, "2001:db8:1::50/64");
});

test("a host with autoconfig shows it in running-config and learns a default route and address (show ipv6 route)", () => {
  const b = engineBackend(lab()), a = createSession(b, "A", {mode: "priv"}), r = createSession(b, "R", {mode: "priv"});
  assert.match(a.exec("show running-config").output, /interface eth0\n[^!]*ipv6 address autoconfig/);
  assert.match(r.exec("show running-config").output, / ipv6 nd prefix 2001:db8:1::\/64/);
  a.exec("ping 2001:db8:1::1");
  const rows = JSON.parse(a.exec("show ipv6 route | json").output);
  assert.ok(rows.some(x => x.protocol === "ra" && x.prefix === "::/0" && x.nextHop.startsWith("fe80::") && x.interface === "eth0"), JSON.stringify(rows));
  assert.ok(rows.some(x => x.protocol === "connected" && x.prefix === "2001:db8:1::/64"));
  assert.match(a.exec("show ipv6 route").output, /A {2}::\/0 via fe80::/);
});

test("show ipv6 nd (router) and show ipv6 autoconfig (host) have a JSON form", () => {
  const b = engineBackend(lab()), a = createSession(b, "A", {mode: "priv"}), r = createSession(b, "R", {mode: "priv"});
  const nd = JSON.parse(r.exec("show ipv6 nd | json").output);
  assert.ok(nd.some(x => x.interface === "eth0" && x.prefix === "2001:db8:1::/64"), JSON.stringify(nd));
  assert.match(r.exec("show ipv6 nd").output, /Interface +Prefix/);
  assert.deepEqual(JSON.parse(a.exec("show ipv6 autoconfig | json").output), [{interface: "eth0", addresses: ["2001:db8:1::ff:fe00:1/64"], gateways: ["fe80::ff:fe00:3"]}]);   // the console lets the advertisement arrive first; the values validate/ipv6 matched against Linux
  const rows = JSON.parse(a.exec("show ipv6 autoconfig | json").output);
  assert.equal(rows[0].addresses.length, 1); assert.match(rows[0].addresses[0], /^2001:db8:1:.*\/64$/); assert.match(rows[0].gateways[0], /^fe80::/);
  assert.match(a.exec("show ipv6 autoconfig").output, /Built addresses/);
});

for (const length of [64, 80]) test(`late unicast-routing advertises /${length} and withdraws the gateway`, () => {
  const spec = lab(), router = spec.nodes.find(n => n.name === "R");
  delete router.ra;
  router.ifaces6.eth0 = "2001:db8:1::1/" + length;
  const b = engineBackend(spec), r = createSession(b, "R", {mode:"priv"}), a = createSession(b, "A", {mode:"priv"});
  const routes = () => a.exec("show ipv6 route").output;
  b.advance(20);
  assert.doesNotMatch(r.exec("show running-config").output, /ipv6 unicast-routing/);
  r.exec("conf t");
  assert.equal(r.exec("ipv6 unicast-routing").output, "");
  assert.equal(node(b,"R").ipv6UnicastRouting, true);
  b.advance(2);
  assert.match(routes(), /::\/0 via fe80/);
  assert.equal(/2001:db8:1:/.test(a.exec("show ipv6 autoconfig").output), length === 64);
  r.exec("interface eth0");
  assert.equal(r.exec("ipv6 nd ra suppress").output, "");
  b.advance(2);
  assert.doesNotMatch(routes(), /::\/0 via fe80/);
  assert.equal(r.exec("no ipv6 nd ra suppress").output, "");
  b.advance(2);
  assert.match(routes(), /::\/0 via fe80/);
  r.exec("exit");
  assert.match(r.exec("no ipv6 unicast-routing").output, /forward/);
  b.advance(2);
  assert.doesNotMatch(routes(), /::\/0 via fe80/);
  assert.equal(node(b,"R").ipv6UnicastRouting, false);
});

test("a pasted two-port configuration reaches a waiting PC and updates the connected prefix", () => {
  const spec = JSON.parse(fs.readFileSync(path.join(ROOT, "examples/itn-07-ipv6-slaac/spec.json")));
  const b = engineBackend(spec), r = createSession(b, "R1", {mode:"config"}), a = createSession(b, "EDIT", {mode:"config"});
  const apply = (session, ...commands) => {
    for (const command of commands) assert.equal(session.exec(command).output, "", command);
  };
  apply(a, "interface fa0", "ipv6 address autoconfig", "end");
  b.advance(20);
  apply(r, "ipv6 unicast-routing", "interface g0/0", "ipv6 address 2001:db8:1::1/64", "no shutdown",
    "interface g0/1", "ipv6 address 2001:db8:2::1/64", "no shutdown");
  b.advance(3);
  const learned = () => a.exec("show ipv6 autoconfig").output;
  assert.match(learned(), /2001:db8:1:/);
  apply(r, "interface g0/0", "shutdown", "ipv6 address 2001:db8:3::1/64");
  b.advance(3);
  assert.doesNotMatch(learned(), /2001:db8:3:/);
  apply(r, "no shutdown");
  b.advance(3);
  assert.match(learned(), /2001:db8:3:/);
  apply(r, "no ipv6 address");
  b.advance(3);
  assert.doesNotMatch(learned(), /fe80:/);
});

test("a multilayer switch answers solicitations and exports only active prefixes", async () => {
  const {linuxCommands} = await import("../src/backends/linux.js");
  const {frrConfig} = await import("../src/backends/frr.js");
  const {uciCommands} = await import("../src/backends/openwrt.js");
  const b = engineBackend({nodes: [
    {name:"S", kind:"switch", ipv6UnicastRouting:true, ifaces6:{p1:"2001:db8:1::1/64",p2:"2001:db8:2::1/64"},ra:{p2:{suppress:true}}},
    {name:"PC", kind:"host", slaac:["eth0"]}, {name:"B", kind:"host", slaac:["eth0"]}], links:[["S:p1","PC:eth0"],["S:p2","B:eth0"]]});
  b.advance(10);
  const a = createSession(b, "PC", {mode:"priv"});
  assert.match(a.exec("show ipv6 autoconfig").output, /2001:db8:1:/);
  const sw = createSession(b, "S", {mode:"priv"});
  assert.match(sw.exec("show ipv6 interface").output, /Router advertisements: 2001:db8:1::\/64 every 600s, router lifetime 1800s, valid 2592000s, preferred 604800s/);
  assert.match(sw.exec("show ipv6 interface p2").output, /suppressed/);
  assert.doesNotMatch(createSession(b, "B", {mode:"priv"}).exec("show ipv6 autoconfig").output, /fe80:/);
  const model = b.getConfig("S");
  for (const text of [linuxCommands(model,{kind:"switch"}).join("\n"), frrConfig(model)]) {
    assert.match(text, /prefix 2001:db8:1::\/64/);
    assert.doesNotMatch(text, /prefix 2001:db8:2::\/64/);
  }
  const uci = uciCommands(model).join("\n");
  assert.match(uci, /ra_p1.ra='server'/);
  assert.doesNotMatch(uci, /ra_p2/);
});

// The course's commands on the lab, typed one at a time.
const itn07 = () => JSON.parse(fs.readFileSync(path.join(ROOT, "examples/itn-07-ipv6-slaac/spec.json")));
const typed = (backend, device, ...commands) => {
  const s = createSession(backend, device, {mode: "config", authenticate: false});
  for (const command of commands) assert.doesNotMatch(s.exec(command).output || "", /%/, command);
  return s;
};
const running = (backend, device) => createSession(backend, device, {mode: "priv", authenticate: false}).exec("show running-config").output;
const learnedBy = backend => createSession(backend, "EDIT", {mode: "priv", authenticate: false}).exec("show ipv6 autoconfig").output;
const pasted = text => {
  const backend = engineBackend(itn07());
  typed(backend, "R1", ...text.split("\n").map(l => l.trim()).filter(l => l && l !== "!" && l !== "end"));
  typed(backend, "EDIT", "interface fa0", "ipv6 address autoconfig");
  backend.advance(5);
  return backend;
};
const R1 = ["ipv6 unicast-routing", "interface g0/0", "ipv6 address 2001:db8:70:1::1/64", "ipv6 nd other-config-flag", "no shutdown", "exit"];

test("no ipv6 unicast-routing silences every port but keeps the port settings", () => {
  const b = engineBackend(itn07());
  typed(b, "EDIT", "interface fa0", "ipv6 address autoconfig");
  typed(b, "R1", ...R1, "interface g0/0", "ipv6 nd prefix 2001:db8:70:1::/64");
  b.advance(5);
  assert.match(learnedBy(b), /fe80:/);
  typed(b, "R1", "no ipv6 unicast-routing");
  b.advance(5);
  assert.doesNotMatch(learnedBy(b), /fe80:/);
  const text = running(b, "R1");
  assert.match(text, /^no ipv6 unicast-routing$/m);
  assert.match(text, /ipv6 nd other-config-flag/);
  assert.match(text, /ipv6 nd prefix 2001:db8:70:1::\/64/);
  // saved and reopened, or pasted into a fresh copy: still silent
  for (const copy of [engineBackend(JSON.parse(JSON.stringify(b.spec()))), pasted(text)]) {
    assert.equal(running(copy, "R1"), text);
    copy.advance(30);
    assert.doesNotMatch(learnedBy(copy), /fe80:/);
  }
  typed(b, "R1", "ipv6 unicast-routing");
  b.advance(5);
  assert.match(learnedBy(b), /fe80:/);
  assert.match(running(b, "R1"), /ipv6 nd other-config-flag/);
});

test("the printed configuration behaves the same saved, reopened and pasted back", () => {
  const b = engineBackend(itn07());
  typed(b, "R1", ...R1);
  const text = running(b, "R1");
  for (const copy of [engineBackend(JSON.parse(JSON.stringify(b.spec()))), pasted(text)]) {
    assert.equal(running(copy, "R1"), text);
    typed(copy, "EDIT", "interface fa0", "ipv6 address autoconfig");
    copy.advance(5);
    assert.match(learnedBy(copy), /2001:db8:70:1:/);
  }
});

test("a saved startup configuration keeps the setting over a reload", () => {
  const b = engineBackend(itn07());
  typed(b, "R1", ...R1);
  const s = createSession(b, "R1", {mode: "priv", authenticate: false});
  s.exec("copy running-config startup-config"); s.exec(""); s.exec("reload"); s.exec("");
  b.advance(120);
  assert.match(running(b, "R1"), /^ipv6 unicast-routing$/m);
});

test("show ipv6 interface lists only the interfaces that have IPv6", () => {
  const b = engineBackend(itn07());
  typed(b, "R1", ...R1);
  const out = createSession(b, "R1", {mode: "priv", authenticate: false}).exec("show ipv6 interface").output;
  assert.match(out, /GigabitEthernet0\/0 is up/);
  assert.doesNotMatch(out, /GigabitEthernet0\/1|not configured/);
});

test("the Linux export of a switch forwards IPv6 only when the switch routes", async () => {
  const {linuxCommands} = await import("../src/backends/linux.js");
  const text = extra => {
    const b = engineBackend({nodes: [{name: "S", kind: "switch", ifaces6: {vlan1: "2001:db8:1::2/64"}, ...extra}, {name: "PC", kind: "host"}], links: [["S:p1", "PC:eth0"]]});
    return linuxCommands(b.getConfig("S"), {kind: "switch"}).join("\n");
  };
  assert.match(text({}), /ip -6 addr add 2001:db8:1::2\/64 dev vlan1/);
  assert.match(text({}), /net\.ipv6\.conf\.all\.forwarding=1/);
  assert.match(text({ipRouting: false}), /net\.ipv6\.conf\.all\.forwarding=0/);
});

test("an L3 switch told to route after the PC asked advertises its VLAN interface live", () => {
  const b = engineBackend({nodes: [{name: "S", kind: "switch", model: "L3-24"}, {name: "EDIT", kind: "host", model: "PC"}], links: [["S:GigabitEthernet1/0/1", "EDIT:FastEthernet0"]]});
  typed(b, "EDIT", "interface fa0", "ipv6 address autoconfig");
  b.advance(30);
  typed(b, "S", "interface vlan 1", "ipv6 address 2001:db8:9::1/64", "no shutdown", "exit", "ipv6 unicast-routing");
  b.advance(5);
  assert.match(learnedBy(b), /2001:db8:9:/);
});

test("the OpenWrt export says when no advertisement flag is set, since odhcpd would add one", async () => {
  const {uciCommands} = await import("../src/backends/openwrt.js");
  const flags = (...lines) => { const b = engineBackend(itn07()); typed(b, "R1", ...R1.filter(l => !/flag/.test(l)), "interface g0/0", ...lines);
    return uciCommands(b.getConfig("R1"), {ports: b.ports("R1")}).filter(l => /ra_flags/.test(l)).map(l => /'(.*)'/.exec(l)[1]); };
  assert.deepEqual(flags(), ["none"]);
  assert.deepEqual(flags("ipv6 nd managed-config-flag"), ["managed-config"]);
  assert.deepEqual(flags("ipv6 nd other-config-flag"), ["other-config"]);
});

test("the radvd export stays within the values radvd accepts", async () => {
  const {linuxCommands} = await import("../src/backends/linux.js");
  const conf = (...lines) => { const b = engineBackend(itn07()); typed(b, "R1", ...R1, "interface g0/0", ...lines);
    return linuxCommands(b.getConfig("R1"), {kind: "router"}).find(l => /radvd\.conf/.test(l) && /printf/.test(l)); };
  assert.match(conf("ipv6 nd interval 3"), /MaxRtrAdvInterval 4; MinRtrAdvInterval 3;/);
  assert.match(conf("ipv6 nd interval 9"), /MaxRtrAdvInterval 9; MinRtrAdvInterval 3;/);
  assert.doesNotMatch(conf("ipv6 nd interval 10"), /MinRtrAdvInterval/);
  assert.match(conf("ipv6 nd valid-lifetime 1000"), /AdvValidLifetime 1000; AdvPreferredLifetime 1000;/);
  assert.match(conf("ipv6 nd router-lifetime 300"), /MaxRtrAdvInterval 600; AdvDefaultLifetime 600;/);
  assert.match(conf("ipv6 nd router-lifetime 0"), /AdvDefaultLifetime 0;/);
});

test("no ipv6 unicast-routing is taken on a port that has a prefix to advertise but no address", () => {
  const b = engineBackend(itn07());
  typed(b, "R1", ...R1, "interface g0/0", "ipv6 nd prefix 2001:db8:70:1::/64", "no ipv6 address", "exit", "no ipv6 unicast-routing");
  assert.match(running(b, "R1"), /^no ipv6 unicast-routing$/m);
});

test("an L3 switch that advertises answers a solicitation also with ip routing off", () => {
  const b = engineBackend({nodes: [{name: "S", kind: "switch", model: "L3-24", ipRouting: false, ipv6UnicastRouting: true, ifaces6: {vlan1: "2001:db8:9::1/64"}},
    {name: "EDIT", kind: "host", model: "PC"}], links: [["S:GigabitEthernet1/0/1", "EDIT:FastEthernet0"]]});
  b.advance(60);   // its first advertisements are over
  typed(b, "EDIT", "interface fa0", "ipv6 address autoconfig");
  b.advance(5);
  assert.match(learnedBy(b), /2001:db8:9:/);
});

const exportsOf = async (b, device, kind = "router") => {
  const {linuxCommands} = await import("../src/backends/linux.js");
  const {frrConfig} = await import("../src/backends/frr.js");
  const {uciCommands, uciNotRendered} = await import("../src/backends/openwrt.js");
  const model = b.getConfig(device), ports = b.ports(device);
  return {linux: linuxCommands(model, {kind, ports}).join("\n"), frr: frrConfig(model, {kind, ports}), uci: uciCommands(model, {ports}).join("\n"),
    skipped: uciNotRendered(model, {ports}).map(x => x.what)};
};
const linkLocalOnly = extra => engineBackend({nodes: [{name: "R", kind: "router", linkLocal6: {eth0: "fe80::1"}, ...extra}, {name: "PC", kind: "host", slaac: ["eth0"]}], links: [["R:eth0", "PC:eth0"]]});
const seen = (b, device = "PC") => createSession(b, device, {mode: "priv", authenticate: false}).exec("show ipv6 autoconfig | json").output;

test("a port with only a link-local address advertises the gateway and no prefix", async () => {
  const b = linkLocalOnly({ipv6UnicastRouting: true});
  b.advance(5);
  assert.deepEqual(JSON.parse(seen(b)), [{interface: "eth0", addresses: [], gateways: ["fe80::1"]}]);
  const r = createSession(b, "R", {mode: "priv"});
  assert.match(r.exec("show ipv6 nd").output, /eth0 +none/);
  assert.match(r.exec("show ipv6 interface eth0").output, /Router advertisements: no prefix, every 600s, router lifetime 1800s/);
  const out = await exportsOf(b, "R");
  assert.match(out.linux, /interface eth0 \{ AdvSendAdvert on;/);
  assert.doesNotMatch(out.linux, /prefix /);
  assert.match(out.linux, /net\.ipv6\.conf\.all\.forwarding=1/);
  assert.match(out.frr, /interface eth0\n ipv6 address fe80::1\/64\n no ipv6 nd suppress-ra/);
  assert.doesNotMatch(out.frr, /ipv6 nd prefix/);
  assert.match(out.uci, /network\.eth0\.proto='static'/);
  assert.match(out.uci, /ra_eth0\.ra_default='2'/);
});

test("a link-local address alone sends nothing without ipv6 unicast-routing", () => {
  for (const extra of [{}, {ipv6UnicastRouting: false}, {ra: {eth0: {interval: 30}}}]) {
    const b = linkLocalOnly(extra);
    b.advance(5);
    assert.deepEqual(JSON.parse(seen(b))[0].gateways, [], JSON.stringify(extra));
  }
});

test("ipv6 nd prefix adds to the connected prefix where ipv6 unicast-routing is stored", async () => {
  const b = engineBackend(itn07());
  typed(b, "R1", ...R1, "interface g0/0", "ipv6 nd prefix 2001:db8:99::/64");
  typed(b, "EDIT", "interface fa0", "ipv6 address autoconfig");
  b.advance(5);
  assert.match(learnedBy(b), /2001:db8:70:1:/);
  assert.match(learnedBy(b), /2001:db8:99:/);
  const r = createSession(b, "R1", {mode: "priv", authenticate: false});
  assert.match(r.exec("show ipv6 nd").output, /2001:db8:70:1::\/64[\s\S]*2001:db8:99::\/64/);
  assert.match(r.exec("show ipv6 interface g0/0").output, /Router advertisements: 2001:db8:70:1::\/64 and 2001:db8:99::\/64 every/);
  const out = await exportsOf(b, "R1");
  for (const text of [out.linux, out.frr]) { assert.match(text, /prefix 2001:db8:70:1::\/64/); assert.match(text, /prefix 2001:db8:99::\/64/); }
  assert.ok(out.skipped.some(x => /advertised prefix other than/.test(x)), out.skipped.join());
  typed(b, "R1", "interface g0/0", "ipv6 nd prefix 2001:db8:70:1::/64");
  assert.equal((await exportsOf(b, "R1")).linux.match(/prefix 2001:db8:70:1::\/64/g).length, 1);
});

test("without the stored setting ipv6 nd prefix still replaces the connected prefix", async () => {
  const b = engineBackend({nodes: [{name: "R", kind: "router", ifaces6: {eth0: "2001:db8:1::1/64"}, ra: {eth0: {prefix: "2001:db8:99::/64"}}},
    {name: "PC", kind: "host", slaac: ["eth0"]}], links: [["R:eth0", "PC:eth0"]]});
  b.advance(5);
  assert.match(seen(b), /2001:db8:99:/);
  assert.doesNotMatch(seen(b), /2001:db8:1:/);
  const out = await exportsOf(b, "R");
  for (const text of [out.linux, out.frr]) assert.doesNotMatch(text, /prefix 2001:db8:1::\/64/);
});

test("ipv6 nd suppress-ra is the older spelling of ipv6 nd ra suppress", () => {
  const b = engineBackend(itn07());
  typed(b, "R1", ...R1, "interface g0/0", "ipv6 nd suppress-ra");
  assert.match(running(b, "R1"), /^ ipv6 nd ra suppress$/m);
  assert.doesNotMatch(running(b, "R1"), /suppress-ra/);
  typed(b, "R1", "interface g0/0", "no ipv6 nd suppress-ra");
  assert.doesNotMatch(running(b, "R1"), /suppress/);
});

const twoVlans = extra => engineBackend({nodes: [
  {name: "S", kind: "switch", model: "L3-24", ipRouting: false, vlans: {"GigabitEthernet1/0/1": {mode: "access", access: 1}, "GigabitEthernet1/0/2": {mode: "access", access: 2}},
    ifaces: {vlan1: "10.0.1.1/24", vlan2: "10.0.2.1/24"}, ifaces6: {vlan1: "2001:db8:1::1/64", vlan2: "2001:db8:2::1/64"}, ...extra},
  {name: "A", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.1.10/24"}, gw: "10.0.1.1", ifaces6: {FastEthernet0: "2001:db8:1::10/64"}, gw6: "2001:db8:1::1"},
  {name: "B", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.2.10/24"}, gw: "10.0.2.1", ifaces6: {FastEthernet0: "2001:db8:2::10/64"}, gw6: "2001:db8:2::1"}],
  links: [["S:GigabitEthernet1/0/1", "A:FastEthernet0"], ["S:GigabitEthernet1/0/2", "B:FastEthernet0"]]});
const pingFrom = (b, address) => createSession(b, "A", {mode: "priv", authenticate: false}).exec("ping " + address).output;

test("an L3 switch with no ip routing but ipv6 unicast-routing forwards IPv6 and not IPv4", async () => {
  const b = twoVlans({ipv6UnicastRouting: true});
  assert.match(pingFrom(b, "2001:db8:2::10"), /4 answered/);
  assert.match(pingFrom(b, "10.0.2.10"), / 0 answered/);
  const {linux} = await exportsOf(b, "S", "switch");
  assert.match(linux, /net\.ipv6\.conf\.all\.forwarding=1/);
  assert.match(linux, /net\.ipv4\.ip_forward=0/);
  assert.match(pingFrom(twoVlans({}), "2001:db8:2::10"), / 0 answered/);
});

test("the Linux export puts a typed link-local address in place of the automatic one", async () => {
  const {linuxCommands} = await import("../src/backends/linux.js");
  const text = (b, device, kind, options = {}) => linuxCommands(b.getConfig(device), {kind, ports: b.ports(device), ...options}).join("\n");
  const router = text(linkLocalOnly({ipv6UnicastRouting: true}), "R", "router");
  assert.match(router, /sysctl -w net\.ipv6\.conf\.eth0\.addr_gen_mode=1\nip -6 addr flush dev eth0 scope link\nip -6 addr add fe80::1\/64 dev eth0\n/);
  // also where nothing is advertised, and IPv6 stays on under the validators' settings
  const quiet = text(linkLocalOnly({}), "R", "router", {labParity: true});
  assert.match(quiet, /ip -6 addr add fe80::1\/64 dev eth0 nodad/);
  assert.doesNotMatch(quiet, /disable_ipv6/);
  const sw = text(twoVlans({ipv6UnicastRouting: true, linkLocal6: {vlan1: "fe80::5"}}), "S", "switch", {labParity: true});
  assert.ok(sw.indexOf("name vlan1 type vlan") < sw.indexOf("ip -6 addr add fe80::5/64 dev vlan1 nodad"), sw);
  assert.ok(sw.indexOf("name vlan1 type vlan") < sw.indexOf("net.ipv6.neigh.vlan1."), "a VLAN interface's settings follow its creation");
  assert.doesNotMatch(sw, /conf\.vlan1\.accept_dad/);
});

test("a typed link-local address that is a port's only address can be removed and typed again", () => {
  for (const command of ["no ipv6 address fe80::1 link-local", "no ipv6 address"]) {
    const b = linkLocalOnly({ipv6UnicastRouting: true}), r = createSession(b, "R", {mode: "config"});
    r.exec("interface eth0");
    assert.equal(r.exec(command).output, "", command);
    assert.equal(node(b, "R").linkLocal6?.eth0, undefined);
    assert.ok(validateSpec(b.spec()).ok);
    assert.equal(r.exec("ipv6 address fe80::1 link-local").output, "");
    assert.equal(node(b, "R").linkLocal6.eth0, "fe80::1");
  }
});

test("messages say what really happens: IPv6 forwarding on a switch with no ip routing, and the interface's own prefix", () => {
  const off = (b, d) => createSession(b, d, {mode: "config"}).exec("no ipv6 unicast-routing").output;
  assert.doesNotMatch(off(twoVlans({ipv6UnicastRouting: true}), "S"), /still forwards/);
  assert.match(off(linkLocalOnly({ipv6UnicastRouting: true}), "R"), /still forwards IPv6/);
  const b = engineBackend(lab()), r = createSession(b, "R", {mode: "config"});
  for (const c of ["ipv6 unicast-routing", "interface eth1", "ipv6 nd prefix 2001:db8:77::/64"]) r.exec(c);
  const own = node(b, "R").ifaces6.eth1.replace(/::.*/, "::/64");
  assert.match(r.exec(`no ipv6 nd prefix ${own}`).output, /interface's own prefix/);
  assert.equal(r.exec("no ipv6 nd prefix 2001:db8:77::/64").output, "");
  // The answers hold whether or not anything is being advertised.
  assert.match(r.exec("no ipv6 nd prefix").output, /No prefix was set here/);
  r.exec("ipv6 nd ra suppress");
  assert.match(r.exec(`no ipv6 nd prefix ${own}`).output, /comes from the interface's IPv6 address/);
  assert.match(r.exec("no ipv6 nd prefix 2001:db8:78::/64").output, /was not set here/);
});

test("FRR gets a typed link-local address; the OpenWrt export says it leaves it out", async () => {
  const {frr} = await exportsOf(linkLocalOnly({ipv6UnicastRouting: true}), "R", "router");
  assert.match(frr, /interface eth0\n[^!]* ipv6 address fe80::1\/64/);
  const {uciNotRendered} = await import("../src/backends/openwrt.js"), b = linkLocalOnly({ipv6UnicastRouting: true});
  assert.ok(uciNotRendered(b.getConfig("R"), {kind: "router", ports: b.ports("R")}).some(x => /link-local/.test(x.what)));
});
