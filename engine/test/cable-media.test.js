// Cable categories, connectors, fiber modes and length limits (engine/src/cable.js). A teaching model: Linux has no equivalent.
import test from "node:test";
import assert from "node:assert/strict";
import {Network} from "../src/network.js";
import {validateSpec} from "../src/spec.js";
import {analyzeCable} from "../src/cable.js";

const sw = (name, extra) => ({name, kind: "switch", model: "S24", ...extra});
const pc = (name, ip) => ({name, kind: "host", model: "PC", ifaces: {FastEthernet0: ip}});
const up = "GigabitEthernet0/1";
/** Two switches joined by fiber uplinks, or two PCs' worth of copper, with the given cable options. */
const fiber = opts => ({nodes: [sw("A"), sw("B")], links: [[`A:${up}`, `B:${up}`, 1, {cable: "fiber", ...opts}]]});
const copper = opts => ({nodes: [sw("A"), sw("B")], links: [["A:FastEthernet0/1", "B:FastEthernet0/1", 1, opts]]});
const status = spec => Network.fromSpec(spec).linkStatus()[0];
const down = (spec, pattern) => { const s = status(spec); assert.equal(s.up, false, `expected down: ${JSON.stringify(spec.links[0])}`); assert.match(s.reason, pattern); };
const works = spec => { const s = status(spec); assert.equal(s.up, true, s.reason); };

test("a link with no type or length stated is as it was", () => {
  const s = status({nodes: [sw("A"), sw("B")], links: [["A:FastEthernet0/1", "B:FastEthernet0/1"]]});
  assert.deepEqual([s.up, s.reason, s.speed, s.facts], [true, null, null, undefined]);
  works(fiber({}));
});

test("twisted pair works to 100 m and not beyond", () => {
  works(copper({category: "cat6", length: 100}));
  works(copper({length: 95}));
  down(copper({category: "cat5e", length: 101}), /101 m of Cat 5e.*100 m/);
  down(copper({length: 160}), /160 m.*100 m/);
});

test("an over-length cable is a warning when a file is opened, not an error", () => {
  const r = validateSpec(copper({category: "cat6", length: 160}));
  assert.ok(r.ok, JSON.stringify(r.errors));
  assert.match(r.warnings.map(w => w.message).join("\n"), /160 m/);
});

test("category and length set the best speed a cable can reach", () => {
  const best = opts => analyzeCable({ref: "A:p1", node: {kind: "switch"}}, {ref: "B:p1", node: {kind: "switch"}}, opts).facts.best;
  assert.equal(best({category: "cat5e"}), 1e9);
  assert.equal(best({category: "cat6", length: 55}), 1e10);
  assert.equal(best({category: "cat6", length: 56}), 1e9);
  assert.equal(best({category: "cat6a", length: 100}), 1e10);
  assert.equal(best({category: "cat8", length: 30}), 4e10);
});

test("multimode fiber reaches 550 m at 1 Gb/s, single-mode 5 km", () => {
  works(fiber({fiber: "om3", length: 550}));
  down(fiber({fiber: "om3", length: 900}), /900 m of multimode.*550 m/);
  down(fiber({fiber: "om4", length: 551}), /550 m/);
  works(fiber({fiber: "os2", length: 900, transceivers: ["lx", "lx"]}));
  down(fiber({fiber: "os2", length: 6000}), /5 km/);
});

test("1000BASE-LX also runs on multimode fiber, to 550 m", () => {
  works(fiber({fiber: "om3", length: 300, transceivers: ["lx", "lx"]}));
  works(fiber({fiber: "om4", length: 550, transceivers: ["lx", "lx"]}));
  down(fiber({fiber: "om3", length: 551, transceivers: ["lx", "lx"]}), /multimode fiber is over the 550 m limit/);
  works(fiber({fiber: "os2", length: 5000, transceivers: ["lx", "lx"]}));
});

test("single-mode and multimode do not mix", () => {
  down(fiber({transceivers: ["sx", "lx"]}), /multimode.*single-mode|single-mode.*multimode/);
  down(fiber({fiber: "os2", transceivers: ["sx", "sx"]}), /single-mode fiber.*multimode/);
  works(fiber({fiber: "om3", transceivers: ["lx", null]}));
  works(fiber({fiber: "om4", transceivers: ["sx", "sx"], connector: "lc"}));
});

test("an SFP port takes only an LC connector", () => {
  for (const connector of ["sc", "st", "mpo"]) down(fiber({connector}), new RegExp(`${connector.toUpperCase()}.*LC`));
});

test("a rollover cable carries no network link", () => {
  down(copper({cable: "rollover"}), /console/);
});

