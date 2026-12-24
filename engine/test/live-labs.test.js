import test from "node:test";
import assert from "node:assert/strict";
import {applySpec, loadSpec} from "../src/spec.js";
import {ping} from "../src/apps.js";

test("a newly advertised prefix reaches a host after its initial solicitations", () => {
  const spec = {nodes: [{name:"R",kind:"router",ifaces6:{g0:"2001:db8:1::1/64"}},
    {name:"H",kind:"host",slaac:["eth0"]}], links:[["R:g0","H:eth0"]]};
  const net = loadSpec(spec);
  net.run(30);
  const next = structuredClone(spec);
  next.nodes[0].ra = {g0:{prefix:"2001:db8:1::/64"}};
  assert.ok(applySpec(net,next).ok);
  net.run(35);
  assert.ok(net.node("H").v6.route("2001:db8:2::1"));
});

test("enabling port security clears only that port's previous dynamic learning", () => {
  const spec = {nodes:[{name:"SW",kind:"switch"},{name:"A",kind:"host",ifaces:{eth0:"10.0.0.1/24"}},
    {name:"B",kind:"host",ifaces:{eth0:"10.0.0.2/24"}}],links:[["SW:p1","A:eth0"],["SW:p2","B:eth0"]]};
  const net = loadSpec(spec);
  assert.ok(ping(net,"A","10.0.0.2").ok);
  assert.equal(net.node("SW").table.size,2);
  const next = structuredClone(spec);
  next.nodes[0].portSecurity = {p1:{max:2,violation:"restrict"}};
  assert.ok(applySpec(net,next).ok);
  assert.deepEqual([...net.node("SW").table.values()],["p2"]);
});
