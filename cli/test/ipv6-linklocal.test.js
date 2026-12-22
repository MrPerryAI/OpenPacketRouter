// IPv6 static routes whose next hop is a link-local address: the interface is part of the route.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {linuxCommands} from "../src/backends/linux.js";
import {frrConfig} from "../src/backends/frr.js";
import {ROOT} from "./helpers.js";

const lab = () => JSON.parse(fs.readFileSync(path.join(ROOT, "validate/ipv6/ipv6-ll.json"), "utf8"));
const node = (b, n) => b.spec().nodes.find(x => x.name === n);

test("ipv6 route with a link-local next hop needs the interface and lands in routes6 with it", () => {
  const b = engineBackend(lab()), s = createSession(b, "A", {mode: "config"});
  assert.match(s.exec("ipv6 route 2001:db8:9::/64 fe80::1").output, /link-local.*interface/);
  assert.equal(s.exec("ipv6 route 2001:db8:9::/64 eth0 fe80::1").output, "");
  assert.deepEqual(node(b, "A").routes6.at(-1), ["2001:db8:9::/64", "fe80::1", null, "eth0"]);
  assert.match(s.exec("do show running-config").output, /ipv6 route 2001:db8:9::\/64 eth0 fe80::1/);
  s.exec("no ipv6 route 2001:db8:9::/64 eth0 fe80::1");
  assert.equal(node(b, "A").routes6.length, 1);
});

test("a default route via a link-local next hop stays a route with its interface", () => {
  const b = engineBackend(lab()), c = createSession(b, "C", {mode: "config"});
  assert.deepEqual(node(b, "C").routes6, [["::/0", "fe80::ff:fe00:5", null, "eth0"]]);
  assert.equal(node(b, "C").gw6, undefined);
  assert.match(c.exec("do show ipv6 route").output, /S\s+::\/0 via fe80::ff:fe00:5, out eth0/);
});

test("the Linux and FRR renderings name the interface", () => {
  const b = engineBackend(lab()), r = (dev, fn) => fn(b.getConfig(dev), {kind: b.kind(dev), ports: b.ports(dev)});
  assert.ok(r("A", linuxCommands).includes("ip -6 route add 2001:db8:3::/64 via fe80::ff:fe00:2 dev eth0"));
  assert.ok(r("C", linuxCommands).includes("ip -6 route add default via fe80::ff:fe00:5 dev eth0"));
  assert.match(String(r("A", frrConfig)), /ipv6 route 2001:db8:3::\/64 fe80::ff:fe00:2 eth0/);
});

test("separate defaults can share a link-local address and remove by distance", () => {
  const b = engineBackend(lab()), s = createSession(b, "R1", {mode: "config"});
  for (const tail of ["eth0 fe80::1", "eth1 fe80::1 20"])
    assert.equal(s.exec("ipv6 route ::/0 " + tail).output, "");
  assert.match(s.exec("do show running-config").output, /ipv6 route ::\/0 eth1 fe80::1 20/);
  assert.match(s.exec("do show ipv6 route").output, /out eth1.*20/);
  const defaults = s.exec("do show ipv6 route | json").json.filter(r => r.prefix === "::/0");
  assert.deepEqual(defaults.map(r => [r.interface, r.distance, r.active]), [["eth0", 1, true], ["eth1", 20, false]]);
  const model = b.getConfig("R1"), options = {kind: "router", ports: b.ports("R1")};
  const linux = linuxCommands(model, options);
  assert.ok(linux.includes("ip -6 route add default via fe80::1 dev eth0 metric 1"));
  assert.ok(linux.includes("ip -6 route add default via fe80::1 dev eth1 metric 20"));
  assert.match(String(frrConfig(model, options)), /ipv6 route ::\/0 fe80::1 eth1 20/);
  assert.notEqual(s.exec("no ipv6 route ::/0 eth1 fe80::1 10").output, "");
  assert.equal(s.exec("no ipv6 route ::/0 eth1 fe80::1 20").output, "");
  assert.deepEqual(node(b, "R1").routes6.at(-1), ["::/0", "fe80::1", null, "eth0"]);
});
