// The live network (engine/src/live.js) and DHCP auto-start working together: the client starts once, a configuration change keeps its lease,
// and `ipconfig /release` stays released (nothing silently asks again; only `ipconfig /renew`, or the client's own retry after it was never bound, does).
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";

const spec = () => JSON.parse(fs.readFileSync(new URL("../../examples/dhcp-router/spec.json", import.meta.url)));
const run = (s, ...lines) => lines.map(l => s.exec(l).output);

test("the DHCP client starts by itself once; a change on another device keeps the lease and the clock", () => {
  const b = engineBackend(spec()), pc = createSession(b, "PC1");
  assert.match(pc.exec("ipconfig /all").output, /10\.0\.0\.100/);
  const t0 = b.network().time;
  const r = createSession(b, "R1"); const out = run(r, "enable", "configure terminal", "interface eth0", "description lan side", "end");
  assert.ok(!out.some(o => /^%/m.test(o)), out.join("\n"));
  assert.match(pc.exec("ipconfig /all").output, /10\.0\.0\.100[\s\S]*DHCP state \.+ bound/);
  assert.ok(b.network().time >= t0, "the clock keeps running, it is not rebuilt");
  assert.equal(b.network().node("PC1").ifaces.eth0.dhcpLease.ip, "10.0.0.100");
});

test("ipconfig /release persists: ping fails and time passing does not bring the address back; /renew does", () => {
  const b = engineBackend(spec()), pc = createSession(b, "PC1");
  assert.match(pc.exec("ipconfig /release").output, /Released 10\.0\.0\.100/);
  assert.match(pc.exec("ipconfig").output, /none yet \(DHCP released\)/);
  assert.match(pc.exec("ping 10.1.0.53").output, /No answer/);
  pc.exec("wait 120");
  assert.match(pc.exec("ipconfig").output, /none yet \(DHCP released\)/, "a released client does not ask again by itself");
  assert.match(pc.exec("ipconfig /renew").output, /Renewed: 10\.0\.0\.100/);
  assert.match(pc.exec("ping 10.1.0.53").output, /1 answered/);
});
