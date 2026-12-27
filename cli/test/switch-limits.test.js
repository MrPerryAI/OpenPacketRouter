import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

function session() {
  const backend = engineBackend({version: 1, nodes: [{kind: "switch", name: "SW", model: "S2960"}], links: []});
  return createSession(backend, "SW", {mode: "config"});
}

test("storm control checks the order of packet rates", () => {
  const s = session();
  s.exec("interface fa0/1");
  assert.match(s.exec("storm-control broadcast level pps 50 100").output, /^%.*lower limit/i);
  assert.doesNotMatch(s.exec("storm-control broadcast level pps 100 50").output, /^%/);
});

for (const mode of ["on", "desirable", "auto"]) test(`mode ${mode} stops at eight switch ports`, () => {
  const s = session();
  const join = () => s.exec(`channel-group 1 mode ${mode}`).output;
  for (let i = 1; i <= 8; i++) {
    assert.equal(s.exec(`interface fa0/${i}`).output, "");
    assert.doesNotMatch(join(), /^%/);
  }
  assert.doesNotMatch(join(), /^%/);
  s.exec("interface fa0/9");
  assert.match(join(), /^%.*eight/i);
});
