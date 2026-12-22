import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {createSession} from "../src/index.js";
import {engineBackend} from "../src/backends/engine.js";
import {startPdu} from "../../engine/src/pdu.js";

const pc = (name, k) => ({name, kind: "host", model: "PC", ifaces: {FastEthernet0: `10.0.0.${k}/24`}});
const spec = () => ({version: 1, nodes: [{name: "H", kind: "hub", model: "HUB"}, pc("A", 1), pc("B", 2), pc("C", 3)],
  links: ["A", "B", "C"].map((n, k) => [`${n}:FastEthernet0`, `H:Ethernet0/${k + 1}`])});
const run = (b, device, ...lines) => { const s = createSession(b, device); s.exec("enable"); return lines.map(l => s.exec(l)).at(-1); };

test("show interfaces on a hub port says half duplex and counts collisions, clear counters zeroes them", () => {
  const b = engineBackend(spec());
  let out = run(b, "A", "show interfaces").output;
  assert.match(out, /Running at half duplex/);
  assert.match(out, /link rate 10 Mb\/s/);
  assert.match(out, /0 collisions, 0 late collisions, 0 CRC errors, 0 runts/);
  const net = b.network();
  for (const src of ["A", "B"]) startPdu(net, {do: "ping", src, dst: "10.0.0.3"}, () => {});
  net.run(net.time + 3);
  out = run(b, "A", "show interfaces").output;
  assert.match(out, /[1-9]\d* collisions,/);
  const row = [].concat(run(b, "A", "show interfaces | json").json)[0];
  assert.equal(row.operationalDuplex, "half");
  assert.ok(row.errors.collisions >= 1);
  run(b, "A", "clear counters");
  assert.match(run(b, "A", "show interfaces").output, / 0 collisions,/);
});

test("a switch port on a hub comes up at half duplex and says so", () => {
  const s = {version: 1, nodes: [{name: "S", kind: "switch", model: "S8"}, {name: "H", kind: "hub", model: "HUB"}], links: [["S:FastEthernet0/1", "H:Ethernet0/1"]]};
  assert.match(run(engineBackend(s), "S", "show interfaces fa0/1").output, /Running at half duplex/);
});

test("interfaces without a hub or half duplex show nothing new", () => {
  const s = {version: 1, nodes: [pc("A", 1), pc("B", 2)], links: [["A:FastEthernet0", "B:FastEthernet0"]]};
  const b = engineBackend(s);
  assert.doesNotMatch(run(b, "A", "show interfaces").output, /half duplex|collisions/);
  const row = [].concat(run(b, "A", "show interfaces | json").json)[0];
  assert.equal(row.errors, undefined);
  assert.equal(row.operationalDuplex, undefined);
});

test("a hub has no console; editing another device keeps the hub as it is", () => {
  const b = engineBackend(spec());
  assert.throws(() => createSession(b, "H"), /no console/);
  run(b, "A", "configure terminal", "hostname LEFT", "end");
  assert.deepEqual(b.exportSpec().nodes.find(n => n.name === "H"), spec().nodes[0]);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "opr-hub-")), "n.json");
  fs.writeFileSync(file, JSON.stringify(spec()));
  const bin = fileURLToPath(new URL("../bin/opr-cli.mjs", import.meta.url));
  assert.throws(() => execFileSync(process.execPath, [bin, file, "H", "-c", "enable"], {stdio: "pipe"}), e => /no console/.test(String(e.stderr)));
});

test("a hub is not listed among the devices with a console", () => {
  const backend = engineBackend({version: 1, nodes: [{name: "HUB1", kind: "hub", model: "HUB"}, {name: "PC1", kind: "host"}], links: [["PC1:eth0", "HUB1:Ethernet0/1"]]});
  assert.deepEqual(backend.devices(), ["PC1"]);
});