test("twinax needs SFP ports and is short", () => {
  works(fiber({cable: "dac", length: 3}));
  down(fiber({cable: "dac", length: 10}), /10 m.*7 m/);
  assert.match(validateSpec(copper({cable: "dac"})).errors[0].message, /SFP/);
});

test("coax needs coax ports, reaches 185 m and runs at 10 Mb/s", () => {
  const spec = length => ({nodes: [{name: "A", kind: "switch", media: {p1: "coax"}}, {name: "B", kind: "switch", media: {p1: "coax"}}], links: [["A:p1", "B:p1", 1, {cable: "coax", length}]]});
  works(spec(185));
  down(spec(186), /185 m/);
  assert.equal(Network.fromSpec(spec(10)).links[0].ethernetSpeed, 10);
  const wrong = validateSpec(copper({cable: "coax"}));
  assert.match(wrong.errors[0].message, /coax/);
});

test("shielded and plenum are recorded and do not change the link", () => {
  const s = status(copper({category: "cat6", shielded: true, plenum: true}));
  assert.equal(s.up, true);
  assert.match(s.facts.type, /shielded.*plenum/i);
  assert.equal(s.facts.connector, "RJ-45");
});

test("odd cable settings are refused in plain words", () => {
  const bad = [
    copper({length: -1}), copper({length: "10"}), copper({length: 1e12}), copper({length: null}), copper({category: "cat9"}), copper({category: ["cat6"]}),
    copper({shielded: "yes"}), copper({plenum: 1}), copper({fiber: "om3"}), copper({connector: "lc"}), copper({transceivers: ["sx", "sx"]}),
    fiber({category: "cat6"}), fiber({shielded: true}), fiber({connector: "rj11"}), fiber({fiber: "__proto__"}), fiber({transceivers: "sx"}), fiber({transceivers: ["sx"]}),
    fiber({transceivers: ["zz", null]}), fiber({cable: "dac", connector: "lc"}), copper({cable: "toString"}),
  ];
  for (const spec of bad) {
    const r = validateSpec(spec);
    assert.equal(r.ok, false, JSON.stringify(spec.links[0][3]));
    for (const e of r.errors) assert.doesNotMatch(e.message, /undefined|\[object|node "/, e.message);
  }
});

test("a cable made too long on a running network goes down, and comes back when shortened", async () => {
  const {applySpec} = await import("../src/live.js");
  const spec = length => ({nodes: [sw("A"), sw("B")], links: [["A:FastEthernet0/1", "B:FastEthernet0/1", 1, {length}]]});
  const net = Network.fromSpec(spec(50));
  net.run(2);
  assert.ok(applySpec(net, spec(150)).ok);
  assert.equal(net.linkStatus()[0].up, false);
  assert.ok(applySpec(net, spec(90)).ok);
  assert.equal(net.linkStatus()[0].up, true);
  assert.equal(net.linkStatus()[0].facts.length, 90);
});

test("no power goes down a cable that could not carry it", () => {
  const poe = (opts, media) => {
    const net = Network.fromSpec({nodes: [{name: "S", kind: "switch", model: "S8-PoE", ...(media ? {media: {"FastEthernet0/1": media}} : {})},
      {name: "P", kind: "host", model: "IP-PHONE", powerAdapter: false, ...(media ? {media: {FastEthernet0: media}} : {})}], links: [["S:FastEthernet0/1", "P:FastEthernet0", 1, opts]]});
    net.run(5);
    return net.power.describe("S").ports[0].status;
  };
  assert.equal(poe({length: 100}), "on");
  assert.equal(poe({category: "cat6", length: 300}), "off");
  assert.equal(poe({length: 100000}), "off");
  assert.equal(poe({cable: "rollover"}), "off");
  assert.equal(poe({cable: "fiber"}, "fiber"), "off");
});

test("power stops when a running cable is made too long, and returns", async () => {
  const {applySpec} = await import("../src/live.js");
  const spec = length => ({nodes: [{name: "S", kind: "switch", model: "S8-PoE"}, {name: "P", kind: "host", model: "IP-PHONE", powerAdapter: false}], links: [["S:FastEthernet0/1", "P:FastEthernet0", 1, {length}]]});
  const net = Network.fromSpec(spec(50)), status = () => net.power.describe("S").ports[0].status;
  net.run(5);
  applySpec(net, spec(150)); net.syncAdmin(new Set(), true); net.run(net.time + 5);
  assert.equal(status(), "off");
  applySpec(net, spec(60)); net.syncAdmin(new Set(), true); net.run(net.time + 5);
  assert.equal(status(), "on");
});
