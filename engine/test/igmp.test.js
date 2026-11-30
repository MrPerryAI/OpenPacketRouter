import test from "node:test";
import assert from "node:assert/strict";
import {Network, validateSpec, runActions} from "../src/index.js";

const PIN = {queryResponseInterval: 1, startupQueryCount: 1, startupQueryInterval: 1, queryInterval: 3600, membershipInterval: 3600, querierInterval: 3600, lastMemberInterval: 1, lastMemberCount: 1};
const spec = {nodes: [
  ...["A", "B", "C"].map((n, i) => ({name: n, kind: "host", ifaces: {eth0: `10.0.0.${i + 1}/24`}})),
  {name: "S", kind: "switch", igmp: PIN}, {name: "Q", kind: "switch", igmp: {querier: true, ...PIN}}],
  links: [["A:eth0", "S:pa"], ["B:eth0", "S:pb"], ["C:eth0", "S:pc"], ["S:pq", "Q:q0"]]};
const run = a => runActions(spec, a);
const G = "239.1.1.1", data = {do: "multicast", src: "A", group: G, port: 9000, count: 3};

test("igmp: with no members, multicast data goes to the router port only", () => {
  const r = run([{do: "wait", seconds: 3}, data]);
  assert.deepEqual(r[1].frames, {"A:eth0>S:pa": 3, "S:pq>Q:q0": 3});
});
test("igmp: a join sends two reports to the router port, then data reaches the member and the router port, not other hosts", () => {
  const r = run([{do: "wait", seconds: 3}, {do: "igmpJoin", src: "B", group: G}, {do: "wait", seconds: 1}, {do: "igmpSnooping", switch: "S"}, data]);
  assert.deepEqual(r[1].frames, {"B:eth0>S:pb": 2, "S:pq>Q:q0": 2});
  assert.deepEqual(r[3].result.groups, {[G]: ["pb"]}); assert.deepEqual(r[3].result.routers, ["pq"]);
  assert.deepEqual(r[4].frames, {"A:eth0>S:pa": 3, "S:pb>B:eth0": 3, "S:pq>Q:q0": 3});
});
test("igmp: a leave is flooded, the querier asks for the group, and the entry goes a second later", () => {
  const r = run([{do: "wait", seconds: 3}, {do: "igmpJoin", src: "B", group: G}, {do: "wait", seconds: 1}, {do: "igmpLeave", src: "B", group: G}, {do: "wait", seconds: 3}, {do: "igmpSnooping", switch: "S"}, data]);
  assert.deepEqual(r[3].frames, {"B:eth0>S:pb": 1, "S:pa>A:eth0": 2, "S:pb>B:eth0": 1, "S:pc>C:eth0": 2, "S:pq>Q:q0": 1, "Q:q0>S:pq": 1});
  assert.deepEqual(r[5].result.groups, {});
  assert.deepEqual(r[6].frames, {"A:eth0>S:pa": 3, "S:pq>Q:q0": 3});
});
test("igmp: without a querier everything is flooded", () => {
  const s = {...spec, nodes: spec.nodes.map(n => n.name === "Q" ? {...n, igmp: {...n.igmp, querier: false}} : n)};
  const r = runActions(s, [{do: "wait", seconds: 3}, data]);
  assert.deepEqual(r[1].frames, {"A:eth0>S:pa": 3, "S:pb>B:eth0": 3, "S:pc>C:eth0": 3, "S:pq>Q:q0": 3});
});
test("igmp: a member answers a general query with one report to the group; a host that left does not", () => {
  const s = {...spec, nodes: spec.nodes.map(n => n.name === "Q" ? {...n, igmp: {...n.igmp, startupQueryCount: 2, startupQueryInterval: 5}} : n)};
  const r = runActions(s, [{do: "wait", seconds: 3}, {do: "igmpJoin", src: "B", group: G}, {do: "wait", seconds: 1}, {do: "wait", seconds: 2.5}, {do: "igmpLeave", src: "B", group: G}, {do: "wait", seconds: 1}]);
  // the second general query comes at 5 s (Q starts at 0): the query goes to every port, B answers once, the report goes to the router port only
  assert.equal(r[3].frames["Q:q0>S:pq"], 1); assert.equal(r[3].frames["S:pb>B:eth0"], 1); assert.equal(r[3].frames["B:eth0>S:pb"], 1); assert.equal(r[3].frames["S:pc>C:eth0"], 1);
});
test("igmp: spec validation", () => {
  const bad = (igmp, extra = {}) => validateSpec({nodes: [{name: "S", kind: "switch", igmp, ...extra}], links: []});
  assert.equal(bad({querier: true}).ok, true);
  assert.equal(bad({querier: "yes"}).ok, false);
  assert.equal(bad({bogus: 1}).ok, false);
  assert.equal(bad({queryInterval: -1}).ok, false);
  assert.equal(bad({}, {vlans: {p1: {access: 10}}}).ok, false);
  assert.throws(() => run([{do: "igmpJoin", src: "B", group: "10.0.0.9"}]), /not a multicast group/);
});
