import test from "node:test";
import assert from "node:assert/strict";
import {describeResult} from "../src/report.js";

test("the text report describes vrrpState and lldpNeighbors instead of printing undefined", () => {
  const v = describeResult({do: "vrrpState", src: "R1"}, {t: 12.5, groups: [{iface: "eth0", vrid: 1, ip: "10.0.0.254", state: "master", masterIp: "10.0.0.1"}]});
  assert.equal(v, "VRRP on R1 at 12.5 s: eth0 group 1 (10.0.0.254) master, master 10.0.0.1");
  assert.equal(describeResult({do: "vrrpState", src: "H"}, {t: 0, groups: []}), "VRRP on H at 0 s: no groups");
  const l = describeResult({do: "lldpNeighbors", src: "S1"}, {t: 31, neighbors: [{iface: "p1", sysName: "S2", portDescr: "p3"}]});
  assert.equal(l, "LLDP neighbors of S1 at 31 s: p1 sees S2 (p3)");
  assert.ok(!/undefined/.test(describeResult({do: "lldpNeighbors", src: "S1"}, {t: 0, neighbors: []})));
});

test("the text report describes dropOnce instead of printing undefined", () => {
  const d = describeResult({do: "dropOnce", cable: "R1:eth0", dataSegment: 3}, {cable: "R1:eth0", dataSegment: 3, armed: true});
  assert.equal(d, "drop data segment 3 on R1:eth0: armed");
});

test("addr6 is described, and no action of any validate/ scenario prints undefined", async () => {
  const {runActions} = await import("../src/spec.js");
  const fs = await import("node:fs"), path = await import("node:path");
  assert.equal(describeResult({do: "addr6", src: "B", iface: "eth0", address: "2001:db8:1::a/64"}, {added: false, address: "2001:db8:1::a/64"}),
    "B adds 2001:db8:1::a/64 on eth0: already on this interface");
  assert.equal(describeResult({do: "addr6", src: "B", iface: "eth0", address: "2001:db8:1::a/64"}, {added: true, dad: true, address: "2001:db8:1::a/64"}),
    "B adds 2001:db8:1::a/64 on eth0: added (duplicate address detection running)");
  assert.equal(describeResult({do: "addr6", src: "B", iface: "eth0", address: "2001:db8:1::a/64"}, {added: true, dad: false, address: "2001:db8:1::a/64"}),
    "B adds 2001:db8:1::a/64 on eth0: added");
  const root = new URL("../../validate/", import.meta.url).pathname;
  let seen = 0;
  for (const dir of fs.readdirSync(root)) for (const f of fs.existsSync(path.join(root, dir)) ? fs.readdirSync(path.join(root, dir)) : []) {
    const m = f.match(/^(.*)\.actions\.json$/); if (!m) continue;
    const specFile = ["json", "net"].map(e => path.join(root, dir, `${m[1]}.${e}`)).find(x => fs.existsSync(x)); if (!specFile) continue;
    const actions = JSON.parse(fs.readFileSync(path.join(root, dir, f), "utf8"));
    for (const e of runActions(JSON.parse(fs.readFileSync(specFile, "utf8")), actions)) {
      const text = describeResult(e.action ?? actions[e.index], e.result ?? e);
      assert.ok(!/undefined|NaN|\[object/.test(text), `${dir}/${f}: ${text}`); seen++;
    }
  }
  assert.ok(seen > 50, `only ${seen} actions checked`);
});
