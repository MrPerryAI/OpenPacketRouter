import test from "node:test";
import assert from "node:assert/strict";
import {simulate, frameKind} from "../../studio/src/sim.js";
import {kindName} from "../../studio/src/constants.js";
import {validatedAgainst} from "../../studio/src/validated.js";

const sw = (name, mode) => ({name, kind: "switch", channels: {Po1: {ports: ["p1", "p2"], mode}}});
const spec = {version: 1, nodes: [sw("S1", "desirable"), sw("S2", "auto")], links: [["S1:p1", "S2:p1"], ["S1:p2", "S2:p2"]]};

test("Studio names PAgP frames and does not claim a Linux comparison for them", () => {
  assert.equal(frameKind({type: "pagp"}), "pagp");
  assert.equal(kindName("pagp"), "PAgP");
  assert.equal(validatedAgainst(spec).some(v => v.feature.includes("LACP")), false);
  assert.ok(simulate);
});
