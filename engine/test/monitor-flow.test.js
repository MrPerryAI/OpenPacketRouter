import test from "node:test";
import assert from "node:assert/strict";
import {flowCache} from "../src/netflow.js";
import {lab, start, after} from "./monitor-helpers.js";

test("NetFlow version 9 records reach the collector and name the top talker", () => {
  const spec = lab();
  spec.nodes[1].management.flow = {destination: "10.0.0.10", port: 2055, version: 9, interfaces: {eth0: ["ingress"]}};
  spec.nodes[3].services = {traffic: [{to: "10.0.1.20", rate: 80000, size: 1000}]};
  const net = start(spec); after(net, 10);
  const cache = flowCache(net.node("R1"));
  assert.ok(cache.some(f => f.src === "10.0.0.20" && f.dst === "10.0.1.20" && f.proto === 17 && f.dport === 9 && f.inIf === "eth0" && f.packets > 50), JSON.stringify(cache));
  after(net, 40);
  const top = net.node("NMS").flowData.top;
  assert.equal(top[0].src, "10.0.0.20");
  assert.ok(top[0].bytes > 300000, String(top[0].bytes));
});

test("a flow's bytes are the IP lengths of its packets, as a capture shows them", async () => {
  const {encodeFrame} = await import("../src/pcap.js"), spec = lab();
  spec.nodes[1].management.flow = {destination: "10.0.0.10", port: 2055, version: 9, interfaces: {eth0: ["ingress"]}};
  const net = start(spec); let bytes = 0;
  (net.taps ||= new Set()).add((node, port, f) => { if (node.name === "PC" && f.ip?.tcp && f.ip.dst === "10.0.1.20") bytes += encodeFrame(f).length - 14; });
  (await import("../src/spec.js")).ACTIONS.tcp.run(net, {do: "tcp", src: "PC", dst: "10.0.1.20", port: 80}); after(net, 2);
  const seen = flowCache(net.node("R1")).filter(f => f.proto === 6 && f.dst === "10.0.1.20").reduce((n, f) => n + f.bytes, 0);
  assert.ok(bytes > 0); assert.equal(seen, bytes);
});
