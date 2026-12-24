// The address ranges a DHCP pool has left after exclusions, checked against what the server really hands out.
import {test} from "node:test";
import assert from "node:assert/strict";
import * as dhcp from "../src/dhcp.js";
import {parseCidr, ipToInt, intToIp} from "../src/addr.js";

/** Ask a server on eth0 (10.0.0.x/24) for addresses until it has none left. */
function handedOut(range, excluded, address = "10.0.0.1/24") {
  const c = parseCidr(address), eth0 = {name: "eth0", ip: c.ip, net: c.net, mask: c.mask, mac: "02:00:00:00:00:01"};
  const sent = [], node = {name: "R", ifaces: {eth0}, services: {dhcpPing: 0}, net: {time: 0, _after() {}}, log() {},
    owns: ip => ip === c.ip, send: (i, f) => sent.push(f.ip.udp.payload), sendIp() {}};
  const server = dhcp.dhcpServer(node, {range}, excluded), got = [];
  for (let n = 0; n < 300; n++) {
    const before = sent.length, chaddr = `02:00:00:00:${String(Math.floor(n / 100)).padStart(2, "0")}:${String(n % 100).padStart(2, "0")}`;
    server({dhcp: "discover", xid: n, chaddr}, {}, "eth0");
    if (sent.length === before) break;
    const ip = sent.at(-1).yiaddr;
    server({dhcp: "request", xid: n, chaddr, requested: ip, server: c.ip}, {}, "eth0");
    got.push(ip);
  }
  return got;
}
const expand = ranges => ranges.flatMap(([lo, hi]) => Array.from({length: ipToInt(hi) - ipToInt(lo) + 1}, (_, i) => intToIp(ipToInt(lo) + i)));
const ip = n => `10.0.0.${n}`, r = (a, b = a) => [ip(a), ip(b)];

const CASES = [
  ["exclusion at the start", r(2, 20), [r(2, 5)], [r(6, 20)]],
  ["exclusion in the middle", r(2, 20), [r(8, 10)], [r(2, 7), r(11, 20)]],
  ["exclusion at the end", r(2, 20), [r(15, 20)], [r(2, 14)]],
  ["several gaps", r(2, 20), [r(4), r(8, 9), r(15, 16)], [r(2, 3), r(5, 7), r(10, 14), r(17, 20)]],
  ["overlapping and adjacent exclusions, in any order", r(2, 20), [r(11, 12), r(5, 9), r(7, 10), r(6)], [r(2, 4), r(13, 20)]],
  ["one address left", r(2, 20), [r(2, 8), r(10, 20)], [r(9)]],
  ["exclusions outside the pool", r(10, 20), [r(1, 5), r(30, 40)], [r(10, 20)]],
  ["exclusions that reach across both ends", r(10, 20), [r(5, 11), r(19, 25)], [r(12, 18)]],
  ["everything excluded", r(10, 20), [r(1, 254)], []],
  ["the server's own address at the start", r(1, 20), [r(11, 12)], [r(2, 10), r(13, 20)]],
  ["no exclusions", r(10, 20), [], [r(10, 20)]],
];
for (const [name, range, excluded, want] of CASES) test(`free ranges: ${name}`, () => {
  assert.deepEqual(dhcp.dhcpFreeRanges(range, [...excluded, r(1)]), want);
  assert.deepEqual(expand(want), handedOut(range, excluded));
});
