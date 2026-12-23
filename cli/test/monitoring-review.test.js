import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {execFileSync, spawnSync} from "node:child_process";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {renderGuide} from "../../studio/src/guide.js";
import {loadDefs, freshBackend, applyConfig} from "../../tools/ccna-labs/lib.mjs";

const spec = (extra = []) => ({
  nodes: [
    {name: "SW", kind: "switch", model: "L3-24"},
    {name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24", eth1: "10.0.1.1/24"}},
    {name: "NMS", kind: "server", ifaces: {eth0: "10.0.0.10/24"}, gw: "10.0.0.1"},
    {name: "PC", kind: "host", ifaces: {eth0: "10.0.0.20/24"}, gw: "10.0.0.1"},
    {name: "FAR", kind: "host", ifaces: {eth0: "10.0.1.20/24"}, gw: "10.0.1.1"},
    ...extra,
  ],
  links: [["SW:GigabitEthernet1/0/1", "R1:eth0"], ["SW:GigabitEthernet1/0/2", "NMS:eth0"], ["SW:GigabitEthernet1/0/3", "PC:eth0"], ["R1:eth1", "FAR:eth0"]],
});
function open(s = spec()) {
  const backend = engineBackend(s), sessions = {};
  const on = (device, ...lines) => {
    const x = sessions[device] ||= (() => { const y = createSession(backend, device); y.exec("enable"); return y; })();
    let out = "";
    for (const line of lines) out = x.exec(line).output;
    return out;
  };
  const config = (device, ...lines) => { on(device, "configure terminal"); for (const l of lines) assert.doesNotMatch(on(device, l), /^%/, `${device}: ${l}`); on(device, "end"); };
  return {backend, on, config};
}

test("snmpwalk walks everything, and a walk of one value prints it", () => {
  const {on, config} = open();
  config("SW", "interface vlan 1", "ip address 10.0.0.2 255.255.255.0", "no shutdown", "exit", "snmp-server community c ro");
  on("PC", "wait 5");
  const count = +on("PC", "snmpget -v 2c -c c 10.0.0.2 ifNumber").split("= ")[1];
  const all = on("PC", "snmpwalk -v 2c -c c 10.0.0.2 interfaces");
  assert.ok(all.split("\n").length > 200);
  assert.match(all, new RegExp(`ifOutDiscards\\.${count} = `));
  assert.match(on("PC", "snmpwalk -v 2c -c c 10.0.0.2 sysName.0"), /^sysName\.0 = SW$/);
});

test("SNMP source ports stay inside the port range", () => {
  const {backend, on, config} = open();
  config("R1", "snmp-server community c ro");
  on("PC", "wait 1");
  const net = backend.network(), ports = [];
  (net.taps ||= new Set()).add((n, i, f) => { if (f.ip?.udp?.payload?.snmp) ports.push(f.ip.udp.sport, f.ip.udp.dport); });
  net.node("PC").nextPort = 65534;
  assert.match(on("PC", "snmpwalk -v 2c -c c 10.0.0.1 ifDescr"), /eth1/);
  assert.ok(ports.length && Math.max(...ports) <= 65535, String(Math.max(...ports)));
});

test("clear counters leaves what SNMP reads alone", () => {
  const s = spec();
  s.nodes[0].ethernet = {"GigabitEthernet1/0/1": {speed: 10, duplex: "half"}};
  s.nodes[1].ethernet = {eth0: {speed: 10, duplex: "full"}};
  s.nodes[3].services = {traffic: [{to: "10.0.1.20", rate: 800000, size: 1000}]};
  s.nodes[4].services = {traffic: [{to: "10.0.0.20", rate: 800000, size: 1000}]};
  const {on, config} = open(s);
  config("R1", "snmp-server community c ro");
  on("PC", "wait 20");
  const read = () => +on("PC", "snmpget -v 2c -c c 10.0.0.1 ifInErrors.1").split("= ")[1];
  const before = read();
  assert.ok(before > 0, "a duplex mismatch under load gives input errors");
  on("R1", "clear counters");
  assert.ok(read() >= before);
  assert.ok(+on("R1", "show interfaces eth0").match(/(\d+) input errors/)[1] < before, "show counts from the clear");
});

test("half duplex collisions are printed once", () => {
  const s = spec();
  s.nodes[0].ethernet = {"GigabitEthernet1/0/1": {speed: 10, duplex: "half"}};
  s.nodes[1].ethernet = {eth0: {speed: 10, duplex: "full"}};
  s.nodes[3].services = {traffic: [{to: "10.0.1.20", rate: 800000, size: 1000}]};
  s.nodes[4].services = {traffic: [{to: "10.0.0.20", rate: 800000, size: 1000}]};
  const {on} = open(s);
  on("PC", "wait 20");
  assert.equal(on("SW", "show interfaces GigabitEthernet1/0/1").split("\n").filter(l => l.includes("collisions")).length, 1);
});

test("a device that stops answering shows no status or rates as current", () => {
  const {on, config} = open();
  config("R1", "snmp-server community c ro");
  config("NMS", "monitor interval 5", "monitor device 10.0.0.1 community c");
  on("NMS", "wait 30");
  assert.match(on("NMS", "show monitoring"), /answering[\s\S]*eth0 +up/);
  config("R1", "no snmp-server community c");
  on("NMS", "wait 30");
  const shown = on("NMS", "show monitoring");
  assert.match(shown, /no answer since \d+ s/);
  assert.match(shown, /eth0 +unknown +- +-/);
});

test("a capture says how many serial frames it left out", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pcap-"));
  const bin = new URL("../bin/opr-cli.mjs", import.meta.url).pathname, file = new URL("../../examples/serial-wan/spec.json", import.meta.url).pathname;
  const r = spawnSync("node", [bin, file, "R1", "--pcap", path.join(dir, "a.pcap"), "-c", "enable", "-c", "ping 10.2.0.10", "-c", "wait 40"], {encoding: "utf8"});
  assert.match(r.stderr, /\d+ frames on serial lines are not in it[\s\S]*--pcap-at DEVICE:PORT/);
  fs.rmSync(dir, {recursive: true});
});

