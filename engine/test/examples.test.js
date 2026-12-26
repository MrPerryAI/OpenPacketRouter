import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {spawnSync} from "node:child_process";

const CLI = new URL("../bin/openpacketrouter.mjs", import.meta.url).pathname;
const dir = new URL("../../examples/", import.meta.url).pathname;
const labs = fs.readdirSync(dir, {withFileTypes: true}).filter(d => d.isDirectory()).map(d => d.name);

function run(lab, ...flags) {
  const r = spawnSync("node", [CLI, "run", `${dir}${lab}/spec.json`, `${dir}${lab}/actions.json`, "--compact", ...flags], {encoding: "utf8"});
  assert.equal(r.status, 0, `${lab}: ${r.stderr}`);
  return JSON.parse(r.stdout).actions;
}
const total = a => Object.values(a.frames).reduce((x, y) => x + y, 0);

test("there are at least five labs, each with a README and checking clean", () => {
  assert.ok(labs.length >= 5);
  for (const l of labs) {
    assert.ok(fs.existsSync(`${dir}${l}/README.md`), `${l} README`);
    const r = spawnSync("node", [CLI, "check", `${dir}${l}/spec.json`, `${dir}${l}/actions.json`], {encoding: "utf8"});
    assert.equal(r.status, 0, `${l}: ${r.stderr}`);
    if (l === "cables-lab") assert.match(r.stderr, /^warning: spec \$\.links\[1\]\[3\]\.cable: wrong cable: PC2:eth0–SW1:p2 needs straight-through/, "the lab ships one wrong cable, on purpose");
    else if (l === "ensa-09-wan-serial-and-ospf") assert.match(r.stderr, /^warning: spec \$\.links\[1\]\[3\]\.cable: line protocol down: no clock rate on the DCE end DISPATCH:Serial0\/1\/0 \(the link loads and stays down\)\n$/, "the start network has no clock rate: setting it is the first task");
    else if (l === "net-18-cables-and-connectors") assert.match(r.stderr, /^warning: spec \$\.links\[2\]: [^\n]*160 m of Cat 6 is over the 100 m limit[^\n]*\nwarning: spec \$\.links\[3\]\[3\]\.cable: [^\n]*900 m of multimode fiber is over the 550 m limit[^\n]*\n$/, "the lab ships two runs that are too long, on purpose");
    else if (l === "net-33-patch-room") assert.equal(r.stderr,
      "warning: spec $.links[4][3].cable: CORE:GigabitEthernet1/1/1–EAST:GigabitEthernet0/1: an SC connector does not fit these ports, which take LC (the link loads and stays down)\n" +
      "warning: spec $.links[5][3].cable: CORE:GigabitEthernet1/1/2–WEST:GigabitEthernet0/1: CORE:GigabitEthernet1/1/2 has an LX transceiver and WEST:GigabitEthernet0/1 an SX one; SX (multimode) and LX (single-mode or multimode) use different wavelengths, so both ends must match (the link loads and stays down)\n",
      "the two dark links must have exactly the planned faults");
    else assert.equal(r.stderr, "", `${l} has warnings`);
  }
});

test("loop-no-stp: the broadcast storms and the ping fails", () => {
  const [a] = run("loop-no-stp");
  assert.equal(a.result.ok, false);
  assert.ok(total(a) > 100000);
});

test("loop-with-stp: after convergence the ping works with few frames", () => {
  const [, a] = run("loop-with-stp");
  assert.equal(a.result.ok, true);
  assert.ok(total(a) < 100);
});

test("vlans: same VLAN across the trunk works, different VLANs time out", () => {
  assert.deepEqual(run("vlans").map(a => a.result.ok), [true, true, false, false]);
});

test("dhcp-router: lease, then a routed ping", () => {
  const [d, p] = run("dhcp-router");
  assert.equal(d.result.ip, "10.0.0.100");
  assert.equal(p.result.ok, true);
});

test("bottleneck: a short burst fits, a long one drops frames", () => {
  const [s, l, p] = run("bottleneck");
  assert.deepEqual(s.drops, {});
  assert.equal(l.drops["PC:eth0"], 15);
  assert.equal(p.result.ok, true);
});

test("routed-lan-dns: ping, traceroute via R1, dns answer, unknown address fails", () => {
  const [p, t, d, bad] = run("routed-lan-dns");
  assert.equal(p.result.ok, true);
  assert.equal(t.result.hops[0].from, "10.0.0.1");
  assert.equal(d.result.answer, "10.1.0.53");
  assert.equal(bad.result.ok, false);
});

test("tcp: handshake and echo, refused, and a SYN that gets no answer", () => {
  const [ok, refused, timeout] = run("tcp");
  assert.equal(ok.result.ok, true);
  assert.equal(ok.result.bytes, 100);
  assert.equal(refused.result.error, "refused");
  assert.deepEqual(timeout.result.wire, ["out S", "out S", "out S"]);
});

