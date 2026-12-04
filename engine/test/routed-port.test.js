// Routed ports on a Layer 3 switch (`no switchport`): a physical port with an address, outside the bridge. validate/intervlan (routed) compares it with Linux.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {runActions, validateSpec, Network} from "../src/index.js";

const lab = () => JSON.parse(fs.readFileSync(new URL("../../validate/intervlan/routed.json", import.meta.url)));
const actions = () => JSON.parse(fs.readFileSync(new URL("../../validate/intervlan/routed.actions.json", import.meta.url)));

test("the routed-port lab validates and routes between routed ports and an SVI", () => {
  const v = validateSpec(lab(), actions()); assert.ok(v.ok, JSON.stringify(v.errors)); assert.deepEqual(v.warnings, []);
  const res = runActions(lab(), actions());
  assert.deepEqual(res.map(r => r.result.ok ?? r.result.reached), [true, true, true, true, true, true, false]);
  assert.equal(res[0].frames["A:eth0>SW:p1"], 2); assert.equal(res[0].frames["SW:p2>B:eth0"], 2);   // ARP + echo each way, nothing leaks to the bridge ports
  assert.equal(res[0].frames["SW:p3>C:eth0"], undefined);
});

test("a routed port is not a bridge port: it takes no part in learning or flooding", () => {
  const net = Network.fromSpec(lab()); const sw = net.node("SW");
  assert.deepEqual(sw.bridgePorts().sort(), ["p3", "p4"]);
  assert.ok(sw.routed.has("p1") && sw.l3.ifaces.p1.routedOf === sw);
});

test("ip routing off stops forwarding between routed ports; the ports still answer for themselves", () => {
  const s = lab(); s.nodes.find(n => n.name === "SW").ipRouting = false;
  const res = runActions(s, [{do: "ping", src: "A", dst: "10.0.2.10"}, {do: "ping", src: "A", dst: "10.0.1.1"}]);
  assert.equal(res[0].result.ok, false); assert.equal(res[1].result.ok, true);
});

test("a shut routed port (listed in blocked) goes down and its connected route goes with it", () => {
  const s = lab(); s.nodes.find(n => n.name === "SW").blocked = ["p2"];
  assert.equal(runActions(s, [{do: "ping", src: "A", dst: "10.0.2.10"}])[0].result.ok, false);
});

test("an access list bound to a routed port filters what the switch routes", () => {
  const s = lab(); s.nodes.find(n => n.name === "SW").acl = {lists: {NO: [{action: "deny", proto: "icmp"}, {action: "permit"}]}, bind: {p1: {in: "NO"}}};
  const v = validateSpec(s); assert.ok(v.ok, JSON.stringify(v.errors));
  const res = runActions(s, [{do: "ping", src: "A", dst: "10.0.2.10"}]);
  assert.equal(res[0].result.error, "administratively prohibited");
  assert.equal(res[0].aclCounters.SW.NO[0].matches, 1);
});

test("a routed port cannot also be switched: vlans, channel and missing cable are errors", () => {
  let s = lab(); s.nodes.find(n => n.name === "SW").vlans.p1 = {access: 10};
  assert.ok(validateSpec(s).errors.some(e => /routed port.*vlans/.test(e.message)));
  s = lab(); Object.assign(s.nodes.find(n => n.name === "SW"), {channels: {Po1: {ports: ["p1", "p2"]}}});
  assert.ok(validateSpec(s).errors.some(e => /routed port.*channel/.test(e.message)));
  s = lab(); s.nodes.find(n => n.name === "SW").ifaces.p9 = "10.9.0.1/24";
  assert.ok(validateSpec(s).errors.some(e => /needs a cable/.test(e.message)));
});
