// Power over Ethernet commands: power inline, show power inline, power adapter; running-config; the other backends.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {linuxCommands} from "../src/backends/linux.js";
import {frrConfig} from "../src/backends/frr.js";
import {uciCommands} from "../src/backends/openwrt.js";

const phone = (name, extra = {}) => ({name, kind: "host", model: "IP-PHONE", powerAdapter: false, ...extra});
const ap = name => ({name, kind: "host", model: "AP", powerAdapter: false, wlan: {ssid: name, channel: 6, security: "open"}});
const spec = (model = "S8-PoE") => ({version: 1, nodes: [
  {name: "SW", kind: "switch", model}, phone("PH1"), ap("AP1"), ap("AP2"), ap("AP3"), ap("AP4")],
  links: [["PH1:FastEthernet0", "SW:FastEthernet0/1"], ["AP1:Ethernet0", "SW:FastEthernet0/2"], ["AP2:Ethernet0", "SW:FastEthernet0/3"],
    ["AP3:Ethernet0", "SW:FastEthernet0/4"], ["AP4:Ethernet0", "SW:FastEthernet0/5"]]});
const console_ = (b, device) => { const s = createSession(b, device, {mode: "priv"}); return line => s.exec(line).output; };
const ok = (run, ...lines) => { for (const line of lines) { const out = run(line); assert.ok(!/^%|\n%/.test(out), `${line} -> ${out}`); } };
const json = (run, line) => JSON.parse(run(`${line} | json`));

test("show power inline lists the budget and every port; one port can be asked for", () => {
  const run = console_(engineBackend(spec()), "SW");
  const out = run("show power inline");
  assert.match(out, /Available 67\.0 W, used 53\.2 W, remaining 13\.8 W/);
  assert.match(out, /Fa0\/1\s+auto\s+on\s+7\.0\s+IP phone\s+2\s+30\.0/);
  assert.match(out, /Fa0\/5\s+auto\s+denied\s+0\.0\s+Access point\s+3\s+30\.0/);
  assert.match(out, /Fa0\/6\s+auto\s+off\s+0\.0\s+-\s+-\s+30\.0/);
  assert.match(out, /Fa0\/5: not enough left in the power budget/);
  const one = run("show power inline fa0/2");
  assert.match(one, /Fa0\/2\s+auto\s+on\s+15\.4/); assert.doesNotMatch(one, /Fa0\/1\s/);
  assert.equal(json(run, "show power inline").ports.length, 8);
  assert.match(run("show power inline gi0/1"), /^%.*does not supply power/);
});

test("power inline never, auto and static change the port, the spec and the running-config", () => {
  const b = engineBackend(spec()), run = console_(b, "SW"), sw = () => b.spec().nodes[0];
  ok(run, "configure terminal", "interface fa0/4", "power inline never");
  assert.deepEqual(sw().poe, {"FastEthernet0/4": {mode: "never"}});
  ok(run, "interface fa0/1", "power inline static max 7000", "interface fa0/2", "power inline auto max 20000", "end");
  assert.deepEqual(sw().poe["FastEthernet0/1"], {mode: "static", max: 7000});
  assert.deepEqual(sw().poe["FastEthernet0/2"], {mode: "auto", max: 20000});
  const cfg = run("show running-config");
  for (const line of [/interface FastEthernet0\/4\n power inline never\n/, / power inline static max 7000\n/, / power inline auto max 20000\n/]) assert.match(cfg, line);
  run("wait 10");
  assert.match(run("show power inline fa0/5"), /Fa0\/5\s+auto\s+on/, "the freed power reached the port that was denied");
  assert.match(run("show power inline fa0/4"), /Fa0\/4\s+never\s+off/);
  assert.match(run("show interfaces status"), /Fa0\/4\s+notconnect/);
  ok(run, "configure terminal", "interface fa0/4", "power inline auto", "interface fa0/1", "no power inline", "interface fa0/2", "power inline static", "end");
  assert.deepEqual(sw().poe, {"FastEthernet0/2": {mode: "static"}});
  ok(run, "configure terminal", "interface range fa0/1 - 3", "power inline never", "end");
  assert.equal(Object.keys(sw().poe).length, 3);
});

test("the message about a denied port is in the switch's log", () => {
  const b = engineBackend(spec()), run = console_(b, "SW");
  run("show power inline");
  ok(run, "configure terminal", "logging buffered", "interface fa0/4", "power inline never", "end", "wait 5");
  assert.match(run("show logging"), /%POE-5-GRANTED: Power on FastEthernet0\/5/);
});

test("a switch without PoE has no power commands", () => {
  const run = console_(engineBackend(spec("S8")), "SW");
  assert.match(run("show power inline"), /^% /m);
  run("configure terminal"); run("interface fa0/1");
  assert.match(run("power inline never"), /^% /m);
});

test("power adapter gives a phone or access point its own supply, and no power adapter takes it away", () => {
  const b = engineBackend(spec("S8")), run = console_(b, "PH1"), node = () => b.spec().nodes[1];
  assert.match(run("show phone"), /State: no power/);
  ok(run, "configure terminal", "power adapter", "end");
  assert.equal(node().powerAdapter, true); assert.match(run("show running-config"), /^power adapter$/m);
  assert.doesNotMatch(run("show phone"), /no power/);
  ok(run, "configure terminal", "no power adapter", "end");
  assert.equal(node().powerAdapter, false); assert.match(run("show running-config"), /^no power adapter$/m);
  const pc = console_(engineBackend({version: 1, nodes: [{name: "PC", kind: "host", model: "PC"}], links: []}), "PC");
  pc("configure terminal"); assert.match(pc("power adapter"), /^% /m);
});

test("saved and reloaded: the switch keeps its power settings, and the adapter is hardware that a restart does not change", () => {
  const b = engineBackend(spec()), run = console_(b, "SW");
  ok(run, "configure terminal", "interface fa0/4", "power inline never", "end", "write", "configure terminal", "interface fa0/3", "power inline never", "end");
  run("reload"); run("no"); run("");
  assert.deepEqual(b.spec().nodes[0].poe, {"FastEthernet0/4": {mode: "never"}});
  const p = console_(b, "PH1");
  p("write"); p("reload"); p("");
  assert.equal(b.spec().nodes[1].powerAdapter, false);
});

test("Linux, FRR and OpenWrt output is the same with or without power settings", () => {
  const b = engineBackend(spec()), before = [linuxCommands, frrConfig, uciCommands].map(f => f(b.getConfig("SW"), {kind: "switch", ports: b.ports("SW")}));
  ok(console_(b, "SW"), "configure terminal", "interface fa0/1", "power inline never", "end");
  assert.deepEqual([linuxCommands, frrConfig, uciCommands].map(f => f(b.getConfig("SW"), {kind: "switch", ports: b.ports("SW")})), before);
});

test("the console of a device with no power is dead; its settings can still be prepared, and power brings it back", () => {
  const b = engineBackend(spec()), typed = createSession(b, "AP4", {mode: "priv", console: true});
  assert.equal(typed.exec("show running-config").output, "% AP4 has no power.");
  ok(console_(b, "AP4"), "configure terminal", "hostname LOBBY", "end");
  ok(console_(b, "SW"), "configure terminal", "interface fa0/2", "power inline never", "end");
  const net = b.network(); net.run(net.time + 10);
  assert.match(typed.exec("show running-config").output, /hostname LOBBY/);
});
