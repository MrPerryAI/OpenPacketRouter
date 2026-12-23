// The command prompt of a PC or server with IPv6 (ipconfig, ipv6config, ping and tracert to an address or a name) and netstat.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {validateSpec} from "../../engine/src/spec.js";

const spec = () => ({version: 1, nodes: [
  {name: "PC", kind: "host", model: "PC"},
  {name: "R", kind: "router", model: "R2"},
  {name: "S", kind: "server", model: "SERVER"},
], links: [["PC:FastEthernet0", "R:GigabitEthernet0/0"], ["R:GigabitEthernet0/1", "S:GigabitEthernet0"]]});

function lab(extra = {}) {
  const backend = engineBackend(spec()), sessions = {};
  const at = (device, ...lines) => {
    const s = sessions[device] ??= createSession(backend, device);
    if (s.mode === "user") s.exec("enable");
    let out = "";
    for (const line of lines) out = s.exec(line).output;
    return out;
  };
  const config = (device, ...lines) => { for (const line of ["configure terminal", ...lines, "end"]) assert.doesNotMatch(at(device, line), /^\s*(\^|%)/m, `${device}: ${line}`); };
  config("R", "interface g0/0", "ip address 10.0.0.1 255.255.255.0", "ipv6 address 2001:db8:1::1/64", "no shutdown",
    "interface g0/1", "ip address 10.0.1.1 255.255.255.0", "ipv6 address 2001:db8:2::1/64", "no shutdown");
  config("PC", "interface fa0", "ip address 10.0.0.10 255.255.255.0", "ipv6 address 2001:db8:1::10/64", "exit",
    "ip default-gateway 10.0.0.1", "ipv6 route ::/0 2001:db8:1::1", ...(extra.pc || []));
  config("S", "interface gi0", "ip address 10.0.1.10 255.255.255.0", "ipv6 address 2001:db8:2::10/64", "exit",
    "ip default-gateway 10.0.1.1", "ipv6 route ::/0 2001:db8:2::1", ...(extra.server || []));
  return {backend, at, config};
}

test("ipconfig shows the link-local address, the IPv6 address and both gateways", () => {
  const {at} = lab();
  for (const cmd of ["ipconfig", "ipconfig /all"]) {
    const out = at("PC", cmd);
    assert.match(out, /Link-local IPv6 \.* fe80::ff:fe00:1\n/);
    assert.match(out, /IPv6 address \.* 2001:db8:1::10\n/);
    assert.match(out, /IPv4 address \.* 10\.0\.0\.10\n/);
    assert.match(out, /Default gateway \.* 2001:db8:1::1\n +10\.0\.0\.1/);
  }
  const json = JSON.parse(at("PC", "ipconfig | json"));
  assert.deepEqual(json.adapters[0].ipv6, {linkLocal: "fe80::ff:fe00:1", addresses: ["2001:db8:1::10/64"], gateway: "2001:db8:1::1"});
});

test("a PC without IPv6 has no IPv6 lines, and ipv6config says so", () => {
  const backend = engineBackend({version: 1, nodes: [{name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}], links: [["A:eth0", "B:eth0"]]});
  const s = createSession(backend, "A");
  assert.doesNotMatch(s.exec("ipconfig").output, /IPv6/);
  assert.match(s.exec("ipv6config").output, /IPv6 is not set up/);
});

test("ipv6config lists only the IPv6 settings", () => {
  const out = lab().at("PC", "ipv6config");
  assert.match(out, /fe80::ff:fe00:1/);
  assert.match(out, /2001:db8:1::10\/64/);
  assert.match(out, /2001:db8:1::1\n|2001:db8:1::1$/);
  assert.doesNotMatch(out, /10\.0\.0\./);
});

test("an address learned from a router advertisement and its link-local gateway are shown", () => {
  const {at, config} = lab();
  config("R", "interface g0/1", "ipv6 nd prefix 2001:db8:2::/64");
  config("S", "no ipv6 route ::/0 2001:db8:2::1", "interface gi0", "no ipv6 address", "ipv6 address autoconfig");
  at("S", "wait 10");
  const out = at("S", "ipconfig");
  assert.match(out, /IPv6 address \.* 2001:db8:2:[0-9a-f:]+\n/);
  assert.match(out, /Default gateway \.* fe80::/);
});

test("tracert and traceroute take an IPv6 address", () => {
  const {at} = lab();
  for (const word of ["tracert", "traceroute"]) {
    const out = at("PC", `${word} 2001:db8:2::10`);
    assert.match(out, /1 +2001:db8:1::1/);
    assert.match(out, /2001:db8:2::10.*destination reached/);
  }
});

test("ping and tracert take a name that the DNS server answers with an IPv6 address", () => {
  const {at, backend} = lab({server: ["ip dns server", "ip host files.lan 2001:db8:2::10"], pc: ["ip name-server 10.0.1.10"]});
  assert.equal(validateSpec(backend.exportSpec()).ok, true);
  assert.match(at("PC", "ping files.lan"), /files\.lan is 2001:db8:2::10[\s\S]*4 sent, 4 answered/);
  assert.match(at("PC", "tracert files.lan"), /destination reached/);
});

