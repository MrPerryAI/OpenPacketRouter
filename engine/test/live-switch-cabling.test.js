// Settings of a whole switch that are not about spanning tree are taken while it runs: only a port whose link really goes up
// or down changes state (live.js applySpec).
import test from "node:test";
import assert from "node:assert/strict";
import {Network} from "../src/network.js";
import {applySpec} from "../src/spec.js";

// SW1 has a PC, a second PC on a crossover cable (the wrong one: only auto-MDIX makes it work) and a neighbouring switch.
const base = sw1 => ({nodes: [
  {name: "SW1", kind: "switch", model: "S2960", stp: {mode: "pvst"}, ...sw1},
  {name: "SW2", kind: "switch", model: "S2960", stp: {mode: "pvst"}},
  {name: "PC1", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.1/24"}},
  {name: "PC2", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.2/24"}},
], links: [
  ["PC1:FastEthernet0", "SW1:FastEthernet0/1", 1, {cable: "straight"}],
  ["PC2:FastEthernet0", "SW1:FastEthernet0/2", 1, {cable: "crossover"}],
  ["SW1:GigabitEthernet0/1", "SW2:GigabitEthernet0/1", 1, {cable: "crossover"}],
]});
const states = sw => Object.fromEntries(["FastEthernet0/1", "FastEthernet0/2", "GigabitEthernet0/1"]
  .map(p => [p, sw.stp.inst.get(1).ports.get(p).state]));
const at = (net, t) => { net.run(t); if (net.time < t) net.time = t; };
const run = spec => { const net = Network.fromSpec(spec); at(net, 60); return net; };
const up = net => net.linkStatus().map(l => l.up);

test("mdix on a switch changes only the port whose link goes up or down", () => {
  for (const [before, after] of [[{autoMdix: false}, {autoMdix: true}], [{autoMdix: true}, {autoMdix: false}], [{autoMdix: false}, {}], [{}, {autoMdix: true}]]) {
    const was = JSON.stringify(before);
    const net = run(base(before)), sw = net.node("SW1"), held = states(sw), links = up(net);
    const done = applySpec(net, base(after));
    assert.ok(done.ok, done.reason);
    assert.deepEqual(done.swapped, [], `${JSON.stringify(before)} to ${JSON.stringify(after)} restarts nothing`);
    assert.equal(net.node("SW1"), sw, "the same switch keeps running");
    const now = up(net);
    assert.deepEqual([states(sw)["FastEthernet0/1"], states(sw)["GigabitEthernet0/1"]], [held["FastEthernet0/1"], held["GigabitEthernet0/1"]]);
    assert.deepEqual([now[0], now[2]], [links[0], links[2]]);
    assert.deepEqual([links[1], now[1]], [before.autoMdix !== false, after.autoMdix !== false], "the port with the wrong cable");
    assert.deepEqual(now, up(run(base(after))), `${was}: the cables are as after a start with the new setting`);
    at(net, net.time + 60);
    assert.deepEqual(states(sw), states(run(base(after)).node("SW1")));
  }
});

const SETTINGS = {
  "speed and duplex of one port": {ethernet: {"FastEthernet0/1": {speed: 100, duplex: "full"}}},
  "IPv6 routing": {ipv6UnicastRouting: true},
  "router advertisement settings": {ipv6UnicastRouting: true, ifaces6: {vlan1: "2001:db8::1/64"}, ra: {vlan1: {interval: 30}}},
  "channel protocol of a port": {channelProtocol: {"FastEthernet0/1": "lacp"}},
};
for (const [what, setting] of Object.entries(SETTINGS)) test(`${what}: the switch keeps running and its ports keep forwarding`, () => {
  for (const [before, after] of [[{}, setting], [setting, {}]]) {
    const net = run(base(before)), sw = net.node("SW1"), held = states(sw);
    assert.equal(held["FastEthernet0/1"], "forwarding");
    const done = applySpec(net, base(after));
    assert.ok(done.ok, done.reason);
    assert.deepEqual(done.swapped, []);
    assert.deepEqual(states(sw), held);
  }
});

test("a routed port's new speed reaches OSPF's cost without restarting the switch", () => {
  const spec = extra => ({nodes: [
    {name: "L3", kind: "switch", model: "S3650", ifaces: {"GigabitEthernet1/0/1": "10.0.0.1/24"}, ospf: {networks: ["GigabitEthernet1/0/1"], referenceBandwidth: 100000}, ...extra},
    {name: "R", kind: "router", model: "R2", ifaces: {"GigabitEthernet0/0": "10.0.0.2/24"}, ospf: {networks: ["GigabitEthernet0/0"]}},
  ], links: [["L3:GigabitEthernet1/0/1", "R:GigabitEthernet0/0", 1, {cable: "straight"}]]});
  const cost = net => net.node("L3").l3.ospf.ifs.get("GigabitEthernet1/0/1").cost;
  const slow = {ethernet: {"GigabitEthernet1/0/1": {speed: 100}}};
  const net = run(spec()), sw = net.node("L3"), fast = cost(net);
  const done = applySpec(net, spec(slow));
  assert.ok(done.ok, done.reason);
  assert.deepEqual([done.swapped, net.node("L3") === sw], [[], true]);
  assert.equal(cost(net), cost(run(spec(slow))));
  assert.notEqual(cost(net), fast);
});
