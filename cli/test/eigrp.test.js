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
const NETS = ["examples/eigrp-failover/spec.json", "validate/eigrp/eigrp-chain.json", "validate/eigrp/eigrp-detour.json", "validate/eigrp/eigrp-named.json"];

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

test("named mode: address-family, af-interface and topology base, running-config round trip and the same engine behaviour", () => {
  const spec = load("validate/eigrp/eigrp-chain.json");
  const r1 = spec.nodes.find(n => n.name === "R1");
  Object.assign(r1.eigrp, {mode: "named", name: "LAB", routerId: "1.1.1.1", k: [1, 1, 1, 0, 0], variance: 2, maximumPaths: 3, autoSummary: true, interfaces: {eth1: {hello: 10, hold: 30}}});
  const text = createSession(engineBackend(spec), "R1", {mode: "priv"}).exec("show running-config").output;
  assert.match(text, /router eigrp LAB\n address-family ipv4 unicast autonomous-system 7\n  eigrp router-id 1\.1\.1\.1\n  network 10\.1\.0\.0 0\.0\.0\.255\n  network 172\.16\.12\.0 0\.0\.0\.255\n  auto-summary\n  af-interface eth0\n   passive-interface\n  exit-af-interface\n  af-interface eth1\n   hello-interval 10\n   hold-time 30\n  exit-af-interface\n  topology base\n   metric weights 0 1 1 1 0 0\n   variance 2\n   maximum-paths 3\n  exit-af-topology\n exit-address-family\n/);
  const b = engineBackend(blankDevice(spec, "R1")), s = createSession(b, "R1", {mode: "config"});
  for (const line of text.split("\n")) {
    if (/^\s*(!|end$)/.test(line)) continue;
    const out = s.exec(line.trim());
    assert.ok(!out.output.startsWith("%") && !out.output.includes("\n%"), `"${line.trim()}" -> ${out.output}`);
  }
  assert.deepEqual(b.spec().nodes.find(n => n.name === "R1"), r1);
  assert.equal(createSession(b, "R1", {mode: "priv"}).exec("show running-config").output, text);
});

test("named mode prompts and exits nest three levels", () => {
  const b = engineBackend({format: "openpacketrouter.spec/1", name: "x", nodes: [{name: "R", kind: "router", ifaces: {eth0: "10.0.0.1/24"}}], links: []}), s = createSession(b, "R", {mode: "config"});
  s.exec("router eigrp LAB"); assert.equal(s.prompt(), "R(config-router)#");
  assert.match(s.exec("network 10.0.0.0").output, /% Invalid/);   // networks are under the address family
  s.exec("address-family ipv4 unicast autonomous-system 5"); assert.equal(s.prompt(), "R(config-router-af)#");
  s.exec("af-interface default"); assert.equal(s.prompt(), "R(config-router-af-interface)#");
  s.exec("passive-interface"); s.exec("exit"); assert.equal(s.prompt(), "R(config-router-af)#");
  s.exec("topology base"); assert.equal(s.prompt(), "R(config-router-af-topology)#"); s.exec("variance 3"); s.exec("exit-af-topology"); assert.equal(s.prompt(), "R(config-router-af)#");
  s.exec("network 10.0.0.0 0.0.0.255"); s.exec("exit-address-family"); assert.equal(s.prompt(), "R(config-router)#");
  s.exec("exit"); assert.equal(s.prompt(), "R(config)#");
  assert.deepEqual(b.spec().nodes[0].eigrp, {asn: 5, mode: "named", name: "LAB", networks: [{network: "10.0.0.0", wildcard: "0.0.0.255"}], passiveDefault: true, variance: 3});
  assert.match(s.exec("router eigrp 5").output, /^%.*named mode "LAB"/);
  assert.match(s.exec("router eigrp OTHER").output, /^%.*already configured/);
});

test("redistribute into EIGRP in classic and named mode, default-metric, round trip, FRR rendering, and redistribute eigrp into OSPF", () => {
  const spec = {format: "openpacketrouter.spec/1", name: "x", nodes: [{name: "R", kind: "router", ifaces: {eth0: "10.0.0.1/24"}}], links: []};
  const b = engineBackend(spec), s = createSession(b, "R", {mode: "config"});
  for (const l of ["router eigrp 10", "network 10.0.0.0", "redistribute static metric 10000 100 255 1 1500", "default-metric 1000 10 255 1 1500", "redistribute ospf 1", "redistribute connected"]) assert.ok(!s.exec(l).output.startsWith("%"), l);
  assert.deepEqual(b.spec().nodes[0].eigrp.redistribute, [{source: "static", metric: [10000, 100, 255, 1, 1500]}, {source: "ospf"}, {source: "connected"}]);
  assert.deepEqual(b.spec().nodes[0].eigrp.defaultMetric, [1000, 10, 255, 1, 1500]);
  const text = createSession(b, "R", {mode: "priv"}).exec("show running-config").output;
  assert.match(text, /router eigrp 10\n network 10\.0\.0\.0\n default-metric 1000 10 255 1 1500\n redistribute static metric 10000 100 255 1 1500\n redistribute ospf 1\n redistribute connected\n!/);
  assert.match(frrConfig(b.getConfig("R")), / redistribute static metric 10000 100 255 1 1500\n redistribute ospf metric 1000 10 255 1 1500\n redistribute connected metric 1000 10 255 1 1500\nexit/);
  assert.match(s.exec("no redistribute static").output, /^$/); assert.match(s.exec("no redistribute static").output, /^%.*not redistributed/);
  assert.match(s.exec("redistribute rip metric 0 1 2 3 4").output, /^%|Invalid|between|range/i);
  // the same in named mode: under topology base
  s.exec("exit"); s.exec("no router eigrp");
  for (const l of ["router eigrp LAB", "address-family ipv4 unicast autonomous-system 10", "network 10.0.0.0", "topology base", "redistribute rip metric 1000 10 255 1 1500"]) assert.ok(!s.exec(l).output.startsWith("%"), l);
  assert.match(createSession(b, "R", {mode: "priv"}).exec("show running-config").output, /  topology base\n   redistribute rip metric 1000 10 255 1 1500\n  exit-af-topology\n/);
  // OSPF can take EIGRP routes
  const o = engineBackend(spec), t = createSession(o, "R", {mode: "config"});
  for (const l of ["router ospf", "network 10.0.0.0 0.0.0.255 area 0", "redistribute eigrp metric 50", "redistribute rip", "redistribute bgp metric-type 1"]) assert.ok(!t.exec(l).output.startsWith("%"), l);
  assert.deepEqual(o.spec().nodes[0].ospf.redistribute, [{source: "eigrp", metric: 50}, {source: "rip"}, {source: "bgp", metricType: 1}]);
  assert.match(createSession(o, "R", {mode: "priv"}).exec("show running-config").output, / redistribute eigrp metric 50\n redistribute rip\n redistribute bgp metric-type 1\n/);
});

test("show ip route marks redistributed EIGRP routes D EX", () => {
  const spec = load("examples/eigrp-ospf-border/spec.json");
  const s = createSession(engineBackend(spec), "R1", {mode: "priv"});
  s.exec("wait 90");
  assert.match(s.exec("show ip route").output, /^D EX +172\.16\.4\.0\/24 via 10\.12\.0\.2, out eth1 \[metric \d+\]$/m);
  assert.equal(s.exec("show ip route | json").json.find(r => r.prefix === "172.16.4.0/24").external, true);
});
