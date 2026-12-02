// The generic err-disable mechanism (Switch.errdisable) and port security's static/sticky addresses and on/off switch.
import test from "node:test";
import assert from "node:assert/strict";
import {Network, ping, validateSpec} from "../src/index.js";

function build(portSecurity, errdisable) {
  const net = new Network();
  net.addSwitch("SW1", {portSecurity: {p1: portSecurity}, errdisable}); net.addSwitch("HUB");
  for (const [h, i] of [["A", 1], ["B", 2], ["C", 3]]) net.addHost(h, {ifaces: {eth0: `10.0.0.${i}/24`}});
  net.link("A:eth0", "HUB:p1"); net.link("B:eth0", "HUB:p2"); net.link("HUB:p3", "SW1:p1"); net.link("C:eth0", "SW1:p2");
  return net;
}

test("enabled: false keeps the entry but limits nothing", () => {
  const net = build({max: 1, violation: "shutdown", enabled: false});
  assert.equal(net.node("SW1").portSecurity().length, 0);
  assert.equal(ping(net, "A", "10.0.0.3").ok, true); assert.equal(ping(net, "B", "10.0.0.3").ok, true);
});

test("a static address is secured from the start and counts toward the maximum", () => {
  const net = build({max: 1, violation: "restrict", addresses: ["02:00:00:00:00:99"]});
  assert.equal(ping(net, "A", "10.0.0.3", {timeout: 2}).ok, false, "the only slot belongs to another address");
  const [p] = net.node("SW1").portSecurity();
  assert.deepEqual(p.configured, ["02:00:00:00:00:99"]); assert.ok(p.violations >= 1);
});

test("sticky learning keeps learned addresses apart from dynamic ones", () => {
  const net = build({max: 2, violation: "restrict", sticky: true});
  ping(net, "A", "10.0.0.3");
  const [p] = net.node("SW1").portSecurity();
  assert.equal(p.sticky.length, 1); assert.equal(p.stickyOn, true);
  const plain = build({max: 2, violation: "restrict"}); ping(plain, "A", "10.0.0.3");
  assert.equal(plain.node("SW1").portSecurity()[0].sticky.length, 0);
});

test("err-disable is generic: cause, timer recovery with the configured interval, manual recovery", () => {
  const net = build({max: 1, violation: "shutdown"}, {recovery: ["psecure-violation"], interval: 60});
  const sw = net.node("SW1");
  ping(net, "A", "10.0.0.3"); ping(net, "B", "10.0.0.3", {timeout: 2});
  const [e] = sw.errdisabledPorts();
  assert.equal(e.port, "p1"); assert.equal(e.cause, "psecure-violation"); assert.ok(e.recoversIn > 0 && e.recoversIn <= 60);
  net.run(net.time + 30); assert.equal(sw.errdisabledPorts().length, 1);
  net.run(net.time + 40); assert.equal(sw.errdisabledPorts().length, 0, "the timer brought the port back");
  assert.equal(sw.portSecurity()[0].secured.length, 0, "dynamic addresses were forgotten");
  assert.equal(ping(net, "B", "10.0.0.3").ok, true);
  // a cause that is not listed never recovers by itself, but the administrator can
  const manual = build({max: 1, violation: "shutdown"}); const m = manual.node("SW1");
  ping(manual, "A", "10.0.0.3"); ping(manual, "B", "10.0.0.3", {timeout: 2});
  manual.run(manual.time + 1000); assert.equal(m.errdisabledPorts()[0].recoversIn, null);
  assert.equal(m.errdisableRecover("p1"), true); assert.equal(m.errdisabledPorts().length, 0);
  assert.equal(m.errdisableRecover("p1"), false);
});

test("errdisable and the new port-security keys are validated", () => {
  const spec = {version: 1, nodes: [{name: "S", kind: "switch", errdisable: {recovery: ["bogus"], interval: 5}, portSecurity: {p1: {max: 1, addresses: ["02:00:00:00:00:01", "02:00:00:00:00:02"], stickyAddresses: ["02:00:00:00:00:03"], enabled: "yes"}}}, {name: "H", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}], links: [["H:eth0", "S:p1"]]};
  const text = JSON.stringify(validateSpec(spec));
  for (const needle of ["errdisable.recovery", "errdisable.interval", "enabled is true or false", "stickyAddresses needs", "max is 1"]) assert.ok(text.includes(needle), needle + " missing: " + text);
});
