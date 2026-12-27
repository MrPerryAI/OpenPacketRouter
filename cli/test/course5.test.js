import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

function open(router=false) {
  const b = engineBackend({version:1,nodes:[{name:"D",kind:router?"router":"switch",model:router?"R4":"S2960"}],links:[]});
  const s = createSession(b,"D",{mode:"priv"});
  return line => s.exec(line).output;
}
for (const line of ["switchport protected","storm-control broadcast level 5","storm-control broadcast level pps 10","storm-control action shutdown","spanning-tree link-type shared","lacp port-priority 42","lacp system-priority 33","login delay 3","login on-failure log","login on-success log","no service dhcp","banner exec #hello#"]) test(line,()=>{
  const run=open(/service|banner|login/.test(line));
  run("conf t");
  if (/^(switch|storm|spanning|lacp port)/.test(line)) run("int fa0/1");
  assert.equal(run(line),"");
  run("end");
  assert.ok(run("show run").includes(line.startsWith("banner")?"hello":line));
});
test("power choices",()=>assert.match(open()("show power inline"),/S8-PoE/));
test("server statistics",()=>assert.match(open(true)("show ip dhcp server statistics"),/Bindings/));

test("DHCP can pause and resume with its pool and live counters",()=>{
  const b=engineBackend({nodes:[
    {name:"R",kind:"router",ifaces:{e:"192.0.2.1/24"},services:{dhcp:{range:["192.0.2.10","192.0.2.20"]}}},
    {name:"PC",kind:"host",ifaces:{e:null}}],links:[["R:e","PC:e"]]});
  const s=createSession(b,"R",{mode:"priv"});
  const config=line=>{s.exec("conf t"); assert.equal(s.exec(line).output,"");s.exec("end");};
  const stats=()=>JSON.parse(s.exec("show ip dhcp server statistics | json").output);
  config("no service dhcp");
  assert.equal(b.run("PC",{do:"dhcp"}).ok,false);
  assert.equal(stats().pools,1);
  config("service dhcp");
  assert.equal(b.run("PC",{do:"dhcp"}).ok,true);
  const x=stats();
  // Two half-second address probes take a full retry interval. Count the retransmission as well.
  assert.deepEqual([x.bindings,x.received.discover,x.received.request,x.sent.offer,x.sent.ack],[1,2,1,2,1]);
});

test("the switch explains a low threshold, counts packets and removes the limit",()=>{
  const run=open();
  run("conf t"); run("int fa0/1");
  assert.match(run("storm-control broadcast level 1.25 1"),/lower threshold is not simulated/);
  assert.match(run("do show storm-control"),/1.25%.*1250000 bit/);
  assert.match(run("storm-control action trap"),/SNMP traps are not simulated/);
  assert.equal(run("storm-control broadcast level pps 12"),"");
  assert.match(run("do show storm-control"),/12 pps.*2 packets.*trap/);
  assert.equal(run("no storm-control action"),"");
  assert.equal(run("no storm-control broadcast level"),"");
  run("end");
  assert.doesNotMatch(run("show run"),/storm-control/);
});

test("all PoE models accept port settings, and models without power explain the choices",()=>{
  for(const model of ["S8-PoE","S24-PoE","L3-24-PoE","S2960"]) {
    const b=engineBackend({nodes:[{name:"D",kind:"switch",model}],links:[]});
    const s=createSession(b,"D",{mode:"config"});
    assert.equal(s.exec("interface " + b.ports("D")[0]).output,"");
    for(const line of ["power inline auto","power inline never","power inline static","power inline auto max 5000","power inline static max 5000","no power inline"]) {
      const result=s.exec(line).output;
      if(model==="S2960") assert.match(result,/S8-PoE.*S24-PoE.*L3-24-PoE/);
      else assert.equal(result,"",model+" "+line);
    }
  }
});

test("live protection, saved settings, exports and removal", async () => {
  const {linuxCommands} = await import("../src/backends/linux.js");
  const {uciNotRendered} = await import("../src/backends/openwrt.js");
  const b = engineBackend({nodes:[{name:"S",kind:"switch"},
    {name:"A",kind:"host",ifaces:{e:"192.0.2.1/24"}},
    {name:"B",kind:"host",ifaces:{e:"192.0.2.2/24"}}],links:[["A:e","S:p1"],["B:e","S:p2"]]});
  const s = createSession(b,"S",{mode:"priv"});
  const ping = () => b.run("A",{do:"ping",dst:"192.0.2.2"}).ok;
  const apply = (...lines) => {for(const line of lines) assert.equal(s.exec(line).output,line==="conf t" ? "Configuring from the terminal. Type end or press Ctrl-Z to finish." : "",line);};
  assert.equal(ping(),true);
  apply("conf t","lacp system-priority 77","interface p1","switchport protected","lacp port-priority 98",
    "spanning-tree link-type point-to-point","interface p2","switchport protected","end");
  assert.equal(ping(),false);
  assert.match(s.exec("show interfaces p1 switchport").output,/Protected: Yes/);
  const model = b.getConfig("S"), opts = {kind:"switch",ports:b.ports("S")};
  assert.match(linuxCommands(model,opts).join("\n"),/bridge link set dev p1 isolated on/);
  assert.ok(uciNotRendered(model,opts).some(r=>r.what==="protected ports"));
  const reopened = engineBackend(JSON.parse(JSON.stringify(b.spec())));
  assert.equal(reopened.run("A",{do:"ping",dst:"192.0.2.2"}).ok,false);
  apply("conf t","no lacp system-priority","interface p1","no lacp port-priority","no spanning-tree link-type",
    "no switchport protected","interface p2","no switchport protected","end");
  assert.equal(ping(),true);
  assert.equal(b.spec().nodes[0].portOptions,undefined);
});
