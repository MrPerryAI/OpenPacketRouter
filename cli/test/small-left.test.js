// Small left-over faults a student can meet.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {linuxCommands} from "../src/backends/linux.js";
import {engineBackend} from "../src/backends/engine.js";
import {blankDevice} from "./helpers.js";

const run = (s, commands) => { for (const c of commands) assert.doesNotMatch(s.exec(c).output, /^%/m, c); };
const config = s => s.exec("do show running-config").output;
const reopen = b => engineBackend(JSON.parse(JSON.stringify(b.spec())));
/** Type a device's running configuration into a blank one; returns the blank one's session. */
function paste(b, device) {
  const text = createSession(b, device, {mode: "priv"}).exec("show running-config").output;
  const copy = engineBackend(blankDevice(b.spec(), device)), s = createSession(copy, device, {mode: "config"});
  run(s, text.split("\n").filter(l => !/^\s*(!|end$)/.test(l)).map(l => l.trim()));
  assert.equal(createSession(copy, device, {mode: "priv"}).exec("show running-config").output, text, "paste-back");
  return s;
}

// ---- VLAN interfaces with no address

const freshSwitch = model => engineBackend({
  nodes: [{name: "S", kind: "switch", ...(model ? {model} : {})}, {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}],
  links: [["A:eth0", model ? model === "S24" ? "S:FastEthernet0/1" : "S:GigabitEthernet1/0/1" : "S:p1"]],
});
const vlanRow = (s, name = "vlan1") => s.exec("do show ip interface brief").output.split("\n").find(l => l.startsWith(name + " "));

for (const model of [undefined, "S24", "L3-24"]) {
  for (const [what, commands, admin] of [["alone", [], "down"], ["no ip address", ["no ip address"], "down"], ["no shutdown", ["no shutdown"], "up"],
    ["shutdown", ["shutdown"], "down"], ["shutdown then no shutdown", ["shutdown", "no shutdown"], "up"], ["a description", ["description management"], "down"],
    ["an address taken away again", ["ip address 10.0.0.5 255.255.255.0", "no ip address"], "up"]]) {
    test(`${model || "a switch"}: interface vlan 1, ${what}, stays in the lists`, () => {
      const b = freshSwitch(model), s = createSession(b, "S", {mode: "config"});
      run(s, ["interface vlan 1", ...commands]);
      const check = x => {
        assert.match(vlanRow(x) ?? "", new RegExp(`^vlan1 +- +none +${admin} `));
        assert.match(x.exec("do show ip interface").output, /^vlan1 is /m);
        assert.match(x.exec("do show ip interface vlan 1").output, admin === "up" ? /^vlan1 is up/ : /^vlan1 is administratively down/);
        assert.doesNotMatch(x.exec("do show interfaces vlan 1").output, /unknown/);
      };
      check(s);
      check(createSession(reopen(b), "S", {mode: "config"}));
      check(paste(b, "S"));
    });
  }
}

test("another VLAN interface takes shutdown and a description before it has an address", () => {
  const b = freshSwitch(), s = createSession(b, "S", {mode: "config"});
  run(s, ["interface vlan 10", "shutdown", "description later"]);
  assert.match(vlanRow(s, "vlan10") ?? "", /^vlan10 +- +none +down/);
  for (const x of [createSession(reopen(b), "S", {mode: "config"}), paste(b, "S")]) assert.match(config(x), /interface vlan10\n description later\n shutdown\n/);
});

test("an address still brings up a VLAN 1 that was only described", () => {
  const b = freshSwitch(), s = createSession(b, "S", {mode: "config"});
  run(s, ["interface vlan 1", "description management", "ip address 10.0.0.5 255.255.255.0"]);
  assert.match(vlanRow(s), /^vlan1 +10\.0\.0\.5\/24 +manual +up +up/);
  assert.doesNotMatch(config(s), /shutdown/);
});

// ---- ping and traceroute from a PC that got its IPv6 address by itself

for (const [how, router, pc] of [
  ["SLAAC", [], "ipv6 address autoconfig"],
  ["DHCPv6", ["ipv6 dhcp pool P", "address prefix 2001:db8:1::/64", "exit", "interface eth0", "ipv6 dhcp server P", "ipv6 nd managed-config-flag", "no ipv6 nd autonomous"], "ipv6 dhcp client"],
]) {
  test(`ping and traceroute take source PORT on a PC with a ${how} address`, () => {
    const b = engineBackend({nodes: [{name: "R", kind: "router"}, {name: "A", kind: "host"}], links: [["R:eth0", "A:eth0"]]});
    const r = createSession(b, "R", {mode: "config"});
    run(r, ["ipv6 unicast-routing", "interface eth0", "ipv6 address 2001:db8:1::1/64", "exit", ...router]);
    run(createSession(b, "A", {mode: "config"}), ["interface eth0", pc]);
    b.advance(30);
    const a = createSession(b, "A", {mode: "priv"});
    assert.match(a.exec("ping 2001:db8:1::1 source eth0").output, /100% success/);
    assert.match(a.exec("traceroute 2001:db8:1::1 source eth0").output, /Destination 2001:db8:1::1 reached\./);
  });
}

