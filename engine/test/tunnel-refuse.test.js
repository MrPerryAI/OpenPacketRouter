// What a tunnel interface cannot have is refused by the project check, and a device that is not a router ignores tunnels.
import test from "node:test";
import assert from "node:assert/strict";
import {Network, validateSpec} from "../src/index.js";

const router = extra => ({version: 1, nodes: [{name: "R1", kind: "router", ifaces: {eth0: "10.0.0.1/24", Tunnel0: "172.16.0.1/30"},
  tunnels: {Tunnel0: {source: "eth0", destination: "198.51.100.1"}}, ...extra}], links: []});
const messages = spec => validateSpec(spec).errors.map(e => e.message).join("; ");

test("IPv6 on a tunnel is refused in plain words", () => {
  for (const extra of [{ifaces6: {Tunnel0: "2001:db8::1/64"}}, {linkLocal6: {Tunnel0: "fe80::1"}}, {acl6: {lists: {X: [{action: "permit", proto: "ipv6"}]}, bind: {Tunnel0: {in: "X"}}}},
    {ifaces6: {eth0: "2001:db8:1::1/64"}, ospf6: {routerId: "1.1.1.1", interfaces: {Tunnel0: {}}}}, {ra: {Tunnel0: {prefix: "2001:db8:2::/64"}}}]) {
    assert.match(messages(router(extra)), /Tunnel0.*IPv6 over a tunnel is not modeled yet/, JSON.stringify(extra));
  }
});

test("a tunnel cannot take its address from DHCP", () => {
  assert.match(messages(router({ifaces: {eth0: "10.0.0.1/24", Tunnel0: "dhcp"}})), /Tunnel0.*give it a fixed address/);
});

test("tunnels and crypto settings on a host or server are ignored", () => {
  for (const kind of ["host", "server"]) {
    const spec = {version: 1, nodes: [{name: "A", kind, ifaces: {eth0: "10.0.0.2/24"}, tunnels: {eth0: {}}, crypto: {}}], links: []};
    assert.ok(validateSpec(spec).ok);
    const net = Network.fromSpec(spec);
    net._start(); net.run(net.time + 5);
    assert.equal(net.node("A").tunnels, null);
    assert.ok(!net.node("A").ifaces.eth0.tunnel);
    assert.ok(!net.node("A").ipsec);
  }
});
