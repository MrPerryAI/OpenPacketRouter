// Factory defaults, device identity versus hostname, erase and reload (teaching model: documented default settings, not compared frame for frame with real gear).
import test from "node:test";
import {reload} from "./helpers.js";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const example = name => JSON.parse(readFileSync(new URL(`../../examples/${name}/spec.json`, import.meta.url)));
const run = (s, ...lines) => { let r; for (const l of lines) { r = s.exec(l); assert.doesNotMatch(r.output, /^%/m, `${l}\n${r.output}`); } return r; };

test("rename, save, erase, reload: a router boots as Router with its cabled ports down and no addresses, cables intact", () => {
  const b = engineBackend(example("switch-hardware")), s = createSession(b, "R1", {mode: "priv"});
  const links = JSON.stringify(b.spec().links);
  run(s, "configure terminal", "hostname MYROUTER", "end", "write memory", "write erase"); reload(s);
  assert.equal(s.prompt(), "Router>");
  assert.equal(JSON.stringify(b.spec().links), links, "the cables are untouched");
  const text = run(s, "enable", "show running-config").output;
  assert.match(text, /^hostname Router/);
  assert.match(text, /interface GigabitEthernet0\/1\n shutdown/);
  assert.doesNotMatch(text, /ip address/);
  assert.match(run(s, "show ip interface brief").output, /^Gi0\/1\s+-\s+none\s+down/m);
});

test("an erased switch boots as Switch: ports up in VLAN 1, spanning tree on, media kept", () => {
  const spec = example("switch-hardware");
  spec.nodes[0].media = {"GigabitEthernet0/1": "copper"};
  const b = engineBackend(spec), s = createSession(b, "SW1", {mode: "priv"});
  run(s, "configure terminal", "hostname LAB-SW", "vlan 20", "end", "write memory", "write erase"); reload(s);
  assert.equal(s.prompt(), "Switch>");
  run(s, "enable");
  assert.match(run(s, "show spanning-tree").output, /root|bridge|forwarding/i);
  assert.equal(b.spec().nodes.find(n => n.name === "SW1").media["GigabitEthernet0/1"], "copper");
  assert.match(run(s, "show interfaces status").output, /Fa0\/1\s+connected\s+1\s/);
});

test("a fiber port survives erase and reload", () => {
  const spec = {nodes: [{name: "SW1", kind: "switch", model: "S24", media: {"GigabitEthernet0/1": "fiber"}},
    {name: "SW2", kind: "switch", model: "S24", media: {"GigabitEthernet0/1": "fiber"}}],
    links: [["SW1:GigabitEthernet0/1", "SW2:GigabitEthernet0/1", 1, {cable: "fiber"}]]};
  const b = engineBackend(spec), s = createSession(b, "SW1", {mode: "priv"});
  run(s, "write erase"); reload(s);
  assert.equal(b.spec().nodes.find(n => n.name === "SW1").media["GigabitEthernet0/1"], "fiber");
  assert.match(run(s, "show interfaces status").output, /Gi0\/1\s+connected\s+1\s+.*fiber/);
});

test("hostname never breaks cabling: pings still cross after a rename", () => {
  const b = engineBackend(example("switch-hardware")), s = createSession(b, "R1", {mode: "config"});
  run(s, "hostname CORE", "end");
  assert.equal(s.prompt(), "CORE#");
  const pc = createSession(b, "PC1", {mode: "priv"});
  assert.match(run(pc, "ping 10.0.0.1").output, /[1-9]\d* received|bytes from|reply|ok/i);
});

test("copy startup-config running-config merges: what was added after the save stays, saved values come back", () => {
  const b = engineBackend(example("routed-lan-dns")), name = b.devices().find(d => b.kind(d) === "router"), s = createSession(b, name, {mode: "priv"});
  const port = b.ports(name)[0];
  run(s, "configure terminal", `interface ${port}`, "description before", "end", "write memory");
  run(s, "configure terminal", `interface ${port}`, "description after", "exit", "ip route 10.99.0.0 255.255.0.0 " + "10.0.0.250", "end");
  run(s, "configure terminal", "banner motd #later#", "end");
  const routes = run(s, "show running-config").output.match(/ip route 10\.99/g);
  run(s, "copy startup-config running-config");
  const text = run(s, "show running-config").output;
  assert.match(text, /description before/, "a value both set takes the saved one");
  assert.match(text, /banner motd/, "a setting only the running configuration has is kept");
  assert.equal((text.match(/ip route 10\.99/g) || []).length, (routes || []).length, "added routes stay");
});

test("save never loses an accepted empty DHCP pool: write, show startup-config and reload keep it", () => {
  const b = engineBackend(example("routed-lan-dns")), name = b.devices().find(d => b.kind(d) === "router"), s = createSession(b, name, {mode: "priv"});
  run(s, "configure terminal", "ip dhcp pool LABPOOL", "end");
  assert.match(run(s, "show running-config").output, /ip dhcp pool LABPOOL/);
  run(s, "write memory");
  assert.match(run(s, "show running-config").output, /ip dhcp pool LABPOOL/, "running keeps it after the save");
  assert.match(run(s, "show startup-config").output, /ip dhcp pool LABPOOL/, "the saved configuration has it");
  reload(s);
  run(s, "enable");
  assert.match(run(s, "show running-config").output, /ip dhcp pool LABPOOL/, "a reload boots it back");
});