// ---- traceroute to an IPv6 address on a Layer 3 switch

test("a Layer 3 switch has traceroute to an IPv6 address, with and without source", () => {
  const b = engineBackend({nodes: [{name: "S", kind: "switch", model: "L3-24"}, {name: "A", kind: "host", ifaces6: {eth0: "2001:db8:1::2/64"}}], links: [["A:eth0", "S:GigabitEthernet1/0/1"]]});
  const s = createSession(b, "S", {mode: "config"});
  run(s, ["ipv6 unicast-routing", "interface vlan 1", "ipv6 address 2001:db8:1::1/64"]);
  const priv = createSession(b, "S", {mode: "priv"});
  for (const line of ["traceroute 2001:db8:1::2", "traceroute 2001:db8:1::2 source vlan1"]) assert.match(priv.exec(line).output, /Destination 2001:db8:1::2 reached\./, line);
});

// ---- a subinterface with no address, on a router without a model or with one

for (const [model, port] of [[undefined, "eth0"], ["R4321", "GigabitEthernet0/0/0"]])
  for (const command of ["description uplink", "shutdown", "ip access-group 1 in", "ip helper-address 10.0.0.9", "ip nat inside", "ip nat outside", "ipv6 nd ra suppress"])
    for (const first of [[], ["encapsulation dot1q 5"]]) {
      test(`${model || "a router without a model"}: ${command} on a subinterface with no address${first.length ? ", after encapsulation" : ""}`, () => {
        const b = engineBackend({nodes: [{name: "R", kind: "router", ...(model ? {model} : {})}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}], links: [[`R:${port}`, "B:eth0"]]});
        const s = createSession(b, "R", {mode: "config"});
        run(s, [`interface ${port}.5`, ...first, command, "do show ip route", `interface ${port}.6`, command, "do show ip route"]);
        const both = x => { const text = config(x); for (const n of [5, 6]) assert.match(text, new RegExp(`interface ${port}\\.${n}\n( [^\n]*\n)* ${command}\n`)); };
        both(s);
        both(createSession(reopen(b), "R", {mode: "config"}));
        both(paste(b, "R"));
        run(s, ["exit", `no interface ${port}.5`, `interface ${port}`, "ip address 10.0.0.1 255.255.255.0", "no shutdown"]);
        assert.match(s.exec("do ping 10.0.0.2").output, /100% success/);
      });
    }

// ---- an OSPFv3 process with no interface

for (const [what, lines] of [["alone", []], ["with a router ID", ["router-id 1.1.1.1"]], ["with a passive interface", ["router-id 1.1.1.1", "passive-interface eth0"]]]) {
  test(`ipv6 router ospf ${what} and no interface survives save, reopen and paste-back`, () => {
    const b = engineBackend({nodes: [{name: "R", kind: "router"}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}], links: [["R:eth0", "B:eth0"]]});
    const s = createSession(b, "R", {mode: "config"});
    run(s, ["ipv6 unicast-routing", "ipv6 router ospf 7", ...lines]);
    const block = ["ipv6 router ospf 7", ...lines.map(l => " " + l)].join("\n") + "\n!";
    assert.ok(config(s).includes(block), config(s));
    const again = createSession(reopen(b), "R", {mode: "config"});
    assert.ok(config(again).includes(block), config(again));
    assert.ok(config(paste(b, "R")).includes(block));
    // the first interface puts the process to work; taking it away keeps the process
    run(again, ["interface eth0", "ipv6 address 2001:db8::1/64", "ipv6 ospf 7 area 0"]);
    assert.match(again.exec("do show ipv6 ospf interface").output, lines.includes("passive-interface eth0") ? /eth0/ : /eth0/);
    run(again, ["no ipv6 ospf 7 area 0", "exit"]);
    assert.ok(config(again).includes("ipv6 router ospf 7\n"), config(again));
    run(again, ["no ipv6 router ospf 7"]);
    assert.doesNotMatch(config(again), /router ospf/);
  });
}

// ---- only `encapsulation` on a subinterface of a port that has no entry yet

