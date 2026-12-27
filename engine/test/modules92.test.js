import test from "node:test";
import assert from "node:assert/strict";
import {nodeModelPorts} from "../src/models.js";
import {validateSpec} from "../src/spec.js";

test("course router slots follow the built-in ports and reject unknown cards", () => {
  for (const model of ["R1941","R2911","R4321","R4331"]) {
    const n = {kind:"router",name:"R",model,modules:{1:"gigabit"}};
    assert.ok(nodeModelPorts(n).some(p=>p.name==="GigabitEthernet0/1/0" && p.media==="copper"));
    assert.equal(validateSpec({nodes:[n],links:[]}).ok,true);
    n.modules[1]="other";
    assert.equal(validateSpec({nodes:[n],links:[]}).ok,false);
  }
});

import {Network} from "../src/network.js";
import {encodeFrame, wireLength} from "../src/pcap.js";

test("a capture includes both prefixes with independent A flags", () => {
  const spec = {nodes:[
    {name:"R",kind:"router",ipv6UnicastRouting:true,ifaces6:{eth0:"2001:db8:1::1/64"},
      ra:{eth0:{prefix:"2001:db8:2::/64",noAutoconfig:true}}},
    {name:"PC",kind:"host",slaac:["eth0"]}],links:[["R:eth0","PC:eth0"]]};
  const net = Network.fromSpec(spec);
  let frame;
  (net.taps ||= new Set()).add((node, port, f) => { if (f.ip6?.icmp?.extraPrefix) frame = f; });
  net.run(net.time + 5);
  const bytes = encodeFrame(frame);
  assert.equal(bytes.length, wireLength(frame));
  assert.deepEqual([...bytes.slice(-64,-60)], [3,4,64,192]);
  assert.deepEqual([...bytes.slice(-32,-28)], [3,4,64,128]);
});

import {factoryNode, captureStartup} from "../src/management.js";
test("modules stay with hardware across a factory reset", () => {
  const node = {name:"R",kind:"router",model:"R4321",modules:{2:"serial"}};
  assert.deepEqual(factoryNode(node,[]).modules,node.modules);
  assert.equal(captureStartup({nodes:[node],links:[]},"R").node.modules,undefined);
});
