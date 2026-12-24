// Modes, abbreviations, ? help, Tab, errors, do, pipes, all-or-nothing configuration.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createSession, compile, DEFINITIONS} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {ROOT} from "./helpers.js";

const load = name => JSON.parse(fs.readFileSync(path.join(ROOT, "examples", name, "spec.json"), "utf8"));
const routed = () => engineBackend(load("routed-lan-dns"));
const ok = (s, line) => { const r = s.exec(line); assert.ok(!/^%|\n%/.test(r.output), `${line}: ${r.output}`); return r; };

test("modes and prompts", () => {
  const s = createSession(routed(), "R1");
  assert.equal(s.prompt(), "R1>");
  ok(s, "enable"); assert.equal(s.prompt(), "R1#");
  ok(s, "configure terminal"); assert.equal(s.prompt(), "R1(config)#");
  ok(s, "interface eth0"); assert.equal(s.prompt(), "R1(config-if)#");
  ok(s, "exit"); assert.equal(s.prompt(), "R1(config)#");
  ok(s, "ip dhcp pool LAN"); assert.equal(s.prompt(), "R1(config-dhcp)#");
  ok(s, "end"); assert.equal(s.prompt(), "R1#");
  ok(s, "disable"); assert.equal(s.prompt(), "R1>");
  ok(s, "exit"); assert.equal(s.closed, true);
});

test("abbreviations, and errors that say what is wrong", () => {
  const s = createSession(routed(), "R1");
  ok(s, "en"); ok(s, "conf t"); ok(s, "int eth1"); ok(s, "ip add 10.1.0.2 255.255.255.0");
  assert.match(s.exec("sh").output, /Ambiguous command at "sh" \(shape, shutdown\)/);
  assert.match(s.exec("bogus").output, /Invalid input/);
  assert.match(s.exec("ip").output, /Incomplete command/);
  assert.match(s.exec("interface 9bad").output, /Invalid input/);
  ok(s, "end");
  assert.match(s.exec("show running-config").output, /interface eth1\n ip address 10\.1\.0\.2 255\.255\.255\.0/);
});

test("? lists what comes next with help; Tab completes", () => {
  const s = createSession(routed(), "R1", {mode: "priv"});
  const h = s.help("show ip ?");
  assert.match(h, /route\s+Routing table/); assert.match(h, /interface/);
  assert.match(s.help("show ip route ?"), /<cr>/);
  assert.equal(s.help("sh?"), "show");
  assert.deepEqual(s.complete("sh"), {line: "show ", options: ["show"]});
  assert.equal(s.complete("show ip ro").line, "show ip route ");
  ok(s, "conf t");
  assert.match(s.help("interface ?"), /eth0\s+Interface name/);
  assert.match(s.help("ip route ?"), /A\.B\.C\.D\/M/);
  assert.equal(s.complete("interface e").line, "interface eth");     // eth0 and eth1: the common part
  assert.deepEqual(s.complete("interface e").options, ["eth0", "eth1"]);
});

test("user mode cannot see the configuration; do runs privileged commands from config", () => {
  const s = createSession(routed(), "R1");
  assert.match(s.exec("show running-config").output, /Invalid input/);
  ok(s, "enable"); ok(s, "conf t"); ok(s, "int eth0");
  assert.match(ok(s, "do show ip route").output, /10\.0\.0\.0\/24/);
  assert.equal(s.prompt(), "R1(config-if)#");
});

test("a config-mode command typed in interface mode runs and leaves interface mode", () => {
  const s = createSession(routed(), "R1", {mode: "config"});
  ok(s, "interface eth0"); ok(s, "ip route 10.9.0.0/16 10.0.0.10");
  assert.equal(s.prompt(), "R1(config)#");
  ok(s, "interface eth0"); ok(s, "interface eth1");
  assert.equal(s.selection.iface, "eth1");
});

test("a refused change keeps the old configuration and says why", () => {
  const b = routed(), s = createSession(b, "R1", {mode: "config"});
  const before = JSON.stringify(b.spec());
  const r = s.exec("ip route 10.9.0.0/16 eth9");     // no such interface
  assert.match(r.output, /% .*eth9/);
  assert.equal(JSON.stringify(b.spec()), before);
  assert.equal(s.exec("hostname PC1").output, "", "a hostname is a label: two devices may share one, as on real gear");
});

