// Port settings on a switch without a hardware model, and what Studio says about a port storm control shut.
//   node --test tests/studio/course5b.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {portsOf} from "../../studio/src/ports.js";
import * as ed from "../../studio/src/editor.js";
import {validateSpec} from "../../engine/src/spec.js";

const spec = () => ({version:1,nodes:[
  {name:"S",kind:"switch",portOptions:{p1:{protected:true,action:"shutdown"},p2:{protected:true}},stormControl:{p1:{broadcast:{pps:10}}},
    portSecurity:{p1:{max:1}},stp:{bpduGuard:{p1:true}}},
  {name:"A",kind:"host",ifaces:{e:"192.0.2.1/24"}},{name:"B",kind:"host",ifaces:{e:"192.0.2.2/24"}}],links:[["A:e","S:p1"],["B:e","S:p2"]]});

test("removing a cable or its far device leaves a project that is accepted", () => {
  assert.equal(validateSpec(spec()).ok,true);
  for (const s of [ed.removeLink(spec(),0), ed.removeNode(spec(),"A").spec]) {
    assert.deepEqual(validateSpec(s).errors.map(e => e.message),[]);
    assert.deepEqual(s.nodes.find(n => n.name === "S").portOptions,{p2:{protected:true}});
  }
});

test("a switch with a hardware model keeps the settings of an uncabled port", () => {
  const s = {version:1,nodes:[{name:"S",kind:"switch",model:"S8",portOptions:{"FastEthernet0/1":{protected:true}}},{name:"A",kind:"host",ifaces:{e:"192.0.2.1/24"}}],
    links:[["A:e","S:FastEthernet0/1"]]};
  assert.deepEqual(ed.removeLink(s,0).nodes[0].portOptions,s.nodes[0].portOptions);
});

test("the port list says which feature shut a port", () => {
  const s = spec(), why = cause => portsOf(s.nodes[0],s,{errDisabled:new Map([["p1",cause]])}).find(r => r.name === "p1").reason;
  assert.match(why("storm-control"),/storm control/);
  assert.match(why("psecure-violation"),/port security/);
});
