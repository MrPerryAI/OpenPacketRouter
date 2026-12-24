// DHCPv6 as course activities type it: a named pool, a server interface, a relay.
import {test} from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

function lab() {
  const backend = engineBackend({nodes: [{name: "R1", kind: "router", model: "R4"}, {name: "R2", kind: "router", model: "R4"}, {name: "PC1", kind: "host", model: "PC"}],
    links: [["R1:GigabitEthernet0/0", "R2:GigabitEthernet0/0"], ["R2:GigabitEthernet0/1", "PC1:FastEthernet0"]]});
  const sessions = {};
  const run = (d, ...lines) => { const s = sessions[d] ||= createSession(backend, d, {authenticate: false, mode: "priv"}); return lines.map(l => s.exec(l).output || "").join("\n"); };
  const ok = (d, ...lines) => { for (const l of lines) { const out = run(d, l); assert.doesNotMatch(out, /(^|\n)\s*%/, `${d}: ${l}\n${out}`); } };
  return {backend, run, ok};
}

test("a stateful pool reached through a relay, typed in the order of the lab", () => {
  const {backend, run, ok} = lab();
  ok("R1", "conf t", "ipv6 unicast-routing", "interface g0/0", "no shutdown", "ipv6 address 2001:db8:12::1/64", "ipv6 dhcp server LAN2", "exit",
    "ipv6 dhcp pool LAN2", "address prefix 2001:db8:2::/64", "dns-server 2001:db8::254", "domain-name example.com", "exit", "ipv6 route 2001:db8:2::/64 2001:db8:12::2", "end");
  ok("R2", "conf t", "ipv6 unicast-routing", "interface g0/0", "no shutdown", "ipv6 address 2001:db8:12::2/64", "exit",
    "interface g0/1", "no shutdown", "ipv6 address 2001:db8:2::1/64", "ipv6 nd managed-config-flag", "ipv6 dhcp relay destination 2001:db8:12::1 g0/0", "end");
  ok("PC1", "conf t", "interface f0", "ipv6 dhcp client", "ipv6 address autoconfig", "end");
  backend.advance(120);
  assert.match(run("PC1", "show ipv6 dhcp"), /Address leased\s+2001:db8:2::1000\s+2001:db8::254/);
  assert.match(run("R2", "show ipv6 dhcp"), /Relay to 2001:db8:12::1/);
  assert.match(run("R1", "show ipv6 dhcp binding"), /2001:db8:2::1000\s+\S+\s+GigabitEthernet0\/0/);
  assert.match(run("R1", "show ipv6 dhcp pool"), /DHCPv6 pool LAN2\n  Address prefix: 2001:db8:2::\/64\n  Addresses leased: 1/);
  assert.match(run("R2", "show ipv6 dhcp interface"), /GigabitEthernet0\/1 relays to 2001:db8:12::1/);
  assert.match(run("PC1", "ipv6config /all"), /DNS server \.+ 2001:db8::254\n  DNS suffix \.+ example\.com/);
  const config = run("R1", "show running-config");
  assert.match(config, /ipv6 dhcp pool LAN2\n address prefix 2001:db8:2::\/64\n dns-server 2001:db8::254\n domain-name example\.com\n/);
  assert.match(config, / ipv6 dhcp server LAN2\n/);
  assert.match(run("R2", "show running-config"), / ipv6 dhcp relay destination 2001:db8:12::1 GigabitEthernet0\/0\n/);
});

test("a stateless pool, and what an interface waits for", () => {
  const {backend, run, ok} = lab();
  ok("R2", "conf t", "ipv6 unicast-routing", "interface g0/1", "no shutdown", "ipv6 address 2001:db8:2::1/64", "ipv6 nd other-config-flag", "ipv6 dhcp server LATER", "end");
  assert.match(run("R2", "show ipv6 dhcp"), /Waiting for pool LATER/);
  ok("R2", "conf t", "ipv6 dhcp pool LATER", "dns-server 2001:db8::53", "end");
  ok("PC1", "conf t", "interface f0", "ipv6 dhcp client", "ipv6 address autoconfig", "end");
  backend.advance(120);
  assert.match(run("PC1", "show ipv6 dhcp"), /DNS settings received\s+2001:db8::53/);
});

test("a pool whose name is the start of another keyword, taken off by name", () => {
  const {run, ok} = lab();
  ok("R2", "conf t", "interface g0/1", "ipv6 address 2001:db8:2::1/64", "ipv6 dhcp server A");
  assert.match(run("R2", "do show ipv6 dhcp interface g0/1"), /serves pool A/);
  assert.match(run("R2", "no ipv6 dhcp server B"), /does not serve pool B/);
  ok("R2", "no ipv6 dhcp server A", "ipv6 dhcp server information dns-server 2001:db8::1");
});

test("removing a relay checks the destination and leaves a different relay in place", () => {
  const {run, ok} = lab();
  ok("R2", "conf t", "interface g0/1", "ipv6 dhcp relay destination 2001:db8:12::1 g0/0");
  assert.match(run("R2", "no ipv6 dhcp server"), /no DHCPv6 server/);
  assert.match(run("R2", "no ipv6 dhcp relay destination 2001:db8:12::2"), /relays to 2001:db8:12::1/);
  assert.match(run("R2", "do show running-config"), /relay destination 2001:db8:12::1 GigabitEthernet0\/0/);
  ok("R2", "no ipv6 dhcp relay destination 2001:db8:12::1");
});