test("hostname is a label: the device keeps its id and its cables", () => {
  const b = routed(), s = createSession(b, "R1", {mode: "config"});
  ok(s, "hostname CORE");
  assert.equal(s.prompt(), "CORE(config)#");
  assert.equal(b.spec().nodes.find(n => n.name === "R1").hostname, "CORE");
  assert.ok(!b.spec().nodes.some(n => n.name === "CORE"));
  assert.ok(b.spec().links.flat().some(x => typeof x === "string" && x.startsWith("R1:")), "cables still name the id");
  assert.equal(s.device, "R1");
});

test("a DHCP pool stays visible while it is incomplete, and reaches the spec when it has a range", () => {
  const b = routed(), s = createSession(b, "DNS", {mode: "config"});
  ok(s, "ip dhcp pool LAN");
  assert.equal(b.spec().nodes.find(n => n.name === "DNS").services.dhcp, undefined);
  assert.match(s.exec("do show running-config").output, /ip dhcp pool LAN/);
  ok(s, "range 10.1.0.100 10.1.0.120"); ok(s, "lease 600");
  assert.deepEqual(b.spec().nodes.find(n => n.name === "DNS").services.dhcp, {name: "LAN", range: ["10.1.0.100", "10.1.0.120"], lease: 600});   // the pool keeps its name through the spec
});

test("switch ports: access, trunk, spanning tree, shutdown", () => {
  const b = engineBackend(load("loop-with-stp")), sw = b.spec().nodes.find(n => n.kind === "switch").name;
  const s = createSession(b, sw, {mode: "config"});
  const port = b.ports(sw)[0];
  ok(s, `interface ${port}`); ok(s, "switchport mode trunk"); ok(s, "switchport trunk allowed vlan 10,20-22"); ok(s, "switchport trunk native vlan 10");
  ok(s, "spanning-tree cost 100"); ok(s, "shutdown");
  const n = b.spec().nodes.find(x => x.name === sw);
  assert.deepEqual(n.vlans[port], {trunk: [10, 20, 21, 22], native: 10});
  assert.equal(n.stp.cost[port], 100);
  assert.deepEqual(n.blocked, [port]);
  assert.match(s.exec("switchport access vlan 5").output, /trunk/);
  ok(s, "no spanning-tree");
  assert.equal(b.spec().nodes.find(x => x.name === sw).stp, undefined);
});

test("every show command answers | json with JSON", () => {
  const table = compile(DEFINITIONS);
  for (const [specName, dev] of [["routed-lan-dns", "R1"], ["loop-with-stp", null], ["dhcp-relay", "DHCP"], ["srwe-16-wlc-wlans", "WLC1"], ["srwe-16-wlc-wlans", "LAP1"]]) {
    const b = engineBackend(load(specName)), device = dev || b.spec().nodes.find(n => n.kind === "switch").name;
    const s = createSession(b, device, {mode: "priv"});
    const kind = b.kind(device), model = b.spec().nodes.find(n => n.name === device).model;
    for (const c of table.commands.filter(c => c.handler.startsWith("show.") && c.modes.includes("priv") && (!c.kinds || c.kinds.includes(kind)) && (!c.models || c.models.includes(model)))) {
      const r = s.exec(`${c.syntax.replace("IFNAME", b.ports(device)[0]).replace("ADDRESS", "10.0.0.1").replace("PREFIX", "2001:db8::/64").replace("MAC", "00:11:22:33:44:55").replace("ALL", "*").replace("FILE", "flash:vlan.dat").replace(/ VLAN\b/, " 1").replace(/ N\b/, " 1")} | json`);
      assert.doesNotThrow(() => JSON.parse(r.output), `${device}: ${c.syntax} | json -> ${r.output}`);
    }
  }
});

