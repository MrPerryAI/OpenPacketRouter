import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

function session(model, modules) {
  const node = {name:"D", kind:model.startsWith("R") ? "router" : "switch", model};
  if (modules) node.modules = modules;
  return createSession(engineBackend({nodes:[node], links:[]}), "D", {mode:"config"});
}
test("course slots accept routed and serial ports", () => {
  const s = session("R2911", {1:"gigabit",2:"serial"});
  for (const cmd of ["interface g0/1/0","ip address 10.0.0.1 255.255.255.0","interface serial 0/2/0","clock rate 128000"])
    assert.equal(s.exec(cmd).output,"");
  assert.match(s.exec("do show inventory").output,/HWIC-2T/);
});
test("missing ports explain the choices", () => {
  const s = session("R4321");
  assert.match(s.exec("interface g0/2/0").output,/fit.*module/i);
  assert.match(s.exec("interface fa0/0").output,/G0\/0\/0/);
});
test("switch explains QoS", () => {
  const s = session("S2960");
  for (const cmd of ["mls qos","interface fa0/1","mls qos trust cos","mls qos trust dscp"])
    if (cmd.startsWith("interface")) assert.equal(s.exec(cmd).output,"");
    else assert.match(s.exec(cmd).output,/not simulated/i);
});
test("disable and restore address creation for a prefix", () => {
  const s = session("R1941"), cmd = "ipv6 nd prefix 2001:db8:1::/64 no-autoconfig";
  for (const line of ["interface g0/0","ipv6 address 2001:db8:1::1/64",cmd]) assert.equal(s.exec(line).output,"");
  assert.ok(s.exec("do show running-config").output.includes(cmd));
  assert.equal(s.exec("no "+cmd).output,"");
  assert.ok(!s.exec("do show running-config").output.includes(cmd));
});

import {linuxCommands} from "../src/backends/linux.js";
import {uciCommands} from "../src/backends/openwrt.js";

test("after reopening, a PC skips the named prefix and both exports disable SLAAC", () => {
  const b = engineBackend({nodes:[{name:"R",kind:"router",ipv6UnicastRouting:true,ifaces6:{eth0:"2001:db8:1::1/64"}},
    {name:"PC",kind:"host",slaac:["eth0"]}],links:[["R:eth0","PC:eth0"]]});
  const r = createSession(b,"R",{mode:"config"});
  r.exec("interface eth0");
  assert.equal(r.exec("ipv6 nd prefix 2001:db8:1::/64 no-autoconfig").output,"");
  const opened = engineBackend(b.exportSpec()), model = opened.getConfig("R");
  opened.advance(5);
  const host = createSession(opened,"PC",{mode:"priv"});
  assert.doesNotMatch(host.exec("show ipv6 autoconfig | json").output,/2001:db8:1:/);
  assert.match(linuxCommands(model,{kind:"router"}).join("\n"),/AdvAutonomous off/);
  assert.match(uciCommands(model,{ports:["eth0"]}).join("\n"),/ra_slaac='0'/);
});

test("a serial module carries OSPF across a clocked cable", () => {
  const port = "Serial0/2/0";
  const b = engineBackend({nodes:["R1","R2"].map((name,i) => ({name,kind:"router",model:i?"R4321":"R2911",modules:{2:"serial"}})),
    links:[["R1:"+port,"R2:"+port,1,{cable:"serial",dce:"R1:"+port}]]});
  for (const i of [1,2]) {
    const r = createSession(b,"R"+i,{mode:"config"});
    for (const cmd of ["interface s0/2/0",...(i===1?["clock rate 128000"]:[]),`ip address 10.0.0.${i}/30`,"no shutdown","router ospf 1","network 10.0.0.0 0.0.0.3 area 0"])
      assert.equal(r.exec(cmd).output,"",cmd);
  }
  b.advance(50);
  const s = createSession(b,"R1",{mode:"priv"});
  assert.match(s.exec("show ip ospf neighbor").output,/Full/);
  assert.match(s.exec("show interfaces s0/2/0").output,/Serial0\/2\/0 is up/);
});

test("a prefix can include valid and preferred lifetimes before no-autoconfig", () => {
  const s = session("R1941");
  for (const line of ["interface g0/0","ipv6 address 2001:db8:1::1/64","ipv6 nd prefix 2001:db8:1::/64 7200 3600 no-autoconfig"])
    assert.equal(s.exec(line).output,"");
  const config = s.exec("do show running-config").output;
  assert.match(config,/ipv6 nd valid-lifetime 7200/);
  assert.match(config,/ipv6 nd preferred-lifetime 3600/);
  assert.match(config,/ipv6 nd prefix 2001:db8:1::\/64 no-autoconfig/);
});

