import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const spec = () => ({version: 1, nodes: [
  {name: "R1", kind: "router", ifaces: {eth0: "10.1.0.1/24", eth1: "203.0.113.1/30"}, routes: [["0.0.0.0/0", "203.0.113.2"]]},
  {name: "ISP", kind: "router", ifaces: {eth0: "203.0.113.2/30", eth1: "198.51.100.2/30"}},
  {name: "R2", kind: "router", ifaces: {eth0: "198.51.100.1/30", eth1: "10.2.0.1/24"}, routes: [["0.0.0.0/0", "198.51.100.2"]]},
  {name: "H1", kind: "host", ifaces: {eth0: "10.1.0.10/24"}, gw: "10.1.0.1"},
  {name: "H2", kind: "host", ifaces: {eth0: "10.2.0.10/24"}, gw: "10.2.0.1"},
], links: [["H1:eth0", "R1:eth0"], ["R1:eth1", "ISP:eth0"], ["ISP:eth1", "R2:eth0"], ["R2:eth1", "H2:eth0"]]});

function lab() {
  const backend = engineBackend(spec());
  const open = name => { const s = createSession(backend, name); return {s, run: (...lines) => lines.map(l => s.exec(l).output).join("\n")}; };
  return {backend, r1: open("R1"), r2: open("R2"), isp: open("ISP"), h1: open("H1")};
}
const END = {R1: ["172.16.0.1", "203.0.113.1", "eth1", "198.51.100.1", "10.2.0.0"], R2: ["172.16.0.2", "198.51.100.1", "eth0", "203.0.113.1", "10.1.0.0"]};
function tunnel(d, name, extra = []) {
  const [address, , source, destination, far] = END[name];
  return d.run("enable", "configure terminal", "interface tunnel 0", `ip address ${address} 255.255.255.252`, `tunnel source ${source}`, `tunnel destination ${destination}`, "tunnel mode gre ip", ...extra,
    "exit", `ip route ${far} 255.255.255.0 tunnel0`, "end");
}
const both = (extra = []) => { const l = lab(); assert.doesNotMatch(tunnel(l.r1, "R1", extra), /%/); assert.doesNotMatch(tunnel(l.r2, "R2", extra), /%/); return l; };

test("a tunnel built by commands carries traffic, and the running config says it", () => {
  const {r1, h1, backend} = both(["tunnel key 7", "keepalive 5 3", "ip mtu 1400"]);
  assert.match(h1.run("ping 10.2.0.10"), /4 answered/);
  const cfg = r1.run("show running-config");
  const block = cfg.slice(cfg.indexOf("interface Tunnel0"), cfg.indexOf("!", cfg.indexOf("interface Tunnel0")));
  assert.deepEqual(block.trim().split("\n").map(x => x.trim()), ["interface Tunnel0", "ip address 172.16.0.1 255.255.255.252",
    "ip mtu 1400", "keepalive 5 3", "tunnel source eth1", "tunnel destination 198.51.100.1", "tunnel key 7"]);
  assert.match(cfg, /ip route 10\.2\.0\.0 255\.255\.255\.0 Tunnel0/);
  const node = backend.spec().nodes[0];
  assert.deepEqual(node.tunnels.Tunnel0, {source: "eth1", destination: "198.51.100.1", key: 7, mtu: 1400, keepalive: {seconds: 5, retries: 3}});
  assert.equal(node.ifaces.Tunnel0, "172.16.0.1/30");
});

test("show commands give the tunnel's state and why it is down", () => {
  const {r1, r2} = both();
  let out = r1.run("show interfaces tunnel 0");
  assert.match(out, /Tunnel0 is up, line protocol is up/);
  assert.match(out, /Tunnel source 203\.0\.113\.1 \(eth1\), destination 198\.51\.100\.1/);
  assert.match(out, /GRE over IPv4.*MTU 1476/s);
  assert.match(out, /Keepalive is not set/);
  assert.match(r1.run("show ip interface brief"), /Tunnel0\s+172\.16\.0\.1.*up\s+up/);
  r1.run("configure terminal", "interface tunnel0", "no tunnel destination", "end");
  out = r1.run("show interfaces tunnel0");
  assert.match(out, /Tunnel0 is up, line protocol is down/); assert.match(out, /Down because no tunnel destination is configured/);
  assert.match(r1.run("show ip interface brief"), /Tunnel0\s+172\.16\.0\.1.*up\s+down/);
  r1.run("configure terminal", "interface tunnel0", "shutdown", "end");
  assert.match(r1.run("show interfaces tunnel0"), /administratively down/);
  assert.match(r2.run("enable", "show interfaces tunnel0"), /line protocol is up/, "without keepalives the far end does not notice");
});

