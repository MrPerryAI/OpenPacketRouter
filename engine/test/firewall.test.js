import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {Network, runActions, validateSpec, validateActions, LogBus} from "../src/index.js";

const lab = () => JSON.parse(fs.readFileSync(new URL("../../validate/firewall/firewall-lab.json", import.meta.url)));
const actions = () => JSON.parse(fs.readFileSync(new URL("../../validate/firewall/firewall-lab.actions.json", import.meta.url)));
const FW = net => net.node("FW").firewall;
const tcp = (src, sport, dst, dport, flags = "S") => ({src, dst, proto: "tcp", ttl: 64, tcp: {sport, dport, flags, seq: 1, ack: 0, len: 0}});
const udp = (src, sport, dst, dport) => ({src, dst, proto: "udp", ttl: 64, udp: {sport, dport, payload: null}});
const G0 = "eth0", G1 = "eth1", G2 = "eth2";   // inside, outside, dmz

test("the firewall lab passes the spec check without warnings", () => {
  const v = validateSpec(lab(), actions());
  assert.ok(v.ok, JSON.stringify(v.errors)); assert.deepEqual(v.warnings, []);
});

test("the spec check catches bad firewall keys", () => {
  const s = lab(), fw = s.nodes.find(n => n.name === "FW");
  fw.firewall = {zones: {eth9: "inside", [G0]: "Inside"}, stateful: "yes", bogus: 1,
    policy: [{from: "inside", to: "inside", rules: [{action: "allow"}]}, {from: "nowhere", to: G1, rules: []}, {from: "x", to: "y", rules: [{action: "permit", proto: "icmp", dport: 80, established: true}]}],
    ids: {threshold: 1, mode: "kill", window: 0, extra: 1}};
  const paths = validateSpec(s).errors.map(e => e.path);
  for (const p of ["zones.eth9", `zones.${G0}`, "stateful", "bogus", "policy[0]", "policy[0].rules[0].action", "policy[1].from", "policy[1].rules", "policy[2].rules[0].dport", "policy[2].rules[0].established", "ids.threshold", "ids.mode", "ids.window", "ids.extra"])
    assert.ok(paths.some(x => x.endsWith(`firewall.${p}`)), `${p} in ${paths.join(" | ")}`);
  const host = lab(); host.nodes.find(n => n.name === "IN").firewall = {};
  assert.ok(validateSpec(host).errors.some(e => e.path.endsWith(".firewall")), "only a router can be a firewall");
});

test("a permitted flow's replies pass with no rule of their own; unrelated packets of the same sort do not", () => {
  const net = Network.fromSpec(lab()), fw = FW(net);
  net.run(0.1);
  assert.equal(fw.forward(G0, G1, tcp("10.1.0.10", 40000, "203.0.113.50", 443)), true);
  assert.equal(fw.forward(G1, G0, tcp("203.0.113.50", 443, "10.1.0.10", 40000, "SA")), true);
  assert.equal(fw.forward(G1, G0, tcp("203.0.113.50", 443, "10.1.0.10", 40001, "SA")), false);   // another port: no flow
  assert.equal(fw.forward(G1, G0, tcp("203.0.113.50", 9, "10.1.0.10", 40000, "S")), false);      // a new flow from outside to inside: no policy permits it
  assert.deepEqual(fw.sessions().map(s => [s.source, s.sourcePort, s.destination, s.destinationPort, s.state]), [["10.1.0.10", 40000, "203.0.113.50", 443, "established"]]);
});

test("a flow that was not permitted leaves no entry, and a drop is silent", () => {
  const net = Network.fromSpec(lab()), fw = FW(net);
  net.run(0.1);
  assert.equal(fw.forward(G1, G2, tcp("203.0.113.50", 40000, "10.2.0.10", 22)), false);
  assert.equal(fw.sessions().length, 0);
  assert.equal(fw.stats.defaultDeny, 1);
  const r = runActions(lab(), [{do: "tcp", src: "OUT", dst: "10.2.0.10", port: 22, timeout: 2}])[0];
  assert.equal(r.result.error, "timeout");   // no RST and no ICMP error came back: the port looks filtered
  assert.deepEqual(r.result.wire, ["out S", "out S"]);
});

test("traffic inside a zone passes; a port in no zone drops everything", () => {
  const s = lab(); delete s.nodes.find(n => n.name === "FW").firewall.zones[G2]; delete s.nodes.find(n => n.name === "FW").firewall.policy[1]; s.nodes.find(n => n.name === "FW").firewall.policy.splice(1, 1); s.nodes.find(n => n.name === "FW").firewall.policy.splice(1, 1);
  const net = Network.fromSpec(s), fw = FW(net);
  net.run(0.1);
  assert.equal(fw.forward(G0, G0, tcp("10.1.0.10", 1, "10.1.0.11", 80)), true);
  assert.equal(fw.forward(G0, G2, tcp("10.1.0.10", 1, "10.2.0.10", 80)), false);
  assert.equal(fw.stats.noZone, 1);
});

