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
  r.exec("interface eth1"); assert.equal(r.exec("ipv6 nd interval 30").output.startsWith("%"), true);   // needs a prefix first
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
