// The terminal program, driven the way a script would.
import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync, spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {ROOT} from "./helpers.js";

const BIN = path.join(ROOT, "cli/bin/opr-cli.mjs"), SPEC = path.join(ROOT, "examples/routed-lan-dns/spec.json");

test("-c commands with --json give one JSON array", () => {
  const out = JSON.parse(execFileSync("node", [BIN, SPEC, "R1", "--json", "-c", "enable", "-c", "show ip route | json"], {encoding: "utf8"}));
  assert.equal(out.length, 2);
  assert.ok(Array.isArray(out[1].json) && out[1].json.some(r => r.prefix === "10.0.0.0/24"));
});

test("stdin script, write saves the spec, a refused command exits 1", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opr-cli-")), f = path.join(dir, "spec.json");
  fs.copyFileSync(SPEC, f);
  const r = spawnSync("node", [BIN, f, "R1"], {input: "enable\nconf t\nhostname CORE\nend\nwrite\n", encoding: "utf8"});
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(JSON.parse(fs.readFileSync(f, "utf8")).nodes.some(n => n.name === "R1" && n.hostname === "CORE"));
  const bad = spawnSync("node", [BIN, f, "R1", "-c", "enable", "-c", "conf t", "-c", "ip route 10.9.0.0/16 192.168.1.999"], {encoding: "utf8"});
  assert.equal(bad.status, 1);
  fs.rmSync(dir, {recursive: true});
});

test("--render linux prints the commands for the device; bad usage exits 2", () => {
  assert.match(execFileSync("node", [BIN, SPEC, "R1", "--render", "linux"], {encoding: "utf8"}), /ip addr add 10\.0\.0\.1\/24 dev eth0/);
  assert.equal(spawnSync("node", [BIN, SPEC], {encoding: "utf8"}).status, 2);
  assert.equal(spawnSync("node", [BIN, SPEC, "NOPE"], {encoding: "utf8"}).status, 2);
});

test("a YAML spec works: opr-cli reads it and write saves YAML back", async () => {
  const {dumpYaml, parseYaml} = await import("../../engine/src/yaml.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opr-cli-")), f = path.join(dir, "spec.yaml");
  fs.writeFileSync(f, dumpYaml(JSON.parse(fs.readFileSync(SPEC, "utf8"))));
  const r = spawnSync("node", [BIN, f, "R1"], {input: "enable\nshow ip route\nconf t\nhostname CORE\nend\nwrite\n", encoding: "utf8"});
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /10\.0\.0\.0\/24/);
  assert.ok(parseYaml(fs.readFileSync(f, "utf8")).nodes.some(n => n.name === "R1" && n.hostname === "CORE"));
  fs.rmSync(dir, {recursive: true});
});

test("--render openwrt names every part it does not render, on stderr, and keeps stdout a clean UCI batch", () => {
  const run = (spec, dev) => spawnSync("node", [BIN, path.join(ROOT, spec), dev, "--render", "openwrt"], {encoding: "utf8"});
  const acl = run("examples/acl-lab/spec.json", "R");
  assert.equal(acl.status, 0);
  assert.match(acl.stderr, /not rendered: ACLs/);
  assert.ok(!/not rendered|opr-cli/.test(acl.stdout), "notes must not end up in the UCI batch");
  assert.match(run("examples/ospf-areas/spec.json", "R1").stderr, /not rendered: OSPF \(render it with --render frr\)/);
  assert.match(run("examples/port-security/spec.json", "SW1").stderr, /not rendered: port security/);
  assert.equal(run("examples/nat-lab/spec.json", "R").stderr, "", "a fully rendered device prints no note");
  assert.equal(spawnSync("node", [BIN, SPEC, "R1", "--render", "linux"], {encoding: "utf8"}).stderr, "", "other backends are unchanged");
});

test("a long rendering arrives whole through a pipe", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "opr-")), "trunk.json");
  fs.writeFileSync(file, JSON.stringify({version: 1, nodes: [{name: "SW", kind: "switch", vlans: {p: {trunk: "all"}}}, {name: "A", kind: "host", ifaces: {eth0: "10.0.0.1/24"}}], links: [["A:eth0", "SW:p"]]}));
  const r = spawnSync(process.execPath, [path.join(ROOT, "cli/bin/opr-cli.mjs"), file, "SW", "--render", "openwrt"], {encoding: "utf8", maxBuffer: 1 << 24});
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /bvlan4094\.ports='p:t'\ncommit network\n$/);
});

test("a refused FTP connection keeps pasted login lines out of batch output", () => {
  const r = spawnSync("node", [BIN, SPEC, "PC1", "--json"], {input: "ftp 10.1.0.53\nann\nprivateInput\n", encoding: "utf8"});
  assert.equal(r.status, 1);
  assert.match(r.stdout, /No FTP service/);
  assert.doesNotMatch(r.stdout, /privateInput/);
});

for (const line of ["ft 10.1.0.53", "ftp 10.1.0.53 > x"]) test("batch resumes after " + line, () => {
  const r = spawnSync("node", [BIN, SPEC, "PC1", "--json"], {input: line + "\nprivateUser\nprivateInput\nipconfig\n", encoding: "utf8"});
  assert.doesNotMatch(r.stdout, /privateUser|privateInput/);
  assert.match(r.stdout, /rest of the paste/);
  assert.equal(JSON.parse(r.stdout).at(-1).command, "ipconfig");
});
