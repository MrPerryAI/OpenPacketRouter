// A frame on a cable that is unplugged or cut never arrives.
import test from "node:test";
import assert from "node:assert/strict";
import {loadSpec} from "../src/spec.js";

const spec = () => ({version: 1, nodes: [{name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}], links: [["A:eth0", "B:eth0", 500]]});
for (const [how, stop] of Object.entries({
  unplugged: net => net.syncAdmin(new Set([0]), true),
  "cut by an action": net => net.setLink("A:eth0", false),
})) test(`${how}: the frame already on the cable is lost`, () => {
  const net = loadSpec(spec());
  net._start(); net.run(2);
  let arrived = 0;
  net.taps = new Set(); const b = net.node("B"), receive = b.receive.bind(b);
  b.receive = (port, frame) => { arrived++; return receive(port, frame); };
  net.node("A").sendIp({dst: "10.0.0.2", ttl: 64, proto: "icmp", icmp: {type: 8, code: 0, id: 1, seq: 1}});
  net.run(net.time + 0.1);
  stop(net);
  net.run(net.time + 2);
  assert.equal(arrived, 0);
});
