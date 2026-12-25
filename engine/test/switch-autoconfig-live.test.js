// `ipv6 address autoconfig` added to a running switch's VLAN interface, timed in the network itself.
import test from "node:test";
import assert from "node:assert/strict";
import {applySpec, loadSpec} from "../src/spec.js";

const spec = (extra = {}) => {
  const pcs = Array.from({length: 12}, (_, i) => ({name: `A${i}`, kind: "host", slaac: ["eth0"]}));
  return {nodes: [{name: "R", kind: "router", ifaces6: {eth0: "2001:db8:1::1/64"}, ipv6UnicastRouting: true}, ...pcs,
    {name: "S", kind: "switch", ifaces: {vlan1: null}, vlans: {}, ...extra}],
  links: [["R:eth0", "S:p1"], ...pcs.map((h, i) => [`${h.name}:eth0`, `S:p${i + 2}`])]};
};
const learned = net => net.nodes.get("S").l3.v6?.addrs.filter(a => a.slaac).map(a => a.ip) ?? [];

test("a running switch asks at once: it does not take a boot turn behind the PCs listed before it", () => {
  const net = loadSpec(spec());
  net.settle(90);
  const running = net.nodes.get("S"), result = applySpec(net, spec({slaac: ["vlan1"]}));
  assert.ok(result.ok, result.reason);
  assert.ok(net.nodes.get("S") === running);
  net.settle(3);
  assert.match(learned(net).join(), /^2001:db8:1:/);
});