test("NetFlow's clock starts where the capture's does", () => {
  const {backend, on, config} = open();
  config("R1", "ip flow-export version 9", "ip flow-export destination 10.0.0.10 2055", "interface eth0", "ip flow ingress", "exit");
  const records = [];
  on("PC", "wait 1");
  (backend.network().taps ||= new Set()).add((n, i, f) => { if (f.ip?.udp?.payload?.netflow) records.push(f.ip.udp.payload.netflow.seconds); });
  on("PC", "ping 10.0.1.20", "wait 60");
  assert.ok(records.length && records[0] >= Date.UTC(2026, 0, 1) / 1000, String(records[0]));
});

test("the reference gives no monitor session its own words", () => {
  const rows = fs.readFileSync(new URL("../../docs/cli-reference.md", import.meta.url), "utf8").split("\n").filter(l => l.startsWith("| `no monitor session"));
  assert.ok(rows.length);
  for (const row of rows) assert.doesNotMatch(row, /forget the devices/);
});

// Every "run on X" button in the monitoring lab's guide must be a command X accepts.
test("the buttons of the monitoring lab's guide run on the right device", async () => {
  const def = (await loadDefs()).find(d => d.id === "net-20-network-monitoring");
  const backend = freshBackend(def);
  applyConfig(def.answer, backend);
  const md = fs.readFileSync(new URL("../../docs/labs/net-20-network-monitoring.md", import.meta.url), "utf8");
  const html = renderGuide(md, def.nodes.map(n => n.name));
  const buttons = [...html.matchAll(/data-device="([^"]+)" data-cmd="([^"]+)"/g)].map(m => [m[1], m[2].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")]);
  assert.ok(buttons.length);
  const bad = [];
  for (const [device, command] of buttons) {
    const s = createSession(backend, device); s.exec("enable");
    if (!/^(show|ping|traceroute|snmp)/.test(command)) s.exec("configure terminal");
    if (/^(ip flow|ip address|speed|duplex|no shutdown)/.test(command)) s.exec("interface g0/0");
    const out = s.exec(command).output;
    if (/^% /m.test(out)) bad.push(`${device}: ${command} -> ${out.split("\n")[0]}`);
  }
  assert.deepEqual(bad, []);
});
