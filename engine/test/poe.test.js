// Power over Ethernet (engine/src/poe.js; 802.3af / 802.3at; teaching model: Linux has nothing to compare it with).
import test from "node:test";
import assert from "node:assert/strict";
import {Network} from "../src/network.js";
import {validateSpec, applySpec} from "../src/spec.js";
import {LogBus} from "../src/logbus.js";
import {MODELS, modelPorts} from "../src/models.js";
import {POE_DELAY} from "../src/poe.js";

const fa = n => `FastEthernet0/${n}`;
const clone = o => JSON.parse(JSON.stringify(o));
const PD = {
  phone: {kind: "host", model: "IP-PHONE", port: "FastEthernet0"},
  ap: {kind: "host", model: "AP", port: "Ethernet0"},
  lap: {kind: "host", model: "LAP", port: "Ethernet0"},
};
/** A switch with powered devices on Fa0/1, Fa0/2 ...; `own` devices have their own supply (no powerAdapter key). No spanning tree. */
function spec(types, {model = "S8-PoE", own = false, sw = {}} = {}) {
  const nodes = [{name: "SW", kind: "switch", model, agingTime: 300, ...sw}];
  const links = [];
  types.forEach((t, i) => {
    const {kind, model: m, port} = PD[t];
    nodes.push({name: `D${i + 1}`, kind, model: m, ...(own ? {} : {powerAdapter: false}), ...(t === "ap" ? {wlan: {ssid: `net${i + 1}`, channel: 6, security: "open"}} : {})});
    links.push([`D${i + 1}:${port}`, `SW:${fa(i + 1)}`]);
  });
  return {version: 1, nodes, links};
}
const build = (s, seconds = 1) => { const net = Network.fromSpec(s); net.run(seconds); return net; };
const port = (net, n, sw = "SW") => net.power.describe(sw).ports.find(p => p.port === fa(n));
const up = (net, i) => net.linkStatus()[i].up;
const change = (net, s, edit) => { const next = clone(s); edit(next); const r = applySpec(net, next); assert.equal(r.ok, true, r.reason); return next; };

test("PoE models: the access ports supply power and each model has a budget; the other models do not", () => {
  assert.deepEqual(["S8-PoE", "S24-PoE", "L3-24-PoE"].map(m => MODELS[m].poe.budget), [67, 370, 370]);
  assert.equal(modelPorts("S8-PoE").length, modelPorts("S8").length);
  for (const m of ["S8", "S24", "L3-24"]) assert.equal(MODELS[m].poe, undefined);
});

test("a device without its own supply is powered by a PoE port: class, watts and budget", () => {
  const net = build(spec(["phone", "ap", "lap"]));
  assert.deepEqual([1, 2, 3].map(n => [port(net, n).status, port(net, n).class, port(net, n).watts]), [["on", 2, 7], ["on", 3, 15.4], ["on", 4, 30]]);
  assert.equal(port(net, 4).status, "off"); assert.equal(port(net, 4).class, null);
  const d = net.power.describe("SW"); assert.deepEqual([d.budget, d.used, d.remaining], [67, 52.4, 14.6]);
  assert.equal(up(net, 0), true); assert.equal(net.node("D1").unpowered, false);
});

test("no PoE on the switch: the device is dead (link down, not one frame, and the link says why)", () => {
  const net = build(spec(["phone", "ap"], {model: "S8"}), 20);
  assert.equal(net.power.describe("SW"), null);
  for (const i of [0, 1]) { assert.equal(up(net, i), false); assert.match(net.linkStatus()[i].reason, /D[12] has no power/); }
  assert.equal([...net.counters.keys()].some(k => /D[12]:/.test(k)), false, "no frame to or from a dead device");
  assert.equal(net.node("D1").phoneStatus().state, "no power");
  assert.equal(net.wireless.aps().length, 0, "a dead access point has no radio");
});

test("a device with its own supply (no powerAdapter key, as every saved project) works anywhere and draws nothing", () => {
  for (const model of ["S8", "S8-PoE"]) {
    const net = build(spec(["phone", "ap"], {model, own: true}));
    assert.equal(up(net, 0), true); assert.equal(up(net, 1), true); assert.equal(net.wireless.aps().length, 1);
    if (model === "S8-PoE") { assert.equal(port(net, 1).status, "off"); assert.equal(net.power.describe("SW").used, 0); }
  }
});

test("never turns a port off at once without restarting the switch; auto powers it again after the start-up delay", () => {
  let s = spec(["phone", "ap"]); const net = build(s, 3), sw = net.node("SW"), ap = net.node("D2");
  s = change(net, s, x => { x.nodes[0].poe = {[fa(1)]: {mode: "never"}}; });
  assert.equal(port(net, 1).status, "off"); assert.equal(port(net, 1).mode, "never");
  assert.equal(up(net, 0), false); assert.equal(net.node("D1").unpowered, true);
  assert.equal(net.node("SW"), sw, "the switch kept running"); assert.equal(net.node("D2"), ap);
  s = change(net, s, x => { delete x.nodes[0].poe; });
  net.run(net.time + POE_DELAY / 2); assert.equal(up(net, 0), false, "not yet");
  assert.equal(port(net, 1).status, "off");
  assert.match(port(net, 1).reason, /Power is reserved/);
  net.run(net.time + POE_DELAY); assert.equal(up(net, 0), true); assert.equal(port(net, 1).status, "on");
});

