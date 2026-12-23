// Findings of the review of layer 3 switches: saved lab work, practice checks, layer 2 models.
import test from "node:test";
import assert from "node:assert/strict";
import {loadDefs, freshBackend, applyConfig, answerLines} from "../../tools/ccna-labs/lib.mjs";
import {runPracticeChecks} from "../src/checks.js";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {validateSpec, ping} from "../../engine/src/index.js";

const defs = await loadDefs();
const answered = (def, answer = def.answer) => {
  const backend = freshBackend(def);
  backend.recable?.();   // the cables a lab has the student change
  applyConfig(answer, backend);
  if (def.finish) applyConfig(def.finish, backend);
  return backend;
};

test("no lab, saved after its answer, reopens with a warning", () => {
  const warned = [];
  for (const def of defs) for (const w of validateSpec(answered(def).exportSpec()).warnings) warned.push(`${def.id}: ${w.message}`);
  assert.deepEqual(warned, []);
});

test("srwe-20: tracking the wrong port, or with a decrement too small to hand over, is not done", () => {
  const def = defs.find(d => d.id === "srwe-20-layer3-switch-gateways");
  const layout = def.layout && Object.fromEntries(Object.entries(def.layout).map(([n, p]) => [n, {x: p.x / 4, y: p.y / 4}]));
  for (const [from, to] of [[/track g\S*1\/0\/24/i, "track g1/0/1"], [/ decrement \d+/, ""]]) {
    const wrong = answerLines(def.answer.D1).map(l => /^standby \d+ track/.test(l) ? l.replace(from, to) : l);
    assert.ok(wrong.join("\n") !== answerLines(def.answer.D1).join("\n"), `${to}: the answer was changed`);
    const results = runPracticeChecks(answered(def, {...def.answer, D1: wrong.join("\n")}).exportSpec(), {layout});
    assert.ok(results.some(r => r.status !== "done"), `"${to || "no decrement"}" passes`);
  }
});

const s24 = () => ({version: 1, nodes: [{name: "SW", kind: "switch", model: "S24"}, {name: "A", kind: "host", model: "PC"}, {name: "B", kind: "host", model: "PC"}],
  links: [["A:FastEthernet0", "SW:FastEthernet0/1"], ["B:FastEthernet0", "SW:FastEthernet0/2"]]});
const type = (b, device, lines) => { const s = createSession(b, device, {mode: "priv"}); return lines.map(l => s.exec(l).output); };

test("a layer 2 switch refuses routing commands and does not route between its VLAN interfaces", () => {
  const b = engineBackend(s24());
  const out = type(b, "SW", ["configure terminal", "ip routing", "ip route 10.9.0.0 255.255.255.0 10.0.10.2", "interface FastEthernet0/3", "no switchport"]);
  for (const o of [out[1], out[2], out[4]]) assert.match(o, /layer 2 only/);
  type(b, "SW", ["configure terminal", "vlan 10", "exit", "vlan 20", "exit", "interface FastEthernet0/1", "switchport mode access", "switchport access vlan 10", "exit",
    "interface FastEthernet0/2", "switchport mode access", "switchport access vlan 20", "exit",
    "interface vlan 10", "ip address 10.0.10.1 255.255.255.0", "no shutdown", "exit", "interface vlan 20", "ip address 10.0.20.1 255.255.255.0", "no shutdown", "end"]);
  for (const [pc, net] of [["A", 10], ["B", 20]]) type(b, pc, ["configure terminal", "interface FastEthernet0", `ip address 10.0.${net}.2 255.255.255.0`, "exit", `ip default-gateway 10.0.${net}.1`, "end"]);
  b.advance(60);
  assert.match(type(b, "A", ["ping 10.0.10.1"])[0], /[1-9]\d* answered/, "its own address answers");
  assert.match(type(b, "A", ["ping 10.0.20.2"])[0], /0 answered/);
});

test("no switchport on an 802.1X port says to remove the 802.1X settings", () => {
  const b = engineBackend({version: 1, nodes: [{name: "SW", kind: "switch", model: "L3-24"}], links: []});
  const out = type(b, "SW", ["configure terminal", "interface GigabitEthernet1/0/1", "switchport mode access", "dot1x pae authenticator", "authentication port-control auto", "no switchport"]);
  assert.match(out.at(-1), /remove its 802\.1X settings/);
});

test("a layer 2 switch shows its default gateway as a line it accepts, so a saved configuration brings it back", () => {
  const spec = () => ({version: 1, nodes: [{name: "S", kind: "switch", model: "S24", ifaces: {vlan1: "10.0.0.2/24"}}], links: []});
  const from = engineBackend(spec()), a = createSession(from, "S", {mode: "priv"});
  a.exec("configure terminal"); assert.equal(a.exec("ip default-gateway 10.0.0.1").output, ""); a.exec("end");
  const shown = a.exec("show running-config").output;
  assert.match(shown, /^ip default-gateway 10\.0\.0\.1$/m);
  assert.doesNotMatch(shown, /^ip route /m);
  const to = engineBackend(spec()), b = createSession(to, "S", {mode: "priv"});
  b.exec("configure terminal");
  assert.equal(b.exec(shown.split("\n").find(line => /10\.0\.0\.1$/.test(line))).output, "");
  b.exec("end");
  assert.equal(b.exec("show running-config").output, shown);
  // an older project wrote the same thing as a route
  const old = spec(); old.nodes[0].routes = [["0.0.0.0/0", "10.0.0.1"]];
  assert.match(createSession(engineBackend(old), "S", {mode: "priv"}).exec("show running-config").output, /^ip default-gateway 10\.0\.0\.1$/m);
});

test("a layer 2 switch takes back the IPv6 default route it shows, and no other route", () => {
  const spec = {version: 1, nodes: [{name: "S", kind: "switch", model: "S24", ifaces: {vlan1: "10.0.0.2/24"}, ifaces6: {vlan1: "2001:db8::2/64"}}], links: []};
  const a = createSession(engineBackend(spec), "S", {mode: "priv"});
  a.exec("configure terminal");
  assert.equal(a.exec("ipv6 route ::/0 2001:db8::1").output, "");
  assert.match(a.exec("ipv6 route 2001:db8:9::/64 2001:db8::1").output, /works at layer 2 only/);
  a.exec("end");
  assert.match(a.exec("show running-config").output, /^ipv6 route ::\/0 2001:db8::1$/m);
  assert.doesNotMatch(a.exec("show running-config").output, /2001:db8:9::/);
});

test("a practice check for the gateway of a layer 2 switch passes however it is written", () => {
  for (const line of ["ip default-gateway 10.0.0.1", "ip route 0.0.0.0 0.0.0.0 10.0.0.1"]) for (const model of ["S24", "L3-24", undefined]) {
    const spec = {version: 1, nodes: [{name: "S", kind: "switch", ...(model ? {model} : {vlans: {p1: {access: 1}}}), ifaces: {vlan1: "10.0.0.2/24"}, gw: "10.0.0.1"}, {name: "PC", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}], links: [["PC:eth0", `S:${model === "S24" ? "FastEthernet0/1" : model ? "GigabitEthernet1/0/1" : "p1"}`]], checks: [{type: "config", text: "S has a gateway", device: "S", line}]};
    assert.equal(runPracticeChecks(spec, {})[0].status, "done", `${model}: ${line}`);
  }
});
