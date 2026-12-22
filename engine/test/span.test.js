import {Network} from "../src/network.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {runActions, validateSpec, applySpec} from "../src/spec.js";
import {ping} from "../src/index.js";

const spec = JSON.parse(fs.readFileSync(new URL("../../validate/span/span-lab.json", import.meta.url)));
const acts = [{do: "ping", src: "A", dst: "10.0.0.2"}];

test("monitor sessions copy frames to the destination port only", () => {
  const [r] = runActions(spec, acts);
  assert.equal(r.result.ok, true);
  assert.equal(r.frames["SW:p4>M:eth0"], 6);   // session 1: what p1 receives and sends, what p2 receives
  assert.equal(r.frames["SW:p5>N:eth0"], 1);   // session 2: what p3 sends (the ARP flood)
  assert.equal(r.frames["M:eth0>SW:p4"], undefined);
});
test("a monitor port does not switch what it hears", () => {
  const [r] = runActions(spec, [{do: "ping", src: "M", dst: "10.0.0.1"}]);
  assert.equal(r.result.ok, false);
  assert.equal(r.frames["SW:p1>A:eth0"], undefined);
});
test("spec validation rejects a destination that is also a source, and unknown ports", () => {
  const bad = JSON.parse(JSON.stringify(spec)); bad.nodes[0].monitor["1"].sources.p4 = "rx";
  assert.ok(validateSpec(bad).errors.some(e => /destination and a monitor source/.test(e.message || e)));
  const bad2 = JSON.parse(JSON.stringify(spec)); bad2.nodes[0].monitor["1"].destination = "p9";
  assert.ok(validateSpec(bad2).errors.length > 0);
});

for (const mode of ["stp","rstp","pvst","rapid-pvst"]) test("monitor destination excluded from " + mode, () => {
  const lab = structuredClone(spec);
  Object.assign(lab.nodes[0], {stp:{mode}, vlans:{}});
  assert.deepEqual(validateSpec(lab).errors, []);
  const sw = Network.fromSpec(lab).node("SW");
  assert.equal(sw.stp.ports.has("p4"), false);
  sw.net.counters.clear(); // Ignore startup BPDUs.
  sw.receive("p1", {vlan:99,type:"arp",arp:{op:"request",spa:"10.0.0.1",tpa:"10.0.0.2"},src:"02:00:00:00:00:01",dst:"ff:ff:ff:ff:ff:ff"});
  assert.equal(sw.net.counters.get("SW:p4>M:eth0"), 1);
  assert.equal(sw.net.counters.has("SW:p5>N:eth0"), false); // The access port rejected VLAN 99.
  sw.send("p3", {type:"arp",arp:{op:"request",spa:"10.0.0.1",tpa:"10.0.0.2"}});
  assert.equal(sw.net.counters.get("SW:p5>N:eth0"), 1);
});

test("a disconnected source sends no copy and the destination never learns", () => {
  const lab = structuredClone(spec);
  lab.nodes[0].model = "S24";
  const ports = lab.links.map((_,i) => "FastEthernet0/" + (i+1));
  lab.links = lab.links.map(([a,b], i) => [a, "SW:" + ports[i]]);
  lab.nodes[0].monitor = {1:{destination:ports[3],sources:{"FastEthernet0/6":"tx"}}};
  const sw = Network.fromSpec(lab).node("SW");
  const frame = {type:"arp",arp:{op:"request",spa:"10.0.0.1",tpa:"10.0.0.2"},src:"02:00:00:00:00:01",dst:"ff:ff:ff:ff:ff:ff"};
  sw.send("FastEthernet0/6",frame);
  sw.receive(ports[3],frame);
  assert.equal(sw.net.counters.size,0);
  assert.equal(sw.table.size,0);
});

for (const mode of ["stp", "rstp", "pvst", "rapid-pvst"]) test(`adding or removing a mirroring session on a running switch changes only its destination port (${mode})`, () => {
  const pair = dest => ({version: 1, nodes: [
    {name: "S1", kind: "switch", stp: {mode, priority: 4096}, ...(dest ? {monitor: {1: {destination: dest, sources: {p3: "both"}}}} : {})}, {name: "S2", kind: "switch", stp: {mode}},
    {name: "A", kind: "host", ifaces: {e: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {e: "10.0.0.2/24"}}],
    links: [["S1:p1", "S2:p1"], ["S1:p2", "S2:p2"], ["A:e", "S1:p3"], ["B:e", "S2:p3"]]});
  const tree = net => ["S1", "S2"].map(name => {
    const stp = net.node(name).stp, ports = stp.perVlan ? stp.inst.get(1).ports : stp.ports;
    return ["p1", "p2", "p3"].map(p => ports.get(p)?.state ?? "none").join();
  });
  const boot = s => { const net = Network.fromSpec(s); net.run(60); return net; };
  for (const dest of ["p1", "p2"]) for (const [from, to, what] of [[dest, null, "removed"], [null, dest, "added"]]) {
    const net = boot(pair(from)), sw = net.node("S1"), label = `${what} on ${dest}`;
    assert.ok(ping(net, "A", "10.0.0.2").ok);
    const result = applySpec(net, pair(to));
    assert.deepEqual([result.swapped, net.node("S1") === sw], [[], true], `${label}: the switch keeps running`);
    if (what === "added") assert.ok(ping(net, "A", "10.0.0.2").ok || dest === "p1", `${label}: the untouched link still carries traffic`);
    net.run(net.time + 90);
    assert.deepEqual(tree(net), tree(boot(pair(to))), `${label}: the same tree as a switch that started this way`);
    net.run(net.time + 400, null, 200000);   // a storm would hit the event limit; classic spanning tree then needs the old addresses to age out
    assert.ok(ping(net, "A", "10.0.0.2").ok, `${label}: no loop`);
  }
});
