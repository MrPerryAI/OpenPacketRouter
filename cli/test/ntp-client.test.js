import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const spec = () => {
  const s = JSON.parse(readFileSync(new URL("../../examples/tftp-backup/spec.json", import.meta.url)));
  s.nodes.find(n => n.kind === "server").services.ntp = 3;
  return s;
};
const run = (s, line) => s.exec(line).output;

test("a device with ntp server follows it after its first poll", () => {
  const b = engineBackend(spec());
  const s = createSession(b, "R1", {mode: "priv"});
  assert.match(run(s, "show ntp status"), /follows no NTP server/);
  for (const l of ["configure terminal", "ntp server 198.51.100.10", "end"]) run(s, l);
  assert.match(run(s, "show running-config"), /ntp server 198\.51\.100\.10/);
  b.advance(10);
  assert.match(run(s, "show ntp status"), /synchronized at stratum 4, reference is 198\.51\.100\.10/);
  assert.match(run(s, "show ntp associations"), /\* *198\.51\.100\.10 *3 *1 *1/);
  run(s, "configure terminal"); run(s, "no ntp server 198.51.100.10"); run(s, "end");
  assert.doesNotMatch(run(s, "show running-config"), /ntp server/);
});
