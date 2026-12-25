// `mac address-table static`: a fixed entry, shown as STATIC, that never ages or moves.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {linuxCommands} from "../src/backends/linux.js";
import {uciNotRendered} from "../src/backends/openwrt.js";

const net = () => engineBackend({nodes: [{name: "S", kind: "switch"}, {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}],
  links: [["A:eth0", "S:p1"], ["B:eth0", "S:p2"]]});
const line = "mac address-table static 02:00:00:00:00:99 vlan 1 interface p2";

test("a static entry stays through aging, clearing and frames from another port", () => {
  const b = net(), sw = createSession(b, "S", {mode: "config"}), priv = createSession(b, "S", {mode: "priv"});
  const rows = () => priv.exec("show mac address-table | json").json;
  assert.equal(sw.exec(line).output, "");
  const mac = b.state("A").interfaces.find(i => i.name === "eth0").mac;
  assert.equal(sw.exec(`mac address-table static ${mac} vlan 1 interface p2`).output, "");   // A's own address, fixed to the wrong port
  createSession(b, "A", {mode: "priv"}).exec("ping 10.0.0.2");
  assert.deepEqual(rows().filter(r => r.mac === mac).map(r => [r.port, r.static]), [["p2", true]]);
  b.advance(1000);
  priv.exec("clear mac address-table dynamic");
  assert.equal(rows().filter(r => r.static).length, 2);
  assert.match(priv.exec("show mac address-table").output, /02:00:00:00:00:99\s+p2\s+STATIC/i);
  assert.doesNotMatch(priv.exec("show mac address-table dynamic").output, /STATIC/);
});

test("running configuration, saved project, paste back and removal", () => {
  const b = net(), sw = createSession(b, "S", {mode: "config"}), priv = createSession(b, "S", {mode: "priv"});
  sw.exec(line);
  assert.ok(priv.exec("show running-config").output.includes(line));
  const saved = engineBackend(JSON.parse(JSON.stringify(b.spec())));
  assert.ok(createSession(saved, "S", {mode: "priv"}).exec("show running-config").output.includes(line));
  assert.ok(linuxCommands(b.getConfig("S"), {kind: "switch", ports: b.ports("S")}).includes("bridge fdb replace 02:00:00:00:00:99 dev p2 master static sticky"));
  assert.ok(uciNotRendered(b.getConfig("S"), {kind: "switch", ports: b.ports("S")}).some(x => /fixed MAC/.test(x.what)));
  assert.equal(sw.exec(`no ${line}`).output, "");
  assert.equal(b.spec().nodes[0].staticMacs, undefined);
  assert.equal(createSession(b, "S", {mode: "priv"}).exec("show mac address-table | json").json.filter(r => r.static).length, 0);
});

const bundle = () => engineBackend({nodes: [{name: "S", kind: "switch"}, {name: "T", kind: "switch"}], links: [["S:p1", "T:p1"], ["S:p2", "T:p2"]]});
const po = "mac address-table static 02:00:00:00:00:95 vlan 1 interface Po1";
const channel = b => {
  const s = createSession(b, "S", {mode: "config"});
  for (const l of ["interface p1", "channel-group 1 mode on", "interface p2", "channel-group 1 mode on", "exit"]) assert.equal(s.exec(l).output, "", l);
  return s;
};

test("an entry on a port-channel pastes back and leaves with the port-channel", () => {
  const b = bundle(), s = channel(b);
  assert.equal(s.exec(po).output, "");
  const fresh = bundle(), p = createSession(fresh, "S", {mode: "config"});
  for (const l of createSession(b, "S", {mode: "priv"}).exec("show running-config").output.split("\n")) if (l && !/^(!|Building|Current|end)/.test(l)) p.exec(l.trim());
  assert.deepEqual(fresh.spec().nodes[0].staticMacs, b.spec().nodes[0].staticMacs);
  assert.equal(s.exec("no interface port-channel 1").output, "");
  assert.equal(b.spec().nodes[0].staticMacs, undefined);
});

test("only a switch port or port-channel takes an entry, and show ... static lists them", () => {
  const b = bundle(), s = channel(b);
  for (const where of ["vlan 1", "p1"]) assert.match(s.exec(`mac address-table static 02:00:00:00:00:95 vlan 1 interface ${where}`).output, /switch port or a port-channel/);
  assert.equal(s.exec(po).output, "");
  assert.match(createSession(b, "S", {mode: "priv"}).exec("show mac address-table static").output, /02:00:00:00:00:95\s+Po1\s+STATIC/);
});
