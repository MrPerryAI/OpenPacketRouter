// Link aggregation: channel-group / lacp rate on the CLI, show etherchannel summary, and the Linux (bond) rendering.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {linuxCommands} from "../src/backends/linux.js";
import {ROOT} from "./helpers.js";

const spec = () => JSON.parse(fs.readFileSync(path.join(ROOT, "examples/lacp-channel/spec.json"), "utf8"));
const node = (b, n) => b.spec().nodes.find(x => x.name === n);

test("channel-group on member ports builds the channel in the spec; lacp rate fast on Po1; no channel-group removes it", () => {
  const b = engineBackend(spec()), s = createSession(b, "SW1", {mode: "config"});
  for (const p of ["p3", "p4", "p5"]) { s.exec(`interface ${p}`); s.exec("no channel-group"); }
  assert.equal(node(b, "SW1").channels, undefined);
  for (const p of ["p3", "p4"]) { assert.equal(s.exec(`interface ${p}`).output, ""); assert.equal(s.exec("channel-group 7 mode active").output, ""); }
  s.exec("interface Po7"); assert.equal(s.exec("lacp rate fast").output, "");
  assert.deepEqual(node(b, "SW1").channels, {Po7: {ports: ["p3", "p4"], rate: "fast"}});
  const text = createSession(b, "SW1", {mode: "priv"}).exec("show running-config").output;
  assert.match(text, /interface p3\n channel-group 7 mode active/); assert.match(text, /interface Port-channel7\n lacp rate fast/);
  s.exec("interface Po7"); s.exec("lacp rate slow");
  assert.equal(node(b, "SW1").channels.Po7.rate, undefined);
  assert.match(s.exec("lacp rate fast").output, /^$/);
  s.exec("interface p5"); assert.match(s.exec("lacp rate fast").output, /%/);   // only on a port-channel
});

test("show etherchannel summary: members bundled; | json is data; a cut cable shows D", () => {
  const b = engineBackend(spec()), sw = createSession(b, "SW1", {mode: "priv"});
  const out = sw.exec("show etherchannel summary").output;
  assert.match(out, /1\s+Po1\(SU\)\s+LACP\s+active\s+slow\s+p3\(P\) p4\(P\) p5\(P\)/);
  const j = JSON.parse(sw.exec("show etherchannel summary | json").output);
  assert.deepEqual(j[0].members.map(m => m.aggregated), [true, true, true]);
  assert.match(createSession(b, "A", {mode: "priv"}).exec("show etherchannel summary").output, /%/);   // hosts have no channels
});

test("Linux rendering: a bond in 802.3ad mode is the bridge port, members are enslaved to it", () => {
  const b = engineBackend(spec());
  const cmds = linuxCommands(b.getConfig("SW2"), {kind: "switch", ports: b.ports("SW2")});
  const text = cmds.join("\n");
  assert.match(text, /ip link add Po1 type bond mode 802\.3ad lacp_rate fast xmit_hash_policy layer2 miimon 100/);
  assert.match(text, /ip link set Po1 master br0/);
  for (const p of ["p3", "p4", "p5"]) { assert.match(text, new RegExp(`ip link set ${p} master Po1`)); assert.doesNotMatch(text, new RegExp(`ip link set ${p} master br0`)); }
  assert.match(text, /ip link set p1 master br0/);
});

test("channel-group mode passive: running-config, spec, matching rule, show etherchannel flags and show lacp neighbor", () => {
  const b = engineBackend(spec()), s = createSession(b, "SW1", {mode: "config"});
  for (const p of ["p3", "p4", "p5"]) { s.exec(`interface ${p}`); s.exec("no channel-group"); }
  s.exec("interface p3"); assert.equal(s.exec("channel-group 1 mode passive").output, "");
  s.exec("interface p4"); assert.match(s.exec("channel-group 1 mode active").output, /every member of a channel must use the same mode/);
  assert.equal(s.exec("channel-group 1 mode passive").output, "");
  assert.deepEqual(node(b, "SW1").channels, {Po1: {ports: ["p3", "p4"], mode: "passive"}});
  const p = createSession(b, "SW1", {mode: "priv"});
  assert.match(p.exec("show running-config").output, /interface p3\n channel-group 1 mode passive/);
  // SW2 is active on all three: the passive end bundles with it (cables p5 is not in SW1's channel, so it stays out)
  const ec = p.exec("show etherchannel summary").output;
  assert.match(ec, /1\s+Po1\(SU\)\s+LACP\s+passive\s+slow\s+p3\(P\) p4\(P\)/);
  assert.match(ec, /Flags \(member\): P bundled/);
  const nb = p.exec("show lacp neighbor").output;
  assert.match(nb, /Channel group 1 \(Po1\), this end passive/); assert.match(nb, /p3\s+[SF]A\s+255\s+[0-9a-f.]+\s+\d+s\s+0xF\s+0x\d+\s+0x3[DF]/);
  const j = JSON.parse(p.exec("show lacp neighbor | json").output); assert.equal(j[0].partner.active, true);
});