for (const [what, ifaces] of [["listed with no address", {eth0: null}], ["not listed", undefined]]) {
  test(`encapsulation alone on a subinterface of a cabled port ${what} leaves the network running`, () => {
    const b = engineBackend({nodes: [{name: "R", kind: "router", ...(ifaces ? {ifaces} : {})}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}], links: [["R:eth0", "B:eth0"]]});
    const s = createSession(b, "R", {mode: "config"});
    run(s, ["interface eth0.5", "encapsulation dot1q 5"]);
    for (const x of [s, createSession(reopen(b), "R", {mode: "config"})]) {
      for (const line of ["do ping 10.0.0.2", "do show ip route", "do show ip interface brief"]) assert.doesNotMatch(x.exec(line).output, /^%/m, line);
    }
    run(s, ["interface eth0", "ip address 10.0.0.1 255.255.255.0", "no shutdown"]);
    assert.match(s.exec("do ping 10.0.0.2").output, /100% success/);
  });
}

// ---- typed secure addresses that have aged out, before anything is saved

test("show running-config drops only as many aged typed secure addresses as a new one needs places", () => {
  const b = engineBackend({nodes: [{name: "S", kind: "switch"}, {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}],
    links: [["A:eth0", "S:p1"], ["B:eth0", "S:p2"]]});
  const sw = createSession(b, "S", {mode: "config"});
  run(sw, ["interface p1", "switchport port-security", "switchport port-security maximum 2", "switchport port-security aging time 1", "switchport port-security aging static", "switchport port-security mac-address sticky",
    "switchport port-security mac-address 02:00:00:00:00:91", "switchport port-security mac-address 02:00:00:00:00:92"]);
  b.advance(200);
  createSession(b, "A", {mode: "priv"}).exec("ping 10.0.0.2");   // the address A has takes one of the two places
  const typed = () => [...config(sw).matchAll(/mac-address (02:00:00:00:00:9\d)/g)].map(m => m[1]);
  assert.deepEqual(typed(), ["02:00:00:00:00:92"]);
});

// ---- an empty port-channel, its per-VLAN spanning-tree settings, and range refusals

const twoPorts = () => engineBackend({nodes: [{name: "S", kind: "switch"}, {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "B", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}],
  links: [["A:eth0", "S:p1"], ["B:eth0", "S:p2"]]});

test("an empty port-channel is in show etherchannel summary", () => {
  const b = twoPorts(), s = createSession(b, "S", {mode: "config"});
  run(s, ["interface port-channel 1"]);
  const summary = x => x.exec("do show etherchannel summary").output;
  assert.match(summary(s), /^1 +Po1\(SD\)/m);
  assert.match(summary(s), /Port-channels in use: 0 of 1/);
  assert.match(summary(createSession(reopen(b), "S", {mode: "config"})), /^1 +Po1\(SD\)/m);
  run(s, ["interface p1", "channel-group 2 mode on"]);
  assert.match(summary(s), /^1 +Po1\(SD\)[\s\S]*^2 +Po2/m);
});

for (const [what, line] of [["cost", "spanning-tree vlan 1 cost 7"], ["port priority", "spanning-tree vlan 1 port-priority 64"]])
  test(`a per-VLAN ${what} on a port-channel stays after its members leave`, () => {
    const b = twoPorts(), s = createSession(b, "S", {mode: "config"});
    run(s, ["spanning-tree mode pvst", "interface p1", "channel-group 1 mode on", "interface port-channel 1", line, "interface p1", "no channel-group"]);
    for (const x of [s, createSession(reopen(b), "S", {mode: "config"}), paste(b, "S")]) assert.match(config(x), new RegExp(`interface Port-channel1\n( [^\n]*\n)* ${line}\n`));
    run(s, ["no interface port-channel 1"]);
    assert.doesNotMatch(config(s), /Port-channel1|vlan 1 (cost|port-priority)/);
  });

test("a refusal for an interface range names the port once", () => {
  const b = twoPorts(), s = createSession(b, "S", {mode: "config"});
  run(s, ["mac address-table static 0200.0000.0095 vlan 1 interface p2", "interface range p1 - 2"]);
  const out = s.exec("channel-group 1 mode on").output;
  assert.match(out, /^% p2 has a fixed MAC entry: /);
});

test("a switch's VLAN interface can be removed just after IPv6 traffic went through it", () => {
  const b = engineBackend({nodes: [{name: "S", kind: "switch", model: "L3-24"}, {name: "R", kind: "router"}], links: [["S:GigabitEthernet1/0/1", "R:eth0"]]});
  const go = (s, ...lines) => { for (const l of lines) assert.doesNotMatch(s.exec(l).output, /^%/m, l); };
  const [s, r] = ["S", "R"].map(n => createSession(b, n, {mode: "config"}));
  go(s, "ipv6 unicast-routing", "vlan 10", "exit", "interface GigabitEthernet1/0/1", "switchport mode access", "switchport access vlan 10", "interface vlan 10", "ipv6 address 2001:db8:10::1/64", "no shutdown", "exit");
  go(r, "interface eth0", "ipv6 address 2001:db8:10::2/64", "exit");
  b.advance(60);
  assert.match(r.exec("do ping 2001:db8:10::1").output, /100% success/);
  go(s, "no interface vlan 10");
  b.advance(120);
});

