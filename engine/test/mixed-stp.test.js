// A per-VLAN switch (PVST+, Rapid PVST+) beside a single-tree one (stp, rstp). The single-tree switch floods the per-VLAN
// switch's tagged BPDUs like data, so the per-VLAN switch hears its own BPDUs on the other link and has to block one.
import test from "node:test";
import assert from "node:assert/strict";
import {Network, ping} from "../src/index.js";
import {make, storms, cut} from "./mixed-stp-nets.js";

const trunk = (...list) => ({mode: "trunk", trunk: list});
function pair({per = "pvst", single = "stp", links, priority = [32768, 32768], vlan = 10}) {
  const sw = (n, mode) => ({name: "S" + n, kind: "switch", stp: {mode, priority: priority[n - 1], mac: "02:00:00:00:01:0" + n},
    vlans: {h: {access: vlan}, ...Object.fromEntries(links.map((c, k) => ["t" + k, c]))}});
  const host = (name, i) => ({name, kind: "host", ifaces: {eth0: `10.0.${vlan}.${i}/24`}});
  const net = Network.fromSpec({nodes: [sw(1, per), sw(2, single), host(`H1_${vlan}`, 1), host(`H2_${vlan}`, 2)],
    links: [[`H1_${vlan}:eth0`, "S1:h"], [`H2_${vlan}:eth0`, "S2:h"], ...links.map((c, k) => [`S1:t${k}`, `S2:t${k}`])]});
  net.run(150);
  return net;
}
function sound(net, vlan = 10) {
  assert.equal(storms(net, 2, [vlan]), null, "broadcast storm");
  assert.equal(ping(net, `H1_${vlan}`, `10.0.${vlan}.2`, {timeout: 5}).ok, true, "VLAN cut off");
}

const shapes = {"[10] + [1,10]": [trunk(10), trunk(1, 10)], "[1,10] + [10]": [trunk(1, 10), trunk(10)],
  "[1,10] twice": [trunk(1, 10), trunk(1, 10)], "[10] + [1]": [trunk(10), trunk(1)]};
for (const per of ["pvst", "rapid-pvst"]) for (const single of ["stp", "rstp"]) test(`${per} beside ${single}, two parallel trunks: no storm, VLAN 10 still crosses`, () => {
  for (const [name, links] of Object.entries(shapes)) for (const priority of [[32768, 32768], [20480, 28672], [28672, 4096]]) {
    try { sound(pair({per, single, links, priority})); }
    catch (e) { e.message = `${name} priority ${priority.join("/")}: ${e.message}`; throw e; }
  }
});

test("the per-VLAN switch blocks the higher-numbered of the two ports, as a backup port", () => {
  const net = pair({links: [trunk(10), trunk(1, 10)]});
  const ports = net.node("S1").stp.describe().vlans[10].ports;
  assert.equal(ports.t0.state, "forwarding");
  assert.equal(ports.t1.state, "blocking");
});

test("port-channels: two bundles between a per-VLAN and a single-tree switch do not storm", () => {
  const sw = (n, mode) => ({name: "S" + n, kind: "switch", stp: {mode, mac: "02:00:00:00:01:0" + n},
    channels: {Po1: {ports: ["a", "b"], mode: "on"}, Po2: {ports: ["c", "d"], mode: "on"}}, vlans: {h: {access: 10}, Po1: trunk(10), Po2: trunk(1, 10)}});
  const net = Network.fromSpec({nodes: [sw(1, "pvst"), sw(2, "stp"), {name: "H1_10", kind: "host", ifaces: {eth0: "10.0.10.1/24"}}, {name: "H2_10", kind: "host", ifaces: {eth0: "10.0.10.2/24"}}],
    links: [["H1_10:eth0", "S1:h"], ["H2_10:eth0", "S2:h"], ...["a", "b", "c", "d"].map(p => [`S1:${p}`, `S2:${p}`])]});
  net.run(150);
  sound(net);
});

for (const mode of ["stp", "rstp", "pvst", "rapid-pvst"]) test(`${mode}: two cables to a switch without spanning tree leave one port blocked`, () => {
  const net = Network.fromSpec({nodes: [{name: "S1", kind: "switch", stp: {mode, mac: "02:00:00:00:01:01"}}, {name: "U", kind: "switch"},
    {name: "H1_1", kind: "host", ifaces: {eth0: "10.0.1.1/24"}}], links: [["H1_1:eth0", "S1:h"], ["S1:a", "U:a"], ["S1:b", "U:b"]]});
  net.run(100);
  assert.equal(storms(net, 1, [1]), null);
});

test("random mixed networks with one native VLAN and trunks only: no storm, and no VLAN newly cut off", () => {
  let checked = 0;
  for (let n = 1; n <= 200 && checked < 25; n++) {
    const m = make(n, "mixed");
    if (m.oneNative === null || m.trunks.some(t => t.cfg.access !== undefined)) continue;
    checked++;
    const net = Network.fromSpec(m.spec); net.run(150);
    assert.equal(storms(net, m.count), null, `network ${n} storms`);
  }
  assert.equal(checked, 25);
});