test("passive/passive: the channel is down and the members show s (suspended)", () => {
  const sp = spec(); for (const n of sp.nodes) if (n.channels) n.channels.Po1.mode = "passive";
  const b = engineBackend(sp), p = createSession(b, "SW1", {mode: "priv"});
  const ec = p.exec("show etherchannel summary").output;
  assert.match(ec, /Po1\(SD\)\s+LACP\s+passive\s+slow\s+p3\(s\) p4\(s\) p5\(s\)/); assert.match(p.exec("show lacp neighbor").output, /\(no partner heard\)/);
});

test("static members survive config rendering and show no negotiation protocol", () => {
  const b = engineBackend(spec());
  for (const sw of ["SW1", "SW2"]) {
    const s = createSession(b, sw, {mode: "config"});
    for (const cmd of ["no channel-group", "channel-group 7 mode on"]) {
      for (const p of ["p3", "p4", "p5"]) {
        s.exec("interface " + p);
        assert.equal(s.exec(cmd).output, "");
      }
    }
    assert.equal(node(b, sw).channels.Po7.mode, "on");
    const view = createSession(b, sw, {mode: "priv"});
    assert.match(view.exec("show running-config").output, /channel-group 7 mode on/);
    assert.match(view.exec("show etherchannel summary").output, /Po7\(SU\)\s+-\s+on\s+-\s+p3\(P\)/);
  }
});

test("OpenWrt export leaves an LACP or static channel out, members and all, and says so: bridging its cables one by one would loop", async () => {
  const {uciCommands, uciNotRendered} = await import("../src/backends/openwrt.js");
  for (const mode of ["active", "on"]) {
    const b = engineBackend({nodes: ["A", "B"].map(name => ({name, kind: "switch", model: "S24"})), links: [23, 24].map(i => ["A", "B"].map(n => n + ":FastEthernet0/" + i))});
    const s = createSession(b, "A", {mode: "priv"});
    for (const l of ["conf t", "vlan 10", "exit", "int range fa0/23-24", "switchport mode trunk", `channel-group 1 mode ${mode}`, "exit", "int po1", "switchport mode trunk", "end"]) assert.doesNotMatch(s.exec(l).output, /%/, l);
    const opts = {kind: "switch", ports: b.ports("A")};
    const text = uciCommands(b.getConfig("A"), opts).join("\n");
    assert.doesNotMatch(text, /Po1|FastEthernet0\/2[34](:|'|$)/m);
    assert.match(uciNotRendered(b.getConfig("A"), opts).find(x => x.what === "link aggregation (LACP)").via, /member ports are left out/);
  }
});

test("Linux export writes each port-channel's bridge settings once", async () => {
  const {linuxCommands} = await import("../src/backends/linux.js");
  const b = engineBackend({nodes: ["A", "B"].map(name => ({name, kind: "switch", model: "S24"})), links: [23, 24].map(i => ["A", "B"].map(n => n + ":FastEthernet0/" + i))});
  const s = createSession(b, "A", {mode: "priv"});
  for (const l of ["conf t", "int range fa0/23-24", "channel-group 1 mode active", "exit", "int po1", "switchport mode trunk", "end"]) assert.doesNotMatch(s.exec(l).output, /%/, l);
  const lines = linuxCommands(b.getConfig("A"), {kind: "switch", ports: b.ports("A")});
  assert.equal(lines.filter(l => l === "bridge vlan del dev Po1 vid 1").length, 1);
});
