// A broadcast storm must not keep a ping, a connection or the settle after it running; a network without a loop is never cut short.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {loadSpec, ACTIONS} from "../src/spec.js";

const loopSpec = () => JSON.parse(fs.readFileSync(new URL("../../examples/loop-no-stp/spec.json", import.meta.url)));
/** A network someone is waiting at, as Studio and the console make it. */
const waiting = net => Object.assign(net, {stormBound: true});
/** The action and the settle after it, as every front end runs them. */
const act = (net, action) => { const before = net.events, result = ACTIONS[action.do].run(net, action); net.settle(action.settle ?? 1); return {result, events: net.events - before}; };

test("in a storm every test packet ends unanswered after a bounded amount of work", () => {
  for (const action of [{do: "ping"}, {do: "traceroute"}, {do: "udp", port: 7}, {do: "tcp", port: 80}, {do: "tcp", port: 80, http: "/"}]) {
    const net = waiting(loadSpec(loopSpec())), {result, events} = act(net, {src: "PC1", dst: "10.0.0.2", ...action});
    assert.ok(events <= 3 * net.stormBudget() + 100, `${action.do}: ${events} events`);
    assert.ok(!result.ok && !result.reached, `${action.do}: ${JSON.stringify(result)}`);
    if (action.do === "traceroute") assert.match(result.error, /too busy/);
  }
});

test("a storm on a bigger network is given more work before a test packet gives up", () => {
  const ring = hosts => {
    const spec = loopSpec();
    for (let i = 0; i < hosts; i++) { spec.nodes.push({name: `X${i}`, kind: "host", ifaces: {eth0: `10.0.1.${i + 1}/16`}}); spec.links.push([`X${i}:eth0`, `SW1:x${i}`]); }
    return loadSpec(spec);
  };
  assert.ok(ring(100).stormBudget() > ring(0).stormBudget() + 100 * 100);
});

/** 16 switches of 24 hosts under one core: 401 devices, no loop. */
function campus() {
  const nodes = [{name: "CORE", kind: "switch", stp: {mode: "rapid-pvst", priority: 4096}}], links = [];
  let h = 0;
  for (let i = 0; i < 16; i++) {
    nodes.push({name: `S${i}`, kind: "switch", stp: {mode: "rapid-pvst"}}); links.push([`S${i}:up`, `CORE:p${i}`]);
    for (let j = 0; j < 24; j++) { h++; nodes.push({name: `H${h}`, kind: "host", ifaces: {e: `10.0.${Math.floor(h / 250)}.${h % 250 + 1}/16`}}); links.push([`H${h}:e`, `S${i}:p${j}`]); }
  }
  return {version: 1, nodes, links};
}
test("401 devices with 1, 2 and 4 broadcast streams answer 4 of 4 pings, and the settle runs its full second", () => {
  const net = loadSpec(campus());
  net._start(); net.run(60);
  let streams = 0;
  for (const count of [1, 2, 4]) {
    for (; streams < count; streams++) {
      const n = net.node(`H${2 + streams}`), send = () => { n.sendIp({dst: "255.255.255.255", ttl: 64, proto: "udp", udp: {sport: 5000, dport: 9, payload: null, size: 100}}); net._after(0.01, send, true); };
      send();
    }
    for (let k = 0; k < 4; k++) {
      const start = net.time, {result} = act(net, {do: "ping", src: "H1", dst: "10.0.0.31"});
      assert.equal(result.ok, true, `${count} streams, ping ${k + 1}: ${result.error}`);
      assert.ok(net.time - start > 0.99, `${count} streams: the settle stopped after ${net.time - start} s`);
    }
  }
});
