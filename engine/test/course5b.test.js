import test from "node:test";
import assert from "node:assert/strict";
import {Network} from "../src/index.js";

test("a port-channel of ten carries eight with no priority set", () => {
  const ports = Array.from({length:10},(_,i) => "p" + (i + 1));
  const net = Network.fromSpec({nodes:["A","B"].map(name => ({name,kind:"switch",channels:{Po1:{ports}}})),links:ports.map(p => ["A:" + p,"B:" + p])});
  net.run(10);
  for (const name of ["A","B"]) assert.deepEqual(net.node(name).channels.get("Po1").distributing().map(m => m.name),ports.slice(0,8));
});

test("the cable a storm shut says why", () => {
  const net = Network.fromSpec({nodes:[{name:"S",kind:"switch",stormControl:{p1:{broadcast:{percent:0}}},portOptions:{p1:{action:"shutdown"}}},
    {name:"A",kind:"host",ifaces:{e:"192.0.2.1/24"}}],links:[["A:e","S:p1"]]});
  net.run(1);
  net.node("S").errdisable("p1","storm-control");
  assert.match(net.linkStatus()[0].reason,/storm control shut down S p1/);
});
