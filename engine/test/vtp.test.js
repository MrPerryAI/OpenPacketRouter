// VTP (engine/src/vtp.js, a teaching model): how a VLAN database travels between switches, and how it goes wrong.
import test from "node:test";
import assert from "node:assert/strict";
import {Network, validateSpec} from "../src/index.js";
import {applySpec} from "../src/spec.js";
import {processing} from "../src/layers.js";
import {encodeFrame, wireLength} from "../src/pcap.js";

const vtp = (mode, extra = {}) => ({mode, domain: "lab", ...extra});
const trunk = {trunk: "all"};
/** Switches in a row, S1:r - S2:l and so on; every switch has an access port `p` in VLAN 10. */
const node = (name, cfg, vlans, ports = ["l", "r"]) => ({name, kind: "switch", vlans: {...Object.fromEntries(ports.map(p => [p, trunk])), p: {access: 10}},
  ...(cfg ? {vtp: cfg, vlanDb: vlans ?? {}} : {})});
const chain = (...nodes) => ({nodes, links: nodes.slice(1).map((n, i) => [`${nodes[i].name}:r`, `${n.name}:l`])});
const server = (extra = {}, vlans = {10: {name: "sales"}, 20: {}}) => node("S1", vtp("server", {revision: 2, ...extra}), vlans);
const start = (spec, t = 10) => { const net = Network.fromSpec(spec); net.sent = []; net.taps = new Set([(n, i, f) => { if (f.type === "vtp") net.sent.push({from: n.name, port: i, f, t: net.time}); }]); net._start(); net.run(t); return net; };
const db = (net, name) => net.node(name).vlanDb.list().filter(v => v.id > 1 && v.id < 1002).map(v => v.id);
const rev = (net, name) => net.node(name).vtp.cfg.revision;
const specNode = (net, name) => net.spec.nodes.find(n => n.name === name);
/** Change the running network: `edit` works on a copy of the current spec. */
const change = (net, edit, t = 5) => { const next = structuredClone(net.spec); edit(Object.fromEntries(next.nodes.map(n => [n.name, n])), next); const r = applySpec(net, next); assert.equal(r.ok, true, r.reason); net.run(net.time + t); };

