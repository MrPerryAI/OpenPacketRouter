// EIGRP load sharing as the show commands report it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {ROOT} from "./helpers.js";

/** The failover example with R1's slow line made `bandwidth` kbit/s. */
function session(bandwidth, extra = {}) {
  const spec = JSON.parse(fs.readFileSync(path.join(ROOT, "examples/eigrp-failover/spec.json"), "utf8"));
  const r1 = spec.nodes.find(n => n.name === "R1");
  r1.eigrp.interfaces = {eth2: {bandwidth}}; if (r1.bandwidth) r1.bandwidth.eth2 = bandwidth;
  Object.assign(r1.eigrp, extra);
  const b = engineBackend(spec), s = createSession(b, "R1", {mode: "priv"});
  return s;
}
const lines = (s, cmd) => s.exec(cmd).output.split("\n").filter(l => l.includes("10.4.0.0/24"));

test("show ip route lists both equal paths", () => {
  const s = session(100000);
  assert.equal(lines(s, "show ip route").length, 2);
  assert.equal(lines(s, "show ip route eigrp").length, 2);
  assert.equal(lines(s, "show ip route 10.4.0.10").length, 2);
  assert.doesNotMatch(s.exec("show ip route 10.4.0.10").output, /traffic share/);
});

test("unequal paths show each its own metric, and the traffic share", () => {
  const s = session(25000, {variance: 4});
  const [a, b] = lines(s, "show ip route");
  assert.match(a, /via 10\.12\.0\.2.*\[metric 33280\]/);
  assert.match(b, /via 10\.13\.0\.3.*\[metric 110080\]/);
  const [c, d] = lines(s, "show ip route 10.4.0.10");
  assert.match(c, /via 10\.12\.0\.2, out eth1, traffic share 3$/);
  assert.match(d, /via 10\.13\.0\.3, out eth2, traffic share 1$/);
});

test("show ip protocols describes EIGRP", () => {
  const s = session(25000, {variance: 4});
  const out = s.exec("show ip protocols").output;
  assert.match(out, /^EIGRP AS 10, distance 90 \(redistributed routes 170\)$/m);
  assert.match(out, /^  Maximum paths: 4$/m);
  assert.match(out, /^  Variance: 4$/m);
  assert.match(out, /^  Networks: .+/m);
  assert.match(out, /^  Passive interfaces: eth0$/m);
  assert.equal(s.exec("show ip protocols | json").json.eigrp.maximumPaths, 4);
});
