// DHCP and DNS from the CLI: pools keep their names, masks and leases; several helper addresses; the resolver setting;
// the PC command prompt (ipconfig, nslookup, tracert); names in ping; show ip dhcp pool/binding, show hosts, clear ip dhcp binding.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {ROOT} from "./helpers.js";

const load = name => JSON.parse(fs.readFileSync(path.join(ROOT, "examples", name, "spec.json"), "utf8"));
const run = (s, ...lines) => lines.map(l => s.exec(l).output);
const node = (b, name) => b.spec().nodes.find(n => n.name === name);

test("ip name-server: command, spec key, running-config and removal", () => {
  const b = engineBackend(load("dhcp-router")), s = createSession(b, "PC1", {mode: "config"});
  assert.equal(s.exec("ip name-server 10.1.0.53").output, "");
  assert.equal(node(b, "PC1").nameServer, "10.1.0.53");
  assert.match(createSession(b, "PC1", {mode: "priv"}).exec("show running-config").output, /\nip name-server 10\.1\.0\.53\n/);
  assert.match(s.exec("no ip name-server").output, /^$/);
  assert.equal(node(b, "PC1").nameServer, undefined);
  assert.match(s.exec("no ip name-server").output, /No name server/);
});

test("pool names, a relay pool's default mask and a per-pool lease survive unrelated edits", () => {
  const spec = load("dhcp-router"); delete spec.nodes.find(n => n.name === "DHCP").services.dhcp;
  const b = engineBackend(spec), s = createSession(b, "DHCP", {mode: "config"});
  run(s, "ip dhcp pool STAFF", "range 10.0.0.100 10.0.0.110", "lease 7200", "exit", "ip dhcp pool LAB", "range 10.1.0.100 10.1.0.110", "default-router 10.1.0.1", "lease 120", "exit");
  let svc = node(b, "DHCP").services.dhcp;
  assert.equal(svc.name, "STAFF"); assert.equal(svc.lease, 7200);
  assert.deepEqual(svc.pools[0].name, "LAB"); assert.equal(svc.pools[0].lease, 120); assert.equal(svc.pools[0].mask, undefined);
  run(s, "ip host a.lan 10.0.0.1");   // unrelated edits rebuild the node from the model
  svc = node(b, "DHCP").services.dhcp;
  assert.equal(svc.name, "STAFF"); assert.equal(svc.pools.length, 1, "the pool without a mask is not dropped");
  const text = createSession(b, "DHCP", {mode: "priv"}).exec("show running-config").output;
  assert.match(text, /ip dhcp pool STAFF/); assert.match(text, /ip dhcp pool LAB/);
});

test("a router with two pools hands out the right lease to each LAN; show ip dhcp pool and binding say so", () => {
  const spec = {version: 1, name: "two", nodes: [
    {name: "R", kind: "router", ifaces: {a: "10.0.1.1/24", b: "10.0.2.1/24"}},
    {name: "SA", kind: "switch"}, {name: "SB", kind: "switch"},
    {name: "PA", kind: "host", ifaces: {eth0: "dhcp"}}, {name: "PB", kind: "host", ifaces: {eth0: "dhcp"}},
  ], links: [["R:a", "SA:p1"], ["PA:eth0", "SA:p2"], ["R:b", "SB:p1"], ["PB:eth0", "SB:p2"]]};
  const b = engineBackend(spec), s = createSession(b, "R", {mode: "config"});
  run(s, "ip dhcp pool A", "range 10.0.1.50 10.0.1.60", "default-router 10.0.1.1", "lease 300", "exit", "ip dhcp pool B", "range 10.0.2.50 10.0.2.60", "lease 900", "exit");
  const p = createSession(b, "R", {mode: "priv"});
  const pools = JSON.parse(p.exec("show ip dhcp pool | json").output);
  assert.deepEqual(pools.map(x => [x.name, x.interface, x.network, x.lease, x.leased]), [["A", "a", "10.0.1.0/24", 300, 1], ["B", "b", "10.0.2.0/24", 900, 1]]);
  assert.match(p.exec("show ip dhcp pool").output, /Pool A[^]*directly attached: a[^]*1 leased/);
  const rows = JSON.parse(p.exec("show ip dhcp binding | json").output);
  assert.deepEqual(rows.map(r => [r.pool, r.lease]), [["A", 300], ["B", 900]]);
  assert.match(p.exec("show ip dhcp binding").output, /Address\s+Client MAC\s+Pool\s+Lease/);
  assert.match(p.exec("clear ip dhcp binding *").output, /Cleared 2 bindings/);
  assert.match(p.exec("show ip dhcp binding").output, /No addresses handed out/);
});

test("ip helper-address twice on one interface: two servers, and the plain form when there is one", () => {
  const b = engineBackend(load("dhcp-relay")), s = createSession(b, "R1", {mode: "config"});
  run(s, "interface lan", "ip helper-address 10.0.0.1", "ip helper-address 10.0.0.2");
  assert.deepEqual(node(b, "R1").services.dhcpRelay, {helpers: {lan: ["10.0.0.1", "10.0.0.2"]}});
  const text = createSession(b, "R1", {mode: "priv"}).exec("show running-config").output;
  assert.match(text, / ip helper-address 10\.0\.0\.1\n ip helper-address 10\.0\.0\.2/);
  run(s, "no ip helper-address 10.0.0.2");
  assert.deepEqual(node(b, "R1").services.dhcpRelay, {server: "10.0.0.1", clients: ["lan"]});
});