test("VTP: a chain takes over the server's VLANs, and the running spec keeps them", () => {
  const net = start(chain(server(), node("S2", vtp("client")), node("S3", vtp("client"))));
  for (const s of ["S2", "S3"]) { assert.deepEqual(db(net, s), [10, 20], s); assert.equal(rev(net, s), 2, s); assert.equal(net.node(s).vlanDb.name(10), "sales"); }
  assert.deepEqual(specNode(net, "S3").vlanDb, {10: {name: "sales"}, 20: {}});
  assert.equal(specNode(net, "S3").vtp.revision, 2);
  assert.ok(net.sent.every(x => x.f.dst === "01:00:0c:cc:cc:cc" && x.f.vlan === undefined && ["l", "r"].includes(x.port)), "trunks only, untagged");
});
test("VTP: a change on the server is sent at once and followed; a summary goes out every 300 s", () => {
  const net = start(chain(server(), node("S2", vtp("client"))));
  change(net, n => { n.S1.vlanDb = {10: {name: "sales"}, 30: {state: "suspend"}}; n.S1.vtp.revision = 3; });
  assert.deepEqual(db(net, "S2"), [10, 30]); assert.equal(net.node("S2").vlanDb.status(30), "suspend");
  net.sent.length = 0; net.run(net.time + 600);
  assert.ok(net.sent.length >= 4 && net.sent.length <= 6, `${net.sent.length} frames in 600 quiet seconds`);
  assert.ok(net.sent.every(x => x.f.vtp.code === "summary"));
});
test("VTP: a port whose VLAN is gone goes inactive, and extended VLANs and local shutdown are left alone", () => {
  const net = start(chain(server({}, {20: {}}), node("S2", vtp("client"), {10: {}, 20: {shutdown: true}})));
  assert.deepEqual(db(net, "S2"), [20]); assert.equal(net.node("S2").vlanActive(10), false); assert.equal(net.node("S2").vlanDb.status(20), "act/lshut");
  assert.equal(net.node("S2").vcfg("p").member.size, 0);
});
test("VTP: in a ring the take-over happens once per switch and the messages stop", () => {
  const spec = chain(server(), node("S2", vtp("client")), node("S3", vtp("server")));
  spec.links.push(["S3:r", "S1:l"]);
  const net = start(spec);
  for (const s of ["S2", "S3"]) assert.deepEqual(db(net, s), [10, 20], s);
  assert.ok(net.sent.length < 40, `${net.sent.length} frames`);
  const before = net.sent.length; net.run(net.time + 60); assert.equal(net.sent.length, before);
});
test("VTP: thirty switches in a ring with extra cables do not storm", () => {
  const nodes = Array.from({length: 30}, (_, i) => node(`S${i + 1}`, vtp(i ? "client" : "server", i ? {} : {revision: 2}), i ? {} : {10: {}, 20: {}}, ["l", "r", "x"]));
  const spec = chain(...nodes); spec.links.push(["S30:r", "S1:l"]);
  for (let i = 1; i <= 15; i++) spec.links.push([`S${i}:x`, `S${i + 15}:x`]);
  const net = start(spec, 20);
  for (const n of nodes) assert.deepEqual(db(net, n.name), [10, 20], n.name);
  assert.ok(net.sent.length < 600, `${net.sent.length} frames`);
});
test("VTP: a wrong password is refused and counted", () => {
  const net = start(chain(server({password: "red"}), node("S2", vtp("client", {password: "blue"}), {99: {}})));
  assert.deepEqual(db(net, "S2"), [99]); assert.equal(rev(net, "S2"), 0); assert.ok(net.node("S2").vtp.counters.digestErrors > 0);
  const before = net.sent.length; net.run(net.time + 60); assert.equal(net.sent.length, before, "no exchange goes on and on");
  change(net, n => { n.S2.vtp.password = "red"; });
  assert.deepEqual(db(net, "S2"), [10, 20]);
});
test("VTP: another domain is ignored; a switch without a domain learns the first one it hears", () => {
  const other = start(chain(server(), node("S2", vtp("client", {domain: "elsewhere"}), {99: {}})));
  assert.deepEqual(db(other, "S2"), [99]); assert.equal(other.node("S2").vtp.cfg.domain, "elsewhere");
  const net = start(chain(server(), node("S2", {mode: "server"}), node("S3", {mode: "client"})));
  for (const s of ["S2", "S3"]) { assert.equal(net.node(s).vtp.cfg.domain, "lab", s); assert.deepEqual(db(net, s), [10, 20], s); assert.equal(specNode(net, s).vtp.domain, "lab"); }
});
test("VTP: an old switch with a higher revision number wipes the VLANs of the whole domain", () => {
  const spec = chain(server(), node("S2", vtp("client")), node("OLD", vtp("client", {revision: 9}), {99: {name: "old"}}));
  const link = spec.links.pop(), net = start(spec);
  assert.deepEqual(db(net, "S2"), [10, 20]);
  change(net, (n, next) => next.links.push(link));
  for (const s of ["S1", "S2"]) { assert.deepEqual(db(net, s), [99], s); assert.equal(rev(net, s), 9, s); }
  assert.equal(net.node("S2").vlanActive(10), false);
});
test("VTP: a lower revision is answered with the higher one", () => {
  const net = start(chain(node("S1", vtp("client", {revision: 1}), {99: {}}), node("S2", vtp("server", {revision: 4}), {10: {}})));
  assert.deepEqual(db(net, "S1"), [10]); assert.deepEqual(db(net, "S2"), [10]); assert.equal(rev(net, "S1"), 4);
});
test("VTP: transparent passes the messages on and keeps its own VLANs and revision 0; off does not", () => {
  const net = start(chain(server(), node("S2", vtp("transparent"), {50: {}}), node("S3", vtp("client"))));
  assert.deepEqual(db(net, "S2"), [50]); assert.equal(rev(net, "S2"), 0); assert.deepEqual(db(net, "S3"), [10, 20]);
  const off = start(chain(server(), node("S2", vtp("off"), {50: {}}), node("S3", vtp("client"))));
  assert.deepEqual(db(off, "S3"), []); assert.ok(!off.sent.some(x => x.from === "S2"));
});
test("VTP: a transparent switch of version 1 passes on its own domain or none, version 2 passes on any", () => {
  const through = cfg => db(start(chain(server(), node("S2", cfg), node("S3", vtp("client")))), "S3");
  assert.deepEqual(through({mode: "transparent", domain: "x"}), []);
  assert.deepEqual(through({mode: "transparent"}), [10, 20]);
  assert.deepEqual(through({mode: "transparent", domain: "x", version: 2}), [10, 20]);
});
test("VTP: transparent switches in a ring do not repeat a message for ever", () => {
  const spec = chain(server(), node("S2", vtp("transparent")), node("S3", vtp("transparent")), node("S4", vtp("transparent")));
  spec.links.push(["S4:r", "S2:x"]); spec.nodes[1].vlans.x = trunk;
  const net = start(spec);
  assert.ok(net.sent.length < 30, `${net.sent.length} frames`);
});
test("VTP: the version a server uses travels with its VLANs", () => {
  const net = start(chain(server({version: 2}), node("S2", vtp("client"))));
  assert.equal(net.node("S2").vtp.cfg.version, 2);
});
test("VTP: a switch with no vtp setting sends nothing and passes nothing on", () => {
  const plain = start(chain(node("S1"), node("S2")));
  assert.equal(plain.sent.length, 0); assert.equal(plain.node("S1").vtp, null);
  const net = start(chain(server(), node("S2"), node("S3", vtp("client"))));
  assert.deepEqual(db(net, "S3"), []); assert.ok(net.sent.every(x => x.from !== "S2"));
});
test("VTP: nothing is sent on an access port", () => {
  const spec = {nodes: [server(), {name: "S2", kind: "switch", vlans: {l: {access: 1}}, vtp: vtp("client"), vlanDb: {}}], links: [["S1:p", "S2:l"]]};
  const net = start(spec);
  assert.equal(net.sent.length, 0);
});
test("VTP: a pulled cable and a removed switch stop their messages", () => {
  const net = start(chain(server(), node("S2", vtp("client"))));
  change(net, (n, next) => { next.links.length = 0; });
  net.sent.length = 0; net.run(net.time + 700); assert.equal(net.sent.length, 0);
  change(net, (n, next) => { next.nodes.splice(1, 1); });
  net.run(net.time + 700); assert.equal(net.sent.length, 0);
});
test("VTP: messages on a trunk whose native VLAN is not 1 are tagged VLAN 1", () => {
  const spec = chain(server(), node("S2", vtp("client")));
  spec.nodes[0].vlans.r = spec.nodes[1].vlans.l = {trunk: "all", native: 20};
  const net = start(spec);
  assert.ok(net.sent.length && net.sent.every(x => x.f.vlan === 1)); assert.deepEqual(db(net, "S2"), [10, 20]);
});
test("VTP: a dynamic trunk starts to carry it when DTP forms the trunk", () => {
  const spec = chain(server(), node("S2", vtp("client")));
  spec.nodes[0].vlans.r = {mode: "dynamic-desirable"}; spec.nodes[1].vlans.l = {mode: "dynamic-auto"};
  assert.deepEqual(db(start(spec), "S2"), [10, 20]);
});
test("VTP: each frame exports as bytes of the length the counters use", () => {
  const net = start(chain(server({password: "red"}), node("S2", vtp("client", {password: "red"}))));
  change(net, n => { n.S1.vlanDb = {10: {name: "sales"}}; n.S1.vtp.revision = 3; });
  const codes = new Set(net.sent.map(x => x.f.vtp.code)); assert.deepEqual([...codes].sort(), ["request", "subset", "summary"]);
  for (const {f} of net.sent) {
    const bytes = encodeFrame(f);
    assert.equal(bytes.length, wireLength(f));
    assert.deepEqual([...bytes.slice(14, 22)], [0xaa, 0xaa, 3, 0, 0, 0x0c, 0x20, 0x03]);
    assert.equal(bytes[23], {summary: 1, subset: 2, request: 3}[f.vtp.code]);
  }
});
test("VTP: the project file is checked in plain words", () => {
  const bad = (cfg, vlans = {}) => validateSpec({nodes: [{name: "S1", kind: "switch", vtp: cfg, vlanDb: vlans}], links: []}).errors.map(e => e.message).join("\n");
  assert.equal(bad({mode: "client", domain: "lab", password: "a", version: 2, revision: 3, updater: "10.0.0.1"}), "");
  assert.match(bad({version: 3}), /version 3 is not simulated/);
  assert.match(bad({mode: "boss"}), /server, client, transparent or off/);
  assert.match(bad({mode: "server"}, {2000: {}}), /2000/);
  assert.match(bad({domain: "x".repeat(33)}), /32/);
  assert.match(bad({colour: 1}), /colour/);
});
test("VTP: after the server restarts, a transparent switch still passes its messages on", () => {
  const net = start(chain(server(), node("S2", vtp("transparent")), node("S3", vtp("client"))));
  net.reload("S1"); net.run(net.time + 10);
  net.sent.length = 0;
  change(net, n => { n.S1.vlanDb = {30: {}}; n.S1.vtp.revision = 3; });
  assert.deepEqual(db(net, "S3"), [30]);
});
test("VTP: the inspector says a switch builds and reads the message, not that it floods it", () => {
  const net = start(chain(server(), node("S2", vtp("client"))));
  const {f} = net.sent.find(x => x.f.vtp.code === "subset"), text = JSON.stringify(processing(f, {from: "S1", to: "S2", fromKind: "switch", toKind: "switch", toIf: "l"}));
  assert.match(text, /VTP/); assert.match(text, /S2/);
  assert.doesNotMatch(text, /flooded|learns that|sends the frame on/);
});

