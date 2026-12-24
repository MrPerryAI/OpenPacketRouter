// snmpgetnext from a PC: one step through the agent's objects, silence for a wrong community.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

function lab() {
  const backend = engineBackend({version: 1, nodes: [{name: "PC", kind: "host", ifaces: {eth0: "10.0.0.2/24"}},
    {name: "R", kind: "router", ifaces: {eth0: "10.0.0.1/24"}, management: {snmp: {communities: [{name: "school", access: "ro"}]}}}], links: [["PC:eth0", "R:eth0"]]});
  const pc = createSession(backend, "PC");
  return line => pc.exec(line).output;
}

test("get-next reads the object after the one named, across groups", () => {
  const run = lab(), next = oid => run(`snmpgetnext -v 2c -c school 10.0.0.1 ${oid}`);
  assert.match(next("system"), /^sysDescr\.0 = OpenPacketRouter router$/);
  assert.match(next("sysDescr.0"), /^sysUpTime\.0 = /);
  assert.match(next("sysLocation.0"), /^ifNumber\.0 = 1$/);
  assert.equal(next("ifOutDiscards.1"), "There are no more objects after ifOutDiscards.1");
});

test("a wrong community gets no answer", () => {
  assert.match(lab()("snmpgetnext -v 2c -c wrong 10.0.0.1 system"), /^% No answer from 10\.0\.0\.1/);
});
