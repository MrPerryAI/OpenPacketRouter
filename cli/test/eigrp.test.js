// EIGRP commands: configure, running-config round trip on the example and validation networks, FRR rendering, the show commands.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {frrConfig} from "../src/backends/frr.js";
import {ROOT, blankDevice} from "./helpers.js";

const load = f => JSON.parse(fs.readFileSync(path.join(ROOT, f), "utf8"));
const NETS = ["examples/eigrp-failover/spec.json", "validate/eigrp/eigrp-chain.json", "validate/eigrp/eigrp-detour.json"];

for (const f of NETS) test(`round trip: ${f}`, () => {
  const spec = load(f);
  for (const node of spec.nodes) {
    const text = createSession(engineBackend(spec), node.name, {mode: "priv"}).exec("show running-config").output;
    const b = engineBackend(blankDevice(spec, node.name));
    const r = createSession(b, node.name, {mode: "config"});
    for (const line of text.split("\n")) {
      if (/^\s*(!|end$)/.test(line)) continue;
      const out = r.exec(line.trim());
      assert.ok(!out.output.startsWith("%") && !out.output.includes("\n%"), `${f} ${node.name}: "${line.trim()}" -> ${out.output}`);
    }
    assert.deepEqual(b.spec().nodes.find(n => n.name === node.name), node, `${f} ${node.name}\n${text}`);
    assert.equal(createSession(b, node.name, {mode: "priv"}).exec("show running-config").output, text);
  }
});

test("configure EIGRP by hand, then read it back", () => {
  const spec = {format: "openpacketrouter.spec/1", name: "x", nodes: [{name: "R", kind: "router", ifaces: {eth0: "10.0.0.1/24", eth1: "10.1.0.1/24"}}], links: []};
  const b = engineBackend(spec), s = createSession(b, "R", {mode: "config"});
  for (const l of ["router eigrp 10", "eigrp router-id 1.1.1.1", "network 10.0.0.0 0.0.0.255", "network 192.168.1.0", "passive-interface default", "no passive-interface eth0",
    "no auto-summary", "metric weights 0 1 1 1 0 0", "variance 2", "maximum-paths 6"]) assert.ok(!s.exec(l).output.startsWith("%"), l);
  assert.equal(s.prompt(), "R(config-router)#");
  s.exec("exit");
  for (const l of ["interface eth1", "bandwidth 10000", "ip hello-interval eigrp 10 10", "ip hold-time eigrp 10 30"]) assert.ok(!s.exec(l).output.startsWith("%"), l);
  assert.deepEqual(b.spec().nodes[0].eigrp, {asn: 10, routerId: "1.1.1.1", networks: [{network: "10.0.0.0", wildcard: "0.0.0.255"}, {network: "192.168.1.0"}],
    passiveDefault: true, noPassive: ["eth0"], k: [1, 1, 1, 0, 0], variance: 2, maximumPaths: 6, interfaces: {eth1: {bandwidth: 10000, hello: 10, hold: 30}}});
  assert.match(s.exec("network 10.9.0.0 0.0.0.254").output, /% Invalid/);   // an interface is selected now: network belongs to router eigrp
  s.exec("exit"); s.exec("router eigrp 10");
  assert.match(s.exec("network 10.9.0.0 0.0.0.254").output, /^%.*inverse of a contiguous/);
  assert.match(s.exec("no network 10.8.0.0").output, /^%.*No matching/);
  assert.match(createSession(b, "R", {mode: "config"}).exec("router eigrp 11").output, /^%.*already running as AS 10/);
  s.exec("no passive-interface default"); s.exec("no metric weights"); s.exec("no variance"); s.exec("no maximum-paths"); s.exec("no network 10.0.0.0 0.0.0.255"); s.exec("no network 192.168.1.0");
  assert.equal(b.spec().nodes[0].eigrp, undefined);   // no networks left: the engine has nothing to run
  s.exec("exit"); assert.ok(!s.exec("no router eigrp").output.startsWith("%"));
});

test("FRR rendering: router eigrp with prefixes", () => {
  const f = frrConfig(engineBackend(load("validate/eigrp/eigrp-chain.json")).getConfig("R1"));
  assert.match(f, /router eigrp 7\n eigrp router-id 1\.1\.1\.1\n network 10\.1\.0\.0\/24\n network 172\.16\.12\.0\/24\n passive-interface eth0\nexit/);
  assert.match(frrConfig(engineBackend(load("validate/eigrp/eigrp-chain.json")).getConfig("R2")), / network 172\.16\.0\.0\/16\n/);
});

test("show ip eigrp neighbors, topology and interfaces, and D routes in show ip route", () => {
  const s = createSession(engineBackend(load("examples/eigrp-failover/spec.json")), "R1", {mode: "priv"});
  const nb = s.exec("show ip eigrp neighbors | json").json;
  assert.deepEqual(nb.neighbors.map(n => [n.address, n.interface]), [["10.12.0.2", "eth1"], ["10.13.0.3", "eth2"]]);
  assert.match(s.exec("show ip eigrp neighbors").output, /^EIGRP neighbors for AS 10\n/);
  const topo = s.exec("show ip eigrp topology | json").json.topology.find(t => t.prefix === "10.4.0.0/24");
  assert.deepEqual([topo.state, topo.fd], ["P", 33280]);
  assert.deepEqual(topo.paths.map(p => [p.via, p.metric, p.reported, p.successor, p.feasible]), [["10.12.0.2", 33280, 30720, true, true], ["10.13.0.3", 263680, 30720, false, true]]);
  assert.match(s.exec("show ip eigrp topology").output, /^P 10\.4\.0\.0\/24, 1 successor, FD is 33280\n    via 10\.12\.0\.2 \(33280\/30720\), eth1\n    via 10\.13\.0\.3 \(263680\/30720\), eth2, feasible successor$/m);
  assert.deepEqual(s.exec("show ip eigrp interfaces | json").json.interfaces.map(i => [i.iface, i.peers, i.passive, i.bandwidth]), [["eth0", 0, true, 100000], ["eth1", 1, false, 100000], ["eth2", 1, false, 10000]]);
  const r = s.exec("show ip route | json").json.find(x => x.prefix === "10.4.0.0/24");
  assert.deepEqual([r.protocol, r.nextHop, r.interface, r.metric], ["eigrp", "10.12.0.2", "eth1", 33280]);
  assert.match(s.exec("show ip route").output, /^D  10\.4\.0\.0\/24 via 10\.12\.0\.2, out eth1 \[metric 33280\]/m);
  const none = createSession(engineBackend({format: "openpacketrouter.spec/1", name: "x", nodes: [{name: "R", kind: "router", ifaces: {eth0: "10.0.0.1/24"}}], links: []}), "R", {mode: "priv"});
  assert.match(none.exec("show ip eigrp topology").output, /not running/);
});