test("a PC's command prompt: ipconfig, /all, /release, /renew, nslookup, tracert, ping by name", () => {
  const b = engineBackend(load("dhcp-router")), pc = createSession(b, "PC1", {mode: "priv"});
  const ip = pc.exec("ipconfig").output;
  assert.match(ip, /IPv4 address \.+ 10\.0\.0\.100/); assert.match(ip, /Default gateway \.+ 10\.0\.0\.1/);
  const all = pc.exec("ipconfig /all").output;
  assert.match(all, /DHCP state \.+ bound/); assert.match(all, /DHCP server \.+ 10\.0\.0\.2/); assert.match(all, /Lease time \.+ 3600 s/); assert.match(all, /DNS servers: 10\.1\.0\.53 \(from DHCP\)/);
  const json = JSON.parse(pc.exec("ipconfig /all | json").output);
  assert.equal(json.adapters[0].dhcp.server, "10.0.0.2"); assert.deepEqual(json.dnsServers, [{address: "10.1.0.53", source: "dhcp"}]);
  const ns = pc.exec("nslookup www.school.lan").output;
  assert.match(ns, /Server:  10\.1\.0\.53\nName:    www\.school\.lan\nAddress: 10\.1\.0\.53/);
  assert.match(pc.exec("nslookup nope.school.lan").output, /unknown host/);
  const ping = pc.exec("ping www.school.lan").output;
  assert.match(ping, /www\.school\.lan is 10\.1\.0\.53 \(name server 10\.1\.0\.53 answered\)\nReply from 10\.1\.0\.53/);
  assert.match(pc.exec("tracert www.school.lan").output, /^Route to www\.school\.lan \(10\.1\.0\.53/);
  assert.match(pc.exec("ping nope.school.lan").output, /unknown host/);
  assert.match(pc.exec("ipconfig /release").output, /Released 10\.0\.0\.100 on eth0/);
  assert.match(pc.exec("ipconfig").output, /IPv4 address \.+ none yet/);
  assert.match(pc.exec("ipconfig /renew").output, /Renewed: 10\.0\.0\.\d+ from DHCP server 10\.0\.0\.2, lease 3600 s/);
  assert.match(pc.exec("ipconfig /renew").output, /Renewed/);
  assert.equal(JSON.parse(createSession(b, "PC1", {mode: "priv"}).exec("show hosts | json").output).nameServers[0].address, "10.1.0.53");
});

test("no name server: ping by name says so, and says it before sending anything", () => {
  const spec = load("dhcp-router"); node({spec: () => spec}, "R1");
  const b = engineBackend({...spec, nodes: spec.nodes.map(n => n.name === "DHCP" ? {...n, services: {...n.services, dhcp: {...n.services.dhcp, dns: undefined}}} : n)});
  const pc = createSession(b, "PC1", {mode: "priv"});
  assert.match(pc.exec("ping www.school.lan").output, /ping www\.school\.lan: no name server configured/);
  assert.match(pc.exec("nslookup www.school.lan").output, /no name server configured/);
  run(createSession(b, "PC1", {mode: "config"}), "ip name-server 10.1.0.53");
  assert.match(createSession(b, "PC1", {mode: "priv"}).exec("ping www.school.lan").output, /Reply from 10\.1\.0\.53/);
});

test("an unknown word is looked up for real, without a fake delay", () => {
  const b = engineBackend(load("dhcp-router")), pc = createSession(b, "PC1", {mode: "priv"});
  const r = pc.exec("www.school.lan");
  assert.equal(r.delayMs, undefined);
  assert.match(r.output, /Unknown command "www\.school\.lan"[^]*= 10\.1\.0\.53, name server 10\.1\.0\.53[^]*ping www\.school\.lan/);
  const none = createSession(engineBackend(load("routed-lan-dns")), "R1", {mode: "priv"}).exec("missing");
  assert.match(none.output, /no name server configured/);
});

test("a Layer 3 switch: ip address dhcp and ip helper-address on SVIs, through the running config", () => {
  const spec = {version: 1, name: "l3sw", nodes: [
    {name: "SW", kind: "switch", vlans: {p1: {access: 10}, p2: {access: 20}}, ifaces: {vlan10: "10.0.10.1/24", vlan20: "10.0.20.1/24"}},
    {name: "UP", kind: "router", ifaces: {a: "10.0.10.2/24"}},
  ], links: [["UP:a", "SW:p1"], ["SW:p2", "UP:a2"]]};
  spec.nodes[1].ifaces.a2 = "10.0.20.2/24";
  const b = engineBackend(spec), s = createSession(b, "SW", {mode: "config"});
  assert.equal(run(s, "interface vlan20", "ip helper-address 10.0.10.2", "ip helper-address 10.0.10.3", "exit", "interface vlan10", "ip address dhcp").join(""), "");
  assert.deepEqual(node(b, "SW").ifaces, {vlan10: "dhcp", vlan20: "10.0.20.1/24"});
  assert.deepEqual(node(b, "SW").services, {dhcpRelay: {helpers: {vlan20: ["10.0.10.2", "10.0.10.3"]}}});
  const text = createSession(b, "SW", {mode: "priv"}).exec("show running-config").output;
  assert.match(text, /interface vlan10\n ip address dhcp/); assert.match(text, /interface vlan20\n[^!]*ip helper-address 10\.0\.10\.2\n ip helper-address 10\.0\.10\.3/);
});
