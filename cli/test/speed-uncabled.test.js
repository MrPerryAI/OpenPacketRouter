// Speed and duplex set on a cabled port of a device without a model must not stop the cable being deleted.
import test from "node:test";
import assert from "node:assert/strict";
import {validateSpec} from "../../engine/src/index.js";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

for (const kind of ["router", "host", "switch"]) test(`${kind}: the cable of a port with speed set can be deleted`, () => {
  const b = engineBackend({nodes: [{name: "D", kind, ...(kind === "router" ? {ifaces: {}} : {})}, {name: "H", kind: "host", ifaces: {eth0: "10.0.0.2/24"}}],
    links: [["D:eth0", "H:eth0"]]});
  const s = createSession(b, "D", {mode: "config"});
  for (const line of ["interface eth0", "speed 100", "duplex full"]) { const out = s.exec(line).output; assert.ok(!out.startsWith("%"), `${line}: ${out}`); }
  const spec = b.spec(); spec.links = [];
  const v = validateSpec(spec);
  assert.deepEqual(v.errors, []);
  assert.doesNotThrow(() => engineBackend(spec).getConfig("D"));
});

test("a serial port, a VLAN interface and a port a hardware model lacks still refuse speed", () => {
  for (const node of [{kind: "router", media: {s0: "serial"}, ethernet: {s0: {speed: 100}}}, {kind: "switch", ethernet: {vlan1: {speed: 100}}}, {kind: "switch", model: "S8-PoE", ethernet: {p99: {speed: 100}}}])
    assert.match(JSON.stringify(validateSpec({nodes: [{name: "D", ...node}], links: []}).errors), /physical Ethernet port/);
});
