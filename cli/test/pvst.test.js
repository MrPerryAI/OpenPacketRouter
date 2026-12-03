import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {blankDevice} from "./helpers.js";

const T = {hello: 1, maxAge: 6, forwardDelay: 4}, trunk = {trunk: [10, 20]};
const spec = () => ({version: 1, nodes: [
  {name: "S1", kind: "switch", stp: {mode: "pvst", mac: "02:aa:00:00:00:01", ...T}, vlans: {p1: trunk, p2: trunk, p3: {access: 10}}},
  {name: "S2", kind: "switch", stp: {mode: "pvst", mac: "02:aa:00:00:00:02", ...T}, vlans: {p1: trunk, p2: trunk}},
  {name: "S3", kind: "switch", stp: {mode: "pvst", mac: "02:aa:00:00:00:03", ...T}, vlans: {p1: trunk, p2: trunk, p3: {access: 10}}},
  {name: "H1", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "H3", kind: "host", ifaces: {eth0: "10.0.0.3/24"}}],
  links: [["H1:eth0", "S1:p3"], ["H3:eth0", "S3:p3"], ["S1:p1", "S2:p1"], ["S2:p2", "S3:p1"], ["S3:p2", "S1:p2"]]});
const run = (s, cmds) => cmds.map(c => s.exec(c).output);

test("pvst commands change the spec: mode, per-VLAN priority, root primary/secondary, per-VLAN cost and port priority, portfast defaults", () => {
  const b = engineBackend(spec()), s = createSession(b, "S1", {mode: "priv"});
  const out = run(s, ["configure terminal", "spanning-tree mode rapid-pvst", "spanning-tree vlan 10 priority 4096", "spanning-tree vlan 20 root secondary", "spanning-tree vlan 30 root primary",
    "spanning-tree portfast default", "spanning-tree portfast bpduguard default", "interface p1", "spanning-tree vlan 10,20 cost 100", "spanning-tree vlan 10 port-priority 64", "end"]);
  assert.deepEqual(out.filter(x => /^%/.test(x)), []);
  const st = b.spec().nodes.find(n => n.name === "S1").stp;
  assert.equal(st.mode, "rapid-pvst");
  assert.deepEqual(st.vlans, {10: {priority: 4096, cost: {p1: 100}, portPriority: {p1: 64}}, 20: {priority: 28672, cost: {p1: 100}}, 30: {priority: 24576}});
  assert.equal(st.portfastDefault, true); assert.equal(st.bpduGuardDefault, true);
  const cfg = s.exec("show running-config").output;
  for (const l of ["spanning-tree mode rapid-pvst", "spanning-tree vlan 10 priority 4096", "spanning-tree vlan 20 priority 28672", "spanning-tree vlan 30 priority 24576", "spanning-tree portfast default", "spanning-tree portfast bpduguard default", " spanning-tree vlan 10 cost 100", " spanning-tree vlan 20 cost 100", " spanning-tree vlan 10 port-priority 64"]) assert.ok(cfg.includes(l), l);
  // the running config replays on a blank switch and rebuilds the same spec
  const b2 = engineBackend(blankDevice(b.spec(), "S1")), s2 = createSession(b2, "S1", {mode: "priv"});
  s2.exec("configure terminal"); for (const l of cfg.split("\n")) if (l && l !== "!" && l !== "end" && !/^(hostname|interface)/.test(l) && !l.startsWith(" ") && !l.startsWith("spanning-tree bridge-address")) assert.ok(!/^%/.test(s2.exec(l).output), l);
});