for (const [mode, other] of [["active", "active"], ["desirable", "auto"], ["on", "on"]]) test(`VTP: a ${mode}/${other} port-channel trunk is greeted as soon as it carries traffic`, () => {
  const end = (name, cfg, vlans, m) => ({name, kind: "switch", channels: {Po1: {ports: ["a", "b"], mode: m}}, vlans: {Po1: trunk}, vtp: cfg, vlanDb: vlans});
  const spec = {nodes: [end("S1", vtp("server", {revision: 2}), {10: {}}, mode), end("S2", vtp("client"), {}, other)], links: [["S1:a", "S2:a"], ["S1:b", "S2:b"]]};
  const net = start(spec, 20);
  assert.deepEqual(db(net, "S2"), [10]);
  // one member lost: the change still arrives over the other
  net.setLink("S1:a", false); net.run(net.time + 5);
  change(net, n => { n.S1.vlanDb = {10: {}, 20: {}}; n.S1.vtp.revision = 3; });
  assert.deepEqual(db(net, "S2"), [10, 20]);
  net.setLink("S1:a", true); net.run(net.time + 10);
  // every member lost and returned: what changed meanwhile arrives at once
  net.setLink("S1:a", false); net.setLink("S1:b", false); net.run(net.time + 5);
  change(net, n => { n.S1.vlanDb = {10: {}, 30: {}}; n.S1.vtp.revision = 4; });
  assert.deepEqual(db(net, "S2"), [10, 20]);
  net.setLink("S1:a", true); net.setLink("S1:b", true); net.run(net.time + 15);
  assert.deepEqual(db(net, "S2"), [10, 30]);
});
test("VTP: across a hub, and PAgP across a hub, frames have a size", () => {
  const hub = {name: "H", kind: "hub", model: "HUB"};
  const one = (name, cfg, vlans) => ({name, kind: "switch", vlans: {l: trunk}, vtp: cfg, vlanDb: vlans});
  const net = start({nodes: [one("S1", vtp("server", {revision: 2}), {10: {}}), one("S2", vtp("client"), {}), hub], links: [["S1:l", "H:Ethernet0/1"], ["S2:l", "H:Ethernet0/2"]]}, 20);
  assert.deepEqual(db(net, "S2"), [10]);
  const p = {name: "S1", kind: "switch", channels: {Po1: {ports: ["a"], mode: "desirable"}}};
  const q = Network.fromSpec({nodes: [p, {...p, name: "S2"}, hub], links: [["S1:a", "H:Ethernet0/1"], ["S2:a", "H:Ethernet0/2"]]});
  q.run(10);
  assert.ok(q.node("S1").channels.get("Po1").describe().members[0].partner);
});
test("VTP: an equal revision with other VLANs is logged and counted, and changes nothing", () => {
  const net = start(chain(server(), node("S2", vtp("server", {revision: 2}), {99: {}})), 20);
  assert.deepEqual(db(net, "S1"), [10, 20]); assert.deepEqual(db(net, "S2"), [99]);
  assert.ok(net.node("S1").vtp.counters.sameRevision > 0 && net.node("S2").vtp.counters.sameRevision > 0);
  const same = start(chain(server(), node("S2", vtp("client"))), 700);
  assert.equal(same.node("S2").vtp.counters.sameRevision, 0); assert.equal(same.node("S1").vtp.counters.sameRevision, 0);
});
test("VTP: a number put back on one switch does not discard what another sends in the same change", () => {
  const net = start(chain(server(), node("S2", vtp("client")), node("S3", vtp("server"))));
  change(net, n => { n.S1.vlanDb = {10: {name: "sales"}, 30: {}}; n.S1.vtp.revision = 3; n.S3.vtp.revision = 0; });
  for (const s of ["S2", "S3"]) assert.deepEqual(db(net, s), [10, 30], s);
});
test("VTP: a client set on a running network, with no domain yet, asks its neighbour and is answered at once", () => {
  const bare = node("S2", null), net = start(chain(server(), bare), 60);
  net.sent.length = 0;
  change(net, n => { n.S2.vtp = {mode: "client"}; n.S2.vlanDb = {}; });
  assert.deepEqual(db(net, "S2"), [10, 20]); assert.equal(net.node("S2").vtp.cfg.domain, "lab");
  const asked = net.sent.find(x => x.from === "S2" && x.f.vtp.code === "request");
  assert.equal(asked.f.vtp.domain, "");
  assert.equal(encodeFrame(asked.f).length, wireLength(asked.f));
});
test("VTP: a client with no domain asks when its trunk comes up, also through a transparent switch", () => {
  const net = start(chain(server(), node("S2", vtp("transparent")), node("S3", {mode: "client"})), 20);
  assert.deepEqual(db(net, "S3"), [10, 20]);
  const late = start({...chain(server(), node("S2", {mode: "client"})), links: []}, 60);
  change(late, (n, next) => next.links.push(["S1:r", "S2:l"]));
  assert.deepEqual(db(late, "S2"), [10, 20]);
});
test("VTP: two new clients with no domain ask once and then stay quiet", () => {
  const net = start(chain(node("S1", {mode: "client"}), node("S2", {mode: "client"})), 20);
  assert.ok(net.sent.length <= 2 && net.sent.every(x => x.f.vtp.code === "request"), `${net.sent.length} frames`);
  net.run(net.time + 900); assert.ok(net.sent.length <= 2);
});
