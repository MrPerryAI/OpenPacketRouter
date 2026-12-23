import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const lab = () => ({
  nodes: [
    {name: "SW", kind: "switch"},
    {name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24", eth1: "10.0.1.1/24"}},
    {name: "NMS", kind: "server", ifaces: {eth0: "10.0.0.10/24"}, gw: "10.0.0.1"},
    {name: "PC", kind: "host", ifaces: {eth0: "10.0.0.20/24"}, gw: "10.0.0.1"},
    {name: "SRV", kind: "server", ifaces: {eth0: "10.0.1.20/24"}, gw: "10.0.1.1"},
  ],
  links: [["SW:p1", "R1:eth0"], ["SW:p2", "NMS:eth0"], ["SW:p3", "PC:eth0"], ["R1:eth1", "SRV:eth0"]],
});
function open() {
  const backend = engineBackend(lab());
  const sessions = {};
  const on = (device, ...lines) => {
    const s = sessions[device] ||= (() => { const x = createSession(backend, device); x.exec("enable"); return x; })();
    let out = "";
    for (const line of lines) out = s.exec(line).output;
    return out;
  };
  const config = (device, ...lines) => {
    on(device, "configure terminal");
    for (const line of lines) assert.doesNotMatch(on(device, line), /^%/, `${device}: ${line}`);
    on(device, "end");
  };
  return {backend, on, config};
}
const monitored = () => {
  const x = open();
  x.config("R1", "access-list 10 permit 10.0.0.0 0.0.0.255", "snmp-server community netops ro 10", "snmp-server location Rack 2, top shelf",
    "snmp-server contact help desk", "snmp-server host 10.0.0.10 version 2c netops", "snmp-server enable traps", "ip flow-export version 9",
    "ip flow-export destination 10.0.0.10 2055", "interface eth0", "ip flow ingress", "exit");
  x.config("NMS", "netflow collector", "monitor interval 5", "monitor device 10.0.0.1 community netops");
  return x;
};

test("the settings appear in the running configuration and the spec, and can be removed", () => {
  const {on, config, backend} = monitored();
  const run = on("R1", "show running-config");
  for (const line of ["snmp-server community netops ro 10", "snmp-server location Rack 2, top shelf", "snmp-server host 10.0.0.10 version 2c netops",
    "snmp-server enable traps snmp", "snmp-server enable traps config", "ip flow-export destination 10.0.0.10 2055", " ip flow ingress"]) assert.ok(run.includes(line), line);
  assert.deepEqual(backend.exportSpec().nodes[1].management.flow.interfaces, {eth0: ["ingress"]});
  assert.equal(backend.exportSpec().nodes[2].services.monitor.devices[0].community, "netops");
  assert.match(on("NMS", "show running-config"), /netflow collector 2055\nmonitor interval 5\nmonitor device 10\.0\.0\.1 community netops/);
  assert.match(on("R1", "show snmp"), /netops.*read only.*access list 10/);
  config("R1", "no snmp-server community netops", "no snmp-server location", "no snmp-server contact", "no snmp-server host 10.0.0.10",
    "no snmp-server enable traps", "no ip flow-export destination", "no ip flow-export version", "interface eth0", "no ip flow ingress", "exit");
  assert.equal(backend.exportSpec().nodes[1].management?.snmp, undefined);
  assert.equal(backend.exportSpec().nodes[1].management?.flow, undefined);
});

test("version 3 is refused in plain words", () => {
  const {on} = open();
  on("R1", "configure terminal");
  assert.match(on("R1", "snmp-server user admin ops v3 auth sha secretpass"), /version 3 .*not simulated/);
  assert.match(on("R1", "snmp-server group ops v3 priv"), /not simulated/);
});

test("snmpget, snmpwalk and the monitoring server", () => {
  const {on, config} = monitored();
  assert.match(on("PC", "snmpget -v 2c -c netops 10.0.0.1 sysName"), /sysName\.0 = R1/);
  assert.match(on("PC", "snmpwalk -v 2c -c netops 10.0.0.1 ifOperStatus"), /ifOperStatus\.1 = up \(1\)\nifOperStatus\.2 = up \(1\)/);
  assert.match(on("PC", "snmpwalk -v 2c -c netops 10.0.0.1"), /sysLocation\.0 = Rack 2, top shelf/);
  assert.match(on("PC", "snmpget -v 2c -c guess 10.0.0.1 sysName"), /No answer/);
  config("PC", "traffic 10.0.1.20 rate 100kbit");
  on("PC", "wait 60");
  const shown = on("NMS", "show monitoring");
  assert.match(shown, /R1 \(10\.0\.0\.1\): answering/);
  assert.match(shown, /eth1 +up +\S+ \S+ +\d+\.\d kbit\/s/);
  assert.match(on("NMS", "show netflow"), /10\.0\.0\.20 +10\.0\.1\.20 +UDP +9/);
  assert.match(on("R1", "show ip cache flow"), /10\.0\.0\.20 +10\.0\.1\.20 +UDP/);
  assert.match(on("PC", "show traffic"), /10\.0\.1\.20 +100\.0 kbit\/s/);
  const eth1 = on("R1", "show interfaces eth1");
  assert.match(eth1, /30 second output rate 1\d{5} bits\/sec, 1\d packets\/sec/);
  assert.match(eth1, /0 input errors, 0 CRC, 0 runts, 0 giants/);
  on("R1", "clear counters");
  assert.match(on("R1", "show interfaces eth1"), /\n  0 packets input, 0 bytes/);
  assert.match(on("PC", "no traffic"), /^$/);
  assert.match(on("PC", "show traffic"), /No traffic/);
});

test("saved configurations come back after a reload, with traps for the link", () => {
  const {on, config} = monitored();
  on("R1", "write memory");
  on("R1", "reload"); on("R1", "");
  assert.match(on("R1", "enable", "show running-config"), /snmp-server community netops/);
  on("R1", "wait 10");
  config("R1", "interface eth1", "shutdown", "exit");
  on("R1", "wait 10");
  assert.match(on("NMS", "show monitoring"), /Last trap: (link down on eth1|configuration changed)/);
});

test("opr-cli --pcap writes a capture of the session", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pcap-")), file = path.join(dir, "spec.json"), out = path.join(dir, "out.pcap");
  fs.writeFileSync(file, JSON.stringify(lab()));
  const bin = new URL("../bin/opr-cli.mjs", import.meta.url).pathname;
  const said = execFileSync("node", [bin, file, "PC", "--pcap", out, "-c", "ping 10.0.1.20"], {encoding: "utf8"});
  assert.match(said, /Reply|received/i);
  assert.equal(fs.readFileSync(out).readUInt32LE(0), 0xa1b2c3d4);
  fs.rmSync(dir, {recursive: true});
});