test("an extra prefix pastes back and can be withdrawn without changing the connected prefix", () => {
  const r = session("R4331",{2:"gigabit"});
  const cmd = "ipv6 nd prefix 2001:db8:2::/64 no-autoconfig";
  for (const line of ["ipv6 unicast-routing","interface g0/2/0","ipv6 address 2001:db8:1::1/64","no shutdown",cmd])
    assert.equal(r.exec(line).output,"",line);
  const text = r.exec("do show running-config").output;
  const target = session("R4331",{2:"gigabit"});
  for (const line of text.split("\n").map(s=>s.trim()).filter(s=>s && !s.startsWith("!") && s!=="end"))
    assert.doesNotMatch(target.exec(line).output,/%/,line);
  assert.equal(target.exec("do show running-config").output,text);
  target.exec("interface g0/2/0");
  assert.equal(target.exec("no ipv6 nd prefix 2001:db8:2::/64").output,"");
  const after = target.exec("do show running-config").output;
  assert.doesNotMatch(after,/no-autoconfig/);
  assert.match(after,/2001:db8:1::1\/64/);
});

test("every way of naming a missing module port says to fit a module", () => {
  for (const line of ["interface gig0/1/0","interface gigabit0/1/0","int g 0/1/0","interface g0/1/0.10","interface range g0/1/0 - 1","interface range g0/0, gig0/1/0"])
    assert.match(session("R2911").exec(line).output,/fit a Gigabit module in slot 1/,line);
  for (const line of ["interface ser0/1/0","interface seri 0/1/0","interface s0/1/0.1","interface range ser0/1/0 - 1"])
    assert.match(session("R2911").exec(line).output,/fit a serial module in slot 1/,line);
  assert.match(session("R4321").exec("interface f0/0").output,/the first Gigabit port is G0\/0\/0/);
});

test("the no forms of the mls qos commands give the same answer", () => {
  const s = session("S2960");
  assert.match(s.exec("no mls qos").output,/not simulated/i);
  s.exec("interface fa0/1");
  for (const cmd of ["no mls qos trust cos","no mls qos trust dscp"]) assert.match(s.exec(cmd).output,/not simulated/i,cmd);
});

test("prefix lifetimes work without no-autoconfig", () => {
  const s = session("R1941");
  for (const line of ["interface g0/0","ipv6 address 2001:db8:1::1/64","ipv6 nd prefix 2001:db8:1::/64 no-autoconfig","ipv6 nd prefix 2001:db8:1::/64 7200 3600"])
    assert.equal(s.exec(line).output,"",line);
  const config = s.exec("do show running-config").output;
  assert.match(config,/ipv6 nd valid-lifetime 7200/);
  assert.doesNotMatch(config,/no-autoconfig/);
});

test("allowing address creation again for a prefix that was never set says so", () => {
  const s = session("R1941");
  for (const line of ["interface g0/0","ipv6 address 2001:db8:1::1/64"]) s.exec(line);
  assert.match(s.exec("no ipv6 nd prefix 2001:db8:3::/64 no-autoconfig").output,/That prefix was not set here/);
  assert.match(s.exec("no ipv6 nd prefix 2001:db8:1::/64 no-autoconfig").output,/already allowed/);
});

test("a refused module port leaves the console where it was, as any other wrong port name does", () => {
  for (const wrong of ["interface serial 0/2/0", "interface g0/9"]) {
    const s = session("R4331");
    for (const line of ["interface g0/0/0", wrong]) s.exec(line);
    assert.equal(s.exec("ip ospf hello-interval 20").output, "", wrong);
    assert.match(s.exec("do show running-config").output, /interface GigabitEthernet0\/0\/0\n(?: .*\n)*? ip ospf hello-interval 20/, wrong);
  }
});

test("a port of a slot that holds another module names what is in the slot", () => {
  assert.match(session("R4331", {1: "serial"}).exec("interface g0/1/0").output, /slot 1 holds a serial module\.$/);
  assert.match(session("R4331", {1: "gigabit"}).exec("interface s0/1/0").output, /slot 1 holds a Gigabit module\.$/);
});

test("ipv6 nd prefix on a port without an IPv6 address says so in plain words", () => {
  const s = session("R4331"); s.exec("interface g0/0/0");
  const said = s.exec("ipv6 nd prefix 2001:db8::/64 no-autoconfig").output;
  assert.match(said, /GigabitEthernet0\/0\/0 needs an IPv6 address/); assert.doesNotMatch(said, /ra\.|ifaces6/);
});
