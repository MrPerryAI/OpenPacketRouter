// `spanning-tree loopguard default` and `spanning-tree guard none`.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const net = () => engineBackend({nodes: [{name: "S1", kind: "switch", stp: {priority: 4096}}, {name: "S2", kind: "switch", stp: {priority: 8192}}], links: [["S1:p1", "S2:p1"], ["S1:p2", "S2:p2"]]});
const running = b => createSession(b, "S2", {mode: "priv"}).exec("show running-config").output;

test("running configuration, saved project and removal", () => {
  const b = net(), s = createSession(b, "S2", {mode: "config"});
  for (const l of ["spanning-tree loopguard default", "interface p1", "spanning-tree guard none", "exit"]) assert.equal(s.exec(l).output, "", l);
  assert.match(running(b), /^spanning-tree loopguard default$/m);
  assert.match(running(b), /^ spanning-tree guard none$/m);
  const saved = engineBackend(JSON.parse(JSON.stringify(b.spec())));
  assert.equal(running(saved), running(b));
  for (const l of ["no spanning-tree loopguard default", "interface p1", "no spanning-tree guard"]) assert.equal(s.exec(l).output, "", l);
  assert.doesNotMatch(running(b), /loopguard|guard none/);
});