test("index.json lists exactly the lab folders, with files that exist", () => {
  const idx = JSON.parse(fs.readFileSync(`${dir}index.json`));
  assert.deepEqual(idx.labs.map(l => l.id).sort(), [...labs].sort());
  for (const l of idx.labs) {
    for (const f of [l.spec, l.actions, l.readme]) assert.ok(fs.existsSync(`${dir}${f}`), `${l.id}: ${f}`);
    assert.equal(JSON.parse(fs.readFileSync(`${dir}${l.spec}`)).name, l.name);
  }
});

test("dhcp-relay: the router relays, each PC gets an address from the relayed pool", () => {
  const [a, b, p] = run("dhcp-relay");
  assert.equal(a.result.ip, "10.1.0.100");
  assert.equal(b.result.ip, "10.1.0.101");
  assert.equal(p.result.ok, true);
});

test("mac-aging: SW1 forgets after 5 s and floods; SW2 (12 s) still forwards", () => {
  const [first, t1, , t2, t3, second] = run("mac-aging");
  assert.equal(first.result.ok, true);
  assert.equal(t1.result.entries.length, 2);
  assert.equal(t2.result.entries.length, 0);        // SW1: aged out
  assert.equal(t3.result.entries.length, 2);        // SW2: still known
  assert.equal(second.frames["SW1:p2>B:eth0"], 1);  // flooded to B
  assert.equal(second.frames["SW2:p1>SW1:p3"], 1);
});

test("lacp-channel: members bundle, frames take one cable each, a cut cable leaves the channel working", () => {
  const [, up, p1, p2, mt, , , down, p3] = run("lacp-channel");
  assert.deepEqual(up.result.channels[0].members.map(m => m.aggregated), [true, true, true]);
  assert.equal(p1.result.ok, true); assert.equal(p2.result.ok, true);
  assert.equal(mt.result.entries.find(e => e.port === "Po1") !== undefined, true);   // B and D live behind the channel
  const cables = f => Object.keys(f).filter(k => /^SW[12]:p[345]>/.test(k) && f[k]);
  assert.ok(cables(p1.frames).length >= 2, "ARP broadcast, request and reply spread over more than one cable");
  assert.deepEqual(down.result.channels[0].members.map(m => [m.up, m.aggregated]), [[false, false], [true, true], [true, true]]);
  assert.equal(p3.result.ok, true);
  assert.equal(cables(p3.frames).some(k => k.includes(":p3>")), false, "nothing crosses the cut cable");
});

test("rip-chain: route poisoned on the cut, gone after garbage collection, back after repair", () => {
  const r = run("rip-chain");
  const m = n => r.filter(a => a.action.do === "ripRoute")[n].result.routers.R1;
  assert.equal(m(0).metric, 3); assert.equal(m(1).metric, 16); assert.equal(m(2), null); assert.equal(m(3).metric, 3);
  assert.deepEqual(r.filter(a => a.action.do === "ping").map(a => a.result.ok), [true, false, true]);
});

test("bgp-paths: the short AS path wins, the long one carries traffic during the cut, the short one returns", () => {
  const r = run("bgp-paths"), t = r.filter(a => a.action.do === "bgpTable").map(a => a.result.routes.find(x => x.prefix === "10.1.0.0/24" && x.best).asPath);
  assert.deepEqual(t, ["65002 65001", "65005 65003 65001", "65002 65001"]);
  assert.deepEqual(r.filter(a => a.action.do === "ping").map(a => a.result.ok), [true, true, true]);
});

test("eigrp-failover: a feasible successor takes over at once and the cable's return restores the main path", () => {
  const r = run("eigrp-failover"), via = a => a.result.topology.find(t => t.prefix === "10.4.0.0/24").paths.filter(p => p.successor).map(p => p.via);
  const tops = r.filter(a => a.action.do === "eigrpTopology");
  assert.deepEqual(tops.map(via), [["10.12.0.2"], ["10.13.0.3"], ["10.12.0.2"]]);
  assert.equal(tops[0].result.topology.find(t => t.prefix === "10.4.0.0/24").paths.find(p => p.via === "10.13.0.3").feasible, true);
  assert.deepEqual(r.filter(a => a.action.do === "ping").map(a => a.result.ok), [true, true, true]);
});

test("eigrp-ospf-border: the border router carries routes both ways", () => {
  const r = run("eigrp-ospf-border");
  assert.deepEqual(r.filter(a => a.action.do === "ping").map(a => a.result.ok), [true, true]);
  assert.ok(r.find(a => a.action.do === "eigrpTopology").result.topology.some(t => t.prefix === "172.16.4.0/24" && t.paths.some(p => p.external)));
});

