// Faults 4, 5, 6 and 8 of the quality of service look (28 Dec).
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const open = (spec, device, mode = "priv") => { const s = createSession(engineBackend(spec), device, {mode}); return {s, run: line => s.exec(line).output}; };

test("a device without quality of service says where it works", () => {
  const spec = {nodes: [{name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}, {name: "SW", kind: "switch"}], links: [["A:eth0", "SW:p1"]]};
  for (const device of ["SW", "A"]) {
    const {run} = open(spec, device, device === "SW" ? "config" : "priv");
    for (const line of ["class-map VOICE", "policy-map WAN", "service-policy output WAN"])
      assert.match(run(line), /% Invalid input: quality of service works on routers here$/, `${device} ${line}`);
  }
});

test("a serial port with no cable says so, and still takes a clock rate", () => {
  const spec = {nodes: [{name: "R1", kind: "router", model: "R4321"}, {name: "R2", kind: "router", model: "R4321"}], links: []};
  const {run} = open(spec, "R1");
  for (const line of ["show controllers s0/1/0", "configure terminal", "interface s0/1/0"]) assert.doesNotMatch(run(line), /DTE|^%/);
  assert.equal(run("do show controllers s0/1/0"), "Interface Serial0/1/0\n  No cable is connected");
  assert.equal(run("clock rate 64000"), "");
  assert.equal(run("do show controllers s0/1/0"), "Interface Serial0/1/0\n  No cable is connected, clock rate 64000");
});

test("both ends of an unplugged serial cable say no cable is connected", () => {
  const nodes = ["R1", "R2"].map(name => ({name, kind: "router", model: "R4321"}));
  const cut = new Set(), backend = engineBackend({nodes, links: [["R1:Serial0/1/0", "R2:Serial0/1/0", 1, {cable: "serial", dce: "R1:Serial0/1/0"}]]}, {cut: () => cut});
  const show = device => { const s = createSession(backend, device, {mode: "priv"}); return s.exec("show controllers s0/1/0").output; };
  assert.match(show("R1"), /DCE end of the cable/);
  assert.match(show("R2"), /DTE end of the cable/);
  cut.add(0);
  for (const device of ["R1", "R2"]) assert.match(show(device), /No cable is connected/, device);
  assert.doesNotMatch(show("R1"), /DCE|DTE/);
  cut.delete(0);
  assert.match(show("R1"), /DCE end of the cable/);
});

test("a rate out of range in a policy class names the range", () => {
  const {run} = open({nodes: [{name: "R1", kind: "router", model: "R4321"}], links: []}, "R1", "config");
  for (const line of ["class-map V", "exit", "policy-map P", "class V"]) assert.equal(run(line), "");
  for (const key of ["priority", "bandwidth"]) for (const value of ["0", "10000001"])
    assert.equal(run(`${key} ${value}`), `% ${key} takes a rate from 1 to 10000000 kbit/s.`);
  assert.equal(run("priority 10000000"), "");
});

test("a trunk held as inconsistent is not called an edge port", () => {
  const nodes = ["A", "B"].map((name, i) => ({name, kind: "switch", vlans: {p1: {mode: "trunk", trunk: [1, 10], native: i ? 10 : 1}}, stp: {mode: "rapid-pvst"}}));
  const backend = engineBackend({version: 1, nodes, links: [["A:p1", "B:p1"]]});
  const s = createSession(backend, "A", {mode: "priv"}), net = backend.network();
  net.run(net.time + 60);
  for (const cmd of ["show spanning-tree", "show spanning-tree interface p1"]) {
    const out = s.exec(cmd).output;
    assert.doesNotMatch(out, /Edge/, cmd);
  }
  assert.match(s.exec("show spanning-tree").output, /p1\s.*P2p \*PVID_Inc/);
});

test("a generated lab guide shows the privileged prompt after enable", async () => {
  const guide = await import("node:fs").then(fs => fs.readFileSync(new URL("../../docs/labs/net-35-quality-of-service.md", import.meta.url), "utf8"));
  assert.match(guide, /^R1> enable\nR1# show ephone$/m);
  for (const [, device] of guide.matchAll(/^([\w-]+)> enable$/gm)) assert.doesNotMatch(guide, new RegExp(`^${device}> (?!enable)`, "m"), device);
});
