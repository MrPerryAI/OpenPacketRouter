// A trunk carries data of its native VLAN only if that VLAN is on the allowed list; control traffic still crosses.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {Network, ping, validateSpec} from "../src/index.js";

const hosts = [{name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}];
const pair = (trunk, vlan = 1, extra = {}) => ({nodes: [
  {name: "S1", kind: "switch", vlans: {p1: {access: vlan}, t: trunk}, ...extra},
  {name: "S2", kind: "switch", vlans: {p1: {access: vlan}, t: trunk}, ...extra}, ...hosts],
  links: [["A:eth0", "S1:p1"], ["B:eth0", "S2:p1"], ["S1:t", "S2:t"]]});
const reaches = spec => ping(Network.fromSpec(spec), "A", "10.0.0.2", {timeout: 40}).ok;

for (const [what, trunk] of [["a trunk that negotiates", {mode: "trunk", trunk: [10]}], ["a fixed trunk", {trunk: [10], native: 1}], ["strictAllowed, as older files say", {trunk: [10], strictAllowed: true}]])
  test(`${what}: the native VLAN is not carried when it is not on the list`, () => assert.equal(reaches(pair(trunk)), false));

test("a native VLAN other than 1 follows the list too", () => {
  assert.equal(reaches(pair({trunk: [10], native: 5}, 5)), false);
  assert.equal(reaches(pair({trunk: [5, 10], native: 5}, 5)), true);
});

test("a native VLAN that is on the list crosses untagged, also when the trunk does not name it", () => {
  for (const trunk of [{trunk: [1, 10]}, {trunk: [1, 10], native: 1}, {mode: "trunk", trunk: [1, 10]}]) {
    const net = Network.fromSpec(pair(trunk)), tags = [], sw = net.node("S2"), receive = sw.receive.bind(sw);
    sw.receive = (p, f) => { if (p === "t" && f.type === "ipv4") tags.push(f.vlan); receive(p, f); };
    assert.equal(ping(net, "A", "10.0.0.2", {timeout: 40}).ok, true);
    assert.deepEqual([...new Set(tags)], [undefined], JSON.stringify(trunk));
  }
});

test("control traffic still crosses a trunk whose native VLAN is not on the list", () => {
  for (const mode of ["stp", "rstp", "pvst", "rapid-pvst"]) {
    const spec = pair({mode: "trunk", trunk: [10]}, 1, {cdp: true, lldp: true});
    spec.nodes[0].stp = {mode, priority: 4096, mac: "02:00:00:00:00:01"}; spec.nodes[1].stp = {mode, mac: "02:00:00:00:00:02"};
    const net = Network.fromSpec(spec); net.run(90);
    const tree = net.node("S2").stp.describe();
    if (mode.endsWith("pvst")) {   // one tree per VLAN: VLAN 1's does not use a trunk that does not carry VLAN 1, VLAN 10's does
      assert.equal(tree.vlans[1].ports.t, undefined, `${mode}: VLAN 1 has no spanning tree on the trunk`);
      assert.equal(tree.vlans[10].ports.t.role, "root", mode);
    } else assert.equal(tree.ports.t.role, "root", `${mode}: the one common tree still runs on the trunk`);
    assert.equal(net.node("S2").cdp.neighbors().length, 1, mode);
    assert.equal(net.node("S2").lldp.neighbors().length, 1, mode);
    assert.equal(net.node("S2").macTable().filter(e => e.port === "t" && e.vlan === 1).length, 0, `${mode}: nothing is learned in a VLAN the port does not carry`);
  }
});

for (const mode of ["pvst", "rapid-pvst"]) for (const bundled of [false, true])
  test(`${mode}: VLAN 1 is not blocked in favour of a ${bundled ? "port-channel" : "trunk"} that does not carry it`, () => {
    const up = bundled ? ["t1", "t3"] : ["t1"], name = bundled ? "Po1" : "t1";
    const node = (n, priority) => ({name: `S${n}`, kind: "switch", stp: {mode, priority, mac: `02:00:00:00:00:0${n}`},
      vlans: {p1: {access: 1}, t2: {access: 1}, [name]: {mode: "trunk", trunk: [10]}},
      ...(bundled ? {channels: {Po1: {ports: up, mode: "on"}}} : {}), ...(n === 2 ? {ifaces: {vlan1: "10.0.0.20/24"}} : {})});
    const net = Network.fromSpec({nodes: [node(1, 4096), node(2, 32768), ...hosts],
      links: [["A:eth0", "S1:p1"], ["B:eth0", "S2:p1"], ...up.map(p => [`S1:${p}`, `S2:${p}`]), ["S1:t2", "S2:t2"]]});
    net.run(90);
    assert.equal(net.node("S2").stp.describe().vlans[1].ports.t2.state, "forwarding");
    assert.equal(ping(net, "A", "10.0.0.2").ok, true);
    assert.equal(ping(net, "A", "10.0.0.20").ok, true);
  });