test("a phone that loses power forgets its address and voice VLAN, and boots again when power returns", () => {
  let s = spec(["phone"], {sw: {vlans: {[fa(1)]: {access: 10, voice: 20}, "GigabitEthernet0/1": {trunk: [10, 20]}}}});
  s.nodes.push({name: "R", kind: "router", ifaces: {"e0.20": "10.0.20.1/24"}, services: {dhcp: {range: ["10.0.20.50", "10.0.20.60"], router: "10.0.20.1"}}});
  s.links.push(["R:e0", "SW:GigabitEthernet0/1"]);
  const net = build(s, 20);
  assert.equal(net.node("D1").phoneStatus().ip, "10.0.20.50");
  s = change(net, s, x => { x.nodes[0].poe = {[fa(1)]: {mode: "never"}}; });
  const dead = net.node("D1").phoneStatus(); assert.deepEqual([dead.ip, dead.voiceVlan, dead.state], [null, null, "no power"]);
  const before = net.snapshot(); net.run(net.time + 30);
  assert.equal(Object.keys(net.diff(before)).some(k => k.includes("D1:")), false, "no frames while dead");
  s = change(net, s, x => { delete x.nodes[0].poe; });
  net.run(net.time + 20); assert.equal(net.node("D1").phoneStatus().ip, "10.0.20.50"); assert.equal(net.node("D1").phoneStatus().voiceVlan, 20);
});

test("spanning tree treats a port whose device lost power as a pulled cable", () => {
  let s = spec(["ap"], {sw: {stp: {mode: "rstp"}}}); const net = build(s, 40);
  assert.equal(net.node("SW").stp.ports.get(fa(1)).state, "forwarding");
  change(net, s, x => { x.nodes[0].poe = {[fa(1)]: {mode: "never"}}; });
  assert.equal(net.node("SW").stp.ports.get(fa(1)).state, "disabled");
});

test("when the budget runs out the port that asks last is denied, a message is logged, and freed power reaches it", () => {
  let s = spec(["phone", "ap", "ap", "ap", "ap", "phone"]);
  const net = Network.fromSpec(s), bus = new LogBus().attach(net), seen = []; bus.listen("SW", m => seen.push(m.line));
  net.run(1);
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(n => port(net, n).status), ["on", "on", "on", "on", "denied", "on"], "the second phone still fits in what is left");
  assert.equal(net.power.describe("SW").used, 60.2);
  assert.equal(port(net, 5).watts, 0); assert.match(port(net, 5).reason, /budget/);
  assert.ok(seen.some(l => /%POE-4-DENIED: .*FastEthernet0\/5/.test(l)), seen.join("\n"));
  assert.equal(net.node("D5").unpowered, true); assert.equal(up(net, 4), false);
  s = change(net, s, x => { x.nodes[0].poe = {[fa(4)]: {mode: "never"}}; });
  net.run(net.time + POE_DELAY + 1);
  assert.equal(port(net, 5).status, "on"); assert.equal(up(net, 4), true);
});

test("a static port reserves its power first, so it keeps it whatever the port order", () => {
  const s = spec(["ap", "ap", "ap", "ap", "ap"], {sw: {poe: {[fa(5)]: {mode: "static", max: 15400}}}});
  const net = build(s);
  assert.deepEqual([1, 2, 3, 4, 5].map(n => port(net, n).status), ["on", "on", "on", "denied", "on"]);
  const empty = build(spec(["phone"], {sw: {poe: {[fa(8)]: {mode: "static"}}}}));
  assert.equal(empty.power.describe("SW").used, 37, "a static port holds its power with nothing plugged in");
  assert.equal(port(empty, 8).status, "off"); assert.equal(port(empty, 8).watts, 30);
});

test("auto keeps a port already powered; a static setting added later is refused power rather than taking it away", () => {
  let s = spec(["ap", "ap", "ap", "ap", "ap"]); const net = build(s);
  change(net, s, x => { x.nodes[0].poe = {[fa(5)]: {mode: "static"}}; });
  net.run(net.time + 5);
  assert.deepEqual([1, 2, 3, 4, 5].map(n => port(net, n).status), ["on", "on", "on", "on", "denied"]);
});

test("a maximum below what the device needs keeps it off; raising it powers it", () => {
  let s = spec(["lap"], {sw: {poe: {[fa(1)]: {mode: "auto", max: 15400}}}}); const net = build(s);
  assert.equal(port(net, 1).status, "denied"); assert.equal(port(net, 1).class, 4); assert.match(port(net, 1).reason, /maximum/);
  change(net, s, x => { x.nodes[0].poe[fa(1)].max = 30000; });
  net.run(net.time + POE_DELAY + 1); assert.equal(port(net, 1).status, "on");
});

