// HSRP commands: configure per interface, show standby [brief] [| json], running-config round trip.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const spec = () => ({format: "openpacketrouter.spec/1", name: "hsrp-cli", nodes: [
  {name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24", eth1: "10.1.0.1/24"}, hsrp: [{iface: "eth0", group: 1, ip: "10.0.0.254", priority: 110, preempt: true, track: [{iface: "eth1", decrement: 20}]}]},
  {name: "R2", kind: "router", ifaces: {eth0: "10.0.0.2/24", eth1: "10.1.0.2/24"}},
  {name: "S2", kind: "switch"},
  {name: "H1", kind: "host", ifaces: {eth0: "10.0.0.10/24"}, gw: "10.0.0.254"},
  {name: "S1", kind: "switch"}], links: [["R1:eth1", "S2:p1"], ["R1:eth0", "S1:p1"], ["R2:eth0", "S1:p2"], ["H1:eth0", "S1:p3"]]});
const run = (backend, device, ...cmds) => { const s = createSession(backend, device, {mode: "priv"}); return cmds.map(c => s.exec(c.replace(/^(conf t)$/, "configure terminal"))); };

test("show standby and show standby brief describe the group, and have a JSON form", () => {
  const b = engineBackend(spec());
  const [text, brief, js] = run(b, "R1", "show standby", "show standby brief", "show standby | json");
  assert.match(text.output, /eth0 - Group 1 \(version 1\)/);
  assert.match(text.output, /State is Active/);
  assert.match(text.output, /Active virtual MAC address is 0000\.0c07\.ac01/);
  assert.match(text.output, /Preemption enabled/);
  assert.match(text.output, /Track interface eth1 is up, priority decrement 20/);
  assert.match(brief.output, /eth0\s+1\s+110\s+P\s+Active\s+local\s+unknown\s+10\.0\.0\.254/);
  assert.deepEqual([js.json[0].interface, js.json[0].group, js.json[0].state, js.json[0].address, js.json[0].priority], ["eth0", 1, "active", "10.0.0.254", 110]);
  assert.match(run(b, "R2", "show standby")[0].output, /No HSRP groups/);
});

test("configure: standby commands change the spec and round-trip, and version 2 allows big group numbers", () => {
  const b = engineBackend(spec());
  const out = run(b, "R2", "conf t", "interface eth0", "standby 1 ip 10.0.0.254", "standby 1 priority 100", "standby 1 timers 1 4", "standby 1 preempt delay minimum 20",
    "standby 1 track eth1 decrement 5", "standby 1 name gw", "standby version 2", "standby 300 ip 10.0.0.253", "end", "write");
  assert.ok(out.every(o => !o.error), JSON.stringify(out.filter(o => o.error)));
  const n = b.spec().nodes.find(x => x.name === "R2");
  assert.deepEqual(n.hsrp[0], {iface: "eth0", group: 1, ip: "10.0.0.254", priority: 100, hello: 1, hold: 4, preempt: true, preemptDelay: 20, version: 2, name: "gw", track: [{iface: "eth1", decrement: 5}]});
  assert.equal(n.hsrp[1].group, 300);
  const cfg = run(b, "R2", "show running-config")[0].output;
  assert.match(cfg, / standby version 2\n standby 1 ip 10.0.0.254\n standby 1 priority 100\n standby 1 preempt delay minimum 20\n standby 1 timers 1 4\n standby 1 track eth1 decrement 5\n standby 1 name gw/);
  const bad = run(engineBackend(spec()), "R2", "conf t", "interface eth0", "standby 300 ip 10.0.0.253");
  assert.ok(bad[2].error || /version 2/.test(bad[2].output || ""), "group 300 needs version 2");
  run(b, "R2", "conf t", "interface eth0", "no standby 300 ip", "no standby 1 preempt", "no standby 1 track eth1", "end");
  const m = b.spec().nodes.find(x => x.name === "R2").hsrp;
  assert.equal(m.length, 1); assert.equal(m[0].preempt, undefined); assert.equal(m[0].track, undefined);
});

test("bandwidth on an interface sets the OSPF cost and round-trips", () => {
  const b = engineBackend({format: "openpacketrouter.spec/1", name: "bw", nodes: [{name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24"}, ospf: {routerId: "1.1.1.1", networks: ["10.0.0.0/8"]}}, {name: "S1", kind: "switch"}], links: [["R1:eth0", "S1:p1"]]});
  run(b, "R1", "conf t", "interface eth0", "bandwidth 10000", "end");
  assert.deepEqual(b.spec().nodes[0].bandwidth, {eth0: 10000});
  assert.match(run(b, "R1", "show running-config")[0].output, / bandwidth 10000/);
  run(b, "R1", "conf t", "interface eth0", "no bandwidth", "end");
  assert.equal(b.spec().nodes[0].bandwidth, undefined);
});