test("keepalives notice the far end, and the settings can be removed", () => {
  const {r1, r2, backend} = both(["keepalive 2 2"]);
  r2.run("configure terminal", "interface tunnel0", "shutdown", "end");
  assert.match(r1.run("show interfaces tunnel0"), /line protocol is down[\s\S]*keepalives/);
  r1.run("configure terminal", "interface tunnel0", "no keepalive", "tunnel key 9", "no tunnel key", "no ip mtu", "end");
  assert.match(r1.run("show interfaces tunnel0"), /line protocol is up/);
  assert.deepEqual(backend.spec().nodes[0].tunnels.Tunnel0, {source: "eth1", destination: "198.51.100.1"});
});

test("a ping can set the don't-fragment bit", () => {
  const {r1, h1} = both();
  assert.match(r1.run("ping 10.2.0.10 size 1472 df-bit"), /fragmentation needed/);
  assert.match(r1.run("ping 10.2.0.10 size 1472"), /5 answered/);
  assert.match(r1.run("ping 10.2.0.10 size 1400 df-bit"), /5 answered/);
});

test("no interface tunnel removes it and the routes out of it", () => {
  const {r1, backend} = both();
  assert.doesNotMatch(r1.run("configure terminal", "no interface tunnel0", "end"), /%/);
  const node = backend.spec().nodes[0];
  assert.equal(node.tunnels, undefined); assert.equal(node.ifaces.Tunnel0, undefined); assert.equal(node.routes, undefined);
  assert.doesNotMatch(r1.run("show running-config"), /Tunnel/);
});

test("tunnel commands say where they belong", () => {
  const {r1, h1} = lab();
  assert.match(r1.run("enable", "configure terminal", "interface eth0", "tunnel destination 198.51.100.1"), /tunnel interface/);
  assert.match(r1.run("interface tunnel 0", "tunnel source tunnel0"), /own source|cannot be a tunnel/);
  assert.match(r1.run("tunnel source 10.9.9.9", "end", "show interfaces tunnel0"), /line protocol is down/);
  assert.match(r1.run("configure terminal", "ip route 10.2.0.0 255.255.255.0 tunnel5"), /%/);
});

test("OSPF over a tunnel, and the recursive routing message", () => {
  const {r1, r2, h1} = both();
  for (const [d, lan] of [[r1, "10.1.0.0"], [r2, "10.2.0.0"]]) d.run("configure terminal", `no ip route ${END[d === r1 ? "R1" : "R2"][4]} 255.255.255.0 Tunnel0`, "router ospf 1", `network ${lan} 0.0.0.255 area 0`, "network 172.16.0.0 0.0.0.3 area 0", "end");
  assert.match(r1.run("show ip ospf neighbor"), /FULL.*Tunnel0/i);
  assert.match(r1.run("show ip ospf interface brief"), /Tunnel0.*\s1000\s/);
  assert.match(h1.run("ping 10.2.0.10"), /4 answered/);
  r1.run("terminal monitor");
  const out = r2.run("configure terminal", "router ospf 1", "network 198.51.100.0 0.0.0.3 area 0", "end") + r1.run("show interfaces tunnel0", "show logging");
  assert.match(out, /recursive routing/);
});

test("SNMP reports a working tunnel as up and counts what crosses it, with and without a shutdown", () => {
  const {r1, r2, h1} = both();
  r1.run("configure terminal", "snmp-server community lab ro", "end");
  const walk = what => { const names = h1.run("snmpwalk -v 2c -c lab 10.1.0.1 ifDescr"), n = /ifDescr\.(\d+) = .*tunnel0/i.exec(names)[1];
    return new RegExp(`${what}\\.${n} = (.*)`).exec(h1.run(`snmpwalk -v 2c -c lab 10.1.0.1 ${what}`))[1]; };
  assert.match(walk("ifOperStatus"), /up/);
  const before = +/\d+$/.exec(walk("ifOutOctets"))[0];
  assert.match(h1.run("ping 10.2.0.10"), /4 answered/);
  assert.equal(/\d+$/.exec(walk("ifOutOctets"))[0] - before, +/\d+$/.exec(walk("ifInOctets"))[0] - 0);
  assert.ok(/\d+$/.exec(walk("ifOutOctets"))[0] - before >= 4 * 28);
  r1.run("configure terminal", "interface tunnel 0", "shutdown", "end");
  assert.match(walk("ifOperStatus"), /down/); assert.match(walk("ifAdminStatus"), /down/);
});

test("a tunnel counts a packet it splits once, by the size of its pieces", () => {
  const {r1, h1, backend} = both();
  const octets = () => [...backend.network()?.ifStats ?? []].find(([key]) => /^R1:tunnel0$/i.test(key))?.[1] ?? {outOctets: 0, outPackets: 0};
  const before = {...octets()};
  assert.match(h1.run("ping 10.2.0.10 size 1472"), /4 answered/);
  const now = octets(), packets = now.outPackets - before.outPackets;
  assert.equal(packets, 8);   // four pings of 1500 bytes, two pieces each
  assert.equal(now.outOctets - before.outOctets, 4 * (1500 + 20));
});
