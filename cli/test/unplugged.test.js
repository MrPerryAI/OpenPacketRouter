// Settings of a port that has no cable for now: they survive write memory, re-cabling and reload, in any order.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import * as ed from "../../studio/src/editor.js";
import {validateSpec} from "../../engine/src/spec.js";
import {runPracticeChecks} from "../src/checks.js";
import fs from "node:fs";

const start = () => ({version: 1, nodes: [{name: "SW1", kind: "switch"}, {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}],
  links: [["A:eth0", "SW1:p1"], ["B:eth0", "SW1:p2"]]});

/** A project as Studio keeps it: `spec` is edited by the editor, the device by its console. */
function project(spec) {
  const p = {spec};
  p.type = (...lines) => {
    const b = engineBackend(p.spec), s = createSession(b, "SW1");
    let out = "";
    for (const line of lines) { out = s.exec(line).output; assert.ok(!out.startsWith("%"), `${line}: ${out}`); }
    p.spec = b.spec();
    return out;
  };
  p.write = () => p.type("enable", "write memory");
  p.reload = () => { const b = engineBackend(p.spec); b.reload("SW1"); p.spec = b.spec(); assert.ok(validateSpec(p.spec).ok, validateSpec(p.spec).errors[0]?.message); };
  p.unplug = (port = "p2") => { p.spec = ed.removeLink(p.spec, p.spec.links.findIndex(l => l.includes(`SW1:${port}`))); assert.ok(validateSpec(p.spec).ok, validateSpec(p.spec).errors[0]?.message); };
  p.cable = (port = "p2", other = "B") => { p.spec = ed.addLink(p.spec, other, "SW1", "eth0", port); };
  p.running = (port = "p2") => new RegExp(`\\ninterface ${port}\\n([^!]*)!`).exec(p.type("enable", "show running-config"))?.[1] ?? "";
  return p;
}
const SET = ["enable", "configure terminal", "ip dhcp snooping", "interface p2", "description lab bench", "switchport mode access", "switchport port-security",
  "switchport port-security maximum 2", "storm-control broadcast rate 200kbit burst 4000", "ip dhcp snooping trust", "end"];
const orders = {
  "saved, unplugged, saved, cabled, reload": p => { p.write(); p.unplug(); p.write(); p.cable(); p.reload(); },
  "unplugged, saved, cabled, reload": p => { p.unplug(); p.write(); p.cable(); p.reload(); },
  "saved, unplugged, reload, cabled": p => { p.write(); p.unplug(); p.reload(); p.cable(); },
  "saved, unplugged, reload, cabled, reload": p => { p.write(); p.unplug(); p.reload(); p.cable(); p.reload(); },
  "saved, unplugged, saved, reload, cabled": p => { p.write(); p.unplug(); p.write(); p.reload(); p.cable(); },
  "unplugged, saved, reload, cabled": p => { p.unplug(); p.write(); p.reload(); p.cable(); },
  "saved, unplugged, cabled, reload": p => { p.write(); p.unplug(); p.cable(); p.reload(); },
};
for (const [name, steps] of Object.entries(orders)) test(`port settings stay: ${name}`, () => {
  const p = project(start());
  p.type(...SET);
  const before = p.running();
  assert.match(before, /maximum 2/);
  steps(p);
  assert.equal(p.running(), before);
});

const ROUTED = ["enable", "configure terminal", "ip routing", "interface p2", "no switchport", "ip address 10.9.0.1 255.255.255.0", "exit",
  "ip access-list extended p2", "permit ip any any", "exit", "ip route 172.16.0.0 255.255.0.0 10.9.0.2", "ip dhcp pool LAN", "network 10.20.0.0 255.255.255.0", "default-router 10.20.0.1", "end"];
const configured = p => p.type("enable", "show running-config");
for (const [name, steps] of Object.entries({
  "cabled again": p => { p.unplug(); p.cable(); },
  "saved, unplugged, reload, cabled": p => { p.write(); p.unplug(); p.reload(); p.cable(); },
  "unplugged, saved, cabled, reload": p => { p.unplug(); p.write(); p.cable(); p.reload(); },
})) test(`a routed port's addresses, routes and services stay: ${name}`, () => {
  const p = project(start());
  p.type(...ROUTED);
  const before = configured(p);
  for (const what of ["ip address 10.9.0.1", "ip route 172.16.0.0", "ip dhcp pool LAN", "ip access-list extended p2"]) assert.ok(before.includes(what), `${what}\n${before}`);
  steps(p);
  assert.equal(configured(p), before);
});

test("a further address goes and comes back with its cable", () => {
  for (const save of [false, true]) {
    const p = project(start());
    p.type(...ROUTED, "configure terminal", "interface p2", "ip address 10.9.7.1 255.255.255.0 secondary", "end");
    const before = configured(p);
    assert.match(before, /10\.9\.7\.1 255\.255\.255\.0 secondary/);
    if (save) p.write();
    p.unplug();
    if (save) p.reload();
    p.cable();
    assert.equal(configured(p), before);
  }
});

test("deleting a routed port leaves an access list and a pool that only share its name", () => {
  const p = project(start());
  p.type(...ROUTED.map(l => l.replace("ip dhcp pool LAN", "ip dhcp pool p2")));
  p.unplug();
  const out = configured(p);
  assert.match(out, /ip access-list extended p2/);
});

test("a check that a host is out of reach is not passed by a storm", () => {
  const spec = JSON.parse(fs.readFileSync(new URL("../../examples/loop-no-stp/spec.json", import.meta.url)));
  spec.checks = [{type: "ping", from: "PC1", to: "PC2", reach: false, text: "out of reach"}, {type: "ping", from: "PC1", to: "PC2", text: "reach"}];
  const results = runPracticeChecks(spec);
  for (const r of results) assert.ok(r.status === "no" && /loop/i.test(r.seen), JSON.stringify(r));
});

test("the settings of a port-channel stay after a reload: it is no port without a cable", () => {
  const p = project({version: 1, nodes: [{name: "SW1", kind: "switch", dhcpSnooping: {vlans: [1], trusted: ["Po1"]}, stp: {mode: "rstp", rootGuard: {Po1: true}}, channels: {Po1: {ports: ["p1", "p2"]}}, descriptions: {Po1: "uplink"}},
    {name: "SW2", kind: "switch", stp: {mode: "rstp"}, channels: {Po1: {ports: ["p1", "p2"]}}}], links: [["SW1:p1", "SW2:p1"], ["SW1:p2", "SW2:p2"]]});
  assert.ok(validateSpec(p.spec).ok, validateSpec(p.spec).errors[0]?.message);
  const before = configured(p);
  assert.match(before, /description uplink/);
  p.write(); p.reload();
  assert.equal(configured(p), before);
});