test("shutting the port down or unplugging the cable removes power; plugging a device into a running switch powers it after the delay", () => {
  let s = spec(["phone", "ap"]); const net = build(s, 2);
  s = change(net, s, x => { x.nodes[0].blocked = [fa(1)]; });
  assert.equal(port(net, 1).status, "off"); assert.equal(net.node("D1").unpowered, true);
  net.syncAdmin(new Set([1]), true);
  assert.equal(port(net, 2).status, "off"); assert.equal(net.node("D2").unpowered, true);
  net.syncAdmin(new Set(), true); net.run(net.time + POE_DELAY + 1); assert.equal(port(net, 2).status, "on");
  s = change(net, s, x => { x.nodes.push({name: "D3", kind: "host", model: "AP", powerAdapter: false, wlan: {ssid: "new", channel: 1, security: "open"}}); x.links.push(["D3:Ethernet0", `SW:${fa(3)}`]); });
  assert.equal(port(net, 3).status, "off"); assert.equal(net.node("D3").unpowered, true);
  net.run(net.time + POE_DELAY + 1); assert.equal(port(net, 3).status, "on"); assert.equal(up(net, 2), true);
});

test("plugging in a device's own supply brings it up on a switch with no PoE, and unplugging it kills it", () => {
  let s = spec(["phone"], {model: "S8"}); const net = build(s);
  s = change(net, s, x => { x.nodes[1].powerAdapter = true; });
  assert.equal(net.node("D1").unpowered, false); assert.equal(up(net, 0), true);
  change(net, s, x => { x.nodes[1].powerAdapter = false; });
  assert.equal(net.node("D1").unpowered, true); assert.equal(up(net, 0), false);
});

test("a station loses its access point when the point loses power, and finds it again afterwards", () => {
  let s = spec(["ap"]);
  s.nodes.push({name: "LT", kind: "host", model: "WLAPTOP", wifi: {ssid: "net1"}});
  s.layout = {D1: {x: 0, y: 0}, LT: {x: 5, y: 0}};
  const net = build(s, 10), state = () => net.wireless.stations().find(x => x.node === "LT").state;
  assert.equal(state(), "associated");
  s = change(net, s, x => { x.nodes[0].poe = {[fa(1)]: {mode: "never"}}; });
  net.run(net.time + 10); assert.notEqual(state(), "associated"); assert.equal(net.wireless.aps().length, 0);
  change(net, s, x => { delete x.nodes[0].poe; });
  net.run(net.time + 20); assert.equal(state(), "associated");
});

test("reloading the switch cuts power to its devices and restores it", () => {
  const net = build(spec(["phone"]), 2), phone = net.node("D1");
  net.reload("SW");
  assert.equal(net.node("D1").unpowered, true); assert.notEqual(net.node("D1"), phone, "the phone lost power and will boot fresh");
  net.run(net.time + POE_DELAY + 1); assert.equal(port(net, 1).status, "on"); assert.equal(up(net, 0), true);
});

test("validation: poe settings need a PoE switch port and sensible values; powerAdapter is for phones and access points", () => {
  const errors = s => validateSpec(s).errors.map(e => e.message).join("\n");
  const with_ = (poe, model = "S8-PoE") => errors(spec(["phone"], {model, sw: {poe}}));
  assert.equal(with_({[fa(1)]: {mode: "never"}, [fa(2)]: {mode: "static", max: 7000}}), "");
  assert.match(with_({[fa(1)]: {mode: "never"}}, "S8"), /no PoE/);
  assert.match(with_({"GigabitEthernet0/1": {mode: "never"}}), /does not supply power/);
  assert.match(with_({[fa(1)]: {mode: "on"}}), /auto, static or never/);
  assert.match(with_({[fa(1)]: {mode: "auto", max: 100}}), /4000 to 30000/);
  const t = spec(["phone"]); t.nodes[1].powerAdapter = "no"; assert.match(errors(t), /true or false/);
  const u = spec(["phone"]); u.nodes.push({name: "PC", kind: "host", model: "PC", powerAdapter: false}); assert.match(errors(u), /phones and access points/);
});

test("a settled network rebuilt from the same spec gives the same power decisions", () => {
  const s = spec(["phone", "ap", "ap", "ap", "ap", "phone"]);
  assert.deepEqual(build(s).power.describe("SW"), build(clone(s)).power.describe("SW"));
});

test("an err-disabled port stays down when its cable is plugged in again", () => {
  const net = Network.fromSpec({version: 1, nodes: [{name: "SW", kind: "switch"}, {name: "H", kind: "host", ifaces: {e: "10.0.0.1/24"}}], links: [["H:e", "SW:p1"]]});
  net._start(); net.run(5);
  net.node("SW").errdisable("p1", "psecure-violation");
  net.syncAdmin(new Set([0]), true); net.syncAdmin(new Set(), true); net.run(net.time + 5);
  assert.equal(net.links[0].up, false);
  net.node("SW").errdisableRecover("p1"); net.run(net.time + 5);
  assert.equal(net.links[0].up, true);
});
