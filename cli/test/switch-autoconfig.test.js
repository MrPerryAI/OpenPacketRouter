// `ipv6 address autoconfig` on a switch's VLAN interface, typed while the network runs.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {linuxCommands} from "../src/backends/linux.js";
import {uciCommands} from "../src/backends/openwrt.js";

const lab = model => engineBackend({version: 1, nodes: [
  {name: "R", kind: "router", ifaces6: {eth0: "2001:db8:1::1/64"}, ra: {eth0: {prefix: "2001:db8:1::/64"}}},
  {name: "S", kind: "switch", ...(model ? {model} : {vlans: {}})}, {name: "PC", kind: "host", ifaces: {eth0: "dhcp"}}],
links: model ? [["R:eth0", "S:FastEthernet0/1"], ["PC:eth0", "S:FastEthernet0/2"]] : [["R:eth0", "S:p1"], ["PC:eth0", "S:p2"]]});
const at = (b, device, ...lines) => { const s = createSession(b, device, {mode: "config"}); return lines.map(line => { const out = s.exec(line).output; assert.doesNotMatch(out, /^%/m, line); return out; }).at(-1); };

for (const model of [null, "S24"]) test(`autoconfig leaves a running switch running and gets an address (${model || "no model"})`, () => {
  const b = lab(model);
  at(b, "S", "interface vlan 1", "ip address 10.0.0.2 255.255.255.0", "no shutdown");
  b.network().settle?.(60);
  const running = b.network().nodes.get("S"), learned = running.table && [...running.table.keys?.() || []].length;
  at(b, "S", "interface vlan 1", "ipv6 address autoconfig");
  assert.equal(b.network().nodes.get("S"), running, "the switch was not restarted");
  assert.ok(!learned || [...running.table.keys()].length >= learned, "it keeps its MAC table");
  b.network().settle(10);
  assert.match(at(b, "S", "do show ipv6 interface vlan1"), /2001:db8:1:/i);
  at(b, "S", "interface vlan 1", "no ipv6 address autoconfig");
  assert.equal(b.network().nodes.get("S"), running);
  assert.doesNotMatch(at(b, "S", "do show ipv6 interface brief"), /2001:db8:1:/i);
});

test("a VLAN interface with only autoconfig is listed, exported with a note, and cleared by no ipv6 address", () => {
  const b = lab();
  at(b, "S", "vlan 10", "exit", "interface vlan 10", "ipv6 address autoconfig");
  assert.match(at(b, "S", "do show ip interface brief"), /vlan10/i);
  assert.doesNotMatch(createSession(b, "S").exec("show ipv6 interface vlan10").output, /no interface/);
  const model = b.getConfig("S");
  for (const lines of [linuxCommands(model, {kind: "switch"}), uciCommands(model)]) assert.match([].concat(lines).join("\n"), /# vlan10 .*left out/i);
  at(b, "S", "interface vlan 10", "no ipv6 address");
  assert.equal(b.spec().nodes.find(n => n.name === "S").slaac, undefined);
});