for (const model of [undefined, "S24", "L3-24"]) {
  const session = b => createSession(b, "S", {mode: "config"});
  test(`${model}: removing the only description restores the unused VLAN`, () => {
    const b = freshSwitch(model), s = session(b);
    run(s, ["interface vlan 1", "description m"]);
    assert.doesNotMatch(config(s), / shutdown/);
    assert.equal(config(session(reopen(b))), config(s));
    assert.match(vlanRow(paste(b, "S")), /down +down/);
    run(s, ["no description"]);
    assert.equal(config(s), config(session(freshSwitch(model))));
  });
  for (const address of ["ip address 10.0.0.5 255.255.255.0", "ip address dhcp", "ipv6 address 2001:db8::5/64", "ipv6 enable", "ipv6 address fe80::5 link-local", "ipv6 address autoconfig"])
    for (const order of ["DA", "AD", "DCA", "DAC", "CDA", "CAD", "ACD", "ADC", "DRA", "DSRA"])
      test(`${model || "generic"}: VLAN 1 ${address}, ${order}`, () => {
        let b = freshSwitch(model), s = session(b);
        run(s, ["interface vlan 1"]);
        for (const action of order) {
          if (action === "D") run(s, ["description m"]);
          if (action === "A") run(s, [address]);
          if (action === "S") run(s, ["shutdown"]);
          if (action === "C") run(createSession(b, "A", {mode: "config"}), ["interface eth0", "ip address 10.0.0.2 255.255.255.0"]);
          if (action === "R") {
            b = reopen(b);
            s = session(b);
            run(s, ["interface vlan 1"]);
          }
        }
        for (const x of [s, session(reopen(b)), paste(b, "S")]) {
          assert.equal(config(x), config(s));
          assert.ok(config(x).includes(address));
          assert.match(vlanRow(x), order.includes("S") ? /down +down/ : /up +up/);
        }
        if (order.includes("S")) {
          run(s, ["no shutdown"]);
          assert.match(vlanRow(session(reopen(b))), /up +up/);
        }
      });
}

const router = () => engineBackend({nodes: [{name: "R", kind: "router", ifaces: {eth0: null}}], links: []});
for (const port of ["eth0", "eth0.5"]) for (const side of ["inside", "outside"])
  test(`remove NAT ${side} on ${port}`, () => {
    const b = router(), s = createSession(b, "R", {mode: "config"});
    run(s, ["interface " + port, "ip nat " + side]);
    assert.ok(config(s).includes("ip nat " + side));
    run(s, ["no ip nat " + side]);
    assert.doesNotMatch(config(s), /ip nat/);
  });

test("Linux explains skipped helpers without starting an empty relay", () => {
  const b = router(), s = createSession(b, "R", {mode: "config"});
  run(s, ["interface eth0.5", "encapsulation dot1q 5", "ip helper-address 10.0.0.9"]);
  const linux = linuxCommands(b.getConfig("R"), {kind: "router", ports: b.ports("R")}).join("\n");
  assert.doesNotMatch(linux, /dnsmasq|--dhcp-relay/);
  assert.match(linux, /^# .*eth0\.5.*IPv4/m);
});

// (ip ospf cost, standby and vrrp settings are kept before the address: course4.test.js)
for (const command of ["ip hello-interval eigrp 1 8", "ip hold-time eigrp 1 24"])
  test(`explain missing address before accepting ${command}`, () => {
    const b = router(), s = createSession(b, "R", {mode: "config"});
    run(s, ["interface eth0.5", "encapsulation dot1q 5"]);
    assert.match(s.exec(command).output, /^% .*address/m);
    assert.match(config(createSession(reopen(b), "R", {mode: "config"})), /encapsulation dot1q 5/);
  });

test("VLAN 1 learns an IPv6 address from the router after reopening", () => {
  const b = engineBackend({nodes: [{name: "R", kind: "router"}, {name: "S", kind: "switch"}], links: [["R:eth0", "S:p1"]]});
  run(createSession(b, "S", {mode: "config"}), ["interface vlan 1", "description management", "ipv6 address autoconfig"]);
  run(createSession(b, "R", {mode: "config"}), ["ipv6 unicast-routing", "interface eth0", "ipv6 address 2001:db8:1::1/64"]);
  const copy = reopen(b);
  copy.advance(30);
  const s = createSession(copy, "S", {mode: "priv"});
  assert.match(s.exec("show ipv6 interface brief").output, /2001:db8:1:/i);
  assert.match(s.exec("ping 2001:db8:1::1").output, /100% success/);
});
