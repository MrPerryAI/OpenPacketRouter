// Project files with entries that are not objects are refused with a message; a map or NAT may name a port that has no address yet.
import test from "node:test";
import assert from "node:assert/strict";
import {validateSpec} from "../src/index.js";

const router = extra => ({version: 1, nodes: [{name: "R1", kind: "router", model: "R2", ifaces: {"GigabitEthernet0/1": "203.0.113.1/30"}, ...extra}], links: []});

test("null or non-object entries are refused", () => {
  for (const crypto of [{isakmp: null}, {ikev2: null}, {ikev2: {proposals: {P: null}}}, {ikev2: {policies: {P: null}}}, {ikev2: {profiles: {P: null}}}, {ikev2: {keyrings: {K: {x: null}}}},
    {ikev2: {keyrings: {K: null}}}, {profiles: {P: null}}, {transformSets: {T: null}}, {maps: {M: {"10": null}}}, {isakmp: {policies: {"10": null}}}, {profiles: {P: 3}}]) {
    const v = validateSpec(router({crypto}));
    assert.equal(v.ok, false, JSON.stringify(crypto));
    assert.match(v.errors[0].message, /object/, JSON.stringify(crypto));
  }
});

test("a crypto map and NAT may sit on a port that has no address yet", () => {
  const v = validateSpec(router({crypto: {bind: {"GigabitEthernet0/0": "VPN"}}, nat: {inside: ["GigabitEthernet0/0"], outside: ["GigabitEthernet0/1"]}}));
  assert.ok(v.ok, JSON.stringify(v.errors));
  assert.equal(validateSpec(router({crypto: {bind: {eth9: "VPN"}}})).ok, false);
  assert.equal(validateSpec(router({nat: {inside: ["eth9"], outside: []}})).ok, false);
});