test("refusals: needs pvst mode, multiples of 4096 and 16, and leaving pvst with per-VLAN settings", () => {
  const b = engineBackend({...spec(), nodes: spec().nodes.map(n => n.name === "S1" ? {...n, stp: {}} : n)}), s = createSession(b, "S1", {mode: "priv"});
  s.exec("configure terminal");
  assert.match(s.exec("spanning-tree vlan 10 priority 4096").output, /pvst or rapid-pvst mode/);
  s.exec("spanning-tree mode pvst");
  assert.match(s.exec("spanning-tree vlan 10 priority 5000").output, /multiple of 4096/);
  assert.match(s.exec("spanning-tree vlan 10 priority 4096").output, /^$/);
  s.exec("interface p1"); assert.match(s.exec("spanning-tree vlan 10 port-priority 100").output, /multiple of 16/);
  s.exec("exit"); assert.match(s.exec("spanning-tree mode rstp").output, /remove them before leaving pvst/);
  s.exec("no spanning-tree vlan 10"); assert.equal(s.exec("spanning-tree mode rstp").output, "");
});

test("show spanning-tree in pvst: one block per VLAN with roles FWD/BLK, bridge id priority + VLAN; summary, root, detail, interface and JSON", () => {
  const b = engineBackend(spec()), s = createSession(b, "S3", {mode: "priv"});
  run(s, ["configure terminal", "end"]);
  const s1 = createSession(b, "S1", {mode: "priv"}); run(s1, ["configure terminal", "spanning-tree vlan 10 priority 4096", "end"]);
  const out = s.exec("show spanning-tree").output;
  assert.match(out, /^VLAN0010\n  Protocol: PVST\+/);
  assert.match(out, /Bridge ID  priority 32778 \(priority 32768 \+ VLAN 10\)/);
  assert.match(out, /Root ID    priority 4106, address 02aa\.0000\.0001, cost 19, root port p/);
  assert.match(out, /Interface  Role  Sts  Cost  Prio\.Nbr  Type/);
  assert.match(out, /\bAltn  BLK\b/, "one port blocks in VLAN 10");
  assert.match(s.exec("show spanning-tree vlan 20").output, /^VLAN0020/); assert.doesNotMatch(s.exec("show spanning-tree vlan 20").output, /VLAN0010/);
  assert.match(s.exec("show spanning-tree vlan 99").output, /No spanning tree instance for VLAN 99/);
  assert.match(s.exec("show spanning-tree summary").output, /Spanning tree mode: pvst[\s\S]*VLAN0010\s+1\s+0\s+0\s+2\s+3/);
  assert.match(s.exec("show spanning-tree root").output, /VLAN0010\s+4106 02aa\.0000\.0001\s+19/);
  assert.match(s.exec("show spanning-tree vlan 10 detail").output, /Port p\d of VLAN0010 is (root|blocked|designated) /);
  assert.match(s.exec("show spanning-tree interface p1").output, /^Port p1\nVLAN0010: .*\nVLAN0020: /);
  const j = JSON.parse(s.exec("show spanning-tree | json").output); assert.ok(j[10].ports && j[20].ports);
});

test("spanning-tree bpduguard enable / guard root are accepted in every mode", () => {
  const b = engineBackend(spec()), s = createSession(b, "S1", {mode: "priv"});
  const out = run(s, ["configure terminal", "interface p3", "spanning-tree portfast", "spanning-tree bpduguard enable", "end", "configure terminal", "interface p1", "spanning-tree guard root", "end"]);
  assert.deepEqual(out.filter(x => /^%/.test(x)), []);
  const st = b.spec().nodes.find(n => n.name === "S1").stp;
  assert.deepEqual(st.bpduGuard, {p3: true}); assert.deepEqual(st.rootGuard, {p1: true}); assert.deepEqual(st.edge, {p3: true});
});

test("errdisable recovery cause bpduguard is accepted and shown", () => {
  const b = engineBackend(spec()), s = createSession(b, "S1", {mode: "priv"});
  assert.equal(run(s, ["configure terminal", "errdisable recovery cause bpduguard", "end"]).join("").trim(), "Configuring from the terminal. Type end or press Ctrl-Z to finish.");
  assert.deepEqual(b.spec().nodes.find(n => n.name === "S1").errdisable, {recovery: ["bpduguard"]});
  assert.match(s.exec("show errdisable recovery").output, /bpduguard\s+enabled/);
});
