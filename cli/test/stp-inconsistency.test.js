import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

test("show commands identify the guarded trunk and its default native VLAN", () => {
  const nodes = ["A", "B"].map((name, i) => ({name, kind: "switch", vlans: {p1: {mode: "trunk", trunk: [1]}},
    stp: {mode: "rapid-pvst", priority: i ? 4096 : 32768, rootGuard: {p1: !i}}}));
  const s = createSession(engineBackend({version: 1, nodes, links: [["A:p1", "B:p1"]]}), "A", {mode: "priv"});
  for (const cmd of ["show spanning-tree", "show spanning-tree vlan 1"])
    assert.match(s.exec(cmd).output, /p1\s+Altn\s+BKN\*.*\*ROOT_Inc/);
  assert.match(s.exec("show spanning-tree inconsistentports").output, /VLAN0001\s+p1\s+\*ROOT_Inc/);
  assert.match(s.exec("show interfaces | json").output, /"nativeVlan":\s*1\b/);
  s.exec("configure terminal");
  s.exec("ip access-list standard SOURCES");
  assert.match(s.help("permit ?"), /SOURCE/);
  assert.doesNotMatch(s.help("permit ?"), /\b(ip|icmp|tcp|udp|gre|esp)\b/);
  assert.deepEqual(s.complete("deny tc").options, []);
});

for (const mode of ["stp", "rstp", "pvst", "rapid-pvst"]) test(`${mode}: shutdown and removing root guard each release every blocked tree once`, () => {
  for (const command of ["shutdown", "no spanning-tree guard"]) {
    const nodes = ["A", "B"].map((name, i) => ({name, kind: "switch", vlans: {p1: {mode: "trunk", trunk: [1, 10]}},
      stp: {mode, priority: i ? 4096 : 8192, ...(!i && {rootGuard: {p1: true}})}}));
    const backend = engineBackend({version: 1, nodes, links: [["A:p1", "B:p1"]]});
    const s = createSession(backend, "A", {mode: "priv"});
    const net = backend.network();
    net.run(net.time + 60);
    for (const cmd of ["configure terminal", "interface p1", command, "end"]) s.exec(cmd);
    assert.equal(backend.network(), net);
    net.run(net.time + 60);
    const log = s.exec("show logging").output.split("\n").filter(line => line.includes("ROOTGUARD_"));
    for (const vlan of mode.includes("pvst") ? [1, 10] : [null]) {
      const lines = vlan ? log.filter(line => new RegExp(`VLAN ${vlan}\\b`).test(line)) : log;
      assert.deepEqual(lines.map(line => line.match(/ROOTGUARD_\w+/)[0]), ["ROOTGUARD_BLOCK", "ROOTGUARD_UNBLOCK"], command);
    }
  }
});