test("pipes: include and exclude; pipes only on show", () => {
  const s = createSession(routed(), "R1", {mode: "priv"});
  assert.equal(s.exec("show running-config | include address").output, " ip address 10.0.0.1 255.255.255.0\n ip address 10.1.0.1 255.255.255.0");
  assert.ok(!s.exec("show running-config | exclude !").output.includes("!"));
  assert.match(s.exec("configure terminal | json").output, /Only show commands/);
  assert.equal(s.exec("ping 10.1.0.53 | json").json.ok, true);
});

test("ping and traceroute run the engine", () => {
  const s = createSession(routed(), "PC1");
  assert.match(ok(s, "ping 10.1.0.53").output, /Reply from 10\.1\.0\.53/);
  assert.equal(ok(s, "ping 10.1.0.53").changed, "actions");
  assert.match(ok(s, "traceroute 10.1.0.53").output, /1\s+10\.0\.0\.1/);
  ok(s, "enable");
  assert.match(ok(s, "show arp").output, /10\.0\.0\.1/);
});

test("hosted backend: the host owns the spec and the unplugged cables (Studio's shape)", () => {
  const host = {spec: load("routed-lan-dns"), cut: new Set(), runs: []};
  const b = engineBackend({
    spec: () => host.spec, setSpec: s => { host.spec = s; return []; },
    cut: () => host.cut, setCut: c => { host.cut = c; },
    run: a => { host.runs.push(a); return {ok: true, from: a.dst, rtt_ms: 1}; },
  });
  const s = createSession(b, "R1", {mode: "config"});
  ok(s, "interface eth1"); ok(s, "shutdown");
  const i = host.spec.links.findIndex(l => l.includes("R1:eth1"));
  assert.deepEqual(host.spec.nodes.find(n => n.name === "R1").shutdown, ["eth1"], "shutdown is a setting in the spec, not a cut cable");
  assert.equal(host.cut.size, 0);
  assert.match(s.exec("do show running-config").output, /interface eth1\n ip address 10\.1\.0\.1 255\.255\.255\.0\n delay 2\n shutdown/);
  host.cut = new Set([i]);                                // the user unplugs the cable on the map: not a `shutdown`
  assert.match(s.exec("do show running-config").output, /interface eth1\n ip address 10\.1\.0\.1 255\.255\.255\.0\n delay 2\n shutdown/);
  ok(s, "no shutdown");
  assert.doesNotMatch(s.exec("do show running-config").output, /shutdown/);
  assert.ok(host.cut.has(i), "no shutdown does not plug a cable back in");
  ok(s, "end"); ok(s, "ping 10.1.0.53");
  assert.deepEqual(host.runs, Array(5).fill({do: "ping", dst: "10.1.0.53", src: "R1"}));
});

test("interfaces are the device's own; a cabled interface can lose its address and stays in the spec", () => {
  const b = routed(), s = createSession(b, "R1", {mode: "config"});
  assert.match(s.exec("interface eth9").output, /No interface eth9 on R1 \(it has eth0, eth1\)/);
  ok(s, "interface eth0");
  assert.equal(s.exec("no ip address").output, "");
  assert.equal(b.spec().nodes.find(n => n.name === "R1").ifaces.eth0, null);
  assert.equal(s.exec("ip address 10.0.0.1/24").output, "");
  assert.equal(b.spec().nodes.find(n => n.name === "R1").ifaces.eth0, "10.0.0.1/24");
});

test("router rip: networks, passive interfaces, timers and split horizon reach the spec", () => {
  const b = routed(), s = createSession(b, "R1", {mode: "config"});
  ok(s, "router rip"); assert.equal(s.prompt(), "R1(config-router)#");
  ok(s, "version 2"); ok(s, "network 10.0.0.0/8"); ok(s, "passive-interface eth1"); ok(s, "timers basic 5 15 10"); ok(s, "no split-horizon");
  assert.deepEqual(b.spec().nodes.find(n => n.name === "R1").rip,
    {networks: ["10.0.0.0/8"], passive: ["eth1"], timers: {update: 5, timeout: 15, garbage: 10}, splitHorizon: "off"});
  ok(s, "end"); assert.match(s.exec("show running-config").output, /router rip\n version 2\n network 10.0.0.0\/8\n passive-interface eth1\n timers basic 5 15 10\n no split-horizon/);
});