test("netstat lists open connections, and -a adds the listening ports", () => {
  const {at, backend} = lab({server: ["ip dns server"]});
  assert.doesNotMatch(at("S", "netstat"), /LISTENING/);
  const all = at("S", "netstat -a");
  assert.match(all, /Proto +Local address +Foreign address +State/);
  assert.match(all, /UDP +0\.0\.0\.0:53 +\*:\*/);
  for (const cmd of ["netstat -n", "netstat -an"]) assert.match(at("S", cmd), /Active connections/);
  // a connection that is open while it is looked at
  const net = backend.network(), server = net.node("S");
  server.services.tcp = {7: "echo"};
  assert.match(at("S", "netstat -a"), /TCP +0\.0\.0\.0:7 +0\.0\.0\.0:0 +LISTENING/);
  net.node("PC").tcpConns = new Map([["x", {laddr: "10.0.0.10", lport: 49152, raddr: "10.0.1.10", rport: 7, state: "ESTABLISHED"}]]);
  assert.match(at("PC", "netstat"), /TCP +10\.0\.0\.10:49152 +10\.0\.1\.10:7 +ESTABLISHED/);
});

test("ipconfig writes IPv6 addresses without the prefix length, as Windows does", () => {
  const out = lab().at("PC", "ipconfig");
  assert.match(out, /IPv6 address \.* 2001:db8:1::10\n/);
  assert.doesNotMatch(out, /\/64/);
});

test("an IPv6 address may be typed or named in capitals", () => {
  const {at} = lab({server: ["ip dns server", "ip host up.lan 2001:DB8:2::10"], pc: ["ip name-server 10.0.1.10"]});
  for (const dst of ["up.lan", "2001:DB8:2::10"]) {
    assert.match(at("PC", `ping ${dst}`), /4 sent, 4 answered/, dst);
    assert.match(at("PC", `tracert ${dst}`), /destination reached/, dst);
  }
});

test("portscan of a name with an IPv6 address says it is not simulated", () => {
  const {at} = lab({server: ["ip dns server", "ip host six.lan 2001:db8:2::10"], pc: ["ip name-server 10.0.1.10"]});
  const out = at("PC", "portscan six.lan");
  assert.match(out, /six\.lan has an IPv6 address, and TCP over IPv6 is not simulated/);
  assert.doesNotMatch(out, /bad IPv4/);
});

test("netstat takes -na and -ano", () => {
  const {at} = lab({server: ["ip dns server"]});
  assert.match(at("S", "netstat -na"), /UDP +0\.0\.0\.0:53/);
  assert.match(at("S", "netstat -ano"), /UDP +0\.0\.0\.0:53[\s\S]*Process numbers are not simulated/);
});

for (const protocol of ["telnet", "ssh"]) {
  test(`netstat lists an open ${protocol} session on both ends, and drops it at sign out`, () => {
    const {at, backend, config} = lab();
    const port = protocol === "ssh" ? 22 : 23;
    const vty = protocol === "ssh" ? ["hostname Files", "ip domain-name lab.test", "crypto key generate rsa modulus 2048", "username ann password pw1", "line vty 0 4", "login local", "transport input ssh"]
      : ["line vty 0 4", "password pw1", "login", "transport input telnet"];
    config("S", ...vty);
    const pc = createSession(backend, "PC");
    pc.exec(protocol === "ssh" ? "ssh -l ann 10.0.1.10" : "telnet 10.0.1.10");
    assert.match(pc.exec("pw1").output, /Connected to/);
    const client = at("PC", "netstat"), server = createSession(backend, "S").exec("netstat").output;
    const lport = client.match(new RegExp(`TCP +10\\.0\\.0\\.10:(\\d+) +10\\.0\\.1\\.10:${port} +ESTABLISHED`))?.[1];
    assert.ok(lport, client);
    assert.match(server, new RegExp(`TCP +10\\.0\\.1\\.10:${port} +10\\.0\\.0\\.10:${lport} +ESTABLISHED`));
    pc.exec("exit");
    assert.doesNotMatch(at("PC", "netstat"), /ESTABLISHED/);
    assert.doesNotMatch(createSession(backend, "S").exec("netstat").output, /ESTABLISHED/);
  });
}

for (const protocol of ["ssh", "telnet"]) test(protocol + " through PAT ends when the client reloads", () => {
  const {at, backend, config} = lab();
  config("R", "access-list 1 permit any", "ip nat inside source list 1 interface g0/1 overload",
    "interface g0/0", "ip nat inside", "interface g0/1", "ip nat outside");
  config("S", "hostname Files", "ip domain-name lab.test", "crypto key generate rsa modulus 2048", "username ann password pw1", "line vty 0 4", "login local", "transport input all");
  const pc = createSession(backend, "PC");
  pc.exec(protocol === "ssh" ? "ssh -l ann 10.0.1.10" : "telnet 10.0.1.10");
  if (protocol === "telnet") pc.exec("ann");
  assert.match(pc.exec("pw1").output, /Connected to/);
  const server = at("S", "netstat");
  assert.match(at("PC", "reload", "yes", ""), /Reloaded/);
  assert.doesNotMatch(at("S", "netstat"), /ESTABLISHED/);
  assert.doesNotMatch(at("PC", "netstat"), /ESTABLISHED/);
  assert.equal(pc.closed, true);
  assert.match(server, /10\.0\.1\.1:\d+ +ESTABLISHED/);
});