test("an ICMP error about a tracked flow passes; one about an unknown flow does not", () => {
  const net = Network.fromSpec(lab()), fw = FW(net);
  net.run(0.1);
  fw.forward(G0, G1, udp("10.1.0.10", 5000, "203.0.113.50", 9));
  const err = o => ({src: "203.0.113.50", dst: "10.1.0.10", proto: "icmp", ttl: 64, icmp: {type: 3, code: 3, orig: o}});
  assert.equal(fw.forward(G1, G0, err({proto: "udp", src: "10.1.0.10", sport: 5000, dst: "203.0.113.50", dport: 9})), true);
  assert.equal(fw.forward(G1, G0, err({proto: "udp", src: "10.1.0.10", sport: 5001, dst: "203.0.113.50", dport: 9})), false);
});

test("stateless mode judges every packet alone, so the replies need a rule", () => {
  const s = lab(), fw = s.nodes.find(n => n.name === "FW").firewall;
  fw.stateful = false;
  const net = Network.fromSpec(s), f = FW(net);
  net.run(0.1);
  assert.equal(f.forward(G0, G1, tcp("10.1.0.10", 40000, "203.0.113.50", 443)), true);
  assert.equal(f.forward(G1, G0, tcp("203.0.113.50", 443, "10.1.0.10", 40000, "SA")), false);
  assert.equal(f.sessions().length, 0);
  fw.policy.push({from: "outside", to: "inside", rules: [{action: "permit", proto: "tcp", established: true}]});
  const net2 = Network.fromSpec(s), f2 = FW(net2);
  assert.equal(f2.forward(G1, G0, tcp("203.0.113.50", 443, "10.1.0.10", 40000, "SA")), true);
  assert.equal(f2.forward(G1, G0, tcp("203.0.113.50", 443, "10.1.0.10", 40000, "S")), false);   // an opening SYN is not "established"
});

test("entries expire: UDP 30 s unanswered, TCP 120 s while opening", () => {
  const net = Network.fromSpec(lab()), fw = FW(net);
  fw.forward(G0, G1, udp("10.1.0.10", 5000, "203.0.113.50", 53));
  fw.forward(G0, G1, tcp("10.1.0.10", 5000, "203.0.113.50", 80));
  assert.equal(fw.sessions().length, 2);
  net.time += 31;
  assert.deepEqual(fw.sessions().map(s => s.proto), ["tcp"]);
  net.time += 90;
  assert.equal(fw.sessions().length, 0);
});

test("the scan action tells open, closed and filtered apart", () => {
  const [fromOut, fromIn] = runActions(lab(), [actions().find(a => a.do === "scan" && a.src === "OUT"), actions().find(a => a.do === "scan" && a.src === "IN")]);
  assert.deepEqual([fromOut.result.open, fromOut.result.closed, fromOut.result.filtered], [[80], [], [20, 21, 22, 23, 24, 25, 443]]);
  assert.deepEqual([fromIn.result.open, fromIn.result.closed, fromIn.result.filtered], [[22, 80], [20, 21, 23, 24, 25], [443]]);
  assert.ok(!validateActions([{do: "scan", src: "IN", dst: "10.2.0.10", ports: "0-5"}], lab()).ok);
});

const withIds = ids => { const s = lab(); s.nodes.find(n => n.name === "FW").firewall.ids = ids; return s; };

test("a source that touches threshold ports of one host raises one port-scan alert", () => {
  const net = Network.fromSpec(withIds({threshold: 5})), fw = FW(net), bus = new LogBus().attach(net);
  net.run(0.1);
  for (let port = 20; port < 30; port++) fw.ingress(G1, tcp("203.0.113.50", 40000 + port, "10.2.0.10", port));
  const st = fw.alertState();
  assert.equal(st.alerts.length, 1);
  assert.deepEqual({source: st.alerts[0].source, kind: st.alerts[0].kind, target: st.alerts[0].target, count: st.alerts[0].count, action: st.alerts[0].action}, {source: "203.0.113.50", kind: "port-scan", target: "10.2.0.10", count: 5, action: "alert"});
  assert.ok(bus.history("FW").some(l => /%IDS-4-ALERT: port-scan from 203\.0\.113\.50/.test(l.line)));
  net.time += 11;
  for (let port = 30; port < 40; port++) fw.ingress(G1, tcp("203.0.113.50", 40000 + port, "10.2.0.10", port));
  assert.equal(fw.alertState().alerts.length, 2, "the same source alerts again once the window has passed");
});

