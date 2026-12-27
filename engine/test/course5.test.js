import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Network, ping} from "../src/index.js";

const lan = () => JSON.parse(readFileSync(new URL("../../validate/l2/protected.json",import.meta.url)));
test("protected ports block learned unicast, broadcast and multicast, leaving the uplink accessible", () => {
  const net = Network.fromSpec(lan()), sw = net.node("SW");
  assert.equal(ping(net,"A","192.0.2.2").ok,false);
  assert.equal(ping(net,"B","192.0.2.3").ok,true);
  const outputs = [];
  net.taps.add((node,p) => { if (node === sw) outputs.push(p); });
  for (const dst of [net.node("B").ifaces.eth0.mac, "ff:ff:ff:ff:ff:ff","01:00:5e:00:00:01"]) {
    sw.receive("p1",{src:net.node("A").ifaces.eth0.mac,dst,type:"ipv4",ip:{src:"192.0.2.1",dst:"192.0.2.2",proto:"udp",udp:{sport:1234,dport:1235}}});
    assert.ok(!outputs.includes("p2"));
  }
  assert.deepEqual(outputs,["p3","p3"]);
  assert.ok(net.trace.some(e => /both protected ports/.test(JSON.stringify(e))), "the dropped unicast says why");
});

test("zero percent causes a shutdown, followed by timed recovery", () => {
  const spec = lan(), s = spec.nodes[0];
  s.portOptions.p1.action = "shutdown";
  s.stormControl = {p1:{broadcast:{percent:0}}};
  s.errdisable = {recovery:["storm-control"],interval:30};
  const net = Network.fromSpec(spec), sw = net.node("SW");
  assert.equal(ping(net,"A","192.0.2.3").ok,false);
  assert.equal(sw.errdisabledPorts()[0].cause,"storm-control");
  net.run(net.time+31);
  assert.equal(sw.errdisabledPorts().length,0);
});

test("a shared link has no handshake: the designated end waits for the forwarding timers", () => {
  const nodes = ["A","B"].map(name => ({name,kind:"switch",stp:{mode:"rstp"},portOptions:{p:{linkType:"shared"}}}));
  const net = Network.fromSpec({nodes,links:[["A:p","B:p"]]});
  net.run(2);
  assert.notEqual(net.node("A").stp.describe().ports.p.state,"forwarding");   // A has the lower address: root, so its end is designated
  net.run(45);
  for (const n of nodes) assert.equal(net.node(n.name).stp.describe().ports.p.state,"forwarding");
});

test("the lower system ID selects the eight preferred links, including the ninth cable", () => {
  const ports = Array.from({length:9},(_,i)=>"p"+(i+1));
  const nodes = ["A","B"].map(name => ({name,kind:"switch",channels:{Po1:{ports}}}));
  Object.assign(nodes[0],{lacpPriority:11,portOptions:{p9:{portPriority:1}}});
  const net = Network.fromSpec({nodes,links:ports.map(p=>["A:"+p,"B:"+p])});
  net.run(8);
  const peer = net.node("B").channels.get("Po1").members[8].partner;
  assert.deepEqual([peer.sysPrio,peer.portPrio],[11,1]);
  for (const n of nodes) assert.deepEqual(net.node(n.name).channels.get("Po1").distributing().map(m=>m.name),ports.filter(p=>p!=="p8"));
});
