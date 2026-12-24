import test from "node:test";
import assert from "node:assert/strict";
import {validateSpec} from "../src/spec.js";

test("project instructions are optional short text", () => {
  const validate = instructions => validateSpec({nodes: [], links: [], instructions});
  assert.deepEqual(validate("x".repeat(20000)).warnings, []);
  for (const value of [null, {}, 1, "x".repeat(20001)])
    assert.ok(validate(value).errors.some(e => e.path === "$.instructions"));
});