test("many hosts raise a host-sweep alert; ordinary traffic and slow probing do not alert", () => {
  const net = Network.fromSpec(withIds({threshold: 4, window: 10})), fw = FW(net);
  for (let h = 1; h <= 4; h++) fw.ingress(G1, {src: "203.0.113.50", dst: `10.2.0.${h}`, proto: "icmp", ttl: 64, icmp: {type: 8, id: h, seq: 1}});
  assert.equal(fw.alertState().alerts[0].kind, "host-sweep");
  const quiet = FW(Network.fromSpec(withIds({threshold: 4, window: 10}))), n2 = quiet.node.net;
  for (let port = 1; port <= 8; port++) { quiet.ingress(G1, tcp("203.0.113.60", 5000 + port, "10.2.0.10", port)); n2.time += 4; }
  assert.equal(quiet.alertState().alerts.length, 0);
  const web = FW(Network.fromSpec(withIds({threshold: 4})));
  for (let k = 0; k < 20; k++) web.ingress(G1, tcp("203.0.113.70", 6000 + k, "10.2.0.10", 80));
  assert.equal(web.alertState().alerts.length, 0, "twenty connections to one port are not a scan");
});

test("in block mode the source is dropped on arrival until blockTime passes", () => {
  const net = Network.fromSpec(withIds({threshold: 3, mode: "block", blockTime: 30})), fw = FW(net);
  const seen = [20, 21, 22, 23].map(port => fw.ingress(G1, tcp("203.0.113.50", 40000 + port, "10.2.0.10", port)));
  assert.deepEqual(seen, [true, true, false, false]);
  assert.equal(fw.ingress(G1, {src: "203.0.113.50", dst: "10.2.0.1", proto: "icmp", ttl: 64, icmp: {type: 8, id: 1, seq: 1}}), false, "everything from a blocked source is dropped");
  assert.equal(fw.ingress(G1, tcp("203.0.113.51", 1, "10.2.0.10", 80)), true, "other sources are not affected");
  assert.deepEqual(fw.alertState().blocked, [{source: "203.0.113.50", secondsLeft: 30}]);
  net.time += 31;
  assert.equal(fw.ingress(G1, tcp("203.0.113.50", 1, "10.2.0.10", 80)), true);
  assert.equal(fw.alertState().blocked.length, 0);
});

test("a scan through the real network trips the detector and the IPS stops it", () => {
  const spec = withIds({threshold: 6, mode: "block"});
  const [r] = runActions(spec, [{do: "scan", src: "OUT", dst: "10.2.0.10", ports: "1-30", timeout: 2}]);
  assert.equal(r.result.open.length, 0);
  assert.ok(r.result.filtered.length > 20, "after the block every port looks filtered");
  const net = Network.fromSpec(spec); net.run(0.1);
});

test("the FW model drops everything it would forward until its ports are in zones and a policy permits the traffic", () => {
  const spec = {version: 1, name: "FW model", nodes: [
    {name: "A", kind: "host", ifaces: {eth0: "10.0.0.2/24"}, gw: "10.0.0.1"}, {name: "B", kind: "host", ifaces: {eth0: "10.1.0.2/24"}, gw: "10.1.0.1"},
    {name: "F", kind: "router", model: "FW", ifaces: {"GigabitEthernet0/0": "10.0.0.1/24", "GigabitEthernet0/1": "10.1.0.1/24"}}],
    links: [["A:eth0", "F:GigabitEthernet0/0"], ["B:eth0", "F:GigabitEthernet0/1"]]};
  const ping = [{do: "ping", src: "A", dst: "10.1.0.2"}];
  assert.equal(runActions(spec, ping)[0].result.ok, false);
  const open = structuredClone(spec);
  open.nodes[2].firewall = {zones: {"GigabitEthernet0/0": "lan", "GigabitEthernet0/1": "wan"}, policy: [{from: "lan", to: "wan", rules: [{action: "permit", proto: "icmp"}]}]};
  assert.equal(runActions(open, ping)[0].result.ok, true);
  assert.equal(runActions(open, [{do: "ping", src: "B", dst: "10.0.0.2"}])[0].result.ok, false);
  const plain = structuredClone(spec); plain.nodes[2].model = "R4";
  assert.equal(runActions(plain, ping)[0].result.ok, true, "the same router without the FW model forwards everything");
});
