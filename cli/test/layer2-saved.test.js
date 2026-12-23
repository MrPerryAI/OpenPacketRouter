// Projects made before the S8 and S24 became layer 2 switches: they open with a warning, route nothing, and keep what they hold.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {engineBackend} from "../src/backends/engine.js";
import {createSession} from "../src/index.js";
import {spec as specMod} from "../src/engine-modules.js";

const BIN = fileURLToPath(new URL("../bin/opr-cli.mjs", import.meta.url));
const F = i => `FastEthernet0/${i}`;
const pc = (name, ip, gw) => ({name, kind: "host", ifaces: {FastEthernet0: ip}, gw});
const old = () => ({version: 1, nodes: [
  {name: "SW", kind: "switch", model: "S24", ifaces: {vlan10: "10.0.10.1/24", vlan20: "10.0.20.1/24", [F(3)]: "10.0.30.1/24"},
    ifaces6: {vlan10: "2001:db8:10::1/64", vlan20: "2001:db8:20::1/64"}, vlans: {[F(1)]: {access: 10}, [F(2)]: {access: 20}},
    routes: [["10.9.0.0/24", "10.0.30.2"]], routes6: [["2001:db8:99::/64", "2001:db8:10::2"]]},
  pc("A", "10.0.10.2/24", "10.0.10.1"), pc("B", "10.0.20.2/24", "10.0.20.1"), pc("C", "10.0.30.2/24", "10.0.30.1")],
  links: [["A:FastEthernet0", "SW:" + F(1)], ["B:FastEthernet0", "SW:" + F(2)], ["C:FastEthernet0", "SW:" + F(3)]]});
const only = changes => { const s = old(), n = s.nodes[0]; for (const k of ["ifaces", "ifaces6", "routes", "routes6"]) delete n[k]; Object.assign(n, changes); s.links.pop(); s.nodes.pop(); return s; };
const warnings = s => specMod.validateSpec(s).warnings.filter(w => w.plain).map(w => w.message);
const WARNING = "SW: an S24 works at layer 2 only and does not route between VLANs or ports. Use an L3-24 switch or a router.";

test("an older project that routes on a layer 2 switch opens with a plain warning", () => {
  const v = specMod.validateSpec(old());
  assert.deepEqual(v.errors, []);
  assert.deepEqual(warnings(old()), [WARNING]);
  assert.deepEqual(warnings(only({ifaces: {vlan10: "10.0.10.1/24", vlan20: "10.0.20.1/24"}})), [WARNING]);
  assert.deepEqual(warnings(only({ifaces: {vlan10: "10.0.10.1/24"}, routes: [["10.9.0.0/24", "10.0.10.2"]]})), [WARNING]);
  const port = old(); port.nodes[0] = {name: "SW", kind: "switch", model: "S8", ifaces: {[F(3)]: "10.0.30.1/24"}};
  assert.deepEqual(warnings(port), [WARNING.replace("S24", "S8")]);
});

test("a management address with a default gateway, or a multilayer switch, is not warned about", () => {
  // nothing uses the switch as its gateway: 10.0.10.9 is only its own address
  assert.deepEqual(warnings(only({ifaces: {vlan1: "10.0.10.9/24"}, gw: "10.0.10.1"})), []);
  assert.deepEqual(warnings(only({ifaces: {vlan1: "10.0.10.9/24", vlan20: null}, routes: [["0.0.0.0/0", "10.0.10.1", 5]]})), []);
  assert.deepEqual(warnings(only({ifaces: {vlan1: "10.0.10.1/24"}})), [], "with nowhere to send it on, it never forwarded");
  const l3 = old(); l3.nodes[0].model = "L3-24";
  assert.deepEqual(warnings(l3), []);
});

test("one VLAN interface that devices use as their gateway, with a default route behind it, is warned about", () => {
  assert.deepEqual(warnings(only({ifaces: {vlan1: "10.0.10.1/24"}, gw: "10.0.10.254"})), [WARNING]);
  assert.deepEqual(warnings(only({ifaces: {vlan1: "10.0.10.1/24"}, routes: [["0.0.0.0/0", "10.0.10.254"]]})), [WARNING]);
});

test("two VLAN interfaces count only when something uses one as its gateway", () => {
  const s = only({ifaces: {vlan10: "10.0.10.1/24", vlan20: "10.0.20.1/24"}});
  for (const n of s.nodes.slice(1)) delete n.gw;
  assert.deepEqual(warnings(s), [], "a management switch with two addresses");
  s.nodes[1].services = {dhcp: {pools: [{range: ["10.0.20.100", "10.0.20.110"], router: "10.0.20.1"}]}};
  assert.deepEqual(warnings(s), [WARNING], "a DHCP pool hands out the switch as the gateway");
});

test("the switch routes nothing, and does not use saved routes for its own traffic", () => {
  const b = engineBackend(old()), s = createSession(b, "SW", {mode: "priv"});
  b.advance(60);
  for (const c of ["show ip route", "show ipv6 route"]) {
    const out = s.exec(c).output;
    assert.match(out, /layer 2 only/, c);
    assert.doesNotMatch(out, /10\.9\.0\.0|2001:db8:99::/, c);
  }
  assert.match(s.exec("show protocols").output, /routing is disabled/);
});

test("the running configuration shows what is kept but not used as comments", () => {
  const s = createSession(engineBackend(old()), "SW", {mode: "priv"}), text = s.exec("show running-config").output;
  const live = text.split("\n").filter(l => !l.trim().startsWith("!"));
  assert.ok(!live.some(l => /ip routing|no switchport|^ip route|^ipv6 route/.test(l.trim())), text);
  assert.ok(!live.some(l => l.includes("10.0.30.1")), text);
  assert.match(text, /! ip route 10\.9\.0\.0 255\.255\.255\.0 10\.0\.30\.2/);
  assert.match(text, /! ipv6 route 2001:db8:99::\/64 2001:db8:10::2/);
  assert.match(text, /! no switchport\n ! ip address 10\.0\.30\.1 255\.255\.255\.0/);
  assert.match(text, /layer 2 only/);
});

test("changing and writing such a project loses nothing", () => {
  let saved;
  const b = engineBackend(old(), {save: s => { saved = s; return true; }}), s = createSession(b, "SW", {mode: "priv"});
  for (const c of ["configure terminal", "hostname CORE", "end", "write"]) assert.doesNotMatch(s.exec(c).output, /^%/m, c);
  const before = old().nodes[0], after = saved.nodes.find(n => n.model === "S24");
  for (const k of ["ifaces", "ifaces6", "routes", "routes6", "vlans"]) assert.deepEqual(after[k], before[k], k);
});

test("the command line warns when it opens such a file, and when it checks it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opr-l2-")), file = path.join(dir, "old.json");
  fs.writeFileSync(file, JSON.stringify({...old(), checks: [{type: "ping", from: "A", to: "10.0.10.1", text: "A reaches its gateway"}]}));
  try {
    for (const args of [[file, "SW", "-c", "enable"], [file, "--check"]]) {
      const r = spawnSync("node", [BIN, ...args], {encoding: "utf8"});
      assert.ok(r.stderr.includes("Warning: " + WARNING), args.join(" ") + "\n" + r.stderr + r.stdout);
    }
  } finally { fs.rmSync(dir, {recursive: true}); }
});
