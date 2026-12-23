import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const spec = () => ({version: 1, nodes: [
  {name: "R1", kind: "router", ifaces: {eth0: "10.1.0.1/24", eth1: "203.0.113.1/30"}, gw: "203.0.113.2"},
  {name: "ISP", kind: "router", ifaces: {eth0: "203.0.113.2/30", eth1: "198.51.100.2/30"}},
  {name: "R2", kind: "router", ifaces: {eth0: "198.51.100.1/30", eth1: "10.2.0.1/24"}, gw: "198.51.100.2"},
  {name: "H1", kind: "host", ifaces: {eth0: "10.1.0.10/24"}, gw: "10.1.0.1"},
  {name: "H2", kind: "host", ifaces: {eth0: "10.2.0.10/24"}, gw: "10.2.0.1"},
], links: [["H1:eth0", "R1:eth0"], ["R1:eth1", "ISP:eth0"], ["ISP:eth1", "R2:eth0"], ["R2:eth1", "H2:eth0"]]});

function lab(start = spec()) {
  const backend = engineBackend(start);
  const open = name => { const s = createSession(backend, name); return {s, run: (...lines) => lines.map(l => s.exec(l).output).join("\n")}; };
  return {backend, r1: open("R1"), r2: open("R2"), h1: open("H1")};
}
const END = {R1: {peer: "198.51.100.1", out: "eth1", mine: "10.1.0.0 0.0.0.255", theirs: "10.2.0.0 0.0.0.255"},
  R2: {peer: "203.0.113.1", out: "eth0", mine: "10.2.0.0 0.0.0.255", theirs: "10.1.0.0 0.0.0.255"}};
const isakmp = (end, key = "Sekret-7b") => ["crypto isakmp policy 10", "encryption aes 256", "hash sha256", "authentication pre-share", "group 14", "lifetime 3600", "exit",
  `crypto isakmp key ${key} address ${end.peer}`, "crypto ipsec transform-set TS esp-aes 256 esp-sha256-hmac", "exit",
  `access-list 110 permit ip ${end.mine} ${end.theirs}`];
const map = end => ["crypto map VPN 10 ipsec-isakmp", `set peer ${end.peer}`, "set transform-set TS", "match address 110", "exit", `interface ${end.out}`, "crypto map VPN"];
const configure = (d, name, lines) => { d.run("enable"); const out = d.run("configure terminal", ...lines, "end"); assert.doesNotMatch(out, /%/, name); return out; };
function site(extra = {}) {
  const l = lab();
  for (const [d, name] of [[l.r1, "R1"], [l.r2, "R2"]]) configure(d, name, [...isakmp(END[name], extra[name]), ...map(END[name])]);
  return l;
}

