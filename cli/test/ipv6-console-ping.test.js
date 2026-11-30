// A console ping from a host that autoconfigures: the console gives the router advertisements time to arrive.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {ROOT} from "./helpers.js";

test("a console ping from an autoconfigured host works at once", () => {
  const lab = JSON.parse(fs.readFileSync(path.join(ROOT, "validate/ipv6/ipv6-ra.json"), "utf8"));
  const s = createSession(engineBackend(lab), "A", {mode: "priv"});
  assert.match(s.exec("ping 2001:db8:2::c").output, /Reply from 2001:db8:2::c/);
});
