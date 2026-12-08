import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Network, ping} from "../src/index.js";
import {runActions} from "../src/spec.js";

const fixture = name => JSON.parse(readFileSync(new URL(`../../validate/ipv6/${name}.json`, import.meta.url)));

test("IPv6 routes between an SVI and a routed port and checks filters in order", () => {
  const rows = runActions(fixture("ipv6-switch-acl"), fixture("ipv6-switch-acl.actions"));
  assert.deepEqual(rows.map(row => row.result.ok), [true, true, false, false]);
  assert.deepEqual(rows.at(-1).acl6Counters.SW, {
    LAN: [{seq: 5, matches: 1}, {seq: 15, matches: 3}],
    UPLINK: [{seq: 10, matches: 1}],
  });
  const net = Network.fromSpec(fixture("ipv6-switch-acl"));
  assert.equal(net.node("SW").routed.has("p3"), true);
  assert.equal(net.node("SW").l3.v6.route("2001:db8:20::c").iface, "p3");
  net.setLink("SW:p3", false);
  assert.equal(net.node("SW").l3.v6.route("2001:db8:20::c"), null);
});

test("managed DHCPv6 assigns an address, stateless DHCPv6 supplements SLAAC", () => {
  const rows = runActions(fixture("ipv6-dhcp"), fixture("ipv6-dhcp.actions"));
  assert.deepEqual(rows[0].dhcp6Packets, {
    "Managed:eth0>R:eth0": [1, 3], "R:eth0>Managed:eth0": [2, 7],
    "Stateless:eth0>R:eth1": [11], "R:eth1>Stateless:eth0": [7],
  });
  assert.deepEqual(rows[0].dhcp6.Managed, [{
    interface: "eth0", mode: "client", state: "bound", address: "2001:db8:10::100", dns: "2001:db8:10::1",
  }]);
  assert.equal(rows[0].dhcp6.Stateless[0].dns, "2001:db8:20::1");
  assert.equal(rows[0].slaac.Stateless.addresses.length, 1);
  assert.deepEqual(rows[0].slaac.Managed.addresses, []);
  for (const row of rows.slice(1)) assert.equal(row.result.ok, true);
});

test("a DHCPv6 lease renews while the link is up and expires without the server", () => {
  const net = Network.fromSpec(fixture("ipv6-dhcp"));
  const client = net.node("Managed").v6;
  net.run(310);
  assert.equal(client.dhcp.status()[0].state, "bound");
  assert.ok(client.owns("2001:db8:10::100"));
  net.setLink("Managed:eth0", false);
  net.run(905);
  assert.equal(client.owns("2001:db8:10::100"), false);
  net.setLink("Managed:eth0", true);
  net.run(1100);
  assert.ok(client.owns("2001:db8:10::100"));
  assert.ok(ping(net, "Managed", "2001:db8:20::1").ok);
});
