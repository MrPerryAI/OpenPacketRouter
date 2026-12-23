// A trunk carries data of its native VLAN only if that VLAN is on the allowed list; control traffic still crosses.
import test from "node:test";
import assert from "node:assert/strict";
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
    const spec = pair({mode: "trunk", trunk: [10]}, 1, {cdp: true, lldp: true, stp: {mode}});
    spec.nodes[0].stp = {mode, priority: 4096, mac: "02:00:00:00:00:01"}; spec.nodes[1].stp = {mode, mac: "02:00:00:00:00:02"};
    const net = Network.fromSpec(spec); net.run(90);
    const tree = net.node("S2").stp.describe();
    assert.equal(tree.ports.t.role, "root", `${mode}: S2 still hears S1's spanning tree`);
    assert.equal(net.node("S2").cdp.neighbors().length, 1, mode);
    assert.equal(net.node("S2").lldp.neighbors().length, 1, mode);
    assert.equal(net.node("S2").macTable().filter(e => e.port === "t" && e.vlan === 1).length, 0, `${mode}: nothing is learned in a VLAN the port does not carry`);
  }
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
