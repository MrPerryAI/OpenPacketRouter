// Small items: the RADIUS account level in show running-config, a recursive IPv6 next hop, and static PoE power on a full budget.
import test from "node:test";
import assert from "node:assert/strict";
import {engineBackend} from "../src/backends/engine.js";
import {createSession} from "../src/session.js";

const enter = (s, lines) => { for (const l of lines) { const out = s.exec(l).output; assert.doesNotMatch(out, /^%|\n%/, `${l}: ${out}`); } };
const config = s => s.exec("show running-config").output;

test("show running-config keeps the level of a RADIUS account, and a reopened project has it", () => {
  const b = engineBackend({version: 1, nodes: [{name: "S", kind: "server", ifaces: {eth0: "10.0.0.1/24"}}], links: []});
  const s = createSession(b, "S", {mode: "priv"});
  enter(s, ["configure terminal", "radius server", "radius user net password serverpass", "radius user net privilege 15", "end"]);
  assert.match(config(s), /^radius user net privilege 15$/m);
  const again = createSession(engineBackend(b.exportSpec()), "S", {mode: "priv"});
  assert.match(config(again), /^radius user net privilege 15$/m);
});

const chain = () => ({version: 1, nodes: [
  {name: "R1", kind: "router", ifaces: {eth0: "10.0.12.1/24"}, ifaces6: {eth0: "2001:db8:12::1/64"}},
  {name: "R2", kind: "router", ifaces: {eth0: "10.0.12.2/24", eth1: "10.0.2.1/24"}, ifaces6: {eth0: "2001:db8:12::2/64", eth1: "2001:db8:2::1/64"}, routes6: [["::/0", "2001:db8:12::1"]]},
  {name: "H", kind: "host", ifaces: {eth0: "10.0.2.2/24"}, ifaces6: {eth0: "2001:db8:2::2/64"}, gw6: "2001:db8:2::1"},
], links: [["R1:eth0", "R2:eth0"], ["R2:eth1", "H:eth0"]]});

test("an IPv6 static route may name a next hop that another route reaches", () => {
  const b = engineBackend(chain()), s = createSession(b, "R1", {mode: "priv"});
  enter(s, ["configure terminal", "ipv6 route 2001:db8:2::/64 2001:db8:99::2", "end"]);
  assert.doesNotMatch(s.exec("show ipv6 route").output, /S\s+2001:db8:2::\/64 via 2001:db8:99::2, out/, "nothing reaches the next hop yet");
  assert.doesNotMatch(s.exec("ping 2001:db8:2::2").output, /100% success/);
  enter(s, ["configure terminal", "ipv6 route 2001:db8:99::/64 2001:db8:12::2", "end"]);
  assert.match(s.exec("show ipv6 route").output, /2001:db8:2::\/64 via 2001:db8:99::2, out eth0/);
  assert.match(s.exec("ping 2001:db8:2::2").output, /100% success/);
  const reopened = createSession(engineBackend(b.exportSpec()), "R1", {mode: "priv"});
  assert.match(reopened.exec("ping 2001:db8:2::2").output, /100% success/);
  enter(s, ["configure terminal", "no ipv6 route 2001:db8:99::/64", "end"]);
  assert.doesNotMatch(s.exec("ping 2001:db8:2::2").output, /100% success/);
});

test("two routes that only point at each other carry nothing", () => {
  const s = createSession(engineBackend(chain()), "R1", {mode: "priv"});
  enter(s, ["configure terminal", "ipv6 route 2001:db8:a::/64 2001:db8:b::1", "ipv6 route 2001:db8:b::/64 2001:db8:a::1", "end"]);
  assert.doesNotMatch(s.exec("ping 2001:db8:a::5").output, /100% success/);
});

test("a host still needs its next hop on one of its own networks", () => {
  const s = createSession(engineBackend(chain()), "H", {mode: "priv"});
  s.exec("configure terminal");
  assert.match(s.exec("ipv6 route 2001:db8:7::/64 2001:db8:99::2").output, /not on any of its IPv6 prefixes/);
});

test("static PoE power that does not fit the budget says so at once, and show gives the same reason", () => {
  const b = engineBackend({version: 1, nodes: [{name: "SW", kind: "switch", model: "S24-PoE"}], links: []});
  const s = createSession(b, "SW", {mode: "priv"}), static_ = n => [`interface FastEthernet0/${n}`, "power inline static"];
  enter(s, ["configure terminal", ...[...Array(12)].flatMap((_, n) => static_(n + 1)), "interface FastEthernet0/13"]);
  assert.equal(s.exec("power inline static").output, "Fa0/13 gets no power: the power budget has 10.0 W left and static power needs 30.0 W.");
  assert.equal(s.exec("power inline static max 10000").output, "", "what is left still fits");
  assert.equal(s.exec("interface FastEthernet0/1").output, "");
  assert.equal(s.exec("power inline static max 15400").output, "", "asking for less never needs more");
  enter(s, ["interface range fa0/14 - 15", "power inline auto"]);
  assert.match(s.exec("power inline static").output, /^Fa0\/15 gets no power/m, "14.6 W was freed, so only the second port of the range does not fit");
  enter(s, ["end"]);
  assert.match(s.exec("show power inline fa0/15").output, /Fa0\/15: not enough left in the power budget/);
});
