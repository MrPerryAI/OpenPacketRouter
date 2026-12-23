// Every port's MAC address is kept in the project (engine/src/macs.js): adding and removing devices and ports never changes it, and a
// project saved before this keeps the addresses it had.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {Network, validateSpec, applySpec, pinMacs} from "../src/index.js";
import {bootSpec, captureStartup, factoryNode, withFactoryDefaults} from "../src/management.js";
import {expandMacs} from "../src/macs.js";

const root = new URL("../../", import.meta.url);
const clone = o => JSON.parse(JSON.stringify(o));
const node = (spec, name) => spec.nodes.find(n => n.name === name);
const build = spec => { assert.deepEqual(validateSpec(spec).errors, []); return Network.fromSpec(spec); };
// every address of a network, by where it sits
const table = net => {
  const out = {};
  for (const [name, d] of net.nodes) {
    for (const i of Object.values(d.ifaces)) if (i.mac) out[`${name} ${i.name}`] = i.mac;
    if (d.stp) out[`${name} stp`] = d.stp.mac ?? d.stp.opts?.mac;
    if (d.l3) { out[`${name} bridge`] = d.l3mac; for (const i of Object.values(d.l3.ifaces)) out[`${name} l3 ${i.name}`] = i.mac; }
  }
  return out;
};
const sameKept = (then, now) => { for (const [k, v] of Object.entries(then)) if (k in now) assert.equal(now[k], v, k); };
const unique = net => {
  const all = [...net.nodes.values()].flatMap(d => Object.values(d.ifaces).filter(i => i.mac && !i.parent && !i.channel).map(i => i.ownMac ?? i.mac));
  assert.equal(new Set(all).size, all.length, "no address is used twice");
};
const lab = {
  version: 1,
  nodes: [
    {name: "PC0", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.9/24"}},
    {name: "R1", kind: "router", model: "R2", ifaces: {"GigabitEthernet0/0": "10.0.0.1/24", "GigabitEthernet0/0.10": "10.0.10.1/24"}},
    {name: "SW1", kind: "switch", model: "S24", stp: {mode: "pvst"}},
    {name: "PC1", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.2/24"}},
  ],
  links: [["PC0:FastEthernet0", "SW1:FastEthernet0/1"], ["R1:GigabitEthernet0/0", "SW1:FastEthernet0/2"], ["PC1:FastEthernet0", "SW1:FastEthernet0/3"]],
};
const without = (spec, name) => ({...spec, nodes: spec.nodes.filter(n => n.name !== name), links: spec.links.filter(l => !l.slice(0, 2).some(e => e.startsWith(name + ":")))});

const shipped = ["examples", "labs"].flatMap(dir => fs.readdirSync(new URL(dir + "/", root), {recursive: true})
  .filter(f => f.endsWith(".json")).map(f => `${dir}/${f}`)).filter(f => !f.includes("node_modules"));

test("every shipped example and lab has the same addresses once they are stored", () => {
  let seen = 0;
  for (const file of shipped) {
    const spec = JSON.parse(fs.readFileSync(new URL(file, root), "utf8"));
    if (!Array.isArray(spec.nodes) || !Array.isArray(spec.links) || !validateSpec(spec).ok) continue;
    seen++;
    const pinned = pinMacs(spec);
    assert.deepEqual(validateSpec(pinned).errors, [], file);
    assert.deepEqual(table(build(pinned)), table(build(spec)), file);
    assert.equal(pinMacs(pinned), pinned, `${file}: nothing left to store`);
  }
  assert.ok(seen > 50, `${seen} networks`);
});

test("removing an earlier device or adding one in front moves no address, and the file stays small", () => {
  const pinned = pinMacs(lab), then = table(build(pinned));
  assert.deepEqual(then, table(build(lab)));
  assert.ok(Object.keys(node(pinned, "SW1").macs).length <= 4, JSON.stringify(node(pinned, "SW1").macs));
  const fewer = without(pinned, "PC0");
  sameKept(then, table(build(fewer)));
  const more = {...fewer, nodes: [{name: "A1", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.50/24"}}, ...fewer.nodes]};
  const stored = pinMacs(more, fewer);
  sameKept(then, table(build(stored)));
  unique(build(stored));
  assert.equal(pinMacs(stored, stored), stored);
});

test("a new device, a new interface and a new cable port get addresses that then stay", () => {
  const base = pinMacs({...lab, nodes: lab.nodes.map(n => n.name === "SW1" ? {name: "SW1", kind: "switch"} : n),
    links: [["PC0:FastEthernet0", "SW1:p1"], ["R1:GigabitEthernet0/0", "SW1:p2"]]});
  const edited = clone(base);
  edited.links.push(["PC1:FastEthernet0", "SW1:p3"]);
  node(edited, "SW1").ifaces = {vlan1: "10.0.0.3/24"};
  node(edited, "SW1").stp = {};
  node(edited, "SW1").vlans = {};
  const next = pinMacs(edited, base), then = table(build(next));
  sameKept(table(build(base)), then);
  unique(build(next));
  // unplugging and renaming change nothing
  const unplugged = {...next, links: next.links.slice(0, 2)};
  assert.equal(pinMacs(unplugged, next), unplugged);
  const renamed = JSON.parse(JSON.stringify(next).replaceAll("SW1", "Core"));
  assert.deepEqual(table(build(renamed)), Object.fromEntries(Object.entries(then).map(([k, v]) => [k.replace("SW1", "Core"), v])));
});

test("a running network and a freshly built one agree after edits", () => {
  let spec = pinMacs(lab);
  const net = build(spec); net.run(1);
  const step = change => {
    const edited = clone(spec); change(edited);
    spec = pinMacs(edited, spec);
    const r = applySpec(net, clone(spec)); assert.equal(r.ok, true, r.reason); net.run(net.time + 1);
    const fresh = build(spec);
    for (const [name, d] of fresh.nodes) for (const i of Object.values(d.ifaces)) assert.equal(net.node(name).ifaces[i.name]?.mac, i.mac, `${name} ${i.name}`);
    for (const [name, d] of fresh.nodes) if (d.l3) for (const i of Object.values(d.l3.ifaces)) assert.equal(net.node(name).l3.ifaces[i.name]?.mac, i.mac, `${name} l3 ${i.name}`);
    unique(net);
  };
  step(s => { s.nodes.splice(0, 1); s.links.splice(0, 1); });
  step(s => { s.nodes.unshift({name: "A1", kind: "host", model: "PC", ifaces: {FastEthernet0: "10.0.0.50/24"}}); s.links.push(["A1:FastEthernet0", "SW1:FastEthernet0/4"]); });
  step(s => { Object.assign(node(s, "SW1"), {vlans: {}, ifaces: {vlan1: "10.0.0.3/24"}}); });
  step(s => { node(s, "SW1").ifaces["FastEthernet0/10"] = "10.0.20.1/24"; });
  step(s => { node(s, "R1").ifaces["GigabitEthernet0/1"] = "10.0.30.1/24"; });
});

test("addresses belong to the hardware: restart, erase and startup-config keep them", () => {
  const spec = pinMacs({...lab, nodes: lab.nodes.map(n => n.name === "SW1" ? {name: "SW1", kind: "switch", model: "S24"} : n)});
  const macs = node(spec, "SW1").macs;
  assert.ok(macs);
  assert.deepEqual(node(withFactoryDefaults(spec), "SW1").macs, macs);
  assert.ok(node(withFactoryDefaults(spec), "SW1").stp, "a switch straight out of the box still boots with its factory settings");
  assert.deepEqual(factoryNode(node(spec, "SW1"), spec.links).macs, macs);
  const saved = captureStartup(spec, "SW1");
  assert.equal(saved.node.macs, undefined, "the saved configuration does not repeat them");
  assert.deepEqual(node(bootSpec(spec, "SW1", saved), "SW1").macs, macs);
  const net = build(spec), then = table(net); net.run(1);
  net.reload("SW1");
  sameKept(then, table(net));
  net.reload("R1", {node: factoryNode(node(spec, "R1"), spec.links)});
  sameKept(then, table(net));
});

test("two devices cannot hold one address, and only addresses are accepted", () => {
  const spec = pinMacs(lab);
  const errors = change => { const s = clone(spec); change(s); return validateSpec(s).errors.map(e => e.message).join("\n"); };
  assert.match(errors(s => s.nodes.push({...clone(node(s, "PC1")), name: "PC9"})), /PC9.*already PC1's/);
  assert.match(errors(s => { node(s, "PC1").macs = {FastEthernet0: "01:00:00:00:00:01"}; }), /group address/);
  assert.match(errors(s => { node(s, "PC1").macs = {FastEthernet0: "nope"}; }), /MAC address/);
  assert.match(errors(s => { node(s, "PC1").macs = []; }), /macs/);
  assert.match(errors(s => { node(s, "PC1").macs = {"p9..1": "02:00:00:00:09:00"}; }), /macs/);
  assert.deepEqual([...expandMacs({"p1..3": "02:00:00:00:00:ff"})], [["p1", "02:00:00:00:00:ff"], ["p2", "02:00:00:00:01:00"], ["p3", "02:00:00:00:01:01"]]);
});

test("a radio keeps its address and the ones after it for its network names", () => {
  const spec = pinMacs({version: 1, nodes: [{name: "AP1", kind: "host", model: "LAP", ifaces: {Ethernet0: "dhcp"}}], links: []});
  const key = Object.keys(node(spec, "AP1").macs).find(k => k.startsWith("radio:"));
  assert.ok(key, JSON.stringify(node(spec, "AP1").macs));
  const base = node(spec, "AP1").macs[key], inside = base.slice(0, -2) + (parseInt(base.slice(-2), 16) + 3).toString(16).padStart(2, "0");
  const clash = {...spec, nodes: [...spec.nodes, {name: "PC1", kind: "host", model: "PC", macs: {FastEthernet0: inside}}]};
  assert.match(validateSpec(clash).errors.map(e => e.message).join("\n"), /already AP1's/);
});

test("each new device gets one block of consecutive addresses, so the file stays small, and blocks never overlap", () => {
  const empty = {version: 1, nodes: [], links: []};
  const spec = pinMacs({...empty, nodes: [{name: "SW1", kind: "switch", model: "S24"}, {name: "SW2", kind: "switch", model: "S24"}, {name: "PC1", kind: "host", model: "PC"}]}, empty);
  assert.deepEqual(node(spec, "SW1").macs, {":stp": "02:60:00:00:00:00", "FastEthernet0/1..24": "02:60:00:00:00:01", "GigabitEthernet0/1..2": "02:60:00:00:00:19"});
  assert.deepEqual(node(spec, "SW2").macs["FastEthernet0/1..24"], "02:60:00:00:01:01");
  assert.deepEqual(node(spec, "PC1").macs, {FastEthernet0: "02:60:00:00:02:00"});
  // a block filled by hand up to the next device's: the next port goes past every address in use
  const full = {...spec, nodes: spec.nodes.map(n => n.name === "PC1" ? {...n, macs: {FastEthernet0: "02:60:00:00:00:ff"}} : n.name === "SW1"
    ? {...n, macs: {"FastEthernet0/1..24": "02:60:00:00:00:e7"}} : n)};
  const grown = pinMacs(full, full);
  unique(build(grown));
  assert.deepEqual(validateSpec(grown).errors, []);
  // many more ports than one block holds
  const ports = Array.from({length: 300}, (_, i) => i + 1);
  const big = pinMacs({...spec, nodes: [...spec.nodes, {name: "BIG", kind: "switch"}, ...ports.map(i => ({name: `H${i}`, kind: "host", ifaces: {eth0: "dhcp"}}))],
    links: ports.map(i => [`H${i}:eth0`, `BIG:p${i}`])}, spec);
  assert.deepEqual(validateSpec(big).errors, []);
  unique(build(big));
});

// A device that replaces a deleted one is a stranger: an address this project has given out is never given out again.
const small = () => pinMacs({version: 1, nodes: [{name: "SW1", kind: "switch", model: "S24"}], links: []});
const added = (spec, n) => pinMacs({...spec, nodes: [...spec.nodes, n]}, spec);
const removed = (spec, name) => pinMacs({...spec, nodes: spec.nodes.filter(n => n.name !== name)}, spec);
const reopened = spec => pinMacs(clone(spec));
const pc = name => ({name, kind: "host", model: "PC"});
const addresses = (spec, name) => Object.values(node(spec, name).macs ?? {m: node(spec, name).mac});
const fresh = (spec, name, old) => { for (const mac of addresses(spec, name)) assert.ok(!old.includes(mac), `${name} got ${mac} again`); assert.deepEqual(validateSpec(spec).errors, []); };

test("a device that replaces the one added last gets an address of its own, also after save and reopen", () => {
  const first = added(small(), pc("PC1")), old = addresses(first, "PC1");
  const gone = removed(first, "PC1");
  fresh(added(gone, pc("PC2")), "PC2", old);
  fresh(added(gone, pc("PC1")), "PC1", old);
  fresh(added(reopened(gone), pc("PC1")), "PC1", old);
  const twice = added(gone, pc("PC1"));
  fresh(added(reopened(removed(twice, "PC1")), pc("PC1")), "PC1", [...old, ...addresses(twice, "PC1")]);
  assert.deepEqual(build(added(gone, pc("PC1"))).node("PC1").ifaces.FastEthernet0.mac, addresses(added(gone, pc("PC1")), "PC1")[0]);
});

test("undo does not free an address: the restored device keeps its own, and an undone device's is not given out", () => {
  const before = small(), after = added(before, pc("PC1")), old = addresses(after, "PC1");
  const undoneAdd = pinMacs(before, after);
  fresh(added(undoneAdd, pc("PC2")), "PC2", old);
  const undoneDelete = pinMacs(after, removed(after, "PC1"));
  assert.deepEqual(node(undoneDelete, "PC1").macs, node(after, "PC1").macs);
  assert.equal(undoneDelete.macsUsed, undefined, "nothing to remember while the device is there");
});

test("a replaced IP phone of the same name is a new phone", () => {
  const phone = {name: "PH1", kind: "host", model: "IP-PHONE"};
  const first = added(small(), phone), old = node(first, "PH1").mac;
  const again = added(reopened(removed(first, "PH1")), phone);
  assert.notEqual(node(again, "PH1").mac, old);
  assert.notEqual(node(added(removed(again, "PH1"), phone), "PH1").mac, old);
  assert.deepEqual(validateSpec(again).errors, []);
});

test("an older project keeps its addresses, and the list of used addresses is checked", () => {
  const spec = {version: 1, nodes: [{...pc("PC1")}, {...pc("PC2")}], links: []};
  const pinned = pinMacs(spec);
  assert.equal(pinned.macsUsed, undefined);
  assert.equal(addresses(removed(pinned, "PC2"), "PC1")[0], addresses(pinned, "PC1")[0]);
  assert.equal(validateSpec({...spec, macsUsed: ["nope"]}).errors[0]?.path, "$.macsUsed");
});

test("a replaced access point's radio does not take the old radio's addresses", () => {
  const ap = {name: "AP1", kind: "host", model: "LAP", ifaces: {Ethernet0: "dhcp"}};
  const first = added(small(), ap), old = addresses(first, "AP1");
  fresh(added(reopened(removed(first, "AP1")), ap), "AP1", old);
});
