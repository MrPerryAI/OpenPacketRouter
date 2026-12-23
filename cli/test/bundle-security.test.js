// DHCP snooping, ARP inspection and port security with a port-channel: set on the port-channel, refused on its members.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {ping} from "../../engine/src/index.js";

const spec = () => ({version: 1, nodes: [{name: "A", kind: "switch"}, {name: "B", kind: "switch"}, {name: "H1", kind: "host", ifaces: {e: "10.0.0.1/24"}}, {name: "H2", kind: "host", ifaces: {e: "10.0.0.2/24"}}],
  links: [["A:p1", "B:p1"], ["A:p2", "B:p2"], ["H1:e", "A:p3"], ["H2:e", "B:p3"]]});
const run = (s, ...cmds) => cmds.map(c => s.exec(c).output).join("\n").trim();
const rig = () => {
  const b = engineBackend(spec()), [A, B] = ["A", "B"].map(n => createSession(b, n, {mode: "config"}));
  return {b, A, B};
};
const bundle = s => run(s, "interface p1", "channel-group 1 mode active", "interface p2", "channel-group 1 mode active", "exit");

test("trust and port security are refused on a member, naming the port-channel", () => {
  const {b, A} = rig();
  run(A, "ip dhcp snooping"); bundle(A);
  run(A, "interface p1");
  for (const c of ["ip dhcp snooping trust", "ip arp inspection trust", "ip dhcp snooping limit rate 10", "ip arp inspection limit rate 10"]) assert.match(A.exec(c).output, /^% p1 is part of Po1: .*interface port-channel 1/, c);
  for (const c of ["switchport port-security", "switchport port-security maximum 2"]) assert.match(A.exec(c).output, /^% p1 is part of Po1: port security does not work in a port-channel/, c);
  assert.match(A.exec("ip verify source").output, /IP source guard .*port-channel/);
  run(A, "exit", "interface range p1 - p2");
  assert.match(A.exec("ip dhcp snooping trust").output, /interface port-channel 1/);
  run(A, "exit", "interface Po1");
  assert.match(A.exec("ip verify source").output, /IP source guard .*port-channel/);
  assert.deepEqual(b.spec().nodes[0].dhcpSnooping.trusted, []);
  assert.equal(b.spec().nodes[0].portSecurity, undefined);
});

test("a port with trust or port security cannot join a port-channel until it is removed", () => {
  for (const [set, unset] of [["ip dhcp snooping trust", "no ip dhcp snooping trust"], ["ip arp inspection trust", "no ip arp inspection trust"], ["switchport port-security", "no switchport port-security"]]) {
    const {b, A} = rig();
    run(A, "ip dhcp snooping", "interface p1", set);
    const out = A.exec("channel-group 1 mode active").output;
    assert.match(out, /^% p1 has .*(interface port-channel 1|Po1)/, set);
    assert.equal(b.spec().nodes[0].channels, undefined, set);
    run(A, unset);
    assert.equal(A.exec("channel-group 1 mode active").output, "", set);
  }
});

test("DHCP snooping and ARP inspection trust on the port-channel let traffic cross the bundle", () => {
  const {b, A, B} = rig();
  bundle(A); bundle(B);
  run(A, "ip dhcp snooping", "ip arp inspection vlan 1");
  const net = b.network(); net.run(net.time + 40);
  assert.equal(ping(net, "H1", "10.0.0.2").ok, false, "untrusted: the reply from the far side is dropped");
  run(A, "interface Po1");
  assert.equal(run(A, "ip dhcp snooping trust", "ip arp inspection trust", "ip dhcp snooping limit rate 100", "ip arp inspection limit rate 100"), "");
  run(A, "exit", "interface p3");
  assert.equal(run(A, "ip arp inspection trust"), "");
  net.run(net.time + 10);
  assert.equal(ping(b.network(), "H1", "10.0.0.2").ok, true);
  assert.match(run(A, "do show running-config"), /interface Port-channel1\n(?: .*\n)*? ip arp inspection trust/);
});
