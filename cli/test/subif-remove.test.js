import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const topology = (model, port) => ({
  nodes: [{name: "A", kind: "router", ...(model ? {model} : {})}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}],
  links: [[`A:${port}`, "B:eth0"]],
});
const run = (s, commands) => { for (const c of commands) assert.doesNotMatch(s.exec(c).output, /^%/m, c); };

for (const [model, port] of [[undefined, "eth0"], ["R4321", "GigabitEthernet0/0/0"]])
  for (const [what, settings] of [["IPv4", ["ip address 10.0.5.1 255.255.255.0"]], ["IPv6", ["ipv6 address 2001:db8:5::1/64"]], ["a link-local address", ["ipv6 enable"]],
    ["both", ["ip address 10.0.5.1 255.255.255.0", "ipv6 address 2001:db8:5::1/64"]]])
    test(`${model || "a router without a model"}: the only subinterface of a cabled port, with ${what}, can be removed`, () => {
      const b = engineBackend(topology(model, port)), s = createSession(b, "A", {mode: "config"});
      run(s, [`interface ${port}.5`, "encapsulation dot1q 5", ...settings, "exit", `no interface ${port}.5`]);
      const config = s.exec("do show running-config").output;
      assert.ok(config.includes(`interface ${port}\n`), "the port itself stays");
      assert.ok(!config.includes(`${port}.5`), "the subinterface is gone");
      // the port is still usable, and the project opens again
      run(s, [`interface ${port}`, "ip address 10.0.0.1 255.255.255.0", "no shutdown", "end"]);
      assert.match(s.exec("ping 10.0.0.2").output, /100% success/);
      engineBackend(JSON.parse(JSON.stringify(b.spec())));
    });

test("removing one of two subinterfaces keeps the other", () => {
  const b = engineBackend(topology(undefined, "eth0")), s = createSession(b, "A", {mode: "config"});
  run(s, ["interface eth0.5", "encapsulation dot1q 5", "ip address 10.0.5.1 255.255.255.0", "interface eth0.6", "encapsulation dot1q 6", "ip address 10.0.6.1 255.255.255.0", "exit", "no interface eth0.5"]);
  const config = s.exec("do show running-config").output;
  assert.match(config, /interface eth0\.6\n encapsulation dot1q 6\n ip address 10\.0\.6\.1/); assert.ok(!config.includes("eth0.5"));
});

test("a subinterface with an IPv6 filter, or with OSPFv3, can be removed while the network runs", () => {
  for (const extra of [["ipv6 traffic-filter F in"], ["ipv6 ospf 1 area 0"], ["ipv6 traffic-filter F in", "ipv6 ospf 1 area 0"]]) {
    const b = engineBackend(topology(undefined, "eth0")), s = createSession(b, "A", {mode: "config"});
    run(s, ["ipv6 unicast-routing", "interface eth0", "ip address 10.0.0.1 255.255.255.0", "exit", ...(extra.some(x => /ospf/.test(x)) ? ["ipv6 router ospf 1", "router-id 1.1.1.1", "exit"] : []),
      "interface eth0.5", "encapsulation dot1q 5", "ipv6 address 2001:db8:5::1/64", ...extra]);
    assert.match(s.exec("do ping 10.0.0.2").output, /100% success/);
    run(s, ["exit", "no interface eth0.5", "do show ip route", "do show ipv6 route"]);
    assert.match(s.exec("do ping 10.0.0.2").output, /100% success/);
  }
});

test("a second subinterface that was only selected does not stop the first from being removed", () => {
  const b = engineBackend(topology(undefined, "eth0")), s = createSession(b, "A", {mode: "config"});
  run(s, ["interface eth0.5", "encapsulation dot1q 5", "ip address 10.0.5.1 255.255.255.0", "interface eth0.6", "exit", "no interface eth0.5"]);
  assert.ok(!s.exec("do show running-config").output.includes("eth0.5"));
});

test("a port whose subinterfaces only have IPv6 gets no entry of its own when one of them goes", () => {
  const b = engineBackend(topology(undefined, "eth0")), s = createSession(b, "A", {mode: "config"});
  run(s, ["interface eth0.5", "encapsulation dot1q 5", "ipv6 address 2001:db8:5::1/64", "interface eth0.6", "encapsulation dot1q 6", "ipv6 address 2001:db8:6::1/64", "exit", "no interface eth0.5"]);
  assert.equal("eth0" in (b.spec().nodes[0].ifaces || {}), false);
});

test("a subinterface can be removed just after IPv6 traffic went through it", () => {
  const b = engineBackend({nodes: [{name: "A", kind: "router"}, {name: "B", kind: "router"}], links: [["A:eth0", "B:eth0"]]});
  const [a, c] = ["A", "B"].map(n => createSession(b, n, {mode: "config"}));
  [a, c].forEach((s, i) => run(s, ["interface eth0", `ip address 10.0.0.${i + 1} 255.255.255.0`, "interface eth0.5", "encapsulation dot1q 5", `ipv6 address 2001:db8:5::${i + 1}/64`, "exit"]));
  b.advance(60);
  assert.match(c.exec("do ping 2001:db8:5::1").output, /100% success/);
  run(a, ["no interface eth0.5"]);
  assert.equal([...b.network().nodes.get("A").v6.cache.values()].filter(e => e.iface === "eth0.5").length, 0);
  b.advance(120);
  assert.match(a.exec("do ping 10.0.0.2").output, /100% success/);
});