test("a site-to-site VPN built by commands encrypts, and the running config says it", () => {
  const {r1, h1, backend} = site();
  h1.run("ping 10.2.0.10");
  assert.match(h1.run("ping 10.2.0.10"), /4 answered/);
  assert.match(r1.run("show crypto isakmp sa"), /198\.51\.100\.1\s+203\.0\.113\.1\s+QM_IDLE\s+\d+\s+ACTIVE/);
  const sa = r1.run("show crypto ipsec sa");
  assert.match(sa, /interface: eth1/); assert.match(sa, /Crypto map tag: VPN, local addr 203\.0\.113\.1/);
  assert.match(sa, /local ident.*10\.1\.0\.0\/24/); assert.match(sa, /#pkts encaps: [1-9]\d*, #pkts decaps: [1-9]/);
  assert.match(sa, /outbound ESP SPI: 0x[0-9A-F]{8}/); assert.match(sa, /esp-aes 256 esp-sha256-hmac, tunnel mode/);
  assert.match(r1.run("show crypto map"), /Peer: 198\.51\.100\.1[\s\S]*Interfaces using map VPN: eth1/);
  assert.match(r1.run("show crypto isakmp policy"), /encryption: aes-256[\s\S]*group: 14/);
  assert.match(r1.run("show crypto ipsec transform-set"), /TS\s+esp-aes 256 esp-sha256-hmac\s+tunnel/);
  const cfg = r1.run("show running-config");
  for (const want of ["crypto isakmp policy 10\n encryption aes 256\n hash sha256\n authentication pre-share\n group 14\n lifetime 3600\n!", "crypto isakmp key Sekret-7b address 198.51.100.1",
    "crypto ipsec transform-set TS esp-aes 256 esp-sha256-hmac\n!", "crypto map VPN 10 ipsec-isakmp\n set peer 198.51.100.1\n set transform-set TS\n match address 110\n!", " crypto map VPN"])
    assert.ok(cfg.includes(want), `${want} in\n${cfg}`);
  const node = backend.spec().nodes[0];
  assert.deepEqual(node.crypto.bind, {eth1: "VPN"});
  assert.deepEqual(node.crypto.maps.VPN["10"], {peer: "198.51.100.1", transformSet: "TS", acl: "110"});
  // the key is in the configuration, as typed, and nowhere else
  for (const cmd of ["show crypto ipsec sa", "show crypto isakmp sa", "show crypto map", "show crypto isakmp policy"]) assert.doesNotMatch(r1.run(cmd), /Sekret/);
});

test("a wrong key shows in the state, the counters and debug, and is repaired in place", () => {
  const l = site({R2: "wrong-one"});
  const {r1, r2, h1} = l;
  configure(r2, "R2", []);
  r2.run("debug crypto isakmp", "terminal monitor");
  assert.match(h1.run("ping 10.2.0.10"), /0 answered|100% lost|no answer|timed out/i);
  assert.match(r1.run("show crypto isakmp sa"), /MM_KEY_EXCH|MM_NO_STATE/);
  assert.match(r1.run("show crypto ipsec sa"), /#pkts encaps: 0[\s\S]*#send errors: [1-9]/);
  assert.match(r2.run("show logging"), /pre-shared key/);
  configure(r2, "R2", ["no crypto isakmp key wrong-one address 203.0.113.1", "crypto isakmp key Sekret-7b address 203.0.113.1"]);
  h1.run("ping 10.2.0.10");
  assert.match(h1.run("ping 10.2.0.10"), /4 answered/);
});

test("clear crypto sa deletes the SAs at both ends", () => {
  const {r1, r2, h1} = site();
  h1.run("ping 10.2.0.10");
  assert.match(r1.run("enable", "clear crypto sa"), /Cleared 1 IPsec security association/);
  assert.match(r2.run("show crypto ipsec sa"), /No IPsec security association/);
  assert.match(r1.run("clear crypto isakmp"), /ISAKMP/);
  assert.match(r1.run("show crypto isakmp sa"), /No ISAKMP/);
});

test("no forms take the VPN away again", () => {
  const {r1, backend} = site();
  configure(r1, "R1", ["interface eth1", "no crypto map VPN", "exit", "no crypto map VPN", "no crypto ipsec transform-set TS", "no crypto isakmp key Sekret-7b address 198.51.100.1", "no crypto isakmp policy 10"]);
  assert.equal(backend.spec().nodes[0].crypto, undefined);
  assert.match(r1.run("configure terminal", "no crypto map VPN"), /not configured/);
  assert.match(r1.run("interface eth1", "crypto map VPN"), /no crypto map named VPN/i);
});

test("a transform set in use cannot be deleted, and unknown names are refused", () => {
  const {r1} = site();
  r1.run("enable");
  assert.match(r1.run("configure terminal", "no crypto ipsec transform-set TS"), /used by/);
  assert.match(r1.run("crypto map VPN 10 ipsec-isakmp", "set transform-set NONE"), /no transform set/i);
  assert.match(r1.run("exit", "crypto ipsec transform-set BAD esp-rot13"), /%/);
});

const ikev2 = end => ["crypto ikev2 proposal P", "encryption aes-cbc-256", "integrity sha256", "group 14", "exit", "crypto ikev2 policy POL", "proposal P", "exit",
  "crypto ikev2 keyring KR", "peer OTHER", `address ${end.peer} 255.255.255.255`, "pre-shared-key Sekret-7b", "exit", "exit",
  "crypto ikev2 profile PROF", `match identity remote address ${end.peer} 255.255.255.255`, "authentication remote pre-share", "authentication local pre-share", "keyring local KR", "exit",
  "crypto ipsec transform-set TS esp-aes esp-sha-hmac", "exit", `access-list 110 permit ip ${end.mine} ${end.theirs}`,
  "crypto map VPN 10 ipsec-isakmp", `set peer ${end.peer}`, "set transform-set TS", "set ikev2-profile PROF", "match address 110", "exit", `interface ${end.out}`, "crypto map VPN"];

test("IKEv2 by commands", () => {
  const l = lab();
  configure(l.r1, "R1", ikev2(END.R1)); configure(l.r2, "R2", ikev2(END.R2));
  l.h1.run("ping 10.2.0.10");
  assert.match(l.h1.run("ping 10.2.0.10"), /4 answered/);
  assert.match(l.r1.run("show crypto ikev2 sa"), /203\.0\.113\.1\s+198\.51\.100\.1\s+READY/);
  const cfg = l.r1.run("show running-config");
  for (const want of ["crypto ikev2 proposal P\n encryption aes-cbc-256", "crypto ikev2 keyring KR\n peer OTHER\n  ", " set ikev2-profile PROF"].filter(x => !x.endsWith("  "))) assert.ok(cfg.includes(want), want);
  // the whole configuration typed into a fresh router gives the same settings
  const fresh = lab();
  const lines = cfg.split("\n").filter(x => x && x !== "!" && !/^(Current|Building)/.test(x) && x.trim() !== "end").map(x => x.trim());
  fresh.r1.run("enable", "configure terminal", ...lines, "end");
  assert.deepEqual(fresh.backend.spec().nodes[0].crypto, l.backend.spec().nodes[0].crypto);
});

test("a GRE tunnel is protected with an IPsec profile", () => {
  const l = lab();
  for (const [d, name, address] of [[l.r1, "R1", "172.16.0.1"], [l.r2, "R2", "172.16.0.2"]]) {
    const end = END[name];
    configure(d, name, [...isakmp(end).slice(0, -2), "mode transport", "exit", "crypto ipsec profile PROT", "set transform-set TS", "exit",
      "interface tunnel 0", `ip address ${address} 255.255.255.252`, `tunnel source ${end.out}`, `tunnel destination ${end.peer}`, "tunnel protection ipsec profile PROT", "exit",
      `ip route ${end.theirs.split(" ")[0]} 255.255.255.0 tunnel0`]);
  }
  l.h1.run("ping 10.2.0.10");
  assert.match(l.h1.run("ping 10.2.0.10"), /4 answered/);
  assert.match(l.r1.run("show interfaces tunnel 0"), /Protected by IPsec profile PROT/);
  assert.match(l.r1.run("show crypto ipsec sa"), /interface: Tunnel0[\s\S]*gre[\s\S]*transport mode/);
  assert.match(l.r1.run("show running-config"), /tunnel protection ipsec profile PROT/);
  assert.equal(l.backend.spec().nodes[0].tunnels.Tunnel0.protection, "PROT");
});
