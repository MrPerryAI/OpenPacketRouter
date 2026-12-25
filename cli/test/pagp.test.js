// PAgP channels on the command line: modes, one protocol per channel, running configuration, show commands and export.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {linuxCommands} from "../src/backends/linux.js";
import {uciNotRendered, linuxNotRendered} from "../src/backends/openwrt.js";
import {ROOT} from "./helpers.js";

const spec = () => JSON.parse(fs.readFileSync(path.join(ROOT, "examples/lacp-channel/spec.json"), "utf8"));
const node = (b, n) => b.spec().nodes.find(x => x.name === n);
const PORTS = ["p3", "p4", "p5"];
/** The LACP example with both switches rebuilt as a PAgP channel. */
function pagp(one = "desirable", two = "auto") {
  const b = engineBackend(spec());
  for (const [sw, mode] of [["SW1", one], ["SW2", two]]) {
    const s = createSession(b, sw, {mode: "config"});
    for (const p of PORTS) { s.exec("interface " + p); s.exec("no channel-group"); }
    for (const p of PORTS) { s.exec("interface " + p); assert.equal(s.exec("channel-group 1 mode " + mode).output, ""); }
  }
  return b;
}
const priv = (b, sw = "SW1") => createSession(b, sw, {mode: "priv"});
const summary = (b, sw) => priv(b, sw).exec("show etherchannel summary").output;

test("desirable and auto: the channel forms, and the spec, running configuration and show commands say PAgP", () => {
  const b = pagp("desirable non-silent", "auto");
  assert.deepEqual(node(b, "SW1").channels, {Po1: {ports: PORTS, mode: "desirable", nonSilent: true}});
  assert.match(summary(b, "SW1"), /Po1\(SU\)\s+PAgP\s+desirable non-silent\s+-\s+p3\(P\) p4\(P\) p5\(P\)/);
  assert.match(summary(b, "SW2"), /Po1\(SU\)\s+PAgP\s+auto\s+-\s+p3\(P\)/);
  assert.match(priv(b).exec("show running-config").output, /interface p3\n channel-group 1 mode desirable non-silent/);
  assert.match(priv(b).exec("show pagp neighbor").output, /p3\s+SW2\s+\S+\s+p3\s+\d+s\s+SAC\s+0x10001/);
  assert.match(priv(b).exec("show pagp internal").output, /p3\s+SC\s+bundled\s+30s/);
  assert.match(priv(b).exec("show lacp neighbor").output, /No LACP/);
  assert.equal(JSON.parse(priv(b).exec("show pagp neighbor | json").output).length, 3);
});

test("auto and auto: no channel, and the ports are shown suspended", () => {
  const b = pagp("auto", "auto");
  assert.match(summary(b), /Po1\(SD\)\s+PAgP\s+auto\s+-\s+p3\(s\) p4\(s\) p5\(s\)/);
  assert.match(priv(b).exec("show pagp neighbor").output, /no neighbor heard/);
});

test("one protocol per channel, and channel-protocol holds a port to it", () => {
  const b = pagp(), s = createSession(b, "SW1", {mode: "config"});
  s.exec("interface p3"); s.exec("no channel-group");
  assert.match(s.exec("channel-group 1 mode active").output, /one protocol/);
  assert.match(s.exec("channel-group 1 mode on").output, /one protocol/);
  assert.match(s.exec("channel-group 1 mode auto").output, /same mode/);
  assert.equal(s.exec("channel-protocol pagp").output, "");
  assert.match(s.exec("channel-group 2 mode active").output, /channel-protocol pagp/);
  assert.equal(s.exec("channel-group 1 mode desirable").output, "");
  assert.match(s.exec("channel-protocol lacp").output, /%/);
  assert.equal(node(b, "SW1").channelProtocol.p3, "pagp");
  assert.match(priv(b).exec("show running-config").output, /interface p3\n channel-protocol pagp\n channel-group 1 mode desirable/);
  s.exec("no channel-protocol");
  assert.equal(node(b, "SW1").channelProtocol, undefined);
  s.exec("interface Po1"); assert.match(s.exec("lacp rate fast").output, /PAgP/);
});

test("the configuration pasted into the other switch and a saved spec give the same channel", () => {
  const b = pagp("desirable", "desirable");
  const reloaded = engineBackend(JSON.parse(JSON.stringify(b.spec())));
  assert.match(summary(reloaded), /Po1\(SU\)\s+PAgP/);
  const lines = priv(b).exec("show running-config").output.split("\n");
  const s = createSession(b, "SW1", {mode: "config"});
  for (const p of PORTS) { s.exec("interface " + p); s.exec("no channel-group"); }
  for (const l of lines.slice(lines.findIndex(x => x.startsWith("interface ")))) if (/^(interface | channel-)/.test(l)) assert.equal(s.exec(l.trim()).output, "", l);
  assert.match(summary(b), /Po1\(SU\)\s+PAgP/);
});

test("Linux and OpenWrt leave a PAgP channel out and say so; no LACP bond is written", () => {
  const b = pagp(), opts = {kind: "switch", ports: b.ports("SW1")};
  const text = linuxCommands(b.getConfig("SW1"), opts).join("\n");
  assert.doesNotMatch(text, /bond|master Po1/);
  for (const p of PORTS) assert.doesNotMatch(text, new RegExp(`ip link set ${p} master`));
  assert.match(linuxNotRendered(b.getConfig("SW1"), opts).map(x => x.what).join(), /PAgP/);
  const uci = uciNotRendered(b.getConfig("SW1"), opts).map(x => x.what).join();
  assert.match(uci, /PAgP/); assert.doesNotMatch(uci, /LACP/);
});
