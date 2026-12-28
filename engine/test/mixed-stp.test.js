// A per-VLAN switch (PVST+, Rapid PVST+) beside a single-tree one (stp, rstp). The single-tree switch floods the per-VLAN
// switch's tagged BPDUs like data, so the per-VLAN switch hears its own BPDUs on the other link and has to block one.
import test from "node:test";
import assert from "node:assert/strict";
import {Network, ping} from "../src/index.js";
import {PVST_MAC} from "../src/pvst.js";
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
    // On main (42e8381), 14 and 41 already lost these paths. Network 13
    // stormed, so it had no working path to preserve on VLAN 10 either.
    const allowed = {13: ["10:S1-S2"], 14: ["10:S1-S3"], 41: ["1:S1-S3"]};
    assert.deepEqual(cut(net, m).filter(path => !allowed[n]?.includes(path)), [], `network ${n} lost connectivity`);
  }
  assert.equal(checked, 25);
});

// Real PVST+ switches mark a port inconsistent, and block it, when a BPDU that another switch flooded shows the cabling is wrong:
// an SSTP BPDU on an access port, or one whose VLAN is not the VLAN it arrived in. Those are the only signs of some loops.
const native = (n, ...list) => ({mode: "trunk", trunk: list, native: n});
const rows = net => net.node("S1").stp.describe().vlans;
for (const per of ["pvst", "rapid-pvst"]) for (const single of ["stp", "rstp"]) test(`${per} beside ${single}: a trunk and an access link in parallel do not storm; the access port is type-inconsistent`, () => {
  for (const links of [[trunk(1, 10), {access: 10}], [{access: 10}, trunk(1, 10)], [trunk(10), {access: 10}]]) for (const priority of [[32768, 32768], [28672, 4096]]) {
    const net = pair({per, single, links, priority});
    sound(net);
    const access = links.findIndex(l => l.access);
    if (priority[1] === 4096 && links[1 - access].trunk.length === 1) {   // (the single-tree switch cannot see these two links as parallel)
      assert.equal(rows(net)[10].ports["t" + access].state, per === "rapid-pvst" ? "discarding" : "blocking");
      assert.equal(rows(net)[10].ports["t" + access].inconsistent, "type");
    }
  }
});

for (const per of ["pvst", "rapid-pvst"]) for (const single of ["stp", "rstp"]) test(`${per} beside ${single}: parallel trunks with different native VLANs do not storm`, () => {
  for (const links of [[trunk(1, 10, 20), native(10, 1, 10, 20)], [native(10, 1, 10, 20), trunk(1, 10, 20)], [trunk(1, 10, 20), native(10, 1, 10, 20), trunk(1)], [trunk(10), native(99, 10)]]) {
    for (const priority of [[32768, 32768], [20480, 28672], [28672, 4096]]) for (const vlan of [10, 1]) {
      const net = pair({per, single, links, priority, vlan});
      assert.equal(storms(net, 2, [vlan]), null, `storm in VLAN ${vlan}: ${JSON.stringify(links)} ${priority}`);
    }
  }
});

test("directly cabled per-VLAN switches with matching native VLANs: nothing is marked, and no extra BPDU is sent", () => {
  const sw = (n, links) => ({name: "S" + n, kind: "switch", stp: {mode: "pvst", mac: "02:00:00:00:01:0" + n}, vlans: {p1: links}});
  for (const link of [trunk(1, 10), native(10, 1, 10)]) {
    const net = Network.fromSpec({nodes: [sw(1, link), sw(2, link)], links: [["S1:p1", "S2:p1"]]});
    let copies = 0; net.taps.add((node, iface, f) => { if (f.type === "bpdu" && f.dst === PVST_MAC && f.vlan === undefined) copies++; });
    net.run(60);
    assert.equal(copies, 0);
    for (const n of ["S1", "S2"]) for (const t of Object.values(net.node(n).stp.describe().vlans)) assert.ok(Object.values(t.ports).every(p => !p.inconsistent));
  }
});

