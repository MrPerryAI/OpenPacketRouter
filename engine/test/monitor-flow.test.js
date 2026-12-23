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
