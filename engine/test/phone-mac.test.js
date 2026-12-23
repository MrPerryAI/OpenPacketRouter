// A phone's MAC address is kept in the project (engine/src/phonemac.js): adding, renaming and removing devices never changes it,
// and a running network and a freshly built one agree. Projects saved by 0.9.0-beta keep the addresses that release gave them.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {Network, validateSpec, applySpec, pinPhoneMacs, newPhoneMac} from "../src/index.js";
import {bootSpec, captureStartup, factoryNode} from "../src/management.js";

const released = () => JSON.parse(fs.readFileSync(new URL("fixtures/phones-0.9.0-beta.json", import.meta.url), "utf8"));
const clone = o => JSON.parse(JSON.stringify(o));
const macs = (net, name) => ["FastEthernet0", "FastEthernet1"].map(p => net.node(name).ifaces[p].mac);
const node = (spec, name) => spec.nodes.find(n => n.name === name);
const build = spec => { assert.deepEqual(validateSpec(spec).errors, []); const net = Network.fromSpec(spec); net.run(1); return net; };
const everyMac = net => [...net.nodes.values()].flatMap(n => Object.values(n.ifaces).filter(i => !i.parent && i.mac).map(i => i.mac));
const live = (net, spec) => { const r = applySpec(net, clone(spec)); assert.equal(r.ok, true, r.reason); net.run(net.time + 1); };
const agree = (net, spec) => {
  const fresh = build(spec);
  for (const n of spec.nodes.filter(n => n.model === "IP-PHONE")) assert.deepEqual(macs(net, n.name), macs(fresh, n.name), n.name);
  for (const each of [net, fresh]) assert.equal(new Set(everyMac(each)).size, everyMac(each).length, "no address is used twice");
};
const phone = (spec, name) => ({name, kind: "host", model: "IP-PHONE", mac: newPhoneMac(name, spec.nodes)});

test("a project from 0.9.0-beta: its phones keep the released addresses, which are then stored", () => {
  const {project, macs: then} = released(), spec = pinPhoneMacs(project.spec);
  assert.deepEqual([node(spec, "PH1").mac, node(spec, "PH2").mac], [then.PH1[0], then.PH2[0]]);
  assert.equal(node(project.spec, "PH1").mac, undefined, "the file given in is not changed");
  for (const s of [project.spec, spec]) {
    const net = build(s);
    for (const n of ["PH1", "PH2"]) assert.deepEqual(macs(net, n), then[n]);
    net.run(60);
    assert.deepEqual(net.node("SW1").errdisabledPorts(), [], "sticky port security still accepts the phones");
    assert.ok(net.node("PH1").phoneStatus().ip, "and the phone has its address");
  }
});

test("stored addresses do not move when devices around the phone are removed or added", () => {
  const {project, macs: then} = released(), spec = pinPhoneMacs(project.spec);
  const net = build(spec);
  const without = clone(spec);
  without.nodes = without.nodes.filter(n => n.name !== "PC1");
  without.links = without.links.filter(l => !l.some(e => String(e).startsWith("PC1:")));
  live(net, without); agree(net, without);
  assert.deepEqual(macs(net, "PH1"), then.PH1);
  const more = clone(without);
  for (const name of ["A1", "A2", "A3"]) more.nodes.unshift({name, kind: "host", model: "PC", ifaces: {FastEthernet0: `10.0.9.${name[1]}/24`}});
  const fresh = build(more);
  assert.deepEqual(macs(fresh, "PH1"), then.PH1);
  assert.equal(new Set(everyMac(fresh)).size, everyMac(fresh).length, "other devices are not given a phone's address");
});

test("a phone added to a running network, then renamed, has the same address as after reopening", () => {
  const spec = pinPhoneMacs(released().project.spec), net = build(spec);
  const added = clone(spec); added.nodes.push(phone(added, "PH3"));
  live(net, added); agree(net, added);
  const before = macs(net, "PH1");
  const renamed = clone(added); node(renamed, "PH1").name = "Desk";
  renamed.links = renamed.links.map(([a, b, ...rest]) => [a.replace(/^PH1:/, "Desk:"), b.replace(/^PH1:/, "Desk:"), ...rest]);
  live(net, renamed); agree(net, renamed);
  assert.deepEqual(macs(net, "Desk"), before);
  // the freed name gets a new phone with its own address
  const again = clone(renamed); again.nodes.push(phone(again, "PH1"));
  assert.notEqual(node(again, "PH1").mac, node(again, "Desk").mac);
  live(net, again); agree(net, again);
});

test("an edit that leaves a phone's address out keeps it; a new phone without one gets one", () => {
  const spec = pinPhoneMacs(released().project.spec), edited = clone(spec);
  delete node(edited, "PH2").mac;
  edited.nodes.push({name: "PH9", kind: "host", model: "IP-PHONE"});
  const pinned = pinPhoneMacs(edited, spec);
  assert.equal(node(pinned, "PH2").mac, node(spec, "PH2").mac);
  assert.ok(node(pinned, "PH9").mac);
  build(pinned);
  assert.equal(pinPhoneMacs(pinned), pinned, "nothing to do");
});

test("a stored address is checked", () => {
  const base = pinPhoneMacs(released().project.spec);
  const problem = change => { const s = clone(base); change(s); return validateSpec(s).errors.map(e => e.message).join("; "); };
  assert.match(problem(s => { node(s, "PH1").mac = "0250.fefa.6a9c"; }), /PH1.*MAC address.*02:00:00:00:00:01/);
  assert.match(problem(s => { node(s, "PH1").mac = "01:00:5e:00:00:01"; }), /group address/);
  assert.match(problem(s => { node(s, "PH1").mac = "00:00:00:00:00:00"; }), /MAC address/);
  assert.match(problem(s => { node(s, "PH2").mac = node(s, "PH1").mac.toUpperCase(); }), /PH2.*already.*PH1/);
  const next = node(base, "PH1").mac.replace(/..$/, x => (parseInt(x, 16) + 1).toString(16).padStart(2, "0"));
  assert.match(problem(s => { node(s, "PH2").mac = next; }), /already.*PH1/, "the PC port's address counts too");
  assert.match(problem(s => { node(s, "PC1").mac = "02:00:00:00:00:99"; }), /only.*IP phone/);
});

test("restarting a phone keeps its address: with its configuration erased, and from one saved before addresses were stored", () => {
  const spec = pinPhoneMacs(released().project.spec), mac = node(spec, "PH1").mac;
  const erased = {node: factoryNode(node(spec, "PH1"), spec.links)};
  assert.equal(node(bootSpec(spec, "PH1", erased), "PH1").mac, mac);
  const old = captureStartup(spec, "PH1");
  delete old.node.mac;
  assert.equal(node(bootSpec(spec, "PH1", old), "PH1").mac, mac);
  const other = captureStartup(spec, "PH1");
  other.node.mac = "02:50:00:00:00:10";
  assert.equal(node(bootSpec(spec, "PH1", other), "PH1").mac, mac, "the address belongs to the phone, not to the saved configuration");
});

test("a phone without a stored address never takes one that another phone holds", () => {
  const spec = {version: 1, nodes: [{name: "PH1", kind: "host", model: "IP-PHONE"}, {name: "PH2", kind: "host", model: "IP-PHONE", mac: "02:00:00:00:00:01"}], links: []};
  agree(build(spec), spec);
  const pinned = pinPhoneMacs(spec);
  assert.equal(node(pinned, "PH2").mac, "02:00:00:00:00:01");
  agree(build(pinned), pinned);
});