test("toward a single-tree switch a trunk speaks as real PVST+: IEEE for VLAN 1, SSTP for every VLAN, untagged in the native one", () => {
  const net = pair({links: [native(10, 1, 10)], priority: [4096, 32768]}), seen = new Set();
  net.taps.add((node, iface, f) => { if (node.name === "S1" && iface === "t0" && f.type === "bpdu" && !f.bpdu.tcn) seen.add(`${f.dst === PVST_MAC ? "sstp" : "ieee"}/${f.vlan ?? "untagged"}/${f.bpdu.bridge[0]}`); });
  net.run(160);
  assert.deepEqual([...seen].sort(), ["ieee/untagged/4097", "sstp/1/4097", "sstp/untagged/4106"]);
  sound(net);
});

test("random mixed networks, access links and different native VLANs included: no storm", () => {
  for (let n = 1; n <= 60; n++) {
    const m = make(n, "mixed"), net = Network.fromSpec(m.spec); net.run(150);
    assert.equal(storms(net, m.count), null, `network ${n} storms`);
  }
});

for (const middle of ["stp", "rstp", null]) test(`rapid-pvst through ${middle ?? "a switch without STP"}: voice BPDUs stay in VLAN 20`, () => {
  const voice = {access: 10, voice: 20};
  for (const right of [voice, trunk(1, 10, 20)]) for (const priority of [4096, 32768]) {
    const nodes = [1, 2, 3].map(i => ({name: "S" + i, kind: "switch",
      ...(i !== 2 || middle ? {stp: {mode: i === 2 ? middle : "rapid-pvst", priority: i === 1 ? priority : 32768, mac: "02:00:00:00:00:0" + i}} : {}),
      vlans: {...(i !== 3 && {t1: voice}), ...(i !== 1 && {t2: right})}}));
    const links = [["S1:t1", "S2:t1"], ["S2:t2", "S3:t2"]];
    for (const i of [1, 2, 3]) for (const v of right === voice || i === 1 ? [10] : [1, 10]) {
      nodes[i - 1].vlans["h" + v] = {access: v};
      const name = `H${i}_${v}`;
      nodes.push({name, kind: "host", ifaces: {eth0: `10.0.${v}.${i}/24`}});
      links.push([name + ":eth0", `S${i}:h${v}`]);
    }
    const net = Network.fromSpec({nodes, links});
    net.run(150);
    if (right === voice) assert.ok(ping(net, "H1_10", "10.0.10.3").ok);
    else for (const v of [1, 10]) assert.ok(ping(net, "H2_" + v, `10.0.${v}.3`).ok);
    assert.equal(net.node("S3").stp.describe().vlans[20].root, rows(net)[20].root);
  }
});

// A switch without spanning tree tags VLAN 1's IEEE BPDU when it leaves by a trunk with another native VLAN. It is still VLAN 1's:
// the bridge priority says which VLAN sent it. It is then the only sign of the loop in VLAN 1.
for (const per of ["pvst", "rapid-pvst"]) test(`${per}: two trunks with different native VLANs to a switch without spanning tree do not storm`, () => {
  const ports = {t1: trunk(1, 10), t2: native(10, 1, 10)}, nodes = [
    {name: "S1", kind: "switch", stp: {mode: per, mac: "02:00:00:00:01:01"}, vlans: {...ports}},
    {name: "S2", kind: "switch", vlans: {...ports}}], links = [["S1:t1", "S2:t1"], ["S1:t2", "S2:t2"]];
  for (const i of [1, 2]) for (const v of [1, 10]) {
    nodes[i - 1].vlans["h" + v] = {access: v};
    nodes.push({name: `H${i}_${v}`, kind: "host", ifaces: {eth0: `10.0.${v}.${i}/24`}}); links.push([`H${i}_${v}:eth0`, `S${i}:h${v}`]);
  }
  const net = Network.fromSpec({nodes, links}); net.run(150);
  let frames = 0; net.taps.add((n, i, f) => { if (f.type === "arp" && ++frames > 1500) throw new Error("broadcast storm"); });
  for (const v of [1, 10]) assert.ok(ping(net, "H1_" + v, `10.0.${v}.2`).ok, "VLAN " + v);
});