test("a management address on the native VLAN is out of reach until the VLAN is allowed", () => {
  for (const [list, ok] of [[[10], false], [[1, 10], true]]) {
    const spec = pair({mode: "trunk", trunk: list});
    spec.nodes[1].ifaces = {vlan1: "10.0.0.20/24"};
    assert.equal(ping(Network.fromSpec(spec), "A", "10.0.0.20", {timeout: 40}).ok, ok, `allowed ${list}`);
  }
});

test("a switch interface in a VLAN that only a native setting names is warned about", () => {
  const spec = pair({trunk: [10], native: 5}, 10); spec.nodes[1].ifaces = {vlan5: "10.0.5.1/24"};
  assert.match(JSON.stringify(validateSpec(spec).warnings), /no port carries VLAN 5/);
});

const NOTICE = /S2 port t: VLAN (\d+) is this trunk's native VLAN but is not on its allowed list, so data in VLAN \1 does not cross\./;
const notices = spec => validateSpec(spec).warnings.filter(w => w.onOpen);
const one = (trunk, extra) => { const s = pair(trunk); s.nodes[0].vlans = {p1: {access: 1}, t: {trunk: [1, 10]}}; Object.assign(s.nodes[1], extra); return s; };

test("a saved network that relied on the native VLAN crossing says so when it is opened", () => {
  for (const [trunk, extra] of [[{mode: "trunk", trunk: [10, 20]}, {vlans: {p1: {access: 10}, t: {mode: "trunk", trunk: [10, 20]}}, ifaces: {vlan1: "10.0.0.20/24"}}],
    [{trunk: [10], native: 99}, {vlans: {p1: {access: 99}, t: {trunk: [10], native: 99}}}],
    [{mode: "trunk", trunk: [10]}, {}]]) {
    const found = notices(one(trunk, extra));
    assert.equal(found.length, 1, JSON.stringify([trunk, extra]));
    assert.match(found[0].message, NOTICE); assert.equal(found[0].plain, true);
  }
});

test("no notice when the VLAN is unused, when nothing changed for the file, or in a lab with checks", () => {
  const unused = one({mode: "trunk", trunk: [10]}, {vlans: {p1: {access: 10}, t: {mode: "trunk", trunk: [10]}}});
  assert.deepEqual(notices(unused), []);
  for (const trunk of [{trunk: [10]}, {trunk: [10], strictAllowed: true}]) assert.deepEqual(notices(one(trunk, {})), [], JSON.stringify(trunk));   // never carried it
  const lab = one({mode: "trunk", trunk: [10]}, {}); lab.checks = [{type: "ping", from: "A", to: "10.0.0.2", text: "A reaches B"}];
  assert.ok(validateSpec(lab).ok, JSON.stringify(validateSpec(lab).errors));
  assert.deepEqual(notices(lab), []);
});

test("the speed warning for a port with no cable names the device and port", () => {
  const w = validateSpec({nodes: [{name: "R1", kind: "switch", ethernet: {p9: {speed: 100}}}], links: []}).warnings.find(x => /p9/.test(x.message));
  assert.equal(w.plain, true); assert.equal(w.message, "R1 port p9 has a speed or duplex setting but no cable.");
});

test("no shipped example or lab start file shows the notice", () => {
  const root = new URL("../../examples/", import.meta.url);
  for (const id of fs.readdirSync(root)) for (const file of ["spec.json", `${id}.opr`]) {
    const url = new URL(`${id}/${file}`, root);
    if (!fs.existsSync(url)) continue;
    const data = JSON.parse(fs.readFileSync(url, "utf8")), {checks, ...bare} = data.spec ?? data;   // also without the lab's checks
    assert.deepEqual(notices(bare).map(w => w.message), [], `${id}/${file}`);
  }
});
