// show running-config, replayed on a blank device, rebuilds the same device: for every device of every spec here.
import test from "node:test";
import assert from "node:assert/strict";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {allSpecs, blankDevice, canon} from "./helpers.js";

const specs = allSpecs();

test("there are specs to round-trip", () => assert.ok(specs.length >= 15, `found ${specs.length}`));

for (const {file, spec: fixture} of specs) {
  test(`round trip: ${file}`, () => {
    const source = engineBackend(fixture);
    const spec = source.spec();   // a bare hardware model starts with its factory configuration
    for (const node of spec.nodes) {
      if (node.kind === "hub") {   // no console and no configuration: nothing to print or replay, only the cables to keep
        assert.deepEqual(Object.keys(node).sort(), ["kind", "model", "name"]);
        assert.throws(() => createSession(source, node.name, {mode: "priv"}), /is a hub/);
        continue;
      }
      if (node.kind === "modem" || node.kind === "cloud") {   // the same: a modem's line settings are not typed anywhere
        assert.ok(Object.keys(node).every(k => ["kind", "model", "name", "modem"].includes(k)), Object.keys(node).join());
        assert.throws(() => createSession(source, node.name, {mode: "priv"}), /has no console/);
        continue;
      }
      const s = createSession(source, node.name, {mode: "priv"});
      const text = s.exec("show running-config").output;
      assert.ok(text.startsWith(`hostname ${node.hostname ?? node.name}`), text);

      const b = engineBackend(blankDevice(spec, node.name));
      const r = createSession(b, node.name, {mode: "config"});
      for (const line of text.split("\n")) {
        if (/^\s*(!|end$)/.test(line)) continue;
        const out = r.exec(line.trim());
        assert.ok(!out.output.startsWith("%") && !out.output.includes("\n%"), `${file} ${node.name}: "${line.trim()}" -> ${out.output}`);
        if (!line.startsWith(" ") && r.mode === "config-if" && !line.startsWith("interface")) assert.fail(`${line} left the session in config-if`);
      }
      const rebuilt = b.spec();
      assert.deepEqual(canon(rebuilt.nodes.find(n => n.name === node.name)), canon(node), `${file} ${node.name}: node differs\n${text}`);
      assert.deepEqual(rebuilt.links, spec.links, `${file} ${node.name}: cables differ\n${text}`);
      // and printing it again gives the same text
      assert.equal(createSession(b, node.name, {mode: "priv"}).exec("show running-config").output, text);
    }
  });
}
