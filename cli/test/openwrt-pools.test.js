// OpenWrt export of DHCP pools with excluded addresses: one dhcp section per range that is left.
import {test} from "node:test";
import assert from "node:assert/strict";
import {engineBackend} from "../src/backends/engine.js";
import {uciCommands, uciNotRendered} from "../src/backends/openwrt.js";

const render = (dhcp, excluded, address = "10.0.0.1/24") => {
  const b = engineBackend({nodes: [
    {name: "R", kind: "router", ifaces: {eth0: address}, services: {dhcp, ...(excluded ? {dhcpExcluded: excluded} : {})}},
    {name: "A", kind: "host", ifaces: {eth0: "dhcp"}},
  ], links: [["R:eth0", "A:eth0"]]});
  const model = b.getConfig("R"), opts = {kind: "router", ports: b.ports("R")}, lines = uciCommands(model, opts);
  const pools = {};
  for (const l of lines) {
    const m = /^(?:set|add_list) dhcp\.(pool\d+)(?:\.(\w+))?='?(.*?)'?$/.exec(l); if (!m) continue;
    const p = pools[m[1]] ||= {};
    if (m[2] === "dhcp_option") (p.options ||= []).push(m[3]); else if (m[2]) p[m[2]] = m[3];
  }
  return {lines, pools: Object.values(pools), ranges: Object.values(pools).map(p => [+p.start, +p.limit]), notes: uciNotRendered(model, opts).map(x => x.what)};
};
const ip = n => `10.0.0.${n}`, r = (a, b = a) => [ip(a), ip(b)];
const NOTE = "DHCP pools with address exclusions";

const CASES = [   // pool, exclusions, [start, limit] of each section
  ["at the start", r(2, 20), [r(2, 5)], [[6, 15]]],
  ["in the middle", r(2, 20), [r(8, 10)], [[2, 6], [11, 10]]],
  ["at the end", r(2, 20), [r(15, 20)], [[2, 13]]],
  ["in several places", r(2, 20), [r(4), r(8, 9)], [[2, 2], [5, 3], [10, 11]]],
  ["overlapping and adjacent", r(2, 20), [r(5, 9), r(7, 10), r(11, 12)], [[2, 3], [13, 8]]],
  ["all but one address", r(2, 20), [r(2, 8), r(10, 20)], [[9, 1]]],
  ["outside the pool", r(10, 20), [r(2, 5), r(30, 40)], [[10, 11]]],
  // the router's own address is never handed out, and a range that starts there would be moved up by OpenWrt
  ["behind the router's own address", r(1, 20), [r(11, 12)], [[2, 9], [13, 8]]],
];
for (const [name, range, excluded, want] of CASES) test(`exclusions ${name}`, () => {
  const out = render({range}, excluded);
  assert.deepEqual(out.ranges, want);
  assert.ok(!out.notes.includes(NOTE));
  assert.ok(out.lines.includes("commit dhcp"));
});

test("each range carries the interface, lease time, gateway, DNS server, domain and option 150", () => {
  const out = render({range: r(2, 20), lease: 600, router: ip(1), dns: ip(53), domain: "example.com", option150: ip(150)}, [r(8, 10)]);
  assert.equal(out.pools.length, 2);
  for (const p of out.pools) {
    assert.equal(p.interface, "eth0");
    assert.equal(p.leasetime, "600s");
    assert.deepEqual(p.options, [`3,${ip(1)}`, `6,${ip(53)}`, "15,example.com", `150,${ip(150)}`]);
  }
});

test("a pool with every address excluded has no section and is named", () => {
  const out = render({range: r(10, 20)}, [r(1, 254)]);
  assert.deepEqual(out.pools, []);
  assert.ok(out.notes.includes(NOTE));
  assert.ok(!out.lines.includes("commit dhcp"));
});

test("a second pool on the same subnet is never used by the server and is not exported", () => {
  assert.deepEqual(render({range: r(10, 20), pools: [{range: r(30, 40)}]}).ranges, [[10, 11]]);
});

test("pool .1-.254 with .1-.10 and .100-.110 excluded", () => {
  assert.deepEqual(render({range: r(1, 254)}, [r(1, 10), r(100, 110)], "10.0.0.1/24").ranges, [[11, 89], [111, 144]]);
});

test("a pool that runs past its subnet is not served, so the next pool is the one exported", () => {
  const x = render({range: ["10.0.0.200", "10.0.1.20"], mask: "255.255.255.0", pools: [{range: r(10, 20)}]});
  assert.deepEqual(x.ranges, [[10, 11]]);
  assert.ok(x.notes.includes("DHCP pools with no interface on their subnet"), x.notes.join());
});
test("every pool that is left out is named", () => {
  assert.deepEqual(render({range: r(10, 20)}).notes.filter(n => /DHCP/.test(n)), []);
  assert.deepEqual(render({range: r(10, 20), pools: [{range: ["10.9.0.10", "10.9.0.20"]}]}).notes.filter(n => /DHCP/.test(n)), ["DHCP pools with no interface on their subnet"]);
  const second = render({range: r(10, 20), pools: [{range: r(30, 40)}]}, [r(35, 36)]);
  assert.deepEqual(second.ranges, [[10, 11]]);
  assert.deepEqual(second.notes.filter(n => /DHCP/.test(n)), ["more than one DHCP pool on a subnet"]);
});
