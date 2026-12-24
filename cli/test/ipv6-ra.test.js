// Router advertisements and autoconfiguration from the CLI: ipv6 nd ... on a router, ipv6 address autoconfig on a host, and what the host learns.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {ROOT} from "./helpers.js";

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
  assert.match(h.exec("no ipv6 address autoconfig").output, /^%.*needs an address on every cabled interface/);   // the cable would be left with nothing on it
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
  assert.ok(!("ipv6UnicastRouting" in node(b,"R")));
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