test("count-to-infinity: the false route outlives the cut and climbs to 16", () => {
  const ms = run("count-to-infinity").filter(a => a.action.do === "ripRoute").map(a => a.result.routers.R1?.metric);
  assert.equal(ms[0], 2); assert.ok(ms.slice(1).includes(16)); assert.ok(ms.slice(1, 4).every(m => m < 16));
});

test("--text report has no 'undefined' for any example lab", () => {
  for (const lab of labs) {
    const r = spawnSync("node", [CLI, "run", `${dir}${lab}/spec.json`, `${dir}${lab}/actions.json`, "--text"], {encoding: "utf8"});
    assert.equal(r.status, 0, `${lab}: ${r.stderr}`);
    assert.ok(!/undefined/.test(r.stdout), `${lab}: ${r.stdout.split("\n").find(l => /undefined/.test(l))}`);
  }
});

test("stp-topology-change: the flag appears after a cable is cut, MAC entries go stale fast, then it clears", () => {
  const r = run("stp-topology-change");
  const [, before, , tableBefore, , , during, tableDuring, , after, tableAfter] = r.map(a => a.result);
  assert.equal(before.topologyChange, false);
  assert.ok(tableBefore.entries.every(e => !e.stale));
  assert.equal(during.topologyChange, true);
  assert.ok(tableDuring.entries.some(e => e.stale), "an entry older than one forward delay is expired while the flag is set");
  assert.equal(after.topologyChange, false);
  assert.ok(tableAfter.entries.every(e => !e.stale), "back to the 60 s aging time");
});

test("rstp-fast-failover: the alternate port takes over the moment the cable is cut, and pings keep working", () => {
  const r = run("rstp-fast-failover");
  const [, before, ping1, , after, ping2, , , back, ping3] = r.map(a => a.result);
  assert.equal(before.ports.p1.role, "root"); assert.equal(before.ports.p2.role, "alternate"); assert.equal(before.ports.p2.state, "discarding");
  assert.equal(ping1.ok, true);
  assert.equal(after.ports.p2.role, "root"); assert.equal(after.ports.p2.state, "forwarding"); assert.equal(after.ports.p1.state, "disabled");
  assert.equal(ping2.ok, true, "no 30 second wait as with classic spanning tree");
  assert.equal(back.ports.p1.role, "root"); assert.equal(back.ports.p2.role, "alternate");
  assert.equal(ping3.ok, true);
});

test("stp-guards: root guard leaves p1 listening and SW1 root; BPDU guard disables p2; the ping fails", () => {
  const r = run("stp-guards");
  const sw1 = r[1].result, sw2 = r[2].result;
  assert.equal(sw1.isRoot, true); assert.equal(sw1.ports.p1.state, "listening"); assert.equal(sw1.ports.p2.state, "disabled");
  assert.equal(sw2.isRoot, true, "the customer switch stays its own root");
  assert.equal(r[3].result.ok, false);
});

test("cables-lab: the fiber path works, the wrong cable's PC cannot reach anyone", () => {
  assert.deepEqual(run("cables-lab").map(a => a.result.ok), [true, false]);
});

test("serial-wan: OSPF converges over the serial line and the ping crosses it (about 22 ms at 64 kbit/s)", () => {
  const [, p, t] = run("serial-wan");
  assert.equal(p.result.ok, true); assert.ok(p.result.rtt_ms > 20 && p.result.rtt_ms < 25, `${p.result.rtt_ms}`);
  assert.deepEqual(t.result.hops.map(h => h.from), ["10.1.0.1", "10.0.0.2", "10.2.0.10"]);
});

test("switch-hardware: the cabled ports of the S24 work, the other 23 are disabled for spanning tree and carry nothing", () => {
  const r = run("switch-hardware");
  assert.deepEqual(r.slice(1, 3).map(a => a.result.ok), [true, true]);
  const ports = r[3].result.ports;
  assert.equal(Object.keys(ports).length, 26);
  assert.deepEqual(Object.entries(ports).filter(([, p]) => p.state === "forwarding").map(([n]) => n), ["FastEthernet0/1", "FastEthernet0/2", "GigabitEthernet0/1"]);
  assert.ok(Object.entries(ports).filter(([n]) => !["FastEthernet0/1", "FastEthernet0/2", "GigabitEthernet0/1"].includes(n)).every(([, p]) => p.state === "disabled"));
  const used = new Set(r.flatMap(a => Object.keys(a.frames)).flatMap(k => k.split(">")).filter(e => e.startsWith("SW1:")).map(e => e.slice(4)));
  assert.deepEqual([...used].sort(), ["FastEthernet0/1", "FastEthernet0/2", "GigabitEthernet0/1"], "no frame leaves an empty port");
});
