import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {modelPorts} from "../../engine/src/models.js";

for (const model of ["R4321","R4331","S2960"]) test(model, () => {
  const ports = modelPorts(model);
  if (model === "S2960") assert.equal(ports.find(p => p.name === "GigabitEthernet0/1")?.media, "copper");
  else {
    assert.equal(ports.length, model === "R4321" ? 4 : 5);
    assert.ok(ports.some(p => p.name === "GigabitEthernet0/0/0"));
  }
});
for (const [kind, model] of [["router","R2"],["switch","L3-24"]]) test(kind+" loopback", () => {
  const s = createSession(engineBackend({version:1,nodes:[{name:"A",kind,model}],links:[]}),"A");
  const run = line => s.exec(line).output;
  for (const line of ["enable","conf t","interface loopback 0","ip address 10.0.0.1 255.255.255.255","ipv6 address 2001:db8::1/128","end"]) assert.doesNotMatch(run(line), /%/,line);
  assert.match(run("show ip interface brief"), /Loopback0.*up.*up/);
  assert.match(run("show running-config"), /interface Loopback0/);
  run("conf t"); assert.doesNotMatch(run("no interface lo0"), /%/); run("end");
  assert.doesNotMatch(run("show running-config"), /Loopback0/);
});

test("a Layer 2 switch keeps its physical ports", () => {
  const s = createSession(engineBackend({version:1,nodes:[{name:"S",kind:"switch",model:"S24"}],links:[]}),"S");
  s.exec("enable"); s.exec("conf t");
  assert.match(s.exec("int lo0").output, /Layer 3 switch/);
});

test("a loopback can source IPv4 and IPv6 pings and a BGP session", () => {
  const nodes = [1,2].map(id => ({name:"R"+id,kind:"router",
    ifaces:{eth0:"192.0.2."+id+"/24",Loopback0:"10.0.0."+id+"/32"},
    ifaces6:{eth0:"2001:db8:1::"+id+"/64",Loopback0:"2001:db8::"+id+"/128"},
    routes:[["10.0.0."+(3-id)+"/32","192.0.2."+(3-id)]],
    routes6:[["2001:db8::"+(3-id)+"/128","2001:db8:1::"+(3-id)]]}));
  const b = engineBackend({version:1,nodes,links:[["R1:eth0","R2:eth0"]]});
  const s = createSession(b,"R1");
  s.exec("enable");
  for (const dst of ["10.0.0.2","2001:db8::2"]) assert.match(s.exec("ping "+dst+" source loopback 0").output,/100% success/);
  for (const l of ["conf t","router bgp 65001","neighbor 10.0.0.2 remote-as 65001","neighbor 10.0.0.2 update-source Lo0","end"])
    assert.doesNotMatch(s.exec(l).output,/%/,l);
  assert.match(s.exec("show run").output,/update-source Loopback0/);
  assert.equal(b.exportSpec().nodes[0].bgp.neighbors[0].updateSource,"Loopback0");
});
