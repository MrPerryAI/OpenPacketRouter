// The command line's view of a cable that states its type and length (engine/src/cable.js).
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const spec = opts => ({version: 1, nodes: [{name: "A", kind: "switch", model: "S24"}, {name: "B", kind: "switch", model: "S24"}],
  links: [["A:GigabitEthernet0/1", "B:GigabitEthernet0/1", 1, {cable: "fiber", ...opts}], ["A:FastEthernet0/1", "B:FastEthernet0/1"]]});
const session = (opts, mode = "priv") => { const b = engineBackend(spec(opts)); return {b, s: createSession(b, "A", {mode})}; };

test("show interfaces gives the cable's type, connector, length and speed", () => {
  const {s} = session({fiber: "om3", length: 120});
  assert.match(s.exec("show interfaces g0/1").output, /Cable: Multimode fiber \(OM3\), LC connector, 120 m, running at 1 Gb\/s/);
  assert.doesNotMatch(s.exec("show interfaces fa0/1").output, /Cable:/);
});

test("show interfaces says why a cable that is too long is down", () => {
  const {s} = session({fiber: "om3", length: 900});
  const out = s.exec("show interfaces g0/1").output;
  assert.match(out, /Down because: .*900 m of multimode fiber is over the 550 m limit/);
  assert.match(out, /Cable: .*900 m, not linked/);
});

test("changing the configuration keeps the cable's settings", () => {
  const opts = {fiber: "os2", connector: "lc", length: 900, transceivers: ["lx", "lx"], plenum: true};
  const {b, s} = session(opts, "config");
  for (const line of ["interface g0/1", "description uplink", "delay 5"]) s.exec(line);
  assert.deepEqual(b.exportSpec().links[0][3], {cable: "fiber", ...opts});
});

test("media coax sets a coax port", () => {
  const {b, s} = session({}, "config");
  s.exec("interface fa0/2");
  assert.doesNotMatch(s.exec("media coax").output, /^%/);
  assert.equal(b.exportSpec().nodes[0].media["FastEthernet0/2"], "coax");
});
