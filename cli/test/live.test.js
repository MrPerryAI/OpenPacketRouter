// The standalone backend keeps ONE running simulation: traffic, tables, counters and the clock accumulate across commands, and a configuration
// change reaches the running network instead of rebuilding it. Shutdown is a real administrative state and survives write and reload.
import test from "node:test";
import {reload} from "./helpers.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const load = name => JSON.parse(fs.readFileSync(new URL(`../../examples/${name}/spec.json`, import.meta.url), "utf8"));
const at = (b, dev, mode = "priv") => createSession(b, dev, {mode});
const run = (s, ...lines) => lines.map(l => s.exec(l).output).at(-1);
const ok = (s, ...lines) => { for (const l of lines) { const o = s.exec(l).output; assert.ok(!/^%/m.test(o), `${l} -> ${o}`); } };

test("NAT translations, ARP and counters accumulate across commands", () => {
  const b = engineBackend(load("nat-lab"));
  const nat = () => at(b, "R").exec("show ip nat translations | json").json.translations.filter(t => !t.static).length;
  assert.equal(nat(), 0);
  assert.match(run(at(b, "B"), "ping 203.0.113.50"), /1 answered/);
  const first = nat(); assert.ok(first > 0, "the ping made a translation");
  assert.match(run(at(b, "S"), "ping 203.0.113.1"), /1 answered/, "an unrelated ping");
  assert.equal(nat(), first, "the translation is still there");
  const stats = at(b, "R").exec("show ip nat statistics | json").json;
  assert.ok(stats.hits >= 1);
  assert.ok(at(b, "R").exec("show arp | json").json.length > 0, "ARP cache kept");
  const t0 = b.network().time;
  run(at(b, "B"), "ping 203.0.113.50");
  assert.ok(b.network().time > t0, "the clock keeps running");
});

test("a MAC table survives other commands, and a config change keeps what the network learned", () => {
  const b = engineBackend(load("vlans"));
  const hosts = b.devices().filter(d => b.kind(d) === "host");
  const sw = b.devices().find(d => b.kind(d) === "switch");
  const ip = d => Object.values(b.spec().nodes.find(n => n.name === d).ifaces)[0].split("/")[0];
  const [a, c] = hosts;
  at(b, a).exec(`ping ${ip(c)}`);
  const macs = () => at(b, sw).exec("show mac address-table | json").json.length;
  const before = macs(); assert.ok(before > 0);
  ok(at(b, hosts.at(-1), "config"), "hostname RENAMED");
  assert.equal(macs(), before, "renaming an unrelated host does not wipe the switch");
  ok(at(b, sw, "config"), "mac address-table aging-time 500");
  assert.equal(macs(), before, "reconfiguring the switch keeps its learned MAC addresses");
  assert.deepEqual(b.notes(), [], "nothing needed a full rebuild");
});

test("a host that adds a device rebuilds the network, and the backend says so (a config change alone never does)", () => {
  const host = {spec: load("nat-lab")};
  const b = engineBackend({spec: () => host.spec, setSpec: s => { host.spec = s; return []; }});
  run(at(b, "B"), "ping 203.0.113.50");
  assert.ok(at(b, "R").exec("show ip nat translations | json").json.translations.some(t => !t.static));
  host.spec = {...host.spec, nodes: [...host.spec.nodes, {name: "X", kind: "host"}]};
  const out = at(b, "R").exec("show ip nat translations");
  assert.match(out.output, /Note: The simulated network was rebuilt \(the devices or cables changed\)/, "the console says so");
  assert.equal(at(b, "R").exec("show ip nat translations | json").json.translations.filter(t => !t.static).length, 0, "state could not survive");
  assert.deepEqual(b.notes(), [], "said once");
});

test("shutdown on an SVI stops routing, shows in the config, and survives write and reload", () => {
  const b = engineBackend(load("l3-switch"));
  const ping = (d, ip) => run(at(b, d), `ping ${ip}`);
  assert.match(ping("A", "10.0.20.12"), /1 answered/);
  const sw = at(b, "SW1", "config");
  ok(sw, "interface vlan20", "shutdown", "end");
  assert.equal(b.spec().nodes.find(n => n.name === "SW1").shutdown[0], "vlan20");
  assert.match(ping("A", "10.0.20.12"), /0 answered/, "traffic stops");
  assert.match(run(at(b, "SW1"), "show ip interface brief"), /vlan20\s+10\.0\.20\.1\/24\s+manual\s+down\s+down/);
  ok(at(b, "SW1"), "write");
  ok(at(b, "SW1", "config"), "interface vlan20", "no shutdown", "end");
  assert.match(ping("A", "10.0.20.12"), /1 answered/, "no shutdown brings it back");
  reload(at(b, "SW1"));
  assert.equal(b.spec().nodes.find(n => n.name === "SW1").shutdown[0], "vlan20", "the saved shutdown came back");
  assert.match(ping("A", "10.0.20.12"), /0 answered/);
});

test("shutdown on a router interface is an administrative state: separate from the cable, saved, and effective", () => {
  const b = engineBackend(load("nat-lab"));
  const r = b.spec().nodes.find(n => n.name === "R"), out = Object.keys(r.ifaces)[1];
  ok(at(b, "R", "config"), `interface ${out}`, "shutdown", "end");
  assert.deepEqual(b.spec().nodes.find(n => n.name === "R").shutdown, [out]);
  assert.equal(b.network().node("R").ifaces[out].link.up, false);
  assert.match(run(at(b, "R"), "show ip interface brief"), new RegExp(`${out}\\s+\\S+\\s+\\S+\\s+down\\s+down`));
  ok(at(b, "R"), "write"); reload(at(b, "R"));
  assert.match(run(at(b, "R"), "show running-config"), /interface \S+\n[^!]*shutdown/);
  assert.match(run(at(b, "B"), "ping 203.0.113.50"), /0 answered/);
  ok(at(b, "R", "config"), `interface ${out}`, "no shutdown", "end");
  assert.match(run(at(b, "B"), "ping 203.0.113.50"), /1 answered/);
});

test("router subinterfaces are up when the parent is, and follow its shutdown", () => {
  const b = engineBackend(load("intervlan-roas"));
  const brief = () => at(b, "R").exec("show ip interface brief | json").json;
  assert.ok(brief().filter(r => /\.\d+$/.test(r.name)).every(r => r.link === "up"), JSON.stringify(brief()));
  ok(at(b, "R", "config"), "interface eth0", "shutdown", "end");
  assert.ok(brief().filter(r => /\.\d+$/.test(r.name)).every(r => r.link === "down"));
});
